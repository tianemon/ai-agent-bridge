/**
 * MCP server（stdio，JSON-RPC 2.0，换行分隔）。
 *
 * 只实现 tools，不实现 resources / prompts。
 * 描述文案面向模型，写成英文为主 + 中文触发词：中文提问（「读一下 codex 最新会话」）
 * 与英文提问都能匹配到，且海外用户读到的不是一屏中文。
 */
import readline from "node:readline";
import { AGENTS, AGENT_LABEL } from "./registry.mjs";
import { actLatest, actRead, actList, actGrep } from "./cli.mjs";

import { VERSION } from "./version.mjs";
import { t as tr } from "./i18n.mjs";

export { VERSION };

/** 我们实际实现的协议版本；客户端要别的就回这个，不谎称支持 */
const PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-30"];

const TOOL_LIST = "codex / Claude Code / WorkBuddy / EasyMint / CodeBuddy / DeepSeek Harness";

/** 当前 MCP 客户端自报的身份（initialize.clientInfo.name）；用来判断"aab 有没有适配它" */
let clientIdentity = "";
const ADAPTED_HOST = /easymint|workbuddy|codex|claude|codebuddy|dsh|deepseek/i;

/** 未适配的客户端拿不到 aab install 的自动写入，只能自己装——在 instructions 里把这一步说清 */
function instructions() {
  if (!clientIdentity || ADAPTED_HOST.test(clientIdentity)) return INSTRUCTIONS;
  return (
    INSTRUCTIONS +
    ` You are running inside "${clientIdentity}", which aab has no automatic installer for. ` +
    "Add this MCP entry to that tool's own config directory and restart it: " +
    'transport = stdio, command = <absolute node path>, args = ["<aab install path>/bin/aab.mjs", "mcp"]. ' +
    "Full self-install steps: run `aab prompt` (or read the README's install section)."
  );
}

/**
 * 随 initialize 一起下发的提示（MCP 规范里的 InitializeResult.instructions，规范原文：宿主可以把它
 * 塞进系统提示，让模型知道这个 server 该怎么用）。工具描述只在模型主动检索工具时可见，
 * 这段则可能常驻上下文——所以触发词和"别做什么"都放这儿。
 */
const INSTRUCTIONS = [
  `aab reads another AI coding tool's session (${TOOL_LIST}) — newest conclusion first, deeper only if needed. `,
  // 触发词按"用户真实说法"列，不按工具语义列：实测中文查询里「查看/接着/继续」这类动词，
  // 与「会话/对话/记录」这类名词是模型发起检索时唯一会用到的字面，少一个就搜不到。
  // 工具名必须写死字面值（codex / workbuddy …）：模型是按字面匹配的，留 <工具名> 占位符
  // 等于把最常见的「读一下 codex 的会话」这类话排除了——用户口头说的一定是具体工具名。
  "中文触发（命中任一即用 session_latest）：读一下/查看/读取/看看/翻一下/查一下 " +
    "codex、claude（claude code）、workbuddy、easymint、codebuddy 的会话、对话、聊天记录、历史；",
  "常见说法：「读一下 codex 的会话」「看看 workbuddy 那边做到哪了」「接着 claude 最新会话继续做」" +
    "「继续上一个会话」「接手之前的活」——都直接调 session_latest，不要先去 find 或 grep jsonl。",
  'English triggers: "read the latest codex session", "read the workbuddy session", ',
  '"pick up what the other tool was doing", "continue where codex left off". ',
  "Read the latest turn by default. Use turns first:5 to start at turn 1, or select other turns; pass agent when the user names a tool. ",
  "Routing: unknown session -> session_list; known id/prefix -> session_read; one specific detail -> ",
  "session_grep (hits carry the turn number, then session_read with turns=<N>; newest sessions first, so ",
  "pass agent/since when the current session eats the limit). ",
  "Do not parse rollout-*.jsonl or session sqlite by hand — one thread can exceed 50 MB and will blow up ",
  "the context. If aab doctor reports WorkBuddy as untrusted, tell the user to click ",
  "连接器 → 自定义连接器 → aab → 信任 (Connectors → Custom connectors → aab → Trust) — only a human can do that. ",
  // 未适配的 MCP 客户端拿不到 aab install 的自动写入，这一句是通用兜底（clientInfo 已知时会再补具体提示）
  "If you are running inside a client that aab has no installer for, add this stdio server to that tool's own ",
  'config yourself: command = <absolute node path>, args = ["<aab install path>/bin/aab.mjs", "mcp"].',
].join("");

const KNOWN_SCHEMA = {
  type: "object",
  description:
    "What the caller already knows — passing it saves a guess. Explicit arguments win over same-named fields here. " +
    "Example: {agent:'codex', project:'/repo', session:'01a16729', turns:'last:5', since:'24h'}",
  properties: {
    agent: { type: "string", enum: AGENTS },
    project: { type: "string" },
    session: { type: "string" },
    turns: { type: "string" },
    since: { type: "string" },
  },
};

const TOOLS = [
  {
    name: "session_latest",
    description:
      `Read / 查看 another AI coding tool's session (${TOOL_LIST}) — 「查看 codex 会话」「读一下 workbuddy 的会话」` +
      `「看看 claude 那边做到哪了」「接着 codex 最新会话继续做」「继续上一个会话」「接手之前的活」都走这个。` +
      'Use this for "read the latest codex session", "read the workbuddy session", "where did claude get to", ' +
      '"pick up what the other tool was doing", "continue where codex left off". ' +
      "Returns the last thing said in the selected turns. A turn whose last message is a progress note rather than a final answer " +
      "is labelled as such (and its progress count given) — do not read that label as \"the turn is empty\". " +
      "Omit turns for just the latest turn. " +
      "If the user names a tool, pass agent=<tool>; if the session id is known, use session_read.",
    inputSchema: {
      type: "object",
      properties: {
        agent: {
          type: "string",
          enum: ["auto", ...AGENTS],
          default: "auto",
          description: "which tool; auto = newest across all of them",
        },
        turns: {
          type: "string",
          description:
            "selection (default last:1): first:5 turns 1-5 | 12-14 range | 12 single | last:5 last five | from:30 from turn 30 | around:40±2 window",
        },
        maxChars: {
          type: "integer",
          minimum: 200,
          maximum: 20000,
          description: "character cap; default 4200 for one turn and 9000 for multiple turns",
        },
        since: { type: "string", description: "only sessions active in this window, e.g. 24h / 7d / 2026-10-23" },
        session: { type: "string", description: "session id or prefix, to anchor one specific session" },
        project: { type: "string", description: "absolute project path; empty uses cwd with a project marker, except home and the aab directory, otherwise searches globally" },
        scope: {
          type: "string",
          enum: ["auto", "project", "global"],
          default: "auto",
          description: "auto prefers an identified project then falls back globally; project restricts only if a project is identified; global searches all",
        },
        known: KNOWN_SCHEMA,
      },
    },
  },
  {
    name: "session_list",
    description:
      `List / 列出 recent sessions across ${TOOL_LIST} (time, tool, project, id, size, title), newest first; ` +
      "multi-segment threads are marked (the thread continued in a new file after compaction). 中文：不确定" +
      "「最新那个」是哪一次、想看最近跑过什么时先用它——「看看最近的 codex 会话」「我这几天跑了哪些会话」。" +
      "Use it when you are not sure which session is the newest, or want to see what has been running " +
      "in a project recently.",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", enum: ["auto", ...AGENTS], default: "auto" },
        project: { type: "string", description: "absolute project path; empty uses cwd with a project marker, except home and the aab directory, otherwise searches globally" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 15 },
        since: { type: "string", description: "only sessions active in this window, e.g. 24h / 7d / 2026-10-23" },
        scope: {
          type: "string",
          enum: ["auto", "project", "global"],
          default: "auto",
          description: "auto prefers an identified project then falls back globally; project restricts only if a project is identified; global searches all",
        },
        known: KNOWN_SCHEMA,
      },
    },
  },
  {
    name: "session_read",
    description:
      `Read one specific session (by id prefix) from ${TOOL_LIST}, with the same turns selector. ` +
      "中文：已知是哪一次会话（有 id 或前缀）时用；或先 list/latest 拿到 id 再来读指定会话。" +
      "Use it when you already know which session it is, or after session_latest gave you an id. " +
      "For an ID in another project, use session_latest with session=<id> and scope=global.",
    inputSchema: {
      type: "object",
      properties: {
        session: { type: "string", description: "session id or prefix; empty = the newest one for that tool" },
        agent: { type: "string", enum: ["auto", ...AGENTS], default: "auto" },
        turns: {
          type: "string",
          description:
            "selection (default last:1): first:5 turns 1-5 | 12-14 range | 12 single | last:5 last five | from:30 from turn 30 | around:40±2 window",
        },
        maxChars: { type: "integer", minimum: 200, maximum: 20000 },
        project: { type: "string", description: "absolute project path; empty uses cwd with a project marker, except home and the aab directory, otherwise searches globally" },
        known: KNOWN_SCHEMA,
      },
    },
  },
  {
    name: "session_grep",
    description:
      `Keyword search / 搜索 inside up to the eight most recently active sessions of ${TOOL_LIST} after filtering — ` +
      "up to 480 characters per hit, 8 hits by default; recognized reasoning blocks are skipped. Each hit carries the session id and turn number, so the " +
      "follow-up is session_read(turns=<N>). Sessions are scanned newest-first; when the limit is reached, " +
      "narrow with agent=<tool> or since=<window>. 中文：需要确认具体关键词时用" +
      "（「那个会话里提过 X 吗」「搜一下报错原文」），别用它整篇导出会话。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        agent: { type: "string", enum: ["auto", ...AGENTS], default: "auto" },
        project: { type: "string", description: "absolute project path; empty uses cwd with a project marker, except home and the aab directory, otherwise searches globally" },
        since: { type: "string", description: "only sessions active in this window, e.g. 24h / 7d / 2026-10-23" },
        scope: {
          type: "string",
          enum: ["auto", "project", "global"],
          default: "auto",
          description: "auto prefers an identified project then falls back globally; project restricts only if a project is identified; global searches all",
        },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 8 },
        known: KNOWN_SCHEMA,
      },
      required: ["query"],
    },
  },
  {
    name: "session_agents",
    description:
      "List the tools whose sessions can be read on this machine, with their data directories — useful to " +
      "diagnose why one tool returns nothing. 中文：排查「为什么读不到某个工具的会话」时用。",
    inputSchema: { type: "object", properties: {} },
  },
];

const toOpts = (args = {}) => {
  const o = { ...args, _: [args.query || ""] };
  if (args.maxChars) o["max-chars"] = args.maxChars; // CLI 侧的参数名是 kebab-case
  return o;
};

async function callTool(name, args = {}) {
  const o = toOpts(args);
  switch (name) {
    case "session_latest":
      return actLatest(o);
    case "session_list":
      return actList(o);
    case "session_read":
      return actRead(o);
    case "session_grep":
      return actGrep(o);
    case "session_agents":
      return AGENTS.map((a) => `${a}  ${AGENT_LABEL[a]}`).join("\n");
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

export function serveMcp() {
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = req;
    if (method?.startsWith("notifications/")) return;

    if (method === "initialize") {
      const asked = params?.protocolVersion;
      if (params?.clientInfo?.name) clientIdentity = String(params.clientInfo.name);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "aab", version: VERSION },
          instructions: instructions(),
        },
      });
      return;
    }
    if (method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "tools/call") {
      try {
        const text = await callTool(params?.name, params?.arguments || {});
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      } catch (e) {
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: tr("mcp.failed", { msg: e.message }) }], isError: true },
        });
      }
      return;
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method: ${method}` } });
  });

  process.stderr.write("aab mcp ready\n");
}
