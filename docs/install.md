# Installation and updates

- Install
  - Codex
  - Claude Code
  - pi
  - Oh My Pi (OMP)
  - opencode
  - Workspace CLI
- Upgrade an existing project

## Install

Use an interactive terminal session. Check [which launch modes Shift recognizes](adapters.md#slots) before running an unattended command. The workspace CLI and browser work independently of the agent's launch mode.

**Before updating an existing installation**, [check every project that uses it](#upgrade-an-existing-project). Shift 0.94.0 archives are incompatible with this build. Keep the matching version available until you have verified a separate project with the new client.

All hosts use the same release of `@iiiokojiadbi/shift`. Make Bun 1.4.5 or newer available on PATH to every host, including any background service. Check with `bun --version`. Shift uses Bun's built-in SQLite and bundles its tokenizer. npm remains an installation option. A host or package manager may itself need Node.js.

### Codex

Add the lightweight catalog and install Shift.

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

With trusted hooks the agent can use and update project knowledge in Full, even when no shared App Server owns the current thread. For Full + Exp, run `codex app-server daemon start` and reopen `codex`. Options such as `--no-daemon`, `--profile` and `--strict-config` can force embedded mode. Check the terminal startup warning and ask the agent to confirm the level with `shift_status`. A running daemon alone cannot control an embedded thread.

### Claude Code

```sh
claude plugin marketplace add iiiokojiadbi/agent-plugins
claude plugin install shift@iiiokojiadbi
```

For an existing installation, run `claude plugin marketplace update iiiokojiadbi` and `claude plugin update shift@iiiokojiadbi`. Restart the client after installing or updating.

**When crossing 0.91.0, start a new chat.** In version 2.1.341, resuming a conversation from Shift 0.90.0 kept the earlier system instructions and tool definitions even after the catalog showed the new version. In a new chat, ask the agent to check `shift_status` and read the board. Use [`/unshift`](workflow.md#start-in-a-project) if you want to restore a saved letter. You can keep the project records and the old conversation.

### pi

```sh
pi install npm:@iiiokojiadbi/shift
```

Update with `pi update npm:@iiiokojiadbi/shift`.

### Oh My Pi (OMP)

```sh
omp install @iiiokojiadbi/shift
```

Reopen the terminal and ask the agent for `shift_status` in a started project. The main terminal should report Full + Exp with OMP 19.8.14 and a package with `omp.ts` registered as its OMP extension. Earlier Shift packages may offer only memory or load the pi extension. See [OMP capabilities](adapter-omp.md#oh-my-pi-omp).

### opencode

```sh
opencode plugin add @iiiokojiadbi/shift
```

Update with `opencode plugin update` and restart the server.

### Workspace CLI

The main agent can use [shift_tasks](cases.md#work-on-a-case) immediately. Installing a plugin inside a host does not necessarily add its commands to the terminal's PATH. The same npm installation provides [sft-host](stdio.md) for local adapters. Keep the process private to the calling host.

For terminal access install `npm install -g @iiiokojiadbi/shift@latest`. Run `sft` for help. For a browser, add `npm install -g @iiiokojiadbi/shift-web` in the same prefix and [open the workspace](workspace.md#open-a-project) with `sft web`. The CLI never downloads missing packages. For a separate installation, set `SHIFT_WEB_ROOT` to the absolute Shift Web package directory.

## Upgrade an existing project

Check [the format and backup requirements](upgrade.md#upgrading-an-existing-project) first. This build needs the current annotation archive. Preserve an older project with its matching client and check the replacement on an independent copy before switching. Complete pending work and keep a separate backup. Restart each client in a fresh conversation to load the new instructions and tools.
