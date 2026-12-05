import type {
  MaiPersonaProfile,
  ReplyerPromptProfile,
  ReplyGuidanceLength,
} from "@t3tools/contracts";

export interface RenderReplyPromptInput {
  readonly persona: MaiPersonaProfile;
  readonly isGroup: boolean;
  readonly modelId: string;
  readonly promptProfileOverride: ReplyerPromptProfile;
  readonly promptFiles: ReadonlyMap<string, string>;
  readonly currentTimeLabel: string;
  readonly dialoguePlaceholder: string;
  readonly targetSpeaker?: string | undefined;
  readonly targetContent?: string | undefined;
  readonly extraInfoBlock?: string | undefined;
  readonly expressionHabitsBlock?: string | undefined;
  readonly plannerReasoning?: string | undefined;
  readonly replyLength: ReplyGuidanceLength;
  readonly randomValue?: number | undefined;
}

export interface RenderedReplyPrompt {
  readonly resolvedProfile: "mai_replier" | "standard";
  readonly systemPrompt: string;
  readonly userPromptTemplate: string;
}

const GROUP_GUIDANCE: Record<ReplyGuidanceLength, string> = {
  简短表达:
    "你正在群里聊天，请结合前面的聊天记录给出日常且简短的口语回复，1-2句短句即可，不要长篇大论。",
  正常回复:
    "你正在群里聊天，请把握当前的话题给出日常且口语化的回复，一次聚焦一个话题，不要啰嗦。",
  长回复:
    "你正在群里聊天，请针对当前问题给出较为清晰详细的口语回复，避免机械分点。",
};

const PRIVATE_GUIDANCE: Record<ReplyGuidanceLength, string> = {
  简短表达: "你正在和对方私聊，请给出简短自然的1-2句日常口语回复。",
  正常回复: "你正在和对方私聊，请把握当前话题给出自然亲切的口语回复。",
  长回复: "你正在和对方私聊，请针对对方的问题给出详细但自然的口语回复。",
};

const FALLBACK_USER_TEMPLATE = `{extra_info_block}{expression_habits_block}你正在{scene_label}，下面是正在聊的内容，其中包含聊天记录和图片
其中标注 {bot_name}(你) 的发言是你自己的发言，请注意区分:
{time_block}
{dialogue_prompt}

{reply_target_block}
{planner_reasoning}
{reply_guidance}
{reply_style}
请注意不要输出多余内容(包括不必要的前后缀、冒号、括号、表情包标记或@等)，只输出发言内容就好。
现在，你说：`;

/** Matches MaiBot's `replyer-prompt-profiles.md` detection rule for fine-tuned Mai Replier checkpoints. */
export function resolveReplyerPromptProfile(
  modelId: string,
  override: ReplyerPromptProfile,
): "mai_replier" | "standard" {
  if (override !== "auto") return override;
  const lower = modelId.trim().toLowerCase();
  if (
    lower.includes("mai_replier") ||
    lower.includes("mai-replier") ||
    lower === "v2p1-contract" ||
    lower === "v2p1-raw"
  ) {
    return "mai_replier";
  }
  return "standard";
}

export function buildIdentityText(persona: MaiPersonaProfile): string {
  const aliasPart =
    persona.aliasNames.length > 0 ? `，也有人叫你${persona.aliasNames.join("、")}` : "";
  return `你的名字是${persona.botNickname}${aliasPart}。\n${persona.personality}`.trim();
}

export function pickEffectiveReplyStyle(
  persona: MaiPersonaProfile,
  randomValue = Math.random(),
): string {
  if (
    persona.multipleReplyStyle.length > 0 &&
    persona.multipleProbability > 0 &&
    randomValue < persona.multipleProbability
  ) {
    const index = Math.floor(
      ((randomValue / persona.multipleProbability) % 1) * persona.multipleReplyStyle.length,
    );
    return persona.multipleReplyStyle[index] ?? persona.replyStyle;
  }
  return persona.replyStyle;
}

function interpolateTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.hasOwn(vars, key) ? vars[key]! : match,
  );
}

export function renderReplyPrompt(input: RenderReplyPromptInput): RenderedReplyPrompt {
  const resolvedProfile = resolveReplyerPromptProfile(input.modelId, input.promptProfileOverride);
  const sceneKey = input.isGroup ? "group" : "private";
  const isMaiReplier = resolvedProfile === "mai_replier";

  const systemTemplateName = isMaiReplier
    ? `reply_mai_replier_${sceneKey}_system`
    : `reply_${sceneKey}_system`;
  const userTemplateName = isMaiReplier
    ? `reply_${sceneKey}_mai_replier`
    : `reply_${sceneKey}`;

  const identity = buildIdentityText(input.persona);
  const chatAttentionBlock = isMaiReplier
    ? ""
    : input.isGroup
      ? input.persona.groupChatPrompt
      : input.persona.privateChatPrompts;

  const rawSystemTemplate = input.promptFiles.get(systemTemplateName) ?? "{identity}\n{chat_attention_block}";
  const systemPrompt = interpolateTemplate(rawSystemTemplate, {
    identity,
    chat_attention_block: chatAttentionBlock,
    attention_drift_block: "",
  }).trim();

  const replyTargetBlock =
    input.targetSpeaker && input.targetContent
      ? `现在${input.targetSpeaker}说的：${input.targetContent.slice(0, 300)}。引起了你的注意。`
      : "";

  const extraInfoBlock =
    input.extraInfoBlock && input.extraInfoBlock.trim().length > 0
      ? `${input.extraInfoBlock.trim()}\n\n`
      : "";

  // Mai Replier fine-tuned checkpoints stay clean of injected expression habit lists.
  const expressionHabitsBlock =
    !isMaiReplier && input.expressionHabitsBlock && input.expressionHabitsBlock.trim().length > 0
      ? `${input.expressionHabitsBlock.trim()}\n\n`
      : "";

  const guidanceMap = input.isGroup ? GROUP_GUIDANCE : PRIVATE_GUIDANCE;
  const replyStyle = pickEffectiveReplyStyle(input.persona, input.randomValue);

  const rawUserTemplate = input.promptFiles.get(userTemplateName) ?? FALLBACK_USER_TEMPLATE;
  const userPromptTemplate = interpolateTemplate(rawUserTemplate, {
    scene_label: input.isGroup ? "qq群里聊天" : "私聊",
    bot_name: input.persona.botNickname,
    extra_info_block: extraInfoBlock,
    expression_habits_block: expressionHabitsBlock,
    time_block: `当前时间：${input.currentTimeLabel}`,
    dialogue_prompt: input.dialoguePlaceholder,
    reply_target_block: replyTargetBlock,
    planner_reasoning: input.plannerReasoning?.trim() ?? "",
    reply_guidance: guidanceMap[input.replyLength],
    reply_style: replyStyle,
  });

  return {
    resolvedProfile,
    systemPrompt,
    userPromptTemplate,
  };
}
