# Project records and settings

- Layout
- Private memory versions
- Starting a project
- Upgrading an existing project
  - Review the project first
  - Upgrade the archive
  - Update the installed plugin
  - Verify and continue
- Board and project tasks
- Decisions, glossary and map
- Knowledge and where it goes
- Check knowledge against project sources
- Shared annotations
- Refresh the map
- Settings
  - Documentation sources
  - Shadow Docs
  - Check documents and contents lists
  - MDX and plain text
  - Exclude translations and other copies
  - Short addresses
  - Choosing a document
  - Startup map budget
  - Browse folded files and folders
  - Private hints and virtual sections
  - Review a changed hint
  - Confirm several hints
  - Pin a passage
  - Move from Managed to Shadow Docs
  - Settings upgrades and defaults
- Saved shifts
- Earlier release notes
  - Choose the glossary location
  - USER.md, GLOSSARY.md, SHIFT.md
- What the mod refuses

For a first installation, see [Starting a project](#starting-a-project). For an existing installation, check the [upgrade path](upgrade.md#upgrading-an-existing-project).

A record describes current state. Its sections, line limit and date check keep it usable between shifts. Earlier versions remain readable in retained snapshots.

The main chat receives the [introduction](concept.md#how-the-model-sees-it) automatically. In an open chat, call `shift_guide()` to get just the startup instructions for the current project and support level. The introduction covers routine edits and the formats for decisions, glossary entries, knowledge, the board and the working letter. Open `shift_guide(section="docs")` for file descriptions, pins or virtual sections, `shift_guide(section="editing")` for batch writes, drafts or deletion, `shift_guide(section="flow")` for recovery and saved history, and `shift_guide(section="migration")` before upgrading a project. Ordinary reads return the requested content without a guide.

Read project files with any tool. Reading a document does not prompt a navigation question or mark a hint as reviewed. When Shadow Docs detects a new or edited document, it can ask whether the next agent would know when to open it. Keep the description useful even if the answer changes. Only agents allowed to annotate the document get this question, once per path in the session. Excluded paths, extra startup files and files outside the configured sources do not qualify.

A new review warning still gets through after an earlier reminder. Use the affected path and heading if there is no usable short address. Compare the advice with the current source before trusting or changing it. [Shift preparation](concept.md#the-loop) lists pending reviews, missing descriptions, knowledge and source checks without confirming anything. These counts are not writing targets.

The introduction includes the [board and letter formats](project-memory.md#board-and-project-tasks). For a user-requested shift, `shift(action="prepare")` repeats the letter format. Use `flow` for recovery and history and `migration` for the upgrade procedure. For the current storage layout call `shift_setup()`. Its two topics cover backup health and migration checks.

## Layout

Use `shift_read` for current project memory. The startup context already includes `map`; use `shift_read(name="map")` to [refresh changed entries](map.md#refresh-the-map). Read the board with `shift_read(name="board")`. Names in `<shift-record name="…">` are not paths. Internal Markdown lives in `.shift/history.db`. The board, user rules, glossary, knowledge and documentation map are shared. Each chat edits its own working letter; pi distinguishes branches. Completed snapshots retain the text accepted at that shift.

```
.shift/
├── settings.toml     versioned project settings
├── drafts/           temporary Markdown from active checkouts
├── cases/            optional SQLite case board
├── ideas/            project ideas and their points
├── beads/            retained legacy task data, when present
└── history.db        current record revisions and saved shifts
```

Use `name` for `board`, `letter`, `decisions`, `glossary`, `map` and knowledge such as `experience:batch-network`. Use `path` for a project file such as `docs/service.md`. Use `ids` for [short map addresses](map.md#short-addresses). Access follows the current role for each selection. A rendered map is for navigation, not a revision of the stored rules.

Shift stores working records and retained shifts in SQLite. Project documents, settings and optional extra files stay on disk. An external Markdown file with the same name cannot replace a missing record. Use the [offline transition](upgrade.md#update-the-installed-plugin) for older projects.

Use [record edits](record-edits.md) for numbered reads, partial batches, replacements, revision conflicts and draft recovery.

## Private memory versions

[Set up private versions and restore a backup](upgrade.md#private-memory-versions).

## Starting a project

Shift does nothing in a project until it is started: no settings file, no records, no doctrine in the system prompt, no hints or notes, no change to the project's documents or Git exclude. The agent sees one tool, `shift_start`, and calls it only when the user asks to start using Shift in the project. The call writes `.shift/settings.toml` with the initial settings, keeps `.shift/` out of the project's Git and creates an empty board and a permanent rule in decisions. Both roles receive the rule to write decisions in the user's language until explicitly revoked. The optional `language` argument selects the wording of that initial rule (`ru` by default, or `en`). It does not set the UI or case language. A subsequent start leaves existing projects and revoked rules alone. The tool answers with the doctrine and the session's files, so the rest of the turn follows the same rules; the other tools are shown from the next message on. Starting is not a reason to write a letter, to shift or to create a case.

The glossary starts empty. Read and edit it with `name="glossary"`. An existing project glossary file remains an ordinary project document. Shift never selects or overwrites it at startup.

For a new project, give `shift_start` one list of documentation sources. Omitting `sources` maps `docs/`. For example, `shift_start(sources=["manual", "README.md", "notes.txt"])` maps those paths with Shadow Docs. Use `shift_start(sources=[])` to keep project documents outside the map. You can still read project files, keep local knowledge and connect explicit places with [shared annotations](annotations.md#shared-annotations). Mapping adds no markup or tables of contents.

After startup, edit the [source list](shadow-docs.md#documentation-sources) and [exclusions](shadow-docs.md#exclude-translations-and-other-copies) in settings. Calling `shift_start` again leaves the selection alone.

Any current settings file, even a sparse one, or an existing project record identifies a started project. With an existing configuration, `shift_start` checks for a board and reports a missing one without recreating it. Disabled or incompatible settings prevent initialization.

Folders alone do not start Shift. Check the [upgrade guide](upgrade.md#upgrading-an-existing-project) before reusing a directory with old records.

## Upgrading an existing project

[Follow the complete upgrade procedure](upgrade.md#upgrading-an-existing-project) before changing the installed client.

### Review the project first

[Inspect the current project and keep an independent copy](upgrade.md#review-the-project-first).

### Upgrade the archive

[Identify the archive format and choose a compatible reader](upgrade.md#upgrade-the-archive).

### Update the installed plugin

[Prepare the offline export and check the installed bytes](upgrade.md#update-the-installed-plugin).

### Verify and continue

[Compare both roles and verify retained records](upgrade.md#verify-and-continue).

## Board and project tasks

[Keep the board and the working letter current](project-memory.md#board-and-project-tasks).

## Decisions, glossary and map

[Check recipients, decision budgets, project vocabulary and change notices](project-memory.md#decisions-glossary-and-map).

## Knowledge and where it goes

[Choose a runbook, an experience or a mechanism](knowledge.md#knowledge-and-where-it-goes) and follow a worked example.

## Check knowledge against project sources

[Search a source map, bind evidence and verify a claim](source-checks.md#check-knowledge-against-project-sources).

## Shared annotations

[Connect passages under one ID and review lost places](annotations.md#shared-annotations).

## Refresh the map

[Read the latest changes or fetch details missing from startup](map.md#refresh-the-map).

## Settings

[Edit project settings](shadow-docs.md#settings) for document discovery and reminders.

### Documentation sources

[Select folders and individual files](shadow-docs.md#documentation-sources).

### Shadow Docs

[Check discovery, access and branch changes](shadow-docs.md#shadow-docs).

### Check documents and contents lists

[Audit links, headings and contents lists](shadow-docs.md#check-documents-and-contents-lists).

### MDX and plain text

[Choose an edit range for MDX or TXT](shadow-docs.md#mdx-and-plain-text).

### Exclude translations and other copies

[Match excluded paths and file names](shadow-docs.md#exclude-translations-and-other-copies).

### Short addresses

[Read file numbers, section codes and generations](map.md#short-addresses).

### Choosing a document

[Choose a file from its description and request an outline](map.md#choosing-a-document).

### Startup map budget

[Check how folding and the path reserve work](map.md#startup-map-budget).

### Browse folded files and folders

[Read an outline or filter a folder](map.md#browse-folded-files-and-folders).

### Private hints and virtual sections

[Prepare and save descriptions or name a passage](document-hints.md#private-hints-and-virtual-sections).

### Review a changed hint

[Compare earlier text and review pending advice](document-hints.md#review-a-changed-hint).

### Confirm several hints

[Review selected hints with a single file revision](document-hints.md#confirm-several-hints).

### Pin a passage

[Keep a quotation on the map](document-hints.md#pin-a-passage).

### Move from Managed to Shadow Docs

[Find the last importer and check a converted copy](upgrade.md#move-from-managed-to-shadow-docs).

### Settings upgrades and defaults

[Check missing keys and version compatibility](shadow-docs.md#settings-upgrades-and-defaults).

## Saved shifts

[Restore a letter or inspect a retained shift](project-memory.md#saved-shifts).

## Earlier release notes

These headings preserve links from older versions of the [changelog](../CHANGELOG.md). Check the release that wrote your records before following its commands.

### Choose the glossary location

Older releases offered a project glossary. Current projects keep the glossary in SQLite. For an existing exported copy, [review the project and compare the copies](upgrade.md#review-the-project-first) before conversion.

### USER.md, GLOSSARY.md, SHIFT.md

For current record names, decision budgets and glossary entries, see [Decisions, glossary and map](project-memory.md#decisions-glossary-and-map). For updates during a session, see [change notices](project-memory.md#change-notices-and-the-document-cache).

## What the mod refuses

In a project that has not started Shift, every tool but `shift_start` is refused, whatever the harness registered.

Preparation takes only `action="prepare"`. Submitting an explicit shift requires Full + Exp, `after="wait"` and either `review="updated"` or `review="no_changes_needed"`. The agent [reviews the affected material](concept.md#the-loop) once for the stretch, including newly verified procedures and pitfalls. Shift validates the supplied value and record formats. The agent judges whether anything is missing. If an upgraded client still shows the old arguments, reload its tools before retrying. Finish outstanding shifts with their original clients before switching versions.

A submission with `letter`, `about` or `action="execute"` is refused before acceptance. Use the opening paragraph of **Where I am** for the description (up to 400 characters).

Before accepting an explicit wait, Shift checks its four sections, the board, user rules, glossary, knowledge files, settings and git exclusion. A refusal identifies the affected record. The archive compares the snapshot with the same chat's last completed explicit shift to detect unchanged work. A failed attempt can be retried. `shift_setup` checks the current project records on demand.

Shift checks changed records individually during work. It uses database revisions or file modification stamps to identify candidates, then compares fingerprints to skip unchanged text. A validation warning names the record and the problem so the agent can finish an edit in several steps. Checks across records run before the shift. [Change notices](project-memory.md#decisions-glossary-and-map) separately tell each session which sources to reread, including when the author of an edit is unknown.
