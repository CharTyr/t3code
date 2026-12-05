import type { SocialTrustTier } from "@t3tools/contracts";

export interface WillingnessInput {
  readonly isGroup: boolean;
  readonly baseThreshold: number;
  readonly secondsSinceLastBotSpoke: number | null;
  readonly recentSpokeCount10m: number;
  readonly mentionsBot: boolean;
  readonly senderTrustTier: SocialTrustTier;
  readonly senderRapport: number;
}

export interface WillingnessDecision {
  readonly effectiveThreshold: number;
  readonly forceBypass: boolean;
  readonly shouldSpeak: (worthSpeakingProb: number) => boolean;
}

const COOLDOWN_TAU_SECONDS = 25;
const COOLDOWN_MAX_PENALTY = 0.3;

/**
 * Deterministic threshold formula replacing MaiBot's rigid probability roll and turn-debt counter.
 * T_eff = clamp(T_base + delta_cooldown(t) + delta_fatigue(n) - delta_mention - delta_rapport(p), 0.15, 0.95)
 */
export function computeWillingnessPolicy(input: WillingnessInput): WillingnessDecision {
  // Direct private messages or explicit Owner @mentions bypass group hesitation.
  const forceBypass = !input.isGroup || (input.mentionsBot && input.senderTrustTier === "owner");

  const base = input.isGroup ? input.baseThreshold : 0.15;
  const cooldownPenalty =
    input.secondsSinceLastBotSpoke !== null && input.secondsSinceLastBotSpoke >= 0
      ? COOLDOWN_MAX_PENALTY * Math.exp(-input.secondsSinceLastBotSpoke / COOLDOWN_TAU_SECONDS)
      : 0;
  const fatiguePenalty = Math.min(0.25, Math.max(0, input.recentSpokeCount10m) * 0.035);
  const mentionBonus = input.mentionsBot ? 0.45 : 0;
  const rapportBonus = Math.max(-0.05, Math.min(0.1, input.senderRapport * 0.1));

  const raw = base + cooldownPenalty + fatiguePenalty - mentionBonus - rapportBonus;
  const effectiveThreshold = Math.max(0.15, Math.min(0.95, Number(raw.toFixed(4))));

  return {
    effectiveThreshold,
    forceBypass,
    shouldSpeak: (worthSpeakingProb: number) =>
      forceBypass || worthSpeakingProb >= effectiveThreshold,
  };
}
