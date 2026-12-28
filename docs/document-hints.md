# Describing documents and naming passages

- Private hints and virtual sections
  - Prepare and save hints
  - Batch edits and virtual sections
- Review a changed hint
- Confirm several hints
- Pin a passage

Open a document from the [map](map.md) or give its project path. Record navigation hints privately so the project keeps its own formatting.

## Private hints and virtual sections

Give each document one private description that helps a reader decide when to open it. Include distinctive search terms such as `E[42]`. If the answer changed tomorrow, would this still point to the right file? For example, “Check token renewal and session expiry after a retry” remains useful when the retry policy changes.

Read the file with any suitable tool. Its own headings supply the [outline](map.md#browse-folded-files-and-folders). Leave the details in the file. If a procedure, a document and some code need to be read together for a reason the reader could miss, explain that reason in a [shared annotation](annotations.md#shared-annotations). Skip obvious highlights.

### Prepare and save hints

Main and workers with edit access can describe a file. A read-only helper reports a gap to main. Check the existing description and the current document first.

```text
shift_record(action="prepare", path="docs/auth.md")
shift_record(action="annotate", path="docs/auth.md", revision="h-…", replacement="Check token renewal and session expiry after a retry.")
```

Use the entire `h-` revision from the preparation. Path alone returns the description without the source. A conflict means the file or its navigation changed. Prepare again and reconcile the changes. An inspection or a save receipt cannot authorize new advice. To clear a description use its current navigation revision and an empty replacement.

### Batch edits and virtual sections

If a useful passage has no suitable heading, give it a unique private title. Prepare with `full=true` for the numbered file, or `sections=["Users → Refresh"]` for a passage inside that heading. Select current inclusive line numbers within the returned text. Use a title distinct from any existing heading or heading path.

```text
shift_record(action="prepare", path="docs/manual.txt", full=true)
shift_record(action="annotate", path="docs/manual.txt", revision="h-…", section="Token renewal", lines="7-12", replacement="")
```

The title works in `doc_outline`, the full map, the workspace and `shift_read`. An optional one-line replacement appears with that range. Use `lines="remove"` with the exact virtual title and an empty replacement to remove the range. To edit the document itself use the [document revision](records.md#layout) from a numbered read.

In the `sections` returned by `inspect` and `prepare`, an ordinary heading has only a `title`. Use it to select text. Put search terms for choosing the file in its description. Only a named range can carry a private `summary`.

A selection can cover up to 4,096 lines and 262,144 UTF-16 units, counting internal line breaks as LF. Shift checks each selected heading before merging overlapping ranges. For an oversized parent, choose smaller headings or use `allowLarge=true` with `sections` to read the parent. The limit on saved ranges still applies.

For several files use one target per path and check each result. For example, to save a description and a named range together, prepare the full file. A revision limited to selected sections cannot change the description.

```text
shift_record(action="prepare", targets=[{path:"docs/auth.md"},{path:"docs/manual.txt",full:true}])
shift_record(action="annotate", targets=[{path:"docs/auth.md",revision:"h-…",hints:[{replacement:"Check session renewal."}]},{path:"docs/manual.txt",revision:"h-…",hints:[{replacement:"Look up token and identity settings."},{section:"Token renewal",lines:"7-12",replacement:""}]}])
```

Shift saves each file independently. A failed target leaves that file unchanged. Check the receipt before retrying. Use `shift_record(action="inspect", path=…, details=true)` to see earlier navigation and the current sections.

## Review a changed hint

After a source edit, run `shift_record(action="inspect", path=…)` again. A file description covers the entire version. A named range can stay verified when a passage moves.

Inspection reports the location (`exact`, `moved`, `changed`, `ambiguous` or `missing`) and hint state (`verified`, `empty` or `review`). Exact passages can survive line shifts and CRLF changes when their context and referenced definitions still match. A moved virtual passage needs at least one matching neighbor from the original selection. Without one, the only surviving copy could be an old example. Check the proposed lines before using the advice. A changed value, negation or link destination needs review. Each recipient gets a notice when a hint enters or leaves review. A fresh startup map flags pending review once. Use `shift_read(name="map", full=true)` to find the files. A child without Shift tools can report the pending review to the main agent. Reading a passage does not clear its review. Open `doc_outline` for the reason and any candidate lines. A `candidate` only suggests where to look. A virtual section under review cannot be read by name. Prepare the whole file to check its current lines. Use the prepared revision to [annotate](#private-hints-and-virtual-sections) or [pin](#pin-a-passage) the checked passage again. Ambiguous or missing passages never redirect a read. Returning to a previously annotated version restores its hints in the same tree. A restore elsewhere requires review. Identical text can have a different purpose on another branch.

Use `sft docs review` for all visible documents or `sft docs review docs/guide.md` for one. If a useful hint disappeared from the map, try `sft docs review --search "retry delay"`. This matches a literal phrase in pending titles and previous advice, ignoring case. It does not search the current source or older history. The `previous` field is **unverified advice**, not a quotation from the current document. Open the source before using it.

Inspection and CLI review include `checks` on pending ranges without needing the earlier file:

- `text` and `dependencies` compare the section and its recorded context separately. Dependencies include the heading path and referenced definitions, not external code. Missing or ambiguous ranges and suggestions for virtual passages give `unknown`. A legacy hint with no anchor reports `baseline: unknown`.
- `neighbors: changed` means the passage no longer matches its saved surroundings. A short answer between blank lines can need review even if only another section changed. With no saved neighbors to compare, it reports `neighbors: unknown`.

When `text` matches but `dependencies` changed, check the heading context, code blocks and referenced definitions. For example, `[steps]: local.md` can change to `[steps]: ci.md` outside the section. For a single unambiguous Markdown reference, a scoped preparation can show the current external `definition` with line numbers. Long definitions show only the range. This context does not extend the writable range. Check the current destination before repeating advice that depends on it.

These optional clues do not confirm a hint, move its baseline or put it back on the map. An absent clue proves nothing. You can still review the current source and update the hint normally.

To measure a change, supply the **complete earlier file** that the hint was saved against. Shift does not keep that file for you. Use a local copy or pipe the original bytes with `--from -`.

```sh
sft docs review docs/guide.md --from earlier.md --json
```

Compare `previousLines` with `candidate`. Each pending hint has its own baseline, even in one file. A missing baseline in an older record, a mismatch, a missing range or a comparison limit gives `change.unavailable`, not zero. A file description compares the entire text, including the final newline. Section comparisons use the same line ranges and CRLF normalization as the anchors. For a virtual passage the measurement describes a candidate only. The report does not store the supplied text or change the map.

- `tokenEdits` counts insertions, deletions and replacements in order. `tokenChangePercent` divides that distance by the longer token count and multiplies by 100. Words, numbers and punctuation count; whitespace does not. Check `textChanged` and `dependenciesChanged` separately.
- `shingles.jaccard` compares the distinct overlapping nine-token sequences, from 0 to 1. Short passages omit it. Reordering or dropping repeated paragraphs can leave this score at 1. Neither score verifies advice.
- Comparisons accept files up to 1,048,576 UTF-16 units each, passages up to 262,144 each and a combined passage budget of 1,048,576 per report. If the differing token spans multiply to more than one million, the edit distance and percentage are `null`.

A change to wrapping can preserve every token and still affect meaning or formatting. Check the current document before confirming any entry.

## Confirm several hints

Run `sft docs review --json` for pending entries with prior text, reasons, candidate lines when available and a navigation revision per file. An empty title denotes the description. Read the current sources and select only entries you verified. Pass a JSON array to `sft docs confirm --from FILE` or pipe it with `--from -`. Use one object per file.

```json
[{"path":"docs/auth.md","revision":"a-...","description":"Check session renewal.","sections":[{"title":"Token renewal","lines":"7-12","summary":"Check token expiry."}]}]
```

Use the exact title. For virtual sections and pins, include current inclusive `"lines":"7-12"` and a `summary` string, possibly empty. A pin stays pinned. Resolve ambiguous matches separately. Omitted entries stay pending. Shift checks the settings, source and annotations again and saves each file's selection together without editing the source. A conflict leaves that selection unchanged and returns a nonzero exit status. Check `confirmed` and `conflicts`, reread the affected files and submit only outstanding work.

## Pin a passage

Check the numbered source from `shift_record(action="prepare", path=…, full=true)`. Use its revision in `shift_record(action="pin", path="documentation/manual.md", revision=…, section="Recovery rule", lines="7-8")` with a unique virtual title. The map shows the verified lines from the working tree. Pin only short rules needed on every task. The startup map lists verified quotes once under **Pinned** with the source path and reports if even the paths and pins cannot fit together. Read the full map for omitted pins. The `max_pinned` setting warns about their combined length without removing them. Shift keeps the anchor private and leaves the file untouched. An optional `replacement` supplies a short outline hint. Check the location with `doc_outline` or `inspect`. If the passage changes or becomes ambiguous, check the source and pin it again. To keep the virtual section without pinning it, use `annotate` with its current lines and a summary. To delete it, use `annotate` with `lines="remove"` and an empty replacement.
