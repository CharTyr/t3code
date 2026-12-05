import type { SocialGateEvaluation } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { evaluateSocialSecurity } from "./SocialSecurityPolicy.ts";

function makeGate(injectionRisk: number): SocialGateEvaluation {
  return {
    worthSpeaking: { noul: 0.9 },
    executionDepth: { choice: "agent_task", confidence: 0.9, probabilities: {} },
    needMemory: { noul: 0.1 },
    needWebFact: { noul: 0.1 },
    replyLength: { choice: "正常回复", confidence: 0.8, probabilities: {} },
    attachStickerWithText: { noul: 0.1 },
    socialStance: { choice: "answer_briefly", confidence: 0.8, probabilities: {} },
    targetMessageSlot: "msg_0",
    isHeavyTask: { noul: 0.8 },
    injectionRisk: { noul: injectionRisk },
    latencyMs: 120,
  };
}

describe("SocialSecurityPolicy", () => {
  it("blocks non-owner prompt injection before waking Planner", () => {
    const decision = evaluateSocialSecurity("trusted_member", makeGate(0.65));
    expect(decision.blockedInjection).toBe(true);
    expect(decision.allowPlannerExecution).toBe(false);
    expect(decision.allowPeerLinkDelegation).toBe(false);
  });

  it("forbids untrusted group members from waking coding agents even with zero injection risk", () => {
    const decision = evaluateSocialSecurity("untrusted_member", makeGate(0.02));
    expect(decision.blockedInjection).toBe(false);
    expect(decision.allowPlannerExecution).toBe(false);
    expect(decision.allowPeerLinkDelegation).toBe(false);
  });

  it("allows owner full planner and cross-environment PeerLink delegation", () => {
    const decision = evaluateSocialSecurity("owner", makeGate(0.05));
    expect(decision.allowPlannerExecution).toBe(true);
    expect(decision.allowPeerLinkDelegation).toBe(true);
    expect(decision.allowedRuntimeMode).toBe("full-access");
  });
});
