import type { MaiPersonaProfile } from "@t3tools/contracts";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { parse as parseToml } from "smol-toml";

export interface LoadedPersonaBundle {
  readonly active: MaiPersonaProfile;
  readonly profiles: ReadonlyArray<MaiPersonaProfile>;
  readonly promptFiles: ReadonlyMap<string, string>;
}

const DEFAULT_PERSONA: MaiPersonaProfile = {
  name: "default",
  botNickname: "麦麦",
  aliasNames: ["麦子"],
  personality: "日常上网聊天的群友，性格自然真实，说话简短直接，不装客服也不写长篇大论。",
  behaviorStyle: "有感兴趣的话题或被点名时自然接话，没话题时安静潜水，不强行找话题。",
  replyStyle: "风格平淡简短，口语化，视情况省略主语，不使用 Markdown 列表和客套话。",
  multipleReplyStyle: [],
  multipleProbability: 0,
  groupChatPrompt: "",
  privateChatPrompts: "",
};

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): Array<string> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && !Number.isNaN(value) ? value : fallback;
}

function scanPromptDirectory(dir: string, out: Map<string, string>): void {
  if (!NodeFs.existsSync(dir)) return;
  for (const entry of NodeFs.readdirSync(dir, { withFileTypes: true })) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanPromptDirectory(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".prompt")) {
      const key = entry.name.slice(0, -".prompt".length);
      out.set(key, NodeFs.readFileSync(full, "utf8"));
    }
  }
}

/**
 * Loads an original MaiBot `bot_config.toml` and optional `prompts/` pack directory at runtime.
 * Falls back cleanly to a minimal built-in persona when no external pack is mounted.
 */
export function loadMaiPersonaBundle(packDir?: string): LoadedPersonaBundle {
  const promptFiles = new Map<string, string>();
  if (!packDir || !NodeFs.existsSync(packDir)) {
    return { active: DEFAULT_PERSONA, profiles: [DEFAULT_PERSONA], promptFiles };
  }

  scanPromptDirectory(NodePath.join(packDir, "prompts"), promptFiles);

  const botConfigPath = NodePath.join(packDir, "bot_config.toml");
  if (!NodeFs.existsSync(botConfigPath)) {
    return { active: DEFAULT_PERSONA, profiles: [DEFAULT_PERSONA], promptFiles };
  }

  const raw = parseToml(NodeFs.readFileSync(botConfigPath, "utf8")) as Record<string, unknown>;
  const botSection = (raw.bot as Record<string, unknown> | undefined) ?? {};
  const personalitySection = (raw.personality as Record<string, unknown> | undefined) ?? {};
  const chatSection = (raw.chat as Record<string, unknown> | undefined) ?? {};
  const chatReplyStyle = (chatSection.reply_style as Record<string, unknown> | undefined) ?? {};

  const botNickname = asString(botSection.nickname, DEFAULT_PERSONA.botNickname);
  const aliasNames = asStringArray(botSection.alias_names);

  const active: MaiPersonaProfile = {
    name: asString(personalitySection.selected_profile, "active") || "active",
    botNickname,
    aliasNames: aliasNames.length > 0 ? aliasNames : DEFAULT_PERSONA.aliasNames,
    personality: asString(personalitySection.personality, DEFAULT_PERSONA.personality),
    behaviorStyle: asString(personalitySection.behavior_style, DEFAULT_PERSONA.behaviorStyle),
    replyStyle: asString(personalitySection.reply_style, DEFAULT_PERSONA.replyStyle),
    multipleReplyStyle: asStringArray(personalitySection.multiple_reply_style),
    multipleProbability: Math.max(
      0,
      Math.min(1, asNumber(personalitySection.multiple_probability, 0)),
    ),
    groupChatPrompt: asString(chatReplyStyle.group_chat_prompt, ""),
    privateChatPrompts: asString(chatReplyStyle.private_chat_prompts, ""),
  };

  const rawProfiles = Array.isArray(personalitySection.profiles)
    ? (personalitySection.profiles as Array<Record<string, unknown>>)
    : [];

  const profiles: Array<MaiPersonaProfile> = rawProfiles
    .filter((p) => typeof p?.name === "string" && p.name.trim().length > 0)
    .map((p) => ({
      name: asString(p.name),
      botNickname,
      aliasNames: active.aliasNames,
      personality: asString(p.personality, active.personality),
      behaviorStyle: asString(p.behavior_style, active.behaviorStyle),
      replyStyle: asString(p.reply_style, active.replyStyle),
      multipleReplyStyle: asStringArray(p.multiple_reply_style),
      multipleProbability: Math.max(0, Math.min(1, asNumber(p.multiple_probability, 0))),
      groupChatPrompt: asString(p.group_chat_prompt, active.groupChatPrompt),
      privateChatPrompts: asString(p.private_chat_prompts, active.privateChatPrompts),
    }));

  if (!profiles.some((p) => p.name === active.name)) {
    profiles.unshift(active);
  }

  return { active, profiles, promptFiles };
}
