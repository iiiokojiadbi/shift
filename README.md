The implementation changes frequently, and the project has no fixed development roadmap.

# Shift

[![npm](https://img.shields.io/npm/v/@iiiokojiadbi/shift)](https://www.npmjs.com/package/@iiiokojiadbi/shift)
[![license](https://img.shields.io/npm/l/@iiiokojiadbi/shift)](LICENSE)

Shift lets a coding agent carry a long project across context resets. The agent keeps a shared board, writes itself a letter at a stage boundary and asks its host to start a fresh stretch. It gets the board, project knowledge and its letter back, then continues from where it stopped or waits for you.

## Install

All four hosts use the same release of `@iiiokojiadbi/shift`.

### Codex

Install Bun and make it available on PATH. Add the lightweight catalog and install Shift.

```sh
codex plugin marketplace add iiiokojiadbi/agent-plugins
codex plugin add shift@shift
```

If `shift` already points to the old Git source, close Codex clients using Shift, then run `codex plugin marketplace remove shift` before the two commands above. The new catalog resolves `latest` on npm and carries no Shift source history. Reopen with `codex resume` and review changed hooks in `/hooks`. Existing threads and project records stay in place. In an existing project that used the task tracker, run `$shift:tasks` or call `shift_setup(section="tasks")` to refresh the project launcher. Its old path may point to a removed plugin version. The tracker data stays in `.shift/beads/`.

For future updates, close the clients and run `codex plugin marketplace upgrade shift`. Agent-initiated shifts use the local app server. If its daemon is stopped, run `codex app-server daemon start` and reopen the client.

### Claude Code

```sh
claude plugin marketplace add iiiokojiadbi/agent-plugins
claude plugin install shift@iiiokojiadbi
```

For an existing installation, run `claude plugin marketplace update iiiokojiadbi` and `claude plugin update shift@iiiokojiadbi`. Restart the session after installing or updating.

### pi

```sh
pi install npm:@iiiokojiadbi/shift
```

### opencode

```sh
opencode plugin add @iiiokojiadbi/shift
```

The native runtime is available for Linux and macOS on x64 and arm64, and for Windows on x64. If the package manager installed the matching optional dependency, Shift can use it offline. Otherwise the first operation that needs the runtime installs the exact platform version through npm. Node.js and npm must be on PATH for a cold installation. The resulting cache is shared across hosts for the same user and release. [Platform and cache details](docs/development.md#commands)

## Start in a project

Open a session in the project and give the agent work. Shift stays out of a project until you ask for it: it writes nothing there, adds nothing to the agent's prompt and sends no reminders. Say "start Shift" and the agent starts it — commented settings in `.shift/settings.toml` and an empty board — then sees the documentation map and record instructions. The agent maintains its board and chooses when to shift. A final reminder tells it when the current stretch should end.

| Action | Codex | Other hosts |
|---|---|---|
| Ask for a shift now | `$shift:shift` | `/shift` |
| Pick up a saved shift in a fresh session | `$shift:unshift` | `/unshift` |
| Find the project task command | `$shift:tasks` | `/shift-tasks` |
| Show Shift's estimated context size | `$shift:sizes` | Ask the agent to call `shift_sizes` |

In the Codex message box, type `$shift` and select an action. The aliases `//shift`, `//unshift`, `//shift-tasks` and `//shift_sizes` also work. You can append a request to a shift or restore action. A letter from a shift that is waiting for you comes with your next message.

### Optional Herdr integration

Herdr is optional. A chat started outside Herdr or in a top-level Herdr terminal is a main session and can make shifts. A chat launched in a child terminal is a worker from startup. Send the task as usual. Shift also recognizes the host’s built-in subagents. [Herdr Core](https://github.com/herdrdev/herdr-core)

Install Shift in each host you use and make `hc` available on PATH. From the main Herdr terminal, launch a worker with its usual role template. If you write your own template or launch the program directly, use the following commands.

| Host | Worker command inside a template |
|---|---|
| Codex | `codex --no-daemon` |
| opencode | `opencode --standalone` |
| Claude Code | `claude` |
| pi | `pi` |

For example, run `hc run --bg --name reviewer codex --no-daemon` from your main Herdr terminal to start a Codex worker. Keep the usual shared server for your main chat. The Codex and opencode flags give a new worker its own host process so Shift can identify its terminal. If you omit the flag and connect a fresh chat to a shared server, Shift has no client terminal to check and the chat defaults to main.

To check the relationship, run `hc get <terminal-id> --json` and inspect `parent`. A terminal ID in that field identifies the parent. A top-level terminal has `parent: null`. If the terminal lookup fails, Shift withholds its tools for that launch. Check that the host can run `hc get` for the terminal, then reopen the chat.

In a project with Shift enabled, a Herdr worker receives the saved documentation map (`.shift/SHIFT.md`) with its first task and again after compaction. It can open a mapped document with `shift_read`, inspect its headings with `doc_outline`, or find references with `docs_mentioning` where configured. The main chat owns the board, letters and shifts. Workers keep their role through compaction and resume.

Codex gives a built-in subagent the map when it starts. After its own compaction the subagent can reopen the map with `shift_read(path=".shift/SHIFT.md")`. A host that forks the parent's history can copy previously delivered text into a child. A shared tool picker can list main-only tools. Shift checks access when each tool runs.

## What carries forward

- The **board** gives the stage goals and current shared focus. The current **letter** gives the agent's next step, what remains to verify and what to hold.
- The **documentation map** points to project docs and local lessons. Standing **owner decisions** and the **glossary** are available when the session starts and after a shift.
- By default, the agent receives the current letter and nine earlier descriptions. It can read the full records of any retained shift by ID. Change `[history] full` and `brief` for a different window.

Current internal records are Markdown in `.shift/history.db`, alongside the saved shifts. Shift keeps this directory private by default. The agent can replace an exact passage or check out a temporary Markdown draft and apply it against its revision. Project documentation stays in its own files. [Records and settings](docs/records.md)

## Optional task tracker

The next step belongs in the letter. When work needs its own status, dependencies or discussion, prepare the built-in Beads tracker with `shift_setup(section="tasks")` or the task command above. From the project root, run:

```sh
./.shift/bin/shift-task prime
```

Use `./.shift/bin/shift-task.exe` on Windows. The command prints Shift's task conventions followed by the bundled Beads workflow. Tasks live separately under `.shift/beads/`. When a letter continues a tracked issue, include its ID.

## Upgrade an existing project

Update Shift in each host you use, then reload the plugin or reopen the session. The main session refreshes the working map automatically and preserves your rules. The agent adds section summaries to the documentation and knowledge topics it touches. Ask it to run `shift_setup` for the full list of gaps. Saved shifts keep their original contents. A shift already accepted by an older version can finish without `review`. New `shift` calls require it. This completes the routine update. If the project still has loose legacy records or an old task directory to migrate, ask the agent to use the separate backup and import procedure in `shift_guide(section="migration")`. [Upgrade guide](docs/records.md#upgrading-an-existing-project)

## Documentation

- Read about the work loop and what the agent receives in [Concept](docs/concept.md).
- Find record formats, settings and retention in [Records](docs/records.md).
- See adapter behavior and installation requirements in [Adapters](docs/adapters.md).
- Start contributing with the [repository guide](AGENTS.md) and [development commands](docs/development.md).
- Read changes by version in the [changelog](CHANGELOG.md).

[MIT License](LICENSE)
