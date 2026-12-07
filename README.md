# Intlas

[![Tests on main](https://github.com/autosergach/intlas/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/autosergach/intlas/actions/workflows/ci.yml) · [npm package](https://www.npmjs.com/package/@autosergach/intlas) · [MIT license](https://github.com/autosergach/intlas/blob/main/LICENSE)

**A local MCP server that helps coding agents answer one question before editing JavaScript or TypeScript: what behavior should this change preserve?**

Ask your agent to map the project once. For each task, Intlas can return the relevant rule, its source, the first file to open and a way to check the change. If the map lacks evidence, the response shows the gap.

![Code, docs and tests feed the Intlas project map. In this example, a payment retry must not charge twice. The agent gets the source in docs/billing.md, the implementation in src/charge.ts and the check in charge.test.ts.](docs/assets/intlas-project-map.webp)

Intlas indexes methods and call sites from source. Your agent records project rules and proposes corrections. You can review those corrections in the same MCP client. This first release is experimental.

## Quick start

Install Node.js 22.18 or newer. To register Intlas with Codex, run this once:

```sh
codex mcp add intlas -- npx -y @autosergach/intlas@0.1.0 mcp
```

In another stdio MCP client, set the command to `npx` and the arguments to `["-y", "@autosergach/intlas@0.1.0", "mcp"]`.

### Run from source

To use a local checkout, clone Intlas and build it:

```sh
git clone https://github.com/autosergach/intlas.git
cd intlas
npm ci
npm run build
node dist/cli.js doctor
```

From that directory, register Intlas with Codex:

```sh
codex mcp add intlas -- node "$PWD/dist/cli.js" mcp
```

For another stdio MCP client, use the configuration in [examples/mcp.json](examples/mcp.json). Replace the example path with the absolute path to the built CLI. Keep this checkout in place.

## Try it in a project

Open the project you want to study and reconnect your MCP client. Ask your agent:

> Use Intlas to study this project. Build its map and show me one rule, its source, and anything that still needs verification.

Then ask a question about a specific change:

> Before changing [feature], use Intlas to find the relevant rule, the first file to open and the test to run. Show me what the source actually says.

The agent passes the current project's absolute path to Intlas. A separate server registration per project is unnecessary.

## What to expect

In the latest paired comparison, agents with and without Intlas both passed all 17 behavioral checks across two historical bugs. Intlas reduced time and uncached tokens on one task and increased both on the other. Each mode had one attempt per task. The two maps took an additional 99,681 uncached tokens to prepare. Treat speed and token savings as open questions.

## Command line

For local development, run these commands as `node dist/cli.js <command>`. An installed package also provides the `intlas` executable.

```sh
intlas mcp
intlas projects
intlas status --project /absolute/path/to/project
intlas start --project /absolute/path/to/project
intlas stop --project /absolute/path/to/project
intlas forget --project /absolute/path/to/project --yes
intlas doctor
```

`mcp` uses stdio and is normally started by your MCP client. `start` runs the local project process in the foreground; stop it with Ctrl+C or use `stop` in another terminal. `forget` removes only the catalog entry. It keeps the project, its map, SQLite history, and any running process. Activating the project again adds it back.

## Map and review

Intlas stores its map locally. Your MCP client controls which source text it sends to its model provider.

The portable map is `<project>/.intlas/project.json`. SQLite in `.intlas/state.sqlite` stores sessions, history and pending work, so do not treat it as a disposable cache. Back up both before deleting or moving project data. An existing `.atlas` directory is not migrated automatically.

Scan results are drafts. User corrections and confirmations can be made through the agent with `intlas_user_edit_entry` only on an explicit user request. This is a workflow convention, not authenticated proof of identity. Source changes mark related entries for review; unchanged sources do not prove an entry is true. Human edits are not overwritten by agent proposals.

Local runtime processes use an authenticated loopback HTTP connection internally to share state between clients. Configured checks are disabled by default and run with user permissions when explicitly enabled. To enable them, stop the project runtime and use `intlas start --project PATH --allow-checks`.

## Scan depth and file selection

The default scan covers the entire indexed project. For a small project, synthesis focuses on rules, code and checks. It switches to eight layers above 80 indexed files, above 512,000 indexed bytes, or when it finds multiple package.json files. These thresholds are heuristics. Pass `depth: "compact"` or `depth: "detailed"` to override them at scan start. A layer without evidence can be recorded in `layerGaps` with its reason. Reported gaps remain visible in scan status.

For a coding task, call `intlas_task_context` before reading files. `startHere` is the first candidate in `files`, or null. Ranking considers the evidence entry, implementation role, exact path, source terms and quoted literals. Read that file and its verification sources first. The whole map remains available on request.

### Rule coverage

Store each boundary case under its public operation. Use one operation per rule entry. Describe the failing inputs and observed symptom. Pass known public names in `operations`; `operation` still accepts one name. The brief lists matched operations and selects up to three distinct scenarios per operation by symptom overlap. Without names it can infer operations from distinctive scenario terms. Weak matches return no cases. Older cases without an operation need re-indexing or review.

Rule statements require a current documentation or test citation (line range and verbatim quote), or explicit human confirmation. For each case, `expectationSource` identifies the documentation or test behind its expected value. A cited test assertion can supply both coverage and expectation evidence. Missing or stale evidence yields `expected: null`. A rule with unverified intent can still supply operation-specific scenarios in `unconfirmedCases`. Its statement is withheld. Citation checks establish that text exists at the named location. Reviewing whether that text entails the expectation is still necessary. The current implementation alone cannot establish intended behavior.

## Limits

Structural indexing covers supported JavaScript and TypeScript files, including JSX and TSX. Other allowed text files are readable by the agent, including YAML definitions in .github/workflows. Other hidden directories are excluded from indexing. Indexing, delivering source text, and semantic understanding are different levels of coverage. Scan reports describe exclusions and incomplete coverage. Intlas cannot guarantee completeness or detect every secret, runtime dependency or stale claim. Only use trusted projects and review results.

Task matching weighs distinctive terms in the map and ranks capabilities. The response includes rule statements and their sources, candidate files and verification methods. Linked architecture entries can also contain constraints. Configured checks include their command as an argument list. Missing evidence is listed explicitly. Shared source files alone do not add entries. The file hash baseline stays in local storage. It can miss relevant entries, especially when task wording differs. Inspect sources and use `intlas_search` or specify feature IDs when needed.

Run `npm test` to run the automated checks. The tests require local loopback networking.

## MCP tools in the first release

The global connection exposes 17 tools. Project tools accept an active project ID. The task context tool also accepts the absolute workspace path directly.

| Tool | Purpose |
| --- | --- |
| `intlas_activate_project` | Select the workspace by absolute path and return its ID and status. |
| `intlas_status` | Read scan progress, coverage and changed files. |
| `intlas_overview` | Show the map, open issues and pending proposals. Continue with `nextOffset`. |
| `intlas_inspect` | Read a feature, entry, issue, proposal, rule, check or symbol by ID. |
| `intlas_search` | Find map entries and symbols when their IDs are unknown. |
| `intlas_methods` | Page through JS/TS implementations by file or method name. |
| `intlas_source` | Read the evidence at a file, symbol or line range. |
| `intlas_scan` | Start a scan with consent or resume, pause or cancel it. |
| `intlas_scan_next` | Assign the next batch of files or the final synthesis. |
| `intlas_scan_submit` | Save findings for that assignment. Reuse the request ID when retrying. |
| `intlas_task_context` | Get rules, sources, candidate files and checks in one call. |
| `intlas_impact` | Find entries and dependencies affected by specific file changes. |
| `intlas_verify` | Run a preconfigured check when enabled for that project. |
| `intlas_task_review` | Optionally compare changed files. Supply layer notes only when useful. |
| `intlas_model_propose` | Submit a source-backed change for review. |
| `intlas_review_proposal` | Accept or reject a specific proposal after explicit user approval. Accepted entries remain drafts. |
| `intlas_user_edit_entry` | Save the user's correction or explicitly confirm one entry at the current revision. |

Project listing is available through the CLI. The runtime refreshes the index before project tool calls.

### Source methods and call paths

Intlas indexes JavaScript and TypeScript implementations independently of scan entries. Use `intlas_methods` with `file`, `query`, `offset` and `limit` to page through functions, methods, constructors, accessors and named function assignments. Inventory covers indexed files within the configured size and scope limits.

`intlas_task_context` includes matching source methods and up to three candidate call paths with call-site lines. Each edge represents a statically resolved call, construction or accessor. If a qualified public name is missing, the brief can show same-named implementation candidates in relevant files. Unresolved call sites carry an expression name and line without a target. Dynamic dispatch, generated code and unresolvable calls can leave gaps. If a failure already has a stack trace, pass its project-relative `stack` frames as `{file,line}`, innermost first. The response retains unmapped frames. A static path alone cannot establish that the failure executed it.
