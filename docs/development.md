---
description: Working on the repo: tooling, the commands and what each checks, the generated core copies, tests, installing for development, and the release procedure step by step. Before a commit or a release.
---

# shift: development

<!-- toc -->
- Tooling
- Commands
- Tests
- Installing for development
- Release
  - Publish the npm release
  - Marketplace catalogs
<!-- /toc -->

## Tooling

Bun runs everything; `bun install` also installs the git hooks (lefthook). Biome lints and formats; its findings are fixed, never silenced. TypeScript is checked per package: the core, the core's tests, the Claude Code plugin, the shared Node adapter and its tests, and the Codex adapter.

## Commands

| Command | What it does |
|---|---|
| `bun run sync-core` | embeds the upgrade guide, copies `core/src/` into the Claude Code and npm packages, and copies `data.ts` and `archive-fixture.ts` into the Claude Code tests. `--check` reads the working tree. `--staged` checks the Git index |
| `bun run shift:sizes [project]` | counts session and continuation text with o200k_base locally and lists the last three saved letters separately. Reports paths and token counts only |
| `bun run check` | checks generated core copies, the bundled Codex runtime and Biome |
| `bun run build:codex` | builds `adapters/codex/plugin/runtime.js` from the Codex adapter, shared store and core |
| `bun run fix` | biome with fixes |
| `bun run typecheck` | `tsc` over every package: `types:core`, `types:claude-code`, `types:npm`, `types:codex` |
| `bun run test` | native runtime race tests (`test:beads`), core tests (`test:core`), and the npm, Claude Code and Codex adapter suites (`test:npm`, `test:claude-code`, `test:codex`) |
| `bun run pack:npm /tmp/shift/<new-directory>` | assembles the main npm tarball and five platform tarballs outside the checkout without registry access |
| `bun scripts/check-packed-npm.ts <pack-output>` | verifies all six tarballs and tests native installation from an isolated authenticated registry through the installed bootstrap |
| `bun run validate` | `claude plugin validate` of the Claude Code plugin: the hooks module and its state contract |

For the [storage acceptance checks](beads-roadmap.md#acceptance-checks), download the target archive from the [Beads 1.3.4 release](https://github.com/gastownhall/beads/releases/tag/v1.3.4). On a POSIX build host, run `bun run beads:stage <release-archive> <output-root>`. It checks the pinned SHA-256, unpacks the full release with tar or unzip, and prints the executable path under `<output-root>/1.3.4/<platform_arch>/`. A retry verifies and reuses matching contents.

Run `bun run beads:check <staged-bd>` on a compatible POSIX host. It starts independent writers against an embedded database in a disposable Git project, reopens it and checks that the neighboring tracker retains its original issue. When the native code or Beads release changes, run `bun run beads:bundle <assets-directory>` with Go installed. Supply the pinned archives for Linux and macOS (amd64 and arm64) and Windows amd64. Commit both checkout vendor directories when the binaries change. The launcher embeds the complete compressed upstream release. The build also writes development aliases under `beads-packages/<target>/`. The npm pack step copies the checked vendor executables into newly versioned platform tarballs. An unchanged runtime needs no rebuild for a version bump. Each variant uses the name `@iiiokojiadbi/shift` and a version such as `0.43.0-linux-x64`.

The installed launcher extracts into the user's cache and verifies the executable on first use and reuse. Task operations run with a private profile and embedded database below `.shift/beads/`; a redirected private workspace is refused. The Linux amd64 artifact requires glibc 2.34. On Windows the database needs a local filesystem that supports file locks. Check a POSIX npm install with `bun scripts/check-installed-beads.ts <installed-shift-package>`. This exercises real task writes, transfer of both databases, retained letters, wait recovery, and isolation from unrelated project files. For native storage changes, `bun run test:beads` runs the Go race tests in a disposable build directory. `shift_setup(section="runtime")` checks only the installed executable version.

The unified npm package stores the exact tarball integrity and executable SHA-256 for all five targets. On a cache miss it checks for an already installed matching npm alias on disk. When neither is usable, it runs npm in a neutral temporary directory with a lockfile that pins the version and integrity. This uses npm's user and global registry, proxy, certificate, authentication and offline settings. Project `.npmrc` files are outside that installation. The installer verifies the executable before publishing it into the cache. Concurrent processes share installation of the same runtime on filesystems with hard links. On other filesystems they can download in parallel and publish only a verified executable through atomic rename. A retry reclaims an installer whose process exited or whose lease expired. Cached verification uses file identity, size, mode and timestamps and rehashes a changed executable.

The launcher cache lives in `shift/runtime` under the user's OS cache directory or at the path set by `SHIFT_RUNTIME_CACHE`. Each entry includes the exact platform version and digest. The launcher handles the embedded Beads cache separately. With an installed runtime or a verified cache entry, the plugin uses no registry. An optional dependency may be fetched by the package manager during npm installation.

`bun run sync-core` also embeds the [project upgrade instructions](records.md#upgrading-an-existing-project) in `shift_guide(section="migration")`. Update that chapter with changes to upgrade behavior, sync it and rebuild the Codex runtime. The copy checks cover the Markdown source and the generated text.

The pre-commit hook runs, by the files staged, the same scripts per package — a command is written once, in `package.json`: the copy check against the index (`sync-core --staged`: a source staged without its copies fails), biome (it stages its own fixes), the core's types and tests, the plugin's validation, types and tests, the npm package's types and tests. Each job prints one line when it passes and its whole output when it fails.

## Tests

- **Core** — `core/test/*.test.ts` uses the in-memory store in `memory.ts` and records from `data.ts` and `fixtures.ts`. `archive-fixture.ts` stands in for the native archive. Test behavior through the module's interface.
- **Claude Code** — `adapters/claude-code/tests/shift.test.ts`, the wiring only, over `tests/data.ts` — GENERATED from `core/test/data.ts`, never edit. `stubSession` fakes `$.fs`, `$.process`, the session and the UI over a map; `on('session.id')` may be registered once per test, so a test that changes the session passes it as the last argument.
- **pi and opencode** — `adapters/npm/test/` covers both adapters, the shared file store and native working records. For real files use `scratch()` and `afterAll(cleanup)` from `adapters/npm/test/scratch.ts`.

- **Codex** — `bun run test:codex` starts an isolated installed CLI with a loopback fixture model. It checks the actual model inputs, the wait and continue transitions, owner input arriving during a shift and the stored digest. The resume test starts separate CLI processes and compares the saved input prefix, instructions, tools and cache key across both reattachments. The integration cases skip when the CLI is absent.

## Installing for development

- Codex from this checkout requires Bun and Codex CLI. In the project to work on, run `bun /path/to/shift/adapters/codex/index.ts`. Inside this repository, `bun run shift:codex` does the same. For a JSON-RPC client, pass `--stdio` as the first argument and negotiate the experimental API. To install the marketplace plugin from this checkout, first build the native bundle for the current platform and run `bun run build:codex`. Then use `codex plugin marketplace add .` and `codex plugin add shift@shift`.

For the source launcher, build the current platform in this checkout and link its runtime under the matching alias before using database-backed records, shift history or the project-local task command. All three use the native executable. Only task commands open the Beads workspace. For example, on Linux x64:

```sh
bun run beads:bundle /path/to/release-assets linux_amd64
mkdir -p adapters/npm/node_modules/@iiiokojiadbi
ln -s "$(pwd)/beads-packages/linux_amd64" adapters/npm/node_modules/@iiiokojiadbi/shift-runtime-linux-x64
```

The link can stay in place across rebuilds. Use the corresponding bundle and npm platform name on other systems. Published npm installs resolve this dependency automatically.

- Claude Code from the catalog: `claude plugin marketplace add iiiokojiadbi/claude-plugins`, then `claude plugin install shift@iiiokojiadbi`.
- Claude Code in place: `claude plugin marketplace add <path to this repo>` and `claude plugin install shift@shift`; edits apply on `/reload-plugins`. Do not have both installed at once.
- pi from npm: `pi install npm:@iiiokojiadbi/shift`.
- pi in place: `pi -e ./adapters/npm` for one run, or `pi install ./adapters/npm`. Not beside the npm package: the tools conflict.
- opencode from npm: `opencode plugin add @iiiokojiadbi/shift` (it writes `plugins` in `~/.config/opencode/opencode.json`).
- opencode in place: link `adapters/npm` into `~/.config/opencode/plugins/` or a project's `.opencode/plugins/`; a folder loads its `server.ts`. Not beside the npm entry. The main tarball from `bun run pack:npm` loads as `"file:<path>.tgz"` in `plugins`; `plugin add` takes only the registry or git.

## Release

The two checkout manifests and `adapters/npm/package.json` share a version. Update all three and the pinned aliases together, add a changelog entry and run `bun run build:codex`. The root source-marketplace indexes continue to serve historical and development installs.

### Publish the npm release

1. From a clean release commit on `origin/main`, run `bun run release:npm`. The dry run executes the repository checks, stages and verifies all six tarballs, then checks the registry. `bun run pack:npm /tmp/shift/<new-directory>` only prepares local artifacts and also works with uncommitted changes for review. The package stores the checkout's `gitHead` explicitly because staging takes place outside Git. Publish only the artifacts rebuilt and checked from the clean release commit.
2. Verify the main tarball in isolated profiles of all four hosts. The root includes both host manifests. Claude Code uses `hooks/` and Codex uses `codex/hooks/` and `codex/skills/`. pi and opencode keep their package entry points.
3. With the owner's word, run `bun run release:npm --publish`. Pass `--otp <code>` when npm asks for it. The gate verifies the commit and tag, uploads missing platform versions under their platform tags, and checks their registry integrity and `gitHead` before publishing the main tarball under `latest`. On a retry it validates existing artifacts against the same release commit. It tags the verified release `shift-npm--v<version>`. If the registry has not finished processing an upload, verify visibility before retrying.
4. Use the matching changelog entry for the GitHub release. The public catalogs follow npm `latest` across releases. The old source refs remain available for older installs.
5. Update isolated installs first, then tell users to restart. For pi use `pi update npm:@iiiokojiadbi/shift`. For opencode use `opencode plugin update`; it loads the new generation at server restart. If the registry is still processing, `opencode plugin check` shows when the new release is visible.

### Marketplace catalogs

The separate `iiiokojiadbi/claude-plugins` repository serves both catalogs. It contains only catalog data. Codex clones repository refs during marketplace add, so an orphan branch in the Shift repository would still expose the repository's large source history. Keep the Codex catalog at `.agents/plugins/marketplace.json` in the separate repository with `name` set to `shift`. Keep the Claude Code catalog at `.claude-plugin/marketplace.json` with its existing `iiiokojiadbi` name and owner. In each catalog, use this entry source for `shift`:

```json
{
  "source": "npm",
  "package": "@iiiokojiadbi/shift"
}
```

Omit a version so the host follows `latest`. Change the public catalog entries after the first unified release has passed isolated verification. Subsequent releases require no catalog change. The [installation instructions](../README.md#codex) cover the one-time Codex source migration and the project task launcher refresh. For Claude Code, refresh the marketplace and plugin, then restart.
