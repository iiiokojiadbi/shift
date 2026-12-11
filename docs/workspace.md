---
description: Open when using the local case board, registering a workspace or interpreting the documents and delivery evidence in the owner view.
---

# Local workspace

<!-- toc -->
- Open a project
- Work on a case
- Read the context
<!-- /toc -->

## Open a project
<!-- shift:summary Select a project, open the global catalog or enable startup with the main agent. -->

Install the shared npm package globally to expose `sft`. Run `sft web` from a project using Shift or pass `--project PATH`. Outside a project the command opens the global catalog. The catalog records the project UUID in `.shift/workspace-id`. After moving a project, run the command in its new location to reconnect the same ID. Select Projects to open another registered project in the same window. The project tabs remember the last section you visited. Switching between projects keeps an unfinished case edit in that window until you reload. Use `--no-open` when a graphical browser is unavailable. Run `sft projects --json` for registered locations.

The default catalog address is `http://127.0.0.1:42583/`. The project URL includes its ID in `?project=...`. Bookmark either address and reopen it while the server is running. The terminal prints the same URL it opens in the browser. With `--json`, use the `url` field.

The server runs as a detached process bound to IPv4 loopback. Local clients can read registered projects and edit cases without signing in. The first client starts the server and further clients reuse it. The catalog lives in the user's private state directory. `SHIFT_WORKSPACE_HOME` selects a separate catalog with its own port. Set `SHIFT_WEB_PORT` to override the port. `sft web enable` opts the current project into startup with a main session. The server exits after ten minutes without an API request. A visible browser tab keeps it available. A worker can use the documentation while the workspace is closed.

## Work on a case
<!-- shift:summary Check board updates, search, filters and concurrent edits from the browser and CLI. -->

Open the board to drag a case between columns, or use its status selector on a small screen. The list and archive offer a status filter. Sort by ID, last update or title. Older cases have no update timestamp until their next edit. Use Ctrl+K or Cmd+K to search active cases, mapped paths, owner headings and registered projects.

The board, list and archive request card summaries. Each refresh sends the last view’s ETag. If the LMDB transaction ID is unchanged, the server skips the case scan and replies with an empty HTTP 304 response. Searching also matches the description, source, criteria, decision and summary of active cases. The browser requests these matches only while you search.

Open a card to read its current revision and comments. Choose Edit to change its description, criteria, decisions and summary. Enter one criterion per line. A checked item starts with `[x]`, an open one with `[ ]`. Toggle items in the card and save to update the count on the board. Comments save separately. Use the projects icon in the card header to keep a draft while switching projects. Closing the card discards unsaved edits.

The optional database lives under `.shift/cases/`. IDs are local to each project. Hold is the first column. Archiving and restoring preserve the ID and comments. The final summary is a separate field the owner can copy. Open a linked shift from its case. In a retained letter, select a project-local case ID to open the current card, including an archived one. Rotating a shift does not remove the card.

```sh
sft case create "Verify the migration" --source "Owner request" --criteria "Recover the waiting letter"
sft case show CASE-1 --json
sft case comment CASE-1 "The cold-start check passed"
sft case edit CASE-1 --revision 2 --status Done --summary "The waiting letter was recovered."
sft case archive CASE-1 --revision 3
sft case list --archive
```

Use `sft case --help` for the case commands and `sft case edit --help` for editable fields, statuses and an example. A visible board, archive or session context list refreshes when you return to the browser tab and every 15 seconds while you watch. An open case editor keeps its draft. Read the revision before editing fields. A conflict keeps the other writer's changes and leaves the editor open. Read the latest version and reconcile the edit. Independent comments append transactionally. The board is optional. The agent follows whichever tracker the project chooses.

## Read the context
<!-- shift:summary Find the exact text returned by a document read, the context prepared for a session or the receipt for a delivered letter. -->

Decisions displays the configured owner record verbatim, including each rule's duration. Documentation displays the working map with its hints and pins. Open a path or use `sft document PATH HEADING` to read the mapped source. History displays the retained snapshot under its stable ID. An archived map describes the documentation at that time. Open the working map to navigate current files. After registration, Context shows the Shift blocks a host prepared for identified sessions and their main or worker role. A successful `shift_read` also records the requested path, optional section and exact text the tool returned for the identified session. Opening a document in the owner view does not count as an agent read. An explicit letter receipt identifies the session whose adapter acknowledged delivery. Entries without a receipt have unknown delivery status. A snapshot alone does not record a model's reading or reasoning.

Registered projects retain up to eight prepared blocks and eight successful reads per session, host and role, with a shared project limit of 100 entries or 32 MiB. Repeated reads have their own entries. Identical consecutive prepared blocks and individual entries larger than 4 MiB are skipped. Use `sft contexts --json` to list recent observations and `sft contexts ID` to inspect the saved text.
