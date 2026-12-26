# Describing documents and sections

- Private hints and virtual sections
  - Prepare and save hints
  - Batch edits and virtual sections
- Review a changed hint
- Confirm several hints
- Pin a passage

Open a document from the [map](map.md) or give its project path. Record navigation hints privately so the project keeps its own formatting.

## Private hints and virtual sections

When you work on a large or folded document, explain what it contains and when to open it. Check hints marked for review against the source. Add summaries where they improve navigation. If unrelated topics are hard to find together, suggest separate pages and check links. Keep a single reference or generated file intact and use private navigation. Read-only helpers report gaps to the main session. Missing hints never block a shift.

If the right section was hard to find, **which words did you search for that were missing from the map?** Once you have checked the answer, use those words in a hint. Skip the hint if the heading already suffices.

A file description explains its scope and when to open it. A section hint helps find one passage. Improve only the route that was hard to find. A [shared annotation](annotations.md#shared-annotations) explains why places belong together. If the connection is already clear, leave it alone.

For example, a test fails only in a group. If the setup and reproduction sections are both easy to find but their relationship is easy to miss, one shared mark can say “Fails only in a group? Compare setup order with the reproduction steps.” If only the reproduction steps were hard to find, improve that hint. Add a mark as well only if the connection still needs explaining.

**If the answer changes tomorrow but this is still the right section, will the hint help someone find it?** Name a symptom or task. Keep distinctive search terms such as `E[42]`. Prefer “Session ends on retry? Check token renewal and reuse.” to “Retrying an old token ends the session.” Leave the current cause and instructions in the source. After an edit, consider new reasons to open the section even if the old hint is still true.

### Prepare and save hints

The main agent and workers with edit access can prepare a hint with `shift_record(action="prepare", path="documentation/backend/auth.md", sections=["Users → Refresh"])`. Check the numbered `source` and copy the entire `h-` revision from the same result. Use `shift_record(action="annotate", path=…, revision=…, section="Users → Refresh", replacement=…)`. The revision covers the returned ranges, including nested sections and passages entirely inside them. To save a description with this revision, include a nonempty named section hint in the same target. For a description alone, prepare with just the path.

If you intend to annotate, start with `prepare` instead of reading the same sections twice. Even for one heading, pass `sections` as a list. If you have a short address, use the path and full heading from `shift_read` or `doc_outline`.

- **You know the targets.** List them together, including nested headings: `sections=["Users", "Users → Refresh"]`. Shift returns the overlapping text once and reports both hints. Preparing just `Users` covers the nested text but may not show the hint for `Refresh`.
- **You notice another target later.** If you still have its complete, current source from the preparation and need only its hint details, use `shift_record(action="inspect", path="docs/auth.md", sections=["Users → Refresh"])`. Use the original covering `h-` to save, not the inspection's `a-`. Inspecting does not refresh a stale preparation. Prepare again if the target is outside the range, the source is missing or the context is incomplete. Resolve any ambiguous heading or missing dependency before saving.
- **You need only the file description.** Prepare with the path alone. Compare the current purpose with `previousDescription` when a change needs review.

Before replacing a hint, check `summary` or the `unverified` wording and the reason for review. Keep useful search terms from the old hint. For example, if a section still helps recover a renamed heading, keep that route when adding a symptom about a missing link. Save related hints together in one request.

Use `shift_read` for mapped documents and named records. `shift_record(action="confirm")` checks a named mechanism, not a document hint.

Each named section can have up to 4,096 lines and 262,144 UTF-16 units, including the heading and internal line breaks normalized to LF. Shift checks sections separately before combining ranges. If a section is too large, `prepare` returns the size and limit instead of source or revision for that file. Choose smaller headings with `doc_outline`. To read the entire parent for nested hints or pins, explicitly set `allowLarge=true` with `sections` on the request or its target. This does not raise the limit for a saved passage.

Prepare again after a save or conflict. Changes elsewhere in the file also invalidate the preparation. The revision ties the write to the response Shift formed. It cannot prove the host displayed every line or the reader understood it. A save receipt, a numbered source edit revision and an inspection alone cannot authorize a new hint. Do not use manual CLI confirmation to bypass a failed preparation.

Use `shift_record(action="prepare", path="docs/guide.md")` for the description alone. This returns the description, its review state and previous text when pending, counts and a revision without sending the source. Save with `action="annotate"`, the path, revision and `replacement` alone. In a batch give just the path for that target and save one description hint. This revision cannot authorize changes to sections, pins or heading selection.

For a planned description, prepare before reading the file with your usual tools. A change to the file or hints after preparation invalidates the revision. If you read first, the revision cannot detect a change before preparation. Reopen the current source when the purpose may have changed or you only know it from a handover. If you already know the document, you can save without reading it again.

When you already know the document, prepare just the named sections. The response includes the current or pending file description. To update it with a section hint, include one hint without a section in the same batch target. A description alone still uses path-only preparation. Every section you change must be covered by the prepared ranges.

Use `shift_record(action="prepare", path="docs/guide.md", full=true)` for the entire numbered source. Choose either `full=true` or `sections` on each request or batch target.

### Batch edits and virtual sections

Use `shift_record(action="inspect", path=…)` for the description, navigation revision (`a-`), counts and pending hints without the source. With `inspect` or `prepare`, pass `sections` for just those entries and file-wide counts, including `counts.review`. For all sections and earlier hints use `inspect` with `details=true` on a single document, or add `details=true` to a full preparation. Only current checked hints belong in the map.

An inspection revision still works for [startup selection](map.md#selective-startup) and removal. Use an empty replacement to clear a hint. If a heading disappeared, use its full title from the review list.

Prepare several documents with `shift_record(action="prepare", targets=[{path:"docs/auth.md",sections:["Users → Refresh"]},{path:"docs/recovery.txt",full:true}])`. Each result gives the requested preparation and revision or a file error. Save a description and several hints with one revision per file.

For one hint use `replacement`. For a batch, put `hints` inside each entry of `targets`, even for a single file. A top-level `hints` or `ids` passed to `shift_record` is invalid. If Shift rejects the arguments before saving, correct the request and reuse the preparation only if the source and hints are still current.

```json
{
  "action": "annotate",
  "targets": [
    {"path":"docs/auth.md","revision":"h-…","hints":[
      {"replacement":"Check session renewal."},
      {"section":"Users → Refresh","replacement":"Find token expiry rules."}
    ]},
    {"path":"docs/recovery.txt","revision":"h-…","hints":[
      {"section":"Retry","lines":"7-12","replacement":"Check recovery limits."}
    ]}
  ]
}
```

Use each section and description once per file. A failed hint leaves that file's entire selection unchanged. Other files can still succeed. Check the [individual results](records.md#layout). Keep pinning, startup selection and mechanism checks separate.

To name a passage in plain text, prepare with `full=true` and pass a unique title and inclusive lines. For example, use `shift_record(action="annotate", path="documentation/manual.txt", revision=…, section="Token renewal", lines="7-12", replacement="Check before changing expiry.")`. The same title works in the map, outline, web reader and `shift_read`. Use the current lines and an empty replacement to keep just the title. Use `lines="remove"` and an empty replacement to delete the virtual section. For a source edit, use the [document revision](records.md#layout) from a numbered read. If the edit moves lines, refresh the numbers before another edit or annotation.

## Review a changed hint

After a source edit, run `shift_record(action="inspect", path=…)` again. A file description covers the entire version. A section hint can stay verified when a passage moves.

Inspection reports the location (`exact`, `moved`, `changed`, `ambiguous` or `missing`) and hint state (`verified`, `empty` or `review`). Exact passages can survive line shifts and CRLF changes when their context and referenced definitions still match. A moved virtual passage needs at least one matching neighbor from the original selection. Without one, the only surviving copy could be an old example. Check the proposed lines before using the advice. A changed value, negation or link destination needs review. Each recipient gets a notice when a hint enters or leaves review. A fresh Shadow Docs map shows pending counts beside the affected files. If the budget hides details, use `shift_read(name="map", full=true)` to find the files. A child without Shift tools can report the pending review to the main agent. Reading a passage does not clear its review. Open `doc_outline` for the reason and any candidate lines. A `candidate` only suggests where to look. A virtual section under review cannot be read by name. Prepare the whole file to check its current lines. A real heading remains readable when its summary needs review. Use the prepared revision to [annotate](#private-hints-and-virtual-sections) or [pin](#pin-a-passage) the checked passage again. Ambiguous or missing passages never redirect a read. Returning to a previously annotated version restores its hints in the same tree. A restore elsewhere requires review. Identical text can have a different purpose on another branch.

Use `sft docs review` for all visible documents or `sft docs review docs/guide.md` for one. If a useful hint disappeared from the map, try `sft docs review --search "retry delay"`. This matches a literal phrase in pending titles and previous advice, ignoring case. It does not search the current source or older history. The `previous` field is **unverified advice**, not a quotation from the current document. Open the source before using it.

Inspection and CLI review include `checks` on pending section hints without needing the earlier file:

- `text` and `dependencies` compare the section and its recorded context separately. Dependencies include the heading path and referenced definitions, not external code. Missing or ambiguous ranges and suggestions for virtual passages give `unknown`. A legacy hint with no anchor reports `baseline: unknown`.
- `neighbors: changed` means the passage no longer matches its saved surroundings. A short answer between blank lines can need review even if only another section changed. With no saved neighbors to compare, it reports `neighbors: unknown`.
- `extraLines` means removing one group of `count` consecutive lines would reproduce the saved section text. `within` gives the inclusive line range to read. It can be wider than the group when repeated lines allow several placements. Check whether the addition changes the advice, even if the old words all survived.
- One addition can explain several nested hints. Shift checks each section against its own saved text fingerprint. `insertion: limit` means the search could not run to completion. Try just the section of interest or request it together with a smaller changed subsection.
- `wrapping: equivalent` means the same section matched after joining soft line breaks in plain Markdown paragraphs. Other lines and recorded dependencies must still match. New section hints can keep a private fingerprint for this check, not a copy of the text. An older hint may lack that fingerprint. Changes elsewhere in the file need not prevent this local match.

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

If `change.reflow` is true, the only change was soft line wrapping in a single plain Markdown paragraph under a heading. To carry forward the existing hint, use its full heading path and the revision from that preview:

```sh
sft docs confirm docs/guide.md --from earlier.md --reflow 'Guide → Setup' --revision REV
```

This rechecks both versions and confirms only that hint. It cannot confirm a file description, virtual passage, pin, MDX or plain text file. Review changes to wording, markup, code, references and other paragraphs manually.

## Confirm several hints

Run `sft docs review --json` for pending entries with prior text, reasons, candidate lines when available and a navigation revision per file. An empty title denotes the description. Read the current sources and select only entries you verified. Pass a JSON array to `sft docs confirm --from FILE` or pipe it with `--from -`. Use one object per file.

```json
[{"path":"docs/auth.md","revision":"a-...","description":"Check session renewal.","sections":[{"title":"Users → Refresh","summary":"Check token expiry."}]}]
```

Use the exact title. For virtual sections and pins, include current inclusive `"lines":"7-12"` and a `summary` string, possibly empty. A pin stays pinned. Resolve ambiguous matches separately. Omitted entries stay pending. Shift checks the settings, source and annotations again and saves each file's selection together without editing the source. A conflict leaves that selection unchanged and returns a nonzero exit status. Check `confirmed` and `conflicts`, reread the affected files and submit only outstanding work.

## Pin a passage

Check the numbered source from `shift_record(action="prepare", path=…, full=true)`. Use its revision in `shift_record(action="pin", path="documentation/manual.md", revision=…, section="Recovery rule", lines="7-8")` with a unique virtual title. The map shows the verified lines from the working tree. Pin only short rules needed on every task. The startup map keeps pins ahead of other hints and reports if even the paths and pins cannot fit together. Read the full map for omitted pins. The `max_pinned` setting warns about their combined length without removing them. Shift keeps the anchor private and leaves the file untouched. An optional `replacement` supplies a short outline hint. Check the location with `doc_outline` or `inspect`. If the passage changes or becomes ambiguous, check the source and pin it again. To keep the virtual section without pinning it, use `annotate` with its current lines and a summary. To delete it, use `annotate` with `lines="remove"` and an empty replacement.
