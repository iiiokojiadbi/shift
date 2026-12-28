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

For existing projects, read the [upgrade checklist](#upgrade-an-existing-project) before updating.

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

Install or update separately with `npm install -g @iiiokojiadbi/shift@latest`. Run `sft` for help and [open the workspace](workspace.md#open-a-project) with `sft web`.

## Upgrade an existing project

**Choose which chat to open after updating.** Check the [release notes](../CHANGELOG.md) for every version you cross. Finish any pending shift and confirm that its letter arrived before closing the client.

- **Coming from 0.90.0.** Keep your existing schema 4 project and saved letters. Update all clients and restart them. Remove custom rules that force a shift on a reminder or assume every host supports `after="continue"`. For [Claude Code](#claude-code), start a new chat. In the other clients, resume a compatible chat. Ask the main agent to check `shift_status` and `shift_guide()`. A reminder now means save progress and keep working. Only request an explicit [shift and wait](workflow.md#start-in-a-project) when you want the agent to stop after replacing history.
- **Compatible update.** If the project's settings and records still work and no upgrade step requires a fresh history, reopen the updated client and resume the same chat. Check `shift_status` and read a familiar record. Earlier messages keep the instructions delivered at the time. Use `shift_guide()` for the current rules.
- **Incompatible transition.** When moving from settings schema 3 to 4, complete the conversion below, update all clients and start a new chat in each. A restart that automatically resumes the old chat keeps its earlier instructions and record names. In the new chat, check the map and board before continuing. Keep the old chat for reference.

The following conversion steps apply only to projects that still need a schema upgrade. If Shift reports an incompatible settings schema, open [Upgrading an existing project](upgrade.md#upgrading-an-existing-project) for the version you are installing. An incompatible project cannot serve the in-session migration guide.

1. With **0.86.0**, run `shift_setup(section="migration")` on the original project, check both startup maps and finish pending shifts, drafts and backup publication. Complete any [earlier conversions](upgrade.md#upgrade-the-archive). Stop all writers. Preserve an independent full snapshot, the workspace catalog, backup configuration and matching clients.
2. With **the target source checkout**, follow the [offline procedure](upgrade.md#update-the-installed-plugin) on a disposable copy. Check its private Git registration first. Save the approved plan revision and select the exact export in the settings preview before replacing the database. Keep both revisions outside the project. Settings rollback alone cannot restore an earlier archive.
3. With **the target CLI**, compare the maps and working records. Restore a separate local backup of the rehearsal in a third directory. Repeat the transition at the original path with fresh revisions. Update all clients together and start fresh histories. Verify the glossary, decisions, private letters and registration before resuming work.

After the transition, `shift_guide(section="migration")` shows the bundled procedure. New `shift` calls require `after` and `review`.
