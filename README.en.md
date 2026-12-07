# ai-agent-bridge

Read another AI coding tool's session: **read the latest turn or select specific turns**.

Two separate concepts:

- **readable** (adapted session formats): Codex, Claude Code, WorkBuddy, CodeBuddy, EasyMint, DeepSeek Harness
- **installable** (hosts aab can configure): any MCP-capable client can run aab; aab writes the config for
  EasyMint, DeepSeek Harness (all profiles), WorkBuddy, Codex, Claude Code — **everything else installs itself**
  (see "Install")

Typical use: tool A runs out of quota; let B read A's last state and **carry on itself** — do not resume A.

Session data is read-only. `install` updates MCP client configs, creates backups when needed, and records WorkBuddy registration state. Preview changes with `--dry-run`.

```bash
npm install -g @tianemon/ai-agent-bridge  # install globally
aab install --dry-run                    # preview automatic registration
aab install                              # register detected clients
aab doctor                               # check session sources and registrations
```

After a global install the command is `aab` (alias `agent-bridge`). No dependencies; Node ≥ 18.

## Reading by turn

`latest` and `read` return **the last thing said** in the latest turn of the selected session by default. If the turn ends with a final answer, that answer is shown. If its last message is a progress note (including a question asked to the user), that note is shown and labelled as progress, together with the number of progress notes in the turn. Only a turn with no agent text at all reports "no final answer".

| `--turns` | Selection |
|---|---|
| `15` | Turn 15 |
| `12-14` | Turns 12 through 14 |
| `first:5` | Turns 1 through 5 |
| `last:5` | The last five turns |
| `from:30` | Turn 30 through the end |
| `around:40±2` | Turn 40 and two turns on either side |

The MCP tools `session_latest` and `session_read` accept the same `turns` syntax. Each turn displays the agent text that comes last in time. Codex also labels "a question to the user" as `final_answer`; aab does not treat that as a conclusion, so progress made after a question is not dropped. A turn carrying a progress label is not an empty turn. A session title can come from a user prompt.

`first:N` reads from turn 1 through turn N, where N is positive. It stops at the final turn if N exceeds the session length. The default limit is 4,200 characters for one turn and 9,000 for multiple turns. Clipped output preserves the beginning and end, so middle turns may be omitted. Adjust `--max-chars` for CLI or `maxChars` for MCP (up to 20,000 characters), or read smaller ranges.

## Install

### Agent-driven install (recommended)

Give any coding agent this repository URL and tell it to follow this section:

> Read https://github.com/tianemon/ai-agent-bridge "Install": register aab as your client's MCP server,
> then run `aab doctor`.

The agent does the rest:

1. `npx -y @tianemon/ai-agent-bridge install` — aab writes the config for the clients **it has adapted**
   (EasyMint, DeepSeek Harness all profiles, WorkBuddy, Codex, Claude Code)
2. `npx -y @tianemon/ai-agent-bridge doctor` — read the "installable" section to confirm its own client is registered
3. **if its tool is not adapted** → install globally, add a stdio MCP entry to that client's config using the node and script paths from `aab doctor`, then restart the client

`aab prompt` prints installation and usage instructions (in English or Chinese, following the system locale) and can be
pasted straight to an agent.

### Manual install

`install` detects local clients by default and also accepts explicit targets. It creates backups when needed and is idempotent. Auto-written hosts: EasyMint, DeepSeek Harness (all detected profiles), WorkBuddy, Codex, Claude Code.

```bash
aab install --dry-run                 # print what would be written
aab install --agent codex,claude      # select specific clients
aab install easymint                  # EasyMint only (same as --agent easymint)
aab prompt                            # print instructions an agent can follow
```

It can also run temporarily with `npx -y @tianemon/ai-agent-bridge <command>` or directly with `node <repo>/bin/aab.mjs <command>`. When `install` runs from the npx cache, the MCP entry uses `npx`; the client must be able to find it on PATH.

To pack and install from source, use the generated package name. This macOS/Linux example uses `x.y.z` as the version from `package.json`:

```bash
npm run pack
npm install -g /tmp/tianemon-ai-agent-bridge-x.y.z.tgz
aab install          # point the client configs at the new path
```

The `mode` line of `aab doctor` reports the current form: `npm global install` / `checkout` / `npx cache`.

### If your client is not adapted

Any MCP-capable client can use aab; only the config-writing step is manual. Find the local aab path:

```bash
aab doctor          # the "script" line is the absolute path of aab.mjs
```

Then add a stdio server in that client's MCP settings:

```json
{
  "aab": {
    "command": "<absolute node path>",
    "args": ["<aab install path>/bin/aab.mjs", "mcp"]
  }
}
```

For profile-based clients such as DSH, write it into the profile's user override layer (for DSH, each
`~/.dsh/profiles/<name>/cordis.patch.yml`).

## As an MCP server

The server is `aab mcp` (stdio). `install` writes the configuration; the forms below are for manual setups or
clients not covered yet.
The paths below illustrate a macOS Homebrew global install; replace them with the node and script paths reported by `aab doctor`. Escape backslashes in JSON for Windows paths; TOML supports single-quoted literal paths.

> Terminal hosts (Claude Code, Codex CLI) accept the short `aab mcp`; GUI hosts (WorkBuddy, Codex Desktop)
> may spawn children with a minimal `PATH`, so give them an absolute path.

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

**EasyMint** — `<EASYMINT_HOME>/agent/mcp.json` (defaults to `~/.easymint/agent/mcp.json`; if the new file is missing or invalid and the legacy `<EASYMINT_HOME>/mcp.json` holds entries, the legacy file is used)

```json
{
  "mcpServers": {
    "aab": {
      "type": "stdio",
      "command": "/opt/homebrew/bin/node",
      "args": ["/opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs", "mcp"],
      "description": "Read another AI coding tool's session"
    }
  }
}
```

**DeepSeek Harness** — each profile's user override layer `~/.dsh/profiles/<name>/cordis.patch.yml`
(desktop / web / tui each get one entry; append it)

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

Restart the desktop app afterwards — profiles are read at process start.

Tools: `session_latest`, `session_list`, `session_read`, `session_grep`, `session_agents`.
After registration or upgrade, quit and restart the MCP client to reload its tool list and descriptions.

### WorkBuddy needs one manual confirmation

WorkBuddy does not prompt for a new MCP server and does not load it before confirmation. After `aab install`
writes the entry, confirm once:

```
连接器 → 自定义连接器 → aab → 信任
Connectors → Custom connectors → aab → Trust
```

`aab doctor` reports the state:

```
WorkBuddy    ✓ registered · ✓ trusted (2026-10-24 12:26)
WorkBuddy    ✓ registered · ✗ not trusted → 连接器 → 自定义连接器 → aab → 信任
WorkBuddy    ✓ registered · ⚠ trust record is for an older config, confirm again
```

The approval record is issued by WorkBuddy; the tool does not write it. To skip WorkBuddy, either:

- `aab install --agent codex,claude` — do not touch WorkBuddy
- use the CLI instead of MCP: add a line to the project's `CLAUDE.md` / `AGENTS.md` telling the agent to run
  `aab latest` when it needs another tool's session

## As a CLI

```bash
aab list --since 24h                     # time, tool, project, id, size, title
aab latest --agent codex                 # newest conclusion
aab latest --agent codex --turns last:3 # last three turns
aab latest --turns 40-41                 # exact range
aab latest --turns first:5               # turns 1 through 5
aab latest --turns last:5                # last five turns
aab latest --turns from:60               # turn 60 to the end
aab latest --turns "around:40±2"         # window around turn 40 (span 3 by default)
aab latest --known '{"agent":"codex","session":"01a16729","turns":"last:3"}'
aab read --session 53bf411c --turns last:3
aab grep "paths-ignore" --agent claude --limit 3   # hits carry session id and turn number
aab rule                                 # standing rule to paste into CLAUDE.md / AGENTS.md
```

`grep` scans the eight most recently active sessions after filtering. A hit is labelled `turn N`; `--limit` controls the number of hits (up to 20), not the number of sessions scanned. Narrow with `--agent` / `--since` and follow up with `aab read --session <id> --turns N`.

### Titles

Both the list and the session header carry a title. Sources:

| Tool | Source | After a rename |
|---|---|---|
| Codex | `thread_name` in `<CODEX_HOME>/session_index.jsonl` | the file is appended to: one line per rename, so take the newest `updated_at` |
| WorkBuddy / CodeBuddy | `sessions.title`, `sessions.custom_title` in the app's SQLite DB | `custom_title` wins; the row holds the current value |
| Claude Code / EasyMint | no title store — the first real user prompt is used | n/a |
| DeepSeek Harness | title in the project cache or session file; falls back to a user prompt | uses the title read from the source |

The fallback title is collapsed to one line and skips image-only messages. A session can have no title when no text prompt is available. WorkBuddy / CodeBuddy also fall back to a user prompt when SQLite is unavailable.

`--known` accepts JSON (tool, project, session, turn range, time window). Explicit flags win over same-named
fields; the MCP equivalents are `known` and `maxChars`.

Output language: `AAB_LANG=zh|en`, otherwise `LC_ALL` / `LC_MESSAGES` / `LANG` (English by default). Conversation text is
never translated — only the surrounding labels change.

### Making it deterministic: `aab rule`

MCP's `InitializeResult.instructions` is optional in the specification; a host may omit it. WorkBuddy omits
it in practice, so the model sees only tool names (deferred, requiring a search first). Descriptions therefore
only raise the odds of a hit; a file the host reads every session is what makes it certain.

```bash
aab rule        # prints the snippet; stdout is paste-ready, the "which file" hint goes to stderr
```

Paste it into the project's `CLAUDE.md` (WorkBuddy, Claude Code) or `AGENTS.md` (Codex). It maps phrasings to
calls (「查看 codex 会话」, 「接着继续做」) and states not to parse `rollout-*.jsonl` by hand. Optional.

## Scope

`latest`, `list`, and `grep` support `--scope`. When the current directory itself has a project marker or `--project` is supplied, the project path resolves to its git root. The home and aab directories are excluded from automatic detection. When no project is identified, the search covers the whole machine.

| scope | Behaviour |
|---|---|
| `auto` (default) | this project first; falls back to the whole machine if that source has no project sessions; `latest` reports the fallback |
| `project` | restricts to the project when identified; otherwise searches globally, so pass `--project` to set an explicit boundary |
| `global` | the whole machine |

`read` uses `--project` or the project identified from the current directory. It does not support `--scope`, which the CLI silently ignores. To find a session by ID across projects, use `aab latest --session <id> --scope global --turns first:5`.

## Supported tools

| Tool | Session location | Env override |
|---|---|---|
| Codex | `<home>/.codex/sessions/**/rollout-*.jsonl` | `CODEX_HOME` |
| Claude Code | `<home>/.claude/projects/<slug>/<uuid>.jsonl` | `CLAUDE_CONFIG_DIR` |
| WorkBuddy | `<home>/.workbuddy/projects/<slug>/<uuid>.jsonl` | `WORKBUDDY_HOME` |
| CodeBuddy | `<home>/.codebuddy/projects/<slug>/<uuid>.jsonl` | `CODEBUDDY_HOME` |
| EasyMint | `<home>/.easymint/agent/sessions/--<slug>--/<ts>_<id>.jsonl` | `EASYMINT_HOME` |
| DeepSeek Harness | `<home>/.dsh/sessions/--<slug>--/session-<uuid>/session.v4.jsonl.zstd` | `DSH_HOME` |

WorkBuddy and CodeBuddy share one writer (transcripts carry a `__codebuddyLocal` field), so one adapter covers
both: `type:"message"` with `input_text` / `output_text` blocks, while `function_call` supplies call information. Tool results, reasoning, and file snapshots are not returned as answers. WorkBuddy wraps the user prompt in a
`<system-reminder>` envelope; the actual text is inside `<user_query>`.

DeepSeek Harness writes **multi-frame zstd** (one frame per append; 69 frames for a single session here), so
every frame has to be decompressed. A session directory may also hold the older `session.jsonl.zstd`; only the
highest-versioned file is read, otherwise turns are counted twice. The index comes from
`storages/session_projcache/sessions/<id>.json`, plain JSON with cwd / title / model, so no decompression is
needed there.

Subagent traces (`subagents/*.jsonl`, `agent-*.jsonl`) are excluded: they are internal delegation, not the
conversation with the user.

Parsing details: Codex groups several rollout files into one thread by `session_meta.session_id` (a continued
session writes a new file); Claude Code is one file per session; compaction summaries disguised as user
messages (`isCompactSummary`) are isolated.

## Add another tool

Create `src/agents/<name>.mjs`:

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
  userTurnOf(o) {},            // does a parsed line start a turn? return the user text or ""
  userMarker: '"role":"user"', // cheap literal prefilter: only parse when present
};
```

Then register it in `LIST` in `src/registry.mjs`.

## Limits

- **Session data is read-only.** `install` updates MCP configs and backups and writes `~/.aab/state.json` when needed; changes can be previewed.
- A single session can reach tens of MB (87 MB measured here); only the selected final answers are returned.
- Global installation, MCP startup, and cross-drive install preview have been verified on Windows. Other scenarios have not been fully tested. The directory-slug fallback assumes POSIX paths; the primary signal is the `cwd` read from the file, so this affects sessions whose header lacks one.
- `grep` searches session records for keywords. Matching excerpts can include user input or tool calls.
- Only Chinese and English output. Every label goes through the `src/i18n.mjs` dictionary; in English mode a
  single Chinese string makes the tests fail. Adding a language means adding dictionary entries only.
- WorkBuddy's trust confirmation cannot be automated; `aab doctor` only reports the state.
- DeepSeek Harness needs Node's built-in zstd, available from Node 22.15 in the 22.x line, 23.8 in the 23.x line, and in Node 24 and later major versions. Runtimes without it skip those sessions and `aab doctor` says why. [Node.js zlib documentation](https://nodejs.org/api/zlib.html)

## Maintaining

Release and installation rules live in [`docs/RELEASING.md`](https://github.com/tianemon/ai-agent-bridge/blob/main/docs/RELEASING.md), with the short version in
[`AGENTS.md`](https://github.com/tianemon/ai-agent-bridge/blob/main/AGENTS.md). Production runs the published package, not this checkout.

## License

MIT
