# Annotations and their connections

- Shared annotations
- Edit a mark
- Visibility and missing places
- Find and review marks
- Read the graph

## Shared annotations

An annotation has one ID, one Markdown body and one main row in the [map](map.md). Use it for an observation, a private TODO, a bookmark or a long explanation. Supply text, at least one place, or both. Keep independent thoughts separate even if they concern the same line. Combine places when they help answer one question. A procedure belongs in a [skill](knowledge.md#supplement-an-installed-skill).

Shadow Docs supplies navigation. Shadow Code checks selected evidence. Both use the same connections. The map shows a short lead and a review marker when needed. Open the ID for details. A referenced document keeps its own description and outline.

For example, preview this annotation.

```text
shift_record(action="prepare", annotation="new",
  replacement="A passing suite may skip the browser tests. Check the report.",
  places=[
    {path:"docs/development.md",routeOnly:true,note:"How to enable browser checks"},
    {path:"tests/browser.ts",symbol:"shouldSkip",focus:true,note:"When the suite is skipped"}
  ])
```

Read the preview. After checking the sources, repeat the same fields with `action="annotate"` and the returned `n-` revision. If the reply was lost, retry that exact save. A new preview authorizes an independent annotation even when its text matches. A retry after an intervening change or deletion reports a conflict.

## Edit a mark

- Read `shift_read(annotation="#42")` for the full text, numbered places and current revision. Use `shift_read(name="#42", numbered=true)` for [line edits and draft recovery](record-edits.md). Use `section` to read a heading and its children.
- To add places use `annotation="#42"` and `places`. To detach, include the current `r-` revision and `detach:[2]` at preparation. To replace a place, detach and add in the same preparation. Repeat with the preview revision to save. Omitted text and retained places stay in place.
- To remove a note use `shift_record(action="delete",annotation="#42",revision="r-a")` with the actual revision. Deleting one annotation leaves other notes at the same place intact. IDs are never reused.
- Main manages places and [evidence](source-checks.md). Verified editors can create a text-only annotation and improve existing shared text. Other helpers report findings to main. A change notice attributes an edit only when Shift can verify the observed transition.

A claim can use the same selection only once. For example, `lines:"3"` and `lines:"3-3"` select the same place. If the line moves, detach its old number and select the current range in one edit. A unique match keeps the place and edge IDs. Separate claims may use the same place with independent evidence.

A place can refer to a whole file or use `lines`, `section`, `symbol` or a JSON `pointer`. Use `name:"glossary"` for the glossary. Give an exact heading path in `claim` to scope the evidence to one part of the annotation. Without it the whole note is the claim. Use `routeOnly:true` for a reading suggestion. Changing a label or navigating to a file never verifies a claim. Choose up to three precise starting points per claim with `focus:true`. Keep a sixth place when omitting it could hide an important change.

## Visibility and missing places

A reader must have access to every place. One restricted place hides the entire note, including its title, counts and reverse links. A missing file keeps its connection. Check the branch and restore the source or choose the intended replacement. A unique move can retain identity. Ambiguous matches require inspection. A source match only reports the saved evidence. It cannot establish that the conclusion is true.

## Find and review marks

Use `shift_read(annotation="annotations")` for the index or `shift_read(annotation="at",path="src/check.ts")` for one file. Use `name="glossary"` instead of a path for terms. Ordinary reads can point to nearby notes. Numbered reads leave the text ready for editing.

For pending notes, call `shift_read(annotation="review")`. Follow the supplied `after` cursor. The CLI equivalents are `sft annotations PATH`, `sft annotations --glossary` and `sft annotations --review`. Check the reason for each warning. Recheck evidence by [binding the claim](source-checks.md#bind-and-recheck-a-claim) after inspecting it. Repair a broken route independently.

## Read the graph

Use `shift_read(annotation="graph",name="#42")` for outgoing connections. Supply `path` or a returned place ID in `source` for reverse lookup. Omit filters for the visible graph. In the CLI use `sft annotations --graph '#42'` or `sft annotations --graph src/check.ts`. Quote IDs in a shell.

The result contains nodes and edges without article bodies. Node IDs identify annotations and selected places within their scope. Each edge has its own ID, a source, a target and a role in verification. Several claims can share one target and keep separate evidence. Map order, display labels and short heading addresses play no part in identity.
