---
description: Install or update the package in a host, migrate an older marketplace and check an existing project.
---

# Installation and updates

<!-- toc -->
- Install
  - Codex
  - Claude Code
  - pi
  - Oh My Pi (OMP)
  - opencode
  - Workspace CLI
- Upgrade an existing project
<!-- /toc -->

## Install
<!-- shift:summary Choose the commands for your host and verify the installed version. -->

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

The installed plugin keeps level 1 memory with trusted hooks even when no shared App Server owns the current thread. For level 3, run `codex app-server daemon start` and reopen `codex`. Options such as `--no-daemon`, `--profile` and `--strict-config` can force embedded mode. Check the terminal startup warning and ask the agent to confirm the level with `shift_status`. A running daemon alone cannot control an embedded thread.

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

Update with `pi update npm:@iiiokojiadbi/shift`.

### Oh My Pi (OMP)

```sh
omp install @iiiokojiadbi/shift
```

Reopen the terminal and ask the agent for `shift_status` in a started project. The main terminal should report level 3 with OMP 19.6.1 and a package containing both `omp.ts` and `omp-turn.ts`. Earlier Shift packages may offer only memory or load the pi extension. See [OMP capabilities](adapters.md#oh-my-pi-omp).

### opencode

```sh
opencode plugin add @iiiokojiadbi/shift
```

Update with `opencode plugin update` and restart the server.

### Workspace CLI

Install or update separately with `npm install -g @iiiokojiadbi/shift@latest`. Run `sft` for help and [open the workspace](workspace.md#open-a-project) with `sft web`.

## Upgrade an existing project
<!-- shift:summary Review an existing installation and check glossary placement before migrating records. -->

1. Stop all Shift clients, including background services, the old workspace server and any running Git backup publisher. Back up the project, its private `.shift/` directory and the workspace catalog. Keep independent copies without hard links.
2. Update the workspace CLI and each plugin. Before reopening clients, run `sft migrate --project PATH` once per existing project, from a trusted directory. This also checks the shared workspace catalog for that profile. The first LMDB conversion needs the pinned reader from the package registry or Bun cache. See [archive conversion and recovery](records.md#upgrade-the-archive) for Windows, rollback and skipped versions. Only reopen clients once verification succeeds.
3. When upgrading a bbolt project or a board with older settings, the main agent gets a short migration note. It checks the inventory, reconciles any waiting letter and verifies the records before making a shift to resume your request. The note stays out of worker instructions. Its private delivery marker in `.shift/history.db.upgrade` tracks the offer, not completion. A previous backup alone does not trigger it.
4. To check or resume manually, ask the main agent to run `shift_setup(section="migration")` and follow `shift_guide(section="migration")`. The full `shift_setup` lists missing summaries. Keep shared documents in place and [review the glossary location](records.md#choose-the-glossary-location) before moving any terms.

Saved shifts keep their original contents. A shift accepted by an older version can finish without `review`. New `shift` calls require it.

For loose legacy records or an old task directory, use the separate backup and import procedure in `shift_guide(section="migration")`. See the [upgrade guide](records.md#upgrading-an-existing-project).
