---
description: Working on the repo: tooling, the commands and what each checks, the generated core copies, tests, installing for development, and local packaging commands. Before developing, testing or installing a checkout.
---

# shift: development

<!-- toc -->
- Tooling
- Commands
- Tests
- Installing for development
  - Local previews
  - Other development installs
- Release
<!-- /toc -->

## Tooling
<!-- shift:summary Set up the package manager, formatter, type checker and Git hooks. -->

Run `bun install` to install dependencies and Git hooks (lefthook). Bun runs the build scripts. The workspace build runs Vite under Node.js (20.19+ on the 20 line or 22.12+). Biome lints and formats source files. TypeScript checks the core, adapters and workspace separately.

## Commands
<!-- shift:summary Look up the command for a build, sync, test or package check. -->

| Command | What it does |
|---|---|
| `bun run sync-core` | embeds the upgrade guide, copies `core/src/` into the Claude Code and npm packages, and copies `data.ts` and `archive-fixture.ts` into the Claude Code tests. `--check` reads the working tree. `--staged` checks the Git index |
| `bun run shift:sizes [project]` | counts session and continuation text with o200k_base locally and lists the last three saved letters separately. Reports paths and token counts only |
| `bun run check` | checks generated core copies, the bundled Codex runtime, workspace assets and Biome |
| `bun run build:codex` | builds `adapters/codex/plugin/runtime.js` from the Codex adapter, shared store and core |
| `bun run fix` | biome with fixes |
| `bun run typecheck` | `tsc` over every package: `types:core`, `types:claude-code`, `types:npm`, `types:codex`, `types:workspace` |
| `bun run test` | archive migration and workspace tests (`test:archive`, `test:workspace`), core tests (`test:core`), and the npm, Claude Code and Codex adapter suites (`test:npm`, `test:claude-code`, `test:codex`) |
| `bun run pack:npm /tmp/shift/<new-directory>` | assembles the main npm tarball outside the checkout without registry access |
| `bun run preview` | regenerates the checkout builds and saves a private, versioned [local preview](#installing-for-development) without changing the selected build |
| `bun run preview:select <id>` | verifies a saved build and moves the local marketplace entry to it, leaving installed copies alone |
| `bun scripts/check-packed-npm.ts <pack-output>` | installs the tarball in a temporary profile and exercises its CLI and archive |
| `bun run validate` | `claude plugin validate` of the Claude Code plugin: the hooks module and its state contract |

Edit `workspace/index.html` and the browser sources under `workspace/web/`. Start with the standard `@ui-sdk/core/web.css` theme, use CSS Modules for component layout and share values through `tokens.css`. Keep UI SDK imports inside `web/components/`. To add a language, add the ID to `workspace/options.ts`, copy the English catalog into `web/locales/`, translate its values and register the catalog and language name in `web/i18n.ts`. The workspace tests check matching keys and interpolation fields.

Run `bun run build:workspace` to regenerate `workspace/app.js`, `workspace/style.css`, `workspace/project.mjs` and the checkout plugin copies. The installed CLI serves those assets directly. The archive tests use a compressed legacy fixture. Pinned npm dependencies supply the native LMDB and legacy file-lock bindings. Regular builds and tests use Node.js and Bun.

`bun run sync-core` also embeds the [project upgrade instructions](records.md#upgrading-an-existing-project) in `shift_guide(section="migration")`. Update that chapter with changes to upgrade behavior, sync it and rebuild the Codex runtime. The copy checks cover the Markdown source and the generated text.

The pre-commit hook runs, by the files staged, the same scripts per package — a command is written once, in `package.json`: the copy check against the index (`sync-core --staged`: a source staged without its copies fails), biome (it stages its own fixes), the core's types and tests, the plugin's validation, types and tests, the npm package's types and tests. Each job prints one line when it passes and its whole output when it fails.

## Tests
<!-- shift:summary Choose a suite and identify the host or fixture it exercises. -->

- **Workspace** — Run `bun run build:workspace` before exercising the generated client. Set `SHIFT_TEST_BROWSER` to the path of a local Chromium executable and run `bun run test:workspace` for the CLI, HTTP, Markdown and browser checks. Without that variable the browser cases skip. Playwright Core uses the local browser and a disposable project, including a separate catalog and loopback server. The drag test checks that filters and unrelated cards stay mounted through a move and an external edit.
- **Core** — `core/test/*.test.ts` uses the in-memory store in `memory.ts` and records from `data.ts` and `fixtures.ts`. `archive-fixture.ts` stands in for the native archive. Test behavior through the module's interface.
- **Claude Code** — `adapters/claude-code/tests/shift.test.ts`, the wiring only, over `tests/data.ts` — GENERATED from `core/test/data.ts`, never edit. `stubSession` fakes `$.fs`, `$.process`, the session and the UI over a map; `on('session.id')` may be registered once per test, so a test that changes the session passes it as the last argument.
- **pi and opencode** — `adapters/npm/test/` covers both adapters, the shared file store and native working records. For real files use `scratch()` and `afterAll(cleanup)` from `adapters/npm/test/scratch.ts`.

- **Codex** — `bun run test:codex` starts an isolated installed CLI with a loopback fixture model. It checks the actual model inputs, the wait and continue transitions, owner input arriving during a shift and the saved outcome without host text. The resume test starts separate CLI processes and compares the saved input prefix, instructions, tools and cache key across both reattachments. The integration cases skip when the CLI is absent. Set `SHIFT_TEST_TARBALL` to an absolute path to exercise its installed manifest, hooks and MCP code.

## Installing for development
<!-- shift:summary Prepare a private preview, update the CLI separately or switch a test profile to a saved build. -->

### Local previews

Run `bun run preview` while developing. It syncs the core, builds the workspace and plugin, then packs the working tree under `${XDG_STATE_HOME:-$HOME/.local/state}/shift/previews/builds/<id>/`. The ID comes from the tarball, so edits between commits get distinct builds and identical packages reuse the same directory. Only the extracted plugin's local manifest gets a preview version. Keep the snapshots and the installed plugin cache untouched. Editing even a web asset in an installed bundle changes the fingerprint checked before running hooks.

For a CLI-only update, run `npm install -g "<printed path to candidate.tgz>"`. This replaces the global `sft` separately. A running web server keeps its loaded code until restarted.

To change the plugin, close sessions using the test profile first. Run `bun run preview:select <id>` and use the printed marketplace directory in that profile. Register the directory once with `codex plugin marketplace add "<directory>"`. If the profile already points `shift-preview` at another directory, remove that marketplace registration before adding this one. Then run `codex plugin add shift@shift-preview`, restart the host and review the changed hooks. To roll back, select the earlier ID and repeat the install.

Use an isolated `CODEX_HOME` for testing. Installation enables the preview throughout that profile and can remove its previous cached version. For a project-only preview, keep it disabled in the user configuration and enable it in the trusted project's configuration with the public copy disabled there. Building and selecting never write host settings or hook approvals.

### Other development installs

- Codex from this checkout requires Bun and Codex CLI. In the project to work on, run `bun /path/to/shift/adapters/codex/index.ts`. Inside this repository, `bun run shift:codex` does the same. For a JSON-RPC client, pass `--stdio` as the first argument and negotiate the experimental API. To install the marketplace plugin from this checkout, run `bun run build:workspace` and `bun run build:codex`. Then use `codex plugin marketplace add .` and `codex plugin add shift@shift`.

- Claude Code from the catalog: `claude plugin marketplace add iiiokojiadbi/agent-plugins`, then `claude plugin install shift@iiiokojiadbi`.
- Claude Code in place: `claude plugin marketplace add <path to this repo>` and `claude plugin install shift@shift`; edits apply on `/reload-plugins`. Do not have both installed at once.
- pi from npm: `pi install npm:@iiiokojiadbi/shift`.
- pi in place: `pi -e ./adapters/npm` for one run, or `pi install ./adapters/npm`. Not beside the npm package: the tools conflict.
- opencode from npm: `opencode plugin add @iiiokojiadbi/shift` (it writes `plugins` in `~/.config/opencode/opencode.json`).
- opencode in place: link `adapters/npm` into `~/.config/opencode/plugins/` or a project's `.opencode/plugins/`; a folder loads its `server.ts`. Not beside the npm entry. The main tarball from `bun run pack:npm` loads as `"file:<path>.tgz"` in `plugins`; `plugin add` takes only the registry or git.

## Release
<!-- shift:summary Find the procedure for publishing a verified build. -->

The maintainer keeps the release procedure in the local Shift runbook **Releases**. A fresh clone includes the [catalog design](architecture.md#marketplace-catalogs) and the [release checks](../scripts/release-npm.ts). It does not include private runbooks. Obtain the procedure and publication approval from the owner before publishing.
