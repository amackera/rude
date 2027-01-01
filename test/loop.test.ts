// The loop, tools and advice, driven by a scripted model. No network.
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rude } from "../core.ts";

const ext = (f: string) => join(import.meta.dir, "..", "ext", f);
await rude.load(ext("bash.ts"));
await rude.load(ext("edit.ts"));
await rude.load(ext("system.ts"));
const sessions = mkdtempSync(join(tmpdir(), "rude-sessions-"));
rude.def("sessions-dir", () => sessions);

// A fake model that plays back one reply per request and records what it was sent.
function script(replies: any[]) {
  const seen: any[] = [];
  rude.def("send-request", async (ctx: any) => {
    seen.push(structuredClone(ctx));
    return replies.shift();
  });
  return seen;
}
const tool = (id: string, name: string, input: any) => ({
  content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use",
});
const done = (text: string) => ({ content: [{ type: "text", text }], stop_reason: "end_turn" });

test("runs tool calls and feeds the results back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rude-test-"));
  const file = join(dir, "x.txt");
  const seen = script([
    tool("t1", "edit", { path: file, old_string: "", new_string: "hello world\n" }),
    tool("t2", "edit", { path: file, old_string: "world", new_string: "rude" }),
    tool("t3", "bash", { command: `cat ${file}` }),
    done("all done"),
  ]);
  const res = await rude.call("prompt", "make a file");
  expect(res.content[0].text).toBe("all done");
  expect(readFileSync(file, "utf8")).toBe("hello rude\n");
  const last = seen.at(-1).messages.at(-1);
  expect(last.content[0]).toMatchObject({ tool_use_id: "t3", content: "hello rude\n\n[exit 0]" });
  expect(seen[0].tools.map((t: any) => t.name).sort()).toEqual(["bash", "edit"]);
});

test("edit fails loudly and the model sees the error", async () => {
  const seen = script([
    tool("t1", "edit", { path: "/nonexistent/rude", old_string: "a", new_string: "b" }),
    done("ok"),
  ]);
  await rude.call("prompt", "edit something");
  expect(seen[1].messages.at(-1).content[0]).toMatchObject({ is_error: true });
});

test("a session survives a restart", async () => {
  rude.call("new-session");
  script([done("first reply")]);
  await rude.call("prompt", "remember me");
  const file = rude.call("session-file");
  rude.call("new-session");
  expect(rude.call("path")).toEqual([]);
  rude.call("open-session", file);
  expect(rude.call("path").map((e: any) => e.message.role)).toEqual(["user", "assistant"]);
  const seen = script([done("second reply")]);
  await rude.call("prompt", "and again");
  expect(seen[0].messages.map((m: any) => m.content[0]?.text ?? m.content))
    .toEqual(["remember me", "first reply", "and again"]);
});

test("a crash mid-tool-call is recorded as interrupted", async () => {
  // A session whose last complete entry is a tool call, followed by half a line.
  const file = join(sessions, "crashed.jsonl");
  const call = { id: "a2", parentId: "a1", type: "message",
    message: { role: "assistant", content: [{ type: "tool_use", id: "t9", name: "bash", input: { command: "sleep 100" } }] } };
  writeFileSync(file, [
    JSON.stringify({ type: "session", version: 1 }),
    JSON.stringify({ id: "a1", parentId: null, type: "message", message: { role: "user", content: "go" } }),
    JSON.stringify(call),
    `{"id":"a3","parentId":"a2","type":"mess`,
  ].join("\n"));
  rude.call("open-session", file);
  const seen = script([done("recovered")]);
  await rude.call("prompt", "what happened?");
  const msgs = seen[0].messages;
  expect(msgs[2].content[0]).toMatchObject({ tool_use_id: "t9", is_error: true });
  expect(msgs[3].content).toBe("what happened?");
  // The new lines were appended cleanly after the cut-off one.
  rude.call("open-session", file);
  expect(rude.call("path").length).toBe(5);
});

test("branching continues from an earlier entry and keeps the old branch", async () => {
  rude.call("new-session");
  script([done("one"), done("two"), done("other two")]);
  await rude.call("prompt", "q1");
  const afterOne = rude.call("path").at(-1).id;
  await rude.call("prompt", "q2");
  rude.call("branch", afterOne);
  await rude.call("prompt", "q2 again");
  const texts = (es: any[]) => es.map((e) => e.message.content[0]?.text ?? e.message.content);
  expect(texts(rude.call("path"))).toEqual(["q1", "one", "q2 again", "other two"]);
  expect(rude.call("entries").length).toBe(6);
});

test("advice wraps, survives redefinition, and is replaced by id", async () => {
  rude.def("greet", (n: string) => `hi ${n}`);
  rude.advise("greet", "loud", (next, n) => next(n).toUpperCase());
  expect(rude.call("greet", "you")).toBe("HI YOU");
  rude.def("greet", (n: string) => `yo ${n}`);
  expect(rude.call("greet", "you")).toBe("YO YOU");
  rude.advise("greet", "loud", (next, n) => next(n) + "!");
  expect(rude.call("greet", "you")).toBe("yo you!");
  expect(rude.apropos("greet").map((x) => x.name)).toEqual(["greet"]);
});

test("defdefault never clobbers another file's def, even when its own file reloads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rude-ext-"));
  const owner = join(dir, "owner.ts"), other = join(dir, "other.ts");
  writeFileSync(owner, `export default (r) => { r.defdefault("hook", () => "default 1"); r.defdefault("own", () => "own 1"); };`);
  writeFileSync(other, `export default (r) => { r.def("hook", () => "mine"); };`);
  await rude.load(other);
  await rude.load(owner);
  expect(rude.call("hook")).toBe("mine");
  expect(rude.call("own")).toBe("own 1");
  // The owner changes and reloads: its own default updates, the other file's def stays.
  writeFileSync(owner, `export default (r) => { r.defdefault("hook", () => "default 2"); r.defdefault("own", () => "own 2"); };`);
  await rude.load(owner);
  expect(rude.call("hook")).toBe("mine");
  expect(rude.call("own")).toBe("own 2");
  // Only advised so far still counts as undefined.
  rude.advise("later", "x", (next) => next() + "!");
  await rude.load(join(dir, "owner.ts"));
  writeFileSync(other, `export default (r) => { r.defdefault("later", () => "base"); };`);
  await rude.load(other);
  expect(rude.call("later")).toBe("base!");
});

test("bash retains bounded output with an exact head and tail", async () => {
  const result = await rude.call("tool/bash", {
    command: `printf HEAD; head -c 2000000 /dev/zero | tr '\\0' x; printf TAIL`,
  });
  expect(result.startsWith("HEAD")).toBe(true);
  expect(result.endsWith("TAIL\n[exit 0]")).toBe(true);
  expect(result).toContain("[... 1970008 chars cut ...]");
  expect(result.length).toBeLessThan(30100);
  expect(await rude.call("tool/bash", { command: "printf 'hello 🌲'" })).toBe("hello 🌲\n[exit 0]");
});

test("provider rejects truncated streams and joins signature chunks", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ANTHROPIC_API_KEY;
  await rude.load(ext("anthropic.ts"));
  process.env.ANTHROPIC_API_KEY = "test-key";
  const events = [
    { type: "message_start", message: { model: "test", usage: {} } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "first" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "second" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
  const respond = (xs: any[]) => {
    globalThis.fetch = (async () => new Response(xs.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""))) as typeof fetch;
  };
  const ctx = { system: "", tools: [], messages: [] };
  try {
    for (const truncated of [[], events.slice(0, 4), events.slice(0, -1), events.filter((e) => e.type !== "content_block_stop")]) {
      respond(truncated);
      await expect(rude.call("send-request", ctx)).rejects.toThrow("incomplete response stream");
    }
    respond(events);
    const result = await rude.call("send-request", ctx);
    expect(result.content[0].signature).toBe("firstsecond");
    expect(result.stop_reason).toBe("end_turn");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalKey;
  }
});

test("an extension that loads another still owns what it defines afterwards", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rude-ext-"));
  const outer = join(dir, "outer.ts"), inner = join(dir, "inner.ts");
  writeFileSync(inner, `export default (r) => r.def("from-inner", () => 1);`);
  writeFileSync(outer, `export default async (r) => { await r.load("${inner}"); r.def("from-outer", () => 2); };`);
  await rude.load(outer);
  expect(rude.doc("from-inner")!.file).toBe(inner);
  expect(rude.doc("from-outer")!.file).toBe(outer);
});

// Run the real program with a scripted model, which echoes what it was sent.
function program(args: string[], stdin = "", home = mkdtempSync(join(tmpdir(), "rude-home-"))) {
  mkdirSync(join(home, ".rude"), { recursive: true });
  writeFileSync(join(home, ".rude", "init.ts"), `export default (r) => r.def("send-request", async (ctx) => {
    const last = ctx.messages.at(-1).content;
    if (last === "fail") throw new Error("no luck");
    if (last === "run") return { content: [{ type: "tool_use", id: "t1", name: "bash", input: { command: "echo hi" } }], stop_reason: "tool_use" };
    const text = typeof last === "string" ? "echo " + last + " #" + ctx.messages.length : "ran: " + last[0].content;
    r.call("stream-delta", { type: "text", text });
    return { content: [{ type: "text", text }], stop_reason: "end_turn" };
  });`);
  const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "core.ts"), ...args],
    { cwd: home, env: { ...process.env, HOME: home }, stdin: Buffer.from(stdin) });
  return { home, code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("-p runs one prompt and -c continues it", () => {
  const first = program(["-p", "hello", "there"]);
  expect(first).toMatchObject({ code: 0, out: "echo hello there #1\n" });
  expect(program(["-c", "-p", "again"], "", first.home).out).toBe("echo again #3\n");
  expect(program(["-p", "fail"])).toMatchObject({ code: 1, err: "no luck\n" });
});

test("the plain prompt takes turns, shows tool calls and survives errors", () => {
  const { code, out, err } = program([], "one\nfail\nrun\n");
  expect(code).toBe(0);
  expect(out).toContain("echo one #1");
  expect(err).toContain("no luck");
  expect(out).toContain("$ echo hi");
  expect(out).toContain("ran: hi");
});
