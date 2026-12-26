# Project upgrades and backups

- Private memory versions
- Upgrading an existing project
  - Review the project first
  - Upgrade the archive
  - Update the installed plugin
  - Verify and continue
- Move from Managed to Shadow Docs

For a new project, use [Starting a project](records.md#starting-a-project). For an existing project, check the [upgrade path](install.md#upgrade-an-existing-project) before installing a new client.

## Private memory versions

Versions are off by default. In a project with internal SQLite records, run `sft backup enable` to create a private local Git repository outside the project. Run `sft backup status` for its path, project branch, queue and last successful commit. Local history alone cannot recover a lost disk.

- The repository contains internal Markdown, knowledge links, cases (including archived cases), ideas, counters and project settings. Review the project TOML files before connecting a remote. Comments are included. Never put credentials in them.
- Private backups include [shared marks](annotations.md#shared-annotations) and their creation receipts, Shadow Docs annotations, their version checks, selective startup choices, the short address registry and [source bindings](source-checks.md#check-knowledge-against-project-sources). A restored tree must verify its own passages.
- Keep project documents in project Git or another backup. Private history includes the glossary and decisions. It omits context logs, draft checkouts, pending deliveries, caches, global preferences and Git credentials.
- At first enablement, `--history` includes retained completed shifts. Without `--letters` their letter and first-paragraph description are omitted. `--letters` includes working letters and any letters in the selected history. Rotation or deletion from Shift leaves previous commits readable. `sft backup disable` stops scheduling and preserves local history. Re-enable with the original options and explicitly reconnect the remote if needed.

Each database queues its own changes with the transaction. Commits preserve order within each database. There is no cross-database transaction. A local publisher runs after edits and reconciles project settings during sync. Only the latest state is guaranteed after a queue reaches 512 transactions or about 8 MiB per database. Later writes advance a gap marker until a full snapshot catches up. A failed push leaves commits local. New activity can retry an interrupted backup. The main agent receives a short warning for a local failure, a queue overflow or a push delayed by 15 minutes. Inspect `shift_setup(section="backup")` or `sft backup status` and retry with `sft backup sync`. Get user approval before changing the destination or rewriting history.

To keep an off-machine copy, first verify who can read the destination. With explicit user approval use `sft backup remote PRIVATE-REPO` with a private GitHub HTTPS URL without credentials or an absolute path to a trusted Git repository. Run `sft backup sync` to send local history. Future writes can push automatically. Each project uses a separate `shift/<id>` branch with its own root commit. A shared repository grants readers access to all branches. Git will refuse a conflicting push.

Use `sft backup log` and `sft backup diff COMMIT` to choose a version. To bring one existing record back, read it with `sft backup read board` and run `sft backup revert COMMIT board --revision REV`. A conflict requires rereading the current text and reconsidering the change. The old text becomes a new revision.

To recover a project, use a trusted bare repository or a fresh bare clone of the remote. Run `sft backup restore BARE-REPO TARGET` for the local tip, or append a commit ID or the project branch from status. A shared repository requires an explicit selection. TARGET must have no `.shift`. Shift rebuilds and reopens the databases, compares their logical data with the selected tree and publishes the verified directory. Check the restored board, links, cases and settings. Backups stay disabled and old deliveries stay inactive. Keep the original repository until recovery is verified.

## Upgrading an existing project

### Review the project first

Before upgrading, inspect the project with the previous working version. Check the board, the original request, any waiting letter and the read-only inventory in `shift_setup(section="migration")`.

Stop competing writers and verify an independent private backup of the project, including settings, configured files, loose records and the entire archive. Keep it outside the project. If a source is unreadable, two versions conflict or a change needs a user decision, preserve both and resolve the blocker first. Continue the safe steps you can verify. Neither this report nor the notice authorizes deleting originals or changing project policy.

Record the exact document selection, exclusions and both startup maps before switching versions. Keep an empty source list empty. If the old client still maintains document markup, finish the [document conversion](#move-from-managed-to-shadow-docs) first.

When migrating knowledge, verify the conclusions and examples against their sources. A `match` only compares selected evidence with the saved state. If a rule holds but its example is false, correct the example before confirming the section. Without permission, pass on the exact contradiction, evidence and remaining valid rule in a visible note or existing case. Leave the mixed section unconfirmed. Verify independent sections separately. A narrower reason cannot narrow a section, and saving replaces its entire source list.

### Upgrade the archive

Shift opens SQLite stores only. Keep each store in its current location. A directory containing `data.mdb` can already hold SQLite, including on Windows. Check settings separately.

For an older bbolt or LMDB project, stop all clients, the workspace server and the backup publisher. Back up the complete project, including private records and any Git backup state, and the catalog under `SHIFT_WORKSPACE_HOME` (default `$XDG_STATE_HOME/shift/workspace` or `~/.local/state/shift/workspace`). Use independent copies without hard links.

Before installing the new clients, use the **0.63.0 CLI** and its [conversion instructions](https://github.com/iiiokojiadbi/shift/blob/shift-npm--v0.63.0/docs/records.md#upgrade-the-archive), including the Windows procedure if applicable. Run `sft migrate --project PATH --json` with that version for each project and profile. Check for `verified: true` and verify the catalog, records and waiting letters. The current CLI no longer provides this command.

If conversion was interrupted, keep the originals, backups and journals in place and resume with 0.63.0. If verification fails or the format is unknown, stop and investigate before upgrading. For rollback before new writes, restore the matching backup and clients together. After further edits, preserve both versions and reconcile the changes first.

### Update the installed plugin

If you plan to switch from Managed or finish a partial import, use the [0.86.0 conversion procedure](https://github.com/iiiokojiadbi/shift/blob/shift--v0.86.0/docs/records.md#move-from-managed-to-shadow-docs) before updating. Skip this step if the project already uses Shadow Docs and the conversion is complete.

**Use 0.86.0 first.** While the original project is still readable, run `shift_setup(section="migration")`, check both startup maps and finish outstanding drafts, deliveries and backup queues. Check `sft backup status`. Stop all writers, including the backup publisher. Keep an independent, verified snapshot of the complete project, private files, archive and backup configuration. Keep the matching clients available. Use 0.86.0 to restore earlier Git backups. Git alone omits pending deliveries and may omit letters.

**Rehearse on a separate copy.** Use a fresh directory and local backup storage. For a registered project, set aside only the **copy's** `.shift/backup-id` outside the copy before preview. Leave the original marker, its Git repository and configuration intact. A marker without a matching registration at this physical path stops the transition. Never connect the rehearsal to the original remote. When upgrading at the original path, keep the registration and verify it with the original account and state directory. Repeat both previews and the export at that path. Revisions from the rehearsal belong to the copy.

**Use the target source checkout for the following commands.** Run them with Bun and absolute paths. Store the plan, revisions and output files in a private directory outside the project. Keep the original database installed through both previews. The [offline exporter](../scripts/transition-knowledge.mjs) and [previous-format reader](../scripts/transition-records.mjs) are separate from the plugin. Every previous archive needs an export, including projects without knowledge.

```sh
bun scripts/transition-knowledge.mjs preview PROJECT
bun scripts/transition-knowledge.mjs preview PROJECT PLAN.json
bun scripts/transition-knowledge.mjs export PROJECT PLAN.json K NEW_FILE
```

The first preview lists proposed moves and items needing review. A plan is a private JSON object keyed by old record file, for example `{"knowledge/runbook.md":{"name":"runbook:build"}}`. Use `-` instead of `PLAN.json` for automatic selections. Choose a distinct subject for each bare name or collision. Straightforward `traps` entries become experience with `**Why.**` in place of `**Cause.**`. For `lessons`, `facts` or ambiguous entries, verify the advice and supply the complete reviewed Markdown in `text` alongside `name`. Preserve headings and their order. For a missing record, supply only a new unused name. The move marked `missing: true` keeps the record missing and updates its references.

- Check `imported` for file sources, `absent` for a default glossary that was never created and `unsettled` for incomplete deliveries. Resolve conflicts with inactive records, private paths and aliases before exporting. Compare external decisions and glossary with stored copies. The original files stay in place. Review their access in project Git separately.
- If `sharedLetter` is true, review the old common letter privately. Preserve it in the original snapshot. To leave it out of the working records, add `"letter.md":{"keep":"backup"}` to the plan. Otherwise stop here. Move any useful instructions to the appropriate record separately. Existing private letters and historical snapshots retain their contents.
- Save `revision` from the approved plan preview as `K`. Use it for the export and settings preview. Save the export command’s `digest` as `D` alongside `K`. Keep these values separate from the database. Do not calculate a replacement digest from a later copy. Review the resulting `NEW_FILE` and compare the actual replacement texts with the approved plan. Check the board, rules, terms, private letters, links, annotations, addresses and source checks. Edited claims and a different checkout may need review.

To compare one replacement in `NEW_FILE` with the plan before installation, run this example from the target source checkout. Substitute the export path and record name.

```sh
NEW_FILE="/absolute/path/to/approved.db" bun --no-install -e '
import { archiveCall } from "./storage/archive.mjs"
const records = await archiveCall(process.env.NEW_FILE, { action: "working-list" })
const item = records["experience:release"]
if (!item) throw Error("Record missing from export")
process.stdout.write(item.text)
'
```

This prints only the selected text. Verify private letters, links and source bindings separately on the rehearsal copy.

**With the original archive still in place**, select the exact verified file. The [settings preview](../scripts/transition-settings.ts) checks its origin, approved plan revision and digest from export. Save the returned `revision` as `S`. It includes a fingerprint of the selected closed database.

```sh
bun scripts/transition-settings.ts preview PROJECT NEW_FILE K D
```

Install a copy of that file at the original database location (`.shift/history.db` or `.shift/history.db/data.mdb`). Keep the original separately. A file-only project can use `.shift/history.db`. Choose a new private file `BACKUP` outside the project for the previous TOML. Apply with the saved `S`.

```sh
bun scripts/transition-settings.ts apply PROJECT S BACKUP
```

Apply checks the installed bytes and sources before saving the previous TOML and switching settings. The transition expects schema 3 and empty `dirs`. It removes `commit`, `files.owner` and `files.glossary`, replaces obsolete stock comments, and excludes former external record paths from document discovery.

**If interrupted, keep all clients stopped.**

| State | Next step |
|---|---|
| Original database and original settings | Resume verification or restart the previews. |
| New database and schema 3 | Use the saved `S` with the verified file and a fresh TOML backup path. If `S` is missing, restore the stopped snapshot and repeat. A new preview on the installed database cannot recover `S`. |
| New database and schema 4 | Verify with the target CLI. Preserve any subsequent edits before a rollback. |
| After `bun scripts/transition-settings.ts rollback PROJECT S BACKUP` | Only the TOML is restored. The command checks for later settings edits. It leaves later database writes intact. Keep both versions and reconcile changes. Before starting 0.86.0 restore the matching original project, archive, backup configuration and clients together. |

**Use the target CLI to verify.** Compare `sft map --startup main` and `sft map --startup worker` with the previous maps. Check a file, a section and a restricted path. Read `sft records board`, `sft records --knowledge` and each manually changed record. Check `sft links --review`, `sft annotations --review` and `sft sources --review`. Compare role-filtered decisions and glossary with the originals. Verify each private letter and check that a fresh unrelated chat has no working letter. Update all clients together and start fresh histories.

On the rehearsal copy, verify `sft backup status` is off. Enable a separate local backup with the desired [history and letter policy](#private-memory-versions). Restore it with `sft backup restore BARE-REPO TARGET` in a third directory and verify the recovered records. Check that the original project's backup commit is unchanged. At the original path verify the existing registration and destination before any sync. Keep the full snapshot until recovery is verified.

### Verify and continue

Review old tracker references in user decisions and project-authored map rules, including any local backlog or beads data. Preserve open work, IDs, history and explicit user constraints. Resolve contradictory instructions before switching trackers. Read retired formats in the preserved copy with 0.86.0. Check the new knowledge names and any references to missing records after export.

Repeat `shift_setup(section="migration")`, compare records and retained shifts against the backup and check delivery of any waiting letter for this chat. Check the new map as both roles. Update the board and working letter before resuming the task.

## Move from Managed to Shadow Docs

Use the [Shift 0.86.0 CLI and conversion instructions](https://github.com/iiiokojiadbi/shift/blob/shift--v0.86.0/docs/records.md#move-from-managed-to-shadow-docs) for this one-time operation. That release includes the import, summary cleanup and contents list commands. Finish the conversion before upgrading. Projects already using Shadow Docs can keep their existing hints, archived pages and pins.

1. Pause all writers and back up the checkout and private records together. Rehearse on a copy. Use a separate installation of the old CLI so other projects keep their installed version.
2. Check the source list. Keep private roots such as `.shift/docs` private. Stop if they are still needed on the map. Check which additional MDX, text files and assets a folder would expose. An explicitly empty list should stay empty.
3. Review the preview before applying its revision. Preserve public metadata, pins, warnings and manual contents lists. Shadow Docs can check lists but never updates them automatically.
4. Compare the full map and both startup maps, open representative sections and review links and pending hints. If interrupted, use the same release to preview again. For rollback restore the complete backup. Reverting the settings alone cannot restore removed comments.
