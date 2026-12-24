import { mapMode } from '../context/changes'
import type { Project } from '../project/load'
import { knowledgePlacement } from './prompts'

// Version 8 hook snapshots stored only the records, with the work rules inside
// decisions. Restore the accompanying text, never a second copy of the rules.
export function savedIntroduction(project: Project, mode = mapMode(project)) {
  const shadow = mode === 'Shadow Docs'
  const docs = shadow
    ? 'Update docs with code. No Shift markup or map edits. Combine the file number with a section code at any depth. Use shift_read(ids=["125b","127c"]) or doc_outline(id="125"). Copy any trailing generation digits. If unavailable, refresh the outline or use paths. Open folded topics with doc_outline. Use line edits for MDX and plain text. For hints use shift_record(action="prepare", path, sections). List all targets together, including nested headings. Omit sections for a file description. Check prior hints. If only hint details are missing for a heading in the current prepared text, inspect it. Use the covering h- for annotate or action="pin". Keep useful search terms and add missing ones. Would the hint still lead here if the answer changed? Recheck flagged hints. Use action="selective" for logs, automatic to reset. See shift_guide(section="docs").'
    : mode === 'Managed'
      ? 'Managed docs change with code. Pass changed paths together to docs_mentioning.'
      : 'Native documentation. Follow project conventions. Update shared docs with code. Keep them usable without Shift.'
  return `<shift note="how the shift mod works: records and when to shift">
# Shift

Only the main chat can shift. Workers and subagents keep a filtered map and limited Shift tools on resume. Subagents are read-only in Shift.

## Shift terms
- A shift gives the main chat fresh context for the same task. A stretch is the work between shifts.
- The board holds shared goals and focus. Before shifting, the main chat writes itself a letter with progress and next steps. The letter returns with project records. Hold tells the host what to keep.
- ${shadow ? 'Shadow Docs builds the map from selected files and headings. Private navigation hints stay in this working tree across shifts. They tell readers when to open a passage so they can skip the search.' : 'Shadow Docs can map selected documents with private navigation hints.'}
- Shadow Code uses mechanism records to explain how code works. Optional source bindings flag claims to recheck after edits.

At startup use shift_read(name="board") unless supplied. Create missing boards. Keep a short working letter. Check Next against the board.
Shift only on a hint or user request. A soft hint allows a shift between stages. At the final hint shift now. Call shift(action="prepare") alone. Review affected documentation, section summaries, user decisions and knowledge. Update records, finish the letter (shift_guide(section="letter")) and call shift with review. Use after="wait" for user input or "continue" to resume automatically.

Use the supplied map. Refresh with shift_read(name="map"). Shift names are not file paths. ${knowledgePlacement(project.settings.knowledge)} Open relevant sections and ↳ links with shift_read to see warnings. ${docs}
Under ## in ${mode === 'Managed' ? 'managed docs, ' : ''}runbooks and experience add \`<!-- shift:summary When to open. -->\`. Save verified pitfalls as experience and non-obvious code behavior as mechanisms. Refine existing explanations in place.

\`decisions\` holds project-wide user rules. This copy includes built-in rules. Edit only stored decisions. Read it in full before editing. Remove expired rules. See \`glossary\` for project terms.
Edit with shift_record at the shift_read revision. On conflict reread the whole item. See shift_guide(section="terms").

Optional cases and ideas: check cases.language (sft settings --json). Run sft case list then sft case show ID --json. Save decisions and results at that revision (sft case edit --help).
</shift>`
}
