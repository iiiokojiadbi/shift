# Configuring Shadow Docs

- Settings
- Documentation sources
- Shadow Docs
- Check documents and contents lists
- MDX and plain text
- Exclude translations and other copies
- Settings upgrades and defaults

Use the [map](map.md) to read selected documents and [private hints](document-hints.md) to describe them.

## Settings

Edit `.shift/settings.toml` to change project settings. For a new project, see [Starting a project](records.md#starting-a-project).

Under `[hints]`, `progress = false` keeps periodic context updates off by default. Set it to `true` for a short estimate every 50,000 tokens of growth. The separate `soft` option controls early shift reminders. See [Hints](hints.md#the-rule).

For board order, case defaults and interface language, see [workspace settings](workspace.md#configure-the-workspace).

## Documentation sources

Set `sources` under `[docs]` in `.shift/settings.toml`. Each item can be a directory or a single UTF-8 document (`.md`, `.mdx` or `.txt`). The default is `["docs"]`. Use `sources = []` to stop automatic discovery and document checks.

```toml
[docs]
sources = ["documentation", "README.md"]
startup_tokens = 12000
```

With or without sources, the map can list [manual paths](map.md#refresh-the-map) and [local knowledge](knowledge.md#knowledge-and-where-it-goes). Decisions, cases, ideas and saved shifts remain available.

## Shadow Docs

Shift builds the map from visible files in the working tree and headings when needed. It checks for changes during use without a background watcher. The conversation keeps its original startup map and receives change notices. Read `shift_read(name="map", full=true)` for the current full map.

An empty map shows the configured sources that this reader can see. For example, `docs/` means Shift maps that folder, not that new documents must go there. A trailing slash marks a folder. An unavailable source is not an empty folder. An explicit empty list leaves documentation outside automatic discovery.

A full session observation can retire a missing file's description, named ranges and pins. Shift checks for physical absence again before saving. Exclusion, a hidden file, a link or an unreadable source is not proof of deletion. Recreating the file after a confirmed deletion starts with no active hints, even with identical text. Earlier versions remain in private history. A replacement between observations can look like an edit instead.

Switching to a branch without the document does not retire hints saved on another branch. Returning to the original text restores those hints. A staged deletion can be part of a checkout, so Shift waits for a later observation after the index agrees with the commit. Shift also leaves annotations alone when it cannot establish the same working tree and branch. Examples include detached or nested checkouts, hints edited across branches and older annotations without branch information. A project outside Git uses the working tree alone.

Follow the [walkthrough](workflow.md#use-shadow-docs) to find an exclusion rule and leave a shortcut for the next shift. Keep shared facts in the document. Use private hints to explain when to open it. The main agent can call `shift_guide(section="docs")` for examples.

Directory depth and [path exclusions](#exclude-translations-and-other-copies) limit discovery. Shift skips private records, main-only extras and linked files. It requires no frontmatter or summary comments. [Document checks](#check-documents-and-contents-lists) leave source files unchanged. Use `doc_outline` for heading paths and line numbers. For Markdown and MDX, Shift recognizes ATX headings (`#` through `######`) outside fenced code and leading frontmatter. An unnamed heading marks a boundary and has no address. A unique title or a path such as `Users → Refresh` selects a section. For indistinguishable siblings, open their parent or the file.

Files in `[files] always` load in full for main. The separate **Always** group lists readable project files once, outside the [startup map budget](map.md#startup-map-budget). Open a listed file with `shift_read(path=…)` or in the [workspace](workspace-editing.md#edit-documentation-and-user-decisions). Private notes such as `.shift/local-notes.md` can still load for main but stay out of this group. These files have no document addresses or private section hints. Worker and Sub sessions cannot open them.

## Check documents and contents lists

Set optional limits under the existing `[docs]` table. For example, `max_lines = 200` warns at 201 lines, counting the contents list and ignoring trailing blank lines. `max_description = 160` warns above 160 characters in the current private description. Omit either key to disable that check. Missing descriptions and hints awaiting review appear separately in `shift_setup`. Warnings after edits and at a shift never block work.

In Shadow Docs, `toc = true` checks existing contents lists against the document's `##` and `###` headings. It never adds or updates a list automatically. Leave it unset or false to skip routine checks. Run `sft docs check` for a read-only audit, including contents lists, local Markdown links and images, fragments in mapped Markdown and MDX, unclosed code fences and ambiguous full heading paths. The audit skips examples in code and treats TXT as plain text. Add `--json` for paths and line numbers. Check custom anchors and site-specific routes in the project's own renderer.

Maintain the contents list as part of the document. Preserve custom links and hand-written items. After an edit, check pending hints with `sft docs review`. To finish an earlier conversion, see [Move from Managed to Shadow Docs](upgrade.md#move-from-managed-to-shadow-docs).

## MDX and plain text

Shift reads MDX as source. It skips multiline JSX attributes, expressions and module declarations when scanning for headings. It never loads components or runs JavaScript. This is a static scan, so check the source for complex syntax. Use line ranges for MDX and text edits. A section inside a component can include the closing JSX tag. Plain text has no automatic headings. Use a virtual section to name lines in a `.txt` file. A literal U+FFFD character is valid. Malformed UTF-8 and NUL make just that file unavailable.

## Exclude translations and other copies

Set `exclude` under `[docs]` in `.shift/settings.toml`. A literal path excludes that file or directory tree. Patterns start at the project root and are case-sensitive. `*` matches within one name. A whole `**` component matches zero or more directory levels. Other characters are literal.

```toml
[docs]
sources = ["docs"]
exclude = ["docs/draft.md", "docs/fr/", "docs/**/*.de.md", "docs/**/translations/**"]
```

This keeps `docs/guide.md` and `docs/api/guide.md` while skipping their German copies, the French tree, any translations folder under `docs` and one draft. Use `docs/*.de.md` for direct children only. Check the result with `sft map`. Exclusions take precedence over explicitly listed documents. They leave files and private hints intact. Removing a rule makes matching files eligible again. Update all clients before relying on directory rules or patterns. Older clients match individual paths only.

## Settings upgrades and defaults

A new project starts at `schema_version = 4`. Omitted keys use current defaults. Startup never adds defaults or deletes unfamiliar entries. Invalid settings, unknown keys and incompatible versions leave the project disabled until the file is corrected.

An existing project without settings needs explicit review. Use the [upgrade procedure](upgrade.md#upgrading-an-existing-project) before starting a new client. Do not change the version number alone.

Shift keeps `.shift/` out of project Git through the local exclude file. [Private backups](upgrade.md#private-memory-versions) use a separate repository.
