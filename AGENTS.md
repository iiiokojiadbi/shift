---
description: Where to find Shift's design and release procedures, where code belongs, and which checks to run for every change.
---

# Shift repository guide

<!-- toc -->
- Documentation
- Where changes go
- Checks and releases
<!-- /toc -->

Shift lets the main project agent continue from its own records and letter after starting a fresh stretch. The optional case board has its own SQLite database. Start with the [work loop](docs/concept.md) for product behavior and the [README](README.md) for installation.

## Documentation
<!-- shift:summary Find the document to update when a project interface or workflow changes. -->

Update the document that owns a changed interface, workflow, design decision or release procedure in the same commit. Read the implementation when guidance is stale. Keep durable facts, reasons and traps in one place and link to them. Use Git and retained shifts for work history.

Keep the documentation usable in a fresh clone. Give pages descriptive headings and link related pages. Keep the list between `<!-- toc -->` and `<!-- /toc -->` in sync with `##` and nested `###` headings. Check links to renamed sections. Use the table below and search the checkout for filename references when Shift is unavailable.

With [Shadow Docs](docs/records.md#settings), map only `docs/`. The host supplies this guide separately. Pass changed paths together to `docs_mentioning`. After editing a mapped page, use `shift_record` with `inspect` and `annotate` to refresh private descriptions and useful hints against the final text. Read-only helpers report gaps to the main session. Keep existing frontmatter and `shift:summary` comments for rollback. Maintain new hints only in Shadow Docs. Before returning to Managed, review the in-file hints against the current pages. Switching settings leaves private edits in the local archive.

| Working on | Read |
|---|---|
| The shift loop and agent-facing language | [Concept](docs/concept.md) |
| Records, settings, file placement and upgrades | [Records](docs/records.md) |
| Task and shift storage boundaries and acceptance cases | [Storage checks](docs/workspace.md) |
| Context measurement, thresholds and reminders | [Hints](docs/hints.md) |
| Shared modules, interfaces and ownership | [Architecture](docs/architecture.md) |
| Host-specific wiring, delivery and restart behavior | [Adapters](docs/adapters.md) |
| Build, tests and development installs | [Development](docs/development.md) |
| Release preparation, changelog, publishing and catalogs | The **Releases** runbook in Shift and [Marketplace catalogs](docs/architecture.md#marketplace-catalogs) |
| Design evidence and superseded proposals | [Research](docs/research.md) and [archive](docs/archive/) |

This project keeps internal Markdown and saved shifts in `.shift/history.db` and reusable agent lessons in local knowledge. The private map in `.shift/SHIFT.md` identifies the project's task tracker. Keep `.shift/` out of Git.

## Where changes go
<!-- shift:summary Locate the shared logic, host wiring, native runtime or packaging code for a change. -->

| Path | Responsibility |
|---|---|
| `core/src/` | Shared TypeScript behavior, storage ports and all agent-facing text in `texts/` |
| `core/test/` | Shared tests and the fixtures used by adapter tests |
| `adapters/codex/` | Marketplace plugin, hooks, MCP server and protocol tests |
| `adapters/claude-code/` | Plugin wiring, state contract and adapter tests |
| `adapters/npm/` | pi, OMP and opencode entry points, the shared file store, and the shared npm runtime loader |
| `runtime/archive/` | Bun SQLite record archive and offline bbolt and LMDB conversion |
| `workspace/` | Case board, project catalog, local server and CLI |
| `scripts/` | Plugin assembly, runtime builds, packaging and release checks |

- Put behavior shared by adapters in the core over a port. Keep host wiring, state placement, measurement, the host call and delivery in the adapter.
- A flow takes the loaded `Project`. Load it once per hook or tool call using the adapter's project helper.
- Edit shared logic in `core/src/`, archive code in `runtime/archive/` and workspace files in `workspace/`. Run `bun run build` to prepare `dist/plugin/` and its local catalogs. Keep generated files out of Git. The [upgrade chapter](docs/records.md#upgrading-an-existing-project) supplies the bundled guide.
- Write code, repository docs, prompts, tools and internal Shift records in English, except for owner decisions, which follow the owner's language rule. Follow the owner's language choice for task tracker entries. Use “shift” in model-facing instructions and interpolate limits from the constants the validation uses.

## Checks and releases
<!-- shift:summary Run the required checks before committing and follow the release guide for publication. -->

- Run `bun run check`, `bun run typecheck` and `bun run test` before committing. Run `bun run validate` when `adapters/claude-code/` changes. Fix lint findings at their source.
- Put temporary files and reviewer probes under `/tmp/shift/`. Tests clean up their own files.
- Include the `Co-authored-by: Codex <noreply@openai.com>` trailer in commits.
- Before every release, find the **Releases** runbook in the Shift map, read it with `shift_read` and open its linked experience. If the private record is missing, obtain the procedure from the owner before publishing.
