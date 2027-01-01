# rude

A rudimentary coding agent.

> [!WARNING]
> rude is an experimental research project, built to explore how small an extensible coding agent can be. It is not intended for production use: there are no stability guarantees (the extension API and session format may change without notice), no sandboxing, and no support.

The entire program is a table of named functions, all of which can be replaced with `def` or wrapped with `advise`. That's the extension API. Config lives in `~/.rude/init.ts`.

It's for playing with and learning from, not a hardened tool. **It runs whatever shell commands the model chooses, without asking first**, in the directory you start it in. Use it somewhere you're happy to have changed. **Only run it in repositories you trust:** it automatically executes project-local `.rude/*.ts` extensions at startup before making any model request.

Needs [Bun](https://bun.sh) 1.3 and an [Anthropic API key](https://console.anthropic.com/). There are no other dependencies. Runs on macOS and Linux; Windows won't work, since it relies on bash and Unix process groups.

It defaults to Claude Opus 5.5 at high effort, which adds up over long sessions. Switching to Sonnet is shown below.

```bash
bun add -g @amackera/rude   # or: npm i -g @amackera/rude (Bun still has to be installed)
# or, to hack on it: git clone https://github.com/amackera/rude && ln -s "$PWD/rude/rude" ~/.local/bin/rude
export ANTHROPIC_API_KEY=...
rude                        # interactive; Ctrl-C stops a turn, or quits at the prompt
rude -p "fix the failing test"
rude -c                     # continue the latest session here
bun test
```

That's all of it: a core, a Claude provider, two tools (`bash` and `edit`), a system prompt and a plain text prompt. Sessions are stored as JSONL trees in `~/.rude/sessions/`. There is no compaction, so a long enough session will fill the context window.

Anything more is an extension. Extensions load at startup, in order, from `ext/`, `~/.rude/init.ts` and `./.rude/*.ts`. Each one default-exports a function that receives `{ def, defdefault, advise, unadvise, call, doc, apropos, load }`. To change existing behaviour use `advise` (it survives redefinition, and needn't call `next`). Hook defaults use `defdefault`, which won't overwrite another file's definition. A tool is a function named `tool/<name>` with a JSON Schema in `meta.schema`. To replace the interface, define `main`. To switch model, for example to the cheaper Sonnet:

```ts
export default (rude) => {
  rude.def("anthropic/options", () => ({
    model: "claude-sonnet-5-5",
    max_tokens: 64000,
    effort: "medium",
  }));
};
```

rude knows all this too, so you can ask it to extend itself.

MIT licensed; see [LICENSE](LICENSE).
