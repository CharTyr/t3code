import type { SocialGateEvaluation } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  ALLOWED_DEPTHS,
  ALLOWED_LENGTHS,
  ALLOWED_STANCES,
  buildSocialGateQuestions,
  clampProb,
  DecisionGateError,
  normalizeChoice,
  serializeSocialGateStateText,
  type DecisionAdapter,
  type NoulQuestionSpec,
  type SocialGateStateInput,
} from "./DecisionAdapter.ts";

export interface JevDecisionAdapterConfig {
  readonly kind: "typesafe-jev" | "local-compatible";
  readonly apiKey: string;
  readonly modelId: string;
  readonly baseUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly httpClient: HttpClient.HttpClient;
}

const DEFAULT_JEV_BASE = "https://api.typesafe.ai";

export function createJevDecisionAdapter(config: JevDecisionAdapterConfig): DecisionAdapter {
  const endpoint = `${(config.baseUrl ?? DEFAULT_JEV_BASE).replace(/\/+$/, "")}/v1/system-one`;

  const postSystemOne = (
    state: unknown,
    questions: Record<string, unknown>,
  ): Effect.Effect<
    { readonly answers: Record<string, unknown>; readonly latencyMs: number },
    DecisionGateError
  > =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      let req = HttpClientRequest.post(endpoint);
      if (config.apiKey.length > 0) {
        req = HttpClientRequest.bearerToken(req, config.apiKey);
      }
      const prepared = yield* HttpClientRequest.bodyJson(req, {
        model: config.modelId,
        state,
        questions,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new DecisionGateError({
              provider: config.kind,
              message: "Failed to encode Jev request payload",
              cause,
            }),
        ),
      );
      const response = yield* config.httpClient.execute(prepared).pipe(
        Effect.timeout(Duration.millis(config.timeoutMs)),
        Effect.mapError(
          (cause) =>
            new DecisionGateError({
              provider: config.kind,
              message: String(cause),
              cause,
            }),
        ),
      );
      const json = (yield* response.json.pipe(
        Effect.mapError(
          (cause) =>
            new DecisionGateError({
              provider: config.kind,
              message: `HTTP ${response.status} response decode failed`,
              cause,
            }),
        ),
      )) as { answers?: Record<string, unknown> };
      const finished = yield* Clock.currentTimeMillis;
      return {
        answers: json.answers ?? {},
        latencyMs: Math.max(0, finished - started),
      };
    });

  return {
    kind: config.kind,

    evaluateSocialGate: (
      input: SocialGateStateInput,
    ): Effect.Effect<SocialGateEvaluation, DecisionGateError> =>
      Effect.gen(function* () {
        const slots = input.recentMessages.map((m) => m.slot);
        const questions = buildSocialGateQuestions(slots);
        const statePayload = {
          context: serializeSocialGateStateText(input),
          images: input.recentMessages
            .slice(-3)
            .flatMap((m) =>
              m.attachments
                .filter((a) => a.kind === "image" || a.kind === "emoji")
                .map((a) =>
                  a.base64
                    ? `data:${a.mimeType ?? "image/jpeg"};base64,${a.base64}`
                    : (a.url ?? ""),
                )
                .filter((v) => v.length > 0),
            ),
        };

        const { answers, latencyMs } = yield* postSystemOne(statePayload, questions);

        const targetRaw = answers.targetMessageSlot as { choice?: unknown } | undefined;
        const targetSlot =
          typeof targetRaw?.choice === "string"
            ? targetRaw.choice
            : (slots[slots.length - 1] ?? "none");

        const readNoul = (key: string) => {
          const item = answers[key] as { noul?: unknown } | undefined;
          return { noul: clampProb(item?.noul, 0) };
        };

        return {
          worthSpeaking: readNoul("worthSpeaking"),
          executionDepth: normalizeChoice(answers.executionDepth, ALLOWED_DEPTHS, "none"),
          needMemory: readNoul("needMemory"),
          needWebFact: readNoul("needWebFact"),
          replyLength: normalizeChoice(answers.replyLength, ALLOWED_LENGTHS, "简短表达"),
          attachStickerWithText: readNoul("attachStickerWithText"),
          socialStance: normalizeChoice(answers.socialStance, ALLOWED_STANCES, "casual_agree"),
          targetMessageSlot: targetSlot,
          isHeavyTask: readNoul("isHeavyTask"),
          injectionRisk: readNoul("injectionRisk"),
          latencyMs,
        };
      }),

    evaluateNoul: (stateText: string, question: NoulQuestionSpec) =>
      postSystemOne(stateText, { check: question }).pipe(
        Effect.map(({ answers }) => {
          const item = answers.check as { noul?: unknown } | undefined;
          return clampProb(item?.noul, 0);
        }),
      ),
  };
}
