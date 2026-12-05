import { OrchestratorMcpFailure, SubmitReplyPacketInput } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { SocialReplyBridge } from "../../../social/heartflow/SocialReplyBridge.ts";
import { PersonProfileService } from "../../../social/memory/PersonProfileService.ts";
import { SocialMemoryService } from "../../../social/memory/SocialMemoryService.ts";

const SubmitReplyPacketTool = Tool.make("mai_submit_reply_packet", {
  description:
    "Submit structured objective facts and stance to the MaiBot Replyer so it can speak in persona to the group or private chat. Never write chat prose directly to the user; always pass concise facts here.",
  parameters: SubmitReplyPacketInput,
  success: Schema.Struct({
    delivered: Schema.Boolean,
    summary: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SocialReplyBridge,
  ],
})
  .annotate(Tool.Title, "Submit MaiBot reply packet")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const RecallMemoryTool = Tool.make("mai_recall_memory", {
  description: "Search long-term episodic memories from past group or private chats.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1)),
    sessionKey: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
  }),
  success: Schema.Struct({
    episodes: Schema.Array(
      Schema.Struct({
        episodeId: Schema.String,
        sessionKey: Schema.String,
        summaryText: Schema.String,
        occurredAt: Schema.Number,
        score: Schema.Number,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SocialMemoryService,
  ],
})
  .annotate(Tool.Title, "Recall MaiBot episodic memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GetPersonProfileTool = Tool.make("mai_get_person_profile", {
  description: "Fetch the cross-group persona summary, trust tier, and rapport score of a chat participant.",
  parameters: Schema.Struct({
    personId: Schema.String.check(Schema.isMinLength(1)),
  }),
  success: Schema.Struct({
    found: Schema.Boolean,
    canonicalName: Schema.String,
    trustTier: Schema.String,
    rapportScore: Schema.Number,
    personaSummary: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PersonProfileService,
  ],
})
  .annotate(Tool.Title, "Get MaiBot person profile")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LookupJargonTool = Tool.make("mai_lookup_jargon", {
  description: "Look up in-group slang and jargon definitions matching the given text.",
  parameters: Schema.Struct({
    sessionKey: Schema.String.check(Schema.isMinLength(1)),
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  success: Schema.Struct({
    jargons: Schema.Array(
      Schema.Struct({
        term: Schema.String,
        meaning: Schema.String,
        usageExample: Schema.String,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SocialMemoryService,
  ],
})
  .annotate(Tool.Title, "Lookup MaiBot group jargon")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const MaiSocialToolkit = Toolkit.make(
  SubmitReplyPacketTool,
  RecallMemoryTool,
  GetPersonProfileTool,
  LookupJargonTool,
);
