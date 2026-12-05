import type { DecisionGateConfig, SocialGateEvaluation } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import {
  DecisionGateError,
  type DecisionAdapter,
  type NoulQuestionSpec,
  type SocialGateStateInput,
} from "./DecisionAdapter.ts";
import { createGeminiDecisionAdapter } from "./GeminiDecisionAdapter.ts";
import { createJevDecisionAdapter } from "./JevDecisionAdapter.ts";

export interface DecisionGateServiceShape {
  readonly evaluateSocialGate: (
    input: SocialGateStateInput,
  ) => Effect.Effect<SocialGateEvaluation, DecisionGateError>;
  readonly evaluateTopicStillRelevant: (
    stateText: string,
  ) => Effect.Effect<number, DecisionGateError>;
}

export class DecisionGateService extends Context.Service<
  DecisionGateService,
  DecisionGateServiceShape
>()("t3/social/decision/DecisionGateService") {}

export function buildDecisionAdapter(
  config: DecisionGateConfig,
  resolvedApiKey: string,
  httpClient: HttpClient.HttpClient,
): DecisionAdapter {
  if (config.provider === "gemini-decision") {
    return createGeminiDecisionAdapter({
      apiKey: resolvedApiKey,
      modelId: config.modelId,
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      httpClient,
    });
  }
  return createJevDecisionAdapter({
    kind: config.provider,
    apiKey: resolvedApiKey,
    modelId: config.modelId,
    baseUrl: config.baseUrl,
    timeoutMs: config.timeoutMs,
    httpClient,
  });
}

export function makeDecisionGateService(adapter: DecisionAdapter): DecisionGateServiceShape {
  const relevanceQuestion: NoulQuestionSpec = {
    type: "noul",
    instructions: "原提问话题在当前最新群聊记录中是否仍然适合插话回复（尚未彻底翻篇）？",
  };
  return {
    evaluateSocialGate: Effect.fn("DecisionGateService.evaluateSocialGate")((input) =>
      adapter.evaluateSocialGate(input),
    ),
    evaluateTopicStillRelevant: Effect.fn("DecisionGateService.evaluateTopicStillRelevant")(
      (stateText) => adapter.evaluateNoul(stateText, relevanceQuestion),
    ),
  };
}

export const layerFromAdapter = (adapter: DecisionAdapter) =>
  Layer.succeed(DecisionGateService, makeDecisionGateService(adapter));

export const layerDecisionGate = (config: DecisionGateConfig, resolvedApiKey: string) =>
  Layer.effect(
    DecisionGateService,
    Effect.map(HttpClient.HttpClient, (httpClient) =>
      makeDecisionGateService(buildDecisionAdapter(config, resolvedApiKey, httpClient)),
    ),
  );
