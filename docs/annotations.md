# Connecting places with one note

- Shared annotations
- Edit a mark
- Visibility and missing places
- Find and review marks

A [file description](document-hints.md) helps a reader choose a document. A shared mark can connect that passage with another file, a knowledge record or a glossary term.

## Shared annotations

Use a mark for a connection the next reader could miss. Give the reader a question or consequence that the file alone leaves out. If reading the file already explains the point, skip the mark. Use one ID per question. Three to five places often suffice. During preparation Shift can suggest one visible mark that shares a place or caption. Keep separate questions even on the same line. A missing file keeps its place and ID. A restricted place hides its entire mark and leaves independent marks visible. Extend the existing mark when that reason stays the same. A caption can say what to notice or compare from any of its places. Omit paths already visible on the map. Give a note without places enough context to stand alone. Two marks can overlap without merging. Keep separate IDs when the reasons to open a passage differ. File descriptions, pins, knowledge links and source bindings continue to work independently.

For example, a check can be skipped when a setting is absent. The manual, the release procedure and the code each explain part of the decision. Connect them under the same question. The following names are illustrative. Read each place first.

```text
shift_record(action="prepare", annotation="new", places=[{name:"runbook:release",section:"Release → Checks"},{path:"docs/setup.md",lines:"8-9"},{path:"src/check.ts",symbol:"shouldSkip"}], replacement="Did the suite run? Check the setting and the test report before publishing.")
```

Repeat the same fields with `action="annotate"` and the returned `revision`. Use `shift_read(annotation="#42")` with the ID from the save receipt.

## Edit a mark

Use the returned ID in place of `#42`. Only main edits shared marks. Include the final caption in `replacement` at preparation and repeat the exact edits with the returned revision. A caption change keeps the previous evidence for retained places. Independent preparations can be saved in any order. Each has a unique revision and receives its ID at the first successful save. Two preparations with identical text and places still create two marks. A preview can abbreviate a selected passage. Check the full source for context. A stale edit requires another preview.

- To make a standalone note, supply a short `replacement` with no places. A connection between places can stand alone when the reason is clear from their titles. Each mark has one common line of up to 1,000 characters.
- To extend a mark, prepare with its ID and just the additional places. Use a project-relative `path`, a knowledge `name` such as `runbook:release`, or `name:"glossary"`. Choose the entire file or one [source selection](source-checks.md#check-knowledge-against-project-sources). Example additions are `{path:"src/check.ts",symbol:"shouldSkip"}` and `{name:"runbook:release",section:"Release → Checks"}`. A section is a full heading path. Use lines for a passage without a real heading. A whole binary file can be marked by its bytes without interpreting its contents.
- To change the question, supply `replacement`. Omitting it keeps the text. An empty string clears the text when at least one place remains.
- To remove the second place, prepare with `detach=[2]` and the current revision from reading the mark. To replace or recheck it, include its new selection in `places` in the same call. Check the detached and added places. Save using the preview revision. Numbers refer to the order in the current mark, even when lines moved. Changing the text or adding a place leaves the other baselines alone.
- To remove a whole mark, use `shift_record(action="delete", annotation="#42", revision="n-…")` with its current read revision. Removed IDs stay retired.

To connect a document and a term, use `places=[{path:"docs/setup.md",section:"Setup → Retry"},{name:"glossary",section:"Glossary → Retry"}]`. Use the actual full heading path, or omit the top heading if the glossary has none. Give just `{name:"glossary"}` for the whole glossary. A change to the term can put the mark under review. A restricted place hides the entire mark.

## Visibility and missing places

The map lists a common ID with its places. Use `shift_read(annotation="annotations")` for the visible list and `shift_read(annotation="#42")` to see individual states. Reading the whole file shows all its visible IDs. Reading a section shows marks on the whole file and marks whose current ranges overlap that section. If Shift loses a range, the mark stays available for review on the file and the map. When another place on the same mark changes, matching sections still show the ID with `review`. Numbered reads keep the original lines.

A missing place remains attached even if it was the last one. Readable, unchanged evidence can match again when it returns. After restore to a different working tree, verify each place again. A change calls for checking the relationship. Other matching places can still contain outdated advice. If any place is outside the shared access rules, Shift withholds the common note as well.

## Find and review marks

Each reader gets a notice when a mark is added, edited or becomes unavailable. Moving an unchanged passage is silent, even if another place still needs review. Editing the mark while a place is broken keeps the warning and its location. When the last problem clears without editing the mark, Shift reports the recovery separately. A mark with a restricted place stays hidden.

To **find a mark again**, choose by place or by state. These queries leave the map history alone, even when the map was already read in full.

- `shift_read(annotation="at", path="src/check.ts")` finds marks attached to that exact file, including lost selections. This query and `sft annotations` also accept a leading `./`. A mention in the caption does not count. A matching line here can still have a problem at another place.
- `shift_read(annotation="at", name="experience:build")` or `sft annotations experience:build` lists marks on a knowledge record.
- `shift_read(annotation="at", name="glossary")` or `sft annotations --glossary` lists marks for the active glossary, including individual terms.
- `shift_read(annotation="review")` selects marks with any place outside `match` or `moved`. Shift preparation lists pending IDs when they fit. Go straight to a known ID for the revision and numbered places. Neither query confirms a claim.
- These lists show up to ten rows in numeric ID order within a text budget. An oversized row points to the full mark. Follow the returned call, for example `shift_read(annotation="at", path="src/check.ts", after="#19")` or `shift_read(annotation="review", after="#19")`. Results start strictly after that number, even if the mark was deleted. This is a live list. Start again to catch earlier IDs that entered review while you were working.
- In the CLI use `sft annotations src/check.ts` or `sft annotations --review --after 19`. JSON includes the visible total, review count, items and the last displayed ID as `next` when more remain. Use `sft sources` separately for claims with explicit source bindings.

After a rejected edit, reread the mark and locate the intended place by its path and selector before preparing another detach. Place numbers can change. If the storage process never started, check the runtime. If a creation reply is lost, repeat the same `annotate` call with the same revision. A completed creation returns its original receipt without refreshing evidence or creating another mark. This works while the mark is unchanged in the same working tree and access and settings still match. A later edit or deletion invalidates the retry. Shift retains an operation fingerprint, ID and initial revision even after deletion to prevent an old save from recreating the mark. The receipt contains no caption or source text. If the revision is lost or a retry fails, check by ID or place before preparing another creation. List all marks for a text-only note. For an uncertain edit or deletion, check the mark by ID first.
