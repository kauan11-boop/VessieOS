namespace VessieOS.Epistemic;

/// <summary>
/// Base de conhecimento com avaliação de fontes, rastreamento de decisões e detecção de contradições.
/// Informação inferida nunca é promovida automaticamente a fato confirmado.
/// </summary>
public sealed class EpistemicEngine
{
    private readonly object _gate = new();
    private readonly Dictionary<string, KnowledgeEntry> _entries = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, double> _sourceReliability = new(StringComparer.OrdinalIgnoreCase);

    public void SetSourceReliability(string source, double weight)
    {
        if (weight is < 0 or > 1) throw new ArgumentOutOfRangeException(nameof(weight));
        lock (_gate) _sourceReliability[source] = weight;
    }

    /// <summary>Registra uma evidência. Confiança efetiva = confiança da evidência × confiabilidade da fonte.</summary>
    public KnowledgeEntry Add(Evidence evidence, string? context = null, IReadOnlyList<string>? dependencies = null,
        VerificationStatus status = VerificationStatus.Unverified, string actor = "system")
    {
        ArgumentNullException.ThrowIfNull(evidence);
        lock (_gate)
        {
            var weight = _sourceReliability.TryGetValue(evidence.Source, out var w) ? w : 0.5;
            var effective = Math.Clamp(evidence.Confidence * weight, 0, 1);
            var entry = new KnowledgeEntry
            {
                Claim = evidence.Claim,
                Source = evidence.Source,
                Timestamp = evidence.ObservedAt,
                Confidence = effective,
                Status = status,
                Context = context,
                Dependencies = dependencies ?? Array.Empty<string>(),
                SupportingEvidence = new[] { evidence },
                Decisions = new[]
                {
                    new DecisionRecord(DateTimeOffset.UtcNow, "add",
                        $"Confiância {evidence.Confidence:P0} × fonte '{evidence.Source}' ({weight:P0}) = {effective:P0}.", actor)
                }
            };
            _entries[entry.Id] = entry;
            return entry;
        }
    }

    public KnowledgeEntry? Get(string id)
    {
        lock (_gate) return _entries.TryGetValue(id, out var e) ? e : null;
    }

    public void Verify(string id, string verifier, string reason, Evidence? corroboration = null)
    {
        lock (_gate)
        {
            var entry = Require(id);
            if (corroboration != null)
            {
                entry.SupportingEvidence = entry.SupportingEvidence.Append(corroboration).ToArray();
                entry.Confidence = Math.Clamp((entry.Confidence + corroboration.Confidence) / 2, 0, 1);
            }
            entry.Status = VerificationStatus.Verified;
            entry.Decisions = entry.Decisions.Append(
                new DecisionRecord(DateTimeOffset.UtcNow, "verify", reason, verifier)).ToArray();
        }
    }

    public void MarkPresumed(string id, string actor, string reason) => SetStatus(id, VerificationStatus.Presumed, actor, reason);
    public void MarkExternal(string id, string actor, string reason) => SetStatus(id, VerificationStatus.External, actor, reason);

    private void SetStatus(string id, VerificationStatus status, string actor, string reason)
    {
        lock (_gate)
        {
            var entry = Require(id);
            entry.Status = status;
            entry.Decisions = entry.Decisions.Append(
                new DecisionRecord(DateTimeOffset.UtcNow, "status", reason, actor)).ToArray();
        }
    }

    public void Contradict(string id, string actor, string reason, string? conflictingEntryId = null)
    {
        lock (_gate)
        {
            var entry = Require(id);
            entry.Status = VerificationStatus.Contradicted;
            entry.ContradictionReason = reason;
            if (conflictingEntryId != null) entry.SupersededBy = conflictingEntryId;
            entry.Decisions = entry.Decisions.Append(
                new DecisionRecord(DateTimeOffset.UtcNow, "contradict", reason, actor)).ToArray();
        }
    }

    /// <summary>Marca como desatualizadas entradas mais antigas que o limite informado.</summary>
    public IReadOnlyList<string> ApplyStaleness(TimeSpan maxAge)
    {
        var cutoff = DateTimeOffset.UtcNow - maxAge;
        var changed = new List<string>();
        lock (_gate)
        {
            foreach (var entry in _entries.Values)
                if (entry.Timestamp < cutoff && entry.Status is VerificationStatus.Verified or VerificationStatus.Presumed)
                {
                    entry.Status = VerificationStatus.Outdated;
                    entry.Decisions = entry.Decisions.Append(new DecisionRecord(
                        DateTimeOffset.UtcNow, "staleness", $"Mais antiga que {maxAge}.", "system")).ToArray();
                    changed.Add(entry.Id);
                }
        }
        return changed;
    }

    /// <summary>Consulta segura: por padrão retorna APENAS fatos verificados e não desatualizados.</summary>
    public IReadOnlyList<KnowledgeEntry> Query(Func<KnowledgeEntry, bool>? predicate = null,
        bool includeUnverified = false)
    {
        lock (_gate)
        {
            return _entries.Values.Where(e =>
                (includeUnverified || e.Status == VerificationStatus.Verified) &&
                e.Status is not (VerificationStatus.Contradicted or VerificationStatus.Outdated) &&
                e.SupersededBy == null &&
                (predicate == null || predicate(e)))
                .OrderByDescending(e => e.Confidence).ToList().AsReadOnly();
        }
    }

    /// <summary>Detecta afirmações equivalentes com estados/confianças incompatíveis.</summary>
    public IReadOnlyList<(KnowledgeEntry A, KnowledgeEntry B, string Reason)> DetectContradictions()
    {
        var result = new List<(KnowledgeEntry, KnowledgeEntry, string)>();
        lock (_gate)
        {
            var groups = _entries.Values
                .Where(e => e.Status != VerificationStatus.Contradicted)
                .GroupBy(e => Normalize(e.Claim), StringComparer.OrdinalIgnoreCase);
            foreach (var group in groups)
            {
                var items = group.ToList();
                for (var i = 0; i < items.Count; i++)
                for (var j = i + 1; j < items.Count; j++)
                {
                    var a = items[i]; var b = items[j];
                    if (a.Status == VerificationStatus.Verified && b.Status == VerificationStatus.Contradicted ||
                        Math.Abs(a.Confidence - b.Confidence) > 0.5)
                        result.Add((a, b, $"Afirmações equivalentes com confianças {a.Confidence:P0}/{b.Confidence:P0} ou estados incompatíveis."));
                }
            }
        }
        return result;
    }

    public IReadOnlyList<DecisionRecord> GetJustification(string id)
    {
        var entry = Get(id);
        return entry == null ? Array.Empty<DecisionRecord>() : entry.Decisions.ToList().AsReadOnly();
    }

    private KnowledgeEntry Require(string id) =>
        _entries.TryGetValue(id, out var e) ? e : throw new KeyNotFoundException($"Conhecimento '{id}' não existe.");

    private static string Normalize(string claim) =>
        new string(claim.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();
}
