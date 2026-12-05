import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";
import { makeSocialMemoryService } from "./SocialMemoryService.ts";
import { openSocialSqlite, SocialSqlite } from "./SocialSqlite.ts";

describe("SocialSqlite & SocialMemoryService", () => {
  it("stores and recalls episodic memories and group jargons in isolated sqlite", async () => {
    const handle = openSocialSqlite(":memory:");
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const memory = yield* makeSocialMemoryService;
          yield* memory.recordEpisode({
            sessionKey: "onebot:group:1001",
            involvedPersonIds: ["onebot:42"],
            summaryText: "老王在群里立下flag说考不上就女装",
          });
          yield* memory.upsertJargon({
            scopeSessionKey: "onebot:group:1001",
            term: "赛博女装",
            meaning: "老王每次立flag后的保留节目",
          });

          const episodes = yield* memory.recallEpisodes({
            query: "女装",
            sessionKey: "onebot:group:1001",
          });
          const jargons = yield* memory.matchJargonsInText(
            "onebot:group:1001",
            "今晚看赛博女装吗",
          );

          expect(episodes.length).toBe(1);
          expect(episodes[0]?.summaryText).toContain("老王");
          expect(jargons.length).toBe(1);
          expect(jargons[0]?.term).toBe("赛博女装");
        }).pipe(Effect.provideService(SocialSqlite, handle)),
      );
    } finally {
      handle.db.close();
    }
  });
});
