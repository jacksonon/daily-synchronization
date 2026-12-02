# daily-sync (`daily-synchronization`)

面向个人工程师的 **每日跨 Agent CLI 认知萃取与实现对齐工具**。
每天和 **OpenCode / Claude Code / Codex CLI** 协作完成大量任务后，自动收集并去噪全天的真实人机对话，通过可配置的 OpenAI 兼容模型（支持自定义 `baseURL`、`model`、`reasoningEffort` 与 `chat` / `responses` 双 API 模式）或配套的 **认知萃取 Skill**，把散落在各终端的底层知识、方案权衡与代码实现对齐状态沉淀为一份可读的 Markdown 简报。

---

## 核心特性

- **开箱即用三大 CLI 日志源**：
  - **OpenCode**：通过 Node 内置 `node:sqlite`（只读模式）同时兼容 `session_v2 + session_part`、`session_v2` 内联 `content` 以及旧版 `session + message + part` 三种表结构。
  - **Claude Code**：解析 `~/.claude/projects/**/*.jsonl`，自动提取 `ai-title` / `custom-title`，过滤 `isMeta`、`isSidechain`、`/subagents/`、`tool_use` / `tool_result` / `thinking` 与 `<system-reminder>` 等注入噪音。
  - **Codex CLI**：解析 `~/.codex/sessions` 与 `~/.codex/archived_sessions` 下的 `.jsonl`，逐块剥离 `AGENTS.md`、`<environment_context>`、`<permissions instructions>` 等注入块，支持 `session_meta` 识别并过滤 subagent 会话，同时保留 `event_msg` 回退解析。
- **主次分明的萃取 Prompt**：
  1. **硬核知识萃取**（核心结论 + 底层依据 + 适用边界）
  2. **实现对齐与心智模型同步**（目标 ↔ 实现、Trade-off、关键文件链路、边界缺口/盲区）
  3. **认知纠偏与踩坑根因**
  4. **未闭环事项**
  5. **附录：简要协作索引**（次要溯源表）
- **OpenAI Node.js SDK 全配置**：
  - 支持任意 OpenAI 格式兼容端点（OpenAI 官方、OpenRouter、DeepSeek、OneAPI/NewAPI、本地 Ollama/vLLM 等）
  - 支持配置模型名与思考级别 `reasoningEffort`（`none | minimal | low | medium | high | xhigh`）
  - 当开启思考级别时自动省略 `temperature` 并映射 `max_completion_tokens`（Chat Completions）或 `reasoning: { effort }` / `max_output_tokens`（Responses API）
  - 超长上下文自动触发 **Map-Reduce** 分片萃取与合并
- **插件扩展机制**：通过 `customProviders` 动态加载 `.mjs` / `.js` 自定义 Provider，轻松扩展 Gemini CLI、Cursor、Antigravity 等其他工具。
- **CLI + Skill 双模式**：既可以命令行一键调用 LLM 生成简报，也可以通过 `daily-sync extract` 无大模型纯提取，交由当前对话 Agent 按 `skills/daily-cognitive-sync/SKILL.md` 直接完成萃取。

---

## 环境要求

- **Node.js >= 22.5.0**（使用内置 `node:sqlite`，零原生 C++ 编译依赖）
- **pnpm**（或 npm）

---

## 安装与构建

```bash
pnpm install
pnpm run build
```

如需在任意终端全局使用 `daily-sync` 命令：

```bash
npm link
```

验证安装与本地日志源探测：

```bash
daily-sync providers
```

---

## 配置说明

配置合并优先级（从低到高）：
1. 内置默认值
2. 全局配置 `~/.config/daily-sync/config.json`
3. 当前目录 `./daily-sync.config.json`（或 `.daily-sync.json`，或 `--config <path>`）
4. `.env` / 环境变量
5. CLI 命令行参数

### 快速初始化配置

```bash
daily-sync init          # 生成 ~/.config/daily-sync/config.json
# 或
daily-sync init --local  # 生成当前目录 ./daily-sync.config.json
```

### 常用环境变量

```bash
export OPENAI_API_KEY="sk-..."
export OPENAI_BASE_URL="https://api.openai.com/v1"   # 可替换为任意 OpenAI 兼容网关
export DAILY_SYNC_MODEL="gpt-5-mini"
export DAILY_SYNC_API_MODE="chat"                  # chat | responses
export DAILY_SYNC_REASONING_EFFORT="medium"        # none | minimal | low | medium | high | xhigh
```

查看当前生效配置（API Key 自动脱敏）：

```bash
daily-sync config
```

---

## CLI 常用命令

```bash
# 1. 扫描今日各 CLI 会话分布与建议分片数（不调用 LLM）
daily-sync scan
daily-sync scan --date yesterday --project my-app
daily-sync scan --from 2026-12-01 --to 2026-12-02

# 2. 按独立会话导出无损文件列表（默认 maxMessageChars=0 全量不截断，推荐配合 Skill 逐个阅读）
daily-sync extract --date today --sessions-dir /tmp/daily-sync-today
daily-sync extract --date 2026-12-01 --sessions-dir /tmp/daily-sync-2026-12-01 --json

# 3. 或者提取合并/分片后的纯对话文本
daily-sync extract --date today --stdout
daily-sync extract --date 2026-12-01 --project my-app --chunk 1 --stdout
daily-sync extract --date 2026-12-01 --chunks-dir /tmp/daily-sync-chunks --max-chunk-chars 35000
daily-sync extract --date 2026-12-01 --sources opencode,codex --json

# 4. 完整运行认知萃取并保存简报到 ~/Documents/AI-Daily-Sync/
daily-sync run --date today
daily-sync run --date today --project my-app --model gpt-5 --reasoning high --api-mode responses
daily-sync run --date today --base-url https://your-endpoint/v1 --api-key sk-xxx --stdout

# 4. Dry-run 检查分片数量与字符数（不发起网络请求、不写文件）
daily-sync run --date today --dry-run
```

---

## 扩展自定义日志源（Custom Provider）

在配置文件中添加 `customProviders` 路径数组，例如：

```json
{
  "customProviders": ["./plugins/gemini-provider.mjs"],
  "providers": {
    "gemini": {
      "enabled": true,
      "paths": ["~/.gemini/tmp"]
    }
  }
}
```

自定义 Provider 模块（`.mjs` / `.js`）只需默认导出（或导出 `provider` / `createProvider()`）一个符合 `SessionProvider` 接口的对象：

```js
// plugins/gemini-provider.mjs
import fs from 'node:fs';

export default {
  id: 'gemini',
  displayName: 'Gemini CLI',
  description: 'Reads local Gemini CLI sessions',
  getDefaultPaths() {
    return ['~/.gemini/tmp'];
  },
  async isAvailable(config) {
    return (config.paths ?? this.getDefaultPaths()).some((p) => fs.existsSync(p));
  },
  async collect(query, config) {
    // 返回 SessionRecord[]，每条包含 { id, source, sourceDisplayName, project, cwd, updatedAt, messages }
    return [];
  },
};
```

---

## 安装配套《认知萃取 Skill》

仓库内附带了 [skills/daily-cognitive-sync/SKILL.md](./skills/daily-cognitive-sync/SKILL.md)，可软链或复制到你的 Agent CLI 全局 Skill 目录：

```bash
# 1. 安装到通用真源目录（Antigravity / OpenCode / Codex 可直接扫描）
mkdir -p ~/.agents/skills ~/.claude/skills
ln -sfn "$(pwd)/skills/daily-cognitive-sync" ~/.agents/skills/daily-cognitive-sync

# 2. 补充 Claude Code 软链（Claude Code 只扫描 ~/.claude/skills/）
ln -sfn ../../.agents/skills/daily-cognitive-sync ~/.claude/skills/daily-cognitive-sync
```

安装后，下班前直接在终端对 Agent 说：*“帮我做一下今天的认知萃取和实现对齐”*，Agent 会自动调用 `daily-sync extract` 拉取跨端记录并生成简报。
