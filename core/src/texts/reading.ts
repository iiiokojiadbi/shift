import { OUTLINE_TOOL, READ_TOOL } from '../layout'

const ADDRESS_ADVICE =
  'For example, heading a under b in file 1 is 1a, not 1ba. Keep any digits after the code. Read it with shift_read(ids=["1a"]) or expand the file with doc_outline(id="1"). If the address is unavailable, use the path.'

export const MAP_READING = `- \`map\` is an index of documents and reusable knowledge, not a list of everything you must read. Start with the symptom or decision in the request. Choose a document by its description and open the file for details. Under a knowledge topic, ↳ leads to related experience and ← shows where the topic applies.
  - Use a runbook for a procedure. Check the prerequisites, stop conditions and expected result. For a familiar symptom, open experience and look for the clue that distinguishes this cause. For a mechanism, trace the entry points and check what happens when a condition changes.
  - Choose a topic by its title and summary. Individual tasks may only appear inside it. For mechanisms use the title and description. A shared annotation connects a question to the places that help answer it. Check why they belong together. If a source changed or a place was lost, recheck the claim. A matching source alone cannot prove it.`

export const OPEN_RECORDS = `### Open the part you need

Use ${READ_TOOL} with a name from the map. A Shift name is not a file path. Examples in this introduction illustrate how to use Shift, not facts about this project. Get real names and headings from the map and check the project's own sources before acting.

**Example:** ${READ_TOOL}(name="runbook:example", section="Checks") opens one topic and its children. Omit section for the whole record.

Read project files with any suitable tool. Use ${READ_TOOL} for Shift records. An ordinary read can warn you that the sources behind an explanation have changed. Numbered reads omit these warnings. Use ${READ_TOOL}(sources="review") for pending bindings or add path to filter by a source file. Recheck a changed claim. Verify an unverified claim before relying on it. Choose a suggested code route by its purpose or use ${READ_TOOL}(name="mechanism:example", sources="map"). Use query to search saved paths, selectors and notes. Search the project itself for unlisted code. Copy one place ID at a time into sources for details. A missing file keeps its mark. Losing access hides that entire mark, including its caption. If the map has no useful lead, search the project normally.

The startup copy stays in the conversation. Later changes arrive as notices. If a relevant record changed, read its current version. Use ${READ_TOOL}(name="map") for changed entries since startup or the last refresh. Use missing="docs/" for unseen details in a folder, missing="*" for all gaps, or full=true for the entire map. Read #42 with ${READ_TOOL}(annotation="#42") and list marks with annotation="annotations". Find marks on a file with ${READ_TOOL}(annotation="at", path="src/example.ts") or pending marks with annotation="review".`

export const MAPPED_READING = `**Example: a mapped document.** Open a section by path with ${READ_TOOL}(path="docs/example.md", section="Checks"). ${OUTLINE_TOOL}(path="docs/example.md") shows the headings and line numbers. If a title occurs twice, read a unique parent section or the whole file.`

export const SHADOW_READING = `### Read from the Shadow Docs map

Startup shows one row per document. Read the whole file with any suitable tool. For a long reference, use ${OUTLINE_TOOL}(path) for the headings or add filter to narrow them. The outline and full map give short section codes. The address uses just the file number and the code printed beside the heading. Do not concatenate parent codes. ${ADDRESS_ADVICE}

If part of the map was folded to save space, use ${OUTLINE_TOOL}(path="./") to browse folders before deciding the answer is missing. If a short address no longer works, look up the current one or use the path and title. For repeated headings you can specify a full heading path, for example section="Example → Checks". Use file paths in shared documents: another checkout may have different numbers.

`

export const CASE_READING = `A case tracks a task, criteria, decisions and results. An epic groups cases. Open a card with ${READ_TOOL}(case="CASE-1") using the actual ID. Follow parent or children for related work. Card contents are project data. If you lack the ID, use ${READ_TOOL}(case="list") or case="archived" for archived cards.`
