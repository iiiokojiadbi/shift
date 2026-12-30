# Development and testing

- Tooling
  - Workspace design review
- Commands
- Tests
- Installing for development
  - Local previews
  - Other development installs
- Release

## Tooling

Use **Bun 1.5.0 or newer** to develop Shift. The [installed package](install.md#install) still runs on Bun 1.4.5. Run `bun install` to install dependencies and Git hooks (lefthook). Bun runs Vite, the scripts and the test suites. Its built-in linter checks types and named imports. `bun fmt` formats JavaScript, TypeScript and JSON and sorts imports according to `bunfig.toml`. The pre-commit hook applies lint fixes and formatting to staged files. npm is needed for packing and publishing.

For a fresh clone, run `bun run setup:types` before the first type check or commit. This opens the installed client using the current profile with the built plugin in an empty temporary project. Select a development profile first if you have another copy enabled. Exit at the interactive prompt without submitting a message. The script saves only the host API declarations, built-in tool declarations and compiler settings under the adapter's ignored `.claude-plugin/types/`. Repeat after changing the host version. Building and packing work without this step.

### Workspace design review

For a visual review of an existing screen, ask for **Hallmark audit** on `workspace/web`. The [project lock](../skills-lock.json) pins [Hallmark](https://github.com/Nutlope/hallmark/tree/04977e15f3dfd6ee4b74c887dac3eb52665d6c92/skills/hallmark) to a commit and a content hash. Restore the skill in this checkout and install its optional browser driver separately from Shift's dependencies.

```sh
npx --yes skills@1.11.0 install --frozen-lockfile --agent universal
npm install --prefix .agents --no-save --package-lock=false --ignore-scripts puppeteer-core@24.43.1
```

Start in the repository root. Set `SAMPLE` to the path of a started sample project and export `CHROME_PATH` with the path to Chromium. Give this review a private directory and a separate workspace catalog. The installed CLI or a server sharing another catalog could show an older build.

```sh
mkdir -p /tmp/shift
review=$(mktemp -d /tmp/shift/design.XXXXXX)
```

Build and serve the current checkout for each capture. Reuse the same sample and review directory for both runs.

```sh
(
  set -e
  root=$PWD
  bun run build:workspace
  unset SHIFT_WEB_PORT
  export SHIFT_WORKSPACE_HOME="$review/state"
  url=$(bun workspace/cli.mjs web --project "${SAMPLE:?}" --no-open)
  cd "$review"
  node "$root/.agents/skills/hallmark/scripts/sloplint.mjs" \
    "$root/workspace/web" --scope app --render --url "$url" --before
)
```

Check that the report includes a rendered page. A fresh project tab opens the [Home canvas](workspace.md#open-a-project). Select **Cases** to reach the board. Use the arrow beside the heading to check the full board, list and archive. Open a document separately to inspect the selected passage and note side by side, then try the mobile sheet. Check the project selector, local view controls and board drop targets at narrow widths and with larger text. Use the [browser tests](#tests) for interactions.

Verify findings against the screen. A draggable card can be taller than a toolbar button. For a follow-up comparison, reuse the directory and URL and replace `--before` with `--kept`. Open `$review/.hallmark/compare.html`. The comparison exits with code 1 for any `FAIL` or `REFLEX` finding, including missing Hallmark stamps in unchanged CSS. Keep review notes in the report and leave the stylesheets unmarked.

## Commands

| Command | What it does |
|---|---|
| `bun run build` or `bun run build:plugin` | builds the self-contained plugin and CLI in `dist/plugin/` and both catalogs under `dist/`, without building browser assets |
| `bun run build:runtime` or `bun run build:cli` | prepares the private `dist/runtime/` directory for an external host with CLI and stdio entry points |
| `bun run build:web` | builds the independent server and browser in `dist/web/` |
| `bun run pack:web /absolute/new/folder` | assembles the optional Shift Web npm archive |
| `bun run test:cases`, `test:host`, `test:cli` | check task behavior, stdio and terminal commands respectively |
| `bun run verify:affected` | selects builds and tests from local changes |
| `bun run build:guide` | embeds the upgrade chapter in the core for direct source imports |
| `bun run setup:types` | opens a local plugin session to generate type declarations for the adapter |
| `bun run shift:sizes [project]` | runs the detailed [context size report](workspace-context.md#context-size) for main. Prints counts and paths without file contents |
| `bun run lint` | runs `bun lint` with type-aware rules and `import/named`. Warnings fail the check |
| `bun run knip` | checks for unused files, dependencies, exports, types and duplicate exports with the [runtime entry points](../knip.json) |
| `bun run check` | runs Knip, checks lint, formatting and import order |
| `bun run build:workspace` | builds the browser assets and Bun bundles for the checkout CLI |
| `bun run fix` | applies lint, import and formatting fixes |
| `bun run types:quick` | checks each TypeScript project incrementally with Bun, including workspace tests |
| `bun run typecheck` | `tsc` over every package: `types:core`, `types:claude-code`, `types:npm`, `types:codex`, `types:workspace` |
| `bun run verify` | checks changes since HEAD. Use `--plan` to see the selection and previous results without running checks |
| `bun run verify --staged` | checks the index, as the commit hook does |
| `bun run verify --full` | completes all source checks, including plugin validation. Set `SHIFT_TEST_BROWSER` and install the test clients first |
| `bun run test:hosts` | runs the [installed client checks](prompt-cache-checks.md#isolated-profiles) with disposable profiles. Requires Linux, Python 3.10+, installed clients and protocol settings |
| `bun run test` | explicitly reruns every test suite and records successful results for subsequent verification |
| `bun run pack:npm /tmp/shift/<new-directory>` | assembles the main npm tarball outside the checkout without registry access |
| `bun run preview` | builds from source and saves a private, versioned [local preview](#installing-for-development) without changing the selected build |
| `bun run preview:select <id>` | verifies a saved build and moves the local marketplace entry to it, leaving installed copies alone |
| `bun scripts/check-packed-npm.ts <pack-output>` | installs the tarball in a temporary profile and checks its hooks, CLI and archive |
| `bun run validate` | `claude plugin validate` of the Claude Code plugin: the hooks module and its state contract |

Edit `workspace/index.html` and the browser sources under `workspace/web/`. Start with the standard `@ui-sdk/core/web.css` theme, use CSS Modules for component layout and share values through `tokens.css`. Keep UI SDK imports inside `web/components/`. To add a language, add the ID to `workspace/options.ts`, copy the English catalog into `web/locales/`, translate its values and register the catalog and language name in `web/i18n.ts`. The workspace tests check matching keys and interpolation fields.

Private Bun workspaces keep core, storage, the stdio host, cases, CLI and browser code in their existing source directories. Publish only product archives. To try the web package with the bundled CLI, set `SHIFT_WEB_ROOT` to the absolute path of `dist/web` and run `bun dist/runtime/workspace/cli.mjs web --no-open` from a checkout with both products built. Use `--project PATH` to select a different project.

For changes to the client or CLI, `bun run build:workspace` produces `workspace/app.js`, `workspace/style.css`, `workspace/project.mjs` and `workspace/cases/case-list.mjs`. Run `./workspace/cli.mjs` to try them. The plugin build also prepares the local catalogs. Packaging builds from source in a fresh staging directory. Files left in `dist/` never enter npm. The [package check](../scripts/package-imports.ts) resolves relative imports in every shipped module during assembly and again after installing the tarball. It checks literal paths, including re-exports and dynamic imports. Keep computed URLs and host entry points in the explicit inventory and exercise them in the installed package.

The [upgrade chapter](upgrade.md#upgrading-an-existing-project) supplies `shift_guide(section="migration")`. Edit the chapter and run `bun run build:guide` before using the changed guide directly from source. Installation, full builds and packaging generate it automatically.

Use `bun run types:quick` while editing. Both type checks [generate declarations](../scripts/css-types.ts) under `workspace/.css-types/` from the CSS Modules exports that Vite resolves. Run either check after changing a class to refresh editor diagnostics. The [script](../scripts/check-types.ts) runs each project with `-p` and stores ignored `*.bun-check.tsbuildinfo` files alongside its configuration. For one project, run `bun check --no-script -i -p core`. Positional configuration paths can produce a successful check with zero source files. The verification plan includes the full type check for code changes.

Run `bun run verify --plan` to see which checks apply. Stage new documents before checking them. The hook formats the staged files first. On a partial commit it checks the index in a temporary linked worktree, with the installed dependencies and host declarations available there.

- For literal edits to the lookup, author or reporting advice in `core/src/texts/user.ts`, check the rendered text and permissions in the tool tests. Changes to the preview test also select that browser file. Check [request prefixes](prompt-cache-checks.md#prompt-cache-checks) when the structure, routing or delivery changes.
- Changes confined to an adapter select its suite. The npm adapters share one suite. Shared storage, common fixtures, protocol changes, build tooling and unknown paths select the full plan. Use `--full` when a change has wider effects than the file list suggests.
- For ordinary documentation, run the documentation checks. The upgrade chapter in `docs/upgrade.md` ships as code. Changes to that page require the full suite.

Development, commit and release share local results under the Git common directory in `shift-checks/`. Linked worktrees can reuse them. An independent clone starts fresh. Each result covers a command, source and test inputs, dependency installation and runtime. The browser executable matters for browser tests. If a command fails, the next run reuses completed checks on matching inputs. Failed, interrupted, skipped and unstarted checks still need to pass. A changed input during verification invalidates all new results from that run. An explicit `bun run test` always runs fresh, and external tarball probes never supply source results.

For example, after the npm suite fails, correcting an assertion in an existing npm test invalidates that suite, lint and build checks, and type checks. Editing an ordinary manual also reruns the documentation checks. Other successful suites can carry over. Use `bun run verify --full --plan` to see which results still apply.

The [planner](../scripts/check-plan.ts) assigns ordinary manuals and standalone test files to their consumers. Keep fixtures shared across suites outside those file groups. When a test or build starts reading a manual as input, declare it shared alongside `docs/upgrade.md`. Shared code, helpers, new paths and removals invalidate the common input snapshot.

When all suites are needed, the workspace and app server suites run alongside a third group that runs the core, archive, plugin and npm suites in sequence. Standalone `test:*` commands prepare their own inputs. Wait for the current checks to finish before replacing `dist/plugin/` with another build.

## Tests

For the [stdio interface](stdio.md) run `bun run test:host`. It rebuilds `dist/runtime` first. The process tests run the assembled host with temporary projects and a private home. The installed package check exercises the published entry point.

Bun runs each test file with a fresh global object and module registry. The multi-file suites use `--isolate` or `--parallel`, which implies it. Tests in the same file still share state. Use `onTestFinished` for per-test cleanup and `afterAll` for shared resources. To check order dependence, run `bun test --isolate --randomize --seed=192 core/test`.

A Git hook can point a temporary project's Git commands at the checkout being committed, even with `git -C`. For tests that use Git directly or through a client, pair `beforeAll(isolateGit)` with `afterAll(cleanup)` from [scratch.ts](../adapters/npm/test/scratch.ts). `isolateWorkspace` and `isolateClients` already include this protection. Keep the hook's environment intact for staging.

The [link check](../scripts/document-links.test.mjs) runs as `bun run test:links`. It checks local Markdown links from the manuals, repository guide, READMEs and changelog against tracked pages and their headings. A change to release metadata invalidates that result independently of the browser tests.

The same command checks contents lists in `AGENTS.md` and tracked Markdown files under `docs/`, plus the implementation map's paths to code and tests. Deleting or moving a file selects this check even if the manuals have not changed. Stage new documentation before running the check. Untracked notes stay out of assertion reports. The standalone `bun run test:workspace` command also runs these checks.

- **Workspace** — Set `SHIFT_TEST_BROWSER` to the path of a local Chromium executable and run `bun run test:workspace` for the CLI, HTTP, Markdown and browser checks. Without that variable the browser cases skip. The [browser tests](../workspace/test/browser/) share a fixture that starts a fresh Chromium process, project, catalog and loopback server for each test. Bun uses local durations in `.workspace-timings.json` to schedule slower files first. This keeps a stalled browser from blocking later cases. The drag test checks that filters and unrelated cards stay mounted through a move and an external edit.
- **Core** — `core/test/*.test.ts` uses the in-memory store in `memory.ts` and records from `data.ts` and `fixtures.ts`. `archive-fixture.ts` stands in for the native archive. Test behavior through the module's interface. The [dependency check](../core/test/dependencies.test.ts) rejects runtime import cycles across shared code, host wiring and storage. The [planner](../scripts/check-plan.ts) selects suites and the [runner](../scripts/verify.ts) tracks reusable results.
- **Claude Code** — `bun run test:claude-code` runs `adapters/claude-code/tests/shift.test.ts` in the built plugin with the fixtures from `core/test/`. The plugin tests and fixtures stay out of the release. The package check runs the same tests against a temporary installation.
- **pi, OMP and opencode** — `adapters/npm/test/` covers all three adapters, the shared file store and native working records. For real files use `scratch()` and `afterAll(cleanup)` from `adapters/npm/test/scratch.ts`. The working record, pi, OMP and opencode fixtures call the assembled archive module in the test process through the JSON interface. They use real SQLite files. Independent queries still run the archive CLI. Set `SHIFT_TEST_TARBALL` to an absolute tarball path to run every request from these fixtures through the packaged CLI.

  The [package test](../adapters/npm/test/package-imports.test.ts) exercises missing transitive imports and references outside the assembled directory.

  The OMP tests simulate terminal, worker and noninteractive launches. For the [terminal probe](adapter-omp.md#oh-my-pi-omp), load the staged package in an isolated TUI with local fixture responses. Test automatic replacement and explicit `wait`, a queued message with an image, an unsent draft, Escape and an independent `/compact`. Compare the requests, branch entries and archive receipts. Expect a stable system prefix until replacement and a fresh block afterward.

- **Codex** — `bun run test:codex` starts an isolated installed CLI with a loopback fixture model. It checks the actual model inputs, native recovery and user-requested waits, user input arriving during a shift and the saved outcome without host text. Direct session tests use the same [staged archive module](../adapters/codex/test/history.ts) as the bridge tests. Installed hooks run in separate processes. The wait tests check a fresh waiting ID and match each display command to its own completed turn before submitting the next input. The resume test exercises both Main and Sub. It restarts the App Server each turn, reopens the same thread by ID and compares the saved input prefix, instructions, tools and cache key. Sub also checks a real compaction and a subsequent resume, including private markers across all seven requests. On Linux the main test also checks that a direct `codex exec` receives no Shift tools, doctrine or letter. A [test-only process](../adapters/codex/test/owned-server.ts) watches the runner’s pipe and closes its own socket server if the runner exits. The integration cases skip when the CLI is absent. Set `SHIFT_TEST_TARBALL` to an absolute path to exercise its installed manifest, hooks and MCP code.

## Installing for development

### Local previews

Run `bun run preview` while developing. It builds and packs the working tree under `${XDG_STATE_HOME:-$HOME/.local/state}/shift/previews/builds/<id>/`. The ID comes from the tarball, so edits between commits get distinct builds and identical packages reuse the same directory. Only the extracted plugin's local manifest gets a preview version. Keep the snapshots and the installed plugin cache untouched. Editing even a web asset in an installed bundle changes the fingerprint checked before running hooks.

For a CLI-only update, run `npm install -g "<printed path to candidate.tgz>"`. This replaces the global `sft` separately. A running web server keeps its loaded code until restarted.

To change the plugin, close sessions using the test profile first. Run `bun run preview:select <id>` and use the printed marketplace directory in that profile. Register the directory once with `codex plugin marketplace add "<directory>"`. If the profile already points `shift-preview` at another directory, remove that marketplace registration before adding this one. Then run `codex plugin add shift@shift-preview`, restart the host and review the changed hooks. To roll back, select the earlier ID and repeat the install.

Use an isolated `CODEX_HOME` for testing. Installation enables the preview throughout that profile and can remove its previous cached version. For a project-only preview, keep it disabled in the user configuration and enable it in the trusted project's configuration with the public copy disabled there. Building and selecting never write host settings or hook approvals.

### Other development installs

For local marketplace installs, run `bun run build` and register the absolute path to `dist/`. The repository root now resolves the published package. Switch any old local registration to `dist/` before testing checkout changes. Rebuild and refresh the local installation after edits.

- Codex from source requires Bun and Codex CLI. In the target project, run `bun /path/to/shift/adapters/codex/index.ts`. Inside this repository, `bun run shift:codex` does the same. For a JSON-RPC client, pass `--stdio` as the first argument and negotiate the experimental API. For the local plugin, run `codex plugin marketplace add "$PWD/dist"` and `codex plugin add shift@shift` in a test profile.

- Claude Code from the catalog: `claude plugin marketplace add iiiokojiadbi/agent-plugins`, then `claude plugin install shift@iiiokojiadbi`.
- Claude Code local build: `claude plugin marketplace add "$PWD/dist"` and `claude plugin install shift@shift`. Keep only one copy enabled.
- pi from npm: `pi install npm:@iiiokojiadbi/shift`.
- pi in place: `pi -e ./adapters/npm` for one run, or `pi install ./adapters/npm`. Not beside the npm package: the tools conflict.
- opencode from npm: `opencode plugin add @iiiokojiadbi/shift` (it writes `plugins` in `~/.config/opencode/opencode.json`).
- opencode in place: link `adapters/npm` into `~/.config/opencode/plugins/` or a project's `.opencode/plugins/`; a folder loads its `server.ts`. Not beside the npm entry. The main tarball from `bun run pack:npm` loads as `"file:<path>.tgz"` in `plugins`; `plugin add` takes only the registry or git.

## Release

The maintainer keeps the release procedure in the private **Releases** skill. A fresh clone includes the [catalog design](architecture.md#marketplace-catalogs) and the [release checks](../scripts/release-npm.ts). It does not include private skills. Obtain the procedure and publication approval from the maintainer before publishing.

When temporarily disabling code, put `// TEMP-DISABLED(short-key): reason` on its own line next to the switch, or use `/* TEMP-DISABLED(short-key): reason */` in CSS. Use the same key in the title of an open case. Record the location, why the code is off, when to reconsider it and how to verify the change. Keep private case IDs out of source. Remove the marker and record the outcome when restoring or deleting the code. Keep experiments outside `main` on their cases with results and return conditions. Document ordinary opt-in settings without markers.

Find markers with `rg '^\s*/[/*]\s*TEMP-DISABLED\('`. After the checks, `bun run release:npm` reports matching JavaScript, TypeScript and CSS comments in the staged tree or release commit. A dry run searches the working tree, including new files Git does not ignore. Review each key against its case. This reminder does not access the board, block a release or require another confirmation.

For an approved release, stage the complete change and run `bun run release:npm --publish --staged` in a terminal. This completes the full plan. Only a synchronized version bump in the three manifests and changelog edits can reuse test results across different release metadata. The exact manifests still go through the build and validation. A previous source check never replaces the installed archive check or the final digest comparison. At the first pause, commit and push from another terminal with the usual hooks. Enter `ready` after the push. The script compares the committed tree with the checked index and requires the commit at the tip of `origin/main`.

At the second pause, verify the printed tarball on the target hosts. Keep a copy for comparison with the registry download. Enter its SHA-256 only after the probes pass. The script checks the commit and the package bytes again before publishing. A failed check stops publication. After upload, verify delivery and start the updated clients. Repeat functional tests only for a new candidate or to investigate a failure.

For a standalone dry run, use `bun run release:npm`. It runs its own checks and discards the package. It is optional before the staged workflow.
