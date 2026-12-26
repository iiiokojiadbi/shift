# Source maps and evidence

- Check knowledge against project sources
- Navigation and evidence
- Bind and recheck a claim
- Starting points
- Claims and selectors

Choose a [knowledge record](knowledge.md) or a section of a project document. For a note that connects several places, see [shared annotations](annotations.md).

## Check knowledge against project sources

**Follow a notice.** A `review` means the claim or its evidence needs another check. An `unverified` claim lacks a usable baseline here. Establish the evidence before relying on it. A broken code route affects navigation separately. Each reader gets a notice when the state changes, including a switch between the two pending states.

When at least three claims need review because of one source file, Shift groups them by file. Several selections in the file count once per claim. An edited explanation or another affected file keeps that claim separate. Broken routes form their own groups. Helpers without tools can report the source to the main chat.

Use `shift_read(sources="review", path="src/loader.ts")` to list pending bindings that use that file. Omit `path` for all visible pending bindings. This is a current list, so it can include earlier problems and other causes. Each result gives the call to open the claim's map. Follow `Next` for another page. If the list changes, start again. This read cannot confirm anything or clear notifications. Use `sft sources --review` for the CLI inventory, which also checks cases and mechanisms without explicit bindings.

Keep one independently checkable claim per record or section. Ask which change to a place would invalidate the claim, and whether the reader needs a route to it. Existing document links may be enough for navigation. For “all implementations”, check the registry or a test that discovers new members. Otherwise name the implementations you checked.

**Find the code.** Use `shift_read(name="mechanism:example", sources="map")`, or choose a document with `path` and the exact bound `section`. A whole mechanism can offer up to three starting points after the explanation. Choose the one that answers your question. The requested map lists up to 20 places per page, with fewer for long entries. Follow `Next` for the rest. Problems come first when browsing. Search the saved paths, selectors and notes with `query="retry"`. Exact selectors and filenames take precedence over mentions in notes. If the phrase is absent, Shift labels the partial results and ranks them by the number of distinct search words found. Ties favor more exact names, then an adjacent word pair. The search covers declared places only. Without a chosen starting point or after an empty search, a large map offers filenames. Copy an ID into `sources` for details. Opening a precise selection can return a bounded excerpt from the checked bytes only while the claim matches. Reopen the map after a binding edit. A hidden place hides the entire binding.

## Navigation and evidence

**Choose the role.** A source checks content by default. Add a one-line `note` to explain a useful route. Use `routeOnly: true` for navigation alone, for example a test that helps reproduce the problem. Losing this route is reported separately. A route by itself cannot earn a match. To change one note, preview `shift_record(action="label", name="mechanism:example", source="ID", replacement="Retry after acceptance")` using the returned ID and repeat with the revision. An empty replacement clears a note. Set `focus` to change priority. These edits keep the evidence and its original time, even during review.

## Bind and recheck a claim

**Save a check.** The main agent can use `action="bind"` with a name or path and optional exact section as in the [mechanism example](knowledge.md#a-mechanism-with-a-check). Preview and repeat with the returned revision. Supply the complete list and reason. An empty list removes the binding. When a list grows past five places, review the additions and any visible overlap in the preview. Keep a sixth independent handler if changing it alone could break the claim.

Use `sft sources src/auth.ts package.json` before editing code to find claims that rely on either file. Supply one or more paths. A claim appears once even when several paths match. Pass a record path instead to see what supports that record. Use names from the map, e.g. `sft sources experience:build`. A bare `runbook` selects a project file. Omit the path for all visible bindings. Use `sft sources --review` for claims needing review followed by unverified claims, including mechanisms without explicit bindings. Keep `--focus` separate. Neither filter detects a false claim already present when the evidence was saved. Add `--json` for individual results. Each row gives the last verification time and recorded reason when available, the state of the claim and the current location and state of each source. A match means the selected evidence still agrees with the last check. Undeclared dependencies and behavior still need judgment.

For example, the extension loader can depend on one manifest key and one function. A package version bump leaves both selections intact. After reading the claim, prepare this JSON outside the checkout.

```json
{
  "path": "docs/setup.md",
  "section": "Setup → Loader",
  "reason": "Started a clean profile and checked that the selected entry registered the expected tools.",
  "sources": [
    { "path": "package.json", "pointer": "/omp/extensions" },
    { "path": "src/loader.ts", "symbol": "registerTools", "focus": true }
  ]
}
```

1. Run `sft source --from FILE` or pipe the JSON to `sft source --from -`. Preview the selections and their line numbers.
2. Check the current claim against every source and perform the verification described in the reason. Record what you actually checked. Keep secrets out of the reason.
3. Repeat the same input with `--revision REV` from the preview. A conflict requires a fresh preview and review. Saving replaces the entire source list for this claim. To remove it, preview and apply the same path and section with `"sources": []`.
4. Recheck with `sft sources src/loader.ts`. For a changed source, verify the affected claim, correct it if needed and repeat the preview and confirmation. Reading never confirms.

For an existing binding, `sft source --recheck PATH [SECTION]` previews its saved reason and selections. Use the claim name or path and the exact bound section. For example, `sft source --recheck docs/auth.md "Users → Refresh"`. Check the full claim and the selected sources, then repeat with `--revision REV`. Verified line ranges follow moves. If a range cannot be located, the reason changed or a different selection is needed, use `--from` with the complete new binding. A preview never confirms a claim.

## Starting points

**Shadow Code starting points.** Choose up to three precise selections per binding with `"focus": true`. Leave this out unless a future reader would benefit from starting there. Use a mechanism or a section of a runbook, experience record or mapped document as the explanation. Keep the other dependencies in the same binding. All checked dependencies participate in verification, including those outside the starting points.

An explicit `shift_read` of a knowledge section or a mapped document section shows up to three distinct starting points per response, direct selections before nested ones. This limit also covers batches. When equally direct claims point to the same selection, the verified claim supplies the link. Each affected claim keeps its own warning. Read a specific section to see its points. Whole project documents omit the list. Source warnings are separate. They include affected parent sections and file-wide claims, skip known siblings and flag a lost section boundary at file level. A stale claim cannot supply a trusted line number. Numbered reads preserve the source. Use `sft sources --focus` for the [code map](workspace-context.md#mechanisms-and-the-code-map) or add paths to narrow it. The map comes from these bindings alone. Opening source files triggers no navigation messages. Removing a selection or binding also removes its starting point.

## Claims and selectors

**Claims.** Use the top-level `path` in `sft source` for a knowledge name, the path of a mapped document, or `glossary`. Nested `sources[].path` entries always refer to files. A leading `./` is optional for file paths. Omit `section` for the whole file or use an exact full heading path, including the top heading. Each topic or term can have its own evidence. A mechanism with an inline list requires coverage of those entries until extraction. Section checks supplement the mechanism's own verification. The report also lists older mechanisms by their whole-file entry points. See their Verification section for the original check. For a case, use e.g. `"path": "case:CASE-5", "section": "decision"`. Supported fields are `title`, `description`, `criteria`, `decision` and `summary`. Check them through the CLI. Moving or archiving a case keeps its ID.

**Sources.** Select ordinary UTF-8 project files by relative path. Leave out linked, excluded, private and always-loaded files. Use one selection per source and repeat the path for additional dependencies.

| Selection | What Shift compares |
|---|---|
| Path only | The whole file |
| `pointer` | The exact JSON value at a JSON Pointer such as `/scripts/build`. Duplicate keys are rejected. |
| `symbol` | A unique top-level JS or TS declaration and the file's static imports. Include local helpers separately when they matter. |
| `section` | A full Markdown or MDX heading path, its contents and reference dependencies |
| `lines` | A unique text passage, initially selected by one-based inclusive lines such as `"7-12"`. For JS and TS this includes enclosing top-level statements and static imports. Expand short passages if their context is insufficient. |

A move can keep a match. An unavailable, changed or ambiguous selection calls for review. Shift stores private fingerprints and the explanation without copying source bodies into the map. The ordinary record checks report changes in review state separately to each reader. Direct reads of a record can also warn about pending checks. Source review is independent of the navigation hints shown by `sft docs review`. The CLI checks case fields separately so ongoing work and shifts never require the case database.

When several claims recover in one check, Shift summarizes them on one line. It counts matching evidence and restored routes separately. One claim can count toward both totals. A single recovery names the claim. New warnings appear above the summary, grouped by shared cause when possible. A claim can regain its routes while its evidence still needs review. Use `sft sources PATH` to check current details. The summary does not certify the advice.
