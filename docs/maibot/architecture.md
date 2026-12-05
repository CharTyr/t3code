# T3-MaiBot 架构设计规范（工程实现版 · 供编码 Agent 执行）

- **产品体验导读**：[《T3-MaiBot 产品与机制导读手册（直观白话版）》](./README.md)
- **基座仓库**：[CharTyr/t3code](https://github.com/CharTyr/t3code)（MIT License，基于 Effect-TS 事件溯源控制面）
- **人设与特调模型兼容**：原生兼容 [Mai-with-u/MaiBot](https://github.com/Mai-with-u/MaiBot) 的 `bot_config.toml` 人设结构、`.prompt` 占位符体系，以及社区特调回复器模型（如 [tcmofashi/mai_replier-9b-v3](https://huggingface.co/tcmofashi/mai_replier-9b-v3)，Apache-2.0）
- **核心范式**：`System-1 判别式门控（Jev / Gemini Decision 1）` + `快/中/慢三车道正交预取` + `System-2 满血 Agent 规划器（OrchestratorV2）` + `原版双模式 Replyer（通用大模型 / Mai Replier 特调模型）` + `T3 Connect 跨环境协同`

## 1. 架构目标与五条核心铁律

1. **Wire 协议只增不改（Additive-Only Wire Compatibility）**
   严禁破坏 [`packages/contracts`](../../packages/contracts) 中现有的 `OrchestrationV2` 事件、WebSocket RPC 签名、[`relay.ts`](../../packages/contracts/src/relay.ts) 及 DPoP（ES256）/ Ed25519 握手逻辑。社交会话映射为标准 `Project` 与带 [`threadTags.ts`](../../packages/contracts/src/threadTags.ts) 标签的标准 `Thread`，确保原版 iOS/Android 客户端、托管网页端及 `PeerLinks` 零修改互通。
2. **高频社交流水与核心 EventStore 物理隔离（Storage Split）**
   日常水群消息写入同级独立的 `social.sqlite` 环形缓冲池，绝不逐条刷入 [`EventSink.ts`](../../apps/server/src/orchestration-v2/EventSink.ts)；仅在进入慢道满血 Planner 时打包单条场景帧推入 `Orchestrator.ts`。
3. **100% 保护“麦麦特调模型（Mai Replier）”的微调分布（Pure-Text Retro Format）**
   特调模型（如基于 Qwen3.5-9B 微调的 `mai_replier_9b_v3`）严格依赖**复古双消息模板（`System` 纯人设 + `User` 完整聊天流与图文交错嵌入）**、**关闭思维链（`enable_thinking: false`）** 且 **只输出纯文本发言正文**。因此：
   - **严禁强迫 Replyer 输出 JSON 或挂载 Function Calling 工具**（否则会破坏特调模型微调权重）；
   - 引用哪条消息、是否附带表情包由前置 `DecisionGateService` 并行判定，多气泡切分由后置 `BubbleSplitter.ts` 按标点与字数规则完成；
   - 中道联网与记忆检索统一在**调用 Replyer 之前**由服务端前置执行，检索摘要直接填入原版模板的 `{extra_info_block}` 槽位。
4. **原版人设与提示词外部热挂载（Runtime Persona & Prompt Pack）**
   服务端内置兼容原版占位符语法的模板引擎与 `bot_config.toml` 解析器，支持直接将原版 MaiBot 的 `prompts/` 目录与 `bot_config.toml` 放入运行时数据目录（如 `userdata/maibot-pack/`）原样加载运行——既一字不差沿用原版系统提示词、人设配置与 `profiles` 备选人设库，又避免将 GPL-3.0 文本静态打包进 MIT 源码仓库。
5. **多租户社交安全硬栏杆（Hardware-Grade Social Gate）**
   通过 `Decision` 前置 `injectionRisk` 一票否决 + [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts) 信任分级工具剥离 + 跨机 [`PeerLinks.ts`](../../apps/server/src/peer/PeerLinks.ts) 受限 `linkOrigin` 围栏实施物理隔离。

## 2. Monorepo 模块划分与挂载边界

| 模块路径 | 层级归属 | 核心职责与设计说明 | 对上游现有文件的触碰程度 |
| :--- | :--- | :--- | :--- |
| `packages/contracts/src/decisionGate.ts` | 协议契约层 | 定义判别式模型三原语（`Noul` / `Choice` / `Score`）、正交预取掩码、表情包联动信号 | 纯新增文件，在 `index.ts` 增量导出 |
| `packages/contracts/src/social.ts` | 协议契约层 | 定义人设档案（对齐 `PersonalityConfig`）、`FactPacket`、特调模型端点配置与管理 RPC | 纯新增文件，向 `rpc.ts` 追加可选命名空间 `social.*` |
| `packages/decision-{core,gemini,jev}` | 判别模型包 | 封装 Google [Gemini Decision 1](https://aistudio.google.com/docs/models/gemini-decision-1) 与 TypeSafe [Jev](https://docs.typesafe.ai/introduction/quickstart) 单遍前向客户端 | 纯新增 Workspace 包 |
| `apps/server/src/social/persona/` | 人设与模板引擎 | `MaiConfigLoader.ts`（直读 `bot_config.toml` 的 `personality` / `reply_style` / `profiles` 热切换）、`MaiPromptRenderer.ts`（完整支持原版 `.prompt` 占位符与 `multiple_reply_style` 概率抽签） | 纯新增目录 |
| `apps/server/src/social/replyer/` | 双模回复器层 | `ReplyerClient.ts`（支持 OpenAI/vLLM 兼容端点接入 `mai_replier` 特调模型及常规模型）、`RetroVisualInterleaver.ts`（近 3 图 `640px` / 旧图 `128px` 交错嵌入）、`BubbleSplitter.ts`、`StaleGuard.ts` | 纯新增目录 |
| `apps/server/src/social/heartflow/` | 心流与预取层 | `SocialBufferStore.ts`、`WillingnessPolicy.ts`、`PrefetchService.ts`（前置搜网与记忆召回，组装 `{extra_info_block}`）、`HeartFlowCoordinator.ts` | 纯新增目录 |
| `apps/server/src/social/im/` | 社交网关层 | `OneBotNapCatDriver.ts`、`TelegramDriver.ts`、`OutboundBubbleDispatcher.ts` | 纯新增目录，在 [`serverRuntimeStartup.ts`](../../apps/server/src/serverRuntimeStartup.ts) 挂载 |
| `apps/server/src/social/memory/` | 认知与画像层 | `SocialSqlite.ts`、`PersonProfileService.ts`、`SocialMemoryService.ts`、`IdleMemoryDistiller.ts` | 纯新增目录 |
| `apps/server/src/mcp/toolkits/social/` | 内置 MCP 工具集 | `MaiSocialToolkit.ts`：暴露 `submit_reply_packet`、`recall_memory`、`get_person_profile`、`lookup_jargon` | 在 `resolveAgentTools.ts` 与 [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts) 注册 |

## 3. 原版人设体系与“麦麦特调模型”精确适配规范

### 3.1 人设配置 1:1 映射（兼容 `bot_config.toml`）

`MaiConfigLoader.ts` 直接支持导入或编辑原版 MaiBot 的完整人设字段，并按职能分发给各子模块：
- **`nickname` + `alias_names` + `personality`**：拼装为 `{identity}`，注入 Replyer 的 `System` 消息。
- **`behavior_style`**：作为角色行动准则注入 `DecisionGateService` 的 `state.persona_behavior`，让 0.2s 门控在判断 `worthSpeaking` 时严格遵循该人设的接话习惯（例如“不会没话题硬找话题”）。
- **`reply_style` + `multiple_reply_style` + `multiple_probability`**：每次调用 Replyer 前按 `multiple_probability` 抽签决定是否临时替换为某条备用表达风格（如贴吧短句、1-2 字极简回复、文言风等），填入 `{reply_style}`。
- **`profiles` + `selected_profile`**：完整保留原版多人设预设库与原子热切换机制。

### 3.2 双模式 Prompt Profile 自动路由（`mai_replier` vs `standard`）

完全对齐原版 `reply_prompt.py` 与 `replyer-prompt-profiles.md` 判定规则：当所选 Replyer 模型的 `modelId` 包含 `mai_replier`、`mai-replier` 或等于 `v2p1-contract` / `v2p1-raw` 时，自动切换至 **Mai Replier 特调模式**：

| 维度 | `mai_replier` 特调模型模式（如 `mai_replier_9b_v3`） | `standard` 通用大模型模式（Gemini / Claude / DeepSeek） |
| :--- | :--- | :--- |
| **System 模板** | `reply_mai_replier_{group\|private}_system`（仅含纯 `{identity}`，不塞额外注意力噪声） | `reply_{group\|private}_system`（含 `{identity}` + `{chat_attention_block}` + `{attention_drift_block}`） |
| **User 模板** | `reply_{group\|private}_mai_replier`（严格对齐训练语料的 `[HH:MM:SS] 发言人 说：内容` 行格式与 `现在，你说：` 结尾） | `reply_{group\|private}`（注入 `{expression_habits_block}` 群黑话与补充约束） |
| **多模态图片排布** | `RetroVisualInterleaver` 将 `user.content` 拆为交替的 `text` 与 `image_url` 数组，图片紧跟对应历史发言行；最近 3 张长边缩至 `640px`，第 4 张起缩至 `128px` | 同左（支持多模态模型原位看图接梗） |
| **推理与采样参数** | 强制传递 `chat_template_kwargs: { enable_thinking: false }`，`temperature: 0.7`，`top_p: 0.95`，`repetition_penalty: 1.15`，`max_tokens: 256`，`stop_token_ids: [248046, 248044]` | 按通用模型预设，关闭冗长思维链 |
| **输出与后处理** | **单段纯文本口语直出**，由 `BubbleSplitter.ts` 切分多气泡，结合门控 `attachSticker` 决策配发表情包 | 同样采用纯文本直出 + 统一后处理切句，保证两套模型无缝热插拔 |

### 3.3 适配特调模型后的三车道完整数据流

为了不在 Replyer 内部挂工具破坏 `mai_replier` 的输入分布，二档中道的“联网搜索”与“查记忆”统一前置为 **`PrefetchService`**：

```mermaid
flowchart TD
    IM["IM 入站批次 (NapCat / TG)"] --> L0["L0 防抖与规则预筛 (social.sqlite)"]
    L0 --> Gate["L1 DecisionGateService (Jev / Gemini Decision 1 单遍前向)"]

    Gate -->|"depth = none 或 worthSpeaking < T_eff"| Hold["保持沉默"]
    Gate -->|"depth = sticker_only"| Sticker["超快道: 本地匹配表情包直发"]
    Gate -->|"depth = casual_chat 且无预取"| Fast["快道: 直接拼装原版模板调 Replyer"]
    Gate -->|"depth = casual_chat 且 needMemory/needWebFact 命中"| Prefetch["中道前置预取: 向量查记忆 + 快速搜索 API 提取摘要"]
    Gate -->|"depth = agent_task"| Slow["慢道: 推入 OrchestratorV2 跑满血 Coding Agent"]

    Prefetch -->|"将检索结果填入 {extra_info_block}"| Replyer["双模 ReplyerClient (自动识别 mai_replier 特调模型 / 通用模型)"]
    Fast --> Replyer
    Slow -->|"isHeavyTask >= 0.60 并行发过渡语"| Replyer
    Slow -->|"Planner 调用 submit_reply_packet 填入 {planner_reasoning}"| Replyer

    Replyer -->|"纯文本发言正文"| Post["BubbleSplitter 切分短句 + 合并门控配图 + StaleGuard 挂引用发出"]
```

- **中道搜索词怎么来（无需改特调模型）**：当 `DecisionGateService` 判定 `needWebFact.noul >= 0.50` 时，`PrefetchService` 直接提取 `targetMessageSlot` 原句请求搜索 API，将前 3 条结果摘要格式化后填入原版模板顶部的 `{extra_info_block}`；本地记忆召回同理填入 `{extra_info_block}`。
- **慢道事实包怎么喂给特调模型**：当 `OrchestratorV2` 里的满血 Coding Agent 跑完任务调用 `submit_reply_packet(facts, stance)` 时，服务端把 `facts` 与 `stance` 渲染为原版模板里的 `{planner_reasoning}`，特调模型读完就能用麦麦本色语气把技术结论说出来。

## 4. 核心接口契约更新（`packages/contracts/src/`）

### 4.1 判别门控契约（新增配图与回复力度信号）

```typescript
import * as Schema from "effect/Schema";

export const ReplyGuidanceLength = Schema.Literals([
  "简短表达",
  "正常回复",
  "长回复",
]);

export const SocialGateEvaluation = Schema.Struct({
  worthSpeaking: Schema.Struct({ noul: Schema.Number }),
  executionDepth: Schema.Struct({
    choice: Schema.Literals(["none", "sticker_only", "casual_chat", "agent_task", "steer_active"]),
    confidence: Schema.Number,
  }),
  needMemory: Schema.Struct({ noul: Schema.Number }),
  needWebFact: Schema.Struct({ noul: Schema.Number }),
  replyLength: Schema.Struct({
    choice: ReplyGuidanceLength,
    confidence: Schema.Number,
  }),
  attachStickerWithText: Schema.Struct({ noul: Schema.Number }),
  socialStance: Schema.Struct({
    choice: Schema.Literals([
      "casual_agree",
      "light_tease",
      "curious_ask",
      "warm_comfort",
      "answer_briefly",
      "polite_deflect",
      "ack_working",
    ]),
    confidence: Schema.Number,
  }),
  targetMessageSlot: Schema.String,
  isHeavyTask: Schema.Struct({ noul: Schema.Number }),
  injectionRisk: Schema.Struct({ noul: Schema.Number }),
  latencyMs: Schema.Number,
});
```

### 4.2 Replyer 端点与特调模型配置契约

```typescript
import * as Schema from "effect/Schema";
import { SecretReference } from "./secretReference.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ReplyerEndpointConfig = Schema.Struct({
  baseUrl: TrimmedNonEmptyString,
  modelId: TrimmedNonEmptyString,
  apiKeySecretRef: Schema.NullOr(SecretReference),
  promptProfile: Schema.Literals(["auto", "mai_replier", "standard"]),
  temperature: Schema.Number,
  topP: Schema.Number,
  repetitionPenalty: Schema.Number,
  maxTokens: Schema.Int,
});
export type ReplyerEndpointConfig = typeof ReplyerEndpointConfig.Type;

export const MaiPersonaProfile = Schema.Struct({
  name: TrimmedNonEmptyString,
  botNickname: TrimmedNonEmptyString,
  aliasNames: Schema.Array(TrimmedNonEmptyString),
  personality: TrimmedNonEmptyString,
  behaviorStyle: TrimmedNonEmptyString,
  replyStyle: TrimmedNonEmptyString,
  multipleReplyStyle: Schema.Array(TrimmedNonEmptyString),
  multipleProbability: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  groupChatPrompt: Schema.String,
  privateChatPrompts: Schema.String,
});
export type MaiPersonaProfile = typeof MaiPersonaProfile.Type;
```

## 5. T3 Connect 与跨环境部署下的特调模型放置建议

1. **云端 GPU 推理 API / Serverless 端点模式**：常驻心流环境（Env A）依然是极低成本的轻量主机，`ReplyerClient` 通过 HTTPS 调用云端部署的 vLLM OpenAI 兼容接口（存于 [`settingsSecrets.ts`](../../apps/server/src/settingsSecrets.ts)），全天候使用特调模型秒回。
2. **本地显卡主机直跑 + 自动回退模式**：`mai_replier` 跑在家里带显卡的主力机 vLLM（端口 `8200`）上；主力机在线时优先走特调模型（`mai_replier` 模板），主力机关机休眠连接超时时自动切回备选云端通用模型（自动切换为 `standard` 原版模板），人设 `bot_config.toml` 完全共用，24 小时不断线。

## 6. 第一阶段（Phase 1 MVP）开发拆解与验收路径

- **M1：判别门控包 + 原版人设/提示词加载器**
  实现 `packages/decision-{core,gemini,jev}` 与 `apps/server/src/social/persona/{MaiConfigLoader,MaiPromptRenderer}.ts`，直接读取原版 `bot_config.toml` 与外部挂载的 `.prompt` 模板文件。
- **M2：独立 `social.sqlite` + OneBot（NapCat）防抖缓冲池**
  完成消息入站、去重、历史图片缓存与动态意愿阈值计算。
- **M3：双模 Replyer（原生适配 `mai_replier` 特调模型）+ 前置预取中道**
  实现 `RetroVisualInterleaver`（`640px/128px` 交错嵌图）、`enable_thinking: false` 透传、`PrefetchService`（搜网/记忆写入 `{extra_info_block}`）、`BubbleSplitter` 切句与 `StaleGuard` 挂引用。
- **M4：`OrchestratorV2` 慢道连接与安全权限拦截**
  将满血 Agent 的 `submit_reply_packet` 映射至 `{planner_reasoning}` 槽位喂给特调模型；实装 `McpToolAccess.ts` 群友权限硬隔离。
- **M5：T3 Connect 手机联调与空闲写日记**
  打通空闲记忆蒸馏、原版移动端远程监控与主力机 `PeerLink` 协同。
