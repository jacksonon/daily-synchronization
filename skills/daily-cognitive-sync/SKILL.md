---
name: daily-cognitive-sync
description: 每日跨 Agent CLI（OpenCode / Claude Code / Codex CLI）认知萃取与实现对齐。当用户想把当天和多个 AI 协作产出的硬核知识、底层原理、代码实现与心智模型对齐、以及踩坑根因沉淀下来时使用。
---

# 每日认知萃取与实现对齐（Daily Cognitive Sync）

帮助用户摆脱“和 Agent 协作了一整天、代码改了不少，下班后自己却一无所获或跟不上代码现状”的困境。
核心优先级：**硬核知识萃取 + 代码实现对齐（85%+）** > 踩坑根因与未闭环 > 极简协作索引（附录）。

## 执行前准备

确认 `daily-sync` CLI 可用（已全局链接则直接用 `daily-sync`，否则使用 `node <repo-dir>/dist/cli/index.js`）。

默认目标日期为 `today`；如果用户指定了昨天或某天（如“昨天”、“2026-12-01”），传入 `--date yesterday` 或 `--date YYYY-MM-DD`。如果用户指定了特定项目，追加 `--project <name>`。

---

## 模式 A：纯采集 + 当前 Agent 深度萃取（无需 OpenAI API Key，推荐）

直接利用当前对话 Agent 的上下文推理能力完成萃取，既不需要额外配置 OpenAI API Key，也能结合本地代码仓做真实实现对齐。

### Step 1：先扫描概览与建议分片数
```bash
daily-sync scan --date <date>
```
重点查看：
- 涉及哪些项目（`Projects`）和会话数
- 总字符数与 `Suggested extract chunks (~35k chars/chunk): N`
- 若当天没有记录，向用户说明并结束。

### Step 2：防截断完整拉取去噪对话
`extract` 会自动过滤 `AGENTS.md`、`<environment_context>`、`<system-reminder>`、`<oai-mem-citation>`、冗余 `tool_result` 与 `thinking` 噪音：

- **当 `Suggested extract chunks <= 1` 时**，一次拉取全文：
  ```bash
  daily-sync extract --date <date> --stdout
  ```
- **当 `Suggested extract chunks > 1` 时**（避免终端 stdout 截断丢掉后半天记录），任选以下一种完整读取：
  1. **按分片逐段拉取**（最推荐，无临时文件）：
     ```bash
     daily-sync extract --date <date> --chunk 1 --stdout
     daily-sync extract --date <date> --chunk 2 --stdout
     # ... 直到 N
     ```
  2. **按核心项目过滤拉取**（如果用户只关心特定项目）：
     ```bash
     daily-sync extract --date <date> --project <projectA,projectB> --stdout
     ```
  3. **导出分片目录后逐个用文件读取工具阅读**：
     ```bash
     daily-sync extract --date <date> --chunks-dir /tmp/daily-sync-<date>
     ```

### Step 3：定向代码实现交叉对齐（按需，只读）
不要无脑扫所有只读或无关目录。仅针对对话中**真正发生了代码改动、设计拍板或疑难 Bug 定位的 1~3 个核心仓库**，对其 `Working Dir` 执行只读 Git 检查，核对“聊过的方案”与“仓库实际落地状态”是否一致：
```bash
git -C <cwd> log --since="midnight" -n 8 --stat
git -C <cwd> status -s
```
把“已提交/已落盘的代码”与“仅停留在讨论或半成品的状态”明确区分开。

### Step 4：生成五段式《认知同步与实现对齐》简报并落盘

严格忠于日志与已核查的仓库事实，不要脑补未出现的符号或结论，按以下结构输出并保存到 `~/Documents/AI-Daily-Sync/<YYYY-MM-DD>-cognitive-sync.md`（将 `<date>` 解析为具体 `YYYY-MM-DD` 日期）：

1. **## 一、今日带走的硬核知识（Knowledge Takeaways）**
   - 提炼可脱离当前具体任务长期复用的底层原理、框架/SDK 真实行为、系统机制、工程模式或排查方法论。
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
5. **## 附录：今日协作索引（简要）**
   - 极简 Markdown 表格（`来源 | 项目 | 会话主题 | 一句话结果`）。

保存后，在回复中直接呈现核心精华并给出保存路径。

---

## 模式 B：无人值守 CLI 自动生成（需 OpenAI 兼容 API）

适用场景：配置好 OpenAI 兼容端点后，后台或定时一键生成：

```bash
daily-sync run --date <date>
daily-sync run --date today --project my-app --model gpt-5 --reasoning high --api-mode responses
```
