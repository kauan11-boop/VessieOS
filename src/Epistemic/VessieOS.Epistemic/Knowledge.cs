namespace VessieOS.Epistemic;

/// <summary>Estado de verificação de uma informação. Nunca confundir Presumed com Verified.</summary>
public enum VerificationStatus
{
    Unverified,
    Verified,
    Presumed,
    Contradicted,
    Outdated,
    External
}

public sealed record Evidence(
    string Source,
    string Claim,
    double Confidence,
    DateTimeOffset ObservedAt,
    string? Detail = null);

public sealed record DecisionRecord(
    DateTimeOffset At,
    string Action,
    string Reason,
    string Actor);

/// <summary>
/// Uma afirmação com metadados epistêmicos completos.
/// </summary>
public sealed class KnowledgeEntry
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N")[..12];
    public string Claim { get; init; } = string.Empty;
    public string Source { get; init; } = string.Empty;
    public DateTimeOffset Timestamp { get; init; } = DateTimeOffset.UtcNow;
    public double Confidence { get; set; }
    public VerificationStatus Status { get; set; } = VerificationStatus.Unverified;
    public string? Context { get; init; }
    public IReadOnlyList<string> Dependencies { get; init; } = Array.Empty<string>();
    public IReadOnlyList<Evidence> SupportingEvidence { get; set; } = Array.Empty<Evidence>();
    public IReadOnlyList<DecisionRecord> Decisions { get; set; } = Array.Empty<DecisionRecord>();
    public string? SupersededBy { get; set; }
    public string? ContradictionReason { get; set; }
}
