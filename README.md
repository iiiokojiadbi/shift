# Shift

The implementation changes frequently, and the project has no fixed development roadmap.

[Русский](README.ru.md) · [Install and update](docs/install.md) · [Workflow](docs/workflow.md) · [Changelog](CHANGELOG.md)

[![npm](https://img.shields.io/npm/v/@iiiokojiadbi/shift)](https://www.npmjs.com/package/@iiiokojiadbi/shift)
[![license](https://img.shields.io/npm/l/@iiiokojiadbi/shift)](LICENSE)

**Persistent project memory for coding agents.** Before context runs out, your agent writes a letter to its future self. It picks up with your decisions, what it verified and what comes next.

Imagine an agent halfway through a migration. Three projects passed, one still needs a rollback test, and you ruled out changing the file format. After a shift, the agent can go straight to that test. You can open the same letter in your browser and see why.

**Supported sessions.** Shift supports interactive terminals (TUIs) in all four hosts. The agent can work unattended in an open terminal. OpenCode keeps the plugin active for all clients of the shared server, including `opencode run --server`. In the other hosts, Shift stays off only when it can [reliably identify a noninteractive launch](docs/adapters.md#slots).

## Install

Choose your host. All four use `@iiiokojiadbi/shift` and need Bun 1.4.5 or newer on PATH. The host and installer have their own requirements. **Already using Shift?** Check the [upgrade steps](docs/install.md#upgrade-an-existing-project) first, including `sft migrate` for LMDB and bbolt projects.

### Codex

```sh
codex plugin marketplace add iiiokojiadbi/agent-plugins
codex plugin add shift@shift
```

Reopen Codex and review the hooks in `/hooks`. See [catalog migration and updates](docs/install.md#codex).

### Claude Code

```sh
claude plugin marketplace add iiiokojiadbi/agent-plugins
claude plugin install shift@iiiokojiadbi
```

### pi

```sh
pi install npm:@iiiokojiadbi/shift
```

### opencode

```sh
opencode plugin add @iiiokojiadbi/shift
```

## Start in a project

**One working directory, one main session.** We recommend against running two main Shift sessions in the same directory because both update the shared board and project records. For independent sessions, use separate Git worktrees, each with its own `.shift/`. Workers can share their main session’s directory.

Reopen your host in the project and ask the agent to **start Shift**. Until you ask, Shift leaves the project untouched. Give the agent a task as usual. It chooses when to shift and can continue on its own or wait for you.

To try it yourself, use `$shift:shift` in Codex or `/shift` elsewhere. See [what the agent gets back](docs/workflow.md#what-carries-forward) and [how to resume](docs/workflow.md#start-in-a-project).

### Optional Herdr integration

The main chat owns shifts. Workers receive the documentation map, applicable decisions and glossary. [Worker launch commands and limits](docs/workflow.md#optional-herdr-integration)

## Open the optional workspace

```sh
npm install -g @iiiokojiadbi/shift
sft web
```

Run it inside a started project to open that project, or elsewhere to browse the catalog. Read the agent’s letters, inspect its session context and work together on ideas and cases. The server runs locally. Run `sft` for the command map. Run `sft case list` to see the same cases in your terminal.

[Workspace](docs/workspace.md) · [Records and privacy](docs/records.md) · [How a shift works](docs/concept.md) · [Host behavior](docs/adapters.md) · [Contributing](AGENTS.md) · [MIT License](LICENSE)
