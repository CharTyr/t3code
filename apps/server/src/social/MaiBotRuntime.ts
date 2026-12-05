import type { MaiBotRuntimeConfig, SocialInboundMessage } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import { parse as parseToml } from "smol-toml";
import { layerDecisionGate } from "./decision/DecisionGateService.ts";
import {
  HeartFlowCoordinator,
  layerHeartFlowCoordinator,
  type PlannerDispatchAdapter,
} from "./heartflow/HeartFlowCoordinator.ts";
import { layerPrefetchService } from "./heartflow/PrefetchService.ts";
import { layerSocialBufferStore } from "./heartflow/SocialBufferStore.ts";
import { layerSocialReplyBridge } from "./heartflow/SocialReplyBridge.ts";
import { OneBotNapCatDriver } from "./im/OneBotNapCatDriver.ts";
import { layerIdleMemoryDistiller } from "./memory/IdleMemoryDistiller.ts";
import { layerPersonProfileService } from "./memory/PersonProfileService.ts";
import { layerSocialMemoryService } from "./memory/SocialMemoryService.ts";
import { layerSocialSqlite } from "./memory/SocialSqlite.ts";
import { loadMaiPersonaBundle } from "./persona/MaiConfigLoader.ts";
import { layerReplyerClient } from "./replyer/ReplyerClient.ts";

export interface MaiBotBootstrapOptions {
  readonly stateDir: string;
  readonly config: MaiBotRuntimeConfig;
  readonly decisionApiKey: string;
  readonly primaryReplyerApiKey: string;
  readonly fallbackReplyerApiKey?: string | undefined;
  readonly plannerDispatch: PlannerDispatchAdapter;
}

export const loadMaiBotRuntimeConfigFile = Effect.fn(
  "MaiBotRuntime.loadMaiBotRuntimeConfigFile",
)(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = path.join(stateDir, "maibot", "config.toml");
  const exists = yield* fs.exists(configPath).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return null;
  const rawText = yield* fs.readFileString(configPath).pipe(Effect.orElseSucceed(() => ""));
  if (rawText.trim().length === 0) return null;
  const raw = parseToml(rawText) as Record<string, unknown>;
  if (raw.enabled !== true) return null;
  return raw as unknown as MaiBotRuntimeConfig;
});

export function makeMaiBotRuntimeLayer(options: MaiBotBootstrapOptions) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const socialDbPath = path.join(options.stateDir, "social.sqlite");
      const personaBundle = yield* loadMaiPersonaBundle(options.config.personaPackDir);
      const inboundQueue = yield* Queue.unbounded<SocialInboundMessage>();

      const napCatDriver = new OneBotNapCatDriver(
        {
          wsUrl: options.config.oneBotWsUrl ?? "ws://127.0.0.1:3001",
          accessToken: options.config.oneBotAccessToken,
          botSelfId: options.config.botPlatformUserId,
        },
        (message) => {
          Queue.offerUnsafe(inboundQueue, message);
        },
        fs,
      );

      const dbLayer = layerSocialSqlite(socialDbPath);
      const profileLayer = layerPersonProfileService({
        ownerPlatformUserIds: options.config.ownerPlatformUserIds,
        trustedPlatformUserIds: options.config.trustedPlatformUserIds,
      }).pipe(Layer.provide(dbLayer));
      const memoryLayer = layerSocialMemoryService.pipe(Layer.provide(dbLayer));
      const bufferLayer = layerSocialBufferStore.pipe(Layer.provide(dbLayer));
      const decisionLayer = layerDecisionGate(options.config.decisionGate, options.decisionApiKey);
      const prefetchLayer = layerPrefetchService({
        endpoint: options.config.webSearchEndpoint,
        apiKey: options.config.webSearchApiKey,
      }).pipe(Layer.provide(Layer.mergeAll(memoryLayer, profileLayer)));
      const replyerLayer = layerReplyerClient({
        primary: options.config.primaryReplyer,
        primaryApiKey: options.primaryReplyerApiKey,
        fallback: options.config.fallbackReplyer,
        fallbackApiKey: options.fallbackReplyerApiKey,
      });

      const bridgeLayer = layerSocialReplyBridge({
        personaBundle,
        transport: napCatDriver,
        botPlatformUserId: options.config.botPlatformUserId,
        defaultBaseThreshold: options.config.defaultBaseThreshold,
      }).pipe(
        Layer.provide(Layer.mergeAll(bufferLayer, memoryLayer, replyerLayer, decisionLayer)),
      );

      const coordinatorLayer = layerHeartFlowCoordinator({
        personaBundle,
        transport: napCatDriver,
        plannerDispatch: options.plannerDispatch,
        botPlatformUserId: options.config.botPlatformUserId,
        debounceWindowMs: options.config.debounceWindowMs,
        defaultBaseThreshold: options.config.defaultBaseThreshold,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            bufferLayer,
            profileLayer,
            memoryLayer,
            decisionLayer,
            prefetchLayer,
            replyerLayer,
            bridgeLayer,
          ),
        ),
      );

      const distillerLayer = layerIdleMemoryDistiller.pipe(
        Layer.provide(Layer.mergeAll(dbLayer, memoryLayer, profileLayer)),
      );

      const driverLifecycle = Layer.effectDiscard(
        Effect.gen(function* () {
          const coordinator = yield* HeartFlowCoordinator;
          yield* Effect.forever(
            Queue.take(inboundQueue).pipe(
              Effect.flatMap((message) => coordinator.ingestInbound(message)),
            ),
          ).pipe(Effect.forkScoped);

          yield* Effect.acquireRelease(
            Effect.sync(() => {
              if (options.config.oneBotWsUrl) {
                napCatDriver.start();
              }
            }),
            () =>
              Effect.sync(() => {
                napCatDriver.stop();
              }),
          );
        }),
      ).pipe(Layer.provide(coordinatorLayer));

      return Layer.mergeAll(
        dbLayer,
        profileLayer,
        memoryLayer,
        bufferLayer,
        decisionLayer,
        prefetchLayer,
        replyerLayer,
        bridgeLayer,
        coordinatorLayer,
        distillerLayer,
        driverLifecycle,
      );
    }),
  );
}
