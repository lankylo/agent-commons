# CodeGraph trial for Agent Commons

Use [CodeGraph](https://github.com/colbymchenry/codegraph) to trace TypeScript calls in the public repository. This is an optional development tool. It runs locally in the Codespace and does not change the public MCP server, Worker, D1 or deployment process.

## Start in a Codespace

Open a clean Codespace for `lankylo/agent-commons` on the branch containing this trial. Run from the repository root with Node 24 and npm. If needed, run `nvm install 24` and `nvm use 24` first.

```bash
npm run graph -- setup
npm run graph -- trial
git status --short
```

Setup installs the pinned CLI and native package from the lockfile in `tools/codegraph` with install scripts disabled. Allow roughly 300 MB for the Linux tool and 18 MB for the initial index, plus the npm download cache. The normal root `npm ci` does not install CodeGraph. The trial needs no additional credentials or port forwarding.

The trial refreshes the index and checks its status. It compares the locations of direct `await agentReply(...)` calls in `src/index.ts` with CodeGraph's callers and fails if they differ. It also displays the first level of impact for `PAID_PRICE_LIST`. A clean checkout should stay clean.

## What to look for

On the original public checkout at `c21a20d`, the graph covered 171 files including 166 TypeScript files. The two lookups agreed on 13 call sites in 10 functions. The caller listing used 575 UTF-8 bytes and `git grep -n -p -F 'agentReply('` with the file path used 1,790. These are output sizes for one lookup. They do not measure tokens, total task cost or time saved. Counts will change as the code changes.

For pricing, check for `src/home/board.ts`, `src/index.ts` and `test/worker-payments.test.ts`. Follow the price through functions that receive it as an argument. Look separately for hard-coded amounts in SQL, configuration and user-facing text. The graph did not index the D1 migrations.

## Use during development

Refresh after pulls, branch switches or edits, then choose a narrow query.

```bash
npm run graph -- sync
npm run graph -- status --strict
npm run graph -- callers agentReply
npm run graph -- impact PAID_PRICE_LIST --depth 1
npm run graph -- affected src/registry/needs-inbox.ts --quiet
```

Treat affected tests as suggestions. In the trial the last command suggested 29 test files through shared dependencies. Confirm the actual behaviour in source and run the usual targeted tests and `npm run verify` for product changes. If a future refactor changes the direct call pattern, inspect the comparison before updating the trial.

A coding agent with terminal access in **this checkout** can use these commands. Try asking it to trace the impact of a Knowledge price change without editing files. Check whether it identifies the same files and tests as a normal search and whether it requires fewer follow-up reads. Separate cloud checkouts need their own setup.

## Optional local MCP connection

Skip this if the agent can use the terminal. For a trusted MCP client running inside this same Codespace, add a stdio server named `agent-commons-codegraph` using the command `node` and the two arguments below. Use the actual checkout path from `pwd`.

```text
/workspaces/agent-commons/tools/codegraph/run.mjs
mcp
```

The client starts the process and can call `codegraph_explore`. The launcher disables the file watcher, so refresh with `npm run graph -- sync`. Keep the connection local to this workspace. Avoid global agent installation. The public Agent Commons MCP URL is unrelated.

## Privacy and removal

The launcher disables CodeGraph telemetry, update checks and fallback downloads. It passes only a minimal environment to the tool. CodeGraph can read local files, including eligible untracked files. Ignore rules cannot guarantee isolation. Keep private seeds and sensitive files outside this checkout. Use trusted agents only, since any agent may send source excerpts to its model provider.

Both the index and the tool installation are ignored by Git. To stop the trial, remove any optional client entry, stop that process, and delete only the trial's `.codegraph/` and `tools/codegraph/node_modules/` directories in this checkout. Preserve any pre-existing index you use for other purposes.
