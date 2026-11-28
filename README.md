# OllieChat AI

OllieChat in your terminal. Free OllieChat models, no API key, no setup — plus a coding agent that can read, edit, and run commands in your project. Built with TypeScript, React, and Ink.

## Install

Requires **Node.js 22.13+**.

```sh
npm install -g @weirdmm/olliecli
olliecli
```

Or try it without installing:

```sh
npx @weirdmm/olliecli
```

Run it with `olliecli`. It connects to the OllieChat API automatically; there is nothing to configure. Run `/models` to pick from the live model list (chat models only; image, video, and voice models are hidden). The default model is `deepseek-v4.1-flash`.

`olliecli --demo` runs a local UI preview with simulated responses and no network requests.

Works on macOS, Linux, and Windows 10/11. On Windows, use **Windows Terminal** (the default on Windows 11) for full colour, Unicode, and mouse-wheel scrolling; the older console window works but may not scroll with the wheel (PgUp/PgDn always do). In Agent mode, shell commands run in `cmd.exe` on Windows and `/bin/sh` elsewhere, and the model is told which one to use.

## The experience

- A rotating **3D O** and OllieChat AI wordmark on the empty welcome screen. The O uses a perspective-projected torus, depth buffering, and purple-blue surface lighting, rendered in terminal characters at 20 frames per second.
- Purple, blue, and cyan accents with a responsive full-screen terminal layout.
- Slash-command completion with arrow navigation, Tab completion, and Enter selection.
- Searchable model, effort, mode, and conversation pickers, showing which models support tools and vision.
- No API keys: the CLI talks only to OllieChat's shared, queued API.
- Streaming Markdown with headings, emphasis, inline code, and fenced code blocks.
- Live elapsed time, input/output tokens, reasoning tokens when available, and average tokens/second.
- Live thinking: the model's reasoning streams in a dimmed block while it thinks, then folds to one line once it answers (Ctrl+O expands it).
- Live tool progress: file writes and edits show the target file, a character count, and the latest lines as they stream (`✎ Writing src/app.ts · 3.2k chars`); commands and reads show what they target. Long waits say when OllieChat may be queueing the request.
- Multiline composer, bracketed paste, grapheme-aware cursor/deletion, and prompt history.
- Follow-up queue: messages sent during a response appear above the input as `↻ queued …`; press ↑ on an empty input to pull the latest one back (with its attachments) for editing, or Escape to clear them.
- Automatic session saves, resume, retry, and Markdown export.
- File context plus a coding agent with read, search, edit, write, and shell tools.
- Streaming plain-text and structured JSON output for scripts.

## OllieChat API

The CLI uses OllieChat's keyless public API (`/v1/models` and `/v1/chat/completions`). Custom endpoints and other providers are not supported. Capacity is shared through a per-model queue: requests can wait up to two minutes, and a full queue returns `429` with a retry delay — run `/retry` or choose another model with `/models`. Each install sends an anonymous random `X-Ollie-Client-Id` so the queue can share capacity fairly; at most two calls per client and model run at once.

## Commands

| Command | Action |
| --- | --- |
| `/models [search]` | Fetch, search, and choose an OllieChat model |
| `/model ID` | Set an exact model ID |
| `/effort [level]` | Pick auto, none, minimal, low, medium, high, xhigh, or max |
| `/mode [agent\|plan\|chat]` | Change workspace access and tool behavior (Shift+Tab cycles) |
| `/permissions [on\|off]` | Turn agent approval prompts on or off for this session |
| `/init` | Have the agent write or improve `AGENTS.md` for this project |
| `/memory [add <note>]` | List loaded `AGENTS.md` files, or append a note to `./AGENTS.md` |
| `/compact [focus]` | Summarize earlier messages to free context |
| `/mcp [trust\|reload]` | Browse MCP servers and tools; trust this project's `.mcp.json`; restart servers |
| `/skills` | Browse skills and custom commands |
| `/plugins` | Browse plugins; Enter toggles one on or off |
| `/plugin install\|remove\|enable\|disable …` | Manage plugins |
| `/sidebar [on\|off]` | Show or hide the side panel (Ctrl+B) |
| `/reload` | Reload `AGENTS.md`, skills, plugins, and MCP servers |
| `/NAME [args]` | Run a skill or custom command |
| `/add path/to/file` | Attach a UTF-8 file to the next prompt |
| `/attachments [clear]` | Inspect or clear pending attachments |
| `/sessions` | Search and resume saved conversations |
| `/resume [session-id\|latest]` | Resume by full ID or unique prefix; omit the ID to open the picker |
| `/new` | Save and start a new conversation |
| `/retry` | Retry the last prompt, retaining its original file context |
| `/export [file.md]` | Export to a new file in the workspace |
| `/stats` | Session usage and timing |
| `/reasoning [on\|off]` | Show provider-streamed reasoning |
| `/usage on\|off` | Toggle streamed usage reporting |
| `/system [prompt]` | Inspect or replace the system prompt |
| `/config` | Inspect model, approvals, and storage settings |
| `/help` | Show commands and controls |
| `/quit` | Save and exit |

Type `/` to open the command list. It shows each command's arguments and description, marks skills (✦) and custom commands (⌘), and forgives typos: `/cmpct` finds `/compact`.

## Modes

Press **Shift+Tab** to cycle modes, or click the mode in the footer. **Agent** is the default.

| Mode | What the model can do |
| --- | --- |
| ⏵⏵ Agent | Read, search, edit, and write files; run shell commands; search and read the web; keep a task list; ask you questions; use MCP tools |
| ⏸ Plan | Read-only: inspect files, search the web, use read-only MCP tools, ask questions, then propose a plan |
| ◇ Chat | Conversation only, with files you attach |

## Project context: AGENTS.md

OllieCLI reads `AGENTS.md` into every request, from `~/.config/olliechat/AGENTS.md` (all projects) and from every folder between the repository root and your workspace, with deeper files taking precedence. A folder without `AGENTS.md` falls back to `CLAUDE.md`. Run `/init` to have the agent explore the codebase and write one, or `/memory add use pnpm, not npm` to append a note.

## MCP servers

Connect any [Model Context Protocol](https://modelcontextprotocol.io) server, local (stdio) or remote (HTTP/SSE):

```sh
olliecli mcp add files -- npx -y @modelcontextprotocol/server-filesystem .
olliecli mcp add github --env GITHUB_TOKEN='${GITHUB_TOKEN}' -- npx -y @modelcontextprotocol/server-github
olliecli mcp add docs --url https://example.com/mcp --header "Authorization: Bearer ${DOCS_TOKEN}"
olliecli mcp list
olliecli mcp remove files
```

Servers in `~/.config/olliechat/mcp.json` start with every session. A project can also ship a standard `.mcp.json` (`{"mcpServers": {...}}`). Because those would run programs from a repository you just cloned, project servers stay off until you run `/mcp trust`, and you are asked again whenever the file changes. `${VAR}` and `${VAR:-default}` expand from your environment, so tokens stay out of config files.

Tools appear to the model as `mcp__server__tool`. Tools a server marks read-only also work in Plan mode and run without asking; other MCP tools need approval in Agent mode (or "always allow" for the session). The side panel and `/mcp` show each server's status, tools, and errors.

## Skills, custom commands, and plugins

**Skills** are folders containing a `SKILL.md` with `name` and `description` frontmatter, plus any supporting files. The model sees each skill's description and loads the full instructions with `use_skill` when a task matches; `/NAME` runs one directly. Skills load from `~/.config/olliechat/skills/`, and in a project from `.olliecli/skills/`, `.agents/skills/`, or `.claude/skills/`.

**Custom commands** are Markdown prompts in `~/.config/olliechat/commands/` or `.olliecli/commands/` (also `.claude/commands/`). `/review src/app.ts` sends `review.md`, replacing `$ARGUMENTS` with `src/app.ts`.

**Plugins** bundle skills, commands, and MCP servers in a folder with `plugin.json` (or `.claude-plugin/plugin.json`), `skills/`, `commands/`, and `.mcp.json`:

```sh
olliecli plugin install owner/repo     # GitHub shorthand, any git URL, or a local folder
olliecli plugin list
olliecli plugin remove NAME
```

Plugin skills and commands are namespaced (`/toolkit:deploy`). Turn plugins on or off with `/plugins`.

## Questions, pasting, and images

When a request is ambiguous, the agent can ask you up to four questions at once with suggested answers. Pick with ↑↓ and Enter, a number key, or a click; choose several in multi-select questions with Space; or type your own answer. ←→ switch between questions, and Esc lets the agent continue on its own assumptions.

Long pastes (more than 8 lines or 1,000 characters) appear as `[Pasted text #1 +42 lines]` while the model receives the full text; Backspace removes the whole token. Press **Ctrl+V** (Alt+V on Windows) to attach an image from the clipboard, or drag an image file into the terminal; it shows as `[Image #2]` and is sent to vision-capable models. Clipboard images need `osascript` on macOS (built in), PowerShell on Windows, or `wl-paste`/`xclip` on Linux.

## Long conversations

The footer and side panel show how much of the context window (128k tokens by default) the conversation uses. At 80% OllieCLI **compacts automatically**: the model summarizes earlier messages (goals, decisions, files changed, next steps) and continues from the summary with the latest messages intact. If the API rejects a request as too long, it compacts and retries once. Run `/compact` any time, optionally with a focus such as `/compact keep the API design details`. Your on-screen transcript is never removed.

## Keyboard

| Keys | Action |
| --- | --- |
| Tab | Complete the selected slash command |
| ↑ / ↓ | Navigate commands, prompt history, or multiline draft |
| Enter | Submit, select, or queue a follow-up |
| Shift+Enter / Alt+Enter | Insert a newline, depending on terminal support |
| Mouse wheel, PgUp / PgDn, or Ctrl+U / Ctrl+D | Scroll the conversation |
| Shift+Tab | Cycle Agent, Plan, and Chat modes |
| Ctrl+B | Show or hide the side panel |
| Ctrl+V / Alt+V | Attach an image from the clipboard |
| Ctrl+O | Toggle streamed reasoning |
| Ctrl+A / Ctrl+E | Move to start / end of draft |
| Ctrl+K | Clear draft |
| Escape | Stop a response and clear queued prompts; close a picker |
| Ctrl+C | Stop a response, or save and exit when idle |
| Y / A / N in a tool review | Allow once / always allow that tool this session / decline; Enter declines |

**Mouse:** the wheel scrolls the conversation. Drag to select text; it copies to your clipboard when you let go (a multi-line selection stays on the conversation or side-panel side it started on). Click the mode, model, effort, or context meter in the footer; click a tool result to expand its full output; click command suggestions, question options, approval buttons, and side-panel sections.

**Side panel:** on terminals at least 110 columns wide, a panel shows the session, mode, model, a context meter, the agent's task list, MCP servers, loaded extensions, and files changed. Toggle it with Ctrl+B or the header button.

The app uses the terminal's alternate screen and captures the mouse wheel, so scrolling moves through the conversation instead of your terminal's history. Your previous terminal content returns on exit. Selecting with the mouse copies through the system clipboard (`pbcopy`, PowerShell, or `wl-copy`/`xclip`) and OSC 52, so it also works over SSH in terminals that support it. To use your terminal's own selection instead, hold Option (iTerm2/Terminal) or Shift (most Linux terminals) while dragging, or start with `--no-mouse`. A terminal of at least 45 columns × 18 rows is required; 90 × 30 or larger is more comfortable. Set `OLLIECHAT_REDUCED_MOTION=1`, use `--no-motion`, or enable Ink's `INK_SCREEN_READER=true` to disable decorative animation. Standard `NO_COLOR` is respected by Ink.

## Coding tools

| Mode | Available actions |
| --- | --- |
| Chat | Conversation and explicitly attached files |
| Plan | List, read, and search workspace files; `web_search` and `web_fetch`; `todo_write`; `ask_user`; read-only MCP tools |
| Agent | Plan tools plus file writes, exact text replacements, shell commands, and MCP tools |

In Agent mode, each write or command presents a review: file changes show as a coloured line diff, and commands show in full. Press Y to approve once, A to always allow that tool for the rest of the session, or N to decline. Web search and page reading go through the OllieChat site, so they need no extra keys. Reads are confined to the launch workspace; parent traversal, symlink escapes, dependency/build folders, and common secret paths are excluded. Search scans up to 2,000 files and returns at most 50 matching lines. Files are limited to 200 KB, pending attachments to 400 KB, and a turn to 40 tool rounds (send "continue" to keep going).

### Skipping approvals

`olliecli --skip-permissions` (or `--skip-perms`) approves every write and shell command automatically, and the status bar shows **approvals off**. Toggle it inside the app with `/permissions off` / `/permissions on`. With `-p`, it lets headless Agent runs edit and run commands instead of stopping with exit code `2`. Only use it in a workspace you trust, ideally under version control — the model can run any shell command as your user.

If you see “Tool choice is none, but model called a tool,” run `/mode plan` for workspace reads or `/mode agent` for editing, then `/retry`. Chat mode sends `tool_choice: none`; Plan and Agent explicitly send `tool_choice: auto` with their available functions. If the error persists in Plan or Agent, the selected model may not support tools — `/models` marks those as “chat only, no tools”. The runtime prompt supplies the selected model ID so the assistant can report the configured backend instead of guessing its identity.

Shell commands run as your OS user and **are not sandboxed**. The workspace path restrictions apply to the file tools, not to arbitrary approved shell commands. Shell requests time out after 30 seconds and return at most 32,000 characters. The search tool uses its own exclusions and does not interpret `.gitignore`.

## Metrics and storage

Live counters start as UTF-8 byte-based estimates, visibly marked `~`. Final provider usage replaces estimates when available. Output usage includes reasoning tokens; the reasoning counter is a subset, not an extra charge. Average throughput divides output tokens by total turn time. Input/output totals include every provider request in a tool loop, including repeated context.

**Pre-answer** measures the time from each request to its first answer-text delta, accumulated across tool rounds. This includes network/wait time. The UI says “Thinking” when the provider actually streams a reasoning field; otherwise it says “Waiting for model.” Private internal reasoning is not exposed. Exact counts may be unavailable after cancellation or when usage reporting is disabled.

Config and sessions live in `~/.config/olliechat`, respecting `XDG_CONFIG_HOME`. Override the directory with `OLLIECHAT_HOME`. Files are created with mode `0600` and directories with `0700` on systems supporting POSIX permissions. Sessions contain prompts, answers, file context, and tool results in plaintext. Config also holds the anonymous client ID. Configs from 0.1 that pointed at another provider are migrated to OllieChat and its default model.

Sessions save after every response, and when switching conversations or exiting. On exit, the CLI prints the full saved session ID and a copyable `olliecli resume SESSION_ID` command after restoring your terminal. A session that never got a message is not saved, so it never clutters `/resume`. Preview sessions include `--demo` in the suggested command.

Resume inside the app with `/resume SESSION_ID`, `/resume latest`, or `/resume` to open the picker. From your shell, use `olliecli resume SESSION_ID` (a unique ID prefix works too), `olliecli resume latest`, or simply `olliecli resume` for the latest saved session. The existing `--resume` flag remains supported. Resuming restores history while retaining the current model and launch workspace. To use an older conversation's original workspace, pass it explicitly with `--cwd`. Export never overwrites an existing file.

## Scripting

```sh
olliecli -p "Explain closures in TypeScript"
cat question.txt | olliecli --json
olliecli --resume latest --cwd ./project
olliecli resume latest --cwd ./project
olliecli --demo -p "Hello" --json
olliecli --mode agent --skip-perms -p "Add a .gitignore for Node"
```

JSON results include status, session ID, a copyable `resumeCommand`, model, preview flag, entries, and usage metrics. Plain-text scripting prints the saved session ID and resume command to stderr, keeping stdout usable in pipelines. Exit codes: `0` complete, `1` error, `2` interactive tool approval required, `130` cancelled. Headless Agent mode stops when approval is required, unless you pass `--skip-permissions`.

## Develop

```sh
npm run dev -- --demo
npm run check
npm pack
```

`check` runs ESLint, strict TypeScript, integration/UI tests, and the production build. The tests use local mock HTTP servers (via the test-only `OLLIECHAT_API_URL` variable) and never call the live API.

Entry point: `src/cli.tsx`. OllieChat API client: `src/provider.ts`. Agent loop: `src/engine.ts`. Workspace tools: `src/tools.ts`. Persistence: `src/store.ts`. Terminal components: `src/ui/`.

References: [OpenAI Chat Completions format](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [Ink](https://github.com/vadimdemedes/ink).
