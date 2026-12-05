import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PersonProfileService } from "../memory/PersonProfileService.ts";
import { SocialMemoryService } from "../memory/SocialMemoryService.ts";

export interface PrefetchInput {
  readonly sessionKey: string;
  readonly targetPersonId: string;
  readonly queryText: string;
  readonly needMemory: boolean;
  readonly needWebFact: boolean;
}

export interface PrefetchResult {
  readonly extraInfoBlock: string;
  readonly expressionHabitsBlock: string;
}

export interface PrefetchServiceShape {
  readonly prefetchForCasualChat: (input: PrefetchInput) => Effect.Effect<PrefetchResult>;
}

export class PrefetchService extends Context.Service<PrefetchService, PrefetchServiceShape>()(
  "t3/social/heartflow/PrefetchService",
) {}

export interface WebSearchConfig {
  readonly endpoint?: string | undefined;
  readonly apiKey?: string | undefined;
}

async function runLightweightWebSearch(
  query: string,
  config: WebSearchConfig,
): Promise<ReadonlyArray<string>> {
  if (!config.endpoint || query.trim().length < 2) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (config.apiKey) {
      headers.authorization = `Bearer ${config.apiKey}`;
    }
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ query: query.slice(0, 120), max_results: 3 }),
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const data = (await response.json()) as {
      results?: ReadonlyArray<{ title?: string; content?: string; snippet?: string }>;
    };
    return (data.results ?? [])
      .slice(0, 3)
      .map((item) => {
        const title = item.title?.trim() ?? "";
        const body = (item.content ?? item.snippet ?? "").trim().slice(0, 180);
        return title && body ? `${title}：${body}` : title || body;
      })
      .filter((line) => line.length > 0);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs orthogonal memory and web-fact retrieval BEFORE calling Replyer,
 * formatting findings into MaiBot's `{extra_info_block}` so fine-tuned `mai_replier`
 * models never need tool-calling syntax.
 */
export const makePrefetchService = (
  webSearchConfig: WebSearchConfig,
): Effect.Effect<PrefetchServiceShape, never, SocialMemoryService | PersonProfileService> =>
  Effect.gen(function* () {
    const memory = yield* SocialMemoryService;
    const profiles = yield* PersonProfileService;

    return {
      prefetchForCasualChat: Effect.fn("PrefetchService.prefetchForCasualChat")(function* (input) {
        const [person, jargons, episodes, webSnippets] = yield* Effect.all(
          [
            profiles.getPerson(input.targetPersonId),
            memory.matchJargonsInText(input.sessionKey, input.queryText),
            input.needMemory
              ? memory.recallEpisodes({
                  query: input.queryText,
                  sessionKey: input.sessionKey,
                  limit: 3,
                })
              : Effect.succeed([]),
            input.needWebFact
              ? Effect.promise(() => runLightweightWebSearch(input.queryText, webSearchConfig))
              : Effect.succeed([]),
          ],
          { concurrency: "unbounded" },
        );

        const extraLines: Array<string> = [];
        if (person && person.personaSummary.length > 0) {
          extraLines.push(`【关于${person.canonicalName}的印象】${person.personaSummary}`);
        }
        if (episodes.length > 0) {
          extraLines.push(
            "【相关往事记忆】\n" + episodes.map((e) => `- ${e.summaryText}`).join("\n"),
          );
        }
        if (webSnippets.length > 0) {
          extraLines.push("【刚刚搜到的最新信息】\n" + webSnippets.map((s) => `- ${s}`).join("\n"));
        }

        const expressionHabitsBlock =
          jargons.length > 0
            ? "【本群常见黑话参考】\n" +
              jargons.map((j) => `- ${j.term}：${j.meaning}`).join("\n")
            : "";

        return {
          extraInfoBlock: extraLines.join("\n\n"),
          expressionHabitsBlock,
        };
      }),
    };
  });

export const layerPrefetchService = (webSearchConfig: WebSearchConfig) =>
  Layer.effect(PrefetchService, makePrefetchService(webSearchConfig));
