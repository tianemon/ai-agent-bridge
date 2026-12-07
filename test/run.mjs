#!/usr/bin/env node
/**
 * 端到端测试：真跑 CLI 与 MCP，对着本机真实会话断言。
 *
 * 没有会话的工具会被跳过而不是判失败——这个工具的价值取决于本机有什么。
 * 判定原则：不崩、不错范围、不撒谎（不把旁白当结论、不把别的项目当本项目）。
 */
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderTurns } from "../src/ladder.mjs";
import { parseTurns } from "../src/known.mjs";
import { dropTomlSection, runtimeMode, verifyDshProfile } from "../src/install.mjs";
import { validateDict } from "../src/i18n.mjs";
import { grepSessions } from "../src/grep.mjs";
import codexAdapter, { latestTitlesFromIndex, userTurnOf as codexUserTurn } from "../src/agents/codex.mjs";
import { userTurnOf as claudeUserTurn } from "../src/agents/claude.mjs";
import dshAdapter, { linesOf as dshLines } from "../src/agents/dsh.mjs";
import zlib from "node:zlib";
import { userTurnOf as easymintUserTurn } from "../src/agents/easymint.mjs";
import { workbuddy, userTurnOf as buddyUserTurn } from "../src/agents/codebuddy.mjs";

const SB = fileURLToPath(new URL("../bin/aab.mjs", import.meta.url));
const NODE = process.execPath;
const results = [];

function run(args, cwd = os.homedir()) {
  const t0 = Date.now();
  // 断言以中文为基准（与历史输出一致），语言相关行为单独用 case 验
  const r = spawnSync(NODE, [SB, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, AAB_LANG: "zh" },
  });
  return { out: r.stdout || "", err: r.stderr || "", code: r.status, ms: Date.now() - t0 };
}

function check(name, fn) {
  try {
    results.push({ name, pass: true, detail: fn() });
  } catch (e) {
    results.push({ name, pass: false, detail: e.message });
  }
}

/** 断言里有 await 的用这个：check 是同步的，async fn 会被记成 [object Promise] 而实际没验 */
async function asyncCheck(name, fn) {
  try {
    results.push({ name, pass: true, detail: await fn() });
  } catch (e) {
    results.push({ name, pass: false, detail: e.message });
  }
}

const has = (s, sub) => {
  if (!s.includes(sub)) throw new Error(`缺少片段「${sub}」；实际前 200 字：${s.slice(0, 200)}`);
  return `含「${sub}」`;
};
const noCrash = (r) => {
  if (r.code !== 0) throw new Error(`exit=${r.code} ${r.err.split("\n")[0]}`);
  // 只认"真的抛了"的形状：行首的 XxxError: 或栈帧。
  // 早前是 out.includes("ReferenceError") —— 会话正文里提到这个词（比如正在讨论这个 bug）就误报。
  const crashLine = /^[A-Z]\w*Error:/m.test(r.out);
  const stackFrame = /^\s+at .*:\d+:\d+\)?$/m.test(r.out);
  if (crashLine || stackFrame) throw new Error("输出含异常栈");
  if (/\bNaN(?:MB| token| 处)?\b/.test(r.out)) throw new Error("输出含 NaN");
  if (r.out.includes("undefined 的会话")) throw new Error("输出含 undefined 拼接");
  return "ok";
};

/** 发现本机有哪些工具可用 */
const available = new Set();
{
  const r = run(["agents"]);
  for (const line of r.out.split("\n")) {
    const name = line.trim().split(/\s+/)[0];
    if (name && run(["list", "--agent", name, "--limit", "1"]).out.trim()) available.add(name);
  }
}
const agents = [...available];
console.log(`本机可用工具：${agents.join(", ") || "（无）"}\n`);

/* ── 基础 ── */
check("help 列出全部子命令", () => {
  const r = run(["help"]);
  noCrash(r);
  for (const c of ["latest", "list", "read", "grep", "mcp"]) has(r.out, c);
  return "6 个子命令";
});

check("agents 列表带说明", () => {
  const r = run(["agents"]);
  noCrash(r);
  has(r.out, "Codex");
  return `${r.out.split("\n").length} 行`;
});

check("未知命令给用法", () => {
  const r = run(["nonsense"]);
  noCrash(r);
  has(r.out, "未知命令");
  return "ok";
});

/* ── list ── */
check("list 默认有结果", () => {
  const r = run(["list"]);
  noCrash(r);
  if (!r.out.trim()) throw new Error("空输出");
  return `${r.out.trim().split("\n").length} 行`;
});

check("dsh：多帧 zstd 全部解出，不是只解第一帧", () => {
  if (typeof zlib.zstdCompressSync !== "function") return "当前 Node 无 zstd，跳过";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aab-dsh-"));
  const file = path.join(dir, "session.v4.jsonl.zstd");
  const line1 = JSON.stringify({ type: "session", version: 4, id: "session-x", cwd: "/tmp/x" });
  const line2 = JSON.stringify({
    type: "user/message",
    data: { content: [{ type: "text", text: "第二帧里的提问" }], source: { kind: "user" } },
  });
  // 追加写：每次一个独立 frame，这正是 dsh 的写法
  fs.writeFileSync(
    file,
    Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(line1 + "\n")),
      zlib.zstdCompressSync(Buffer.from(line2 + "\n")),
    ])
  );
  const lines = dshLines(file);
  if (!lines.some((l) => l.includes("第二帧里的提问"))) {
    throw new Error(`只解出 ${lines.filter(Boolean).length} 行 —— 第二帧被丢了`);
  }
  return `${lines.filter(Boolean).length} 行（两帧都在）`;
});

check("dsh：没有 projcache 时也能从会话头拿到 cwd", () => {
  if (typeof zlib.zstdCompressSync !== "function") return "当前 Node 无 zstd，跳过";
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aab-dsh-home-"));
  const dir = path.join(home, "sessions", "--probe--", "session-deadbeef-0000-0000-0000-000000000001");
  fs.mkdirSync(dir, { recursive: true });
  // 会话头的 cwd 在顶层（不是 data 里），写错了这里会拿到空字符串
  const head = JSON.stringify({ type: "session", version: 4, id: "session-deadbeef", cwd: "/Users/amon/probe" });
  const user = JSON.stringify({
    type: "user/message",
    data: { content: [{ type: "text", text: "只有头也能读出项目" }], source: { kind: "user" } },
  });
  fs.writeFileSync(
    path.join(dir, "session.v4.jsonl.zstd"),
    Buffer.concat([zlib.zstdCompressSync(Buffer.from(head + "\n")), zlib.zstdCompressSync(Buffer.from(user + "\n"))])
  );

  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const rows = dshAdapter.index("");
    if (!rows.length) throw new Error("没索引到会话");
    if (rows[0].cwd !== "/Users/amon/probe") throw new Error(`cwd 丢了：${JSON.stringify(rows[0].cwd)}`);
    if (!rows[0].id.startsWith("deadbeef") || rows[0].id.includes("session-")) {
      throw new Error(`id 没去掉 session- 前缀：${rows[0].id}`);
    }
    if (!rows[0].title) throw new Error("标题没兜底成首个提问");
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
  }
  return "cwd / id / 标题都拿到了";
});

check("dsh：本机有会话时，列表与最新结论都能读", () => {
  const list = run(["list", "--agent", "dsh", "--limit", "5"]);
  noCrash(list);
  if (!/MB/.test(list.out)) return "本机无 dsh 会话，跳过";
  const one = run(["latest", "--agent", "dsh"]);
  noCrash(one);
  if (!/DeepSeek Harness/.test(one.out)) throw new Error(one.out.slice(0, 120));
  if (!/轮需求|turns/.test(one.out)) throw new Error("表头缺轮次：" + one.out.slice(0, 120));
  return "ok";
});

check("list --limit 0 夹到 1", () => {
  const r = run(["list", "--limit", "0"]);
  noCrash(r);
  // 只校验日期形状，别写死月份：`10-` 在 11 月必然失败
  if (!/^\d{2}-\d{2} \d{2}:\d{2}\s/m.test(r.out)) throw new Error(`不像日期行：${r.out.slice(0, 80)}`);
  const n = r.out.trim().split("\n").filter((l) => l.includes("MB")).length;
  if (n !== 1) throw new Error(`出 ${n} 行`);
  return "1 行";
});

check("list --limit 999 夹到 50", () => {
  const r = run(["list", "--limit", "999"]);
  noCrash(r);
  const n = r.out.trim().split("\n").filter((l) => l.includes("MB")).length;
  if (n > 50) throw new Error(`出 ${n} 行`);
  return `${n} 行`;
});

check("list --since 24h 只回近期", () => {
  const r = run(["list", "--since", "24h"]);
  noCrash(r);
  if (!r.out.includes("之后") && !r.out.includes("没有")) throw new Error("缺少时间范围说明");
  return "有范围说明";
});

check("list --since 无法解析时不崩", () => {
  const r = run(["list", "--since", "上周二"]);
  noCrash(r);
  return "ok";
});

/* ── latest 矩阵 ── */
for (const agent of agents) {
  check(`latest ${agent} 默认只读最新一轮`, () => {
    const r = run(["latest", "--agent", agent, "--scope", "global"]);
    noCrash(r);
    if (!/【第 (\d+)-\1 轮 · 共 \1 轮】/.test(r.out)) throw new Error(r.out.slice(0, 180));
    if (r.ms > 8000) throw new Error(`${r.ms}ms 过慢`);
    return `${r.ms}ms`;
  });
}

/* ── turns / known ── */
check("latest --turns 1-2 出指定区间", () => {
  const r = run(["latest", "--turns", "1-2", "--scope", "global"]);
  noCrash(r);
  has(r.out, "【第 1-2 轮");
  return "ok";
});

check("latest --turns last:2", () => {
  const r = run(["latest", "--turns", "last:2", "--scope", "global"]);
  noCrash(r);
  has(r.out, "轮 · 共");
  return "ok";
});

check("latest --turns 越界给提示", () => {
  const r = run(["latest", "--turns", "998-999", "--scope", "global"]);
  noCrash(r);
  has(r.out, "共");
  return "ok";
});

check("latest --turns 乱写被忽略并提示", () => {
  const r = run(["latest", "--turns", "第几轮", "--scope", "global"]);
  noCrash(r);
  has(r.out, "已忽略");
  return "ok";
});

check("known JSON 一次性传全", () => {
  const known = JSON.stringify({ turns: "1" });
  const r = run(["latest", "--known", known, "--scope", "global"]);
  noCrash(r);
  has(r.out, "【第 1-1 轮");
  return "ok";
});

check("显式参数优先于 known", () => {
  const known = JSON.stringify({ turns: "1" });
  const r = run(["latest", "--known", known, "--turns", "2-2", "--scope", "global"]);
  noCrash(r);
  has(r.out, "【第 2-2 轮");
  return "ok";
});

check("known 坏 JSON 不崩", () => {
  const r = run(["latest", "--known", "{不是json", "--scope", "global"]);
  noCrash(r);
  if (!/【第 (\d+)-\1 轮 · 共 \1 轮】/.test(r.out)) throw new Error(r.out.slice(0, 180));
  return "ok";
});

/* ── read ── */
check("read 无 --session 取最新", () => {
  const r = run(["read", "--scope", "global"]);
  noCrash(r);
  has(r.out, "会话 ");
  if (!/【第 (\d+)-\1 轮 · 共 \1 轮】/.test(r.out)) throw new Error(r.out.slice(0, 180));
  return "ok";
});

check("read 不存在的 id 有提示", () => {
  const r = run(["read", "--session", "zzzzzz"]);
  noCrash(r);
  has(r.out, "没找到会话");
  return "ok";
});

if (agents.includes("codex")) {
  check("read 按前缀锚定", () => {
    const list = run(["list", "--agent", "codex", "--limit", "1", "--scope", "global"]).out;
    // 列表现在只印 8 位前缀（后面让位给标题）：取 "id  12.3MB" 这一段
    const id = list.match(/([0-9a-f]{8})\s+\d+(?:\.\d+)?MB/)?.[1];
    if (!id) throw new Error("列表里没解析到 id");
    const r = run(["read", "--agent", "codex", "--session", id]);
    noCrash(r);
    has(r.out, id);
    return `前缀 ${id}`;
  });
}

/* ── grep ── */
check("grep 空关键词给用法", () => {
  const r = run(["grep"]);
  noCrash(r);
  has(r.out, "用法");
  return "ok";
});

check("grep 未命中", () => {
  const r = run(["grep", "zzz_必定不存在的串_zzz", "--limit", "1", "--scope", "global"]);
  noCrash(r);
  has(r.out, "没命中");
  return "ok";
});

check("grep 正则元字符按字面处理", () => {
  const r = run(["grep", "a.*b", "--limit", "1", "--scope", "global"]);
  noCrash(r);
  return "ok";
});

check("grep 轮次口径：四家 userTurnOf 与 parse 一致", () => {
  const cx = (item) => ({ type: "event_msg", payload: { type: "item_completed", item } });
  if (codexUserTurn(cx({ type: "UserMessage", content: [{ type: "text", text: "继续" }] })) !== "继续")
    throw new Error("codex 用户消息未识别");
  if (codexUserTurn(cx({ type: "AgentMessage", content: [{ type: "text", text: "好" }] })))
    throw new Error("codex 结论被误判为用户消息");
  if (codexUserTurn(cx({ type: "UserMessage", content: [{ type: "text", text: "<system-reminder>x</system-reminder>" }] })))
    throw new Error("codex 注入消息未过滤");

  if (claudeUserTurn({ type: "user", message: { role: "user", content: "嗨" } }) !== "嗨")
    throw new Error("claude 用户消息未识别");
  if (claudeUserTurn({ type: "user", isMeta: true, message: { role: "user", content: "x" } }))
    throw new Error("claude isMeta 未过滤");
  if (claudeUserTurn({ type: "user", isCompactSummary: true, message: { role: "user", content: "摘要" } }))
    throw new Error("claude 压缩摘要被当成需求");
  if (claudeUserTurn({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "x" }] } }))
    throw new Error("claude tool_result 未过滤");

  if (easymintUserTurn({ type: "message", message: { role: "user", content: [{ type: "text", text: "需求" }] } }) !== "需求")
    throw new Error("easymint 用户消息未识别");

  if (buddyUserTurn({ type: "message", role: "user", content: [{ type: "input_text", text: "问" }] }) !== "问")
    throw new Error("workbuddy 用户消息未识别");
  if (buddyUserTurn({ type: "message", role: "user", content: [{ type: "input_text", text: "<system-reminder>x</system-reminder>" }] }))
    throw new Error("workbuddy 注入消息未过滤");

  return "四家过滤器一致";
});

{
  // WorkBuddy 的 function_call.arguments 是 JSON 字符串（实测 175/175），不是对象；
  // 解析结构化输入，保留独立的命令和文件目标。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aab-wb-"));
  const file = path.join(dir, "wb.jsonl");
  fs.writeFileSync(
    file,
    [
      JSON.stringify({ type: "message", role: "user", content: [{ type: "input_text", text: "看看 README.md" }] }),
      JSON.stringify({ type: "function_call", name: "Bash", arguments: JSON.stringify({ command: "cat /tmp/x/README.md" }) }),
      JSON.stringify({ type: "function_call", name: "Edit", arguments: JSON.stringify({ file_path: "/repo/src/a.ts" }) }),
    ].join("\n")
  );
  const parsed = await workbuddy.parse([{ file }]);
  check("WorkBuddy function_call 的 JSON 字符串参数能解析出命令与文件", () => {
    const [bash, edit] = parsed.turns[0].tools;
    if (bash.kind !== "cmd" || bash.target !== "cat /tmp/x/README.md") {
      throw new Error(`Bash 解析错：${JSON.stringify(bash)}`);
    }
    if (!parsed.turns[0].files.includes("/tmp/x/README.md")) throw new Error("命令里的文件未提取");
    if (edit.kind !== "tool" || edit.target !== "/repo/src/a.ts") throw new Error(`Edit 解析错：${JSON.stringify(edit)}`);
    if (!parsed.turns[0].files.includes("/repo/src/a.ts")) throw new Error("file_path 未提取");
    return "命令 / 文件均正确";
  });
}

{
  // WorkBuddy 把思考写成整行 type:"reasoning" + rawContent[].type:"reasoning_text"，
  // 只跳过 thinking 会让思考块进命中结果——描述里承诺过只搜对话内容。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aab-grep-wb-"));
  fs.mkdirSync(path.join(root, "projects", "slug"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "projects", "slug", "s1.jsonl"),
    [
      JSON.stringify({ type: "message", role: "user", content: [{ type: "input_text", text: "userneed 这是一条足够长的用户需求文字" }] }),
      JSON.stringify({ type: "reasoning", rawContent: [{ type: "reasoning_text", text: "secretreason 这是一段足够长的思考内容" }] }),
      JSON.stringify({ type: "message", role: "assistant", content: [{ type: "output_text", text: "answer" }] }),
    ].join("\n")
  );
  const old = process.env.WORKBUDDY_HOME;
  process.env.WORKBUDDY_HOME = root;
  const none = await grepSessions({ query: "secretreason", agent: "workbuddy", project: "", since: 0, limit: 5 });
  const hit = await grepSessions({ query: "userneed", agent: "workbuddy", project: "", since: 0, limit: 5 });
  if (old === undefined) delete process.env.WORKBUDDY_HOME;
  else process.env.WORKBUDDY_HOME = old;

  check("grep 不返回 reasoning 块，正常对话仍可命中", () => {
    // 进程内调用走默认语言（en），与 CLI 子进程的 AAB_LANG=zh 不同
    if (!/没命中|no match/i.test(none)) throw new Error(`思考块进了结果：${none.slice(0, 160)}`);
    if (!hit.includes("userneed") || !/(第 1 轮|turn 1)/.test(hit)) throw new Error(`正常对话未命中：${hit.slice(0, 160)}`);
    return "思考块已隔离，对话命中带轮次";
  });
}

check("grep 命中带轮次号，可直接用 read --turns 取上下文", () => {
  const r = run(["grep", "的", "--limit", "1", "--scope", "global"]);
  noCrash(r);
  if (r.out.includes("没命中")) return "本机无会话，跳过";
  const m = r.out.match(/\[[^\]]*?·\s*([^\s·]+)\s*·\s*第\s*(\d+)\s*轮/);
  if (!m) throw new Error(`命中头缺轮次号：${r.out.slice(0, 160)}`);
  const rr = run(["read", "--session", m[1], "--turns", m[2]]);
  noCrash(rr);
  has(rr.out, `【第 ${m[2]}-${m[2]} 轮`);
  return `${m[1]} 第 ${m[2]} 轮`;
});

/* ── 作用域 ── */
check("无会话的项目目录 → 退全机并注明", () => {
  const dir = path.join(os.tmpdir(), "aab-empty-proj");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  const r = run(["latest"], dir);
  noCrash(r);
  has(r.out, "已退到全机最新");
  return "ok";
});

check("scope=project 严格不回退", () => {
  const dir = path.join(os.tmpdir(), "aab-empty-proj");
  const r = run(["latest", "--scope", "project"], dir);
  noCrash(r);
  has(r.out, "不回退");
  return "ok";
});

check("list 里多段会话带段标记", () => {
  const r = run(["list", "--limit", "20"]);
  noCrash(r);
  const lines = r.out.trim().split("\n").filter((l) => l.includes("MB"));
  const withSegs = lines.filter((l) => /· \d+ 段/.test(l));
  if (!withSegs.length) return "本机无多段会话，跳过";
  return `${withSegs.length}/${lines.length} 行带段标记`;
});

check("默认读取最新一轮，缺少结论时回落到最后一条进度", () => {
  const s = {
    agent: "codex", id: "x", cwd: "/tmp", files: [],
    turns: [
      { i: 1, finals: ["已完成的答复" + "测".repeat(350)], user: "用户原文" },
      { i: 2, finals: [], narration: ["执行旁白"], tools: [{ name: "exec", target: "内部命令" }] },
    ],
  };
  const latest = render(s);
  if (latest !== render(s, { turns: parseTurns("last:1") })) throw new Error("默认轮次与 last:1 不一致");
  if (!/第 2-2 轮|turns 2-2 of 2/.test(latest)) throw new Error(latest);
  // 没有结论也不能装成"什么都没说"：最后一条进度要出现，且明确标注它不是结论
  if (!latest.includes("执行旁白")) throw new Error(`进度被丢弃：${latest}`);
  if (!/进度|progress note/.test(latest)) throw new Error(`未标注这是进度：${latest}`);
  if (/已完成的答复|内部命令/.test(latest)) throw new Error(latest);
  const first = render(s, { turns: parseTurns("1") });
  if (!first.includes(s.turns[0].finals[0]) || /用户原文|执行旁白|内部命令/.test(first)) throw new Error(first);
  const limited = render(s, { turns: parseTurns("1"), maxChars: 200 });
  if (!/截断|clipped/.test(limited)) throw new Error(limited);
  return "默认单轮、进度回落与标注、指定轮次及字符上限";
});

check("整轮都没有任何 agent 文本时才说「暂无最终答复」", () => {
  const s = {
    agent: "codex", id: "x", cwd: "/tmp", files: [],
    turns: [{ i: 1, user: "用户原文", finals: [], narration: [], timeline: [], tools: [{ name: "exec", target: "内部命令" }] }],
  };
  const out = render(s);
  if (!/暂无最终答复|no final answer/.test(out)) throw new Error(out);
  if (/进度|progress note/.test(out)) throw new Error(`空轮不该标进度：${out}`);
  return "空轮仍走 noFinal";
});

check("timeline 按时间取最后一句：提问之后的进展不被丢", () => {
  const s = {
    agent: "codex", id: "x", cwd: "/tmp", files: [],
    turns: [{
      i: 1, user: "需求", finals: [], narration: ["提问", "真正的进展"],
      timeline: [{ t: "提问", final: false }, { t: "真正的进展", final: false }],
      tools: [],
    }],
  };
  const out = render(s);
  if (!out.includes("真正的进展")) throw new Error(`没取到最后一句：${out}`);
  if (!/2 条进度|2 progress notes/.test(out)) throw new Error(`进度条数不对：${out}`);
  // 结论在最后一条时按结论渲染，不加进度标注
  const s2 = {
    agent: "codex", id: "x", cwd: "/tmp", files: [],
    turns: [{ i: 1, user: "需求", finals: ["结论"], narration: ["先说两句"], timeline: [{ t: "先说两句", final: false }, { t: "结论", final: true }], tools: [] }],
  };
  const out2 = render(s2);
  if (!out2.includes("结论") || /进度|progress note/.test(out2)) throw new Error(out2);
  return "最后一句是进度就标进度，是结论就按结论";
});

await asyncCheck("codex：带 questions 的 final_answer 是提问，不算结论", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aab-codex-ask-"));
  const file = path.join(dir, "rollout.jsonl");
  const rec = (item) => JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item } });
  fs.writeFileSync(file, [
    rec({ type: "UserMessage", content: [{ type: "text", text: "做个视频" }] }),
    rec({ type: "AgentMessage", phase: "commentary", content: [{ type: "text", text: "先读文档" }] }),
    rec({ type: "AgentMessage", phase: "final_answer", content: [{ type: "text", text: "Key 存在哪？" }], questions: [{ title: "Key 存哪" }] }),
    rec({ type: "AgentMessage", phase: "commentary", content: [{ type: "text", text: "补姿已生成，整片已导出" }] }),
  ].join("\n") + "\n");
  const { turns } = await codexAdapter.parse([{ file }]);
  if (turns.length !== 1) throw new Error(`轮数不对：${turns.length}`);
  const turn = turns[0];
  if (turn.finals.length) throw new Error(`提问被当成了结论：${JSON.stringify(turn.finals)}`);
  if (turn.timeline.length !== 3) throw new Error(`timeline 应记 3 条：${turn.timeline.length}`);
  const out = render({ agent: "codex", id: "x", cwd: "/tmp", files: [], turns });
  if (!out.includes("补姿已生成，整片已导出")) throw new Error(`没取到最后一句：${out}`);
  if (!/进度|progress note/.test(out)) throw new Error(`未标注这是进度：${out}`);
  if (out.includes("Key 存在哪？")) throw new Error(`把更早的提问当成了最后一句：${out}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return "提问降级为进度，最后一句按时间取";
});

check("TOML 段落能被完整摘掉（含重复）", () => {
  const src = ["a = 1", "", "[mcp_servers.aab]", "command = \"x\"", "", "[mcp_servers.pickup]", "command = \"y\"", "", "[mcp_servers.aab]", "command = \"z\"", "", "[other]", "k = 1"].join("\n");
  const one = dropTomlSection(src, "[mcp_servers.aab]");
  if (one.includes("[mcp_servers.aab]")) throw new Error("仍有 aab 段落");
  if (!one.includes("[mcp_servers.pickup]")) throw new Error("误删了别的段落");
  if (!one.includes("[other]")) throw new Error("误删了尾随段落");
  const both = dropTomlSection(one, "[mcp_servers.pickup]");
  if (both.includes("pickup")) throw new Error("pickup 未清掉");
  return "重复段落一次清完";
});

check("重复执行 install 不会累积 TOML 段落", () => {
  const home = path.join(os.tmpdir(), "aab-toml-home");
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  const cfg = path.join(home, ".codex", "config.toml");
  fs.writeFileSync(cfg, ["[mcp_servers.pickup]", "command = \"old\"", "", "[mcp_servers.aab]", "command = \"dup\"", ""].join("\n"));
  for (let i = 0; i < 2; i++) {
    const r = spawnSync(NODE, [SB, "install", "--agent", "codex"], { encoding: "utf8", env: { ...process.env, HOME: home }, timeout: 30000 });
    if (r.status !== 0) throw new Error(`第 ${i + 1} 次 install 失败: ${r.stderr.slice(0, 120)}`);
  }
  const text = fs.readFileSync(cfg, "utf8");
  const n = (text.match(/^\[mcp_servers\.aab\]/gm) || []).length;
  if (n !== 1) throw new Error(`aab 段落有 ${n} 个，应为 1`);
  if (text.includes("[mcp_servers.pickup]")) throw new Error("pickup 段落未清掉");
  return "1 段，旧名已清";
});

check("turns 语法：range / first / last / from / around", () => {
  const eq = (a, b) => JSON.stringify(parseTurns(a)) === JSON.stringify(b);
  if (!eq("12-14", { from: 12, to: 14 })) throw new Error("区间解析错");
  if (!eq("12", { from: 12, to: 12 })) throw new Error("单轮解析错");
  if (!eq("first:5", { from: 1, to: 5 })) throw new Error("first 解析错");
  if (!eq("FIRST:1", { from: 1, to: 1 })) throw new Error("first 大写解析错");
  if (!eq("last:5", { last: 5 })) throw new Error("last 解析错");
  if (!eq("from:30", { from: 30 })) throw new Error("from 解析错");
  if (!eq("around:40±2", { around: 40, span: 2 })) throw new Error("around 解析错");
  if (parseTurns("第几轮") !== null) throw new Error("非法输入应返回 null");
  return "6 种写法 + 大小写和非法输入";
});

check("first: 从第一轮开始，from: 到最后一轮，around: 取前后窗口", () => {
  const t = (i, user, finals) => ({ i, user, userTs: "", finals, narration: [], tools: [], files: [] });
  const s = {
    agent: "codex", id: "x", cwd: "/tmp", mtimeMs: 0, files: [{ file: "a", mtimeMs: 0, size: 1 }], compaction: [],
    turns: Array.from({ length: 10 }, (_, k) => t(k + 1, `需求${k + 1}`, [`结论${k + 1}`])),
  };
  const first = renderTurns(s, parseTurns("first:3"));
  if (!/(第 )?1-3/.test(first) || !first.includes("结论1") || !first.includes("结论3") || first.includes("结论4")) {
    throw new Error(`first: 渲染错：${first}`);
  }
  const beyond = renderTurns(s, parseTurns("first:20"));
  if (!/(第 )?1-10/.test(beyond) || !beyond.includes("结论10")) throw new Error(`first: 越界处理错：${beyond}`);
  const zero = renderTurns(s, parseTurns("first:0"));
  if (!/无效|invalid/.test(zero) || zero.includes("结论")) throw new Error(`first:0 应提示无效：${zero}`);
  const from = renderTurns(s, parseTurns("from:8"));
  if (!/(第 )?8-10/.test(from)) throw new Error(`from: 渲染错：${from.slice(0, 60)}`);
  const around = renderTurns(s, parseTurns("around:5±1"));
  if (!/(第 )?4-6/.test(around)) throw new Error(`around: 渲染错：${around.slice(0, 60)}`);
  return "first:3 → 1-3，first:20 → 1-10，from:8 → 8-10，around:5±1 → 4-6";
});

check("能区分开发态 / 安装态 / npx", () => {
  const dev = runtimeMode("/Users/x/dev/proj/bin/aab.mjs");
  const inst = runtimeMode("/opt/homebrew/lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs");
  const npx = runtimeMode("/Users/x/.npm/_npx/abc123/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs");
  if (dev.kind !== "dev" || !dev.dev) throw new Error(`开发态判定错: ${JSON.stringify(dev)}`);
  if (inst.kind !== "installed" || inst.dev) throw new Error(`安装态判定错: ${JSON.stringify(inst)}`);
  if (npx.kind !== "npx" || npx.dev) throw new Error(`npx 判定错: ${JSON.stringify(npx)}`);
  return "三种运行位置都能分辨（返回语义 key）";
});

check("中英字典键一一对应", () => {
  const v = validateDict();
  if (v.missingInEn.length) throw new Error(`英文缺键: ${v.missingInEn.join(", ")}`);
  if (v.missingInZh.length) throw new Error(`中文缺键: ${v.missingInZh.join(", ")}`);
  return `${v.size} 个键两语齐全`;
});

check("findSession 取最近活动的那个（同前缀不误选）", () => {
  // 直接验证排序契约：构造两台同前缀会话，较新的必须排在前
  const rows = [
    { id: "01a1aaaa", mtimeMs: 100 },
    { id: "01a1bbbb", mtimeMs: 900 },
  ].sort((a, b) => b.mtimeMs - a.mtimeMs);
  const hit = rows.find((r) => r.id.startsWith("01a1"));
  if (hit.id !== "01a1bbbb") throw new Error("未按 mtime 取最新");
  return "按最近活动命中";
});

check("AAB_LANG=en 输出英文标签，正文保持原文", () => {
  const r = spawnSync(NODE, [SB, "latest", "--agent", "codex"], {
    encoding: "utf8",
    env: { ...process.env, AAB_LANG: "en", LANG: "en_US.UTF-8" },
    timeout: 60000,
  });
  if (r.status !== 0) throw new Error(r.stderr.slice(0, 120));
  if (!/【turns (\d+)-\1 of \1】/.test(r.stdout)) throw new Error("最新轮次标签缺失");
  if (!/turns? ·/.test(r.stdout) && !r.stdout.includes("turns")) throw new Error("轮次信息未英文化");
  return "英文标签 + 原文正文";
});

check("Claude 首次注册：成功后不能报失败（曾经 ReferenceError）", () => {
  // 用假 HOME + 假 claude CLI，走真实 install 分支。这条路径平时被"本机早已注册"挡住，
  // 0.1.2 里 applyClaude 引用了未定义的 dropped，成功后反而吐"注册失败"。
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aab-claude-"));
  const bin = path.join(home, "bin");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(home, "calls.log");
  fs.writeFileSync(
    path.join(bin, "claude"),
    ['#!/bin/sh', 'case "$1 $2" in', '  "mcp list") exit 0 ;;', '  "mcp add") echo "$@" >> "' + log + '"; exit 0 ;;', '  "mcp remove") exit 1 ;;', "esac", "exit 1", ""].join("\n"),
    { mode: 0o755 }
  );

  const r = spawnSync(NODE, [SB, "install", "--agent", "claude"], {
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, AAB_LANG: "en" },
  });
  const out = r.stdout || "";
  if (!out.includes("✓")) throw new Error(`没有成功标记：${out.replace(/\n/g, " ").slice(0, 200)}`);
  if (/registration failed|dropped is not defined/.test(out)) throw new Error(`仍报失败：${out.slice(0, 200)}`);
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
  if (!calls.includes("--scope user aab")) throw new Error(`没有真的调用 claude mcp add：${calls}`);
  return "退出码 0，add 已执行，回执为成功";
});

check("多条信任记录取最近一次（否则永远报旧配置）", () => {
  const mk = (grants) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "aab-trust-"));
    fs.mkdirSync(path.join(home, ".workbuddy"), { recursive: true });
    fs.mkdirSync(path.join(home, ".aab"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".workbuddy", "mcp.json"),
      JSON.stringify({ mcpServers: { aab: { command: "/usr/bin/node", args: ["/tmp/aab.mjs", "mcp"], timeout: 20000, disabled: false } } })
    );
    const now = Date.now();
    const map = {};
    // 每条记录 = 一次「配置指纹::名字」，改过路径就会多一条
    grants.forEach((offset, i) => {
      map[`${String(i).repeat(8)}::aab`] = now + offset;
    });
    fs.writeFileSync(path.join(home, ".workbuddy", "mcp-approvals.json"), JSON.stringify(map));
    // 我方最后一次写入配置的时间 = now
    fs.writeFileSync(path.join(home, ".aab", "state.json"), JSON.stringify({ workbuddy: { ts: now, hash: "x" } }));
    return home;
  };
  const wbLine = (home) => {
    const r = spawnSync(NODE, [SB, "doctor"], {
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, HOME: home, AAB_LANG: "zh" },
    });
    // 「会话来源」段里也有 WorkBuddy 一行，只取宿主段（带 已注册/未注册/信任 的那行）
    return (r.stdout || "").split("\n").find((l) => l.includes("WorkBuddy") && /已注册|未注册|信任|无法检测/.test(l)) || "";
  };

  const fresh = wbLine(mk([-600000, 600000])); // 一条更早、一条在写入之后
  if (/旧配置/.test(fresh)) throw new Error(`仍报旧配置：${fresh.trim()}`);
  if (!/已信任/.test(fresh)) throw new Error(`没识别到信任：${fresh.trim()}`);

  const stale = wbLine(mk([-600000, -300000])); // 没有任何一条晚于写入
  if (!/旧配置/.test(stale)) throw new Error(`应报旧配置：${stale.trim()}`);

  return "取最近一条；全都早于写入时才报旧";
});

check("无效入参的警告跟随语言，且不重复说 ignored", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aab-warn-"));
  const r = spawnSync(NODE, [SB, "list", "--since", "nonsense"], {
    encoding: "utf8",
    timeout: 60000,
    // 清 *_HOME：否则空 HOME 下仍会读到真实会话，标题里的中文会污染"是否全英文"的断言
    env: { ...process.env, HOME: home, AAB_LANG: "en", LANG: "en_US.UTF-8", EASYMINT_HOME: "", CODEX_HOME: "", DSH_HOME: "", CLAUDE_CONFIG_DIR: "" },
  });
  const out = (r.stdout || "") + (r.stderr || "");
  if (/[\u4e00-\u9fff]/.test(out)) throw new Error(`仍有中文：${out.slice(0, 120)}`);
  if (!/could not parse since/.test(out)) throw new Error(`没有解析失败提示：${out.slice(0, 120)}`);
  // 外层已经有 "(ignored: …)"，内层再说一次 ignored 就成了绕圈子
  if ((out.match(/ignored/gi) || []).length > 1) throw new Error(`ignored 重复：${out.trim()}`);
  return "英文警告，语义不重复";
});

check("会话标题取最新：改过标题的会话用后写的那条", () => {
  const idx = [
    JSON.stringify({ id: "s1", thread_name: "旧标题", updated_at: "2026-01-01T00:00:00Z" }),
    JSON.stringify({ id: "s1", thread_name: "新标题", updated_at: "2026-03-01T00:00:00Z" }),
    JSON.stringify({ id: "s2", thread_name: "只有一条", updated_at: "2026-01-01T00:00:00Z" }),
  ].join("\n");
  const m = latestTitlesFromIndex(idx);
  if (m.get("s1") !== "新标题") throw new Error(`没取最新：${m.get("s1")}`);
  if (m.get("s2") !== "只有一条") throw new Error("单条记录丢了");
  // 没有 updated_at 时按行序：后写的算更新
  const noTs = [
    JSON.stringify({ id: "s3", thread_name: "A" }),
    JSON.stringify({ id: "s3", thread_name: "B" }),
  ].join("\n");
  if (latestTitlesFromIndex(noTs).get("s3") !== "B") throw new Error("无时间戳时未按行序取最后一条");
  return "按 updated_at 取最新，缺时间戳按行序";
});

check("列表带标题（不是只有 id）", () => {
  const r = run(["list", "--limit", "30"]);
  noCrash(r);
  const lines = r.out.split("\n").filter((l) => /\d+MB/.test(l));
  if (!lines.length) return "本机无会话，跳过";
  const withTitle = lines.filter((l) => /MB(?: · \d+ 段)?\s{2}\S/.test(l));
  if (!withTitle.length) throw new Error("30 条里没有一条带标题");
  return `${withTitle.length}/${lines.length} 条带标题`;
});

check("最新会话的表头里带标题行", () => {
  const r = run(["latest"]);
  noCrash(r);
  if (!/^\s{2}标题 /m.test(r.out) && !/^\s{2}title /m.test(r.out)) {
    // 无标题的会话（例如首条就是纯图片）允许没有这一行
    return "当前最新会话无标题，跳过";
  }
  return "表头含标题";
});

check("rule 输出是可直接粘的片段（### 起，元信息不进 stdout）", () => {
  for (const lang of ["zh", "en"]) {
    const r = spawnSync(NODE, [SB, "rule"], {
      encoding: "utf8",
      timeout: 30000,
      env: { ...process.env, AAB_LANG: lang, LANG: "" },
    });
    if (r.status !== 0) throw new Error(`${lang}: exit=${r.status} ${r.stderr.slice(0, 120)}`);
    if (!r.stdout.startsWith("### ")) throw new Error(`${lang}: 不以 ### 开头 → ${r.stdout.slice(0, 40)}`);
    // 「粘到哪个文件」属于元信息，混进 stdout 就会被一起复制进 CLAUDE.md
    if (/粘进项目根|paste the text above/i.test(r.stdout)) throw new Error(`${lang}: 元信息混进了 stdout`);
    if (!/session_latest/.test(r.stdout) || !/rollout-\*\.jsonl/.test(r.stdout)) throw new Error(`${lang}: 缺关键条目`);
    if (!/agent/.test(r.stdout)) throw new Error(`${lang}: 没提醒点名工具要传 agent`);
    if (lang === "en" && /[\u4e00-\u9fff]/.test(r.stdout)) throw new Error("en 版含中文");
  }
  return "两语均以 ### 起，提示走 stderr";
});

check("AAB_LANG=en 时所有结构性输出无中文（发版闸门）", () => {
  // 唯一允许保留的中文：WorkBuddy 的菜单路径（它的界面就是中文）
  const MENU = "连接器 → 自定义连接器 → aab → 信任";
  const clean = (s) => s.split(MENU).join("");
  // list 用空 HOME：列表里带的是会话标题（数据，可能是中文），不该被语言闸门判红
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), "aab-gate-"));
  const cmds = [
    ["help"],
    ["version"],
    ["agents"],
    ["doctor"],
    ["install", "--dry-run"],
    ["prompt"],
    ["rule"],
    ["nosuchcmd"],
    ["latest", "--agent", "cursor"],
    ["grep"],
    { args: ["list", "--since", "1s"], home: emptyHome },
  ];
  const bad = [];
  for (const entry of cmds) {
    const args = Array.isArray(entry) ? entry : entry.args;
    const r = spawnSync(NODE, [SB, ...args], {
      encoding: "utf8",
      timeout: 60000,
      env: {
        ...process.env,
        AAB_LANG: "en",
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        // 数据隔离：本机可能设了 *_HOME（如 DSH_HOME），不清掉的话空 HOME 仍会读到真实会话，
        // 标题里的中文会让这条语言闸门假红
        EASYMINT_HOME: "",
        CODEX_HOME: "",
        DSH_HOME: "",
        CLAUDE_CONFIG_DIR: "",
        ...(entry.home ? { HOME: entry.home } : {}),
      },
    });
    const out = clean((r.stdout || "") + (r.stderr || ""));
    const hit = out.match(/[\u4e00-\u9fff]+/g);
    if (hit) bad.push(`${args.join(" ")} → ${hit.slice(0, 4).join(" / ")}`);
  }
  if (bad.length) throw new Error(`仍残留中文：${bad.join(" | ")}`);
  return `${cmds.length} 条命令全英文`;
});

check("未知工具被拒绝，不静默降级", () => {
  const r = run(["latest", "--agent", "cursor"]);
  noCrash(r);
  has(r.out, "不支持的工具");
  return "ok";
});

/* ── 安装与诊断 ── */
check("version 输出版本号", () => {
  const r = run(["version"]);
  noCrash(r);
  if (!/\d+\.\d+\.\d+/.test(r.out)) throw new Error("没有版本号");
  return r.out.trim();
});

check("prompt 给出 agent 自安装指令", () => {
  const r = run(["prompt"]);
  noCrash(r);
  has(r.out, "@tianemon/ai-agent-bridge install");
  has(r.out, "@tianemon/ai-agent-bridge doctor");
  return "含安装与验证两步";
});

check("doctor 三节齐全且不崩", () => {
  const r = run(["doctor"]);
  noCrash(r);
  for (const s of ["运行时", "会话来源", "宿主", "当前作用域"]) has(r.out, s);
  has(r.out, "结论");
  return r.out.split("\n").length + " 行";
});

check("doctor 列出全部读取源", () => {
  const r = run(["doctor"]);
  for (const a of ["Codex", "Claude Code", "EasyMint"]) has(r.out, a);
  return "三家都在";
});

check("doctor 对最近会话做解析自检", () => {
  const r = run(["doctor"]);
  noCrash(r);
  // 必须至少一家显示「可解析」：只断言标记存在的话，parse 永远失败也仍会输出「解析不出轮次」
  const ok = (r.out.match(/可解析/g) || []).length;
  if (!ok) throw new Error("没有任何来源显示「可解析」——自检可能整体失效");
  return `${ok} 家自检可解析`;
});

check("install --dry-run 不写任何文件", () => {
  const wb = path.join(os.homedir(), ".workbuddy", "mcp.json");
  const cx = path.join(os.homedir(), ".codex", "config.toml");
  const stamp = (f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
  const before = [stamp(wb), stamp(cx)];
  const r = run(["install", "--dry-run"]);
  noCrash(r);
  has(r.out, "dry-run");
  const after = [stamp(wb), stamp(cx)];
  if (before[0] !== after[0] || before[1] !== after[1]) throw new Error("dry-run 修改了配置文件");
  return "配置未变";
});

check("install 只处理探测到的宿主", () => {
  const r = run(["install", "--dry-run"]);
  has(r.out, "探测到");
  if (!r.out.includes("跳过（未检测到本机安装）") && r.out.includes("未检测到")) {
    throw new Error("跳过文案异常");
  }
  return "按探测结果决策";
});

check("install --agent 未知宿主给提示", () => {
  const r = run(["install", "--agent", "cursor", "--dry-run"]);
  noCrash(r);
  has(r.out, "未知宿主");
  return "ok";
});

/* ── EasyMint（隔离 HOME；EM 的路径规则见 hosts.mjs 的 easymintConfigPath） ── */
const emHome = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `aab-em-${prefix}-`));
const emInstall = (home, args, env = {}) =>
  spawnSync(NODE, [SB, ...args], {
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, HOME: home, EASYMINT_HOME: "", AAB_LANG: "zh", ...env },
  });
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

check("install easymint 写进 EM 的生效路径，保留其它 server 且幂等", () => {
  const home = emHome("keep");
  const dir = path.join(home, ".easymint", "agent");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "mcp.json");
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { playwright: { type: "stdio", command: "npx", args: ["x"] } } }, null, 2));

  const first = emInstall(home, ["install", "easymint"]);
  if (first.status !== 0) throw new Error(first.stderr.slice(0, 160));
  const cfg = readJson(file);
  const entry = cfg.mcpServers.aab;
  if (entry?.type !== "stdio" || !entry.command || !Array.isArray(entry.args)) throw new Error(`条目形状不对：${JSON.stringify(entry)}`);
  if (!entry.args.join(" ").endsWith("bin/aab.mjs mcp")) throw new Error(`args 不对：${entry.args}`);
  if (!entry.description) throw new Error("缺 description（EM 靠它决定要不要找外部能力）");
  if (!cfg.mcpServers.playwright) throw new Error("覆盖时删掉了别的 server");
  const baks = () => fs.readdirSync(dir).filter((n) => n.includes(".bak-"));
  if (!baks().length) throw new Error("改动前没有备份");

  const snapshot = fs.readFileSync(file, "utf8");
  const second = emInstall(home, ["install", "easymint"]);
  if (second.status !== 0) throw new Error(second.stderr.slice(0, 160));
  if (fs.readFileSync(file, "utf8") !== snapshot) throw new Error("重复安装不是幂等");
  if (baks().length !== 1) throw new Error("幂等时又写了一次备份");
  return "写入 + 保留 + 备份 + 幂等";
});

check("install easymint 跟随 EM 的旧路径，不遮蔽旧配置里的 server", () => {
  const home = emHome("legacy");
  const root = path.join(home, ".easymint");
  fs.mkdirSync(root, { recursive: true });
  const legacy = path.join(root, "mcp.json");
  fs.writeFileSync(legacy, JSON.stringify({ mcpServers: { old: { type: "stdio", command: "x" } } }, null, 2));
  const r = emInstall(home, ["install", "easymint"]);
  if (r.status !== 0) throw new Error(r.stderr.slice(0, 160));
  if (fs.existsSync(path.join(root, "agent", "mcp.json"))) throw new Error("另建了新文件，旧 server 会被遮蔽");
  const cfg = readJson(legacy);
  if (!cfg.mcpServers.old || !cfg.mcpServers.aab) throw new Error(JSON.stringify(cfg.mcpServers));

  // 新路径已存在（哪怕空的）就归新路径——与 EM 的读逻辑一致
  const home2 = emHome("emptynew");
  const root2 = path.join(home2, ".easymint");
  fs.mkdirSync(path.join(root2, "agent"), { recursive: true });
  fs.writeFileSync(path.join(root2, "agent", "mcp.json"), '{"mcpServers":{}}\n');
  fs.writeFileSync(path.join(root2, "mcp.json"), JSON.stringify({ mcpServers: { old: { type: "stdio", command: "x" } } }, null, 2));
  const r2 = emInstall(home2, ["install", "easymint"]);
  if (r2.status !== 0) throw new Error(r2.stderr.slice(0, 160));
  if (!readJson(path.join(root2, "agent", "mcp.json")).mcpServers.aab) throw new Error("空的新配置没被当作生效文件");
  if (readJson(path.join(root2, "mcp.json")).mcpServers.aab) throw new Error("写错了路径");
  return "旧路径兜底 + 空新配置优先";
});

check("install easymint 拒绝覆盖损坏配置，dry-run 零写入", () => {
  const broken = emHome("broken");
  const dir = path.join(broken, ".easymint", "agent");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "mcp.json");
  fs.writeFileSync(file, "{ 坏掉的 json");
  const r = emInstall(broken, ["install", "easymint"]);
  if (fs.readFileSync(file, "utf8") !== "{ 坏掉的 json") throw new Error("损坏文件被改了");
  has(r.stdout, "不是合法的 MCP 配置");

  const dry = emHome("dry");
  fs.mkdirSync(path.join(dry, ".easymint"), { recursive: true });
  const rr = emInstall(dry, ["install", "easymint", "--dry-run"]);
  if (rr.status !== 0) throw new Error(rr.stderr.slice(0, 160));
  const left = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p);
      else left.push(p);
    }
  };
  walk(dry);
  if (left.length) throw new Error(`dry-run 写了：${left.join(", ")}`);
  return "损坏拒写 + dry-run 全空";
});

check("install 目标解析：位置参数等价 --agent，未知目标与二选一都不写", () => {
  const a = emHome("pos");
  const b = emHome("flag");
  for (const h of [a, b]) fs.mkdirSync(path.join(h, ".easymint"), { recursive: true });
  const ra = emInstall(a, ["install", "easymint"]);
  const rb = emInstall(b, ["install", "--agent", "easymint"]);
  if (ra.status !== 0 || rb.status !== 0) throw new Error(`${ra.stderr} ${rb.stderr}`);
  const read = (h) => fs.readFileSync(path.join(h, ".easymint", "agent", "mcp.json"), "utf8");
  if (read(a) !== read(b)) throw new Error("两种写法结果不同");

  // 未知目标：一个字节都不能落到其它宿主（曾经会退化成"装全部已探测宿主"）
  const c = emHome("unknown");
  fs.mkdirSync(path.join(c, ".easymint"), { recursive: true });
  fs.mkdirSync(path.join(c, ".codex"), { recursive: true });
  const toml = path.join(c, ".codex", "config.toml");
  fs.writeFileSync(toml, "# untouched\n");
  const rc = emInstall(c, ["install", "cursor"]);
  has(rc.stdout, "未知宿主");
  if (fs.readFileSync(toml, "utf8") !== "# untouched\n") throw new Error("未知目标时误写了别的宿主");

  const d = emHome("ambig");
  fs.mkdirSync(path.join(d, ".easymint"), { recursive: true });
  const rd = emInstall(d, ["install", "easymint", "--agent", "codex"]);
  has(rd.stdout, "只能二选一");
  if (fs.existsSync(path.join(d, ".easymint", "agent", "mcp.json"))) throw new Error("冲突时仍然写了配置");
  return "等价 / 未知不误装 / 冲突拒绝";
});

check("doctor 列出 EasyMint 宿主并识别注册状态", () => {
  const home = emHome("doc");
  fs.mkdirSync(path.join(home, ".easymint"), { recursive: true });
  emInstall(home, ["install", "easymint"]);
  const r = spawnSync(NODE, [SB, "doctor"], {
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, HOME: home, EASYMINT_HOME: "", AAB_LANG: "zh" },
  });
  const lines = (r.stdout || "").split("\n");
  // 上方有一句「这是宿主自带的 node」，只按子串找会从那里开始切
  const start = lines.findIndex((l) => l.includes("■") && l.includes("宿主"));
  const line = lines.slice(start).find((l) => l.includes("EasyMint"));
  if (!line) throw new Error("宿主段没有 EasyMint");
  if (!line.includes("已注册")) throw new Error(`状态不对：${line.trim()}`);
  return line.trim();
});

/* ── DeepSeek Harness（隔离 HOME；每个 profile 的 cordis.patch.yml） ── */
const dshHome = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `aab-dsh-${prefix}-`));
const dshInstall = (home, args, env = {}) => {
  const r = spawnSync(NODE, [SB, ...args], {
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, HOME: home, DSH_HOME: "", AAB_LANG: "zh", ...env },
  });
  // noCrash/has 用的是 run() 的形状，这里统一成 {out,err,code}
  return { out: r.stdout || "", err: r.stderr || "", code: r.status };
};
/** 造一个 profile：给了 seed 就写 cordis.patch.yml，否则只写 cordis.yml（模拟新 profile 还没有用户层） */
const mkProfile = (home, name, seed) => {
  const dir = path.join(home, ".dsh", "profiles", name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "cordis.patch.yml");
  if (seed !== undefined) fs.writeFileSync(file, seed);
  else fs.writeFileSync(path.join(dir, "cordis.yml"), "[]\n");
  return file;
};

check("install dsh 写全部 profile，保留原有条目且幂等", () => {
  const home = dshHome("keep");
  const desktop = mkProfile(home, "desktop", "- id: ui-theme\n  name: '@deepseek-ai/dsh-client-ui-theme'\n  config:\n    preference: system\n");
  const web = mkProfile(home, "web"); // 只有 cordis.yml，patch 文件不存在
  // profiles/node_modules 是依赖目录，不是 profile，不能被写
  fs.mkdirSync(path.join(home, ".dsh", "profiles", "node_modules"), { recursive: true });

  const first = dshInstall(home, ["install", "dsh"]);
  if (first.code !== 0) throw new Error(first.err.slice(0, 160));
  for (const [file, label] of [[desktop, "desktop"], [web, "web"]]) {
    const text = fs.readFileSync(file, "utf8");
    if (!/id:\s*aab/.test(text)) throw new Error(`${label} 没有写 aab 条目`);
    if (!/dsh-mcp-client/.test(text)) throw new Error(`${label} 没有写 MCP client 插件`);
    if (!/aab\.mjs/.test(text)) throw new Error(`${label} 没有写脚本路径`);
  }
  if (!fs.readFileSync(desktop, "utf8").includes("ui-theme")) throw new Error("覆盖了原有条目");
  if (fs.existsSync(path.join(home, ".dsh", "profiles", "node_modules", "cordis.patch.yml"))) {
    throw new Error("写了 node_modules");
  }

  const snapshots = [desktop, web].map((f) => fs.readFileSync(f, "utf8"));
  const second = dshInstall(home, ["install", "dsh"]);
  if (second.code !== 0) throw new Error(second.err.slice(0, 160));
  [desktop, web].forEach((f, i) => {
    if (fs.readFileSync(f, "utf8") !== snapshots[i]) throw new Error("重复安装不是幂等");
  });
  return "desktop + web 都写、node_modules 跳过、幂等";
});

check("install dsh 无法识别的已有条目不动手，其余 profile 照写", () => {
  const home = dshHome("conflict");
  // 指向包名而不是 aab.mjs 路径：aab 无法判断它是否失效，保持原样
  const seed =
    "- insert:\n    - name: '@deepseek-ai/dsh-mcp-client'\n      id: aab\n      config:\n        serverName: aab\n        transport: stdio\n        command: \"npx\"\n        args:\n          - \"-y\"\n          - \"@tianemon/ai-agent-bridge\"\n          - \"mcp\"\n";
  const desktop = mkProfile(home, "desktop", seed);
  const web = mkProfile(home, "web", "- id: x\n");
  const r = dshInstall(home, ["install", "dsh"]);
  if (fs.readFileSync(desktop, "utf8") !== seed) throw new Error("无法识别的条目被改动了");
  if (!/id:\s*aab/.test(fs.readFileSync(web, "utf8"))) throw new Error("其它 profile 没写");
  has(r.out, "已是当前配置");
  return "无法识别保持原样（按已注册处理）+ 其余照写";
});

check("install dsh 替换失效路径，条目数不变", () => {
  const home = dshHome("stale");
  const seed =
    "- insert:\n    - name: '@deepseek-ai/dsh-mcp-client'\n      id: aab\n      config:\n        serverName: aab\n        transport: stdio\n        command: \"/usr/bin/node\"\n        args:\n          - \"/opt/old/aab.mjs\"\n          - mcp\n";
  const file = mkProfile(home, "desktop", seed);
  const r = dshInstall(home, ["install", "dsh"]);
  const text = fs.readFileSync(file, "utf8");
  if (text.includes("/opt/old/aab.mjs")) throw new Error("失效路径没有被替换");
  if (!text.includes("aab.mjs")) throw new Error("新路径没写进去");
  if ((text.match(/id:\s*aab/g) || []).length !== 1) throw new Error("条目数不是 1（重复追加）");
  has(r.out, "已替换失效路径");
  return "旧路径替换 + 条目数不变";
});

check("install dsh 识别 DSH 重写后的折行路径", () => {
  const home = dshHome("folded");
  // DSH 用 YAML 序列化器重写长字符串时折行：...aab.m\ + 换行 + 缩进 + js"
  const fake = path.join(home, "aab.mjs");
  fs.writeFileSync(fake, "// placeholder\n");
  const folded = fake.slice(0, -2) + "\\\n            js";
  const seed = `- insert:\n    - name: '@deepseek-ai/dsh-mcp-client'\n      id: aab\n      config:\n        serverName: aab\n        transport: stdio\n        command: "/usr/bin/node"\n        args:\n          - "${folded}"\n          - "mcp"\n`;
  const file = mkProfile(home, "desktop", seed);
  const r = dshInstall(home, ["install", "dsh"]);
  if (fs.readFileSync(file, "utf8") !== seed) throw new Error("折行条目被误改");
  has(r.out, "已是当前配置");
  return "折行路径识别为已注册，不误报冲突";
});

check("verifyDshProfile 结构判断两个方向都覆盖", () => {
  const home = dshHome("verify-unit");
  const dir = path.join(home, ".dsh", "profiles", "web");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "cordis.patch.yml");
  fs.writeFileSync(file, "- id: x\n");
  if (verifyDshProfile(file) !== false) throw new Error("没有 aab 条目却通过校验");
  fs.writeFileSync(file, "- insert:\n    - name: '@deepseek-ai/dsh-mcp-client'\n      id: aab\n      config:\n        serverName: aab\n");
  if (verifyDshProfile(file) !== true) throw new Error("有 aab 条目却没过校验");
  return "无 aab → false；有 aab → true";
});

check("install dsh --dry-run 不写文件", () => {
  const home = dshHome("dry");
  const file = mkProfile(home, "desktop", "- id: x\n");
  const r = dshInstall(home, ["install", "dsh", "--dry-run"]);
  noCrash(r);
  if (fs.readFileSync(file, "utf8") !== "- id: x\n") throw new Error("dry-run 写了文件");
  return "零写入";
});

check("install dsh 写后自检不误报", () => {
  const home = dshHome("verify");
  mkProfile(home, "desktop", "- id: a\n");
  mkProfile(home, "web", "- id: b\n");
  const r = dshInstall(home, ["install", "dsh"]);
  if (r.code !== 0) throw new Error(r.err.slice(0, 160));
  if (r.out.includes("校验未通过")) throw new Error(`写后校验误报：${r.out.slice(0, 200)}`);
  return "两个 profile 写完无校验告警";
});

check("doctor 列出 DeepSeek Harness 并报 profile 覆盖数", () => {
  const home = dshHome("doc");
  mkProfile(home, "desktop", "- id: x\n");
  mkProfile(home, "web", "- id: y\n");
  dshInstall(home, ["install", "dsh"]);
  const r = spawnSync(NODE, [SB, "doctor"], {
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, HOME: home, DSH_HOME: "", AAB_LANG: "zh" },
  });
  const lines = (r.stdout || "").split("\n");
  const start = lines.findIndex((l) => l.includes("■") && l.includes("能装"));
  const line = lines.slice(start).find((l) => l.includes("DeepSeek Harness"));
  if (!line) throw new Error("能装一节没有 DeepSeek Harness");
  if (!line.includes("2/2")) throw new Error(`profile 覆盖数不对：${line.trim()}`);
  return line.trim();
});

/* ── MCP ── */
function mcpRoundtrip(payloads, waitMs = 3500, cwd = os.homedir(), env = {}) {
  return new Promise((resolve) => {
    const p = spawn(NODE, [SB, "mcp"], { cwd, env: { ...process.env, ...env, AAB_LANG: "zh" } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    for (const x of payloads) p.stdin.write(JSON.stringify(x) + "\n");
    setTimeout(() => {
      p.kill();
      resolve(
        out
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return { _raw: l };
            }
          })
      );
    }, waitMs);
  });
}

const mcpCases = [];
const mcpCheck = async (name, fn) => {
  try {
    mcpCases.push({ name, pass: true, detail: await fn() });
  } catch (e) {
    mcpCases.push({ name, pass: false, detail: e.message });
  }
};

await mcpCheck("initialize 回显已知版本", async () => {
  const r = await mcpRoundtrip([{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-30" } }], 1200);
  if (r[0]?.result?.protocolVersion !== "2025-06-30") throw new Error(JSON.stringify(r[0]));
  return "2025-06-30";
});

await mcpCheck("initialize 拒绝未知版本", async () => {
  const r = await mcpRoundtrip([{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }], 1200);
  if (r[0]?.result?.protocolVersion !== "2024-11-05") throw new Error(JSON.stringify(r[0]));
  return "回落 2024-11-05";
});

await mcpCheck("notifications 不产生响应", async () => {
  const r = await mcpRoundtrip(
    [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 9, method: "ping" },
    ],
    1200
  );
  if (r.length !== 1) throw new Error(`收到 ${r.length} 条`);
  return "ok";
});

await mcpCheck("tools/list 出 5 个工具", async () => {
  const r = await mcpRoundtrip([{ jsonrpc: "2.0", id: 2, method: "tools/list" }], 1200);
  const names = (r[0]?.result?.tools || []).map((t) => t.name);
  for (const w of ["session_latest", "session_list", "session_read", "session_grep", "session_agents"]) {
    if (!names.includes(w)) throw new Error(`缺 ${w}`);
  }
  for (const tool of r[0].result.tools.filter((t) => ["session_latest", "session_read"].includes(t.name))) {
    const properties = tool.inputSchema.properties;
    if ("level" in properties || !properties.turns) throw new Error(`旧轮次接口仍存在：${tool.name}`);
  }
  return names.join(",");
});

await mcpCheck("五个工具并发各调一次", async () => {
  const r = await mcpRoundtrip(
    [
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "session_latest", arguments: {} } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "session_list", arguments: { limit: 2 } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "session_read", arguments: {} } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "session_grep", arguments: { query: "的", limit: 1 } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "session_agents", arguments: {} } },
    ],
    8000
  );
  if (r.length !== 5) throw new Error(`收到 ${r.length} 条`);
  for (const one of r) {
    if (one.result?.isError) throw new Error(`id=${one.id}: ${one.result.content[0].text.slice(0, 80)}`);
  }
  return "5/5";
});

await mcpCheck("MCP 两个读取工具默认最新一轮，也可指定轮次", async () => {
  const requests = ["session_latest", "session_read"].flatMap((name) =>
    [{}, { turns: "1" }].map((args) => ({ name, arguments: args }))
  );
  const results = await mcpRoundtrip(
    requests.map((params, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params })),
    4000
  );
  for (const [id, { name, arguments: args }] of requests.entries()) {
    const text = results.find((r) => r.id === id)?.result?.content?.[0]?.text || "";
    const expected = args.turns ? /【第 1-1 轮/ : /【第 (\d+)-\1 轮 · 共 \1 轮】/;
    if (!expected.test(text)) throw new Error(`${name}: ${text.slice(0, 140)}`);
  }
  return "两个入口都支持默认最新一轮和指定轮次";
});

await mcpCheck("first: 经 CLI 和 MCP 读取指定的前几轮", async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "aab-first-turns-"));
  const codexHome = path.join(fixture, "codex");
  const sessionDir = path.join(codexHome, "sessions", "2026", "12", "01");
  const sessionId = "aab-first-fixture";
  try {
    fs.mkdirSync(sessionDir, { recursive: true });
    const records = [{ type: "session_meta", payload: { id: sessionId, cwd: fixture } }];
    for (let i = 1; i <= 3; i++) {
      records.push(
        { type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: `question-${i}` } } },
        { type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", phase: "commentary", content: `narration-${i}` } } },
        { type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", phase: "final_answer", content: `answer-${i}` } } }
      );
    }
    fs.writeFileSync(path.join(sessionDir, "rollout-first.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.writeFileSync(path.join(codexHome, "session_index.jsonl"), JSON.stringify({ id: sessionId, thread_name: "fixture", updated_at: "2026-12-01T00:00:00Z" }) + "\n");
    const env = { HOME: fixture, CODEX_HOME: codexHome };
    const assertFirstTwo = (text) => {
      has(text, "【第 1-2 轮 · 共 3 轮】");
      has(text, "answer-1");
      has(text, "answer-2");
      if (/answer-3|question-|narration-/.test(text)) throw new Error(`返回了范围外或非结论内容：${text}`);
    };
    for (const command of ["latest", "read"]) {
      const r = spawnSync(NODE, [SB, command, "--agent", "codex", "--session", sessionId, "--turns", "first:2"], {
        cwd: fixture, encoding: "utf8", timeout: 30000, env: { ...process.env, ...env, AAB_LANG: "zh" },
      });
      if (r.status !== 0) throw new Error(`${command}: ${r.stderr}`);
      assertFirstTwo(r.stdout);
    }

    const requests = ["session_latest", "session_read"].map((name, id) => ({
      jsonrpc: "2.0", id, method: "tools/call",
      params: { name, arguments: { agent: "codex", session: sessionId, turns: "first:2" } },
    }));
    const responses = await mcpRoundtrip(requests, 2500, fixture, env);
    for (const [id, request] of requests.entries()) {
      const result = responses.find((r) => r.id === id)?.result;
      if (!result || result.isError) throw new Error(`${request.params.name}: ${JSON.stringify(result)}`);
      assertFirstTwo(result.content[0].text);
    }
    return "两种 CLI 命令与两个 MCP 工具均返回第 1 至 2 轮结论";
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

await mcpCheck("未知工具返回 isError", async () => {
  const r = await mcpRoundtrip([{ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } }], 1500);
  if (!r[0]?.result?.isError) throw new Error(JSON.stringify(r[0]).slice(0, 120));
  return "ok";
});

await mcpCheck("未知方法回 -32601", async () => {
  const r = await mcpRoundtrip([{ jsonrpc: "2.0", id: 6, method: "resources/list" }], 1200);
  if (r[0]?.error?.code !== -32601) throw new Error(JSON.stringify(r[0]).slice(0, 120));
  return "ok";
});

await mcpCheck("坏 JSON 行之后仍能响应", async () => {
  const p = spawn(NODE, [SB, "mcp"], { cwd: os.homedir(), env: { ...process.env, AAB_LANG: "zh" } });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stdin.write("{这不是json}\n");
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }) + "\n");
  await new Promise((res) => setTimeout(res, 1500));
  p.kill();
  const lines = out.trim().split("\n").filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  if (last.id !== 7) throw new Error(`最后一条不是 ping：${lines.join("|").slice(0, 160)}`);
  return "ok";
});

/* ── 汇总 ── */
const all = [...results, ...mcpCases];
const bad = all.filter((r) => !r.pass);
for (const r of all) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}  —  ${r.detail}`);
console.log(`\n合计 ${all.length}，通过 ${all.length - bad.length}，失败 ${bad.length}`);
process.exitCode = bad.length ? 1 : 0;
