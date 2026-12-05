import type { MaiPersonaProfile } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { renderReplyPrompt, resolveReplyerPromptProfile } from "./MaiPromptRenderer.ts";

const SAMPLE_PERSONA: MaiPersonaProfile = {
  name: "default",
  botNickname: "麦麦",
  aliasNames: ["麦子"],
  personality: "女大学生，平时上网水群。",
  behaviorStyle: "不强行找话题。",
  replyStyle: "贴吧风短句。",
  multipleReplyStyle: ["只回两个字"],
  multipleProbability: 0.2,
  groupChatPrompt: "群聊背景提示",
  privateChatPrompts: "私聊背景提示",
};

describe("MaiPromptRenderer", () => {
  it("auto-detects mai_replier fine-tuned checkpoints and strips extra system blocks", () => {
    expect(resolveReplyerPromptProfile("tcmofashi/mai_replier_9b_v3", "auto")).toBe("mai_replier");
    expect(resolveReplyerPromptProfile("gemini-2.5-flash", "auto")).toBe("standard");

    const rendered = renderReplyPrompt({
      persona: SAMPLE_PERSONA,
      isGroup: true,
      modelId: "mai_replier_9b_v3",
      promptProfileOverride: "auto",
      promptFiles: new Map(),
      currentTimeLabel: "2026-12-05 19:30:00",
      dialoguePlaceholder: "__DLG__",
      extraInfoBlock: "【最新搜索】怪猎更新了",
      expressionHabitsBlock: "【黑话】不应注入特调模型",
      replyLength: "简短表达",
      randomValue: 0.9,
    });

    expect(rendered.resolvedProfile).toBe("mai_replier");
    expect(rendered.systemPrompt).not.toContain("群聊背景提示");
    expect(rendered.userPromptTemplate).toContain("【最新搜索】怪猎更新了");
    expect(rendered.userPromptTemplate).not.toContain("不应注入特调模型");
  });
});
