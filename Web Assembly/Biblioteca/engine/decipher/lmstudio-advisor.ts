import type { AdvisorSuggestion, LmStudioActivation, LmStudioConfig, LmStudioMessage } from './types';

export interface ActivationRequest {
  config: LmStudioConfig;
  confirmation: string;
  confirmedBy?: string;
}

/**
 * Optional LM Studio advisor. Safety rules:
 * - Never connects/loads models automatically.
 * - Requires explicit confirmation before any request.
 * - Can only be activated by console/TS-JS command calling activate().
 */
export class LmStudioEpistemicAdvisor {
  private activation: LmStudioActivation = { enabled: false, confirmed: false };

  getStatus(): Readonly<LmStudioActivation> {
    return { ...this.activation, config: this.activation.config ? { ...this.activation.config } : undefined };
  }

  isArmed(): boolean {
    return this.activation.enabled === true && this.activation.confirmed === true && !!this.activation.config;
  }

  /**
   * Explicit activation gate. Call this only from a trusted console/TS-JS command.
   * `confirmation` must be exactly "CONFIRM_LM_STUDIO" to avoid accidental activation.
   */
  activate(request: ActivationRequest): LmStudioActivation {
    if (request.confirmation !== 'CONFIRM_LM_STUDIO') {
      throw new Error('LM Studio activation denied: explicit confirmation token is required (CONFIRM_LM_STUDIO).');
    }
    const config = this.normalizeConfig(request.config);
    this.activation = {
      enabled: true,
      confirmed: true,
      confirmedBy: request.confirmedBy ?? 'console',
      confirmedAt: new Date().toISOString(),
      config,
    };
    return this.getStatus();
  }

  disable(reason = 'disabled_by_user'): LmStudioActivation {
    this.activation = { enabled: false, confirmed: false, config: this.activation.config };
    void reason;
    return this.getStatus();
  }

  private normalizeConfig(config: LmStudioConfig): LmStudioConfig {
    if (!config?.baseUrl?.trim()) throw new Error('LM Studio baseUrl is required');
    if (!config?.model?.trim()) throw new Error('LM Studio model is required');
    const baseUrl = config.baseUrl.replace(/\/$/, '');
    return {
      baseUrl,
      model: config.model.trim(),
      temperature: config.temperature ?? 0.2,
      maxTokens: config.maxTokens ?? 800,
      timeoutMs: config.timeoutMs ?? 15000,
    };
  }

  private ensureArmed(): LmStudioConfig {
    if (!this.isArmed() || !this.activation.config) {
      throw new Error('LM Studio is not activated. Call activate({config, confirmation:"CONFIRM_LM_STUDIO"}) from console/TS-JS first.');
    }
    return this.activation.config;
  }

  /**
   * Sends a prompt to LM Studio only when explicitly activated+confirmed.
   * No model loading, no implicit connection.
   */
  async suggest(messages: LmStudioMessage[]): Promise<AdvisorSuggestion> {
    const config = this.ensureArmed();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 15000);
    try {
      const res = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature: config.temperature ?? 0.2,
          max_tokens: config.maxTokens ?? 800,
          stream: false,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`LM Studio request failed (${res.status}): ${body.slice(0, 500)}`);
      }
      const raw = await res.json() as any;
      const text = raw?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) {
        throw new Error('LM Studio response missing choices[0].message.content');
      }
      return { provider: 'lmstudio', model: config.model, text, raw };
    } finally {
      clearTimeout(timeout);
    }
  }
}
