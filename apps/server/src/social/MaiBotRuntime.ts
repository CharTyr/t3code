import type { MaiBotRuntimeConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { parse as parseToml } from "smol-toml";
import {
  buildDecisionAdapter,
  layerFromAdapter,
} from "./decision/DecisionGateService.ts";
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

/**
 * Loads `<stateDir>/maibot/config.toml` if present. Returns null when MaiBot mode is not configured
 * so standard T3 Code & T3 Connect servers run with zero overhead.
 */
export function loadMaiBotRuntimeConfigFile(stateDir: string): MaiBotRuntimeConfig | null {
  const configPath = NodePath.join(stateDir, "maibot", "config.toml");
  if (!NodeFs.existsSync(configPath)) return null;
  const raw = parseToml(NodeFs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  if (raw.enabled !== true) return null;
  return raw as unknown as MaiBotRuntimeConfig;
}

/**
 * Composes the full T3-MaiBot runtime layer (social.sqlite + Decision Gate + Prefetch +
 * Dual-Mode Replyer + HeartFlowCoordinator + IdleMemoryDistiller + OneBot NapCat driver).
 */
export function makeMaiBotRuntimeLayer(options: MaiBotBootstrapOptions) {
  const socialDbPath = NodePath.join(options.stateDir, "social.sqlite");
  const personaBundle = loadMaiPersonaBundle(options.config.personaPackDir);
  const decisionAdapter = buildDecisionAdapter(
    options.config.decisionGate,
    options.decisionApiKey,
  );

  let coordinatorRef: { readonly ingestInbound: (msg: Parameters<OneBotNapCatDriver["start"]>[0] extends never ? never : any) => Effect.Effect<void> } | null = null;

  const napCatDriver = new OneBotNapCatDriver(
    {
      wsUrl: options.config.oneBotWsUrl ?? "ws://127.0.0.1:3001",
      accessToken: options.config.oneBotAccessToken,
      botSelfId: options.config.botPlatformUserId,
    },
    (message) => {
      if (!coordinatorRef) return;
      void Effect.runPromise(
        coordinatorRef.ingestInbound(message).pipe(Effect.catch(() => Effect.void)),
      );
    },
  );

  const dbLayer = layerSocialSqlite(socialDbPath);
  const profileLayer = layerPersonProfileService({
    ownerPlatformUserIds: options.config.ownerPlatformUserIds,
    trustedPlatformUserIds: options.config.trustedPlatformUserIds,
  }).pipe(Layer.provide(dbLayer));
  const memoryLayer = layerSocialMemoryService.pipe(Layer.provide(dbLayer));
  const bufferLayer = layerSocialBufferStore.pipe(Layer.provide(dbLayer));
  const decisionLayer = layerFromAdapter(decisionAdapter);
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

  const driverLifecycle = Layer.scopedDiscard(
    Effect.gen(function* () {
      const coordinator = yield* HeartFlowCoordinator;
      coordinatorRef = coordinator;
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
}
