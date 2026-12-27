# Reading and editing records

- Read a revision
- Batch reads and partial results
- Edit one or more targets
- Replace text or recover a draft

Start with the [record names and locations](records.md#layout). A numbered read supplies the revision for a text edit. For private navigation use [hint preparation](document-hints.md) instead.

## Read a revision

For a named record, copy the `r-` revision exactly as returned by `shift_read` or `shift_record`. The tools omit leading zeros, so a letter might have revision `r-d`. A full 16-digit hexadecimal revision from an earlier session still works. The archive and backups keep the full value.

If the tool reports an invalid revision, check the value you copied. A partially padded or overlong value is invalid. If the record changed, reread it and reconcile the edits before retrying. For `apply` and `discard`, use the draft's base revision from `checkout` or the keys returned by `drafts`. Keep the returned file path intact.

For an existing mapped project document, the main session can call `shift_read(path="docs/records.md", numbered=true)`, then `shift_record(action="replace", path="docs/records.md", revision=..., lines="7-12", replacement=...)`. The file stays authoritative. The editor and tool share the latest content digest and a random revision in a private SQLite cache at `.shift/documents.db`. The first read of an older entry replaces its text with a digest and keeps its revision if the file still matches. Update all clients together. An older editor may restore a full text entry and invalidate an outstanding revision. A new read reconciles external changes and interrupted saves. After a conflict reread the entire document and reconsider the edit before retrying. The cache serializes Shift writers. External editors can still race the last disk check and rename. Private Shift records are outside the document editor. The document editor refuses symbolic links.

Use `shift_read(name="board", numbered=true)` to see the revision and numbered Markdown. Line 1 starts after the revision header. Blank lines count. A final newline adds no extra row. Omit `numbered` for the original Markdown and any source warnings. Use `section` for one heading or `sections` for several headings in a named record. A successful `replace` returns the name and saved revision on the first line. A change to `decisions` can add a [budget reminder](project-memory.md#decisions-glossary-and-map) below it. Reuse the revision while the text is known. To check one version use `list` with `name`. Read a complete topic with `section` or pass `sections` for several headings in one internal record. Each includes nested headings, once, in source order. Read the full user record before editing, and reread the entire item after any revision conflict.

For a long knowledge record, [filter its outline](map.md#browse-folded-files-and-folders) and copy a heading path into `shift_read(name="experience:build", section="Build → Tests → Timeout")`. A unique ending such as `Tests → Timeout` also works. An exact literal title takes priority, including any arrows in that title. If a title looks like a path to another entry, use the displayed short address. For edits, read numbered lines and use their revision.

## Batch reads and partial results

For a mixed batch use `shift_read` with `reads` instead of a single selection. Each entry takes `name` or `path`, optionally with `section` and `numbered`, or one `id` alone. For example, `shift_read(reads=[{name:"board"},{id:"125b"},{path:"docs/auth.md",numbered:true}])` returns the board, the topic and the numbered document. By default a failed read rejects the batch. With `partial=true` on either `ids` or `reads`, successful blocks and errors appear in request order. Malformed requests still fail as a whole. Access checks apply to every entry. The pi and OMP adapters tolerate empty single-file fields or a duplicate of the first read.

When a read returns several text blocks, each starts with its position and source, for example `--- [2/3] docs/auth.md → Refresh ---`. A failed partial read keeps its position as `--- [2/3] ERROR ---`. For `sections` in one record, the count covers the distinct blocks in source order after nested selections are combined. The revision appears once above them. Use only numbered source lines for edits. Headers and separators do not count.

## Edit one or more targets

Use `find` with `replacement` for one exact match in a named record. For several changes within one revision, use `edits` with either disjoint line ranges or distinct leaf sections throughout. Convert mixed changes to ranges from the same numbered read.

To replace several records or mapped files, put one entry per target in `shift_record(action="replace", targets=[…])`. Each entry accepts the same revision and edit fields as a single replacement. Shift checks the selection before the revision in both forms. If both are invalid, correct the selection and reread the record before retrying. For example, the following request combines a change to the board with two changes to a document.

```json
{
  "action": "replace",
  "targets": [
    {"name":"board","revision":"r-…","find":"Check links","replacement":"Verify the guide"},
    {"path":"docs/auth.md","revision":"d-…","edits":[{"lines":"4","replacement":"# Access"},{"lines":"9","replacement":"Run the check."}]}
  ]
}
```

Use only `action` and `targets` at the top level. Shift checks the request structure and access before writing. Each target saves all its changes together. A revision conflict leaves that target unchanged and allows other targets to finish. Check the totals and individual results, reread conflicting items and retry only outstanding changes. The same rules apply to [private hint batches](document-hints.md#private-hints-and-virtual-sections).

## Replace text or recover a draft

Use `replace` with one revision and `edits` to change several parts of the same record or mapped document in one save. Each entry supplies either an original line range and `replacement`, or a unique leaf `section` with `replacement` for its body or `append` for new lines. Use one addressing method throughout. Overlapping ranges and repeated headings fail the whole edit. Use lines for structural changes.

- To change whole lines, use `action="replace"` with the same name and revision, `lines="7"` or `lines="7-12"` (inclusive), and `replacement` containing only the new text. An empty string deletes those lines. The tool keeps the surrounding lines. If a save adds or removes lines, reread with `numbered=true` before the next line edit. Inserting two lines above line 12 moves it to line 14. Using the new revision with the old range can duplicate text or overwrite another passage.
- To rewrite a letter, take its revision from `shift_record(action="list", name="letter")` and call `shift_record(action="replace", name="letter", revision=..., lines="all", replacement=...)`. This saves the exact new text. To create a missing record, pass `revision="new"`, `lines="all"` and the complete `replacement`. Omitting the selection does not create it. If the revision changed, read the current record and reconcile before retrying.
- For a smaller change, pass a unique literal `find` instead of `lines`. An optional `section` title limits the match to that heading's body.

For a recoverable draft, use `checkout`, edit the returned file, then `apply` with its base revision. `drafts` finds interrupted edits for that name in this chat. A conflict or validation failure keeps the draft. Read the current revision, reconcile in a new checkout, then discard the superseded draft. Successful application removes the applied draft. If an editor replaces it during cleanup, the replacement stays at its path. An interrupted cleanup can also leave a recovery file listed by drafts. Compare its text with the current record and remove it after reconciliation. Shift uses the saved working letter. Apply any draft you want to carry forward before shifting.
