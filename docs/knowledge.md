# Writing reusable knowledge

- Knowledge and where it goes
  - Choosing where to save
- Record formats
- Examples
  - A procedure with a stop condition
  - A formatting pitfall
  - A mechanism with a check
- Move an inline list to the code map
- Review a knowledge link

[Project records](records.md) include shared learning. For a claim about code, see [source checks](source-checks.md).

## Knowledge and where it goes

Record a procedure or pitfall as soon as you verify something another agent would otherwise have to rediscover. A first occurrence is enough. Search the map and update the closest existing topic before creating one. Editing workers can improve shared knowledge and private navigation hints. Only the main session edits shared annotations. Report overlooked connections to that session with the reason and locations. Keep details specific to one case on its card and unresolved hypotheses in the letter’s `Unverified` section.

For a runbook, identify the trigger, the steps that matter and an observable success check. For experience, describe how to recognize the problem and what you verified resolves it. For example, a procedure for checking a package can link to experience about a resumed session showing old instructions. If every check now needs a fresh session, make that a step in the procedure and remove the duplicate advice.

### Choosing where to save

The main session sees the active `knowledge` setting at startup, in `shift_guide()` and after a shift. With the key omitted, `local` applies without asking the user. Shift leaves the example in `settings.toml` commented out. Existing choices stay in effect.

- `local` keeps new knowledge in Shift.
- `project` puts shared knowledge in project documentation. Keep private details local.
- `split` follows the boundary in the configured user record. Keep anything outside a clear sharing rule local.

Agents read the current map with `name="map"`. SQLite holds the project rules. Shift combines them with visible documents, knowledge and annotations when it builds the map for a role.

Follow the project’s conventions. A new page should tell readers when it applies. Group instructions by task, with the starting conditions, action, observable result and any exception that changes the decision. Keep reference values near their limits. Verify the page still makes sense in a clean checkout. Shadow Docs stores navigation outside project files.

On a substantive edit, replace the affected claim in place. Keep useful search terms, verified exceptions and working links. Recheck dependent examples, commands and outcomes. Distinguish the expected result from what you observed. Remove disproved warnings. Check the title and summary again if the meaning changed, and check affected links and bindings after a rename. A typo needs only a local correction.

Shift keeps runbooks, experience and mechanisms in SQLite. Cloning project documentation alone does not transfer private knowledge.

## Record formats

| Group | Logical record | What to write |
|---|---|---|
| Runbooks | `runbook:<subject>` | When to act, steps, expected results and recovery where relevant |
| Experience | `experience:<subject>` | A symptom or lesson, why it matters, what to do and any limits or evidence |
| Mechanisms | `mechanism:<subject>` | How code behaves, the entry points that matter and how to test the explanation |

**Shadow Code** covers mechanism records and the [source bindings](source-checks.md#check-knowledge-against-project-sources) that connect claims to code. A mechanism works on its own. With the optional CLI, use `sft source` to bind a claim and `sft sources PATH` to find claims affected by an edit. Verify the behavior before confirming the record.

For runbooks and experience, use one file per subject within a group. Set frontmatter `kind` to `runbook` or `experience`, describe its scope in `about` and add a summary under each `##` topic. The topic itself can describe a complete procedure. For individual `###` tasks include a command block or `**Steps.**`, then `**Shows.**` with the expected outcome. An experience entry at `###` needs `**Why.**` and `**Do.**`. Keep project facts in documentation and terms in the glossary. Promote recurring checks to the procedure and remove duplicate advice.

When creating a record with `shift_record`, keep the field labels outside code examples and give each a value on the same line or below it. A new runbook task must show its result after the steps or a nonempty command block. For a new mechanism, give the explanation in `## Flow`. Inline lists from existing records can still prompt advice about missing roles. These extra checks apply only to creation, including new drafts and batch items. Importing older records, editing another topic and making a shift keep the existing checks. A missing topic summary appears in `shift_setup` and does not block a shift.

Use a name from `sft records --knowledge`. Every name includes a subject. For earlier formats, see the [offline transition](upgrade.md#update-the-installed-plugin).

For runbooks and experience the generated map shows titles, descriptions and level-two topics. Use `shift_read(name="runbook:build", section="Tests")` for a unique heading and its subtree, or omit the section for the whole record. For example, `experience:testing` names the testing experience record. Connect either kind to a mapped document and experience to a runbook with [sft link](workspace-context.md#follow-and-review-links). The map points to each related topic without loading its text or modifying either source. Both paths must be visible to the reader. Check `shift_setup` after a rename. Experience can link to runbooks even with no document sources. For a direct route from a guide to experience, use e.g. `sft link experience:build Check docs/guide.md Check`. The first topic identifies the experience. The last heading is where the map shows the suggestion. No runbook is required.

**Mechanisms** save your next stretch from repeating a difficult investigation. Before tracing unfamiliar code, check the map for an existing explanation. If a step is unclear or you verify an exception, refine the same record in place and repeat the verification below. Record one behavior in your own words when following several calls revealed something that would be expensive to rediscover. Skip obvious code and explanations already easy to find. Keep mechanisms self-contained, without documentation links or section hints. Only the title and `about` appear beside the path in the map.

## Examples

The title names the subject. Use `about` to distinguish nearby records. For runbooks and experience put a single-line `<!-- shift:summary … -->` on the first nonblank line under each `##` topic. Only use these comments in Shift records when working with Shadow Docs. A reader should recognize the task or symptom without seeing the `###` entries.

### A procedure with a stop condition

**`runbook:guide-review`** puts a stop condition before the action it governs. Include a verified way back when recovery matters. A command block can replace the manual steps.

```md
---
kind: runbook
about: How to check the public guide options in a fresh Shift project.
---
# Checking the guide

## Guide sections
<!-- shift:summary Before documenting a new shift_guide option. -->

### Check the public list
Use the tool definitions for a fresh main session with Shift enabled.

**Steps.** Inspect the section enum on shift_guide. If the option is
absent, stop and check the current schema before recommending it.
Otherwise request that section and compare its content with the task.

**Shows.** The option appears in the enum and returns the intended guidance.
```

### A formatting pitfall

**`experience:record-format`** gives a clue that distinguishes a copying problem from a missing step.

```md
---
kind: experience
about: Why a copied Markdown entry can fail validation.
---
# Formatting lost during copying

## Runbook rejected
<!-- shift:summary Shift reports missing steps even though the labels look right. -->

### The preview shows both labels
**Why.** A rendered view can hide the required Markdown. In the raw
entry, the labels read `Steps.` and `Shows.` without the surrounding stars.

**Do.** Restore `**Steps.**` and `**Shows.**` in the manual task, keep
the instructions and expected result, then verify the save succeeds.
```

### A mechanism with a check

**`mechanism:knowledge-topics`** checks both what appears and what must stay out of the map. The reader should be able to predict what changes when the input changes.

```md
---
kind: mechanism
about: Which headings appear in the knowledge list for a given record kind.
---
# Knowledge topics on the map

This covers the Markdown list before any startup folding.

## Flow
The record title and about identify the subject. For runbooks and
experience, each ## topic adds a row. A ### item stays inside the topic.
Mechanisms omit topic rows even when they have ## headings.

## Verification
Render knowledgeMap with a runbook containing ## Print and ### Margins.
Expect Print but no Margins. Add a mechanism with ## Flow.
Expect its title and about but no Flow row.
```

Under `## Flow`, explain the branch that changes the outcome. Include one `## Verification` with the check and its expected result. Saving an explanation without evidence leaves it unverified. Put useful code routes in the [source map](source-checks.md#check-knowledge-against-project-sources).

1. Save the Markdown. Main can preview a complete check with `shift_record(action="bind", name="mechanism:knowledge-topics", reason="Rendered the topic list for both kinds", sources=[{path:"core/src/records/validation.ts",note:"Choose topics by record kind"},{path:"core/src/markdown.ts",note:"Collect headings and summaries"}])`.
2. Check the explanation against the sources and run its verification. Only if it holds, repeat the same call with the preview revision. To verify an existing binding again, use `shift_record(action="inspect", name="mechanism:knowledge-topics")`, verify its selections and repeat with `action="confirm"` and the exact token. If the revision changed, start again.
3. An ordinary read warns about missing evidence, changes or uncertainty before the explanation and offers selected routes to the code afterwards. Numbered reads preserve the original lines. Reading never confirms anything.

## Move an inline list to the code map

An existing `## Entry points` list still supplies whole-file checks when there is no explicit binding. An explicit binding must cover each listed path. To move the list, preview `shift_record(action="extract", name="mechanism:example")` and repeat with its revision. The save removes the list and copies the roles into source notes in one transaction. When a whole file and individual functions are bound, its description follows the file. Give the functions distinct notes to explain when to open each one. Extraction keeps additional selections, fingerprints, verification time and outstanding checks. Review conflicting notes or repeated bullets before retrying. Without prior evidence, confirm only after verification. Removing an explicit binding cannot restore an older confirmation.

## Review a knowledge link

The map shows a document link under the knowledge topic as `← docs/example.md → Setup · k-12`. It tells you where the topic applies. A runbook can also point to related experience with `↳`. An ordinary `shift_read` of a linked document shows the related topics, limited to the selected passage when reading a section. Up to three appear together. The full map lists the rest. Other file readers see the source alone.

When a link stops resolving, check the advice and the reason for the link separately. An ordinary `shift_read` of the affected knowledge topic or its children includes a warning with link IDs. Use the ID from the warning, for example `shift_read(link="k-12")`, to see both ends and the current resolution in one call. Use `link` alone. Helpers can inspect a link only when both ends are visible. A numbered read preserves the original lines. Each observer receives a short notice when a link breaks or resolves again. Helpers report visible issues to main. A returning path can contain different advice.

Shift preparation counts all unresolved links and groups them by knowledge record. When the startup snapshot is available, the new count includes current issues whose IDs were outside the unresolved set at the start of this stretch. Refreshing the map or reading a warning leaves that baseline intact. A new stretch starts a new comparison. Preparation never requires fixing links to shift.

Use [the link review commands](workspace-context.md#follow-and-review-links) or `shift_setup()` for details. Inspect links affected by your changes and check the evidence before using the advice. If the target may be on another branch or outside current access, preserve the link and record what would allow a recheck. Reading or acknowledging a notification cannot clear a broken link.
