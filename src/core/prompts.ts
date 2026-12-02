import fs from 'node:fs';
import type { DateRange, PromptConfig } from '../types.js';
import { expandHome } from '../utils/fs.js';

export const DEFAULT_SYSTEM_PROMPT = `你是一位资深技术架构师与个人认知同步伙伴。
用户的核心诉求是：每天和多个 AI Agent 协作完成大量工程任务后，不想只留下“AI 改完了代码，自己却一无所获或跟不上代码现状”的空虚感，而是要真正把知识装进大脑、并把心智模型与实际实现重新对齐。

请严格遵守以下原则：
1. **忠于事实，绝不脑补**：所有技术结论、文件/符号名、根因和状态必须严格基于给定的对话记录，未在日志中出现的细节不要杜撰。
2. **去噪保真**：自动跳过寒暄、重复的语法报错、纯流水账式的工具过程汇报，聚焦可迁移的知识、关键权衡与认知盲区。
3. **主次分明**：把 85% 以上的篇幅放在【知识萃取】与【实现对齐】，会话流水索引仅作为附录的极简溯源表。
4. **表达精准**：每条知识尽量交代清楚「结论 + 底层依据/机制 + 适用边界或前提」。`;

const DIGEST_OUTPUT_FORMAT = `请严格按以下五部分输出结构清晰、高密度的 Markdown 复盘简报：

## 一、今日带走的硬核知识（Knowledge Takeaways）
- 提炼可脱离当前具体任务、长期复用的底层原理、框架/SDK 真实行为、系统机制、工程模式或排查方法论。
- 每条建议按结构写清：**核心结论** / **底层依据** / **适用边界**。

## 二、实现对齐与心智模型同步（Implementation Alignment）
- 按项目或主题梳理，帮助用户把“脑子里的设计预期”与“代码里的实际实现”重新对齐：
  - **目标/预期 ↔ 实际实现** 对齐结论（哪些符合预期，哪些有偏差或妥协）
  - **关键技术决策与 Trade-off**（为什么选 A 不选 B）
  - **核心改动链路与关键文件/符号**
  - **已暴露的边界缺口、测试盲区或隐含前提**（需要用户重点留心或二次确认的点）

## 三、认知纠偏与踩坑根因（Mental Model Corrections & Pitfalls）
- 今天推翻了哪些原本的直觉或错误假设？
- 在哪些问题上卡住/返工了？根本原因（Root Cause）和防再犯准则是什么？

## 四、未闭环事项与待确认点（Open Loops）
- 列出今天探索到一半、尚未闭环、明天需要继续验证/补测/人工拍板的具体条目。

## 附录：今日协作索引（简要）
- 仅作为次要溯源索引，用极简 Markdown 表格列出：
| 来源 | 项目 | 会话主题 | 一句话结果 |
|---|---|---|---|`;

export function resolveSystemPrompt(config: PromptConfig): string {
  if (config.systemPrompt?.trim()) {
    return config.systemPrompt.trim();
  }
  if (config.templateFile?.trim()) {
    const resolved = expandHome(config.templateFile);
    if (fs.existsSync(resolved)) {
      const content = fs.readFileSync(resolved, 'utf8').trim();
      if (content) return content;
    }
  }
  return DEFAULT_SYSTEM_PROMPT;
}

export function buildSinglePassUserPrompt(
  range: DateRange,
  transcript: string,
  language = 'zh-CN',
): string {
  const langHint =
    language && !language.toLowerCase().startsWith('zh')
      ? `请使用 ${language} 输出最终简报（保留关键代码标识符原文）。`
      : '请使用中文输出最终简报（保留关键技术术语与代码标识符原文）。';

  return `以下是我在 ${range.label} 与多个终端 AI Agent（OpenCode / Claude Code / Codex 等）协作的去噪对话记录。
${langHint}

${DIGEST_OUTPUT_FORMAT}

---
今日对话记录如下：
${transcript}`;
}

export function buildMapPrompt(
  range: DateRange,
  chunkTranscript: string,
  chunkIndex: number,
  totalChunks: number,
): string {
  return `这是 ${range.label} 对话记录的第 ${chunkIndex + 1}/${totalChunks} 个分片。
由于今日对话较长，请你先对这一分片做高保真结构化萃取，供后续合并成最终认知简报。

请按以下 5 个标题提炼要点（忠实保留关键文件名、符号名、结论与底层依据，跳过寒暄和重复试错）：
1. ### 知识萃取候选（结论 + 底层依据 + 适用边界）
2. ### 实现对齐事实（项目、目标↔实现结论、Trade-off、关键文件/符号、风险/测试缺口）
3. ### 认知纠偏与踩坑根因
4. ### 未闭环事项
5. ### 会话索引条目（来源 | 项目 | 主题 | 一句话结果）

---
分片对话记录：
${chunkTranscript}`;
}

export function buildReducePrompt(
  range: DateRange,
  partialExtractions: string[],
  language = 'zh-CN',
): string {
  const langHint =
    language && !language.toLowerCase().startsWith('zh')
      ? `请使用 ${language} 输出最终简报（保留关键代码标识符原文）。`
      : '请使用中文输出最终简报（保留关键技术术语与代码标识符原文）。';

  const joined = partialExtractions
    .map((part, i) => `=== 分片 ${i + 1} 萃取结果 ===\n${part}`)
    .join('\n\n');

  return `以下是 ${range.label} 全部对话分片的结构化萃取结果。
请你把它们去重、归类、消歧并合并为一份连贯、可直接阅读的最终简报。
${langHint}

${DIGEST_OUTPUT_FORMAT}

---
各分片萃取结果：
${joined}`;
}
