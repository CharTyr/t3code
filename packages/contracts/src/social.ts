import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { DecisionGateConfig, SocialStanceKind } from "./decisionGate.ts";
import { SecretReference } from "./secretReference.ts";

export const SocialPlatformKind = Schema.Literals(["onebot", "telegram", "discord"]);
export type SocialPlatformKind = typeof SocialPlatformKind.Type;

export const SocialTrustTier = Schema.Literals([
  "owner",
  "trusted_member",
  "untrusted_member",
]);
export type SocialTrustTier = typeof SocialTrustTier.Type;

export const SocialMediaAttachment = Schema.Struct({
  kind: Schema.Literals(["image", "emoji", "audio", "video"]),
  url: Schema.optional(Schema.String),
  base64: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
});
export type SocialMediaAttachment = typeof SocialMediaAttachment.Type;

export const SocialInboundMessage = Schema.Struct({
  sessionKey: TrimmedNonEmptyString,
  platform: SocialPlatformKind,
  isGroup: Schema.Boolean,
  groupName: Schema.optional(Schema.String),
  platformMessageId: TrimmedNonEmptyString,
  senderPlatformUserId: TrimmedNonEmptyString,
  senderDisplayName: TrimmedNonEmptyString,
  text: Schema.String,
  mentionsBot: Schema.Boolean,
  replyToMessageId: Schema.NullOr(TrimmedNonEmptyString),
  attachments: Schema.Array(SocialMediaAttachment),
  receivedAtMs: Schema.Int,
});
export type SocialInboundMessage = typeof SocialInboundMessage.Type;

export const SubmitReplyPacketInput = Schema.Struct({
  sessionKey: TrimmedNonEmptyString,
  mode: Schema.Literals(["interim", "final", "silent_abort"]),
  stance: SocialStanceKind,
  facts: Schema.Array(TrimmedNonEmptyString),
  replyToMessageId: Schema.NullOr(TrimmedNonEmptyString),
  attachmentPaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type SubmitReplyPacketInput = typeof SubmitReplyPacketInput.Type;

export const OutboundBubbleItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    text: TrimmedNonEmptyString,
    quoteMessageId: Schema.NullOr(TrimmedNonEmptyString),
    typingDelayMs: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 8000 })),
  }),
  Schema.Struct({
    kind: Schema.Literal("sticker"),
    emojiId: TrimmedNonEmptyString,
    localPath: TrimmedNonEmptyString,
    typingDelayMs: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 4000 })),
  }),
]);
export type OutboundBubbleItem = typeof OutboundBubbleItem.Type;

export const ReplyBubblePlan = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  sessionKey: TrimmedNonEmptyString,
  bubbles: Schema.Array(OutboundBubbleItem),
  escalateToPlanner: Schema.optional(TrimmedNonEmptyString),
});
export type ReplyBubblePlan = typeof ReplyBubblePlan.Type;

export const ReplyerPromptProfile = Schema.Literals(["auto", "mai_replier", "standard"]);
export type ReplyerPromptProfile = typeof ReplyerPromptProfile.Type;

export const ReplyerEndpointConfig = Schema.Struct({
  baseUrl: TrimmedNonEmptyString,
  modelId: TrimmedNonEmptyString,
  apiKeySecretRef: Schema.NullOr(SecretReference),
  promptProfile: ReplyerPromptProfile,
  temperature: Schema.Number,
  topP: Schema.Number,
  repetitionPenalty: Schema.Number,
  maxTokens: Schema.Int.check(Schema.isBetween({ minimum: 32, maximum: 4096 })),
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 60_000 })),
});
export type ReplyerEndpointConfig = typeof ReplyerEndpointConfig.Type;

export const MaiPersonaProfile = Schema.Struct({
  name: TrimmedNonEmptyString,
  botNickname: TrimmedNonEmptyString,
  aliasNames: Schema.Array(TrimmedNonEmptyString),
  personality: Schema.String,
  behaviorStyle: Schema.String,
  replyStyle: Schema.String,
  multipleReplyStyle: Schema.Array(Schema.String),
  multipleProbability: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  groupChatPrompt: Schema.String,
  privateChatPrompts: Schema.String,
});
export type MaiPersonaProfile = typeof MaiPersonaProfile.Type;

export const MaiBotRuntimeConfig = Schema.Struct({
  enabled: Schema.Boolean,
  botPlatformUserId: Schema.String,
  ownerPlatformUserIds: Schema.Array(TrimmedNonEmptyString),
  trustedPlatformUserIds: Schema.Array(TrimmedNonEmptyString),
  oneBotWsUrl: Schema.optional(TrimmedNonEmptyString),
  oneBotAccessToken: Schema.optional(Schema.String),
  personaPackDir: Schema.optional(TrimmedNonEmptyString),
  debounceWindowMs: Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 15_000 })),
  defaultBaseThreshold: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 0.95 })),
  decisionGate: DecisionGateConfig,
  primaryReplyer: ReplyerEndpointConfig,
  fallbackReplyer: Schema.optional(ReplyerEndpointConfig),
  webSearchEndpoint: Schema.optional(TrimmedNonEmptyString),
  webSearchApiKey: Schema.optional(Schema.String),
});
export type MaiBotRuntimeConfig = typeof MaiBotRuntimeConfig.Type;
