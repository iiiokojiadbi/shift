# Editing in the workspace

- Edit documentation and user decisions
- Edit and save a document
- Read annotations beside the text
- Manage decision groups
- Edit decisions in the CLI

[Open the workspace](workspace.md) and select a document, a knowledge record or a decision group.

## Edit documentation and user decisions

In Shadow Docs, the web map and `sft map` show a tree. Follow the parent headings to distinguish sections with the same name. Use `sft map --json` for the map text with full heading paths. Links keep those paths even when the web shows just the last heading. [Short addresses](map.md#short-addresses) appear in the agent context and its preview.

Use `sft map --startup main` or `sft map --startup worker` to preview the startup map with the current settings, visible records and size limits. Compare the token count with the map row in `shift_sizes`. It includes the record wrapper. JSON includes the role, map text, token count and whether the count is estimated. The preview does not confirm what a client delivered or advance a chat's map cursor. Use `sft map` for the complete map.

## Edit and save a document

Editable documents and user decisions open directly in the visual editor. Cancel and Save stay on the right above the text as you scroll. A document's toolbar also shows Back and the current file or section. On narrow screens the navigation moves to its own line.

Selecting text and following links leave the record unchanged. Opening a section from the map keeps that section in view while editing. Save checks the full revision and preserves the surrounding text. The editor and agent share [document revisions](records.md#layout). If saving conflicts, reopen the full item and reconcile the draft with the latest text. A lock marks read-only blocks. Frontmatter stays at the top when you move other blocks. Use the project file or record tools for frontmatter, map hints and other protected blocks. When Shift generates the table of contents, edit the document headings to update its entries on save. Select Save or press Ctrl+Enter (Cmd+Enter on macOS) to write changes. Cancel asks before dropping unsaved edits.

**Always in context** lists project files loaded in full for main. Open Markdown, MDX or TXT here to edit the file with a revision check. Other text files open for reading. These files stay outside the documentation budget and the worker preview.

Save writes the existing mapped document, or the working user or knowledge record in the project's configured store. Linked paths are unavailable for editing. The map reflects the latest saved text. Heading edits leave authored contents lists unchanged.

[Shadow Docs](shadow-docs.md#shadow-docs) leaves the project's formatting conventions intact. Open a heading path or a verified virtual section in the map to edit its current lines. For MDX and TXT, edit the source directly in the text field. JSX and plain text bypass visual Markdown formatting.

## Read annotations beside the text

Choose **Annotations** beside the file or section name to show or hide its private notes. The canvas keeps the same centered reading column and line breaks. Notes use the free space on the right. If the margin is too narrow, they open in a sheet from the bottom. On small screens the button stays in the action row. You can also tap a margin icon to open a note. Open the whole file for its description and any notes that lost their target. A section view only includes notes within its lines.

Nested notes sit under their parent with a vertical guide. The parent’s own note introduces the group. If it has no note or falls outside the open excerpt, its heading appears above the first child. After a standalone passage interrupts a group, the heading appears again when the group resumes. Hover over a nested note to see its parent path.

The side panel shows a short preview until you select a note. The bottom sheet shows each note in full so you can read it before tapping it. Selecting a note takes you to its heading or passage. The editor highlights the Markdown blocks that contain it. Use the line numbers for the exact range in the original file. In MDX and TXT the editor selects the source text. A pin marks a passage quoted in the agent context. These controls stay outside the saved text.

In Markdown, choose a margin icon to bring the full note alongside the passage. On a phone the passage scrolls above the notes. Tab enters the note list and the margin icons once each. Use the up and down arrows to browse, Home or End to reach either end and Enter to select. Press Escape in the notes to close them and return to the margin icon or **Annotations** button.

While editing, you can read the saved notes. Navigation pauses until you save or discard the draft. Check the warnings after saving. A dashed line in the Markdown margin marks a possible location to [review a changed hint](document-hints.md#review-a-changed-hint). You can compare the suggested lines with the text. Shift keeps navigation to that passage disabled until you verify it.

## Manage decision groups

**Decisions → Built-in** shows a read-only excerpt from the [startup instructions](workspace-context.md#read-the-context). These rules are separate from [decisions](project-memory.md#decisions-glossary-and-map) and its token totals. Select the main agent's support level or a worker's access to see the exact rules for that profile. This changes only the preview. Use **Source text** for Markdown.

**Permanent** and **Temporary** edit the same user record. A group can have rules on both pages. Editing or deleting a group on one page leaves the other page's rules in place. Open the appropriate page and use `/h2` for a group and `/bullet` for a rule. A plain paragraph also becomes a rule on save. On Temporary, click the question under each rule or press Shift+Enter, then describe the event that ends it. The workspace writes the duration line automatically. A legacy free-form record remains readable under Permanent. Convert it with the record tools before using the two editors.

Drag the handle beside a group heading or use its move commands to reorder the whole group. Groups containing both permanent and temporary rules share one position in `decisions`, so moving them changes their order on both pages. Each group keeps its rules, recipient and conditions even when titles repeat. Angle-bracket placeholders such as `<path>` in headings and rules remain literal text. Rules without a heading stay above the named groups. Hover over a rule to add a rule or group directly below it. Drag the handle to move that rule, or click it to duplicate or remove the rule. To rename a group, erase the title and type its replacement. Backspace at the start and Delete at the end of a group title or list item preserve the block. Save returns focus to the first empty heading or list item. Fill it in or use the handle menu to remove the block. Moving a permanent rule to another group gives it the destination recipient. A temporary rule keeps its end condition.

New permanent groups have one recipient. Click the label beside the heading to choose `main`, `all` or `worker`, then save. The choice covers existing and future rules in that group. New groups and older groups without a recipient start at `all`. Rules before the first heading form one group. Temporary rules apply to both roles. See [delivery limits](project-memory.md#decisions-glossary-and-map).

Older groups with several permanent recipients display `mixed` and show the recipient beside each rule. Editing a rule or saving another group preserves these assignments. To add a new permanent rule to a mixed group, first choose a recipient for the whole group or create a separate group. The CLI also requires an explicit group change before appending to a mixed group.

Both pages show the last saved decision token totals for main and worker. The number beside a heading covers the entire saved group, including rules on the other page. When both roles receive different amounts, the two numbers follow the same main / worker order. Hover for both totals. The counts refresh after saving. The [review thresholds](project-memory.md#decisions-glossary-and-map) are advisory.

## Edit decisions in the CLI

Use `sft decisions` for the original Markdown. Add a category to read just that page. To append a rule, supply its text and group. Permanent rules inherit the group recipient. To change it for an existing group, omit the rule text and supply `--group` and `--recipient`. Temporary rules require an end condition. A write returns the page, group and saved revision. Add `--json` to receive the updated page instead.

```sh
sft decisions permanent
sft decisions permanent "Keep examples beside each rule" --group Documentation
sft decisions permanent --group Documentation --recipient main
sft decisions temporary "Keep the old link" --group Documentation --until "All references use the new path"
```

The browser validates [user decisions](project-memory.md#decisions-glossary-and-map) and local knowledge on save. If a record changed elsewhere, the draft stays open. Copy your changes and reopen the editor to merge them with the new version. A save request may contain up to 1 MiB of JSON.
