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

export interface GeminiDecisionAdapterConfig {
  readonly apiKey: string;
  readonly modelId: string;
  readonly baseUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly httpClient: HttpClient.HttpClient;
}

const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com";

export function createGeminiDecisionAdapter(
  config: GeminiDecisionAdapterConfig,
): DecisionAdapter {
  const endpoint = `${(config.baseUrl ?? DEFAULT_GEMINI_BASE).replace(/\/+$/, "")}/v1beta/decisions?key=${encodeURIComponent(config.apiKey)}`;

  const postDecision = (
    inputParts: ReadonlyArray<Record<string, unknown>>,
    questions: Record<string, unknown>,
  ): Effect.Effect<
    { readonly answers: Record<string, unknown>; readonly latencyMs: number },
    DecisionGateError
  > =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const req = yield* HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.bodyJson({
          model: config.modelId,
          input: inputParts,
          questions,
        }),
        Effect.mapError(
          (cause) =>
            new DecisionGateError({
              provider: "gemini-decision",
              message: "Failed to encode decision request payload",
              cause,
            }),
        ),
      );
      const response = yield* config.httpClient.execute(req).pipe(
        Effect.timeout(Duration.millis(config.timeoutMs)),
        Effect.mapError(
          (cause) =>
            new DecisionGateError({
              provider: "gemini-decision",
              message: String(cause),
              cause,
            }),
        ),
      );
      const json = (yield* response.json.pipe(
        Effect.mapError(
          (cause) =>
            new DecisionGateError({
              provider: "gemini-decision",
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
    kind: "gemini-decision",

    evaluateSocialGate: (
      input: SocialGateStateInput,
    ): Effect.Effect<SocialGateEvaluation, DecisionGateError> =>
      Effect.gen(function* () {
        const inputParts: Array<Record<string, unknown>> = [
          { type: "text", text: serializeSocialGateStateText(input) },
        ];
        for (const msg of input.recentMessages.slice(-3)) {
          for (const att of msg.attachments) {
            if (att.kind === "image" || att.kind === "emoji") {
              if (att.base64) {
                inputParts.push({
                  type: "image",
                  data: att.base64,
                  mime_type: att.mimeType ?? "image/jpeg",
                });
              } else if (att.url) {
                inputParts.push({
                  type: "image",
                  uri: att.url,
                  mime_type: att.mimeType ?? "image/jpeg",
                });
              }
            }
          }
        }

        const slots = input.recentMessages.map((m) => m.slot);
        const questions = buildSocialGateQuestions(slots);
        const { answers, latencyMs } = yield* postDecision(inputParts, questions);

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
      postDecision([{ type: "text", text: stateText }], { check: question }).pipe(
        Effect.map(({ answers }) => {
          const item = answers.check as { noul?: unknown } | undefined;
          return clampProb(item?.noul, 0);
        }),
      ),
  };
}
