import type {
  ReplyGuidanceLength,
  SocialTrustTier,
  SubmitReplyPacketInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DecisionGateService } from "../decision/DecisionGateService.ts";
import type { ImOutboundTransport } from "../im/OneBotNapCatDriver.ts";
import { dispatchBubblePlan } from "../im/OutboundBubbleDispatcher.ts";
import { SocialMemoryService } from "../memory/SocialMemoryService.ts";
import type { LoadedPersonaBundle } from "../persona/MaiConfigLoader.ts";
import { splitIntoNaturalBubbles } from "../replyer/BubbleSplitter.ts";
import { ReplyerClient } from "../replyer/ReplyerClient.ts";
import { evaluateStaleGuard } from "../replyer/StaleGuard.ts";
import { SocialBufferStore } from "./SocialBufferStore.ts";

export interface ActiveTriggerMeta {
  readonly triggerReceivedAtMs: number;
  readonly targetPlatformMessageId: string | null;
  readonly targetSpeaker: string;
  readonly targetContent: string;
  readonly triggerTrustTier: SocialTrustTier;
}

export interface SocialReplyBridgeShape {
  readonly registerActiveTrigger: (sessionKey: string, meta: ActiveTriggerMeta) => void;
  readonly submitReplyPacket: (
    input: SubmitReplyPacketInput,
  ) => Effect.Effect<{ readonly delivered: boolean; readonly summary: string }>;
}

export class SocialReplyBridge extends Context.Service<
  SocialReplyBridge,
  SocialReplyBridgeShape
>()("t3/social/heartflow/SocialReplyBridge") {}

function formatPlannerGuidance(input: SubmitReplyPacketInput): string {
  const lines = [
    `[幕后调查结论 | 建议态度=${input.stance}]`,
    ...input.facts.map((f) => `- ${f}`),
  ];
  if (input.mode === "interim") {
    lines.push("请先用简短自然的口语回应一句，表示正在去查或处理，不要剧透技术细节。");
  } else {
    lines.push("请把以上事实自然融入你的口语回复中，不要出现分点清单或客服语气。");
  }
  return lines.join("\n");
}

export const makeSocialReplyBridge = (options: {
  readonly personaBundle: LoadedPersonaBundle;
  readonly transport: ImOutboundTransport;
  readonly botPlatformUserId: string;
  readonly defaultBaseThreshold: number;
}): Effect.Effect<
  SocialReplyBridgeShape,
  never,
  SocialBufferStore | SocialMemoryService | ReplyerClient | DecisionGateService
> =>
  Effect.gen(function* () {
    const buffer = yield* SocialBufferStore;
    const memory = yield* SocialMemoryService;
    const replyer = yield* ReplyerClient;
    const decisionGate = yield* DecisionGateService;
    const activeTriggers = new Map<string, ActiveTriggerMeta>();

    return {
      registerActiveTrigger: (sessionKey, meta) => {
        activeTriggers.set(sessionKey, meta);
      },

      submitReplyPacket: Effect.fn("SocialReplyBridge.submitReplyPacket")(function* (input) {
        if (input.mode === "silent_abort") {
          activeTriggers.delete(input.sessionKey);
          return { delivered: false, summary: "Silent abort acknowledged; no message sent." };
        }

        const session = yield* buffer.getSessionMeta(input.sessionKey);
        const history = yield* buffer.getRecentMessages(input.sessionKey, 16);
        const trigger = activeTriggers.get(input.sessionKey);

        let quoteMessageId = input.replyToMessageId ?? trigger?.targetPlatformMessageId ?? null;
        if (trigger && input.mode === "final") {
          const staleOutcome = yield* evaluateStaleGuard({
            sessionKey: input.sessionKey,
            triggerReceivedAtMs: trigger.triggerReceivedAtMs,
            targetPlatformMessageId: quoteMessageId,
            triggerTrustTier: trigger.triggerTrustTier,
            originalTopicSummary: trigger.targetContent,
          }).pipe(
            Effect.provideService(SocialBufferStore, buffer),
            Effect.provideService(DecisionGateService, decisionGate),
          );
          if (staleOutcome.action === "drop_stale") {
            yield* memory.recordEpisode({
              sessionKey: input.sessionKey,
              involvedPersonIds: [],
              summaryText: `未发出的调查结论（话题已翻篇）：${input.facts.join("；")}`,
            });
            activeTriggers.delete(input.sessionKey);
            return { delivered: false, summary: staleOutcome.reason };
          }
          quoteMessageId = staleOutcome.quoteMessageId;
        }

        const replyLength: ReplyGuidanceLength =
          input.mode === "interim"
            ? "简短表达"
            : input.facts.length >= 3
              ? "长回复"
              : "正常回复";

        const generated = yield* replyer
          .generateReply({
            persona: options.personaBundle.active,
            promptFiles: options.personaBundle.promptFiles,
            isGroup: session?.isGroup ?? true,
            history,
            targetSpeaker: trigger?.targetSpeaker,
            targetContent: trigger?.targetContent,
            plannerReasoning: formatPlannerGuidance(input),
            replyLength,
          })
          .pipe(
            Effect.catch((err) =>
              Effect.logWarning("Replyer failed during submitReplyPacket", { err }).pipe(
                Effect.as(null),
              ),
            ),
          );

        if (!generated) {
          return { delivered: false, summary: "Replyer generation failed." };
        }

        const bubbles = splitIntoNaturalBubbles({
          rawText: generated.text,
          botName: options.personaBundle.active.botNickname,
          quoteMessageId,
        });

        const dispatchError = yield* dispatchBubblePlan(
          options.transport,
          {
            threadId: null,
            sessionKey: input.sessionKey,
            bubbles,
          },
          (sentText) =>
            Effect.gen(function* () {
              const nowMs = yield* Clock.currentTimeMillis;
              yield* buffer.ingestMessage({
                message: {
                  sessionKey: input.sessionKey,
                  platform: "onebot",
                  isGroup: session?.isGroup ?? true,
                  platformMessageId: `bot_${nowMs}`,
                  senderPlatformUserId: options.botPlatformUserId,
                  senderDisplayName: options.personaBundle.active.botNickname,
                  text: sentText,
                  mentionsBot: false,
                  replyToMessageId: quoteMessageId,
                  attachments: [],
                  receivedAtMs: nowMs,
                },
                personId: `bot:${options.botPlatformUserId}`,
                trustTier: "owner",
                isBotSelf: true,
                defaultBaseThreshold: options.defaultBaseThreshold,
              });
              yield* buffer.recordBotSpoke(input.sessionKey);
            }),
        ).pipe(
          Effect.as(null),
          Effect.catch((err) => Effect.succeed(err)),
        );

        if (input.mode === "final") {
          activeTriggers.delete(input.sessionKey);
        }

        if (dispatchError) {
          return {
            delivered: false,
            summary: `Outbound dispatch failed: ${dispatchError.message}`,
          };
        }

        return {
          delivered: true,
          summary: `Delivered ${bubbles.length} bubble(s) via ${generated.resolvedProfile}.`,
        };
      }),
    };
  });

export const layerSocialReplyBridge = (options: {
  readonly personaBundle: LoadedPersonaBundle;
  readonly transport: ImOutboundTransport;
  readonly botPlatformUserId: string;
  readonly defaultBaseThreshold: number;
}) => Layer.effect(SocialReplyBridge, makeSocialReplyBridge(options));
