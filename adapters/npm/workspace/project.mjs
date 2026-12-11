// workspace/project.ts
import { execFile as execFile2 } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname as dirname3, join as join2, resolve as resolve2 } from "node:path";
import { promisify as promisify2 } from "node:util";

// adapters/npm/core/layout.ts
var MOD = "shift";
var TOOL = "shift";
var START_TOOL = "shift_start";
var READ_TOOL = "shift_read";
var RECORD_TOOL = "shift_record";
var GUIDE_TOOL = "shift_guide";
var HISTORY_TOOL = "shift_history";
var STATUS_TOOL = "shift_status";
var SIZES_TOOL = "shift_sizes";
var SETUP_TOOL = "shift_setup";
var OUTLINE_TOOL = "doc_outline";
var MENTIONS_TOOL = "docs_mentioning";
var RESUME_COMMAND = "unshift";
var BOARD_MAX_LINES = 150;
var OWNER_MAX_LINES = 150;
var GLOSSARY_MAX_LINES = 400;
var DOCS_PINNED_MAX_CHARS = 4000;
var DOCS_MAX_DEPTH = 8;
var KNOWLEDGE_MAX_LINES = 400;
var DIR = ".shift";
var NAMES = {
  board: "board.md",
  letter: "letter.md",
  owner: "OWNER.md",
  glossary: "GLOSSARY.md",
  shift: "SHIFT.md",
  settings: "settings.toml",
  knowledge: "knowledge",
  about: "about.md",
  summary: "summary.md"
};
var BOARD = `${DIR}/${NAMES.board}`;
var LETTER = `${DIR}/${NAMES.letter}`;
var SETTINGS = `${DIR}/${NAMES.settings}`;
var SHIFT_FILE = `${DIR}/${NAMES.shift}`;
var GLOSSARY = `${DIR}/${NAMES.glossary}`;
var OWNER = `${DIR}/${NAMES.owner}`;
function atPlaces(text, files) {
  const places = { [OWNER]: files.owner, [GLOSSARY]: files.glossary, [SHIFT_FILE]: files.shift };
  return text.replace(new RegExp([OWNER, GLOSSARY, SHIFT_FILE].map(escapeRegExp).join("|"), "g"), (found) => places[found] ?? found);
}
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
var KNOWLEDGE = `${DIR}/${NAMES.knowledge}`;
var BOARD_SECTIONS = ["Goal", "Current focus"];
var EMPTY_BOARD = `${BOARD_SECTIONS.map((name) => `## ${name}

none`).join(`

`)}
`;
var OWNER_SECTION = "Owner decisions";
var LETTER_SECTIONS = ["Where I am", "Next", "Unverified", "Hold"];
var NEXT = LETTER_SECTIONS[1];
var HOLD = LETTER_SECTIONS[3];
var AFTER = ["continue", "wait"];
var SHIFT_REVIEWS = ["updated", "no_changes_needed"];
var KINDS = {
  traps: ["**Cause.**", "**Do.**"],
  lessons: ["**Why.**", "**Not when.**"],
  runbook: ["**Shows.**"],
  facts: ["**Source.**"]
};
var ABOUT_MAX = 400;
var HISTORY_DEFAULT = 10;
var HISTORY_MAX = 50;

// adapters/npm/core/markdown.ts
var HEADING = /^ {0,3}(#{1,6}) +(.+?)\s*$/;
var FENCE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/;
function unfenced(text) {
  const lines = text.split(`
`);
  const inside = fenced(lines);
  return lines.filter((_, at) => !inside.has(at)).join(`
`);
}
function fenced(lines) {
  const inside = new Set;
  const front = lines[0]?.trimEnd() === "---" ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---") : -1;
  for (let index = 0;index <= front; index++)
    inside.add(index);
  for (let at = front + 1;at < lines.length; at++) {
    const [, mark = "", info = ""] = FENCE.exec(lines[at] ?? "") ?? [];
    if (mark === "" || mark.startsWith("`") && info.includes("`"))
      continue;
    const closer = new RegExp(`^ {0,3}${mark.startsWith("`") ? "`" : "~"}{${mark.length},}\\s*$`);
    const close = lines.findIndex((line, index) => index > at && closer.test(line));
    if (close === -1)
      continue;
    for (let index = at;index <= close; index++)
      inside.add(index);
    at = close;
  }
  return inside;
}
function lineOutside(lines, matches, from = 0) {
  const inside = fenced(lines);
  return lines.findIndex((line, index) => index >= from && !inside.has(index) && matches(line));
}
function linkTargets(text) {
  const bare = unfenced(text);
  const found = [
    ...bare.matchAll(/\]\(<([^<>\n]+)>(?:\s[^)]*)?\)/g),
    ...bare.matchAll(/\]\(([^)\s<>]+)(?:\s[^)]*)?\)/g),
    ...bare.matchAll(/^ {0,3}\[[^\]]+\]:[ \t]*<([^<>\n]+)>/gm),
    ...bare.matchAll(/^ {0,3}\[[^\]]+\]:[ \t]*([^\s<>]+)/gm)
  ];
  return found.map((match) => {
    const link = (match[1] ?? "").replace(/[?#].*$/, "");
    try {
      return { link, file: decodeURIComponent(link) };
    } catch {
      return { link, file: null };
    }
  });
}
function headings(text) {
  const lines = text.split(`
`);
  const inside = fenced(lines);
  const found = [];
  for (const [index, line] of lines.entries()) {
    const match = inside.has(index) ? null : HEADING.exec(line);
    if (match === null)
      continue;
    const under = lines[index + 1] ?? "";
    found.push({
      level: match[1]?.length ?? 1,
      title: match[2] ?? "",
      line: index + 1,
      note: under.startsWith("> ") ? under.slice(2).trim() : ""
    });
  }
  return found;
}
function mappedSections(text) {
  const lines = text.split(`
`);
  return headings(text).filter((heading) => heading.level === 2).map((heading) => {
    let at = heading.line;
    while (at < lines.length && !lines[at]?.trim())
      at++;
    const comment = /^ {0,3}<!-- shift:summary[ \t]+((?:(?!-->).)*?)[ \t]*-->[ \t\r]*$/.exec(lines[at] ?? "");
    return { title: heading.title, line: heading.line, summary: comment?.[1]?.trim() ?? "" };
  });
}
function mapSectionRows(sections) {
  return sections.length === 0 ? [] : ["", ...sections.flatMap(({ title, summary }) => summary ? [`  - ${title}\\`, `    ${summary}`] : [`  - ${title}`])];
}
function sectionRange(text, title) {
  const outline = headings(text);
  const matches = outline.filter((h) => h.title === title);
  const heading = matches[0];
  if (!heading || matches.length !== 1)
    throw new Error("Section missing or ambiguous. Read the whole file or name a unique parent heading.");
  const next = outline.find((h) => h.line > heading.line && h.level <= heading.level);
  return { first: heading.line - 1, after: next ? next.line - 1 : undefined };
}
var PIN = /^ {0,3}> ?\[!IMPORTANT\]\s*$/;
var QUOTED = /^ {0,3}> ?/;
function pinned(text) {
  const lines = text.split(`
`);
  const inside = fenced(lines);
  const marks = headings(text).filter((heading) => heading.level >= 2);
  const found = [];
  for (let at = 0;at < lines.length; at++) {
    if (inside.has(at) || !PIN.test(lines[at] ?? ""))
      continue;
    let end = at + 1;
    while (end < lines.length && !inside.has(end) && QUOTED.test(lines[end] ?? ""))
      end++;
    const body = lines.slice(at + 1, end).map((line) => line.replace(QUOTED, "")).join(`
`).trim();
    if (body !== "")
      found.push({ section: marks.filter((heading) => heading.line <= at).at(-1)?.title ?? null, text: body });
    at = end - 1;
  }
  return found;
}
var BLOCK_HTML = /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|nav|ol|p|pre|script|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|tr|ul)(?:\s|\/?>|$)/i;
function openingParagraph(section) {
  const prose = section.trimStart().replace(/^(?:<!--[\s\S]*?-->\s*)+/, "");
  const lines = [];
  for (const line of prose.split(/\r?\n/)) {
    if (!line.trim() || BLOCK_HTML.test(line) || /^ {0,3}(?:#{1,6}(?:\s|$)|>|(?:[-+*]|1[.)])\s|<!--|`{3,}|~{3,}|(?:[-*_]\s*){3,}$|=+\s*$)/.test(line))
      break;
    lines.push(line.trim());
  }
  return lines.join(" ").replace(/\s+/g, " ");
}
function blocks(text, level) {
  const lines = text.split(`
`);
  const marks = headings(text).filter((heading) => heading.level <= level);
  return marks.flatMap((heading, at) => heading.level === level ? [{ title: heading.title, body: lines.slice(heading.line, (marks[at + 1]?.line ?? lines.length + 1) - 1).join(`
`) }] : []);
}
function sections(text) {
  return new Map(blocks(text, 2).map((block) => [block.title, block.body.trim()]));
}
function title(text) {
  return headings(text).find((heading) => heading.level === 1)?.title ?? null;
}
function lineCount(text) {
  return text.trimEnd().split(`
`).length;
}
function overLimit(where, text, max, advice) {
  const lines = lineCount(text);
  return lines > max ? `${where} is ${lines} lines, the limit is ${max}: ${advice}` : null;
}
function dated(where, text, why) {
  const date = findDate(text);
  return date === null ? null : `A date in ${where}: "${date}". ${why} Remove it.`;
}
var quote = (names, separator = ", ") => names.map((name) => `"${name}"`).join(separator);
function isOneOf(list, value) {
  return list.includes(value);
}
function missingSections(text, required, where) {
  const found = sections(text);
  const missing = required.filter((name) => !found.has(name));
  if (missing.length > 0)
    return `${where} lacks sections: ${missing.map((m) => `"## ${m}"`).join(", ")}.`;
  return null;
}
var DATES = [
  { pattern: /(?<![\d.])((?:19|20)\d{2})-(\d{2})-(\d{2})(?!\d|\.\d)/g, year: 1, month: 2, day: 3 },
  { pattern: /(?<![\w.])(\d{1,2})\.(\d{1,2})\.((?:19|20)\d{2})(?!\d|\.\d)/g, year: 3, month: 2, day: 1 }
];
function findDate(text) {
  for (const line of text.split(`
`)) {
    if (DATES.some(({ pattern, ...at }) => [...line.matchAll(pattern)].some((found) => isDay(found, at))))
      return line.trim();
  }
  return null;
}
function isDay(found, at) {
  const [year, month, day] = [at.year, at.month, at.day].map((index) => Number(found[index]));
  const date = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day ?? 0));
  return date.getUTCFullYear() === year && date.getUTCMonth() === (month ?? 0) - 1 && date.getUTCDate() === day;
}
function formatK(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(0)}K` : String(n);
}
function frontmatter(text) {
  const found = new Map;
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  for (const line of (match?.[1] ?? "").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0)
      found.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return found;
}
function textFingerprint(text) {
  let hash = 2166136261;
  for (let i = 0;i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

// adapters/npm/core/about.ts
var OUTCOME = {
  pending: "pending",
  continuing: (shrank) => `shifted (${shrank}), continuing`,
  waiting: (shrank, why) => `shifted (${shrank}), ${why}`,
  notShifted: (why) => `not shifted: ${why}`,
  unsettled: (why) => `let go, not settled: ${why}`
};
function renderAbout(meta) {
  const fill = (tokens) => tokens === undefined ? "?" : formatK(tokens);
  const tokens = meta.tokensBefore === undefined && meta.tokensAfter === undefined ? "unknown" : `${fill(meta.tokensBefore)} → ${fill(meta.tokensAfter)}`;
  return [
    "---",
    `description: ${meta.about}`,
    `at: ${new Date(meta.at).toISOString()}`,
    `after: ${meta.after}`,
    ...meta.review === undefined ? [] : [`review: ${meta.review}`],
    `result: ${meta.result.replace(/\s*\r?\n\s*/g, " ")}`,
    `tokens: ${tokens}`,
    `summary_chars: ${meta.summaryChars ?? "unknown"}`,
    `session: ${meta.sessionId}`,
    "---",
    ""
  ].join(`
`);
}
function readAbout(text) {
  const meta = frontmatter(text);
  const after = meta.get("after") ?? meta.get("then") ?? null;
  const review = meta.get("review");
  const result = meta.get("result") ?? null;
  const fill = /→ (\d+)(K?)$/.exec(meta.get("tokens") ?? "");
  return {
    description: meta.get("description") ?? null,
    after: isOneOf(AFTER, after) ? after : null,
    review: isOneOf(SHIFT_REVIEWS, review) ? review : null,
    result,
    session: meta.get("session") ?? null,
    shifted: result?.startsWith("shifted") ?? false,
    tokensAfter: fill === null ? null : Number(fill[1]) * (fill[2] === "K" ? 1000 : 1)
  };
}
// adapters/npm/core/paths.ts
function dirname(path) {
  const at = path.lastIndexOf("/");
  return at === -1 ? "." : at === 0 ? "/" : path.slice(0, at);
}
function basename(path) {
  return path.split("/").filter((part) => part !== "").at(-1) ?? "";
}
function join(dir, name) {
  return dir === "." || dir === "" ? name : name === "." ? dir : `${dir}/${name}`;
}
function normalize(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".")
      continue;
    if (part !== "..")
      parts.push(part);
    else if (parts.pop() === undefined)
      return null;
  }
  return parts.join("/");
}
function resolvePath(root, path) {
  return path.startsWith("/") ? path : `${root}/${path.replace(/^\.\//, "")}`;
}
function fromRoot(root, file) {
  return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file.replace(/^\.\//, "");
}
function isInside(path) {
  return path !== "" && !path.startsWith("/") && !path.split("/").includes("..");
}

// adapters/npm/core/texts/prompts.ts
function renderWork(work, knowledge, owner) {
  if (work === null)
    return `There is no board at ${BOARD}.`;
  return [`**Board**

${fileBlock(BOARD, work.board)}`, `Knowledge placement: ${placement(knowledge, owner)}.`].join(`

---

`);
}
function placement(knowledge, owner) {
  if (knowledge === "local")
    return 'here: the owner set knowledge = "local"';
  if (knowledge === "project")
    return `to the project's docs: the owner set knowledge = "project"`;
  if (knowledge === "split")
    return `split by the boundary in ${owner}: the owner set knowledge = "split"`;
  return `here until the owner sets knowledge in ${SETTINGS}; ask them once`;
}
function renderSessionFiles(files) {
  if (files.length === 0)
    return null;
  return [
    `<${MOD} note="loaded at the session's start and after each shift; read current records if they have changed since">`,
    ...files.map((each) => fileBlock(each.path, each.text)),
    `</${MOD}>`
  ].join(`

`);
}
function fileBlock(path, text) {
  return `<file path="${path}">
${text.trim()}
</file>`;
}
function renderRecent(recent) {
  if (recent.entries.length === 0)
    return "No earlier shifts.";
  const earlier = recent.total - recent.entries.length;
  const shifts = (n) => n === 1 ? "1 shift" : `${n} shifts`;
  const lines = recent.entries.map((entry) => entry.letter === undefined ? `- ${entry.name} · ${readAbout(entry.about ?? "").description ?? "no about.md"}` : `<previous_letter shift="${entry.name}">
${entry.letter.trim()}
</previous_letter>`);
  return [
    `What you did before: the last ${shifts(recent.entries.length)}, oldest first.`,
    ...earlier > 0 ? [
      `${shifts(earlier)} before them ${earlier === 1 ? "is" : "are"} not listed: ${HISTORY_TOOL} reads them, up to ${HISTORY_MAX} at a time.`
    ] : [],
    ...recent.entries.some((entry) => entry.letter !== undefined) ? ["Earlier letters describe past work. Continue from the current letter below."] : [],
    "<shifts>",
    ...lines,
    "</shifts>"
  ].join(`
`);
}
function shiftMessage(opening, letter, back, closing = []) {
  const { work, recent, dir, remarks } = back;
  return [
    `<${MOD} id="${dir}">`,
    opening,
    "",
    "Your current board follows. The session files were read again after this shift.",
    "",
    renderWork(work, back.knowledge, back.owner),
    "",
    renderRecent(recent),
    "",
    ...remarks === null ? [] : ["Documents with remarks from the mod — fix them as the work passes by them:", "", remarks, ""],
    "Your letter to yourself, written right before the shift:",
    "",
    `<letter shift="${dir}">`,
    letter.trim(),
    "</letter>",
    "",
    `Read saved records with shift_history using ID ${dir}.`,
    ...closing,
    `</${MOD}>`
  ].join(`
`);
}
var GUIDE_KNOWN = `You have shifted here before: use ${GUIDE_TOOL} for a specific record format or refusal.`;
function continuePrompt(letter, back) {
  return shiftMessage("Shift done. You continue from where you stopped.", letter, back, [GUIDE_KNOWN, `Continue from "${NEXT}".`]);
}
var WAKE = `The shift is done and your letter is above. Continue from "${NEXT}".`;
var RESUME_GO = `<${MOD} note="from the mod after /${RESUME_COMMAND}">Pick up from the shift above: continue from "${NEXT}".</${MOD}>`;
var TURN_END = {
  continue: "End the turn with one line and do nothing more",
  wait: "End the turn with your answer to the owner, whole — what you did and found, what you ask them to decide — and do nothing more: it is all the owner reads before you wait, they see neither your records nor this call"
};
var ACCEPTED = (dir, after) => `Shift accepted, read its records with shift_history ID ${dir}. ${TURN_END[after]}. After the turn the stretch's history is let go, and you continue from the letter${after === "wait" ? " with the owner's next message" : ""}.`;
var NOT_STARTED = `Shift is not started in this project. Its tools work only after ${START_TOOL}, which is for the owner's explicit request to start using Shift here.`;
var OFF_START = `Shift is off in this project: ${SETTINGS} has enabled = false. It is the owner's switch — ask them to turn it on.`;
var STARTED = `Shift is started in this project: ${BOARD} is an empty board. Its other tools are shown from your next message on; until then go by the instructions below. Read the board — it says "none" — and write the current goal and focus into it as soon as ${RECORD_TOOL} is available, then go on with the owner's task. Starting Shift is not a reason to write a letter, to shift or to prepare the task tracker.`;
var ALREADY_STARTED = "Shift is already running in this project; the start wrote nothing. Its instructions and current records follow.";
var NO_BOARD = `Shift is already running in this project, and it has no board; the start wrote nothing. Create ${BOARD} with the current goal and focus — the format is in ${GUIDE_TOOL}, section "records" — then go on. Its instructions and current records follow.`;
var DISABLED = `Shift is off in this project: ${SETTINGS} has enabled = false.`;
var NOT_IGNORED = `${DIR}/ could not be excluded from this project's git. Check the local exclude file and any overriding rules. Add "${DIR}/" to the project's .gitignore, or ask the owner to set commit = true in ${SETTINGS}, and call again.`;
var EXCLUDED = (file) => `${DIR}/ was not ignored by this project's git: the mod added "${DIR}/" to ${file}, which stays local. To commit the records with the project, the owner sets commit = true in ${SETTINGS}.`;
var SHIFT_TOO_EARLY = (why) => `Nothing to shift yet: ${why} Nothing was written. Keep working with the records as they are, and shift once the history has grown — after the first hint.`;

// adapters/npm/core/privacy.ts
async function keepRecordsOut(project) {
  const { store, root } = project;
  if (project.settings.commit)
    return { excluded: null };
  const check = () => store.git(root, ["check-ignore", "-q", `${DIR}/`]);
  const ignored = await check();
  if (ignored === null || ignored.code === 0)
    return { excluded: null };
  if (ignored.code !== 1) {
    const repo = await store.git(root, ["rev-parse", "--is-inside-work-tree"]);
    if (repo?.code === 0 && repo.stdout.trim() === "false")
      return { excluded: null };
    if (repo?.stderr?.startsWith("fatal: not a git repository (or any "))
      return { excluded: null };
    return { deny: NOT_IGNORED };
  }
  const found = await store.git(root, ["rev-parse", "--git-path", "info/exclude"]);
  const path = found === null || found.code !== 0 ? "" : found.stdout.trim();
  if (path === "")
    return { deny: NOT_IGNORED };
  const file = path.startsWith("/") ? path : `${root}/${path}`;
  const existing = await store.read(file);
  if (existing === null && await store.exists(file, "checked").catch(() => true))
    return { deny: NOT_IGNORED };
  const text = existing ?? "";
  if (text.split(/\r?\n/).includes(`${DIR}/`))
    return { deny: NOT_IGNORED };
  try {
    await store.write(file, `${text}${text === "" || text.endsWith(`
`) ? "" : `
`}${DIR}/
`, existing);
  } catch (error) {
    if ((await check())?.code === 0)
      return { excluded: null };
    return { deny: `${NOT_IGNORED} ${String(error)}` };
  }
  return (await check())?.code === 0 ? { excluded: file } : { deny: NOT_IGNORED };
}

// adapters/npm/core/glossary.ts
var GLOSSARY_LABELS = ["Variants", "Means", "Avoid", "Where", "Unconfirmed"];
function parseGlossary(text, where) {
  const articles = [];
  for (const block of blocks(text, 2)) {
    const article = { term: block.title, fields: {} };
    articles.push(article);
    for (const line of block.body.split(`
`).map((each) => each.trim())) {
      if (line === "")
        continue;
      const signed = /^([A-Za-z]+): *(.*)$/.exec(line);
      const label = signed?.[1];
      if (signed === null || label === undefined || !GLOSSARY_LABELS.includes(label)) {
        return `${where}, "${article.term}": "${line}" is not a signed line; the labels are ${GLOSSARY_LABELS.join(", ")}.`;
      }
      if (article.fields[label] !== undefined)
        return `${where}, "${article.term}": "${label}:" twice; one line each.`;
      article.fields[label] = (signed[2] ?? "").trim();
    }
  }
  return articles;
}
function checkGlossary(text, where) {
  if (text === null)
    return null;
  const size = overLimit(where, text, GLOSSARY_MAX_LINES, "it comes into every session. Drop general words and terms no longer in use.") ?? dated(where, text, "A term means what it means now.");
  if (size !== null)
    return size;
  const articles = parseGlossary(text, where);
  if (typeof articles === "string")
    return articles;
  const seen = new Map;
  for (const article of articles) {
    if (!article.fields.Means)
      return `${where}, "${article.term}" has no "Means:" — what it is, in one or two sentences.`;
    const own = new Set;
    for (const name of [article.term, ...words(article.fields.Variants)]) {
      const key = name.toLowerCase();
      if (own.has(key))
        continue;
      own.add(key);
      const earlier = seen.get(key);
      if (earlier !== undefined)
        return `${where}: "${name}" is in both "${earlier}" and "${article.term}". One word, one article.`;
      seen.set(key, article.term);
    }
  }
  for (const article of articles) {
    for (const avoided of words(article.fields.Avoid)) {
      const owner = seen.get(avoided.toLowerCase());
      if (owner !== undefined) {
        return `${where}: "${article.term}" says to avoid "${avoided}", but "${owner}" uses that word. Keep one of them.`;
      }
    }
  }
  return null;
}
function words(list) {
  return (list ?? "").split(",").map((word) => word.trim()).filter((word) => word !== "");
}

// adapters/npm/core/settings.ts
var PLACEMENTS = ["local", "project", "split"];
function historyWindow(settings) {
  return settings.history.full + settings.history.brief;
}
var DEFAULT_SETTINGS = {
  enabled: true,
  knowledge: null,
  history: { full: 1, brief: 9 },
  hints: { soft: true },
  commit: false,
  files: { shift: SHIFT_FILE, owner: OWNER, glossary: GLOSSARY, always: [] },
  docs: {
    dirs: ["docs"],
    exclude: [],
    maxDepth: DOCS_MAX_DEPTH,
    maxPinned: DOCS_PINNED_MAX_CHARS,
    toc: false,
    maxDescription: null,
    maxLines: null
  }
};
var KINDS2 = {
  flag: (value) => typeof value === "boolean" ? null : "true or false",
  path: (value) => typeof value === "string" && isInside(value) ? null : "a path inside the project",
  files: (value) => Array.isArray(value) && value.every(isInside) ? null : "a list of files inside the project",
  docs: (value) => Array.isArray(value) && value.every(isInside) ? null : "a list of folders or documents inside the project",
  limit: (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? null : "a safe whole number above 0",
  count: (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? null : "a safe whole number of 0 or more",
  placement: (value) => PLACEMENTS.includes(value) ? null : `one of ${quote(PLACEMENTS)}`
};
var SETTING_KEYS = [
  {
    key: "enabled",
    since: "0.2.9",
    kind: "flag",
    at: ["enabled"],
    about: "true enables Shift in this project. false turns off its tools, instructions and reminders."
  },
  {
    key: "knowledge",
    since: "0.2.9",
    kind: "placement",
    at: ["knowledge"],
    about: 'Choose "local" for private knowledge, "project" for project docs, or "split" for both. Unset keeps knowledge local until the owner chooses.'
  },
  {
    key: "commit",
    since: "0.2.9",
    kind: "flag",
    at: ["commit"],
    about: "true allows the project to commit Shift records. false keeps them private using the local Git exclude file."
  },
  {
    key: "history.full",
    since: "schema 2",
    kind: "limit",
    at: ["history", "full"],
    about: "Number of recent letters returned in full, including the current letter (integer >= 1)."
  },
  {
    key: "history.brief",
    since: "schema 2",
    kind: "count",
    at: ["history", "brief"],
    about: "Number of earlier descriptions (integer >= 0). The archive retains full + brief completed shifts."
  },
  {
    key: "hints.soft",
    since: "schema 2",
    kind: "flag",
    at: ["hints", "soft"],
    about: "true allows an early reminder when the host has room. false delivers only the final reminder."
  },
  {
    key: "docs.max_depth",
    since: "schema 2",
    kind: "count",
    at: ["docs", "maxDepth"],
    about: "Subfolder levels below each listed directory (integer >= 0). Zero reads its direct files. Explicit files are always eligible."
  },
  {
    key: "files.owner",
    since: "0.3.0",
    kind: "path",
    at: ["files", "owner"],
    about: "Project-relative path to the owner Markdown file. Unset uses the project record store."
  },
  {
    key: "files.glossary",
    since: "0.3.0",
    kind: "path",
    at: ["files", "glossary"],
    about: "Project-relative path to the glossary Markdown file. Unset uses the project record store."
  },
  {
    key: "files.always",
    since: "0.5.0",
    kind: "files",
    at: ["files", "always"],
    about: "List of project-relative files to load in full in every session. [] adds none."
  },
  {
    key: "docs.exclude",
    since: "schema 1",
    kind: "files",
    at: ["docs", "exclude"],
    about: "List of individual project-relative documents to omit from the map, tocs and checks. [] excludes none."
  },
  {
    key: "docs.dirs",
    since: "0.3.0",
    kind: "docs",
    at: ["docs", "dirs"],
    about: "List of project-relative directories or individual Markdown files to map and maintain. [] disables project documentation."
  },
  {
    key: "docs.max_pinned",
    since: "0.13.0",
    kind: "limit",
    at: ["docs", "maxPinned"],
    about: "Combined character budget for pinned blocks (integer >= 1). Excess produces a remark. All pins still appear."
  },
  {
    key: "docs.toc",
    since: "0.5.0",
    kind: "flag",
    at: ["docs", "toc"],
    about: "true maintains a table of contents below each document title. false leaves the document as written."
  },
  {
    key: "docs.max_description",
    since: "0.5.0",
    kind: "limit",
    at: ["docs", "maxDescription"],
    about: "Maximum description length in characters (integer >= 1). Unset disables this check."
  },
  {
    key: "docs.max_lines",
    since: "0.5.0",
    kind: "limit",
    at: ["docs", "maxLines"],
    about: "Maximum document length in lines (integer >= 1). Unset disables this check."
  }
];
function slot(settings, { at }) {
  const [first, second] = at;
  return second === undefined ? [settings, first] : [settings[first], second];
}
var MIGRATIONS = [migrateUnversioned, migrateHistoryWindow, retireTaskLauncher];
var SETTINGS_SCHEMA = MIGRATIONS.length;
var EXAMPLES = {
  knowledge: '"local"',
  "files.owner": `"${OWNER}"`,
  "files.glossary": `"${GLOSSARY}"`,
  "docs.max_description": "200",
  "docs.max_lines": "150"
};
var SCHEMA_HELP = "Settings format version, maintained by Shift during migration.";
var GENERATED_HELP = new Set([SCHEMA_HELP, ...SETTING_KEYS.map((key) => key.about)].map((help) => `# Shift: ${help}`));
function commentsOf(row) {
  const comment = row.raw.slice(withoutComment(row.raw).length);
  return comment ? [{ raw: comment }] : [];
}
function migrateUnversioned(sections) {
  const documents = sections.get("docs");
  if (documents)
    sections.set("docs", documents.flatMap((row) => row.name === "max_chars" ? commentsOf(row) : [row]));
  const files = sections.get("files") ?? [];
  const old = files.find((row) => row.name === "shift");
  if (!old)
    return {};
  const former = old.value === undefined ? null : asPaths(old.value);
  if (typeof former !== "string" || !isInside(former))
    return `${SETTINGS}: \`files.shift\` must be a path inside the project.`;
  files.splice(files.indexOf(old), 1, ...commentsOf(old));
  if (former === SHIFT_FILE)
    return {};
  const docs = sections.get("docs") ?? [{ raw: "[docs]" }];
  const exclude = docs.find((row) => row.name === "exclude");
  if (exclude && !Array.isArray(exclude.value))
    return `${SETTINGS}: \`docs.exclude\` must be a list of files inside the project.`;
  const paths = exclude && Array.isArray(exclude.value) ? exclude.value : [];
  if (!paths.some((path) => (normalize(path) ?? path) === former)) {
    const value = [...paths, former];
    const array = value.map((path) => /["\\]/.test(path) ? `'${path}'` : `"${path}"`).join(", ");
    const comment = exclude ? exclude.raw.slice(withoutComment(exclude.raw).length) : "";
    const row = { name: "exclude", value, raw: `exclude = [${array}]${comment ? ` ${comment}` : ""}` };
    if (exclude)
      docs[docs.indexOf(exclude)] = row;
    else
      docs.push(row);
    sections.set("docs", docs);
  }
  return { legacyMap: former };
}
function retireTaskLauncher(sections) {
  const rows = sections.get("tasks");
  if (rows) {
    const comments = rows.filter((row) => !row.raw.startsWith("# Shift: Prepare the optional tracker on first request")).flatMap(commentsOf);
    sections.get("")?.push(...comments);
    sections.delete("tasks");
  }
  return {};
}
function migrateHistoryWindow(sections) {
  const root = sections.get("") ?? [];
  const old = root.find((row) => row.name === "history_limit");
  if (!old)
    return {};
  if (typeof old.value !== "number" || KINDS2.limit(old.value))
    return `${SETTINGS}: history_limit must be a safe whole number above 0.`;
  const history = sections.get("history") ?? [{ raw: "[history]" }];
  for (const [name, value] of [
    ["full", 1],
    ["brief", Math.min(10, old.value) - 1]
  ]) {
    if (!history.some((row) => row.name === name))
      history.push({ name, value, raw: `${name} = ${value}` });
  }
  root.splice(root.indexOf(old), 1, ...commentsOf(old));
  sections.set("history", history);
  return {};
}
function exampleName(row) {
  return row.name ?? /^\s*#\s*([a-z_]+)\s*=/.exec(row.raw)?.[1];
}
function readSections(text) {
  let rows = [];
  const sections = new Map([["", rows]]);
  const names = new Set;
  let table = "";
  let version = 0;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = withoutComment(raw).trim();
    const problem = (message) => `${SETTINGS}, line ${index + 1}: ${message}.`;
    const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (header) {
      table = header[1] ?? "";
      if (sections.has(table))
        return problem(`\`[${table}]\` is opened twice; keep its keys under one`);
      rows = [{ raw }];
      sections.set(table, rows);
    } else if (!line)
      rows.push({ raw });
    else {
      const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
      const value = pair ? tomlValue(pair[2] ?? "") : undefined;
      if (!pair?.[1] || value === undefined)
        return problem(`expected \`key = value\` with a string, true/false, a number or ["strings"], got "${raw.trim()}"`);
      const name = table ? `${table}.${pair[1]}` : pair[1];
      if (names.has(name))
        return problem(`\`${name}\` is set twice; keep one`);
      names.add(name);
      if (name === "schema_version") {
        if (typeof value !== "number" || !/^\d+$/.test(pair[2]?.trim() ?? "") || !Number.isSafeInteger(value))
          return problem("schema_version must be a nonnegative integer");
        if (value > SETTINGS_SCHEMA)
          return problem(`schema ${value} requires a newer Shift (this build supports ${SETTINGS_SCHEMA})`);
        version = value;
      }
      rows.push({ raw, name: pair[1], value });
    }
  }
  return { sections, version };
}
function settingsDocument(text, upgrade) {
  const file = readSections(text);
  if (typeof file === "string")
    return file;
  const { sections, version } = file;
  const settings = {
    ...DEFAULT_SETTINGS,
    history: { ...DEFAULT_SETTINGS.history },
    hints: { ...DEFAULT_SETTINGS.hints },
    files: { ...DEFAULT_SETTINGS.files },
    docs: { ...DEFAULT_SETTINGS.docs }
  };
  const set = new Set;
  for (const migrate of MIGRATIONS.slice(version)) {
    const result = migrate(sections);
    if (typeof result === "string")
      return result;
    Object.assign(settings.files, result);
  }
  let changed = version < SETTINGS_SCHEMA;
  for (const [table, rows] of sections) {
    if (table && !TABLES.has(table)) {
      if (!upgrade)
        return `${SETTINGS}: unknown table \`[${table}]\`.`;
      sections.get("")?.push(...rows.flatMap(commentsOf));
      sections.delete(table);
      changed = true;
      continue;
    }
    const kept = [];
    for (const row of rows) {
      if (row.name && row.value !== undefined) {
        const name = table ? `${table}.${row.name}` : row.name;
        if (name === "schema_version" && version < SETTINGS_SCHEMA) {
          row.raw = row.raw.replace(/\d+(?=\s*(?:#|$))/, String(SETTINGS_SCHEMA));
        }
        if (name !== "schema_version") {
          const key = SETTING_KEYS.find((each) => each.key === name);
          if (!key) {
            if (!upgrade)
              return `${SETTINGS}: unknown key \`${name}\`; the keys are ${SETTING_KEYS.map((each) => `\`${each.key}\``).join(", ")}.`;
            kept.push(...commentsOf(row));
            changed = true;
            continue;
          }
          const given = PATH_KINDS.has(key.kind) ? asPaths(row.value) : row.value;
          const wanted = KINDS2[key.kind](given);
          if (wanted !== null)
            return `${SETTINGS}: \`${name}\` is ${wanted}, got ${JSON.stringify(row.value)}.`;
          const [holder, field] = slot(settings, key);
          holder[field] = given;
          set.add(name);
        }
      }
      kept.push(row);
    }
    sections.set(table, kept);
  }
  if (!Number.isSafeInteger(historyWindow(settings)))
    return `${SETTINGS}: history.full + history.brief must be a safe whole number.`;
  if (!upgrade)
    return { settings, set, next: text };
  if (version < SETTINGS_SCHEMA) {
    const root = sections.get("") ?? [];
    if (!root.some((row) => row.name === "schema_version"))
      root.unshift({ name: "schema_version", raw: `schema_version = ${SETTINGS_SCHEMA}` });
    for (const { key } of SETTING_KEYS) {
      if (set.has(key))
        continue;
      const [group, name] = key.includes(".") ? key.split(".") : ["", key];
      const section = group ?? "";
      const rows = sections.get(section) ?? [{ raw: `[${section}]` }];
      if (rows.some((row) => exampleName(row) === name))
        continue;
      const example = EXAMPLES[key];
      rows.push({
        ...example ? {} : { name },
        raw: example ? `# ${name} = ${example}` : `${name} = ${settingValue(DEFAULT_SETTINGS, key)}`
      });
      sections.set(section, rows);
    }
  }
  for (const [table, rows] of sections) {
    const annotated = [];
    for (const row of rows) {
      if (GENERATED_HELP.has(row.raw))
        continue;
      const name = exampleName(row);
      const key = table ? `${table}.${name}` : name;
      const about = key === "schema_version" ? SCHEMA_HELP : SETTING_KEYS.find((setting) => setting.key === key)?.about;
      if (about)
        annotated.push({ raw: `# Shift: ${about}` });
      annotated.push(row);
    }
    if (annotated.length !== rows.length || annotated.some((row, index) => row.raw !== rows[index]?.raw))
      changed = true;
    sections.set(table, annotated);
  }
  if (!changed)
    return { settings, set, next: text };
  const newline = text.includes(`\r
`) ? `\r
` : `
`;
  const blocks = [...sections.values()].map((rows) => rows.map((row) => row.raw).join(newline).trimEnd());
  return { settings, set, next: blocks.join(newline + newline) + newline };
}
function parseSettings(text) {
  const parsed = settingsDocument(text, false);
  return typeof parsed === "string" ? parsed : { settings: parsed.settings, set: parsed.set };
}
function settingValue(settings, key) {
  const row = SETTING_KEYS.find((each) => each.key === key);
  if (row === undefined)
    return null;
  const [holder, field] = slot(settings, row);
  const value = holder[field];
  return value === null || value === undefined ? null : JSON.stringify(value).replace(/","/g, '", "');
}
var TABLES = new Set(SETTING_KEYS.flatMap(({ key }) => key.includes(".") ? [key.slice(0, key.indexOf("."))] : []));
var PATH_KINDS = new Set(["path", "files", "docs"]);
function asPaths(value) {
  const one = (path) => path.startsWith("/") ? path : normalize(path) ?? path;
  return typeof value === "string" ? one(value) : Array.isArray(value) ? value.map(one) : value;
}
function withoutComment(line) {
  let quote = null;
  for (let index = 0;index < line.length; index++) {
    const char = line[index];
    if (quote !== null) {
      if (char === quote)
        quote = null;
    } else if (char === '"' || char === "'")
      quote = char;
    else if (char === "#")
      return line.slice(0, index);
  }
  return line;
}
function tomlValue(raw) {
  const value = raw.trim();
  if (value === "true")
    return true;
  if (value === "false")
    return false;
  if (/^[+-]?\d+(\.\d+)?$/.test(value))
    return Number(value);
  const list = /^\[(.*)\]$/.exec(value);
  if (list !== null)
    return strings(list[1] ?? "");
  return quoted(value);
}
function strings(inside) {
  const items = [];
  const item = /\s*("[^"\\]*"|'[^']*')\s*(,|$)/y;
  let at = 0;
  while (at < inside.length && inside.slice(at).trim() !== "") {
    item.lastIndex = at;
    const found = item.exec(inside);
    if (found === null)
      return;
    const value = quoted(found[1] ?? "");
    if (value === undefined)
      return;
    items.push(value);
    at = item.lastIndex;
    if (found[2] === "" && at < inside.length)
      return;
  }
  return items;
}
function quoted(value) {
  const found = /^"([^"\\]*)"$|^'([^']*)'$/.exec(value);
  return found === null ? undefined : found[1] ?? found[2];
}

// adapters/npm/core/saved.ts
var ARCHIVE_DB = `${DIR}/history.db`;
var NEXT_SAVED = "s-0000000000000000";
var isSaved = (id) => /^s-[a-f0-9]{16}$/.test(id);
var hasArchive = (p) => p.store.exists(`${p.root}/${ARCHIVE_DB}`);
async function archiveCall(p, request) {
  if (!p.store.archive)
    throw new Error("This adapter has no bundled history runtime.");
  return JSON.parse(await p.store.archive(p.root, JSON.stringify(request)));
}
async function savedEntries(p, selection) {
  if (!await hasArchive(p))
    return [];
  if (!selection)
    return archiveCall(p, { action: "list" });
  const { current, preview, session, letters } = selection;
  const before = current === NEXT_SAVED ? undefined : current;
  return archiveCall(p, {
    action: "list",
    before,
    letters,
    completedOnly: true,
    ...preview && current ? { id: before, upcoming: current === NEXT_SAVED, session, ...retention(p) } : {}
  });
}
function retention(project) {
  return project.problem ? { deferRotation: true } : { limit: historyWindow(project.settings) };
}
function readSaved(p, id, file) {
  if (!isSaved(id))
    throw new Error("Pass a saved shift ID from shift_history.");
  return archiveCall(p, { action: "read", id, file });
}
function savedFiles(work, letter, settings) {
  const files = { [NAMES.board]: work.board, [NAMES.letter]: letter };
  for (const [name, text] of [
    [NAMES.owner, work.owner],
    [NAMES.glossary, work.glossary],
    [NAMES.shift, work.shift],
    [NAMES.settings, settings]
  ]) {
    if (text !== null)
      files[name] = text;
  }
  for (const file of work.knowledge)
    files[`${NAMES.knowledge}/${file.name}`] = file.text;
  return files;
}
async function historyAction(p, raw) {
  if (raw.action === "search") {
    const text = typeof raw.query === "string" ? raw.query.trim() : "";
    if (!text)
      throw new Error("Pass nonempty search text.");
    const limit = raw.count ?? 10;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new Error("count must be between 1 and 50.");
    const shifts = await hasArchive(p) ? await archiveCall(p, { action: "search", query: text, limit }) : [];
    return shifts.map((hit) => `shift · ${hit}`).join(`
`) || "No matches.";
  }
  const id = String(raw.id ?? "");
  if (!isSaved(id))
    throw new Error("Pass a saved shift ID from shift_history.");
  if (raw.action === "delete") {
    await archiveCall(p, { action: "delete", id });
    return `Deleted saved shift ${id}.`;
  }
  if (raw.action === "read") {
    const file = String(raw.file ?? NAMES.letter);
    const entry = await readSaved(p, id, file);
    const content = file === NAMES.about ? entry.about : entry.files[file];
    if (typeof content !== "string")
      throw new Error(`No record ${file} in ${id}.`);
    return content;
  }
  const entry = await readSaved(p, id);
  if (raw.action === "export")
    return JSON.stringify({ id, files: { ...entry.files, [NAMES.about]: entry.about } }, null, 2);
  if (raw.action === "compare") {
    const other = await readSaved(p, String(raw.other ?? ""));
    const delta = [];
    const before = { ...entry.files, [NAMES.about]: entry.about }, after = { ...other.files, [NAMES.about]: other.about };
    for (const file of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (before[file] === after[file])
        continue;
      const a = before[file]?.split(`
`) ?? [], b = after[file]?.split(`
`) ?? [];
      let start = 0, end = 0;
      while (start < a.length && start < b.length && a[start] === b[start])
        start++;
      while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1])
        end++;
      delta.push(`--- ${id}/${file}
+++ ${other.id}/${file}
@@ -${start + Number(a.length > start + end)},${a.length - start - end} +${start + Number(b.length > start + end)},${b.length - start - end} @@`, ...a.slice(start, a.length - end).map((s) => `-${s}`), ...b.slice(start, b.length - end).map((s) => `+${s}`));
    }
    return delta.join(`
`) || "Identical records.";
  }
  throw new Error("Choose list, read, compare, export or delete.");
}

// adapters/npm/core/records.ts
function checkLetter(text) {
  const missing = missingSections(text, LETTER_SECTIONS, "The letter");
  if (missing !== null)
    return missing;
  const found = sections(text);
  const empty = LETTER_SECTIONS.filter((name) => found.get(name) === "");
  if (empty.length > 0)
    return `The letter has empty sections: ${quote(empty)}. Nothing to say — write "none".`;
  return null;
}
function checkWork(work, project) {
  const problem = checkRecords(work, project);
  return problem === null ? null : atPlaces(problem, project.settings.files);
}
function checkRecords(work, project) {
  const settingsProblem = checkSettings(project);
  if (settingsProblem !== null)
    return settingsProblem;
  const boardProblem = checkBoard(work.board);
  if (boardProblem !== null)
    return boardProblem;
  const ownerProblem = checkOwner(work.owner, { allowLegacy: true });
  if (ownerProblem !== null)
    return ownerProblem;
  for (const file of work.knowledge) {
    const problem = checkKnowledge(file);
    if (problem !== null)
      return problem;
  }
  const glossaryProblem = checkGlossary(work.glossary, GLOSSARY);
  if (glossaryProblem !== null)
    return glossaryProblem;
  return null;
}
function checkSettings(project) {
  return project.problem === null ? null : `${project.problem} The file is the owner's: tell them, and do not shift until it is fixed.`;
}
function checkBoard(board) {
  const headings = sections(board);
  if (headings.has(OWNER_SECTION)) {
    return `The board has an "## ${OWNER_SECTION}" section. Decisions every new main chat needs live in ${OWNER}. Move case-specific decisions to their cards if the project has chosen a tracker. For temporary case decisions without a tracker, use a case heading in ${OWNER}. Then remove the section from the board and call again.`;
  }
  const legacy = headings.has("Decisions") && headings.has("Dead ends");
  const boardMissing = missingSections(board, legacy ? ["Goal"] : BOARD_SECTIONS, "The board");
  if (boardMissing !== null)
    return boardMissing;
  return overLimit("The board", board, BOARD_MAX_LINES, "it has become a diary. Keep the stage goals and shared focus. Put the next step in the letter.") ?? dated("the board", board, "The board has no dates — each shift's time is recorded by itself.");
}
function checkOwner(owner, { allowLegacy = false } = {}) {
  if (owner === null)
    return `No ${OWNER}: create it with the owner's decisions every new main chat needs to know, or "none".`;
  if (owner.trim() === "")
    return `${OWNER} is empty. No decisions yet — write "none".`;
  const general = overLimit(OWNER, owner, OWNER_MAX_LINES, "it has become a log. Merge duplicate rules and remove expired or revoked ones. If the project has chosen a tracker, keep case-specific decisions on their cards.") ?? dated(OWNER, owner, "The owner's decisions have no dates: a newer word rewrites the older line.");
  if (general)
    return general;
  const lines = owner.split(`
`).map((line) => line.trim());
  if (allowLegacy && !lines.some((line) => /^(?:permanent\b|until\b|\[tasks\b)/i.test(line)))
    return null;
  if (lines.filter((line) => line && !/^#{1,2} /.test(line)).join(`
`) === "none")
    return null;
  let rules = 0;
  for (let index = 0;index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (!line || /^#{1,2} /.test(line))
      continue;
    if (!/^- \S/.test(line))
      return `${OWNER} line ${index + 1}: write a decision as "- <rule>" or "none" for an empty record.`;
    const scope = lines[++index] ?? "";
    if (!/^(?:\[tasks [\w.-]+(?:, [\w.-]+)*\] · )?(?:Permanent|Until \S.*)$/.test(scope))
      return `${OWNER} line ${index + 1}: follow the decision with "Permanent" or "Until <observable outcome>". Use "Until" for temporary case decisions. Optionally prefix it with "[tasks ID, ID] · ".`;
    rules++;
  }
  return rules ? null : `${OWNER}: write a decision or "none".`;
}
var isKind = (kind) => Object.hasOwn(KINDS, kind);
var hasCommand = (body) => /^ {0,3}(```|~~~)/m.test(body) || /^ {4}\S/m.test(body);
function checkKnowledge({ name, text }) {
  const where = `${KNOWLEDGE}/${name}`;
  const meta = frontmatter(text);
  const kind = meta.get("kind") ?? "";
  if (kind === "glossary")
    return `${where} is a glossary: terms live in ${GLOSSARY} now, one article each — see ${GUIDE_TOOL}. Move them there and remove the file.`;
  if (!isKind(kind))
    return `${where} needs a frontmatter "kind": one of ${Object.keys(KINDS).join(", ")}.`;
  if (name !== `${kind}.md` && !name.startsWith(`${kind}-`)) {
    return `${where} is of kind "${kind}": name it ${kind}.md or ${kind}-<topic>.md.`;
  }
  if ((meta.get("about") ?? "") === "")
    return `${where} needs a frontmatter "about": what is in it and where the neighbouring files are.`;
  const size = overLimit(where, text, KNOWLEDGE_MAX_LINES, `drop what is dead, then split the rest by topic into ${kind}-<topic>.md files.`) ?? dated(where, text, "Knowledge has no dates: an entry that lied is fixed or removed when it is used.");
  if (size !== null)
    return size;
  const fields = KINDS[kind];
  const lacking = blocks(text, 3).filter((e) => fields.some((f) => !e.body.includes(f)) || kind === "runbook" && !hasCommand(e.body));
  if (lacking.length > 0) {
    const need = kind === "runbook" ? `a command block and ${quote(fields)}` : quote(fields);
    return `Entries in ${where} lack ${need}: ${lacking.map((e) => `"### ${e.title}"`).join(", ")}.`;
  }
  return null;
}
function knowledgeMap(files) {
  return files.map(({ name, text }) => {
    const about = frontmatter(text).get("about");
    return [
      `- \`${KNOWLEDGE}/${name}\` — ${[title(text), about].filter(Boolean).join(" — ")}`,
      ...mapSectionRows(mappedSections(text))
    ].join(`
`);
  }).join(`

`);
}
function recordProblem(name, text, allowLegacy = false) {
  switch (name) {
    case NAMES.board:
      return checkBoard(text);
    case NAMES.owner:
      return checkOwner(text, { allowLegacy });
    case NAMES.glossary:
      return checkGlossary(text, name);
    case NAMES.letter:
      return checkLetter(text);
    case NAMES.shift:
      return null;
    default:
      return checkKnowledge({ name: name.slice("knowledge/".length), text });
  }
}
async function ownerRevisionProblem(project, owner, entries) {
  const format = checkOwner(owner);
  if (!format)
    return null;
  const latest = (entries ?? await savedEntries(project)).at(-1);
  return latest && (await readSaved(project, latest.id, NAMES.owner)).files[NAMES.owner] !== owner ? atPlaces(format, project.settings.files) : null;
}

// adapters/npm/core/store.ts
async function readKnowledge({ store, root }) {
  return Promise.all((await store.list(`${root}/${KNOWLEDGE}`, "file")).filter((name) => name.endsWith(".md")).map(async (name) => ({ name, text: await store.read(`${root}/${KNOWLEDGE}/${name}`) ?? "" })));
}
async function readRecords(project) {
  const {
    root,
    store,
    settings: { files }
  } = project;
  const base = `${root}/${DIR}`;
  const board = await store.read(`${base}/${NAMES.board}`);
  if (board === null)
    return null;
  return {
    board,
    knowledge: await readKnowledge(project),
    owner: await store.read(`${root}/${files.owner}`),
    glossary: await store.read(`${root}/${files.glossary}`),
    shift: await store.read(`${root}/${files.shift}`)
  };
}
async function lastShifts(project, count, current, session, preview = true, letters = 0) {
  const saved = await savedEntries(project, { current, session, preview, letters });
  return {
    total: saved.length,
    entries: saved.slice(Math.max(0, saved.length - count)).map((e) => ({
      name: e.id,
      about: e.about,
      ...e.files?.[NAMES.letter] === undefined ? {} : { letter: e.files[NAMES.letter] }
    }))
  };
}
function recentShifts(project, current, session, preview = true) {
  return lastShifts(project, historyWindow(project.settings) - 1, current, session, preview, project.settings.history.full - 1);
}

// adapters/npm/core/docs.ts
var TOC_START = "<!-- toc -->";
var TOC_END = "<!-- /toc -->";
function outline(text) {
  return headings(text).filter((heading) => heading.level === 2 || heading.level === 3);
}
function withToc(text) {
  const rows = outline(text).map((heading) => `${"  ".repeat(heading.level - 2)}- ${heading.title}${heading.note === "" ? "" : ` - ${heading.note}`}`);
  const lines = text.split(`
`);
  const start = lineOutside(lines, (line) => line.trim() === TOC_START);
  const end = start === -1 ? -1 : lineOutside(lines, (line) => line.trim() === TOC_END, start + 1);
  const eol = lines[0]?.endsWith("\r") ? "\r" : "";
  const block = [TOC_START, ...rows, TOC_END].map((line) => `${line}${eol}`);
  if (end !== -1)
    return [...lines.slice(0, start), ...block, ...lines.slice(end + 1)].join(`
`);
  const title = headings(text).find((heading) => heading.level === 1);
  if (title === undefined)
    return null;
  return [...lines.slice(0, title.line), eol, ...block, ...lines.slice(title.line)].join(`
`);
}
function isDoc(path, dirs, maxDepth = DOCS_MAX_DEPTH) {
  return path.endsWith(".md") && dirs.map(trimDir).some((entry) => {
    if (isFile(entry))
      return path === entry;
    if (!path.startsWith(`${entry}/`))
      return false;
    const parts = path.slice(entry.length + 1).split("/");
    return parts.length - 1 <= maxDepth && !parts.slice(0, -1).some((folder) => folder.startsWith("."));
  });
}
function excludedDoc(settings, path) {
  return path === settings.files.legacyMap || settings.docs.exclude.includes(path);
}
function description(text) {
  const found = frontmatter(text).get("description") ?? "";
  return found === "" ? null : found;
}
function docRemarks(text, docs) {
  const remarks = [];
  const about = description(text);
  if (about === null)
    remarks.push(NO_DESCRIPTION);
  else if (docs.maxDescription !== null && about.length > docs.maxDescription) {
    remarks.push(`a description of ${about.length} characters, over \`[docs] max_description = ${docs.maxDescription}\``);
  }
  const lines = lineCount(text);
  if (docs.maxLines !== null && lines > docs.maxLines) {
    remarks.push(`${lines} lines, over \`[docs] max_lines = ${docs.maxLines}\` — split it by topic`);
  }
  if (docs.toc && withToc(text) === null)
    remarks.push("no `# ` title line for the toc to go under");
  return remarks;
}
async function brokenLinks(store, root, path, text, dirs) {
  const targets = new Map;
  let bare = text;
  if (path.endsWith(".md")) {
    bare = unfenced(text);
    for (const { link, file } of linkTargets(text)) {
      if (!link.endsWith(".md") || /^[a-z][\w+.-]*:|^\/\//i.test(link) || link.includes("*"))
        continue;
      targets.set(link, file === null ? null : normalize(file.startsWith("/") ? file.slice(1) : `${dirname(path)}/${file}`));
    }
    bare = bare.replace(/\]\([^)]*\)/g, "]()").replace(/^ {0,3}\[[^\]]+\]:.*$/gm, "");
  }
  for (const dir of dirs.map(trimDir).filter((entry) => !isFile(entry))) {
    const pattern = new RegExp(`(?<![\\w./-])${escapeRegExp2(dir)}/[^\\s\`'"()\\[\\],:;»<>*]+?\\.md(?![\\w-])`, "g");
    for (const found of bare.matchAll(pattern))
      if (!targets.has(found[0]))
        targets.set(found[0], found[0]);
  }
  const missing = [];
  for (const [link, target] of targets) {
    if (target === null || !await store.exists(`${root}/${target}`))
      missing.push(link);
  }
  return missing;
}
async function docsReport(project, scope = "shift") {
  const { store, root, settings } = project;
  const docs = settings.docs;
  const docsOff = docs.dirs.length === 0;
  const offNote = "Off: `[docs] dirs = []`, the mod leaves the documents alone.";
  if (!settings.enabled)
    return docsOff && scope === "setup" ? offNote : null;
  if (docsOff && scope === "shift")
    return null;
  const rootFiles = docsOff ? [] : (await store.list(root, "file")).filter((name) => name.endsWith(".md"));
  const paths = new Set([...await docPaths(store, root, docs.dirs, docs.maxDepth), ...rootFiles]);
  const undescribed = [];
  const lines = [];
  const kept = [];
  for (const path of paths) {
    if (excludedDoc(settings, path) || path === settings.files.shift)
      continue;
    const text = await store.read(`${root}/${path}`) ?? "";
    if (isDoc(path, docs.dirs, docs.maxDepth))
      kept.push(readDoc(path, text));
    const own = isDoc(path, docs.dirs, docs.maxDepth) ? docRemarks(text, docs) : [];
    if (own.includes(NO_DESCRIPTION))
      undescribed.push(path);
    const remarks = [
      ...own.filter((remark) => remark !== NO_DESCRIPTION),
      ...(await brokenLinks(store, root, path, text, docs.dirs)).map((link) => `a link to \`${link}\` that is not there`)
    ];
    if (remarks.length > 0)
      lines.push(`- \`${path}\`: ${remarks.join("; ")}`);
  }
  const shown = lines.slice(0, REPORT_DOCS);
  const pins = pinnedOver(kept, docs);
  const gaps = [];
  if (scope === "setup") {
    for (const doc of kept) {
      if (!doc.archived)
        gaps.push(...missingSummaryRows(doc.path, doc.sections));
    }
    for (const { name, text } of await readKnowledge(project)) {
      gaps.push(...missingSummaryRows(`${KNOWLEDGE}/${name}`, mappedSections(text)));
    }
  }
  const report = [
    ...docsOff ? [offNote] : [],
    ...pins === null ? [] : [`- ${pins}`],
    ...undescribed.length === 0 ? [] : [
      `- ${undescribed.length} ${undescribed.length === 1 ? "document" : "documents"} without \`description:\`: ${undescribed.slice(0, 3).map((path) => `\`${path}\``).join(", ")}${undescribed.length > 3 ? " and the rest the map marks" : ""}`
    ],
    ...shown,
    ...lines.length > shown.length ? [`- and ${lines.length - shown.length} more documents with remarks: each comes after its next edit`] : [],
    ...gaps.length ? ["Sections missing a map summary:", ...gaps] : []
  ];
  return report.length === 0 ? null : report.join(`
`);
}
function missingSummaryRows(path, sections) {
  const missing = sections.filter((section) => !section.summary).map((section) => section.title);
  return missing.length ? [`- \`${path}\` — ${missing.join(" · ")}`] : [];
}
var NO_DESCRIPTION = "no `description:` in its frontmatter";
var REPORT_DOCS = 10;
async function docOutline({ store, root }, file) {
  const path = fromRoot(root, file);
  const text = await store.read(resolvePath(root, path));
  if (text === null)
    return `No file at ${path}.`;
  const rows = outline(text).map((heading) => `${"  ".repeat(heading.level - 2)}${String(heading.line).padStart(5)}  ${heading.title}${heading.note === "" ? "" : ` - ${heading.note}`}`);
  return [`${path} — ${lineCount(text)} lines`, `  ${description(text) ?? "no description"}`, ...rows].join(`
`);
}
function readingPath(input, dirs, maxDepth = DOCS_MAX_DEPTH) {
  if (input.startsWith(`${NAMES.knowledge}/`) && !isDoc(input, dirs, maxDepth))
    return `${DIR}/${input}`;
  return input.replace(/^\.\//, "");
}
async function readMapped(project, input, section) {
  const path = readingPath(input, project.settings.docs.dirs, project.settings.docs.maxDepth);
  const map = path === project.settings.files.shift;
  const knowledge = dirname(path) === KNOWLEDGE;
  const doc = !excludedDoc(project.settings, path) && isDoc(path, project.settings.docs.dirs, project.settings.docs.maxDepth);
  if (!isInside(path) || /[\\:]/.test(path) || path.includes("\x00") || !path.endsWith(".md") || !map && !knowledge && !doc) {
    throw new Error(`Use ${project.settings.files.shift}, a local knowledge file, or a document path from the project map.`);
  }
  const text = await project.store.read(`${project.root}/${path}`);
  if (text === null)
    throw new Error(`No file at ${path}.`);
  if (section === undefined)
    return text;
  const { first, after } = sectionRange(text, section);
  return text.split(`
`).slice(first, after).join(`
`).trimEnd();
}
async function docsMentioning({ store, root, settings }, file) {
  const dirs = settings.docs.dirs;
  if (dirs.length === 0)
    return "The owner turned the docs off: `[docs] dirs = []`.";
  const name = basename(file);
  if (name === "")
    return "Name a file.";
  const pattern = new RegExp(`(?<![\\w-])${escapeRegExp2(name)}(?![\\w-])`);
  const found = [];
  for (const path of await docPaths(store, root, dirs, settings.docs.maxDepth)) {
    if (excludedDoc(settings, path) || path === fromRoot(root, file))
      continue;
    if (pattern.test(await store.read(`${root}/${path}`) ?? ""))
      found.push(path);
  }
  const where = dirs.map((dir) => entryName(trimDir(dir))).join(", ");
  return found.length === 0 ? `No document in ${where} mentions \`${name}\`.` : [`\`${name}\` is mentioned in:`, ...found.map((path) => `- ${path}`)].join(`
`);
}
function escapeRegExp2(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
var MAP_START = `<!-- ${MOD}:docs — generated from document descriptions, ## headings and shift:summary comments -->`;
var MAP_END = `<!-- /${MOD}:docs -->`;
async function walkDocDirs(store, root, dir, remaining, visit, ancestors = new Set) {
  const path = `${root}/${dir}`;
  const identity = store.directoryIdentity ? await store.directoryIdentity(path) : path;
  if (identity === null || ancestors.has(identity))
    return;
  ancestors.add(identity);
  await visit(dir);
  if (remaining > 0) {
    for (const name of await store.list(path, "dir")) {
      if (!name.startsWith("."))
        await walkDocDirs(store, root, `${dir}/${name}`, remaining - 1, visit, ancestors);
    }
  }
  ancestors.delete(identity);
}
async function docPaths(store, root, dirs, maxDepth = DOCS_MAX_DEPTH) {
  const paths = new Set;
  const visit = async (dir) => {
    for (const name of await store.list(`${root}/${dir}`, "file"))
      if (name.endsWith(".md"))
        paths.add(`${dir}/${name}`);
  };
  for (const entry of dirs.map(trimDir)) {
    if (!isFile(entry))
      await walkDocDirs(store, root, entry, maxDepth, visit);
    else if (await store.read(`${root}/${entry}`) !== null)
      paths.add(entry);
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}
function trimDir(dir) {
  return dir.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}
function isFile(entry) {
  return entry.endsWith(".md");
}
function entryName(entry) {
  return isFile(entry) ? `\`${entry}\`` : `\`${entry}/\``;
}
function renderMap(docs, settings, missing, knowledge = "") {
  const { dirs } = settings;
  const end = [...knowledge ? ["", "## Knowledge", "", knowledge] : [], "", MAP_END];
  if (dirs.length === 0) {
    const off = "off: the owner set `[docs] dirs = []` in the settings. No map of the documents; do not add descriptions, headings or anything else to the project's docs for it.";
    return [MAP_START, "", `## Documents`, "", off, ...end].join(`
`);
  }
  const empty = dirs.map(trimDir).filter((entry) => !settings.exclude.includes(entry) && !docs.some((doc) => isDoc(doc.path, [entry], settings.maxDepth))).map((entry) => `- ${entryName(entry)} — ${isFile(entry) ? "no such file" : missing.includes(entry) ? "no such folder" : "no documents"}`);
  if (docs.length === 0)
    return [MAP_START, "", `## Documents`, "", "none:", ...empty, ...end].join(`
`);
  const folders = new Map;
  for (const doc of docs) {
    const folder = dirname(doc.path);
    folders.set(folder, [...folders.get(folder) ?? [], doc]);
  }
  const sorted = [...folders].sort(([a], [b]) => a.localeCompare(b));
  const body = sorted.map(([folder, inside]) => [
    `### ${folder}/`,
    "",
    inside.map((doc) => [
      `- \`${doc.path}\` — ${doc.archived ? "[archived] " : ""}${doc.description ?? "no description: add `description:` to its frontmatter"}`,
      ...mapSectionRows(doc.archived ? [] : doc.sections),
      ...!doc.archived && doc.sections.length && doc.pins.length ? [""] : [],
      ...pinRows(doc.pins)
    ].join(`
`)).join(`

`)
  ].join(`
`));
  const nothing = empty.length === 0 ? [] : ["", "Nothing to list:", ...empty];
  const pins = pinnedOver(docs, settings);
  return [
    MAP_START,
    "",
    `## Documents`,
    "",
    "Open a document for numbers, commands and names: the map only points.",
    ...pins === null ? [] : ["", pins],
    "",
    body.join(`

`),
    ...nothing,
    ...end
  ].join(`
`);
}
function withMap(shift, map) {
  if (shift === null) {
    return `# Shift

How this project keeps its knowledge. The rules are written on the owner's word; the map below is the mod's.

${map}
`;
  }
  const lines = shift.split(`
`);
  const { start, end } = mapBounds(lines);
  if (end === -1)
    return `${shift.trimEnd()}

${map}
`;
  return [...lines.slice(0, start), map, ...lines.slice(end + 1)].join(`
`);
}
function mapBounds(lines) {
  const opener = `${MAP_START.slice(0, MAP_START.indexOf(" — "))} — `;
  const start = lineOutside(lines, (line) => {
    const trimmed = line.trim();
    return trimmed.startsWith(opener) && trimmed.indexOf("-->") === trimmed.length - 3;
  });
  const end = start === -1 ? -1 : lineOutside(lines, (line) => line.trim() === MAP_END, start + 1);
  return { start, end };
}
async function refreshDocs(project, { tocs = true } = {}) {
  const { store, root } = project;
  const settings = project.settings.docs;
  const docs = [];
  if (project.problem)
    return docs;
  for (const path of await docPaths(store, root, settings.dirs, settings.maxDepth)) {
    if (path === project.settings.files.shift || excludedDoc(project.settings, path))
      continue;
    let text = await store.read(`${root}/${path}`) ?? "";
    const next = tocs && settings.toc ? withToc(text) : null;
    if (next !== null && next !== text) {
      await store.write(`${root}/${path}`, next);
      text = next;
    }
    docs.push(readDoc(path, text));
  }
  const missing = [];
  for (const entry of settings.dirs.map(trimDir)) {
    if (!excludedDoc(project.settings, trimDir(entry)) && !await store.exists(`${root}/${entry}`))
      missing.push(entry);
  }
  const shift = `${root}/${project.settings.files.shift}`;
  const current = await store.read(shift);
  const knowledge = knowledgeMap(await readKnowledge(project));
  if (current === null && await store.exists(shift))
    return docs;
  const legacy = project.settings.files.legacyMap;
  if (legacy && current === null && await store.exists(`${root}/${legacy}`, "checked").catch(() => true))
    return docs;
  if (current === null && !docs.length && !knowledge)
    return docs;
  const map = withMap(current, renderMap(docs, settings, missing, knowledge));
  if (map !== current && !("deny" in await keepRecordsOut(project)))
    await store.write(shift, map);
  return docs;
}
function pinRows(pins) {
  return pins.flatMap((pin) => [
    `  pinned${pin.section === null ? "" : ` (${pin.section})`}:`,
    ...pin.text.split(`
`).map((line) => line.trim().replace(/^[-*+] +/, "")).filter((line) => line !== "").map((line) => `    · ${line}`)
  ]);
}
function pinnedOver(docs, settings) {
  const size = docs.reduce((sum, doc) => sum + doc.pins.reduce((each, pin) => each + pin.text.length, 0), 0);
  return size <= settings.maxPinned ? null : `Pinned: ${size} characters, over \`[docs] max_pinned = ${settings.maxPinned}\` in the settings — every block still shows. Unpin what is not needed in every task, or tell the owner to raise the limit.`;
}
function readDoc(path, text) {
  const meta = frontmatter(text);
  return {
    path,
    description: meta.get("description") || null,
    archived: meta.get("archived") === "true",
    sections: mappedSections(text),
    pins: pinned(text)
  };
}

// adapters/npm/core/history.ts
function renderHistory(entries, total) {
  if (entries.length === 0)
    return "No shifts in this project yet.";
  const blocks = entries.map((entry) => {
    if (entry.about === null)
      return `### ${entry.name}

No about.md.`;
    const about = readAbout(entry.about);
    return `### ${entry.name} · ${about.after ?? "?"} · ${about.result ?? "?"}

${about.description ?? ""}`;
  });
  const head = `Saved shifts, oldest first: ${entries.length} of ${total}.`;
  const older = entries.length < total ? [`For earlier shifts, call shift_history with before="${entries[0]?.name}".`] : [];
  return [head, ...blocks, ...older].join(`

`);
}
// adapters/npm/core/flows.ts
async function acceptShift(project, call) {
  const { store, root, settings } = project;
  const { input } = call;
  const stale = await staleLayout(project);
  if (stale !== null)
    return { deny: stale };
  const letter = await store.read(resolvePath(root, input.letter));
  if (letter === null)
    return { deny: `No letter at ${input.letter}. Write it (usually ${LETTER}) and call again.` };
  const letterProblem = checkLetter(letter);
  if (letterProblem !== null)
    return { deny: letterProblem };
  const parts = sections(letter);
  const opening = parts.get(LETTER_SECTIONS[0]) ?? "";
  const description = input.about ?? openingParagraph(opening);
  if (!description)
    return { deny: 'Start "Where I am" with a paragraph describing the work and its outcome.' };
  if (description.length > ABOUT_MAX)
    return { deny: `Shorten the opening paragraph of "Where I am" to ${ABOUT_MAX} characters. Keep further details in the next paragraph.` };
  const kept = await keepRecordsOut(project);
  if ("deny" in kept)
    return kept;
  if (settings.enabled)
    await refreshDocs(project);
  const work = await readRecords(project);
  if (work === null)
    return { deny: `No board: create ${BOARD} by the sections in ${GUIDE_TOOL} and call again.` };
  const entries = await savedEntries(project);
  const workProblem = await currentWorkProblem(project, work, entries);
  if (workProblem !== null)
    return { deny: workProblem };
  const shift = {
    after: input.after,
    review: input.review,
    letter,
    hold: parts.get(HOLD) ?? "",
    dir: "",
    board: `${root}/${BOARD}`,
    owner: `${root}/${settings.files.owner}`,
    sessionId: call.sessionId,
    about: description,
    at: call.at
  };
  const about = renderAbout({ ...shift, result: OUTCOME.pending });
  const files = savedFiles(work, letter, project.settingsText);
  const previous = entries.toReversed().find((e) => e.state === "complete" && readAbout(e.about).session === call.sessionId);
  shift.dir = await archiveCall(project, {
    action: "begin",
    ...project.working ? { expected: await project.working.revisions(), session: project.working.session } : {},
    key: JSON.stringify([call.sessionId, call.at]),
    files,
    about,
    compare: previous?.id
  });
  if (!shift.dir)
    return { deny: "Nothing changed in the records since the last shift. Record progress before shifting." };
  const earlier = entries.find((e) => e.id === shift.dir);
  if (earlier)
    shift.at = Date.parse(frontmatter(earlier.about).get("at") ?? "");
  const accepted = ACCEPTED(shift.dir, input.after);
  return { shift, result: kept.excluded === null ? accepted : `${EXCLUDED(kept.excluded)}

${accepted}` };
}
async function currentWorkProblem(project, work, entries) {
  return checkWork(work, project) ?? ownerRevisionProblem(project, work.owner, entries);
}
async function shiftHistory(project, count, before) {
  const page = await hasArchive(project) ? await archiveCall(project, { action: "page", limit: count, before }) : { entries: [], total: 0 };
  if (before && !page.entries.length)
    return "No earlier saved shifts.";
  return renderHistory(page.entries.map((e) => ({ name: e.id, about: e.about })), page.total);
}
async function handBack(project, dir, actor, preview = true) {
  return {
    work: await readRecords(project),
    knowledge: project.settings.knowledge,
    owner: project.settings.files.owner,
    recent: await recentShifts(project, dir, project.deliveryKey ?? actor, preview),
    dir,
    remarks: await docsReport(project)
  };
}
async function sessionFiles(project, { refresh = true } = {}) {
  const { store, root, settings } = project;
  if (!settings.enabled || await staleLayout(project) !== null)
    return [];
  if (refresh)
    await refreshDocs(project);
  const paths = [...new Set([settings.files.shift, settings.files.owner, settings.files.glossary, ...settings.files.always])];
  const loaded = await Promise.all(paths.map(async (path) => ({ path, text: await store.read(`${root}/${path}`) })));
  return loaded.filter((file) => file.text !== null);
}
async function staleLayout({ store, root }) {
  if (await store.exists(`${root}/${DIR}/sessions`) && !await store.exists(`${root}/${BOARD}`)) {
    return `${DIR}/ here is the shift skill's: it has sessions/ and no board. Check the project root before using Shift here.`;
  }
  return null;
}
async function tasksView(_project) {
  return "Use the project’s chosen tracker. For the Shift board, run sft case list from the project root.";
}

// adapters/npm/core/hint.ts
var UNASSISTED_HINT = `The harness let the history go by itself, without your shift: there is no letter, only its digest is in memory. Before going on, read the board \`${BOARD}\`. If resuming a tracked issue, check it with the project tracker.`;

// adapters/npm/core/loop.ts
async function holdShift(loop, shift) {
  await loop.update((state) => ({ ...state, pending: shift }));
}
// adapters/npm/core/texts/tools.ts
var REVIEW_DESCRIPTION = "Confirm you reviewed the documentation, section summaries and owner decisions affected by this work. Use updated if you brought them up to date, or no_changes_needed if they were already current.";
var TOOL_DESCRIPTION = `Make a shift: the stretch's history is let go, and you continue from your letter to yourself (after: continue) or wait for the owner (after: wait). Before the call, prepare the board and letter and confirm your review of the affected documentation and owner decisions. Read ${GUIDE_TOOL} once per project. After the call, end the turn: one line with continue; with wait, your whole answer to the owner — it is all they read. Only the main agent shifts: a subagent's call is refused.`;
var GUIDE_SECTIONS = ["flow", "records", "migration"];
var GUIDE_DESCRIPTION = `Read once before your first shift in a project. Use section "flow" for the shift, letter, refusals and saved history. Use "records" for documentation and keeping records. Use "migration" for upgrading an existing project and retiring old files.`;
var SETUP_DESCRIPTION = "Show the project's effective settings, defaults and the version that introduced each key, the record checks a shift makes, the files loaded into the session and any changes since they were loaded, document remarks and the layout of .shift/. Call without a section to list every missing map summary in active mapped documents and local knowledge.";
var SETUP_SCHEMA = { type: "object", properties: {} };
var HISTORY_DESCRIPTION = `Past shifts in brief, oldest first: their IDs, outcomes and descriptions. count — how many of the latest (default ${HISTORY_DEFAULT}).`;
var STATUS_DESCRIPTION = "How full the history is: used of the window, where the harness lets it go by itself, the growth since the last shift, when the next shift hints come, and what the history grew from most. Read-only.";
var STATUS_SCHEMA = { type: "object", properties: {} };
var OUTLINE_DESCRIPTION = "A document's description and its ## and ### sections with line numbers, to read only the section you need. path — from the project's root.";
var OUTLINE_SCHEMA = {
  type: "object",
  properties: { path: { type: "string", description: "The document, from the project's root." } },
  required: ["path"]
};
var MENTIONS_DESCRIPTION = "Which documents of the project mention a file: its name without the folder, as a whole word. Call it after changing code, before calling the work done, to check those documents against the change.";
var MENTIONS_SCHEMA = {
  type: "object",
  properties: { file: { type: "string", description: "The file whose name to look for; a path or just the name." } },
  required: ["file"]
};
var GUIDE_SCHEMA = {
  type: "object",
  properties: {
    section: { type: "string", enum: [...GUIDE_SECTIONS], description: "Optional part to read. Omit for the complete guide." }
  }
};
var HISTORY_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["list", "read", "compare", "export", "delete", "search"] },
    id: { type: "string", description: "Saved shift ID." },
    query: { type: "string", description: "Local search across saved shift records." },
    before: { type: "string", description: "List shifts older than this saved ID (exclusive)." },
    other: { type: "string", description: "Second ID to compare against." },
    file: { type: "string", description: "Record to read, default letter.md." },
    count: {
      type: "integer",
      minimum: 1,
      maximum: HISTORY_MAX,
      description: `How many of the latest shifts to show, default ${HISTORY_DEFAULT}.`
    }
  }
};
var TOOL_SCHEMA = {
  type: "object",
  properties: {
    letter: {
      type: "string",
      description: `The logical path of the applied working letter, usually ${LETTER}. Open "Where I am" with 2–3 short sentences about the work and its outcome. Shift uses that paragraph in history.`
    },
    after: {
      type: "string",
      enum: [...AFTER],
      description: "continue — you go on right after the shift; wait — you wait for the owner."
    },
    review: { type: "string", enum: [...SHIFT_REVIEWS], description: REVIEW_DESCRIPTION },
    about: {
      type: "string",
      description: `Optional legacy description. Omit when using the opening paragraph of the letter.`
    }
  },
  required: ["letter", "after", "review"]
};
var START_DESCRIPTION = "Initialize Shift in this project when the owner explicitly asks to start using it. Do not call it otherwise.";
var TOOL_TEXTS = {
  [START_TOOL]: {
    label: "Start Shift",
    brief: "start Shift here, on the owner's explicit request.",
    description: START_DESCRIPTION,
    schema: { type: "object", properties: {} }
  },
  [READ_TOOL]: {
    label: "Read knowledge or documentation",
    brief: "read the project map, a mapped file, or a section by heading.",
    description: "Read the project map at .shift/SHIFT.md or a project document or local knowledge file it lists. Pass an exact heading to read its text and nested entries. Omit section for the whole file.",
    schema: { type: "object", properties: { path: { type: "string" }, section: { type: "string" } }, required: ["path"] }
  },
  [RECORD_TOOL]: {
    label: "Working records",
    brief: "read, edit and import current Markdown records.",
    description: "Read current Markdown by logical name. Replace one exact passage at its revision. For long edits checkout a temporary file, edit it and apply using the returned revision. Use drafts to recover a draft or discard to remove it. Import validates existing internal files before adopting them together. Delete removes a current knowledge record at its revision after its loose source has been retired.",
    schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "read", "replace", "checkout", "apply", "drafts", "discard", "delete", "import"] },
        name: { type: "string", description: "board.md, letter.md, OWNER.md, GLOSSARY.md, SHIFT.md or knowledge/<name>.md" },
        revision: { type: "string" },
        find: { type: "string" },
        replacement: { type: "string" },
        section: { type: "string" }
      },
      required: ["action"]
    }
  },
  [GUIDE_TOOL]: {
    label: "Shift guide",
    description: GUIDE_DESCRIPTION,
    brief: "the shift procedure and record formats, optionally by section.",
    schema: GUIDE_SCHEMA
  },
  [TOOL]: { label: "Shift", description: TOOL_DESCRIPTION, brief: "make a shift.", schema: TOOL_SCHEMA },
  [HISTORY_TOOL]: {
    label: "Shift history",
    description: HISTORY_DESCRIPTION,
    brief: "what happened in past shifts, briefly.",
    schema: HISTORY_SCHEMA
  },
  [STATUS_TOOL]: {
    label: "Shift status",
    description: STATUS_DESCRIPTION,
    brief: "how full the history is, when the next hints come, and what it grew from.",
    schema: STATUS_SCHEMA
  },
  [SIZES_TOOL]: {
    label: "Shift sizes",
    description: "Report estimated token counts by entity for the session and continuation, and for the last three saved letters. Returns sizes and paths only.",
    brief: "sizes of delivered records and saved letters.",
    schema: SETUP_SCHEMA
  },
  [SETUP_TOOL]: {
    label: "Shift setup",
    description: `${SETUP_DESCRIPTION} Use section runtime for archive information or tasks for the project task command.`,
    brief: "report project setup, record checks and missing map summaries on request.",
    schema: { type: "object", properties: { section: { type: "string", enum: ["runtime", "tasks", "sbd"] } } }
  },
  [OUTLINE_TOOL]: {
    label: "Document outline",
    description: OUTLINE_DESCRIPTION,
    brief: "a document's description and sections with line numbers: read only the section you need.",
    schema: OUTLINE_SCHEMA
  },
  [MENTIONS_TOOL]: {
    label: "Documents mentioning a file",
    description: MENTIONS_DESCRIPTION,
    brief: "which documents mention a file: call it after changing code, before calling the work done.",
    schema: MENTIONS_SCHEMA
  }
};

// adapters/npm/core/input.ts
var SHIFT_REVIEW_REQUIRED = `Pass review as ${quote(SHIFT_REVIEWS, " or ")}. ${REVIEW_DESCRIPTION}`;
function isShiftReview(value) {
  return isOneOf(SHIFT_REVIEWS, value);
}
function text(raw, key) {
  const value = raw[key];
  return typeof value === "string" ? value.trim() : "";
}
function optional(raw, key) {
  return text(raw, key) === "" ? null : text(raw, key);
}
function parseShiftInput(raw) {
  const letter = text(raw, "letter");
  const after = raw.after;
  const review = raw.review;
  if (!isShiftReview(review))
    return SHIFT_REVIEW_REQUIRED;
  if (letter === "")
    return `letter is empty: write the letter to yourself (${LETTER}) and pass its path.`;
  if (!isOneOf(AFTER, after))
    return `after must be ${quote(AFTER, " or ")}.`;
  if (raw.about === undefined)
    return { letter, after, review };
  const about = text(raw, "about");
  if (!about)
    return "about is empty: describe what the stretch did and where you stand.";
  if (about.includes(`
`))
    return "about is one line, without line breaks.";
  if (about.length > ABOUT_MAX)
    return `about is ${about.length} characters, the limit is ${ABOUT_MAX}. Shorten it.`;
  return { letter, after, review, about };
}
function parseHistoryCount(raw) {
  const count = raw.count ?? HISTORY_DEFAULT;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > HISTORY_MAX) {
    return `count is an integer from 1 to ${HISTORY_MAX}.`;
  }
  return count;
}
function parsePath(raw, key) {
  return optional(raw, key);
}
// adapters/npm/core/observed-context.ts
async function observeContext({ root, store }, host, session, source, observation) {
  if (!session || !store.archive)
    return;
  try {
    if (!await store.exists(`${root}/${DIR}/workspace-id`))
      return;
    await store.archive(root, JSON.stringify({ action: "context-put", host, session, source, ...observation }));
  } catch {}
}
// adapters/npm/core/map-import.ts
async function prepareMapImport(records, disk, root, map, legacy, excluded) {
  const existing = await records.read(map);
  if (existing === null && legacy && await records.exists(map, "checked"))
    throw new Error("Cannot read the internal map.");
  const pending = pendingMap(existing);
  if (existing !== null && !pending)
    return null;
  if (legacy && await disk.exists(`${root}/${legacy}`, "checked")) {
    const rules = await disk.read(`${root}/${legacy}`);
    if (rules === null)
      throw new Error(`Cannot read the former map at ${legacy}.`);
    const text = stageMap(legacy, rules);
    if (text !== existing)
      await records.write(map, text, existing);
    return { text, rules };
  }
  if (!pending || existing === null)
    return null;
  const selected = legacy ? pending.path === legacy : excluded.includes(pending.path);
  return { text: existing, rules: selected ? pending.rules : "" };
}
function stageMap(path, rules) {
  return `<!-- shift:map-import ${textFingerprint(rules)} ${JSON.stringify(path)} -->
${rules}`;
}
function pendingMap(text) {
  const marker = text?.match(/^<!-- shift:map-import (\d+) ("[^\n]*") -->\n/);
  if (!text || !marker?.[2])
    return null;
  const rules = text.slice(marker[0].length);
  if (textFingerprint(rules) !== Number(marker[1]))
    return null;
  try {
    const path = JSON.parse(marker[2]);
    return typeof path === "string" ? { path, rules } : null;
  } catch {
    return null;
  }
}

// adapters/npm/core/working.ts
var names = [BOARD, LETTER, OWNER, GLOSSARY, SHIFT_FILE];
var fileKeys = {
  [OWNER]: "owner",
  [GLOSSARY]: "glossary"
};

class WorkingRecords {
  project;
  disk;
  session;
  loaded;
  constructor(project, disk, session) {
    this.project = project;
    this.disk = disk;
    this.session = session;
  }
  all() {
    this.loaded ??= this.disk.exists(`${this.project.root}/${ARCHIVE_DB}`).then((exists) => exists ? archiveCall(this.project, { action: "working-list", session: this.session }) : {});
    return this.loaded;
  }
  async revisions() {
    return Object.fromEntries(Object.entries(await this.all()).map(([name, r]) => [name, r.revision]));
  }
  key(path) {
    const p = fromRoot(this.project.root, path);
    if (this.project.settings.commit || this.project.settings.files.always.includes(p))
      return null;
    for (const key of ["owner", "glossary"]) {
      if (this.project.set.has(`files.${key}`) && this.project.settings.files[key] === p)
        return null;
    }
    const key = fileKeys[p];
    if (key && (this.project.set.has(`files.${key}`) || this.project.settings.files[key] !== p))
      return null;
    if (!names.includes(p) && !(dirname(p) === KNOWLEDGE && !basename(p).includes("\\") && basename(p).endsWith(".md") && basename(p).length > 3))
      return null;
    return p.slice(DIR.length + 1);
  }
  async put(changes, session = this.session) {
    const before = await this.all();
    const updated = await archiveCall(this.project, { action: "working-write", session, changes });
    this.loaded = session === this.session ? Promise.resolve({ ...before, ...Object.fromEntries(Object.entries(updated).filter(([n]) => Object.hasOwn(changes, n))) }) : undefined;
    return updated;
  }
  async remove(file, revision) {
    await archiveCall(this.project, { action: "working-delete", file, revision });
    this.loaded = undefined;
  }
  async importFiles() {
    const { root } = this.project;
    const paths = [...names, ...(await this.disk.list(`${root}/${KNOWLEDGE}`, "file")).map((n) => `${KNOWLEDGE}/${n}`)];
    const current = await archiveCall(this.project, { action: "working-list", session: "" });
    const changes = {};
    for (const path of paths) {
      const name = this.key(path);
      if (!name || current[name] || !await this.disk.exists(`${root}/${path}`))
        continue;
      const text = await this.disk.read(`${root}/${path}`);
      if (text === null)
        throw new Error(`Cannot import ${path}; existing file is unreadable.`);
      const problem = recordProblem(name, text, true) ?? (path === OWNER ? await ownerRevisionProblem(this.project, text) : null);
      if (problem)
        throw new Error(`Cannot import ${path}: ${problem}`);
      changes[name] = { text, revision: "" };
    }
    if (Object.keys(changes).length)
      await this.put(changes, "");
    return Object.keys(changes);
  }
  store() {
    const disk = this.disk;
    const entries = async (path) => {
      const dir = fromRoot(this.project.root, path);
      if (dir !== DIR && dir !== KNOWLEDGE)
        return [];
      return Object.entries(await this.all()).filter(([n]) => dirname(`${DIR}/${n}`) === dir && this.key(`${DIR}/${n}`));
    };
    return {
      ...disk,
      read: async (path) => {
        const key = this.key(path);
        return (key && (await this.all())[key]?.text) ?? disk.read(path);
      },
      exists: async (path, mode) => {
        const key = this.key(path);
        return !!(key && (await this.all())[key]) || await disk.exists(path, mode);
      },
      write: async (path, text, expected) => {
        const key = this.key(path);
        if (!key)
          return disk.write(path, text, expected);
        const old = (await this.all())[key];
        if (!old && await disk.exists(path))
          return disk.write(path, text, expected);
        if (expected !== undefined && (old?.text ?? null) !== expected)
          throw new Error("Record changed during initialization.");
        await this.put({ [key]: { text, revision: old?.revision ?? "" } });
      },
      list: async (path, kind) => {
        const physical = await disk.list(path, kind);
        if (kind !== "file")
          return physical;
        return [...new Set([...physical, ...(await entries(path)).map(([name]) => basename(name))])].sort();
      },
      stamps: async (path) => {
        const result = await disk.stamps(path);
        for (const [name, entry] of await entries(path))
          result[basename(name)] = entry.revision;
        return result;
      }
    };
  }
}

// adapters/npm/core/project.ts
var OPTIONAL = ["knowledge", "files.owner", "files.glossary"];
function plainDefaults(source) {
  const parsed = parseSettings(source);
  return typeof parsed !== "string" && canonical(parsed.settings) === canonical(DEFAULT_SETTINGS) && !OPTIONAL.some((key) => parsed.set.has(key));
}
function canonical(value) {
  if (Array.isArray(value))
    return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(",")}}`;
  return JSON.stringify(value);
}
var RECORD_FILES = [NAMES.board, NAMES.letter, NAMES.owner, NAMES.glossary, NAMES.shift, basename(ARCHIVE_DB)];
var KIND_FILES = Object.keys(KINDS).map((kind) => `${kind}.md`);
async function readable(store, path) {
  return await store.read(path).catch(() => null) !== null;
}
async function hasRecords(store, root) {
  if (await store.exists(`${root}/${ARCHIVE_DB}/data.mdb`))
    return true;
  const dir = `${root}/${DIR}`;
  const listed = await store.stamps(dir).catch(() => null);
  if (listed === null || Object.keys(listed).length === 0 && await store.exists(dir).catch(() => false)) {
    if ((await Promise.all(RECORD_FILES.map((name) => readable(store, `${dir}/${name}`)))).some(Boolean))
      return true;
  } else if (RECORD_FILES.some((name) => Object.hasOwn(listed, name)))
    return true;
  const knowledge = `${root}/${KNOWLEDGE}`;
  const files = await store.list(knowledge, "file").catch(() => []);
  if (files.some((name) => name.endsWith(".md") && name.length > 3))
    return true;
  if (await store.listing?.(knowledge) === "denied")
    return true;
  return files.length === 0 && await store.exists(knowledge).catch(() => false) ? (await Promise.all(KIND_FILES.map((name) => readable(store, `${knowledge}/${name}`)))).some(Boolean) : false;
}
async function loadProject(store, root, actor, letterSession = actor, lifecycle) {
  const path = `${root}/${SETTINGS}`;
  const project = (text, parsed) => {
    const problem = typeof parsed === "string" ? parsed : null;
    const p = {
      store,
      root,
      actor,
      settingsText: text,
      problem,
      settings: typeof parsed === "string" ? DEFAULT_SETTINGS : parsed.settings,
      set: typeof parsed === "string" ? new Set : parsed.set,
      started: true
    };
    if (!problem && store.nativeRecords && p.settings.enabled && !p.settings.commit) {
      p.working = new WorkingRecords(p, store, letterSession ?? "");
      p.store = p.working.store();
    }
    const records = p.store;
    const map = `${root}/${p.settings.files.shift}`;
    p.store = {
      ...records,
      read: async (path) => {
        const text = await records.read(path);
        if (path !== map)
          return text;
        const pending = pendingMap(text);
        if (!pending)
          return text;
        if (p.problem || p.settings.files.legacyMap)
          return null;
        return p.settings.docs.exclude.includes(pending.path) ? pending.rules : "";
      }
    };
    return p;
  };
  let source = await store.read(path);
  if (source === null) {
    try {
      if (await store.exists(path, "checked")) {
        const created = await store.read(path);
        if (created === null)
          return project(null, `Cannot read ${SETTINGS}.`);
        source = created;
      }
    } catch (error) {
      return project(null, `Cannot read ${SETTINGS}: ${String(error)}`);
    }
  }
  const cold = !await hasRecords(store, root) && (source === null || plainDefaults(source));
  if (lifecycle !== "init" && cold)
    return {
      store,
      root,
      actor,
      settingsText: source,
      problem: null,
      settings: { ...DEFAULT_SETTINGS, enabled: false },
      set: new Set,
      started: false
    };
  if (lifecycle === "init" && !cold)
    return project(source, parseSettings(source ?? ""));
  if (!lifecycle) {
    const parsed = parseSettings(source ?? "");
    if (typeof parsed === "string") {
      const recoverable = settingsDocument(source ?? "", true);
      if (typeof recoverable !== "string" && !recoverable.settings.enabled) {
        const disabled = project(source, recoverable);
        disabled.problem = parsed;
        return disabled;
      }
    }
    return project(source, parsed);
  }
  const document = settingsDocument(source ?? "", true);
  if (typeof document === "string")
    return project(source, document);
  const current = project(source, document);
  const initialize = source !== document.next || current.settings.docs.exclude.length > 0;
  if (!initialize && current.settings.enabled || await staleLayout(current))
    return current;
  const updated = parseSettings(document.next);
  if (typeof updated === "string")
    return project(source, updated);
  const legacy = current.settings.files.legacyMap;
  const map = `${root}/${current.settings.files.shift}`;
  try {
    const kept = await keepRecordsOut(current);
    if ("deny" in kept)
      throw new Error(kept.deny);
    if (!initialize)
      return current;
    const records = !current.settings.enabled && !current.settings.commit && store.nativeRecords ? new WorkingRecords(current, store, letterSession ?? "").store() : current.working?.store() ?? store;
    const staged = legacy || current.settings.docs.exclude.length ? await prepareMapImport(records, store, root, map, legacy, current.settings.docs.exclude) : null;
    if (source !== document.next) {
      if (await store.read(path) !== source || source === null && await store.exists(path, "checked"))
        throw new Error("Settings changed during initialization. Retry at the next session start.");
      await store.write(path, document.next, source);
    }
    if (staged)
      await records.write(map, staged.rules, staged.text);
    return project(document.next, updated);
  } catch (error) {
    if (source !== document.next && !legacy && !current.settings.docs.exclude.length && await store.read(path) === document.next)
      return project(document.next, updated);
    current.problem = `Could not initialize ${SETTINGS}: ${String(error)}`;
    return current;
  }
}
async function hasBoard(project) {
  if (project.working && Object.hasOwn(await project.working.all(), NAMES.board))
    return true;
  const files = await project.store.stamps(`${project.root}/${DIR}`).catch(() => null);
  if (files !== null && Object.hasOwn(files, NAMES.board))
    return true;
  return readable(project.store, `${project.root}/${BOARD}`);
}
async function plan(now) {
  const foreign = await staleLayout(now);
  if (foreign !== null)
    return { deny: foreign };
  if (now.problem !== null)
    return { deny: now.problem };
  if (now.started && !now.settings.enabled)
    return { deny: OFF_START };
  if (!now.started)
    return null;
  if (await hasBoard(now))
    return { project: now, created: false };
  return { project: now, noBoard: true };
}
async function startProject(project) {
  const store = project.working?.disk ?? project.store;
  const { root, actor } = project;
  const board = `${root}/${BOARD}`;
  const decided = await plan(await loadProject(store, root, actor));
  if (decided !== null)
    return decided;
  const current = await loadProject(store, root, actor, actor, "init");
  if (current.problem !== null)
    return { deny: current.problem };
  if (!current.settings.enabled)
    return { deny: OFF_START };
  const again = await plan(await loadProject(store, root, actor));
  if (again !== null)
    return again;
  const kept = await keepRecordsOut(current);
  if ("deny" in kept)
    return kept;
  let failure = null;
  try {
    await current.store.write(board, EMPTY_BOARD, null);
  } catch (error) {
    failure = `Could not create ${BOARD}: ${String(error)}`;
  }
  const ended = await plan(await loadProject(store, root, actor));
  if (ended !== null && "deny" in ended)
    return ended;
  if (ended === null || "noBoard" in ended)
    return { deny: failure ?? `The board did not survive the start. Create ${BOARD} and call again.` };
  return { project: ended.project, created: failure === null };
}
// adapters/npm/core/role.ts
var MAIN_SHIFT_TOOLS = "Only the main session can use this Shift tool.";
// adapters/npm/core/texts/upgrade-guide.ts
var UPGRADE_GUIDE = `## Upgrading an existing project
<!-- shift:summary Upgrade the plugin, convert a legacy bbolt archive safely or import loose records. -->

### Update the installed plugin

Update the Shift package in each host you use, then reload the plugin or reopen the session to load the new tools. On the next main-session map refresh, Shift updates the generated block in \`.shift/SHIFT.md\` and preserves the project-authored rules outside it. As the agent works, it adds one-line \`shift:summary\` comments to sections it creates or revises in mapped documentation and knowledge. Run \`shift_setup\` when you want to see all outstanding gaps.

Saved shifts retain their original snapshots. A pending shift accepted by an earlier version can finish without a \`review\` value. Each new \`shift\` call requires \`review="updated"\` or \`review="no_changes_needed"\`.

At session start, Shift upgrades \`settings.toml\` in a project that has started and creates the file if it is missing. It fills defaults and help comments, preserves supported values including \`enabled = false\`, and drops retired keys. With private records, it checks that Git ignores \`.shift/\` before migrating. An unreadable or invalid settings file, a newer schema or a Git exclusion conflict needs attention. A project that has never started Shift stays as it is. [Starting a project](#starting-a-project)

### Upgrade the archive

Close older clients. Keep a complete backup of the project. Use an independent copy of the database. Shift refuses to migrate a bbolt file with hard links because retiring its contents would also change the linked copies. On Linux with glibc and on macOS, the first write to a legacy bbolt archive transfers it to LMDB under a compatible lock, verifies the converted records and keeps the original bytes in \`history.db.bbolt\`. Reading a legacy archive leaves its format in place. Old task data under \`.shift/beads/\` remains independent.

On Linux with musl, the marketplace installation has no prebuilt lock binding for legacy reads or migration. Convert a separate copy on a Linux system with glibc and the same architecture using the command below. After verification, with all clients closed, replace the musl project's \`history.db\` with the converted file and keep the original backup.

On Windows, fresh archives use the directory \`history.db\`. For a legacy bbolt file, stop all writers and convert a disposable copy on a Linux system with glibc and the same architecture. Pass \`{"action":"migrate"}\` on standard input to \`node <installed-package>/archive/cli.mjs <copy>/history.db\`; keep the returned digest and counts. Check the working records and waiting letters on the copy. With all clients closed, retain the original Windows file in the backup and place the verified LMDB file in a new \`history.db\` directory as \`data.mdb\`. The database creates its own lock file when opened. Reopen and verify the project before resuming writes.

This completes the routine update. Continue below only if the project has loose legacy files to migrate.

### Migrate loose legacy records

If the old settings pointed to an external map with \`[files] shift\`, startup copies its rules into the internal map when one does not already exist. It rebuilds the generated section, excludes the former path from automatic documentation updates and keeps the original. If the source is inaccessible, startup keeps the old setting and retries at a later start. An existing internal map takes precedence. Use the steps below for loose internal records, including an older \`.shift/SHIFT.md\`. A directory with \`.shift/sessions/\` and no board belongs to the separate shift skill. Check the project root and leave that workspace alone.

1. Inventory \`.shift/\`, configured file sources and any pending work. Stop other writers and make a verified private backup outside \`.shift/\` before importing or retiring originals. Check the effective settings and diagnostics with \`shift_setup\`.
2. Run \`shift_record(action="import")\` for existing internal \`board.md\`, \`letter.md\`, \`OWNER.md\`, \`GLOSSARY.md\`, \`SHIFT.md\` and top-level \`knowledge/*.md\`. The tool validates the missing records as a batch. If it refuses, fix the named source or explicitly archive an obsolete record, then retry. Existing database revisions and loose sources are preserved. A loose letter imported this way seeds chats until they write their own. With \`commit = true\`, edit the configured files directly. In every project, explicit file sources stay in use at their configured paths.
3. Review the content before cleanup. Keep the board's current goals and focus. Move lasting decisions and lessons to the appropriate records. If a legacy \`knowledge/glossary.md\` blocks import, merge its terms into the configured glossary and move the old file out of \`.shift/\`. If it already exists in the database, retire its loose source first, then use \`shift_record(action="delete", name="knowledge/glossary.md", revision=...)\` with its current revision. Preserve unresolved owner rules and update the record to the current format when editing it. If the board, owner record or letter is missing, use the guide's \`records\` and \`flow\` sections to rebuild it from the project's current evidence.
4. Read records back with \`shift_record(action="read", name=...)\` and compare with the loose sources, including sources the import skipped because the database already had a record. Reconcile differences before retiring either version. For \`SHIFT.md\`, compare the project-authored rules because Shift regenerates the map. Run \`shift_setup\` again. Move verified loose duplicates into the private archive. Check references to an external map before retiring that copy. Keep \`settings.toml\`, \`history.db\`, recoverable drafts, configured files and the optional \`bin/\` and \`beads/\` directories.
5. Archive the old \`shifts/\`, \`briefs/\` and \`archive/\` after checking their contents. Read those loose snapshots in the private archive. \`shift_history\` lists shifts saved in the database. Review \`TASKS.md\` and \`tasks/\` separately. Move useful items to the chosen tracker only after checking their IDs and outstanding work. Projects that do not need a tracker can archive the old tasks after reviewing any outstanding work. Keep other files until you know their purpose.`;

// adapters/npm/core/texts/doctrine.ts
function described(names, texts) {
  return names.map((name, at) => `- "${name}" — ${texts[name]}${at === names.length - 1 ? "." : ";"}`).join(`
`);
}
var BOARD_RULES = `The board is a state, not a diary:
- lines are rewritten in place, nothing new is appended on top of the old;
- keep dates off the board; each shift records its own time;
- no more than ${BOARD_MAX_LINES} lines.

Sections, as \`##\` headings, all required (an empty one says "none"):
${described(BOARD_SECTIONS, {
  Goal: "the outcomes this stage should achieve. Default to an unordered list, one outcome per bullet, even for a single goal",
  "Current focus": "what the project is doing now to reach those goals. Mention concurrent directions and temporary conditions when another chat would act differently. Remove a condition when it expires"
})}

Example board:
## Goal
- Let warehouse staff record counts offline.
- Sync their counts when connectivity returns.

## Current focus
We are checking what happens when a device retries a sync. Keep the original count IDs during the trial so the receiving system can recognize a retry.

When revising an older board, read its Decisions and Dead ends. Keep an active constraint in Current focus. Preserve durable design in the appropriate document and reusable lessons according to the project's knowledge rules. Keep owner policy in the owner record. Earlier boards remain available in saved shifts.`;
var REVIEW_OWNER = "Before shifting and when a decision changes, review only the owner rules affected by the work or decision. Remove a rule whose stated condition has clearly been met. When the owner revises a decision, edit the existing rule in place. Ask the owner about an uncertain rule when the answer would change what you do.";
var TASK_TRACKING = "Task tracking and separate task statuses are optional. Use the tracker the project has chosen. Use sft case list in projects that choose the Shift board.";
var OWNER_PLACEMENT = `\`${OWNER}\` is the owner's record of decisions every new main chat needs to know. If the project has chosen a tracker, keep case-specific decisions on the card for that case. Without a chosen tracker, use \`## Case — <name>\` or its local equivalent, such as \`## Дело — <name>\`, only for temporary owner decisions about a case. End each of those decisions with \`Until <observable outcome>\`.`;
var OWNER_FORMAT = "Write each rule as a bullet followed by Permanent or Until <observable outcome>. The optional prefix [tasks ID] · or [tasks ID, ID] · points to related cards.";
var CLOSE_CASE = `When a case ends, move any general rule that still applies from the temporary case section to a general section of \`${OWNER}\`. Preserve useful reasoning or knowledge under the project's documentation rules. Remove expired decisions and delete the case section once empty. Do this as part of closing the case without separate approval.`;
var SECTION_SUMMARIES = `When you create or edit a \`##\` section in an active mapped document or a local knowledge file, put a one-line summary on the next nonblank line after the heading. Use \`<!-- shift:summary Read before changing delivery during a shift. -->\` and say when to open the section. When revising a section, check the summary against the finished text and update it if the meaning changed. When a section matches your situation, open it with \`${READ_TOOL}\` before acting.`;
var NEXT_CONTENT = "the known result so far, the next concrete action and how to tell when that action is complete";
var OWNER_RULES = `${OWNER_PLACEMENT}

Group rules under ## headings, up to ${OWNER_MAX_LINES} lines. Write "none" when empty. Quote wording that determines the rule. ${OWNER_FORMAT}

\`\`\`md
## Project tools
- Use the project launcher.
  Permanent

## Case — Private preview
- Keep the preview private.
  Until the owner approves public access
\`\`\`

${CLOSE_CASE} ${REVIEW_OWNER} A closed issue settles an expiry condition when the rule names that closure. Keep an uncertain rule in force until it is clarified. Remove exact duplicates of standing instructions. Keep one-off requests in the letter or the issue. An existing free-form record can cross its first shift and later shifts while it matches the latest saved OWNER. Convert the whole record on edit.`;
var KNOWLEDGE_KINDS = `- \`traps\` — what behaves not as expected: \`### <symptom>\`, then ${KINDS.traps.join(" and ")};
- \`lessons\` — an approach that worked or failed: \`### <approach>\`, then ${KINDS.lessons.join(" and ")};
- \`runbook\` — what is run and with what: \`### <task>\`, a command block, then ${KINDS.runbook.join(" and ")};
- \`facts\` — how the project, its tools or its harness behave: \`### <fact>\`, then ${KINDS.facts.join(" and ")} (how it was established).

Terms are not a kind: they live in \`${GLOSSARY}\`.`;
var KNOWLEDGE_RULES = `\`${KNOWLEDGE}/\` is what you learned that stays true for months: traps, lessons, commands, facts. One file per kind — \`<kind>.md\`, or \`<kind>-<topic>.md\` once split by topic; a frontmatter with \`kind\` and \`about\` (what is in the file and where the neighbouring files are); entries grouped under \`##\` headings by topic. Kinds and the fields every entry carries:
${KNOWLEDGE_KINDS}

No dates, no more than ${KNOWLEDGE_MAX_LINES} lines per file. Freshness is checked when an entry is used, not by age: an entry that lied is fixed or removed right away; a trap met a third time is rewritten as a rule. Writing into a section, clear out what is dead there: a trap about code that is gone, an entry a later one covers, a one-off case with no conclusion, a copy of the project's docs. The session map in \`${SHIFT_FILE}\` lists the files and their ## topics. When a symptom looks familiar, use \`${READ_TOOL}\` to open the topic or a single ### entry before investigating it again.`;
var GLOSSARY_RULES = `\`${GLOSSARY}\` holds the project's own words, one article each — names, codes, abbreviations, terms that mean something particular here:

\`\`\`
## Stretch
Variants: stretches
Means: the work between two shifts.
Avoid: session
Where: the owner says «отрезок».
Unconfirmed: is a stretch ever longer than a session?
\`\`\`

Each field is one line. \`Means\` says what the thing is, not what it does, in one or two sentences; \`Avoid\` — words not to use for it, so one thing has one name; \`Variants\` and \`Where\` as needed. Labels are in English; the term and its meaning in the language the term lives in. Write an article as a term settles in the talk, not at a shift. A meaning you inferred and did not check with the owner carries \`Unconfirmed: <what to ask>\` — ask, then drop the line. Only this project's words; no general programming terms.`;
var SHIFT_RULES = `\`${SHIFT_FILE}\` is how this project keeps its knowledge: rules written on the owner's word — where each kind of knowledge goes, how the documents are kept — and a map of the documents the mod writes between its markers. The map lists each document the settings name — a folder of them, or one such as \`AGENTS.md\` — with its \`description:\` (frontmatter: what is in the file and when to open it) and its \`##\` sections. With \`archived: true\` in its frontmatter, the entry shows its path, archive status, description and pins. Use \`${OUTLINE_TOOL}\` for its sections. A document without a description shows as such — give it one. A folder or a document of the settings with nothing to list is named in the map as \`no such folder\`, \`no documents\` or \`no such file\`: the project has no docs there, do not go searching. With \`[docs] dirs = []\` project documentation is off. Local knowledge topics remain in the map and can be read with \`${READ_TOOL}\`.

${SECTION_SUMMARIES}

A \`> [!IMPORTANT]\` block in one of those documents is pinned: the map shows it under its document with its section, so it is in front of you in every session without opening the document. Pin only what you would get wrong in any task without it, in a line or two; change it in the document, never in the map. Nothing is pinned until you pin it. Past \`[docs] max_pinned\` the map says so and still shows every block — unpin what is not needed in every task.

Those documents the mod keeps as you write them. After an Edit or a Write the map follows at once; with \`[docs] toc = true\` each document carries a toc between \`${TOC_START}\` and \`${TOC_END}\` under its \`# \` title, written by the mod from its \`##\` and \`###\` and the \`> \` line under a heading — never edit it by hand. The rest waits until the run is over, so a set of documents can be written in any order: with the next message the mod writes the tocs of the files you wrote — by any tool, a script's change is found by its file's stamp — and checks them, in one note — the tocs it wrote, so read such a file again before editing it, and the remarks: no description, a description or a file over the limits the settings set, a link to a document that is not there. The documents with remarks also come after a shift. Use \`${SETUP_TOOL}\` to list missing map summaries.`;
var LETTER_OPENING = `Open "Where I am" with one paragraph of 2–3 short sentences (up to ${ABOUT_MAX} characters). Say what you worked on, what you found or verified, and where that leaves the work. This paragraph becomes the description in later shift history.`;
function doctrineBody(tools) {
  return `# Shift

The project's main session owns the shift. Delegated agents return their work to that session. You work in stretches and decide yourself when to shift: the stretch's history is let go, and you continue from where you stopped. You do not change — only what is in front of you does. So everything you need next must be in your records, and a thought you have not written down yet goes into a letter to yourself.

## Board and letter

\`${BOARD}\` holds stage goals and the current shared focus. Read the board when starting work in an existing project. Write the next step in the letter. ${TASK_TRACKING} Update a task, owner rule, board or glossary term when it changes. No board — create it. Before starting the next item, record the outcome of this one. Follow the project's knowledge rules in \`${SHIFT_FILE}\`. For internal records use shift_record (file-backed projects use their paths): read and replace a unique passage, or checkout Markdown, edit the returned path, then apply its revision. Import validates all candidate records before saving them together. To retire a current knowledge record, move any loose original first, then use delete with its revision. At shift time, check the records and write the letter. ${LETTER_OPENING} For unfinished work, record ${NEXT_CONTENT} in Next.

Update project documentation alongside changes to interfaces, workflows or design. When you find stale guidance, verify it against the code and fix it before moving on. ${tools.includes(MENTIONS_TOOL) ? `Use \`${MENTIONS_TOOL}\` to find additional filename references. ` : ""}Shift refreshes the documentation map each time you shift.

${SECTION_SUMMARIES}

\`${SHIFT_FILE}\`, \`${OWNER}\`, \`${GLOSSARY}\` come into the session. The board and letter return after a shift. The map stays in ${SHIFT_FILE}. The settings can place the owner record and glossary elsewhere in the project.

When continuing a tracked issue, include its ID in the letter. Under Goal, use an unordered list of stage outcomes by default. Under Current focus, describe the work underway and any temporary condition other chats need. Update the board when that shared picture changes. On return, check whether the letter's Next still fits the current board. For tracked work, keep issue-specific decisions and evidence on the issue. Dates belong to the mod's snapshots.

${OWNER_PLACEMENT} ${OWNER_FORMAT} ${CLOSE_CASE} ${REVIEW_OWNER} Quote wording that determines its meaning. Keep project terms in \`${GLOSSARY}\`. Read \`${SHIFT_FILE}\` for the project's knowledge rules, documentation, knowledge topics and pinned advice. Keep knowledge local in \`${KNOWLEDGE}/\` until the owner chooses its placement.

Read \`${GUIDE_TOOL}\` before your first shift in this project. For documentation and records use section "records". For the letter, a refusal or how to continue, use "flow". For plugin updates and projects with legacy files, use "migration".

## When to shift

Keep working until the first hint unless the owner asks for an earlier shift. Each shift rebuilds the history cache and rereads the records. A finished task alone is too early. \`${STATUS_TOOL}\` shows when the next hint comes.

A soft hint is optional. Shift at a stage boundary when you can continue from your records. At the final hint, shift now. Check the records, write the letter and call \`${TOOL}\` with \`review\` before starting more work. ${REVIEW_DESCRIPTION} Use \`continue\` when work remains and you can proceed on your own.

## Tools

${tools.map((name) => `- \`${name}\` — ${TOOL_TEXTS[name]?.brief ?? ""}`).join(`
`)}`;
}
function doctrine(tools) {
  return `<${MOD} note="how the ${MOD} mod works: its tools, its records and when to shift">
${doctrineBody(tools)}
</${MOD}>`;
}
var DOC_WRITING = `When you change what someone using or maintaining the project needs to know, update the relevant document in the same change, before taking the next item. When you encounter stale guidance, check the implementation and correct it within the project's knowledge rules. Keep descriptions and headings accurate so you can find the details again after a shift.

1. Name the reader's question. If a message can arrive during a shift, for example, the reader needs to know whether the agent receives its letter before answering. Use the map to find the document that explains that behavior. Where enabled, use \`${MENTIONS_TOOL}\` to catch other documents naming a changed file. A document can explain the behavior without naming the file.
2. Rewrite the affected passage in place. Say what happens, under which conditions, and why the distinction matters. Put exact commands and limits with the interface they belong to. For example, attach a character limit to the specific field and file. Link other mentions to that passage. Create a document when a distinct topic has no home. Give it a short \`description:\` saying what question it answers and when to open it. For example: "Which message reaches the agent first. Read before changing delivery during a shift." Use \`##\` headings a reader can choose from the map, such as "Messages received during a shift". Verify any command, field name or limit you publish against its source.
3. Keep durable behavior in its document. Update Current focus when the change affects what other chats should do during this stage. For example, while two adapters still deliver messages in different orders, say which adapter needs the ordering check. Retire the line once both pass.
4. When the owner gives a decision, find earlier wording on the same subject. Name the scope (project, harness, task or field), fold refinements into the existing rule, and keep a quote where its wording matters. Recover an ambiguous reference from its source when possible. Ask if the evidence leaves two meanings that would lead to different actions.
5. When a design is superseded and its rationale is still useful, mark the reference \`archived: true\` and describe when to consult it. Keep current instructions in the active document. Read the resulting map entry as a new agent would: can you find the right document and tell when its instructions apply? Edit the description, heading or section summary that needs clarification.`;
var GRAPH_LAYOUT = `Default internal Markdown records live in .shift/history.db. Each chat writes its own letter. Record paths in the guide identify their logical names. An explicit project file source, or commit = true, stays file-backed. .shift/history.db stores letters and versioned project records for retained shifts. Copy the whole project with all writers stopped to transfer both stores and configured files.`;
var GUIDE_RECORDS = [
  "## What goes where",
  GRAPH_LAYOUT,
  `Write the next step in the letter. ${TASK_TRACKING}`,
  BOARD_RULES,
  OWNER_RULES,
  GLOSSARY_RULES,
  KNOWLEDGE_RULES,
  SHIFT_RULES,
  DOC_WRITING
].join(`

`);
var GUIDE_FLOW = `## How to shift

Use shift_record(action="checkout", name="letter.md"), edit its returned path and apply the revision before calling shift. Use drafts to recover an interrupted edit. A conflict keeps the file for reconciliation. In file-backed projects edit the configured paths directly. Check the board and current project records. ${REVIEW_OWNER} At the final hint, prepare the letter at ${LETTER} with four nonempty sections under level-two Markdown headings. Write "none" for a section with nothing to record:
- Where I am: ${LETTER_OPENING}
- Next: For unfinished work, record ${NEXT_CONTENT}. Include the issue ID when continuing tracked work.
- Unverified: what still needs evidence.
- Hold: reasoning and details to carry through the shift.

Call shift with the letter path, after and review. ${REVIEW_DESCRIPTION} Choose continue for autonomous work and wait for the owner's input. After acceptance end the turn with one line for continue, or your complete answer to the owner for wait. If refused, correct the named record and call again. Shift checks the board, owner rules, glossary, knowledge, settings, letter and recorded progress. The guide’s records section describes their formats. Read the restored letter with the board and current project records. When the letter names a card, open it in the project’s chosen tracker. For the Shift board, use sft case show with its ID.

List saved shifts with shift_history. For an older page, pass the oldest listed ID as before. Use its stable IDs to read a record, compare any pair, export or delete a completed entry. Search saved records locally with action="search" and query. The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. Continue from the current letter, delivered last. Read any retained letter by ID. Pending letters stay protected. To resume from a fresh chat use the unshift action.`;
var GUIDE = `${GUIDE_FLOW.trimEnd()}

${GUIDE_RECORDS}

${UPGRADE_GUIDE}`;

// adapters/npm/core/editing.ts
function field(raw, name) {
  const value = raw[name];
  if (typeof value !== "string")
    throw new Error(`Expected a string for ${name}.`);
  return value;
}
function replacePassage(text, find, replacement, section) {
  let start = 0, end = text.length;
  if (section !== undefined) {
    const { first, after } = sectionRange(text, section);
    const lines = text.split(`
`);
    const offset = (index) => lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
    start = Math.min(text.length, offset(first + 1));
    if (after !== undefined)
      end = offset(after);
  }
  const body = text.slice(start, end);
  const at = body.indexOf(find);
  if (!find || at < 0 || body.indexOf(find, at + 1) >= 0)
    throw new Error("Expected one exact match. Read the record and include more context.");
  return text.slice(0, start + at) + replacement + text.slice(start + at + find.length);
}
async function editRecord(p, raw) {
  const w = p.working;
  if (!w)
    throw new Error("This project uses file-backed records. Edit its Markdown files directly.");
  const action = field(raw, "action");
  if (!["list", "read", "drafts"].includes(action)) {
    const kept = await keepRecordsOut(p);
    if ("deny" in kept)
      throw new Error(kept.deny);
  }
  if (action === "import") {
    const names = await w.importFiles();
    return names.length ? `Imported ${names.join(", ")}. Originals remain on disk.` : "No new internal files to import.";
  }
  const all = await w.all();
  if (action === "list")
    return Object.entries(all).filter(([n]) => w.key(`${DIR}/${n}`)).map(([n, r]) => `${n} ${r.revision}`).join(`
`) || "No current records. Use checkout to create one, or import existing internal files.";
  const name = field(raw, "name");
  if (w.key(`${DIR}/${name}`) !== name)
    throw new Error("Unknown or file-backed record. Use a logical name such as board.md or knowledge/traps.md. Edit configured files at their paths.");
  const r = all[name] ?? { revision: "", text: "" };
  if (`${DIR}/${name}` === SHIFT_FILE && pendingMap(r.text))
    throw new Error("Map import is pending. Retry at the next session start.");
  if (!r.revision && await w.disk.exists(`${p.root}/${DIR}/${name}`))
    throw new Error("Existing Markdown record. Use import to adopt the internal files, or edit the original file.");
  if (action === "read")
    return r.revision ? `${r.revision}
${r.text}` : "Record missing. Use checkout to create it.";
  const session = w.session;
  if (!session)
    throw new Error("A session identity is required to edit records.");
  const draft = (op, revision, text = "") => archiveCall(p, { action: `draft-${op}`, session, file: name, revision, text });
  if (action === "drafts")
    return JSON.stringify(await draft("list", ""));
  if (action === "checkout") {
    const path = await draft("open", r.revision, r.text);
    return JSON.stringify({ path, revision: r.revision || "new" });
  }
  const version = field(raw, "revision");
  const revision = version === "new" ? "" : version;
  if (action === "delete") {
    if (!name.startsWith("knowledge/"))
      throw new Error("Only current knowledge records can be deleted.");
    if (await w.disk.exists(`${p.root}/${DIR}/${name}`))
      throw new Error("A loose source still exists. Move or retire that file before deleting the imported record.");
    await w.remove(name, revision);
    return `Deleted ${name}.`;
  }
  if (action === "discard") {
    const body = await draft("read", revision);
    await draft("remove", revision, body);
    return "Discarded draft.";
  }
  if (action !== "apply" && action !== "replace")
    throw new Error("Unknown record action.");
  let next;
  let diff = "";
  if (action === "apply") {
    next = await draft("read", revision);
  } else {
    const find = field(raw, "find"), replacement = field(raw, "replacement");
    if (revision !== r.revision)
      throw new Error("Record changed. Read its current revision and retry.");
    next = replacePassage(r.text, find, replacement, raw.section === undefined ? undefined : field(raw, "section"));
    diff = `
` + find.split(`
`).map((s) => `- ${s}`).concat(replacement.split(`
`).map((s) => `+ ${s}`)).join(`
`);
  }
  const bad = recordProblem(name, next);
  if (bad)
    throw new Error(bad);
  const expected = action === "apply" && r.text === next && r.revision ? r.revision : revision;
  const written = await w.put({ [name]: { text: next, revision: expected } });
  const saved = written[name];
  if (!saved)
    throw new Error("Missing record after write.");
  const result = `${name} ${saved.revision}${diff}`;
  if (action === "apply") {
    try {
      await draft("remove", revision, next);
    } catch (error) {
      return `${result}
The record was saved. Check remaining drafts before editing again. ${String(error)}`;
    }
  }
  return result;
}

// adapters/npm/core/sizes.ts
async function sizeReport(project, counter) {
  if (!project.settings.enabled)
    return "Shift is disabled in this project.";
  const count = counter ?? ((text) => Math.ceil(text.length / 4));
  const sessionRows = [];
  const continueRows = [];
  const row = (label, tokens) => `${String(tokens).padStart(7)}  ${label.replace(/[\r\n]/g, " ")}`;
  const files = await sessionFiles(project, { refresh: false });
  const doctrine = sessionDoctrine(project.settings).doctrine;
  sessionRows.push(row("Doctrine", count(doctrine)));
  for (const file of files) {
    sessionRows.push(row(file.path, count(fileBlock(file.path, file.text))));
    if (file.path === project.settings.files.shift) {
      const parts = file.text.split(`
`);
      const { start, end } = mapBounds(parts);
      if (end >= 0)
        sessionRows.push(row("  of which: documentation and knowledge map", count(parts.slice(start, end + 1).join(`
`))));
    }
  }
  const session = count([doctrine, renderSessionFiles(files)].filter(Boolean).join(`

`));
  const retained = (await savedEntries(project)).reverse();
  const saved = [];
  for (const e of retained.slice(0, 3)) {
    const letter = (await readSaved(project, e.id, NAMES.letter)).files[NAMES.letter];
    if (letter !== undefined)
      saved.push({ name: e.id, letter });
  }
  const dir = NEXT_SAVED;
  const back = await handBack(project, dir, project.actor);
  if (back.work) {
    continueRows.push(row(BOARD, count(back.work.board)));
  }
  continueRows.push(row("Recent shifts", count(renderRecent(back.recent))));
  if (back.remarks)
    continueRows.push(row("Document remarks", count(back.remarks)));
  const draft = await project.store.read(`${project.root}/${LETTER}`);
  const letter = draft ?? saved[0]?.letter ?? "";
  continueRows.push(row(draft !== null ? "Working letter" : saved.length ? "Latest saved letter" : "Letter (missing)", count(letter)));
  const continuation = count(continuePrompt(letter, back));
  return [
    counter ? "Text tokens (o200k_base)." : "Estimated text tokens (4 characters per token).",
    row("Session + continue", session + continuation),
    "",
    row("Session", session),
    ...sessionRows,
    "",
    row("Continue message", continuation),
    ...continueRows,
    "",
    "Totals include message framing and the fallback task-command instructions. The next continuation uses estimated identifiers.",
    "",
    ...saved.length ? ["Saved letters in the shift archive (outside total)", ...saved.map((entry) => row(entry.name, count(entry.letter)))] : ["No saved letters."]
  ].join(`
`);
}

// adapters/npm/core/tools.ts
var WORKER_TOOLS = new Set([READ_TOOL, OUTLINE_TOOL, MENTIONS_TOOL]);
function mayUseShiftTool(name, role) {
  return role === "main" || role === "worker" && WORKER_TOOLS.has(name);
}
var guides = { flow: GUIDE_FLOW, records: GUIDE_RECORDS, migration: UPGRADE_GUIDE };
var ROWS = [
  {
    name: START_TOOL,
    writes: true,
    run: async (_raw, call) => {
      const started = await startProject(await call.project());
      if ("deny" in started)
        return started;
      const word = "noBoard" in started ? NO_BOARD : started.created ? STARTED : ALREADY_STARTED;
      return {
        result: await sessionBlock(started.project, word, call.host),
        started: true,
        created: "noBoard" in started ? false : started.created
      };
    }
  },
  {
    name: GUIDE_TOOL,
    run: async (raw, call) => {
      const section = GUIDE_SECTIONS.find((candidate) => candidate === raw.section);
      if (raw.section !== undefined && !section)
        return { deny: `section must be one of ${GUIDE_SECTIONS.join(", ")}.` };
      const project = await call.project();
      const guide = section ? guides[section] : GUIDE;
      return { result: atPlaces(guide.trimEnd(), project.settings.files) };
    }
  },
  {
    name: TOOL,
    writes: true,
    run: async (raw, call) => {
      const input = parseShiftInput(raw);
      if (typeof input === "string")
        return { deny: input };
      if ((await call.loop.read()).pending !== null)
        return { deny: "The shift is already accepted: end the turn as its result said." };
      const cannot = await call.cannotLetGo();
      if (cannot !== null)
        return { deny: SHIFT_TOO_EARLY(cannot) };
      const accepted = await acceptShift(await call.project(), { input, at: await call.now(), sessionId: await call.sessionId() });
      if ("deny" in accepted)
        return accepted;
      await holdShift(call.loop, accepted.shift);
      return { result: accepted.result };
    }
  },
  {
    name: HISTORY_TOOL,
    writes: true,
    run: async (raw, call) => {
      if (raw.action && raw.action !== "list") {
        try {
          return { result: await historyAction(await call.project(), raw) };
        } catch (error) {
          return { deny: String(error) };
        }
      }
      const before = raw.before;
      if (before !== undefined && (typeof before !== "string" || !isSaved(before)))
        return { deny: "before must be a saved shift ID." };
      const count = parseHistoryCount(raw);
      return typeof count === "string" ? { deny: count } : { result: await shiftHistory(await call.project(), count, before) };
    }
  },
  {
    name: RECORD_TOOL,
    writes: true,
    run: async (raw, call) => {
      try {
        const project = await call.project();
        const stale = await staleLayout(project);
        return stale ? { deny: stale } : { result: await editRecord(project, raw) };
      } catch (error) {
        return { deny: String(error) };
      }
    }
  },
  {
    name: READ_TOOL,
    run: async (raw, call) => {
      const path = parsePath(raw, "path");
      if (!path)
        return { deny: "Provide a knowledge or document path from the map." };
      if (raw.section !== undefined && (typeof raw.section !== "string" || !raw.section.trim()))
        return { deny: "Name a section heading." };
      try {
        const project = await call.project();
        const result = await readMapped(project, path, raw.section);
        if (call.host) {
          const { dirs, maxDepth } = project.settings.docs;
          await observeContext(project, call.host, call.subagent ? call.childSession : project.actor, "shift-read", {
            kind: "read",
            role: call.role === "worker" ? "worker" : "main",
            path: readingPath(path, dirs, maxDepth),
            ...raw.section === undefined ? {} : { heading: raw.section },
            text: result
          });
        }
        return { result };
      } catch (error) {
        return { deny: String(error) };
      }
    }
  },
  { name: STATUS_TOOL, run: async (_raw, call) => ({ result: await call.status() }) },
  { name: SIZES_TOOL, run: async (_raw, call) => ({ result: await sizeReport(await call.project()) }) },
  {
    name: SETUP_TOOL,
    writes: true,
    run: async (raw, call) => {
      const project = await call.project();
      if (raw.section === undefined)
        return { result: await setupReport(project, await call.loaded()) };
      if (raw.section === "tasks" || raw.section === "sbd")
        return { result: await tasksView(project) };
      if (raw.section === "runtime")
        return { result: "LMDB archive" };
      return { deny: "Expected section runtime or tasks." };
    }
  },
  {
    name: OUTLINE_TOOL,
    docs: true,
    run: async (raw, call) => {
      const path = parsePath(raw, "path");
      return path === null ? { deny: "path is the document, from the project's root." } : { result: await docOutline(await call.project(), path) };
    }
  },
  {
    name: MENTIONS_TOOL,
    docs: true,
    run: async (raw, call) => {
      const file = parsePath(raw, "file");
      return file === null ? { deny: "file is the file whose name to look for." } : { result: await docsMentioning(await call.project(), file) };
    }
  }
];
var TOOLS = ROWS.map((row) => {
  const text = TOOL_TEXTS[row.name];
  if (text === undefined)
    throw new Error(`No texts for the tool ${row.name}.`);
  const run = row.run;
  const guarded = async (raw, call) => {
    const role = call.subagent ? "worker" : call.role ?? "main";
    if (!mayUseShiftTool(row.name, role)) {
      if (call.subagent && row.name === START_TOOL)
        return { deny: "Only the main agent starts Shift, not a subagent." };
      if (call.subagent && row.name === TOOL)
        return { deny: "Only the main agent shifts, not a subagent." };
      return { deny: MAIN_SHIFT_TOOLS };
    }
    if (row.name === START_TOOL)
      return run(raw, call);
    const project = await call.project();
    if (!project.started)
      return { deny: NOT_STARTED };
    if (!project.settings.enabled)
      return { deny: DISABLED };
    if (role !== "main" && row.docs && project.settings.docs.dirs.length === 0)
      return { deny: "No documentation is configured for Shift." };
    return run(raw, { ...call, role, project: async () => project });
  };
  return { ...text, writes: false, docs: false, ...row, run: guarded };
});
function shownTools(settings, started = true, role = "main") {
  if (!started)
    return role === "main" ? TOOLS.filter((tool) => tool.name === START_TOOL) : [];
  if (!settings.enabled)
    return [];
  return TOOLS.filter((tool) => mayUseShiftTool(tool.name, role) && (!tool.docs || settings.docs.dirs.length > 0));
}
async function sessionBlock(project, word, host) {
  const files = renderSessionFiles(await sessionFiles(project, { refresh: false }));
  const doctrine = sessionDoctrine(project.settings).doctrineBody;
  if (host)
    await observeContext(project, host, project.actor, "shift-start", { role: "main", doctrine, files });
  return [word, doctrine, files].filter(Boolean).join(`

`);
}
function sessionDoctrine(settings) {
  const names = shownTools(settings).map((tool) => tool.name);
  return {
    doctrine: atPlaces(doctrine(names), settings.files),
    doctrineBody: atPlaces(doctrineBody(names), settings.files)
  };
}

// adapters/npm/core/setup.ts
async function setupReport(project, loaded) {
  const { settings } = project;
  const state = project.problem !== null ? `${project.problem} A shift is refused until this is fixed.` : project.settingsText === null ? "No settings file: every key is at its default." : "It parses.";
  const keys = SETTING_KEYS.map(({ key, since, about }) => {
    const value = settingValue(settings, key);
    const where = project.set.has(key) ? `set here, default ${settingValue(DEFAULT_SETTINGS, key) ?? "unset"}` : "default";
    return `- \`${tomlKey(key)}\` = ${value ?? "unset"} — ${where}, since ${since}: ${about}`;
  });
  const files = await sessionFiles(project, { refresh: false });
  const doctrineChars = atPlaces(doctrine(shownTools(settings).map((tool) => tool.name)), settings.files).length;
  const held = [...(loaded ?? "").matchAll(/(?:^<[^\n]*>|<\/file>)\n+<file path="([^"]+)">\n/g)].map((found) => found[1] ?? "");
  const gone = held.filter((path) => !files.some((file) => file.path === path));
  const stale = [
    ...loaded === null ? [] : files.filter((file) => !loaded.includes(fileBlock(file.path, file.text))).map((file) => file.path),
    ...gone
  ];
  const none = !settings.enabled ? "None: the mod is off here, `enabled = false`." : await staleLayout(project) !== null ? "None: the records are in an older layout; see the Records section." : `None yet: none of ${[settings.files.shift, settings.files.owner, settings.files.glossary].map((path) => `\`${path}\``).join(", ")} is here.`;
  const shown = settings.enabled ? doctrineChars : 0;
  const block = [
    ...files.length === 0 ? [none] : files.map((file) => `- \`${file.path}\` — ${weight(fileBlock(file.path, file.text).length)}`),
    ...settings.enabled ? [`- the doctrine, the system prompt's "Shift" section — ${weight(doctrineChars)}`] : [],
    `- in all — ${weight(shown + files.reduce((sum, file) => sum + fileBlock(file.path, file.text).length, 0))}; tokens are estimated at ${CHARS_PER_TOKEN} characters each, more for text that is not English`,
    "",
    stale.length === 0 ? "This session's block matches them." : `Changed or removed since this session's block was read: ${stale.map((path) => `\`${path}\``).join(", ")}. The block is read at a session's start and after each shift, so the changes reach it after the next shift or in a new session; read the files themselves meanwhile.`
  ].join(`
`);
  const moved = ["owner", "glossary", "shift"].filter((key) => settings.files[key] !== DEFAULT_SETTINGS.files[key]).map((key) => `\`${DEFAULT_SETTINGS.files[key]}\` is at \`${settings.files[key]}\` here`);
  return [
    `# The ${MOD} mod in this project`,
    "",
    `## Settings — \`${SETTINGS}\``,
    "",
    `The owner's file: change it only on their word. ${state} A change takes effect for the session's block at the next shift or in a new session, for everything else at once. Every key, its value here, the mod's version it came in, what it does:`,
    "",
    ...keys,
    "",
    "## Records",
    "",
    await recordsState(project),
    "",
    "## The session block",
    "",
    "Loaded whole into every session, with what each costs:",
    "",
    block,
    "",
    "## Documents",
    "",
    await docsReport(project, "setup") ?? "No remarks.",
    "",
    `## Files`,
    "",
    GRAPH_LAYOUT,
    ...moved.length === 0 ? [] : ["", `Moved by the settings: ${moved.join("; ")}.`]
  ].join(`
`);
}
async function recordsState(project) {
  if (!project.settings.enabled)
    return "Off: `enabled = false`, the mod keeps no records here.";
  const stale = await staleLayout(project);
  if (stale !== null)
    return stale;
  const work = await readRecords(project);
  if (work === null)
    return `No board yet: create ${BOARD} by the sections in ${GUIDE_TOOL} before the first shift.`;
  const problem = await currentWorkProblem(project, work);
  return problem === null ? "They pass every check a shift makes of the records, but whether anything changed since the last shift; the letter is checked by the shift itself." : `A shift would refuse them now: ${problem}`;
}
var CHARS_PER_TOKEN = 4;
function weight(chars) {
  return `${formatK(chars)} characters, ~${formatK(Math.round(chars / CHARS_PER_TOKEN))} tokens`;
}
function tomlKey(key) {
  const dot = key.indexOf(".");
  return dot === -1 ? key : `[${key.slice(0, dot)}] ${key.slice(dot + 1)}`;
}
// adapters/npm/store.ts
import { execFile } from "node:child_process";
import { access, chmod, link, mkdir, readdir, readFile, readlink, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename as basename2, delimiter, dirname as dirname2, resolve } from "node:path";
import { promisify } from "node:util";
var writes = 0;
var nodeStore = {
  nativeRecords: true,
  openWorkspace: async (root) => {
    await promisify(execFile)("node", [resolve(import.meta.dirname, "workspace/cli.mjs"), "web", "--project", root, "--no-open"], {
      timeout: 150000
    });
  },
  archive: async (root, request) => {
    const entry = resolve(import.meta.dirname, "archive/cli.mjs");
    const child = promisify(execFile)("node", [entry, resolve(root, ".shift/history.db")], {
      timeout: 150000,
      maxBuffer: 64 * 1024 * 1024
    });
    child.child.stdin?.on("error", () => {
      return;
    });
    child.child.stdin?.end(request);
    return (await child).stdout;
  },
  read: (path) => readFile(path, "utf8").catch(() => null),
  directoryIdentity: (path) => realpath(path).catch(() => null),
  list: async (path, kind) => {
    const entries = await kinds(path);
    return entries.filter((entry) => entry.kind === kind).map((entry) => entry.name).sort();
  },
  listing: async (path) => {
    try {
      await readdir(path);
      return "ok";
    } catch (error) {
      const code = error.code;
      return code === "EACCES" || code === "EPERM" ? "denied" : code === "ENOENT" || code === "ENOTDIR" ? "missing" : "ok";
    }
  },
  stamps: async (path) => {
    const files = (await kinds(path)).filter((entry) => entry.kind === "file");
    return Object.fromEntries(files.map((entry) => [entry.name, `${entry.stats.mtimeMs}:${entry.stats.size}`]));
  },
  write: async (path, text, expected) => {
    await mkdir(dirname2(path), { recursive: true });
    const target = await through(path);
    const mode = await stat(target).then((found) => found.mode, () => null);
    const temporary = `${dirname2(target)}/.${basename2(target)}.${process.pid}.${++writes}.tmp`;
    try {
      await writeFile(temporary, text);
      if (mode !== null)
        await chmod(temporary, mode);
      if (expected === null) {
        await link(temporary, target);
        await unlink(temporary);
      } else {
        if (expected !== undefined && await readFile(target, "utf8") !== expected)
          throw new Error("Settings changed during initialization.");
        await rename(temporary, target);
      }
    } catch (error) {
      await unlink(temporary).catch(() => {
        return;
      });
      throw error;
    }
  },
  exists: async (path, mode) => {
    try {
      await access(path);
      return true;
    } catch (error) {
      if (mode === "checked" && error.code !== "ENOENT")
        throw error;
      return false;
    }
  },
  git: (root, args) => new Promise((done) => {
    execFile("git", ["-C", root, ...args], { env: { ...process.env, LC_ALL: "C" } }, (error, stdout, stderr) => {
      const code = error === null ? 0 : error.code;
      done(typeof code === "number" ? { code, stdout, stderr } : null);
    });
  })
};
var MAX_LINKS = 40;
async function through(path) {
  const real = await realpath(path).catch(() => null);
  if (real !== null)
    return real;
  let at = path;
  for (let hop = 0;hop <= MAX_LINKS; hop++) {
    const link = await readlink(at).catch(() => null);
    if (link === null)
      return at;
    at = resolve(dirname2(at), link);
  }
  throw new Error(`${path}: too many links, or a cycle of them`);
}
async function kinds(path) {
  const entries = await readdir(path).catch(() => []);
  const found = await Promise.all(entries.map(async (entry) => {
    const stats = await stat(`${path}/${entry}`).catch(() => null);
    if (stats === null)
      return [];
    const kind = stats.isDirectory() ? "dir" : stats.isFile() ? "file" : null;
    return kind === null ? [] : [{ name: entry, kind, stats }];
  }));
  return found.flat();
}

// workspace/project.ts
var disk = {
  ...nodeStore,
  archive: async (root, request) => {
    const parent = resolve2(import.meta.dirname, "..");
    const bin = existsSync(join2(parent, "archive/cli.mjs")) ? join2(parent, "archive/cli.mjs") : join2(parent, "runtime/archive/cli.mjs");
    const proc = promisify2(execFile2)(process.execPath, [bin, join2(root, ".shift/history.db")], {
      timeout: 150000,
      maxBuffer: 64 * 1024 * 1024
    });
    proc.child.stdin?.on("error", () => {});
    proc.child.stdin?.end(request);
    return (await proc).stdout;
  }
};
async function workspaceProject(start, { exact = false } = {}) {
  if (!statSync(start, { throwIfNoEntry: false })?.isDirectory())
    throw Error("Project directory not found");
  for (let path = resolve2(start);; path = dirname3(path)) {
    if (existsSync(join2(path, ".shift"))) {
      const project = await loadProject(disk, path);
      if (project.started)
        return project.settings.enabled && !project.problem ? project : null;
    }
    if (exact || dirname3(path) === path || existsSync(join2(path, ".git")))
      return null;
  }
}
async function projectView(project, section, key, heading) {
  const { root } = project;
  if (section === "history")
    return key ? readSaved(project, key) : (await savedEntries(project)).map(({ id, state, about }) => ({ id, state, about }));
  if (section === "document" && key)
    return readMapped(project, key, heading);
  if (section === "contexts")
    return JSON.parse(await disk.archive(root, JSON.stringify(key ? { action: "context-read", id: key } : { action: "context-list", limit: 100 })));
  if (section === "decisions" || section === "map") {
    const file = section === "map" ? project.settings.files.shift : project.settings.files.owner;
    return await project.store.read(join(root, file)) ?? "";
  }
  throw Error("Unknown project view");
}
export {
  projectView,
  workspaceProject
};
