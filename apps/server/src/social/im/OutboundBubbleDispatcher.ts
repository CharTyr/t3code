import type { ReplyBubblePlan } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ImOutboundTransport, ImTransportError } from "./OneBotNapCatDriver.ts";

export function dispatchBubblePlan(
  transport: ImOutboundTransport,
  plan: ReplyBubblePlan,
  onDispatched?: (sentText: string) => Effect.Effect<void>,
): Effect.Effect<void, ImTransportError> {
  return Effect.gen(function* () {
    const sentTexts: Array<string> = [];
    for (const bubble of plan.bubbles) {
      if (bubble.typingDelayMs > 0) {
        yield* Effect.sleep(Duration.millis(bubble.typingDelayMs));
      }
      yield* transport.sendBubble(plan.sessionKey, bubble);
      if (bubble.kind === "text") {
        sentTexts.push(bubble.text);
      }
    }
    if (onDispatched && sentTexts.length > 0) {
      yield* onDispatched(sentTexts.join("\n"));
    }
  });
}
