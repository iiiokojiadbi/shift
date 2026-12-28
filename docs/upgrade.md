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

- The repository contains internal Markdown, annotations and connections, cases (including archived cases), ideas, counters and project settings. Review the project TOML files before connecting a remote. Comments are included. Never put credentials in them.
- Private backups include [shared marks](annotations.md#shared-annotations) and their creation receipts, Shadow Docs annotations, their version checks, the short address registry and [source bindings](source-checks.md#check-knowledge-against-project-sources). A restored tree must verify its own passages.
- Keep project documents in project Git or another backup. Private history includes the glossary and decisions. It omits context logs, draft checkouts, pending deliveries, caches, global preferences and Git credentials.
- At first enablement, `--history` includes retained completed shifts. Without `--letters` their letter and first-paragraph description are omitted. `--letters` includes working letters and any letters in the selected history. Rotation or deletion from Shift leaves previous commits readable. `sft backup disable` stops scheduling and preserves local history. Re-enable with the original options and explicitly reconnect the remote if needed.

Each database queues its own changes with the transaction. Commits preserve order within each database. There is no cross-database transaction. A local publisher runs after edits and reconciles project settings during sync. Only the latest state is guaranteed after a queue reaches 512 transactions or about 8 MiB per database. Later writes advance a gap marker until a full snapshot catches up. A failed push leaves commits local. New activity can retry an interrupted backup. The main agent receives a short warning for a local failure, a queue overflow or a push delayed by 15 minutes. Inspect `shift_setup(section="backup")` or `sft backup status` and retry with `sft backup sync`. Get user approval before changing the destination or rewriting history.

To keep an off-machine copy, first verify who can read the destination. With explicit user approval use `sft backup remote PRIVATE-REPO` with a private GitHub HTTPS URL without credentials or an absolute path to a trusted Git repository. Run `sft backup sync` to send local history. Future writes can push automatically. Each project uses a separate `shift/<id>` branch with its own root commit. A shared repository grants readers access to all branches. Git will refuse a conflicting push.

Use `sft backup log` and `sft backup diff COMMIT` to choose a version. To bring one existing record back, read it with `sft backup read board` and run `sft backup revert COMMIT board --revision REV`. A conflict requires rereading the current text and reconsidering the change. The old text becomes a new revision.

To recover a project, use a trusted bare repository or a fresh bare clone of the remote. Run `sft backup restore BARE-REPO TARGET` for the local tip, or append a commit ID or the project branch from status. A shared repository requires an explicit selection. TARGET must have no `.shift`. Shift rebuilds and reopens the databases, compares their logical data with the selected tree and publishes the verified directory. Check the restored board, links, cases and settings. Backups stay disabled and old deliveries stay inactive. Keep the original repository until recovery is verified.

Before moving a project, save both startup maps and the full map from the original location. Include local documents and skill files that Git ignores in a separate private backup. Two restored copies can agree while both lack the same file.

At the new location, compare the document paths, descriptions, named passages and pins with the original. Shift checks the physical project directory as well as the file text. A restored database can contain descriptions that no longer appear on the map. Inspect the current files before [preparing the hints again](document-hints.md#private-hints-and-virtual-sections). Recheck [source bindings](source-checks.md#bind-and-recheck-a-claim) separately. Verify [skill connections](knowledge.md#supplement-an-installed-skill) in a client that lists the intended skills. A missing skill can hide the entire attached annotation from that reader.

## Upgrading an existing project

### Review the project first

**If you use Shift 0.94.0, keep it available.** Both releases use settings schema 4. The project archive changes from `shift-sqlite-v2` to `shift-sqlite-v3` and the private backup requires format 3. The new client refuses the earlier archive. If you see `Unrecognized Shift archive`, stop and return to the client that wrote it. The message alone cannot identify that version.

Check each project that shares the installation. A fresh project can start normally. Keep an existing project on its matching release until its data has been checked on a copy. Stop writers before copying. Preserve the complete working directory, private memory, settings, backup history, cases and drafts.

### Upgrade the archive

This build does not convert earlier stores. Do not start a new archive over an incompatible one. Use the matching installed client to inspect and export the original data. For 0.94.0, use its own `sft backup status` and `sft backup restore` to verify an independent source copy if private versions are enabled. Keep a separate complete backup including items omitted from [private history](#private-memory-versions).

Start a separate project with the new client in an isolated profile. Keep the original `.shift/` with the original project. Do not copy the old databases into the new project. Keep the earlier session log (`context.db`) with its matching client too. The new journal stores the instructions and files for both roles. It leaves an incompatible log untouched.

Transfer working records through the new client's record tools. Keep procedures in ordinary skills and retain each useful explanation as an annotation with explicit connections. Check the meaning of every link, the claims that depend on each source and any unresolved warnings. Never manufacture a successful check from the existence of a file.

### Update the installed plugin

Test the target build in an isolated profile with the new copy. Compare the user rules, glossary, board, cases, visible files, descriptions, pins, named ranges and permissions. Confirm the private procedures are available to the intended readers. Check the active profile and settings of every client. Review both `sft map --startup main` and `sft map --startup worker`. Keep global skill notes separate.

### Verify and continue

Use `shift_setup(section="migration")` and inspect the map, annotation IDs, pending checks and an ordinary round trip through private backup and restore. Verify the intended readers can follow the connections. Review project Git exclusions. Retain the old copy for historical reads with its matching client. Check that pending deliveries and drafts have been accounted for. Switch all clients together only after verifying the copy and agreeing on the change. To roll back, reopen the preserved project with its original clients. If work continued after the switch, preserve both projects and reconcile the new changes first. Restart in a fresh conversation so the instructions and tools agree.

## Move from Managed to Shadow Docs

Preserve the original annotated documents separately. Inspect headings, visible content, private descriptions, named ranges and pins before choosing sources for the new project. Follow the [Shadow Docs settings](shadow-docs.md#settings). No command in this build imports or rewrites an old documentation format.
