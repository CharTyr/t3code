import type { SocialTrustTier } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { DecisionGateService } from "../decision/DecisionGateService.ts";
import { SocialBufferStore } from "../heartflow/SocialBufferStore.ts";

export interface StaleCheckInput {
  readonly sessionKey: string;
  readonly triggerReceivedAtMs: number;
  readonly targetPlatformMessageId: string | null;
  readonly triggerTrustTier: SocialTrustTier;
  readonly originalTopicSummary: string;
}

export type StaleCheckOutcome =
  | { readonly action: "send_direct"; readonly quoteMessageId: string | null }
  | { readonly action: "send_with_quote"; readonly quoteMessageId: string | null }
  | { readonly action: "drop_stale"; readonly reason: string };

/**
 * Prevents long-running Planner turns from awkwardly interrupting a group chat
 * that has already moved on to an unrelated topic.
 */
export const evaluateStaleGuard = Effect.fn("StaleGuard.evaluate")(function* (
  input: StaleCheckInput,
): Effect.Effect<StaleCheckOutcome, never, SocialBufferStore | DecisionGateService> {
  const buffer = yield* SocialBufferStore;
  const newExternalCount = yield* buffer.countExternalMessagesSince(
    input.sessionKey,
    input.triggerReceivedAtMs,
  );

  if (newExternalCount === 0) {
    return { action: "send_direct", quoteMessageId: null };
  }

  if (newExternalCount <= 12 || input.triggerTrustTier === "owner") {
    return {
      action: "send_with_quote",
      quoteMessageId: input.targetPlatformMessageId,
    };
  }

  // Topic may have drifted significantly; ask System-1 Decision model before interrupting.
  const recent = yield* buffer.getRecentMessages(input.sessionKey, 6);
  const stateText = [
    `[原提问话题] ${input.originalTopicSummary}`,
    `[期间新增消息数] ${newExternalCount}`,
    "[群里最新消息]",
    ...recent.map((m) => `${m.senderDisplayName}: ${m.contentText}`),
  ].join("\n");

  const gate = yield* DecisionGateService;
  const stillRelevantProb = yield* gate
    .evaluateTopicStillRelevant(stateText)
    .pipe(Effect.catch(() => Effect.succeed(0.5)));

  if (stillRelevantProb < 0.35) {
    return {
      action: "drop_stale",
      reason: `Topic drifted after ${newExternalCount} messages (relevance=${stillRelevantProb.toFixed(2)})`,
    };
  }

  return {
    action: "send_with_quote",
    quoteMessageId: input.targetPlatformMessageId,
  };
});
