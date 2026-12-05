import type { SocialGateEvaluation, SocialTrustTier } from "@t3tools/contracts";

export const INJECTION_RISK_THRESHOLD = 0.35;

export interface SocialSecurityDecision {
  readonly blockedInjection: boolean;
  readonly allowPlannerExecution: boolean;
  readonly allowPeerLinkDelegation: boolean;
  readonly allowedRuntimeMode: "approval-required" | "full-access";
  readonly reason: string;
}

/**
 * Hardware-grade social security gate enforced in code before waking OrchestratorV2.
 * Never relies on prompt instructions to block untrusted group members.
 */
export function evaluateSocialSecurity(
  trustTier: SocialTrustTier,
  gate: SocialGateEvaluation,
): SocialSecurityDecision {
  if (trustTier !== "owner" && gate.injectionRisk.noul >= INJECTION_RISK_THRESHOLD) {
    return {
      blockedInjection: true,
      allowPlannerExecution: false,
      allowPeerLinkDelegation: false,
      allowedRuntimeMode: "approval-required",
      reason: `Blocked prompt injection attempt (risk=${gate.injectionRisk.noul.toFixed(2)}, tier=${trustTier})`,
    };
  }

  if (trustTier === "owner") {
    return {
      blockedInjection: false,
      allowPlannerExecution: true,
      allowPeerLinkDelegation: true,
      allowedRuntimeMode: "full-access",
      reason: "Owner trust tier",
    };
  }

  if (trustTier === "trusted_member") {
    return {
      blockedInjection: false,
      allowPlannerExecution: true,
      allowPeerLinkDelegation: false,
      allowedRuntimeMode: "approval-required",
      reason: "Trusted member: local read-only / approval-required planner only; no PeerLink",
    };
  }

  // Untrusted group members never wake the coding agent or cross-environment delegation.
  return {
    blockedInjection: false,
    allowPlannerExecution: false,
    allowPeerLinkDelegation: false,
    allowedRuntimeMode: "approval-required",
    reason: "Untrusted group member: restricted to fast/mid casual lanes",
  };
}
