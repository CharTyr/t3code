import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SecretReference } from "./secretReference.ts";

export const DecisionProviderKind = Schema.Literals([
  "gemini-decision",
  "typesafe-jev",
  "local-compatible",
]);
export type DecisionProviderKind = typeof DecisionProviderKind.Type;

export const NoulAnswer = Schema.Struct({
  noul: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
});
export type NoulAnswer = typeof NoulAnswer.Type;

export const ChoiceAnswer = <Literals extends ReadonlyArray<string>>(
  options: Schema.Literals<Literals>,
) =>
  Schema.Struct({
    choice: options,
    confidence: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
    probabilities: Schema.Record(Schema.String, Schema.Number),
  });

export const ScoreAnswer = Schema.Struct({
  score: Schema.Number,
  confidence: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  probabilities: Schema.Array(Schema.Number),
});
export type ScoreAnswer = typeof ScoreAnswer.Type;

export const SocialExecutionDepth = Schema.Literals([
  "none",
  "sticker_only",
  "casual_chat",
  "agent_task",
  "steer_active",
]);
export type SocialExecutionDepth = typeof SocialExecutionDepth.Type;

export const ReplyGuidanceLength = Schema.Literals(["简短表达", "正常回复", "长回复"]);
export type ReplyGuidanceLength = typeof ReplyGuidanceLength.Type;

export const SocialStanceKind = Schema.Literals([
  "casual_agree",
  "light_tease",
  "curious_ask",
  "warm_comfort",
  "answer_briefly",
  "polite_deflect",
  "ack_working",
]);
export type SocialStanceKind = typeof SocialStanceKind.Type;

export const SocialGateEvaluation = Schema.Struct({
  worthSpeaking: NoulAnswer,
  executionDepth: ChoiceAnswer(SocialExecutionDepth),
  needMemory: NoulAnswer,
  needWebFact: NoulAnswer,
  replyLength: ChoiceAnswer(ReplyGuidanceLength),
  attachStickerWithText: NoulAnswer,
  socialStance: ChoiceAnswer(SocialStanceKind),
  targetMessageSlot: Schema.String,
  isHeavyTask: NoulAnswer,
  injectionRisk: NoulAnswer,
  latencyMs: Schema.Number,
});
export type SocialGateEvaluation = typeof SocialGateEvaluation.Type;

export const DecisionGateConfig = Schema.Struct({
  provider: DecisionProviderKind,
  modelId: TrimmedNonEmptyString,
  baseUrl: Schema.optional(TrimmedNonEmptyString),
  apiKeySecretRef: Schema.NullOr(SecretReference),
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 300, maximum: 15_000 })),
});
export type DecisionGateConfig = typeof DecisionGateConfig.Type;
