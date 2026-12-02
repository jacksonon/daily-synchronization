---
name: daily-cognitive-sync
description: 每日跨 Agent CLI（OpenCode / Claude Code / Codex CLI）认知萃取与实现对齐。当用户想把当天和多个 AI 协作产出的硬核知识、底层原理、代码实现与心智模型对齐、以及踩坑根因沉淀下来时使用。
---

# 每日认知萃取与实现对齐（Daily Cognitive Sync）

帮助用户摆脱“和 Agent 协作了一整天、代码改了不少，下班后自己却一无所获或跟不上代码现状”的困境。
核心优先级：**硬核知识与洞察萃取 + 代码实现对齐（85%+）** > 踩坑根因与未闭环 > 极简全会话覆盖清单（附录）。

## 执行前准备

确认 `daily-sync` CLI 可用（已全局链接则直接用 `daily-sync`，否则使用 `node <repo-dir>/dist/cli/index.js`）。

默认目标日期为 `today`；如果用户指定了昨天或某天（如“昨天”、“2026-12-01”），传入 `--date yesterday` 或 `--date YYYY-MM-DD`。如果用户指定了特定项目，追加 `--project <name>`。

---

## 模式 A：全量无损采集 + 当前 Agent 深度萃取（无需 OpenAI API Key，推荐）

直接利用当前对话 Agent 的推理能力做萃取，既不需要额外配置 OpenAI API Key，又能 **100% 无截断地读完当天每一个会话**，并结合本地代码仓做真实实现对齐。

### Step 1：无损导出全部会话文件清单
```bash
daily-sync extract --date <date> --sessions-dir /tmp/daily-sync-<date>
```
- `daily-sync` 默认 `maxMessageChars=0`（**全量无损，不截断任何一条提问或长回复**），仅过滤 `AGENTS.md`、`<environment_context>`、`<system-reminder>`、`<oai-mem-citation>`、冗余 `tool_result` 与 `thinking` 噪音。
- 该命令会输出：
  - `Manifest` JSON 文件路径
  - 按时间顺序编号的**每一个会话的独立 `.md` 文件绝对路径**及字符数、来源、项目、主题。
- 若当天没有任何会话（`0 session(s)`），向用户说明并结束。

### Step 2：全会话全覆盖阅读（严禁遗漏）
严格遵守以下 **全覆盖铁律**：
1. **逐一读完 Manifest / 列表中的所有会话文件**：使用你的文件读取工具逐个阅读 Step 1 列出的每一个 `.md` 文件（如果单个文件特别长，分段读完，禁止抽样或半途跳过）。
2. **不放过小会话与非代码洞察**：只要某场对话里沉淀了有价值的信息，**全部必须进正文**——既包括底层原理、框架/SDK 机制、实现对齐、排查根因、工具技巧，也包括非代码类的架构思考、方法论、工作流改进或关键决策。

### Step 3：定向代码实现交叉对齐（按需，只读）
不要无脑扫所有只读或无关目录。仅针对对话中**真正发生了代码改动、设计拍板或疑难 Bug 定位的 1~3 个核心仓库**，对其 `Working Dir` 执行只读 Git 检查，核对“聊过的方案”与“仓库实际落地状态”是否一致：
```bash
git -C <cwd> log --since="midnight" -n 8 --stat
git -C <cwd> status -s
```
把“已提交/已落盘的代码”与“仅停留在讨论或半成品的状态”明确区分开。

### Step 4：生成五段式《认知同步与实现对齐》简报并落盘

严格忠于日志与已核查的仓库事实，不要脑补未出现的符号或结论，按以下结构输出并保存到 `~/Documents/AI-Daily-Sync/<YYYY-MM-DD>-cognitive-sync.md`（将 `<date>` 解析为具体 `YYYY-MM-DD` 日期）：

1. **## 一、今日带走的硬核知识与洞察（Knowledge & Insights）**
   - 提炼今天所有会话中可长期复用的知识：既包括底层原理、框架/SDK 真实行为、系统机制、工程模式与排查方法论，也包括高价值的非代码思考、工具心得与策略判断。
   - 每条写清：**核心结论** / **底层依据** / **适用边界**。
2. **## 二、实现对齐与心智模型同步（Implementation Alignment）**
   - 按项目梳理：
     - **目标/预期 ↔ 实际实现** 对齐结论
     - **关键技术决策与 Trade-off**
     - **核心改动链路与关键文件/符号**
     - **已暴露的边界缺口、测试盲区或隐含前提**
3. **## 三、认知纠偏与踩坑根因（Mental Model Corrections & Pitfalls）**
   - 今天推翻了哪些直觉假设？卡壳/返工的 Root Cause 与防再犯准则。
4. **## 四、未闭环事项与待确认点（Open Loops）**
   - 明天需要继续验证、补测或人工拍板的具体事项。
5. **## 附录：全会话覆盖清单（100% 对应今日全部会话）**
   - 必须覆盖 Step 1 返回的**全部 N 个会话**，不得缺行：
   - 表格列：`序号 | 来源 | 项目 | 会话主题 | 沉淀去向 / 备注`
   - 实质性会话写明已沉淀至正文哪一节；纯机械操作（如单纯 `git push` / 问候 / 失败空会话）显式标为 `纯机械操作，无增量`。

完成后可按需清理临时目录 `rm -rf /tmp/daily-sync-<date>`，并在回复中直接呈现核心精华与保存路径。

---

## 模式 B：无人值守 CLI 自动生成（需 OpenAI 兼容 API）

适用场景：配置好 OpenAI 兼容端点后，后台或定时一键生成：

```bash
daily-sync run --date <date>
daily-sync run --date today --project my-app --model gpt-5 --reasoning high --api-mode responses
```
