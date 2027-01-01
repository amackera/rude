// The plainest possible interface: read a line, stream the reply, show each tool call.
// Everything is set up inside main, so an extension that defines its own main replaces all of it.
import type { Rude } from "../core.ts";
import { createInterface } from "node:readline";

export default (rude: Rude) => {
  rude.def("main", async (argv: string[]) => {
    const args = [...argv];
    if (args[0] === "-c") {
      args.shift();
      const [latest] = rude.call("sessions");
      if (latest) rude.call("open-session", latest.file);
    }

    let midLine = false;
    const print = (s: string) => { if (s) { process.stdout.write(s); midLine = !s.endsWith("\n"); } };
    const line = (s = "") => print((midLine ? "\n" : "") + (s && s + "\n"));

    rude.def("stream-delta", ({ type, text }: { type: string; text: string }) => { if (type === "text") print(text); },
      "Print the reply as it streams.");
    rude.advise("run-tool", "repl", (next, use) => {
      line(use.name === "bash" ? `$ ${use.input.command}` : `${use.name} ${use.input.path ?? JSON.stringify(use.input)}`);
      return next(use);
    });
    const run = async (text: string) => {
      try {
        const { stop_reason } = await rude.call("prompt", text);
        line(stop_reason === "end_turn" ? "" : `[stopped: ${stop_reason}]`);
        return true;
      } catch (e: any) {
        line();
        console.error(e?.message ?? String(e));
        return false;
      }
    };

    if (args[0] === "-p") process.exit((await run(args.slice(1).join(" "))) ? 0 : 1);

    const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "> ", terminal: process.stdin.isTTY });
    rl.on("SIGINT", () => (rude.call("signal") ? rude.call("cancel") : rl.close())); // Ctrl-C: stop the turn, or quit
    let closed = false;
    rl.on("close", () => (closed = true)); // piped input can end while a turn is still running
    rl.prompt();
    for await (const text of rl) {
      if (text.trim()) await run(text.trim());
      if (!closed) rl.prompt();
    }
    line();
    process.exit(0);
  }, "Entry point. -c continues the latest session here; -p <prompt> runs once and exits.");
};
