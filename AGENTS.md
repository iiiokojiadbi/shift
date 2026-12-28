# Shift repository guide

- Product rules
- Documentation
- Where changes go
- Checks and releases

Shift helps agents reuse what they learn about a project. Check the map before investigating. As you work, maintain the annotations, procedures and explanations another agent could use. Read-only helpers report findings to the main chat. Only the main chat keeps the next step in its working letter.

Agents handle routine upkeep. The [local workspace](docs/workspace.md) is optional. Its case board uses a separate SQLite database. See [how Shift works](docs/concept.md) and the [installation overview](README.md#install).

## Product rules

- Teach agents how to use Shift through the [built-in instructions](core/src/texts/terms.ts). Test them in a project without local terms or decisions. Keep the user's project vocabulary and rules in their own records.
- Leave authentication, subscriptions and model requests to the host. Never proxy those requests or collect credentials. Use supported host interfaces and test each affected host without modifying it.
- Target interactive terminals. Disable Shift for a launch only on positive evidence of a noninteractive mode. Preserve the [documented exceptions](docs/adapters.md#slots), including the shared service that supports all launch modes. Keep the input field free for the user. Show results, errors and brief hints in the conversation. Keep slow record checks off the path to the next turn.
- Preserve the [support levels](README.md#support-levels). In Full the host owns routine history replacement and continuation. Full + Exp adds a user-requested `after="wait"`. Where the adapter supports `after="continue"`, main can choose it between stages without a reminder. Keep OMP wait-only. Never start an automatic turn on uncertain replacement. Where this requires a shared App Server, keep Full without a matching thread and explain how to enable explicit shifts.
- Apply [role limits](docs/workflow.md#client-profiles) only to Shift. In `auto`, grant shared edits only to a standalone worker verified by Herdr or by a configured worker name at launch. Require Herdr when a launch name cannot distinguish a worker from a built-in task. Recheck access on resume. Keep native children and explicit `sub` sessions read-only.
- Limit worker edits to shared knowledge, the project glossary and editable mapped documents. Reserve the board and user decisions for main to edit. Deliver letters, history and shift reminders only to main.
- Keep shifts and their records usable without the case database, CLI or web workspace. Preserve case IDs through renaming, status changes, archiving and migration so existing links keep working.

## Documentation

Before changing shared behavior, follow the [implementation map](docs/change-map.md#where-a-change-goes) across the affected tools, CLI and web views. Check each consumer and add any new one to the map. Update the document that owns a changed interface, workflow, design decision or release procedure in the same commit. Read the implementation when guidance is stale. Keep durable facts, reasons and traps in one place and link to them. Use Git and retained shifts for work history.

Keep the documentation usable in a fresh clone. Give pages descriptive headings and link related pages. Keep plain contents lists in sync with `##` and nested `###` headings. Leave out service markers. Check links to renamed sections. Use the table below and search the checkout for filename references when Shift is unavailable.

With [Shadow Docs](docs/shadow-docs.md#settings), map only `docs/`. The host supplies this guide separately. Pass changed paths together to `docs_mentioning`. Keep navigation hints private. After editing a mapped page, check pending hints in `shift_record` with `inspect` or directly in `prepare`. Follow the [hint workflow](docs/document-hints.md#private-hints-and-virtual-sections): prepare known targets together, including nested headings, or the whole file for a description. Check prior wording and the current source. Keep useful search terms and add missing ones. Read-only helpers report gaps to the main session.

| Working on | Read |
|---|---|
| The shift loop and agent-facing language | [Concept](docs/concept.md) |
| Records, settings, file placement and upgrades | [Records](docs/records.md), [Upgrades](docs/upgrade.md), [Shadow Docs](docs/shadow-docs.md) |
| Task and shift storage boundaries and acceptance cases | [Storage checks](docs/workspace.md) |
| Adding a client or extending a launch mode | [Host adapter checklist](docs/adding-a-host.md), including the search for the active session's automatic compaction threshold |
| Context measurement, thresholds and reminders | [Hints](docs/hints.md) |
| Shared modules, interfaces and ownership | [Architecture](docs/architecture.md), [Core modules](docs/core-modules.md) |
| Host-specific wiring, delivery and restart behavior | [Adapters](docs/adapters.md) |
| Build, tests and development installs | [Development](docs/development.md) |
| Release preparation, changelog, publishing and catalogs | The **Releases** runbook in Shift and [Marketplace catalogs](docs/architecture.md#marketplace-catalogs) |
| Design evidence and superseded proposals | [Research](docs/research.md) and [archive](docs/archive/) |

This project keeps internal Markdown and saved shifts in `.shift/history.db` and reusable agent lessons in local knowledge. The user decisions in `decisions` identify the project's task tracker. Keep `.shift/` out of Git.

## Where changes go

| Path | Responsibility |
|---|---|
| `core/src/` | Shared TypeScript behavior, storage ports and all agent-facing text in `texts/` |
| `core/test/` | Shared tests and the fixtures used by adapter tests |
| `adapters/codex/` | Marketplace plugin, hooks, MCP server and protocol tests |
| `adapters/claude-code/` | Plugin wiring, state contract and adapter tests |
| `adapters/npm/` | pi, OMP and opencode entry points, the shared file store, and the shared npm runtime loader |
| `storage/` | Bun and SQLite storage for working records, saved shifts, annotations, backup and restore |
| `workspace/` | Case board, project catalog, local server and CLI |
| `scripts/` | Plugin assembly, runtime builds, packaging and release checks |

- Mark temporarily disabled code with `TEMP-DISABLED` and keep the [return condition](docs/development.md#release) on its case. Do not mark normal settings or experiments absent from the code.
- Put behavior shared by adapters in the core over a port. Keep host wiring, state placement, measurement, the host call and delivery in the adapter.
- A flow takes the loaded `Project`. Load it once per hook or tool call using the adapter's project helper.
- Edit shared logic in `core/src/`, storage code in `storage/` and workspace files in `workspace/`. Run `bun run build` to prepare `dist/plugin/` and its local catalogs. Keep generated files out of Git. The [upgrade chapter](docs/upgrade.md#upgrading-an-existing-project) supplies the bundled guide.
- Write code, repository docs, prompts, tools and internal Shift records in English, except for owner decisions, which follow the owner's language rule. Follow the owner's language choice for task tracker entries. Use “shift” in model-facing instructions and interpolate limits from the constants the validation uses.

## Checks and releases

- Keep delivered text fixed within a history. Append a notice when a record changes. For a change to request structure, role selection, tool schemas or delivery, run the [prompt cache checks](docs/prompt-cache-checks.md#prompt-cache-checks) on every affected host and role. Include tool definitions, hooks and history restoration. Report what stayed fixed and what changed in the outgoing requests. Resolve any unexplained change to the existing prefix before merging.
- Stage the intended files and use [the verification plan](docs/development.md#commands) with `bun run verify --staged`. The commit hook and release reuse completed checks. For wording alone check the rendered rules and role access. For shared or uncertain changes use `bun run verify --full`. Fix lint findings at their source.
- Put temporary files and reviewer probes under `/tmp/shift/`. Tests clean up their own files.
- Include the `Co-authored-by: Codex <noreply@openai.com>` trailer in commits.
- Before every release, find the **Releases** runbook in the Shift map, read it with `shift_read` and open its linked experience. If the private record is missing, obtain the procedure from the owner before publishing.
