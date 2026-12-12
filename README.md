The implementation changes frequently, and the project has no fixed development roadmap.

# Shift

[![npm](https://img.shields.io/npm/v/@iiiokojiadbi/shift)](https://www.npmjs.com/package/@iiiokojiadbi/shift)
[![license](https://img.shields.io/npm/l/@iiiokojiadbi/shift)](LICENSE)

Shift lets a coding agent carry a long project across context resets. The agent keeps a shared board, writes itself a letter at a stage boundary and asks its host to start a fresh stretch. It gets the board, project knowledge and its letter back, then continues from where it stopped or waits for you.

## Install

All four hosts use the same release of `@iiiokojiadbi/shift`. Install Node.js 22.12 or newer for archive operations and the workspace CLI. npm supplies the native LMDB dependency. Marketplace checkouts can fetch the dependencies pinned in the plugin lockfile on first use.

### Codex

Install Bun and make it available on PATH. Add the lightweight catalog and install Shift.

```sh
codex plugin marketplace add iiiokojiadbi/agent-plugins
codex plugin add shift@shift
```

If `shift` already points to the old Git source, close Codex clients using Shift, then run `codex plugin marketplace remove shift` before the two commands above. The new catalog resolves `latest` on npm and carries no Shift source history. Reopen with `codex resume` and review changed hooks in `/hooks`. Existing threads and project records stay in place.

For future updates, close Codex clients using Shift and run both commands. An unchanged marketplace can report that it is up to date while the installed plugin still uses an older npm release. The second command installs the latest package.

```sh
codex plugin marketplace upgrade shift
codex plugin add shift@shift
```

Check the installed version with `codex plugin list -m shift --json`, then reopen Codex and review changed hooks in `/hooks`. Updating the global `sft` CLI is separate.

Agent-initiated shifts use the local app server. If its daemon is stopped, run `codex app-server daemon start` and reopen the client.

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

## Start in a project

Open a session in the project and give the agent work. Shift stays out of a project until you ask for it: it writes nothing there, adds nothing to the agent's prompt and sends no reminders. Say "start Shift" and the agent starts it — commented settings in `.shift/settings.toml` and an empty board — then sees the documentation map and record instructions. The agent maintains its board and chooses when to shift. A final reminder tells it when the current stretch should end.

| Action | Codex | Other hosts |
|---|---|---|
| Ask for a shift now | `$shift:shift` | `/shift` |
| Pick up a saved shift in a fresh session | `$shift:unshift` | `/unshift` |
| Find the built-in task command | `$shift:tasks` | `/shift-tasks` |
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

In a project with Shift enabled, a Herdr worker receives short instructions, the saved documentation map (`SHIFT.md`), applicable [owner decisions](docs/records.md#ownermd-glossarymd-shiftmd) and project terms (`GLOSSARY.md`) with its first task and again after compaction. It can open a mapped document with `shift_read`, inspect its headings with `doc_outline`, or find references with `docs_mentioning` where configured. The main chat owns the board, letters and shifts. Workers keep their role through compaction and resume.

Codex gives a built-in subagent the same worker context when it starts. After its own compaction, Codex skips this delivery. The subagent can reopen the map with `shift_read(path=".shift/SHIFT.md")`. A host that forks the parent's history can copy previously delivered text into a child. A shared tool picker can list main-only tools. Shift checks access when each tool runs.

## What carries forward

- The **board** gives the stage goals and current shared focus. The current **letter** gives the agent's next step, what remains to verify and what to hold.
- The **documentation map** points to project docs and local lessons. Every new main chat receives the owner decisions it needs from **OWNER.md**, along with the **glossary**. In [Decisions](docs/workspace.md#edit-documentation-and-owner-decisions), choose `main`, `all` or `worker` for each group of permanent decisions. New groups and groups without a recipient default to `all`.
- By default, the agent receives the current letter and nine earlier descriptions. It can read the full records of any retained shift by ID. Change `[history] full` and `brief` for a different window.

Current internal records are Markdown in `.shift/history.db`, alongside the saved shifts. Shift keeps this directory private by default. The agent can replace an exact passage or check out a temporary Markdown draft and apply it against its revision. Project documentation stays in its own files. [Records and settings](docs/records.md)

## Optional task tracker

The next step belongs in the letter. Task tracking and separate statuses are optional. Use whichever tracker the project has chosen, and keep decisions about a case on its card. With no chosen tracker, keep temporary owner decisions in a `## Case — <name>` section of `OWNER.md` with an observable `Until` condition. At case closure, move any still-applicable general rule to a general section. Preserve useful knowledge under the project's documentation rules, remove expired entries and delete the case section once empty. [Owner decisions and case cleanup](docs/records.md#ownermd-glossarymd-shiftmd)

To use the local Shift board, install the same package globally with `npm install -g @iiiokojiadbi/shift`. Run `sft web` inside a started project. From another directory it opens the project catalog. The agent can create a case with `sft case create "Title"`, read it with `sft case show CASE-1 --json` and add a note with `sft case comment CASE-1 "Verified result"`. Keep the case ID in the letter across shifts.

Capture a thought and its points in [Ideas](docs/workspace.md#capture-an-idea) before committing to work. Group related cases under an epic. The web interface shows active cases, the archive, current owner decisions, the documentation map and saved shifts. Switch between Russian and English in the upper-right corner of the header. The browser edits formatted text directly and saves Markdown. Click the text to [edit a working document or owner decisions](docs/workspace.md#edit-documentation-and-owner-decisions). The map, context and saved shifts remain read-only. Use `~/.shift/workspace.toml` for shared defaults and `.shift/workspace.toml` for [project overrides](docs/workspace.md#configure-the-workspace). Inspect effective settings with `sft settings --json`. Bookmark the project address printed by `sft web` or open the local catalog at `127.0.0.1:42583`. Use `sft web enable` in a project to start the shared server with a main session. `sft web disable` turns off automatic startup. The server listens on loopback, accepts local requests without a login and exits after ten minutes of inactivity. [Workspace guide](docs/workspace.md)

## Upgrade an existing project

Update Shift in each host you use, then reload the plugin or reopen the session. The main session refreshes the working map automatically and preserves your rules. The agent adds section summaries to the documentation and knowledge topics it touches. Ask it to run `shift_setup` for the full list of gaps. Saved shifts keep their original contents. A shift already accepted by an older version can finish without `review`. New `shift` calls require it. Back up the entire project and stop older clients before upgrading a bbolt archive. Use an independent copy without hard links. On Windows and Linux with musl, [convert the archive offline](docs/records.md#upgrade-the-archive). If the project still has loose legacy records or an old task directory to migrate, ask the agent to use the separate backup and import procedure in `shift_guide(section="migration")`. [Upgrade guide](docs/records.md#upgrading-an-existing-project)

## Documentation

- Read about the work loop and what the agent receives in [Concept](docs/concept.md).
- Find record formats, settings and retention in [Records](docs/records.md).
- See adapter behavior and installation requirements in [Adapters](docs/adapters.md).
- Start contributing with the [repository guide](AGENTS.md) and [development commands](docs/development.md).
- Read changes by version in the [changelog](CHANGELOG.md).

[MIT License](LICENSE)
