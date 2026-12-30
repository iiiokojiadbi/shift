# Shift

**A new chat doesn’t mean your coding agent has to learn the project from scratch.**

[Русский](README.ru.md) · [Install](#install) · [Start in a project](#start-in-a-project) · [Updates](docs/install.md) · [Changelog](CHANGELOG.md)

[![npm](https://img.shields.io/npm/v/@iiiokojiadbi/shift)](https://www.npmjs.com/package/@iiiokojiadbi/shift)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

Shift is a plugin for coding agents. As agents work, they record procedures they’ve tested, explain mistakes worth avoiding and [leave notes beside the documentation](docs/workflow.md#use-shadow-docs). Start a new chat in the same working directory and the agent gets a map of those notes. It can open the parts it needs without the previous conversation.

**An example from Shift itself.** We asked an agent in a fresh chat to check whether you could move a card on the board using the keyboard. The project map listed [Tests in the development guide](docs/development.md#tests). The agent opened that section and found a catch: without `SHIFT_TEST_BROWSER`, the browser tests are skipped.

The agent ran [the same test](workspace/test/browser/board.test.mjs) twice. With the variable unset, the runner reported `1 skip`. With the path to Chromium set, it reported `1 pass`. Both commands exited with code 0.

<details>
<summary>Repeat the check in a Shift checkout</summary>

Follow the [development setup](docs/development.md#tooling) and set `CHROMIUM` to the absolute path of a local Chromium executable. From the repository root in a POSIX shell:

```sh
bun run build:workspace
name='^moving a case with the keyboard updates both columns after save$'
(unset SHIFT_TEST_BROWSER; bun test workspace/test/browser/board.test.mjs -t "$name")
SHIFT_TEST_BROWSER="${CHROMIUM:?}" bun test workspace/test/browser/board.test.mjs -t "$name"
```

The test uses a temporary project. After saving the keyboard move, it checks that the card appears in **Done** and both column counts change.

</details>

For work in progress, the main agent also writes a short letter to itself. After a [shift](docs/concept.md#the-loop), it can pick up the next step with fresh context. The project notes stay useful after the task is done.

## Install

Choose your host. All hosts use `@iiiokojiadbi/shift` and need Bun 1.4.5 or newer on PATH. The host and installer have their own requirements.

**Upgrading from 0.94.0 or earlier?** Keep the matching client and a complete backup. This version cannot open a 0.94.0 archive, even with settings schema 4. [Prepare and verify a separate project](docs/upgrade.md#upgrading-an-existing-project) before updating any shared installation.

### Codex

**Full** with the embedded server. **Full + Exp** when the terminal and plugin share the same App Server. Run `codex app-server daemon start`, then reopen `codex` without options that force embedded mode. Ask the agent to check `shift_status` to confirm the level.

```sh
codex plugin marketplace add iiiokojiadbi/agent-plugins
codex plugin add shift@shift
```

Reopen Codex and review the hooks in `/hooks`. See [catalog migration and updates](docs/install.md#codex).

### Claude Code

**Full + Exp.** When upgrading from 0.90.0 or earlier, [start a new chat after the update](docs/install.md#claude-code). A resumed chat can keep the previous tool definitions.

```sh
claude plugin marketplace add iiiokojiadbi/agent-plugins
claude plugin install shift@iiiokojiadbi
```

A [named terminal worker](docs/workflow.md#named-terminal-workers) can use shared records with `--agent`. Built-in helpers keep read access only.

### pi

**Full + Exp.**

```sh
pi install npm:@iiiokojiadbi/shift
```

### Oh My Pi (OMP)

**Full + Exp** in the main terminal. OMP manages background summaries, queued input and unsent drafts. See [OMP support levels](docs/adapter-omp.md#oh-my-pi-omp).

```sh
omp install @iiiokojiadbi/shift
```

### opencode

**Full + Exp.**

```sh
opencode plugin add @iiiokojiadbi/shift
```

## Start in a project

**One working directory, one main session.** We recommend against running two main Shift sessions in the same directory because both update the shared board and project records. For independent sessions, use separate Git worktrees, each with its own `.shift/`. Workers can share their main session’s directory.

Reopen your host in the project and ask the agent to **start Shift**. Until you ask, Shift leaves the project untouched. Then ask the agent to check `shift_status` for the [support level](#support-levels) of this session.

By default, [Shadow Docs](docs/workflow.md#use-shadow-docs) maps `docs/` and keeps the agent's navigation hints private to the working tree. The documents keep their own formatting. You can ask the agent to [map other folders or files](docs/records.md#starting-a-project) or start without a documentation map.

The agent receives a map at startup. It can [read a note by name or a document by path](docs/records.md#layout), for example `shift_read(name="board")` or `shift_read(path="docs/service.md")`.
Write a [private annotation](docs/annotations.md) for a finding another agent might miss. Use `shift_read(annotation="#42")` to see its text and connections. Keep procedures in [ordinary skills](docs/knowledge.md#supplement-an-installed-skill). Only explicit additions to a particular user skill can cross project boundaries. See [the upgrade guide](docs/upgrade.md#upgrading-an-existing-project) before using this build with older memory.


**Try it in two chats.** Ask the agent to run one safe local test and record a requirement that’s easy to miss. Close that chat. In a new chat in the same directory, ask it to check the same feature without mentioning the note. See which files it opens and which command it runs.
If the agent [links a note to the code it describes](docs/source-checks.md#check-knowledge-against-project-sources), Shift can flag it for review when that code changes.

## Support levels

The host decides when to replace history and whether the next turn runs. Shift helps the main agent keep its place. Check `shift_status` for the current level and `shift_guide()` for the actions available in this session.

| Level | What the agent can do |
|---|---|
| **Full** | Keep project knowledge, decisions, the board and a private letter up to date. After a confirmed history replacement, recover the letter or a reminder to check current records. |
| **Full + Exp** | Full plus a shift and wait on request. Where supported, the agent can also shift between stages and resume on its own. |

**For a long task, just let the agent work.** A reminder tells it to save progress and keep going. If the host continues the same turn after compaction, the agent may get a prompt to read the board and letter before the full letter can arrive.

**A fresh start between stages.** In Full + Exp the main agent can choose `after="continue"` even before a reminder. All [current adapters](docs/adapters.md#slots) except OMP support it. In Codex it requires the shared App Server. For example, after finishing an investigation it can save the findings and start implementation from its letter. If you write during the shift, your message takes priority. OMP keeps automatic replacement and the requested wait so it can reuse its background summary.

**To stop after a shift**, use `$shift:shift` in Codex or `/shift` elsewhere with Full + Exp. See [what the agent gets back](docs/workflow.md#what-carries-forward) and [how to resume](docs/workflow.md#start-in-a-project).

Shift supports interactive terminals (TUIs). The agent can work unattended in an open terminal. OpenCode keeps the plugin active for all clients of the shared server, including `opencode run --server`. In the other hosts, Shift stays off only when it can [reliably identify a noninteractive launch](docs/adapters.md#slots).

### Helper roles

**Sub** is a separate helper profile. Native helpers and explicit Sub launches have read access only. [Standalone workers with edit access](docs/workflow.md#client-profiles) can also edit knowledge, the glossary and mapped documents in `auto`. Each helper receives shared knowledge and decisions addressed to workers. Launch a dedicated terminal with `SHIFT_PROFILE=sub pi` or [choose a profile per host](docs/workflow.md#client-profiles).

To assign OMP roles without Herdr, add this section to `~/.shift/clients.toml` after updating Shift in every host. Version 0.61.0 disables Shift on encountering this section.

```toml
[omp.roles]
writer = "worker"
reviewer = "sub"
```

With the default `auto` profile, `omp --agent-name writer` can edit shared knowledge, the glossary and mapped documents. `omp --agent-name reviewer` can only read. Plain `omp` keeps its usual role. [Role selection and limits](docs/workflow.md#named-omp-workers)

### Optional Herdr integration

The main chat owns shifts. Workers receive the documentation map, applicable decisions and glossary. [Worker launch commands and limits](docs/workflow.md#optional-herdr-integration)

## Open the optional workspace

Curious what the agents have learned? The local workspace shows annotations beside the passages they refer to, procedures the agents have tested and explanations of how the code works. You can leave it closed while the agents work.

The Shift plugin includes the terminal commands. Add the optional Shift Web package for the browser. The main agent can also work with cards through `shift_tasks` without either a browser or a global CLI.

```sh
npm install -g @iiiokojiadbi/shift @iiiokojiadbi/shift-web
sft web
```

Run it inside a started project to open that project. From elsewhere, it opens the [workspace](docs/workspace.md#open-a-project) with the last project you used or the first registered one. Select the project name in the header to switch. You can also read letters, inspect session context and manage ideas and cases. Run `sft` for the command map or `sft case list` to see the same cases in your terminal.

The implementation changes frequently, and the project has no fixed development roadmap.

[Workspace](docs/workspace.md) · [Records and privacy](docs/records.md) · [How a shift works](docs/concept.md) · [Host behavior](docs/adapters.md) · [Contributing](AGENTS.md)

## License

Shift uses [MITNC-1.0](LICENSE). Section 2 lists the excluded parties and explains how the restrictions apply to redistribution and derivative works. Independent users can choose their own tools under the terms of section 2(c). Third-party components keep their own licenses.
