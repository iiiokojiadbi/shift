# Reading the document map

- Refresh the map
- Manual paths and asset collections
- Short addresses
- Choosing a document
- Startup map budget
- Browse folded files and folders

Check [which files are visible](shadow-docs.md) before investigating a missing entry.

## Refresh the map

A standalone `shift_read(name="map")` compares current visible entries with the map supplied to this history and subsequent map results. It returns additions, updated entries and removals. With no changes it says `Map is up to date.` A change notice alone never consumes a map update. Each reader has an independent checkpoint. A new history starts with its own map. Without an available checkpoint a read can return the full map.

- To fetch details omitted by the startup budget, use `shift_read(name="map", missing="docs/setup.md")`. A file path or folder ending in `/` also selects outstanding marks explicitly attached to that location. For example, `missing="src/check.ts"` and `missing="docs/development.md"` can find the same mark even when the code file has no map entry. The first match delivers the mark once for this history. A mention in the caption alone does not count. Other changes remain available. Use `missing="*"` for all outstanding entries.
- When a collection gains many assets, an ordinary refresh can summarize their names. A single addition stays visible. For several additions Shift compares the character lengths of the list and the summary. A summary such as ``Assets `docs/icons/` +200`` leaves all 200 names available through `missing`. A folder request includes earlier gaps there too. An unchanged refresh does not repeat the summary.
- A refresh names removed paths that this history received and counts unseen files removed from folded asset lists without revealing their names. Replacing files can produce both additions and removals even if the total stays the same. Individually described files and shared marks keep their own updates.
- For the entire current map use `shift_read(name="map", full=true)`. This also refreshes the checkpoint. Section, numbered and mixed batch reads keep their existing results and leave the standalone checkpoint alone.

The generated map lists visible [annotations](annotations.md#visibility-and-missing-places) before the file inventory. Documents with descriptions come first, followed by described assets, documents without descriptions and assets without descriptions. Empty groups can disappear. A description belongs to the whole document. A named passage or a shared mark alone leaves the document in the undescribed group. Its address stays the same when you describe it.

## Manual paths and asset collections

When you understand a file or image you just examined, describe its purpose while it is fresh. Use [file descriptions](document-hints.md#private-hints-and-virtual-sections) for Shadow Docs. To describe an asset or list a path outside the configured sources, main can use these examples.

1. Call `shift_record(action="prepare", entry="docs/icons/")`. Check the existing description and the folder's purpose. Use a project-relative path with a trailing slash for a folder.
2. Call `shift_record(action="annotate", entry="docs/icons/", revision=…, replacement="Status icons for the checkout screen.")` with the returned revision. Use one line of up to 400 characters. Prepare again before correcting the description or removing it with an empty replacement.
3. Give important exceptions their own description, for example `entry="docs/icons/expired.svg"`. Use a folder description for a collection with one purpose. In a documentation tree, describe the documents individually and group only dedicated asset subfolders.

Shadow Docs inventories other visible files as assets in configured folders. Each asset belongs to one group. A file with an individual description counts as **individual**. Otherwise the nearest described folder inside a configured source covers it. Files with neither description count as **undescribed**. Documents always keep their own entries and descriptions. A folder listed manually outside the sources cannot cover a configured subtree.

For example, `1000 assets · 3 individual · 997 covered by folder` means every asset has a description. Only the three exceptions need their own rows under that folder at startup. In an undescribed folder, `240 assets · 5 individual · 235 undescribed` leaves 235 files without a description. The five described files appear in the described group. A nested collection keeps its own count. The [folder outline](#browse-folded-files-and-folders) shows the combined totals.

Use `shift_read(name="map", missing="docs/icons/expired.svg")` or `missing="docs/icons/"` for omitted names. The full map includes individual files. The [startup map budget](#startup-map-budget) covers annotation rows, manual entries and asset listings. Marks needing review come first, then other marks, in numeric order within each group.

For a manual entry, ask whether the label would still help a reader find the answer after it changes. For example, describe `src/payments/retry.ts` as “Payment retry conditions and limits”. A claim like “Retries three times on HTTP 429” can outlive that policy. Shift checks the target when saving the description. Later edits to the file do not flag that description for review. Keep the current rule in the source or in a record with [verifiable evidence](source-checks.md#check-knowledge-against-project-sources).

You can list `src/payments/`, `src/payments/retry/` and `src/payments/retry/check.ts` independently. Each manual entry describes just the named path. Inspect it with ordinary project tools. Adding it grants no file access through Shift and starts no scan of neighboring files. Hidden, excluded, private and linked paths are unavailable. Descriptions live in the private archive. A missing target disappears from the map and can return with the working tree. When you notice an outdated description while working there, correct it using what you verified. Helpers report the path, evidence and suggested wording to main.

At `shift(action="prepare")`, review pending hints and shared marks. Counts of missing document descriptions, individually described assets, folder coverage and uncovered assets come only from the configured Shadow Docs inventory. Files with a pending description have their own review count. The checklist is advisory. Shift does not track file opens for this purpose or require a sweep of the project.

## Short addresses

The agent map groups files by directory. In Shadow Docs a decimal number identifies a document or an annotation opened through its outline in this worktree. Append the lowercase code beside a heading, at any depth. For example, `shift_read(ids=["125b", "127c"])` reads two sections in order. Use `doc_outline(id="125")` for the file or `doc_outline(id="125b")` for a subtree. An unavailable address rejects the batch by default. To keep the other results use `shift_read(ids=["125b", "127c"], partial=true)`. For a heading selected by title, use a path and `section` in place of the address. When Git exclusions do not protect the private registry, the map uses project-relative paths. Refresh the outline or use the existing path forms. Keep paths in shared documentation.

Shift stores issued addresses in private history. Inserting a heading or changing body text preserves the other addresses. Each address requires a unique target and current access. A confirmed removal retires its address. Replacing a section with another of the same name between observations can look like a body edit. File numbers never transfer. A section code can be reused within its file after two more structural changes. Copy any generation suffix in full. An old `125b` cannot open `125b2`. A write returns the revision on the first line and affected addresses below. Other readers receive updates at their next observation.

To find advice that points to a changed section, run `sft docs mentions 125b` with the original ID. The command checks the live destination with shared reader access and searches current and pending private hints across visible Shadow Docs, even outside the startup budget. It returns the target path and line when available. A missing, retired or inaccessible target has the same result (`target: null` in JSON). The search still lists incoming mentions. Check any paths under `unavailable` before treating the list as complete.

Treat each match as a candidate. The words come from a private hint and can include an example or a quoted error. A current hint refers to its own source version. Open the destination and check whether it still supports the recommendation. For declared relationships, check `sft annotations PATH` and [`sft sources PATH`](source-checks.md#check-knowledge-against-project-sources) separately. Use paths here even if the old ID no longer resolves.

## Choosing a document

At startup, use the file number, filename and description to choose the document. Files without a description have their own group. Without a file number, the row shows the full project path. For example, under `docs/` a reader might see the following entry.

```text
- 54 `workspace-editing.md` — Edit documents, annotations and decisions in the browser. Check revision conflicts, mobile navigation and the decisions CLI.
```

Read the whole file with any suitable tool. For a long reference, request `doc_outline(id="54")` or filter the outline. The startup list omits heading trees by design. They are available in the full map and do not count as missing entries. Already issued codes keep working while their targets remain valid.

Each [annotation](annotations.md) gets a single row. Look for a question, a warning or the name of a skill. Read the explanation with `shift_read(name="#42")`. Use `shift_read(annotation="#42")` when you need the full Markdown and all its numbered places. Only [pinned passages](document-hints.md#pin-a-passage) appear as quotations at startup.

Earlier private heading labels and choices of startup headings no longer affect display or review. Move any unique terms that help select the file into its description.

## Startup map budget

In Shadow Docs, `[docs] startup_tokens` defaults to 12,000 tokens. Use an integer of at least 64. The budget covers both document groups, folder labels, pinned passages, warnings, annotation captions, manual paths and asset listings. It also applies when `sources = []`. Shift checks visibility before measuring the list. A larger budget can show more rows within the same access rights. User decisions, the glossary, map rules and [always-loaded files](shadow-docs.md#shadow-docs) are measured separately. When the whole startup list fits even by UTF-8 byte count, Shift can show it immediately. For larger lists and size reports it measures the joined section with the local o200k_base tokenizer. If the tokenizer is unavailable, Shift uses the byte count as a conservative upper bound and labels the estimate in the size report. Changing the setting affects the next start or shift. It leaves the delivered context and change notices intact.

If the list fits, Shift keeps every visible row. On overflow it tries flat paths and shorter warnings. It preserves document entries first and fits as many whole rows as space allows in this order — annotations, manual paths, described assets and other assets. A folder stays with any relative names below it. Use `shift_read(name="map", missing="*")` to fetch omitted entries.

If the document list alone needs more room, Shift removes descriptions before dropping verified quotations. A warning marks omitted pins. Use the full map to recover them. Shift tries a bare path list before using the reserve. When paths still do not fit, **Outside the startup budget** names the remaining files or groups them by folder with counts. A fixed reserve of up to 1,000 tokens pays only for this notice. If even the folders exceed it, the notice gives the total and points to the root. Review noisy roots and suggest better starting points. Check [Context size](workspace-context.md#context-size) for the complete list.

## Browse folded files and folders

- Use `doc_outline(path="docs/icons/")` for a folder summary, even when the folder contains only assets. Document totals distinguish described, undescribed, pending and unavailable files. Asset totals separate individual descriptions, folder coverage and missing descriptions. Formats come from file extensions. The summary includes all visible descendants once and shows up to ten formats and ten nested collections. Open a subfolder for its own totals.
- Use `doc_outline(path="./")` to browse the visible tree. The filter and page select document rows only. Folder totals stay the same. For example, `doc_outline(path="documentation/", filter="token", page=2)` returns the second page of matching paths or descriptions. Folder pages contain up to 50 rows.
- Use `doc_outline(path)` for a full file outline with line numbers. Supply `page` for 50 rows at a time or `section` for a unique heading and its descendants. Read the text with `shift_read(path, section)`. An explicit read of `map` and the workspace map retain the full outline.
- To find one entry, try `doc_outline(name="#42", filter="timeout")` or `doc_outline(path="docs/build.md", section="Tests", filter="timeout")`. The filter matches a case-insensitive substring of a heading path, a named passage or its description. It skips body text, line numbers and stale advice. Each page lists up to 50 matching headings. A matching parent name also appears in the paths of its children. Open a result by its short address or copy the [heading path](record-edits.md#read-a-revision).
