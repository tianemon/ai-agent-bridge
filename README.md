# ai-agent-bridge

**[English](https://github.com/tianemon/ai-agent-bridge/blob/main/README.en.md)**

读取另一个 AI 编码工具的会话：**默认读取最新一轮的结论，可指定轮次**。

两个概念分开看：

- **能读谁**：已适配会话格式的工具 — Codex、Claude Code、WorkBuddy、CodeBuddy、EasyMint、DeepSeek Harness
- **能装谁**：任何支持 MCP 的客户端都能挂 aab；aab 能自动写配置的是 EasyMint、DeepSeek Harness（全部 profile）、
  WorkBuddy、Codex、Claude Code，**其它客户端自己装**（见下方「安装」）

典型场景：A 工具的额度用完了，让 B 读 A 的最后状态、由 **B 自己接着干**——不要去 resume A。

会话数据只读。`install` 会更新客户端 MCP 配置、按需创建备份，并记录 WorkBuddy 注册状态；可用 `--dry-run` 预览。

```bash
npm install -g @tianemon/ai-agent-bridge  # 全局安装
aab install --dry-run                    # 预览自动注册
aab install                              # 给检测到的客户端注册 MCP
aab doctor                               # 检查会话来源和注册状态
```

全局安装后命令为 `aab`，别名 `agent-bridge`。零依赖，Node ≥ 18。

## 按轮次读取

`latest` 和 `read` 默认只返回所选会话最新一轮**最后说的话**。这一轮以结论收尾就显示结论；最后一条是进度（含向用户提问）时，会显示它并标明「本轮最后一句是进度而非结论」及该轮进度条数。整轮没有任何 agent 文本时才提示暂无最终答复。

| `--turns` | 读取范围 |
|---|---|
| `15` | 第 15 轮 |
| `12-14` | 第 12 到 14 轮 |
| `first:5` | 第 1 到 5 轮 |
| `last:5` | 最近 5 轮 |
| `from:30` | 从第 30 轮读到最后 |
| `around:40±2` | 第 40 轮及前后各 2 轮 |

MCP 的 `session_latest` 和 `session_read` 使用相同的 `turns` 写法。每轮显示按时间排在最后的那个 agent 文本。Codex 把「向用户提问」也标成 `final_answer`，aab 不把它当结论——提问之后的进展不会被丢。带进度标注的轮次不等于「这轮是空的」。会话标题可能取自用户提问。

`first:N` 从第 1 轮读到第 N 轮。N 是正整数，超过总轮数时读到最后一轮。单轮默认最多 4200 字符，多轮默认最多 9000 字符；超出时保留头尾并标注截断，中间轮次可能被截去。可用 CLI 的 `--max-chars` 或 MCP 的 `maxChars` 调整上限（最高 20000 字符），也可分段读取。

## 安装

### 给 agent 的安装方式（推荐）

把本仓库地址直接贴给任意编码 agent，让它按这一节执行：

> 读 https://github.com/tianemon/ai-agent-bridge 的「安装」一节：把 aab 注册成你所在客户端的 MCP server，
> 然后跑 `aab doctor` 验证。

agent 会自己完成：

1. `npx -y @tianemon/ai-agent-bridge install` — aab 自动写**已适配**的客户端（EasyMint、DeepSeek Harness 全部
   profile、WorkBuddy、Codex、Claude Code）
2. `npx -y @tianemon/ai-agent-bridge doctor` — 看「能装」一节，确认自己所在的客户端是否已注册
3. **没适配自己的工具** → 全局安装后，根据 `aab doctor` 中的 node 和 script 路径将 stdio MCP 写进该客户端的配置目录，然后重启它

`aab prompt` 打印安装和使用指引（中英跟随系统语言），可直接粘给 agent。

### 手动安装

`install` 默认探测本机客户端，也可显式指定目标；写入前会按需备份，可重复执行。能自动写的宿主：EasyMint、DeepSeek Harness（检测到的全部 profile）、WorkBuddy、Codex、Claude Code。

```bash
aab install --dry-run                 # 只打印要写什么
aab install --agent codex,claude      # 限定客户端
aab install easymint                  # 只写 EasyMint（等价 --agent easymint）
aab prompt                            # 打印可交给 agent 执行的指令
```

也可以用 `npx -y @tianemon/ai-agent-bridge <命令>` 临时运行，或直接运行 `node <repo>/bin/aab.mjs <命令>`。从 npx 缓存运行 `install` 时，注册项使用 `npx` 启动 MCP，客户端的 PATH 需要能找到它。

从源码打包安装时使用实际生成的包名。以下是 macOS/Linux 示例，将 `x.y.z` 换成 `package.json` 中的版本：

```bash
npm run pack
npm install -g /tmp/tianemon-ai-agent-bridge-x.y.z.tgz
aab install          # 让各家配置指向新路径
```

`aab doctor` 的 `mode` 行显示当前运行形态：`npm 全局安装` / `开发目录` / `npx 缓存`。

### 客户端没被适配怎么办

任何支持 MCP 的客户端都能用 aab，只是写配置这一步得自己来。确认本机的 aab 安装路径：

```bash
aab doctor          # script 一行就是 aab.mjs 的绝对路径
```

然后在该客户端的 MCP 设置里加一条 stdio server：

```json
{
  "aab": {
    "command": "<node 绝对路径>",
    "args": ["<aab 安装路径>/bin/aab.mjs", "mcp"]
  }
}
```

DSH 这类按 profile 分目录的客户端，把配置写进对应 profile 的用户覆写层（DSH 是每个
`~/.dsh/profiles/<name>/cordis.patch.yml`）。

## 作为 MCP server

服务形态是 `aab mcp`（stdio）。`install` 会写入配置；以下是手写形式，用于自行配置或客户端尚未覆盖的情况。
以下路径是 macOS Homebrew 全局安装的示例；请用 `aab doctor` 的 node 和 script 实际路径替换。Windows 路径在 JSON 中需转义反斜杠，在 TOML 中可使用单引号包裹。

> 终端宿主（Claude Code、Codex CLI）可用短命令 `aab mcp`；GUI 宿主（WorkBuddy、Codex Desktop）
> 启动子进程时 `PATH` 可能被裁剪，需给绝对路径。

**WorkBuddy** — `~/.workbuddy/mcp.json`

```json
{
  "mcpServers": {
    "aab": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs", "mcp"]
    }
  }
}
```

**Codex** — `~/.codex/config.toml`

```toml
[mcp_servers.aab]
command = "/opt/homebrew/bin/node"
args = ["/opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs", "mcp"]
startup_timeout_sec = 20
```

**Claude Code**

```bash
claude mcp add --scope user aab /opt/homebrew/bin/node /opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs mcp
```

**EasyMint** — `<EASYMINT_HOME>/agent/mcp.json`（默认 `~/.easymint/agent/mcp.json`；新位置缺失或损坏且旧文件 `<EASYMINT_HOME>/mcp.json` 有条目时，沿用旧文件）

```json
{
  "mcpServers": {
    "aab": {
      "type": "stdio",
      "command": "/opt/homebrew/bin/node",
      "args": ["/opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs", "mcp"],
      "description": "读取其它 AI 编码工具的会话"
    }
  }
}
```

**DeepSeek Harness** — 每个 profile 的用户覆写层 `~/.dsh/profiles/<name>/cordis.patch.yml`（desktop / web / tui 各一份，追加一项）

```yaml
- insert:
    - name: '@deepseek-ai/dsh-mcp-client'
      id: aab
      config:
        serverName: aab
        transport: stdio
        command: "/opt/homebrew/bin/node"
        args:
          - "/opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs"
          - mcp
```

改完重启桌面版（profile 在进程启动时读取）。

工具：`session_latest`、`session_list`、`session_read`、`session_grep`、`session_agents`。
注册或升级后退出并重启使用 MCP 的客户端，以重新加载工具列表和描述。

### WorkBuddy 需要手动确认一次

WorkBuddy 不会提示新的 MCP server，且在确认前不加载。`aab install` 写入后需确认一次：

```
连接器 → 自定义连接器 → aab → 信任
Connectors → Custom connectors → aab → Trust
```

`aab doctor` 显示当前状态：

```
WorkBuddy    ✓ 已注册 · ✓ 已信任（2026-10-24 12:26）
WorkBuddy    ✓ 已注册 · ✗ 未信任 → 连接器 → 自定义连接器 → aab → 信任
WorkBuddy    ✓ 已注册 · ⚠ 信任记录对应的是旧配置，需重新确认
```

授权记录由 WorkBuddy 签发，工具不代写。若不需要 WorkBuddy 接入，有两种方式：

- `aab install --agent codex,claude`，不写入 WorkBuddy
- 走 CLI 而非 MCP：在项目的 `CLAUDE.md` / `AGENTS.md` 中写明需要其他工具会话时执行 `aab latest`

## 作为 CLI

```bash
aab list --since 24h                     # 时间、工具、项目、id、体积、标题
aab latest --agent codex                 # 最新结论
aab latest --agent codex --turns last:3 # 最近三轮
aab latest --turns 40-41                 # 精确区间
aab latest --turns first:5               # 从第 1 轮读到第 5 轮
aab latest --turns last:5                # 最近 5 轮
aab latest --turns from:60               # 第 60 轮至末尾
aab latest --turns "around:40±2"         # 第 40 轮前后窗口（默认跨度 3）
aab latest --known '{"agent":"codex","session":"01a16729","turns":"last:3"}'
aab read --session 53bf411c --turns last:3
aab grep "paths-ignore" --agent claude --limit 3   # 命中带会话 id 与轮次号
aab rule                                 # 打印可粘进 CLAUDE.md / AGENTS.md 的常驻规则
```

`grep` 扫描筛选后最近活动的 8 个会话，命中标注「第 N 轮」。`--limit` 控制命中条数（最多 20），不会扩大扫描的会话数。可用 `--agent` / `--since` 缩小范围，再用 `aab read --session <id> --turns N` 读取对应轮次。

### 标题

列表与表头都带标题。标题来源：

| 工具 | 来源 | 改名后 |
|---|---|---|
| Codex | `<CODEX_HOME>/session_index.jsonl` 的 `thread_name` | 该文件追加写入：每次改名多一行，取 `updated_at` 最新的一条 |
| WorkBuddy / CodeBuddy | 应用 SQLite 的 `sessions.title`、`sessions.custom_title` | `custom_title` 优先；行内为当前值 |
| Claude Code / EasyMint | 无标题存储，取该会话第一个真实提问 | 不适用 |
| DeepSeek Harness | 项目缓存或会话文件中的标题，缺失时取用户提问 | 使用读取到的标题 |

兜底标题压成一行并跳过纯图片消息。没有可用文本提问时，标题可能为空。WorkBuddy / CodeBuddy 在 SQLite 不可用时也回退到用户提问。

`--known` 接受 JSON（工具、项目、会话、轮次区间、时间窗）。显式参数优先于 `known` 中同名字段；
MCP 侧对应 `known` 与 `maxChars`。

输出语言：`AAB_LANG=zh|en`，否则跟随 `LC_ALL` / `LC_MESSAGES` / `LANG`（默认英文）。会话正文不翻译，只换标签。

### 常驻规则：`aab rule`

MCP 的 `InitializeResult.instructions` 在规范中是可选项，宿主可以不注入。WorkBuddy 实测不注入，
模型只能看到工具名（且为 deferred，需先检索）。因此工具描述只能提高命中概率，宿主每个会话都会读的
文件才能保证生效。

```bash
aab rule        # 打印片段；正文走 stdout，写入哪个文件的提示走 stderr
```

粘进项目根的 `CLAUDE.md`（WorkBuddy / Claude Code）或 `AGENTS.md`（Codex）。内容为说法与调用的对照
（「查看 codex 会话」「接着继续做」）以及不要手工解析 `rollout-*.jsonl`。该步骤可选。

## 作用域

`latest`、`list` 和 `grep` 支持 `--scope`。当前目录本身有项目标记或显式提供 `--project` 时，项目路径会归到 git 根；用户主目录和 aab 自身目录不会自动识别为项目。未识别出项目时，搜索范围是全机。

| scope | 行为 |
|---|---|
| `auto`（默认） | 优先本项目，没有该来源的会话时回退全机；`latest` 会提示回退 |
| `project` | 项目已识别时仅查该项目；未识别项目时仍查全机，需限定范围时请显式传 `--project` |
| `global` | 全机 |

`read` 使用 `--project` 或当前目录识别出的项目，不支持 `--scope`（CLI 传入后不会生效）。跨项目按 ID 查找可用 `aab latest --session <id> --scope global --turns first:5`。

## 支持的工具

| 工具 | 会话位置 | 环境变量 |
|---|---|---|
| Codex | `<home>/.codex/sessions/**/rollout-*.jsonl` | `CODEX_HOME` |
| Claude Code | `<home>/.claude/projects/<slug>/<uuid>.jsonl` | `CLAUDE_CONFIG_DIR` |
| WorkBuddy | `<home>/.workbuddy/projects/<slug>/<uuid>.jsonl` | `WORKBUDDY_HOME` |
| CodeBuddy | `<home>/.codebuddy/projects/<slug>/<uuid>.jsonl` | `CODEBUDDY_HOME` |
| EasyMint | `<home>/.easymint/agent/sessions/--<slug>--/<ts>_<id>.jsonl` | `EASYMINT_HOME` |
| DeepSeek Harness | `<home>/.dsh/sessions/--<slug>--/session-<uuid>/session.v4.jsonl.zstd` | `DSH_HOME` |

WorkBuddy 与 CodeBuddy 使用同一套写入器（transcript 含 `__codebuddyLocal` 字段），由一个适配器覆盖：
`type:"message"` 配 `input_text` / `output_text` 块，`function_call` 用于提取调用信息，工具结果、
思考和文件快照不作为答复输出。WorkBuddy 将用户提问包在 `<system-reminder>` 信封中，
实际文本位于 `<user_query>` 内。

DeepSeek Harness 的会话是**多帧 zstd**（每次追加一个 frame，单条会话实测 69 帧），需逐帧解压；同一会话
目录下可能同时存在旧版 `session.jsonl.zstd`；只取版本号最高的那个，两个都读会把轮次算成两份。索引取
`storages/session_projcache/sessions/<id>.json`（明文 JSON），不必解压即可拿到 cwd / 标题 / 模型。

子代理 trace（`subagents/*.jsonl`、`agent-*.jsonl`）排除在外，它们是模型内部的委派过程，不是与用户的
对话。

适配细节：Codex 按 `session_meta.session_id` 将多个 rollout 文件归为一个 thread（续跑会新写文件）；
Claude Code 一文件一会话；伪装成用户消息的压缩摘要（`isCompactSummary`）单独隔离。

## 新增工具

新建 `src/agents/<名字>.mjs`：

```js
export default {
  name: "cursor",
  label: "Cursor",
  root: () => "/path/to/cursor/data",
  index(project) {
    // → [{ id, cwd, model, files: [{ file, mtimeMs, size }] }]
  },
  async parse(files) {
    // → { turns: [{ i, user, userTs, finals: [], narration: [], timeline: [], tools: [], files: [] }], compaction: [] }
  },
  userTurnOf(o) {},          // 一行是否开启新一轮：返回用户原文或 ""
  userMarker: '"role":"user"', // 廉价字面预筛：含它才值得 JSON.parse
};
```

然后在 `src/registry.mjs` 的 `LIST` 中登记一行。

## 限制

- **会话数据只读。** `install` 会更新 MCP 配置及备份，并在需要时写入 `~/.aab/state.json`；可预览。
- 单个会话可达数十 MB（本机实测 87 MB），按选定轮次返回结论。
- Windows 已验证全局安装、MCP 启动及跨盘符安装预览；其他场景尚未全面验证。目录 slug 的兜底逻辑假设 POSIX 路径；主判据是从文件读取 `cwd`，只影响头部缺 `cwd` 的会话。
- `grep` 会搜索会话记录，命中片段可能包含用户输入或工具调用。
- 仅中英两种输出语言。标签全部走 `src/i18n.mjs` 字典，英文模式下若有一条命令输出中文，测试会失败；
  增加语言只需补字典条目。
- WorkBuddy 的信任确认无法自动化，`aab doctor` 只报告状态。
- DeepSeek Harness 需要 Node 的内置 zstd。该能力从 Node 22.15（22.x）和 23.8（23.x）开始提供，也适用于 24 及更新主版本；缺少该能力时会跳过这类会话，`aab doctor` 会写明原因。[Node.js zlib 文档](https://nodejs.org/api/zlib.html)

## 维护

发版与安装规则见 [`docs/RELEASING.md`](https://github.com/tianemon/ai-agent-bridge/blob/main/docs/RELEASING.md)，要点见 [`AGENTS.md`](https://github.com/tianemon/ai-agent-bridge/blob/main/AGENTS.md)。
生产环境运行的是发布产物，不是本仓库源码。

## 许可

MIT
