import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../McpToolAccess.ts";
import { SocialReplyBridge } from "../../../social/heartflow/SocialReplyBridge.ts";
import { PersonProfileService } from "../../../social/memory/PersonProfileService.ts";
import { SocialMemoryService } from "../../../social/memory/SocialMemoryService.ts";
import { MaiSocialToolkit } from "./tools.ts";

const handlers = {
  mai_submit_reply_packet: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bridge = yield* SocialReplyBridge;
      return yield* bridge.submitReplyPacket(input);
    }),
  ),

  mai_recall_memory: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const memory = yield* SocialMemoryService;
      const episodes = yield* memory.recallEpisodes({
        query: input.query,
        sessionKey: input.sessionKey,
        limit: input.limit,
      });
      return { episodes };
    }),
  ),

  mai_get_person_profile: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const profiles = yield* PersonProfileService;
      const person = yield* profiles.getPerson(input.personId);
      if (!person) {
        return {
          found: false,
          canonicalName: "",
          trustTier: "untrusted_member",
          rapportScore: 0,
          personaSummary: "",
        };
      }
      return {
        found: true,
        canonicalName: person.canonicalName,
        trustTier: person.trustTier,
        rapportScore: person.rapportScore,
        personaSummary: person.personaSummary,
      };
    }),
  ),

  mai_lookup_jargon: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const memory = yield* SocialMemoryService;
      const matched = yield* memory.matchJargonsInText(input.sessionKey, input.text);
      return {
        jargons: matched.map((j) => ({
          term: j.term,
          meaning: j.meaning,
          usageExample: j.usageExample,
        })),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MaiSocialToolkit.tools>;

export const layer = McpToolAccess.toLayer(MaiSocialToolkit, handlers);
