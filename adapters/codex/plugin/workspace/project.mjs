// workspace/project.ts
import { execFile as execFile2 } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { open as open2, realpath as realpath2, stat as stat2 } from "node:fs/promises";
import { dirname as dirname3, isAbsolute, join as join4, relative, resolve as resolve2, sep } from "node:path";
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
  board: "BOARD.md",
  letter: "letter.md",
  owner: "OWNER.md",
  glossary: "GLOSSARY.md",
  shift: "SHIFT.md",
  settings: "settings.toml",
  knowledge: "knowledge",
  about: "about.md"
};
var BOARD_KEY = "board.md";
var recordName = (name) => name === BOARD_KEY ? NAMES.board : name;
var storageName = (name) => name === NAMES.board ? BOARD_KEY : name;
function logicalRecords(records) {
  if (!Object.hasOwn(records, BOARD_KEY))
    return records;
  return Object.fromEntries(Object.entries(records).map(([name, value]) => [recordName(name), value]));
}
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
var KNOWLEDGE_GROUPS = ["runbook", "experience", "mechanism"];
function knowledgeGroup(name) {
  if (/^mechanism(?:-|\.)/.test(name))
    return "mechanism";
  return /^runbook(?:-|\.)/.test(name) ? "runbook" : "experience";
}
var KINDS = {
  traps: ["**Cause.**", "**Do.**"],
  lessons: ["**Why.**", "**Not when.**"],
  runbook: ["**Shows.**"],
  facts: ["**Source.**"],
  experience: ["**Why.**", "**Do.**"],
  mechanism: []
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

// adapters/npm/core/settings.ts
var PLACEMENTS = ["local", "project", "split"];
function historyWindow(settings) {
  return settings.history.full + settings.history.brief;
}
var DEFAULT_SETTINGS = {
  enabled: true,
  knowledge: "local",
  history: { full: 1, brief: 9 },
  hints: { soft: true, progress: false },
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
    key: "hints.progress",
    since: "schema 3",
    kind: "flag",
    at: ["hints", "progress"],
    about: "Show estimated context remaining every 50,000 tokens of growth. Off by default, independent of shift reminders."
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
    about: "List of project-relative directories or individual Markdown files to map and maintain. [] selects Native (use existing docs as written). A nonempty list selects Managed."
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
var OLD_DIRS_HELP = "# Shift: List of project-relative directories or individual Markdown files to map and maintain. [] disables project documentation.";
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
    return { settings, set, version, next: text };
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
      if (GENERATED_HELP.has(row.raw) || table === "docs" && row.raw === OLD_DIRS_HELP)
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
    return { settings, set, version, next: text };
  const newline = text.includes(`\r
`) ? `\r
` : `
`;
  const blocks = [...sections.values()].map((rows) => rows.map((row) => row.raw).join(newline).trimEnd());
  return { settings, set, version, next: blocks.join(newline + newline) + newline };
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
  return project.problem ? { deferRotation: true } : { limit: historyWindow(project.settings), expireWait: true };
}
function readSaved(p, id, file, key) {
  if (!isSaved(id))
    throw new Error("Pass a saved shift ID from shift_history.");
  return archiveCall(p, { action: "read", id, key, file: file && storageName(file) }).then((entry) => ({
    ...entry,
    files: logicalRecords(entry.files)
  }));
}
function savedFiles(work, letter, settings) {
  const files = { [BOARD_KEY]: work.board, [NAMES.letter]: letter };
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
    return shifts.map((hit) => `shift · ${hit.replace(/ · board\.md$/, ` · ${NAMES.board}`)}`).join(`
`) || "No matches.";
  }
  const id = String(raw.id ?? "");
  if (!isSaved(id))
    throw new Error("Pass a saved shift ID from shift_history.");
  if (raw.action === "take") {
    const session = p.deliveryKey ?? p.actor;
    if (!session)
      throw Error("A main chat is required to recover a letter.");
    const board = await p.store.read(`${p.root}/${BOARD}`);
    if (board === null)
      throw Error("Missing current board. Check the project before recovery.");
    const letter = await archiveCall(p, { action: "take", session, id, compare: p.actor });
    if (!letter)
      throw Error("This shift is no longer available for one-time recovery here. Check the current board and shift_history.");
    return [
      "Current board:",
      board,
      `<letter shift="${id}">`,
      letter,
      "</letter>",
      "This letter is from another chat. Check Next against the current board and the owner's request before acting."
    ].join(`
`);
  }
  if (raw.action === "delete") {
    await archiveCall(p, { action: "delete", id });
    return `Deleted saved shift ${id}.`;
  }
  if (raw.action === "read") {
    const file = recordName(String(raw.file ?? NAMES.letter));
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
  throw new Error("Choose list, read, take, search, compare, export or delete.");
}

// adapters/npm/core/links.ts
async function knowledgeLinks(project) {
  if (project.working) {
    await project.working.all();
    return project.working.links;
  }
  if (!project.store.archive || !await hasArchive(project))
    return [];
  return archiveCall(project, { action: "links-list" });
}
function linkablePath(path) {
  return isInside(path) && normalize(path) === path && path.endsWith(".md") && !/[\\:\0\r\n`]/.test(path);
}
function linkTarget(path, text) {
  const all = headings(text);
  const counts = new Map;
  for (const h of all)
    counts.set(h.title, (counts.get(h.title) ?? 0) + 1);
  return { path, sections: all.filter((h) => h.level === 2 && counts.get(h.title) === 1).map((h) => h.title) };
}
function linkSource(a, b) {
  const group = (path) => path.startsWith(`${KNOWLEDGE}/`) ? knowledgeGroup(path.slice(KNOWLEDGE.length + 1)) : "document";
  const left = group(a);
  const right = group(b);
  if (left === "mechanism" || right === "mechanism" || left === right)
    return null;
  return left === "experience" || right === "document" ? a : b;
}
function linkProblem(row, targets) {
  if ([row.file, row.document].some((path) => path.startsWith(`${KNOWLEDGE}/`) && knowledgeGroup(basename(path)) === "mechanism"))
    return "Mechanisms are standalone and cannot be linked";
  const knowledge = targets.find((item) => item.path === row.file && item.path.startsWith(`${KNOWLEDGE}/`));
  const doc = targets.find((item) => item.path === row.document);
  if (!knowledge)
    return "Missing knowledge file";
  if (!knowledge.sections.includes(row.topic))
    return "Missing or ambiguous knowledge topic";
  if (!doc)
    return "Missing or inactive document";
  if (linkSource(row.file, row.document) !== row.file)
    return "Link experience to a runbook, or either kind to a document";
  if (row.section && !doc.sections.includes(row.section))
    return "Missing or ambiguous document section";
  return "";
}
function annotateMap(lines, start, end, links) {
  const files = new Map;
  let current;
  for (let i = start + 1;i < end; i++) {
    const line = lines[i]?.trimEnd() ?? "";
    if (line && !line.startsWith(" ")) {
      const path = /^- `([^`]+)`/.exec(line)?.[1];
      current = undefined;
      if (path && !line.includes(" — [archived]")) {
        current = new Map([["", i]]);
        files.set(path, current);
      }
    }
    const heading = current && /^ {2}- (.+?)\\?$/.exec(line)?.[1];
    if (current && heading) {
      const summary = line.endsWith("\\") && lines[i + 1]?.startsWith("    ");
      current.set(heading, current.has(heading) ? -1 : i + Number(summary));
    }
  }
  const hints = new Map;
  for (const row of links) {
    const topic = files.get(row.file)?.get(row.topic);
    const at = files.get(row.document)?.get(row.section);
    if (topic === undefined || topic < 0 || at === undefined || at < 0)
      continue;
    const label = `↳ ${basename(row.file)} → ${row.topic}`;
    const list = hints.get(at) ?? [];
    list.push((row.section ? "    " : "  ") + label);
    hints.set(at, list);
  }
  return lines.flatMap((line, i) => [line, ...hints.get(i) ?? []]).join(`
`);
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
  const fill = (tokens) => tokens === undefined ? "?" : tokens % 1000 === 0 ? formatK(tokens) : String(tokens);
  const tokens = meta.tokensBefore === undefined && meta.tokensAfter === undefined ? "unknown" : `${fill(meta.tokensBefore)} → ${fill(meta.tokensAfter)}`;
  return [
    "---",
    `description: ${meta.about}`,
    `at: ${new Date(meta.at).toISOString()}`,
    `after: ${meta.after}`,
    ...meta.review === undefined ? [] : [`review: ${meta.review}`],
    `result: ${meta.result.replace(/\s*\r?\n\s*/g, " ")}`,
    `tokens: ${tokens}`,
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

// adapters/npm/core/texts/tools.ts
var REVIEW_SCOPE = "affected documentation, section summaries, owner decisions and knowledge";
var REVIEW_DESCRIPTION = `Review ${REVIEW_SCOPE}. Check for missed procedures and pitfalls or hard-won explanations of mechanisms verified this stretch. Use updated if you added or revised any of these during the stretch, otherwise no_changes_needed. The letter alone does not count.`;
var TOOL_DESCRIPTION = `Shift the main session after reviewing records and writing the letter. For the format use ${GUIDE_TOOL}(section="letter"). After acceptance end the turn with one line for continue or your full answer for wait.`;
var GUIDE_SECTIONS = [
  "board",
  "owner",
  "glossary",
  "knowledge",
  "mechanism",
  "docs",
  "editing",
  "letter",
  "flow",
  "records",
  "migration"
];
var GUIDE_DESCRIPTION = "Request one topic before writing. Use mechanism to save and verify how code works for your next stretch, editing for edits by revision, letter for a shift, flow for refusals and history, records for the detailed reference or migration for upgrades.";
var SETUP_DESCRIPTION = "Show the project's effective settings, defaults and the version that introduced each key, the record checks a shift makes, the files loaded into the session and any changes since they were loaded, document remarks and the layout of .shift/. Call without a section to list every missing map summary in active mapped documents and local knowledge.";
var HISTORY_DESCRIPTION = `Past shifts in brief, oldest first: their IDs, outcomes and descriptions. Use take with the offered ID for a missed letter. count — how many of the latest (default ${HISTORY_DEFAULT}).`;
var STATUS_DESCRIPTION = "How full the history is: used of the window, where the harness lets it go by itself, the growth since the last shift, when the next shift hints come, and what the history grew from most. Read-only.";
var STATUS_SCHEMA = { type: "object", properties: {} };
var OUTLINE_DESCRIPTION = "A document's description and its ## and ### sections with line numbers, to read only the section you need. path — from the project's root.";
var OUTLINE_SCHEMA = {
  type: "object",
  properties: { path: { type: "string", description: "The document, from the project's root." } },
  required: ["path"]
};
var MENTIONS_DESCRIPTION = "Pass changed paths together in files. Returns only documents that mention a filename as a whole word, ignoring folders. Use files or file, never both.";
var MENTIONS_SCHEMA = {
  type: "object",
  properties: {
    files: { type: "array", items: { type: "string" }, minItems: 1, description: "Changed paths or filenames." },
    file: { type: "string", description: "Single path or filename." }
  }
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
    action: { type: "string", enum: ["list", "read", "compare", "export", "delete", "search", "take"] },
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
function readsSchema(key) {
  return {
    type: "array",
    minItems: 1,
    description: "Batch reads instead of single-file arguments.",
    items: {
      type: "object",
      required: [key],
      properties: { [key]: { type: "string" }, section: { type: "string" }, numbered: { type: "boolean" } },
      additionalProperties: false
    }
  };
}
var TOOL_TEXTS = {
  [START_TOOL]: {
    label: "Start Shift",
    description: START_DESCRIPTION,
    schema: {
      type: "object",
      properties: {
        language: {
          type: "string",
          enum: ["ru", "en"],
          description: "Initial rule wording: ru (default) for Russian, en otherwise. Future decisions follow the user's language."
        }
      }
    }
  },
  [READ_TOOL]: {
    label: "Read knowledge or documentation",
    description: "Read the project map at .shift/SHIFT.md or a project document or local knowledge file it lists. Pass an exact heading to read its text and nested entries. Omit section for the whole file. Use numbered=true for absolute line numbers. For the main session this opens an editable project document and returns its revision.",
    schema: {
      type: "object",
      properties: { path: { type: "string" }, section: { type: "string" }, numbered: { type: "boolean" }, reads: readsSchema("path") }
    }
  },
  [RECORD_TOOL]: {
    label: "Working records",
    description: "Read internal records by name, optionally a whole section or sections with nested content. Use list with name for one revision if text is known. Replace at that revision using lines and replacement, unique find and replacement, or edits. For mapped documents use path and the revision from shift_read(numbered=true). After conflicts reread the whole item and reassess. See shift_guide for editing or mechanism verification.",
    schema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "read", "replace", "checkout", "apply", "drafts", "discard", "delete", "import", "inspect", "confirm"]
        },
        path: { type: "string", description: "Editable mapped document, instead of name. Only for replace with lines or edits." },
        name: { type: "string", description: "BOARD.md, letter.md, OWNER.md, GLOSSARY.md, SHIFT.md or knowledge/<name>.md" },
        revision: {
          type: "string",
          description: 'Current revision from list or read. Use "new" only for a missing record. For confirm use the m- revision from inspect.'
        },
        numbered: { type: "boolean", description: "Read with 1-based line numbers, excluding the revision header." },
        lines: { type: "string", description: 'Replace whole lines "7", "7-12" inclusive, or "all". Omit find and section.' },
        find: { type: "string" },
        replacement: { type: "string", description: "New Markdown without line numbers. An empty string deletes the selection." },
        section: { type: "string" },
        reads: readsSchema("name"),
        sections: { type: "array", items: { type: "string" }, minItems: 1 },
        edits: {
          type: "array",
          minItems: 1,
          description: "Atomic edits. Use disjoint lines with replacement, or unique leaf sections with replacement or append.",
          items: {
            type: "object",
            properties: {
              lines: { type: "string" },
              section: { type: "string" },
              replacement: { type: "string" },
              append: { type: "string" }
            },
            additionalProperties: false
          }
        }
      },
      required: ["action"]
    }
  },
  [GUIDE_TOOL]: {
    label: "Shift guide",
    description: GUIDE_DESCRIPTION,
    schema: GUIDE_SCHEMA
  },
  [TOOL]: { label: "Shift", description: TOOL_DESCRIPTION, schema: TOOL_SCHEMA },
  [HISTORY_TOOL]: {
    label: "Shift history",
    description: HISTORY_DESCRIPTION,
    schema: HISTORY_SCHEMA
  },
  [STATUS_TOOL]: {
    label: "Shift status",
    description: STATUS_DESCRIPTION,
    schema: STATUS_SCHEMA
  },
  [SIZES_TOOL]: {
    label: "Shift sizes",
    description: "Estimate Shift text tokens for main or worker. Use details=true for map entries and full files available on request. No file contents.",
    schema: { type: "object", properties: { role: { type: "string", enum: ["main", "worker"] }, details: { type: "boolean" } } }
  },
  [SETUP_TOOL]: {
    label: "Shift setup",
    description: `${SETUP_DESCRIPTION} Use section migration for a read-only upgrade check, runtime for archive information or tasks for Shift board commands.`,
    schema: { type: "object", properties: { section: { type: "string", enum: ["migration", "runtime", "tasks", "sbd"] } } }
  },
  [OUTLINE_TOOL]: {
    label: "Document outline",
    description: OUTLINE_DESCRIPTION,
    schema: OUTLINE_SCHEMA
  },
  [MENTIONS_TOOL]: {
    label: "Documents mentioning files",
    description: MENTIONS_DESCRIPTION,
    schema: MENTIONS_SCHEMA
  }
};

// adapters/npm/core/texts/prompts.ts
function renderWork(work, knowledge, owner) {
  const board = work === null ? `There is no board at ${BOARD}.` : `**Board**

${fileBlock(BOARD, work.board)}`;
  return [board, knowledgePlacement(knowledge, owner)].join(`

---

`);
}
function knowledgePlacement(knowledge, owner = OWNER) {
  if (knowledge === "project")
    return "Knowledge placement: project. Use project docs for shared knowledge. Keep private facts local.";
  if (knowledge === "split")
    return `Knowledge placement: split. Follow ${owner}. Keep uncertain items local.`;
  return "Knowledge placement: local. Keep knowledge in Shift.";
}
function renderWorkerContext(records, managed = true) {
  const doctrine = `<${MOD} note="worker instructions">
Follow the owner's decisions and use the project glossary. ${managed ? "Follow the project style and use the map for managed docs." : "Native docs: use project tools and conventions without adding Shift markup."} Open relevant knowledge and linked ↳ topics with shift_read when available. Report results, conflicts, verified procedures and pitfalls, and needed record changes to the main session. Flag mechanisms worth explaining or clarifying so the next stretch can skip retracing code. Only the main session manages Shift records and makes shifts.
</${MOD}>`;
  const files = records.length ? records.map((each) => fileBlock(each.path, each.text)).join(`

`) : null;
  const observation = { role: "worker", doctrine, files };
  return { observation, text: files === null ? doctrine : `${doctrine}

${files}` };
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
function renderHistoryEntry(entry) {
  return entry.letter === undefined ? `- ${entry.name} · ${readAbout(entry.about ?? "").description ?? "no about.md"}` : `<previous_letter shift="${entry.name}">
${entry.letter.trim()}
</previous_letter>`;
}
function renderRecent(recent) {
  if (recent.entries.length === 0)
    return "No earlier shifts.";
  const earlier = recent.total - recent.entries.length;
  const shifts = (n) => n === 1 ? "1 shift" : `${n} shifts`;
  const lines = recent.entries.map(renderHistoryEntry);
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
function continuePrompt(letter, back) {
  return shiftMessage("Shift done. You continue from where you stopped.", letter, back, [`Continue from "${NEXT}".`]);
}
var WAKE = `The shift is done and your letter is above. Continue from "${NEXT}".`;
var RESUME_GO = `<${MOD} note="from the mod after /${RESUME_COMMAND}">Pick up from the shift above: continue from "${NEXT}".</${MOD}>`;
var SHIFT_CHECKLIST = `Check the board and ${REVIEW_SCOPE}. Update records. Write ${LETTER} with ## headings (${LETTER_SECTIONS.join(", ")}). Open with 2–3 sentences on results (up to ${ABOUT_MAX} characters). In Next include the case ID if applicable, next action and completion check. Use "none" for empty sections. Call \`${TOOL}\` with \`review\` (updated or no_changes_needed) and \`after\` (continue independently or wait for the owner).`;
var TURN_END = {
  continue: "End the turn with one line and do nothing more",
  wait: "End the turn with your answer to the owner, whole — what you did and found, what you ask them to decide — and do nothing more: it is all the owner reads before you wait, they see neither your records nor this call"
};
var ACCEPTED = (dir, after) => `Shift accepted, read its records with shift_history ID ${dir}. ${TURN_END[after]}. After the turn the stretch's history is let go, and you continue from the letter${after === "wait" ? " with the owner's next message" : ""}.`;
var NOT_STARTED = `Shift is not started in this project. Its tools work only after ${START_TOOL}, which is for the owner's explicit request to start using Shift here.`;
var OFF_START = `Shift is off in this project: ${SETTINGS} has enabled = false. It is the owner's switch — ask them to turn it on.`;
var FIRST_DECISION = {
  ru: `# Решения владельца

## Язык решений

- Вести решения на языке пользователя до прямой отмены этого решения.
  Permanent
`,
  en: `# Owner decisions

## Decision language

- Write decisions in the user's language until the user explicitly revokes this rule.
  Permanent
`
};
var STARTED = `Shift is started in this project: ${BOARD} is an empty board. Its other tools are shown from your next message on; until then go by the instructions below. Read the board — it says "none" — and write the current goal and focus into it as soon as ${RECORD_TOOL} is available, then go on with the owner's task. Starting Shift is not a reason to write a letter, to shift or to create a case.`;
var ALREADY_STARTED = "Shift is already running in this project; the start wrote nothing. Its instructions and current records follow.";
var NO_BOARD = `Shift is already running in this project, and it has no board; the start wrote nothing. Create ${BOARD} with the current goal and focus — the format is in ${GUIDE_TOOL}(section="board") — then go on. Its instructions and current records follow.`;
var DISABLED = `Shift is off in this project: ${SETTINGS} has enabled = false.`;
var NOT_IGNORED = `${DIR}/ could not be excluded from this project's git. Check the local exclude file and any overriding rules. Add "${DIR}/" to the project's .gitignore, or ask the owner to set commit = true in ${SETTINGS}, and call again.`;
var EXCLUDED = (file) => `${DIR}/ was not ignored by this project's git: the mod added "${DIR}/" to ${file}, which stays local. To commit the records with the project, the owner sets commit = true in ${SETTINGS}.`;
var SHIFT_TOO_EARLY = (why) => `Nothing to shift yet: ${why} Nothing was written. Keep working with the records as they are, and shift once the history has grown — after the first hint.`;

// adapters/npm/core/privacy.ts
async function keepRecordsOut(project, documents = false) {
  const { store, root } = project;
  if (project.settings.commit && !documents)
    return { excluded: null };
  const db = documents === "history" || documents === "upgrade" ? "history.db" : "documents.db";
  const pattern = project.settings.commit ? `**/${DIR}/${db}*` : `${DIR}/`;
  const check = async () => {
    if (!project.settings.commit) {
      const result = await store.git(root, ["check-ignore", "-q", pattern]);
      if (documents !== "upgrade" || result?.code !== 0)
        return result;
      return store.git(root, ["check-ignore", "-q", `${DIR}/history.db.upgrade`]);
    }
    for (const name of [db, `${db}-lock`, ...documents === "upgrade" ? [`${db}.upgrade`] : []]) {
      const result = await store.git(root, ["check-ignore", "-q", `${DIR}/${name}`]);
      if (result?.code !== 0)
        return result;
    }
    return { code: 0, stdout: "", stderr: "" };
  };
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
  if (text.split(/\r?\n/).includes(pattern))
    return { deny: NOT_IGNORED };
  try {
    await store.write(file, `${text}${text === "" || text.endsWith(`
`) ? "" : `
`}${pattern}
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
    return `The board has an "## ${OWNER_SECTION}" section. Decisions every new main chat needs live in ${OWNER}. Move case-specific decisions to their Shift cards. Then remove the section from the board and call again.`;
  }
  const legacy = headings.has("Decisions") && headings.has("Dead ends");
  const boardMissing = missingSections(board, legacy ? ["Goal"] : BOARD_SECTIONS, "The board");
  if (boardMissing !== null)
    return boardMissing;
  return overLimit("The board", board, BOARD_MAX_LINES, "it has become a diary. Keep the stage goals and shared focus. Put the next step in the letter.") ?? dated("the board", board, "The board has no dates — each shift's time is recorded by itself.");
}
function decisionScope(line) {
  const match = /^(\[tasks [\w.-]+(?:, [\w.-]+)*\] · )?(?:Permanent(?: (main|worker|all))?|Until (\S.*))$/.exec(line);
  if (!match)
    return null;
  return { tasks: match[1] ?? "", recipient: match[2] ?? "all", until: match[3] ?? "" };
}
function ownerForSession(text, role) {
  const lines = text.split(`
`);
  const selected = [];
  let heading;
  let omitted = false;
  for (let i = 0;i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const line = raw.trim();
    if (line.startsWith("## ")) {
      heading = raw;
      continue;
    }
    if (!line)
      continue;
    const scope = line.startsWith("- ") && decisionScope(lines[i + 1]?.trim() ?? "");
    if (scope && scope.recipient !== "all" && scope.recipient !== role) {
      omitted = true;
      i++;
      continue;
    }
    if (heading) {
      if (selected.length)
        selected.push("");
      selected.push(heading, "");
      heading = undefined;
    }
    selected.push(raw);
  }
  if (!omitted)
    return text;
  return selected.some((line) => line.trim().startsWith("- ")) ? selected.join(`
`) : "none";
}
function checkOwner(owner, { allowLegacy = false } = {}) {
  if (owner === null)
    return `No ${OWNER}: create it with the owner's decisions every new main chat needs to know, or "none".`;
  if (owner.trim() === "")
    return `${OWNER} is empty. No decisions yet — write "none".`;
  const general = overLimit(OWNER, owner, OWNER_MAX_LINES, "it has become a log. Merge duplicate rules and remove expired or revoked ones. Keep case-specific decisions on their Shift cards.") ?? dated(OWNER, owner, "The owner's decisions have no dates: a newer word rewrites the older line.");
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
    if (!decisionScope(scope))
      return `${OWNER} line ${index + 1}: follow the decision with "Permanent", "Permanent main", "Permanent worker" or "Until <observable outcome>". Use "Until" for temporary project rules. Optionally prefix it with "[tasks ID, ID] · ".`;
    rules++;
  }
  return rules ? null : `${OWNER}: write a decision or "none".`;
}
var isKind = (kind) => Object.hasOwn(KINDS, kind);
function isMechanism(path) {
  return path.startsWith(`${KNOWLEDGE}/`) && /^mechanism(?:-[^/\\:`\p{Cc}]+)?\.md$/u.test(path.slice(KNOWLEDGE.length + 1));
}
function mechanismSources(text) {
  if (frontmatter(text).get("kind") !== "mechanism" || !title(text))
    throw Error("Expected kind: mechanism and a # title.");
  const topics = blocks(text, 2);
  function body(name) {
    const hits = topics.filter((row) => row.title === name);
    const value = hits[0]?.body.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (hits.length !== 1 || !value)
      throw Error(`Provide one nonempty ## ${name} section.`);
    return value;
  }
  body("Verification");
  const paths = new Set;
  for (const line of unfenced(body("Entry points")).split(`
`)) {
    if (!line.trim())
      continue;
    const path = /^\s*[-*+]\s+`([^`]+)`(?:\s|$)/.exec(line)?.[1];
    if (!path || !isInside(path) || normalize(path) !== path || /[\\:\p{Cc}]/u.test(path) || path.split("/").some((p) => /^\.(git|shift)$/i.test(p)))
      throw Error("List each entry point as - `src/file.ts` followed by its role. Use project paths outside .git and .shift.");
    paths.add(path);
  }
  if (!paths.size)
    throw Error("List the source files under ## Entry points.");
  return [...paths];
}
var hasCommand = (body) => /^ {0,3}(```|~~~)/m.test(body) || /^ {4}\S/m.test(body);
function checkKnowledge({ name, text }) {
  const where = `${KNOWLEDGE}/${name}`;
  const meta = frontmatter(text);
  const kind = meta.get("kind") ?? "";
  if (kind === "glossary")
    return `${where} is a glossary: terms live in ${GLOSSARY} now, one article each — see ${GUIDE_TOOL}(section="glossary"). Move them there and remove the file.`;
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
  if (kind === "mechanism") {
    if (!isMechanism(where))
      return `${where} needs a valid mechanism-<subject>.md name.`;
    try {
      mechanismSources(text);
      return null;
    } catch (error) {
      return `${where} ${String(error)} See shift_guide(section="mechanism").`;
    }
  }
  const fields = KINDS[kind];
  const lacking = blocks(text, 3).filter((e) => fields.some((f) => !e.body.includes(f)) || kind === "runbook" && !hasCommand(e.body) && !e.body.includes("**Steps.**"));
  if (lacking.length > 0) {
    const need = kind === "runbook" ? `a command block or **Steps.**, followed by ${quote(fields)}` : quote(fields);
    return `Entries in ${where} lack ${need}: ${lacking.map((e) => `"### ${e.title}"`).join(", ")}.`;
  }
  return null;
}
function knowledgeMap(files) {
  return KNOWLEDGE_GROUPS.flatMap((group) => {
    const entries = files.filter((file) => knowledgeGroup(file.name) === group).map(({ name, text }) => {
      const about = frontmatter(text).get("about");
      return [
        `- \`${KNOWLEDGE}/${name}\` — ${[title(text), about].filter(Boolean).join(" — ")}`,
        ...group === "mechanism" ? [] : mapSectionRows(mappedSections(text))
      ].join(`
`);
    });
    if (!entries.length)
      return [];
    return [{ runbook: "### Runbooks", experience: "### Experience", mechanism: "### Mechanisms" }[group], ...entries];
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
function legacyBoardStore(disk, root) {
  const dir = `${root}/${DIR}`;
  const boardPath = `${DIR}/${BOARD_KEY}`;
  const physical = (path) => path === `${root}/${BOARD}` ? `${root}/${boardPath}` : path;
  return {
    ...disk,
    boardPath,
    read: (path) => disk.read(physical(path)),
    exists: (path, mode) => disk.exists(physical(path), mode),
    write: (path, text, expected) => disk.write(physical(path), text, expected),
    stamps: async (path) => path === dir ? logicalRecords(await disk.stamps(path)) : disk.stamps(path),
    list: async (path, kind) => {
      const files = await disk.list(path, kind);
      return path === dir && kind === "file" ? files.map(recordName).sort() : files;
    }
  };
}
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
  return dirname(path) !== KNOWLEDGE && path.endsWith(".md") && dirs.map(trimDir).some((entry) => {
    if (isFile(entry))
      return path === entry;
    if (!path.startsWith(`${entry}/`))
      return false;
    const parts = path.slice(entry.length + 1).split("/");
    return parts.length - 1 <= maxDepth && !parts.slice(0, -1).some((folder) => folder.startsWith("."));
  });
}
function recordPaths({ files }) {
  return [
    BOARD,
    `${DIR}/${BOARD_KEY}`,
    LETTER,
    SETTINGS,
    OWNER,
    GLOSSARY,
    SHIFT_FILE,
    files.owner,
    files.glossary,
    files.shift,
    files.legacyMap
  ].filter((path) => !!path);
}
function internalFile(settings, path) {
  return recordPaths(settings).some((file) => file.toLowerCase() === path.toLowerCase()) || /^\.shift\/(drafts|sessions)\//i.test(path);
}
function excludedDoc(settings, path) {
  return dirname(path) === KNOWLEDGE || internalFile(settings, path) || settings.docs.exclude.includes(path);
}
function workerAccess({ settings, store, root }) {
  const { files, docs } = settings;
  const shared = [files.shift, files.owner, files.glossary];
  const extra = new Set(files.always.map((path) => path.toLowerCase()));
  const resolved = store.realPath;
  const physicalRoot = resolved?.(root);
  const privatePaths = new Set([...recordPaths(settings), ...files.always]);
  const targets = resolved && Promise.all([...privatePaths].map(async (path) => ({ path, target: await resolved(`${root}/${path}`) })));
  const checked = new Map;
  const privateFile = (path) => internalFile(settings, path) || extra.has(path.toLowerCase());
  const visible = async (path, document) => {
    if (!isInside(path) || normalize(path) !== path || /[\\:\0]/.test(path))
      return false;
    if (shared.includes(path)) {
      if (document || [BOARD, LETTER, SETTINGS].some((name) => name.toLowerCase() === path.toLowerCase()))
        return false;
      if (/^\.shift\/(drafts|sessions)\//i.test(path))
        return false;
    } else {
      if (privateFile(path))
        return false;
      if (dirname(path) !== KNOWLEDGE && (!isDoc(path, docs.dirs, docs.maxDepth) || docs.exclude.includes(path)))
        return false;
    }
    if (!path.endsWith(".md") && !shared.includes(path))
      return false;
    if (!resolved)
      return true;
    const base = await physicalRoot;
    const target = await resolved(`${root}/${path}`);
    if (!target)
      return true;
    if (!base || !target.startsWith(`${base}/`))
      return false;
    const actual = target.slice(base.length + 1);
    if (actual !== path && privateFile(actual))
      return false;
    return !(await targets)?.some((entry) => entry.target === target && entry.path !== path);
  };
  return (path, document = true) => {
    const key = (document ? "doc:" : "shared:") + path;
    const result = checked.get(key) ?? visible(path, document);
    checked.set(key, result);
    return result;
  };
}
async function workerMap(text, allowed) {
  const lines = text.split(`
`);
  const { start, end } = mapBounds(lines);
  if (end < 0)
    return text;
  let hidden = false;
  const kept = lines.slice(0, start + 1);
  let knowledgeStart = -1;
  let groupStart = -1;
  for (const line of lines.slice(start + 1, end)) {
    if (line.trim() && !line.startsWith(" ")) {
      const key = /^- `([^`]+)`/.exec(line)?.[1];
      hidden = !!key && !await allowed(key);
      if (line.trimEnd() === "## Knowledge")
        knowledgeStart = kept.length;
      if (knowledgeStart >= 0 && line.startsWith("### ")) {
        if (groupStart >= 0)
          kept.length = groupStart;
        groupStart = kept.length;
      }
      if (key && !hidden)
        groupStart = -1;
    }
    if (!hidden)
      kept.push(line);
  }
  if (groupStart >= 0)
    kept.length = groupStart;
  if (knowledgeStart >= 0 && !kept.slice(knowledgeStart).some((line) => line.startsWith("- `")))
    kept.length = knowledgeStart;
  return [...kept, ...lines.slice(end)].join(`
`);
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
  const links = scope === "setup" ? await knowledgeLinks(project) : [];
  const targets = [];
  for (const path of paths) {
    if (excludedDoc(settings, path) || path === settings.files.shift)
      continue;
    const text = await store.read(`${root}/${path}`) ?? "";
    if (isDoc(path, docs.dirs, docs.maxDepth)) {
      const record = readDoc(path, text);
      kept.push(record);
      if (links.length && !record.archived && linkablePath(path))
        targets.push(linkTarget(path, text));
    }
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
  const unresolved = [];
  if (scope === "setup") {
    for (const doc of kept) {
      if (!doc.archived)
        gaps.push(...missingSummaryRows(doc.path, doc.sections));
    }
    for (const { name, text } of await readKnowledge(project)) {
      if (isMechanism(`${KNOWLEDGE}/${name}`))
        continue;
      gaps.push(...missingSummaryRows(`${KNOWLEDGE}/${name}`, mappedSections(text)));
      if (links.length && linkablePath(`${KNOWLEDGE}/${name}`))
        targets.push(linkTarget(`${KNOWLEDGE}/${name}`, text));
    }
    for (const row of links) {
      const issue = linkProblem(row, targets);
      if (issue)
        unresolved.push(`- ${row.id}: ${issue} — ${row.file} → ${row.topic} / ${row.document} ${row.section}. Check sft links.`);
    }
  }
  if (scope === "migration") {
    const count = (topics) => topics.filter((topic) => !topic.summary).length;
    const inDocs = kept.reduce((n, doc) => n + (doc.archived ? 0 : count(doc.sections)), 0);
    const inKnowledge = (await readKnowledge(project)).reduce((n, file) => n + (isMechanism(`${KNOWLEDGE}/${file.name}`) ? 0 : count(mappedSections(file.text))), 0);
    return inDocs || inKnowledge || undescribed.length || lines.length || pins ? `Missing summaries: ${inDocs} in documents, ${inKnowledge} in knowledge. Missing descriptions: ${undescribed.length}. See shift_setup for details. Update touched sections as you work.` : null;
  }
  const report = [
    ...docsOff ? [offNote] : [],
    ...pins === null ? [] : [`- ${pins}`],
    ...undescribed.length === 0 ? [] : [
      `- ${undescribed.length} ${undescribed.length === 1 ? "document" : "documents"} without \`description:\`: ${undescribed.slice(0, 3).map((path) => `\`${path}\``).join(", ")}${undescribed.length > 3 ? " and the rest the map marks" : ""}`
    ],
    ...shown,
    ...lines.length > shown.length ? [`- and ${lines.length - shown.length} more documents with remarks: each comes after its next edit`] : [],
    ...unresolved.length ? ["Unresolved knowledge links:", ...unresolved] : [],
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
async function docOutline(project, file, worker = false) {
  const { store, root } = project;
  const path = fromRoot(root, file);
  const text = worker ? await readMapped(project, path, undefined, "worker") : await store.read(resolvePath(root, path));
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
async function readMapped(project, input, section, role) {
  const path = readingPath(input, project.settings.docs.dirs, project.settings.docs.maxDepth);
  const map = path === project.settings.files.shift;
  const allowed = role === "worker" ? workerAccess(project) : undefined;
  const shared = role === "worker" && [project.settings.files.owner, project.settings.files.glossary].includes(path);
  const knowledge = dirname(path) === KNOWLEDGE;
  const doc = !excludedDoc(project.settings, path) && isDoc(path, project.settings.docs.dirs, project.settings.docs.maxDepth);
  if (!isInside(path) || /[\\:]/.test(path) || path.includes("\x00") || !path.endsWith(".md") || allowed && !await allowed(path, false) || !map && !knowledge && !doc && !shared) {
    throw new Error(`Use ${project.settings.files.shift}, a local knowledge file, or a document path from the project map.`);
  }
  const source = await project.store.read(`${project.root}/${path}`);
  if (source === null)
    throw new Error(`No file at ${path}.`);
  const text = map ? await presentedMap(project, source, allowed) : role && path === project.settings.files.owner ? ownerForSession(source, role) : source;
  if (section === undefined)
    return text;
  const { first, after } = sectionRange(text, section);
  return text.split(`
`).slice(first, after).join(`
`).trimEnd();
}
async function docsMentioning(project, file, worker = false) {
  const { store, root, settings } = project;
  const allowed = worker ? workerAccess(project) : undefined;
  const dirs = settings.docs.dirs;
  if (dirs.length === 0)
    return "The owner turned the docs off: `[docs] dirs = []`.";
  const batch = typeof file !== "string";
  const queries = new Map;
  for (const input of batch ? file : [file]) {
    const relative = fromRoot(root, input);
    const path = relative.startsWith("/") ? relative : normalize(relative) ?? relative;
    const name = basename(input);
    if (!name)
      return "Name a file.";
    const prior = queries.get(name);
    if (!prior)
      queries.set(name, { pattern: new RegExp(`(?<![\\w-])${escapeRegExp2(name)}(?![\\w-])`), skip: path });
    else if (prior.skip !== path)
      prior.skip = null;
  }
  const found = [];
  for (const path of await docCandidates(store, root, dirs, settings.docs.maxDepth)) {
    if (excludedDoc(settings, path) || allowed && !await allowed(path))
      continue;
    const body = await store.read(`${root}/${path}`);
    if (!body)
      continue;
    for (const { pattern, skip } of queries.values()) {
      if (path === skip || !pattern.test(body))
        continue;
      found.push(path);
      break;
    }
  }
  if (batch)
    return found.join(`
`) || "No matches.";
  const name = basename(file);
  if (worker && !found.length)
    return `No shared document mentions \`${name}\`.`;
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
  return docCandidates(store, root, dirs, maxDepth, async (entry) => await store.read(`${root}/${entry}`) !== null);
}
async function docCandidates(store, root, dirs, maxDepth, exists) {
  const paths = new Set;
  const visit = async (dir) => {
    for (const name of await store.list(`${root}/${dir}`, "file"))
      if (name.endsWith(".md"))
        paths.add(`${dir}/${name}`);
  };
  for (const entry of dirs.map(trimDir)) {
    if (!isFile(entry))
      await walkDocDirs(store, root, entry, maxDepth, visit);
    else if (!exists || await exists(entry))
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
function documentHeader(doc) {
  return `- \`${doc.path}\` — ${doc.archived ? "[archived] " : ""}${doc.description ?? "no description: add `description:` to its frontmatter"}`;
}
function renderMap(docs, settings, missing, knowledge = "") {
  const { dirs } = settings;
  const end = [...knowledge ? ["", "## Knowledge", "", knowledge] : [], "", MAP_END];
  if (dirs.length === 0) {
    const off = "off: the owner set `[docs] dirs = []` in the settings. Native documentation. Use project tools and conventions. No document map or Shift formatting.";
    return [MAP_START, "", `## Documents`, "", off, ...end].join(`
`);
  }
  const empty = dirs.map(trimDir).filter((entry) => entry !== KNOWLEDGE && dirname(entry) !== KNOWLEDGE && !settings.exclude.includes(entry) && !docs.some((doc) => isDoc(doc.path, [entry], settings.maxDepth))).map((entry) => `- ${entryName(entry)} — ${isFile(entry) ? "no such file" : missing.includes(entry) ? "no such folder" : "no documents"}`);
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
      documentHeader(doc),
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
async function presentedMap(project, raw, allowed) {
  if (!project.settings.docs.dirs.length) {
    const lines = raw.split(`
`);
    const { start, end } = mapBounds(lines);
    if (end >= 0) {
      const at = lines.findIndex((line, i) => i > start && i < end && line.trimEnd() === "## Knowledge");
      const knowledge = at < 0 ? "" : lines.slice(at + 1, end).join(`
`).trim();
      raw = [...lines.slice(0, start), renderMap([], project.settings.docs, [], knowledge), ...lines.slice(end + 1)].join(`
`);
    }
  }
  const text = allowed ? await workerMap(raw, allowed) : raw;
  if (!text.includes("## Knowledge"))
    return text;
  const links = await knowledgeLinks(project);
  if (!links.length)
    return text;
  const lines = text.split(`
`);
  const { start, end } = mapBounds(lines);
  if (end < 0)
    return text;
  const targets = [];
  for (const path of new Set(links.flatMap((row) => [row.file, row.document]))) {
    if (allowed && !await allowed(path))
      continue;
    if (path === project.settings.files.shift || !linkablePath(path))
      continue;
    const knowledge = dirname(path) === KNOWLEDGE;
    const { dirs, maxDepth } = project.settings.docs;
    if (!knowledge && (excludedDoc(project.settings, path) || !isDoc(path, dirs, maxDepth)))
      continue;
    const source = await project.store.read(`${project.root}/${path}`);
    if (source !== null && (knowledge || frontmatter(source).get("archived") !== "true"))
      targets.push(linkTarget(path, source));
  }
  return annotateMap(lines, start, end, links.filter((row) => !linkProblem(row, targets)));
}
function mapParts(text) {
  const lines = text.split(`
`);
  const { start, end } = mapBounds(lines);
  const entries = new Map;
  if (end < 0)
    return { other: "", entries };
  const other = [];
  let key;
  for (const line of lines.slice(start + 1, end)) {
    if (!line.trim()) {
      if (key)
        entries.set(key, `${entries.get(key)}
`);
      continue;
    }
    if (!line.startsWith(" "))
      key = /^- `([^`]+)`/.exec(line)?.[1];
    if (!key) {
      if (!line.startsWith("### "))
        other.push(line);
    } else
      entries.set(key, entries.has(key) ? `${entries.get(key)}
${line}` : line);
  }
  for (const [path, entry] of entries)
    entries.set(path, entry.replace(/\n+$/, ""));
  return { other: other.join(`
`), entries };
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
      await store.write(`${root}/${path}`, next, text);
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
    await store.write(shift, map, current);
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
// adapters/npm/core/changes.ts
var verified = new WeakMap;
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
    return { deny: `No letter at ${input.letter}. Write it (usually ${LETTER}) using ${GUIDE_TOOL}(section="letter") and call again.` };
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
    return { deny: `No board: create ${BOARD} using ${GUIDE_TOOL}(section="board") and call again.` };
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
    ...project.working?.key(input.letter) === NAMES.letter ? { file: NAMES.letter } : {},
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
async function sessionFiles(project, { refresh = true, role = "main" } = {}) {
  if (!project.settings.enabled || await staleLayout(project) !== null)
    return [];
  if (role === "worker")
    return sharedRecords(project, role, workerAccess(project));
  if (refresh)
    await refreshDocs(project);
  return sharedRecords(project, "main");
}
async function sharedRecords(project, role, allowed) {
  const { store, root, settings } = project;
  const { shift, owner, glossary } = settings.files;
  const extras = role === "main" ? settings.files.always : [];
  const paths = [...new Set([shift, owner, glossary, ...extras])];
  const loaded = await Promise.all(paths.map(async (path) => {
    if (allowed && !await allowed(path, false))
      return { path, text: null };
    const text = await store.read(`${root}/${path}`);
    if (text !== null && path === shift)
      return { path, text: await presentedMap(project, text, allowed) };
    return { path, text: path === owner && text !== null ? ownerForSession(text, role) : text };
  }));
  return loaded.filter((file) => file.text !== null);
}
async function staleLayout({ store, root }) {
  if (await store.exists(`${root}/${DIR}/sessions`) && !await store.exists(`${root}/${BOARD}`)) {
    return `${DIR}/ here is the shift skill's: it has sessions/ and no board. Check the project root before using Shift here.`;
  }
  return null;
}
async function tasksView(_project) {
  return "Run sft case list in the project to see your cases or sft web to open the Shift board. For help, run sft case --help or sft idea --help.";
}

// adapters/npm/core/hint.ts
var UNASSISTED_HINT = `The harness let the history go by itself, without your shift. Before going on, read the board \`${BOARD}\`. If resuming a case, read its current card with sft case show ID --json.`;

// adapters/npm/core/loop.ts
async function holdShift(loop, shift) {
  await loop.update((state) => ({ ...state, pending: shift }));
}

// adapters/npm/core/upgrade.ts
var UPGRADE_MARK = "history.db.upgrade";
var queued = `review-v1
`;
async function queueUpgrade(project, oldSettings) {
  if (!project.settings.enabled || !project.store.nativeRecords || project.problem)
    return;
  const { store, root, working } = project;
  const path = `${root}/${DIR}/${UPGRADE_MARK}`;
  if (await store.exists(path, "checked"))
    return;
  const loose = working?.disk ?? store;
  let upgrade = oldSettings && await loose.exists(`${root}/${BOARD}`);
  if (!upgrade && await hasArchive(project)) {
    if (working) {
      const records = await working.all();
      upgrade = working.upgrade || oldSettings && !!records[NAMES.board];
    } else {
      upgrade = await archiveCall(project, { action: "working-list", key: "upgrade" }) === true;
    }
  }
  if (!upgrade)
    return;
  const kept = await keepRecordsOut(project, "upgrade");
  if ("deny" in kept)
    throw Error(kept.deny);
  await store.write(path, queued, null);
  project.upgradeMark = true;
}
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
async function observeContext({ root, store, settings }, host, session, source, observation) {
  if (!session || !store.archive)
    return;
  try {
    if (!await store.exists(`${root}/${DIR}/workspace-id`))
      return;
    await store.archive(root, JSON.stringify({ action: "context-put", host, session, source, glossaryPath: settings.files.glossary, ...observation }));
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
  links = [];
  upgrade = false;
  loaded;
  constructor(project, disk, session) {
    this.project = project;
    this.disk = disk;
    this.session = session;
  }
  all() {
    this.loaded ??= this.disk.exists(`${this.project.root}/${ARCHIVE_DB}`).then(async (exists) => {
      if (!exists)
        return {};
      const view = await archiveCall(this.project, {
        action: "working-list",
        session: this.session,
        key: "with-links"
      });
      if ("records" in view && Array.isArray(view.links)) {
        this.links = view.links;
        this.upgrade = view.upgrade === true;
        return logicalRecords(view.records);
      }
      return logicalRecords(view);
    });
    return this.loaded;
  }
  async revisions() {
    return Object.fromEntries(Object.entries(await this.all()).map(([name, r]) => [storageName(name), r.revision]));
  }
  key(path) {
    const p = fromRoot(this.project.root, path);
    const matches = (configured) => configured === p || p === BOARD && configured === this.disk.boardPath;
    if (this.project.settings.commit || this.project.settings.files.always.some(matches))
      return null;
    for (const key of ["owner", "glossary"]) {
      if (this.project.set.has(`files.${key}`) && matches(this.project.settings.files[key]))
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
    const stored = Object.fromEntries(Object.entries(changes).map(([name, value]) => [storageName(name), value]));
    const updated = logicalRecords(await archiveCall(this.project, { action: "working-write", session, changes: stored }));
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
    const current = logicalRecords(await archiveCall(this.project, { action: "working-list", session: "" }));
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
async function hasRecords(store, root, listed) {
  if (await store.exists(`${root}/${ARCHIVE_DB}/data.mdb`))
    return true;
  const dir = `${root}/${DIR}`;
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
function visibleMap(project, text) {
  const pending = pendingMap(text);
  if (!pending)
    return text;
  if (project.problem || project.settings.files.legacyMap)
    return null;
  return project.settings.docs.exclude.includes(pending.path) ? pending.rules : "";
}
async function loadProject(store, root, actor, letterSession = actor, lifecycle) {
  const path = `${root}/${SETTINGS}`;
  let upgradeMark = false;
  const project = (text, parsed) => {
    const problem = typeof parsed === "string" ? parsed : null;
    const p = {
      store,
      root,
      actor,
      ...upgradeMark ? { upgradeMark } : {},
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
        return visibleMap(p, text);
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
  const dir = `${root}/${DIR}`;
  const listed = await store.stamps(dir).catch(() => null);
  upgradeMark = listed?.[UPGRADE_MARK] !== undefined;
  const looseBoard = listed && Object.keys(listed).length ? Object.hasOwn(listed, BOARD_KEY) && !Object.hasOwn(listed, NAMES.board) : await readable(store, `${dir}/${BOARD_KEY}`) && !await store.exists(`${root}/${BOARD}`);
  if (looseBoard)
    store = legacyBoardStore(store, root);
  const cold = !looseBoard && !await hasRecords(store, root, listed) && (source === null || plainDefaults(source));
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
  if (await staleLayout(current))
    return current;
  if (lifecycle === "start" && !current.upgradeMark) {
    try {
      await queueUpgrade(current, document.version < SETTINGS_SCHEMA);
    } catch {
      current.problem = "Unable to prepare the upgrade review. Check archive access, Git exclusions and write access to .shift/, then reopen the project.";
      return current;
    }
    upgradeMark = Boolean(current.upgradeMark);
  }
  if (!initialize && current.settings.enabled)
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
async function startProject(project, language = "ru") {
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
    const owner = `${root}/${OWNER}`;
    const ownerExists = await store.exists(owner, "checked");
    if (ownerExists && !await readable(store, owner))
      return { deny: `Could not create ${OWNER}. Check the path and retry.` };
    if (current.working && !ownerExists && !await store.exists(board)) {
      await current.working.put({
        [NAMES.board]: { text: EMPTY_BOARD, revision: "" },
        [NAMES.owner]: { text: FIRST_DECISION[language], revision: "" }
      });
    } else {
      await current.store.write(board, EMPTY_BOARD, null);
      try {
        await current.store.write(owner, FIRST_DECISION[language], null);
      } catch (error) {
        if (!await readable(current.store, owner))
          return { deny: `Created ${BOARD} but could not create ${OWNER}: ${String(error)}` };
      }
    }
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
// adapters/npm/core/migration.ts
async function migrationInventory(project) {
  const { root, settings, working } = project;
  const disk = working?.disk ?? project.store;
  const read = (path) => disk.read(`${root}/${path}`);
  const exists = (path) => disk.exists(`${root}/${path}`, "checked");
  const view = await hasArchive(project) ? await archiveCall(project, { action: "working-list", key: "migration" }) : null;
  if (view && !view.format)
    throw Error("Reload the matching archive runtime before migration.");
  const shared = logicalRecords(view?.records ?? {});
  const rows = [
    view ? `Archive: ${view.format}${view.converted ? " (converted from bbolt)" : ""}. Waiting letters: ${view.waiting}. Pending or unsettled shifts: ${view.pending}.` : "No history archive yet.",
    `Records: ${settings.commit ? "files" : "internal by default"}. Documentation: ${settings.docs.dirs.length ? "Managed" : "Native"}.`
  ];
  for (const dir of [DIR, KNOWLEDGE, `${DIR}/drafts`]) {
    if (await disk.listing?.(`${root}/${dir}`) === "denied")
      rows.push(`Migration check incomplete: cannot list ${dir}. Preserve all sources.`);
  }
  const files = await disk.list(`${root}/${DIR}`, "file");
  const looseBoard = disk.boardPath ?? BOARD;
  const board = await project.store.read(`${root}/${BOARD}`);
  if (board && sections(board).has("Dead ends"))
    rows.push("Legacy board sections. Keep current goals, decisions and lessons.");
  if (looseBoard !== BOARD)
    rows.push(`Loose board alias: ${looseBoard}.`);
  else if (files.includes(BOARD_KEY) && files.includes(NAMES.board))
    rows.push(`Both loose board names: ${BOARD} and ${DIR}/${BOARD_KEY} ${compare(await read(BOARD), await read(`${DIR}/${BOARD_KEY}`))}.`);
  const looseKnowledge = (await disk.list(`${root}/${KNOWLEDGE}`, "file")).filter((name) => name.endsWith(".md"));
  const names = new Set([
    NAMES.board,
    NAMES.owner,
    NAMES.glossary,
    NAMES.shift,
    NAMES.letter,
    ...looseKnowledge.map((n) => `knowledge/${n}`),
    ...Object.keys(shared)
  ]);
  const imports = [], equal = [], differences = [], legacy = [];
  for (const name of names) {
    const path = `${DIR}/${name}`;
    const saved = shared[name]?.text;
    const loose = await exists(path) ? await read(path) : undefined;
    const external = path === GLOSSARY ? settings.files.glossary : path === OWNER ? settings.files.owner : undefined;
    if (loose === null)
      rows.push(`Unreadable loose source: ${path}.`);
    if (external && external !== path) {
      const text = await read(external);
      const comparisons = [
        ...loose !== undefined ? [`loose ${path} ${compare(text, loose)}`] : [],
        ...saved !== undefined ? [`stored ${name} ${compare(text, saved)}`] : []
      ];
      rows.push(`Configured ${name}: ${external}${text === null ? " (missing or unreadable)" : ""}. ${comparisons.join(", ") || "No internal copy"}.`);
    }
    if (!working?.key(path)) {
      if (saved !== undefined)
        rows.push(`Stored ${name} is inactive under current file settings.`);
      else if (external === path && !settings.commit)
        rows.push(`${path} stays file-backed by configuration.`);
    } else if (loose != null && saved === undefined)
      imports.push(name);
    if (saved !== undefined && loose != null)
      (loose === saved ? equal : differences).push(name);
    if (name.startsWith("knowledge/")) {
      for (const body of new Set([saved, loose])) {
        if (body == null)
          continue;
        const kind = frontmatter(body).get("kind");
        if (kind === "glossary" || name === "knowledge/glossary.md") {
          rows.push(`Merge terms from ${name} only after verifying the active glossary source. Preserve the original.`);
          break;
        }
        if (kind && ["facts", "lessons", "traps"].includes(kind)) {
          legacy.push(name);
          break;
        }
      }
    }
  }
  for (const [label, items] of [
    ["Loose import candidates", imports],
    ["Identical loose and stored copies", equal],
    ["Different loose and stored copies, reconcile first", differences],
    ["Older knowledge formats still supported", legacy]
  ])
    if (items.length)
      rows.push(`${label}: ${items.join(", ")}.`);
  const inventory = [];
  for (const name of ["TASKS.md", "tasks", "beads", "shifts", "briefs", "archive"]) {
    if (await exists(`${DIR}/${name}`))
      inventory.push(`${DIR}/${name}`);
  }
  for (const path of [".beads", "backlog", "docs/backlog.md"])
    if (await exists(path))
      inventory.push(path);
  if (inventory.length)
    rows.push(`Review separately, preserve originals: ${inventory.join(", ")}.`);
  if ((await disk.list(`${root}/${DIR}/drafts`, "file")).length)
    rows.push("Keep recoverable drafts in .shift/drafts/.");
  for (const path of [settings.files.owner, SHIFT_FILE]) {
    const text = await project.store.read(`${root}/${path}`);
    if (!text)
      continue;
    const lines = text.split(`
`);
    if (path === SHIFT_FILE) {
      const { start, end } = mapBounds(lines);
      if (start >= 0 && end >= start)
        lines.splice(start, end - start + 1);
    }
    if (/\b(?:beads|sbd|backlog(?:\.md)?|plane|tasks\.md)\b|\.shift\/tasks\//i.test(lines.join(`
`)))
      rows.push(`Review possible tracker rules in ${path} before changing task tracking.`);
  }
  return rows;
}
function compare(a, b) {
  return a === null || b === null ? "cannot be compared" : a === b ? "match" : "differ";
}
async function migrationChecks(project, rows) {
  const work = await readRecords(project);
  if (!work)
    return "Missing board. Recover current goals and focus before shifting.";
  const { files } = project.settings;
  if (checkBoard(work.board))
    return 'Review board format with shift_guide(section="board").';
  if (checkGlossary(work.glossary, files.glossary))
    return `Review glossary format at ${files.glossary} with shift_guide(section="glossary").`;
  const invalid = work.knowledge.filter((file) => checkKnowledge(file)).map((file) => file.name);
  if (invalid.length)
    return `Review knowledge format before import: ${invalid.join(", ")}.`;
  if (checkOwner(work.owner) || await currentWorkProblem(project, work))
    return `Review ${files.owner} against shift_guide(section="owner").`;
  if (rows.some((row) => /incomplete|unreadable/i.test(row)))
    return "Resolve inaccessible sources before shifting.";
  return "Active record formats pass. Verify the letter and compare sources before shifting.";
}

// adapters/npm/core/texts/upgrade-guide.ts
var UPGRADE_GUIDE = `## Upgrading an existing project
<!-- shift:summary Review an old project, migrate the archive and glossary, then verify the records before resuming work. -->

### Review the project first

When the main session gets the one-time upgrade note, do this before resuming other work. Run \`shift_setup(section="migration")\` for a read-only inventory. Check the board, the original request and any letter delivered to this chat. Resolve a pending shift before preparing another. Preserve other chats' waiting letters. Do not restore or acknowledge another chat's work to clear a count.

Stop competing writers and verify an independent private backup of the project, including settings, configured files, loose records and the entire archive. Keep it outside the project. If a source is unreadable, two versions conflict or a change needs an owner decision, preserve both and resolve the blocker first. Continue the safe steps you can verify. Neither this report nor the notice authorizes deleting originals or changing project policy.

Keep the current documentation mode. Native (\`[docs] dirs = []\`) follows project conventions without a document map. Managed uses the listed paths. Check existing descriptions, headings and summaries with \`shift_setup\`. Fill gaps as you revise the affected sections. Do not reformat the whole project, switch modes or move shared documentation for the upgrade. Both modes keep local knowledge.

### Update the installed plugin

Update the Shift package in each host you use, then reload the plugin or reopen the session to load the new tools. On the next main-session map refresh, Shift updates the generated block in \`.shift/SHIFT.md\` and preserves the project-authored rules outside it. As the agent works, it adds one-line \`shift:summary\` comments to sections it creates or revises in managed documentation, runbooks and experience. Upgrade all clients before creating mechanisms. Earlier versions can refuse shifts containing the new kind. Run \`shift_setup\` when you want to see all outstanding gaps.

Saved shifts retain their original snapshots. A pending shift accepted by an earlier version can finish without a \`review\` value. Each new \`shift\` call requires \`review="updated"\` or \`review="no_changes_needed"\`.

At session start, Shift upgrades \`settings.toml\` in a project that has started and creates the file if it is missing. It fills defaults and help comments, preserves supported values including \`enabled = false\`, and drops retired keys. With private records, it checks that Git ignores \`.shift/\` before migrating. An unreadable or invalid settings file, a newer schema or a Git exclusion conflict needs attention. A project that has never started Shift stays as it is. [Starting a project](#starting-a-project)

The board now appears as \`BOARD.md\`. Existing \`board.md\` tool and CLI requests still work. Stored boards, drafts and saved shifts keep their original keys and revisions. A loose \`.shift/board.md\` stays in use until you rename it. If both files exist, \`.shift/BOARD.md\` takes precedence. Keep only one after reconciling any differences.

### Upgrade the archive

Close older clients. Keep a complete backup of the project. Use an independent copy of the database. Shift refuses to migrate a bbolt file with hard links because retiring its contents would also change the linked copies. Refreshing a stale map at startup can already write to the archive. Make the backup before reopening the project. On Linux with glibc and on macOS, the first write to a legacy bbolt archive transfers it to LMDB under a compatible lock, verifies the converted records and keeps the original bytes in \`history.db.bbolt\`. Reading a legacy archive leaves its format in place. Old task data under \`.shift/beads/\` remains independent.

On Linux with musl, the marketplace installation has no prebuilt lock binding for legacy reads or migration. Convert a separate copy on a Linux system with glibc and the same architecture using the command below. After verification, with all clients closed, replace the musl project's \`history.db\` with the converted file and keep the original backup.

On Windows, fresh archives use the directory \`history.db\`. For a legacy bbolt file, stop all writers and convert a disposable copy on a Linux system with glibc and the same architecture. Pass \`{"action":"migrate"}\` on standard input to \`node <installed-package>/archive/cli.mjs <copy>/history.db\`; keep the returned digest and counts. Check the working records and waiting letters on the copy. With all clients closed, retain the original Windows file in the backup and place the verified LMDB file in a new \`history.db\` directory as \`data.mdb\`. The database creates its own lock file when opened. Reopen and verify the project before resuming writes.

### Bring the glossary inside Shift

Check the configured source, loose \`.shift/GLOSSARY.md\`, any stored \`GLOSSARY.md\` and older \`knowledge/glossary.md\` before switching. The migration report compares even a stored copy hidden by an explicit file setting. If the owner wants an internal glossary, preserve the external original and check Git tracking, references, aliases and \`[files] always\`. Do not remove or redirect a shared project file. If its purpose is unclear, ask.

For an authorized move, stage a verified copy at \`.shift/GLOSSARY.md\` only when both internal copies are absent. Never overwrite an existing copy. Remove only the explicit \`[files] glossary\` override, keeping the backup. Reread the effective settings and active glossary. Reconcile different terms using the glossary guide and the current revision before relying on the internal record. With \`commit = false\`, import eligible loose records below. With \`commit = true\`, verify the file directly. A path in \`always\` stays file-backed. Check the final terms against every source. Keep other configured sources, including owner rules, at their chosen paths.

### Migrate loose legacy records

If the old settings pointed to an external map with \`[files] shift\`, startup copies its rules into the internal map when one does not already exist. It rebuilds the generated section, excludes the former path from automatic documentation updates and keeps the original. If the source is inaccessible, startup keeps the old setting and retries at a later start. An existing internal map takes precedence. Use the steps below for loose internal records, including an older \`.shift/SHIFT.md\`. A directory with \`.shift/sessions/\` and no board belongs to the separate shift skill. Check the project root and leave that workspace alone.

1. Check the inventory for loose sources that differ from stored versions. An imported record takes precedence over a loose copy. Compare the shared letter separately from the private letter for this session.
2. Run \`shift_record(action="import")\` for existing internal \`BOARD.md\`, \`letter.md\`, \`OWNER.md\`, \`GLOSSARY.md\`, \`SHIFT.md\` and top-level \`knowledge/*.md\`. The tool validates the missing records as a batch. If it refuses, fix the named source or explicitly archive an obsolete record, then retry. Existing database revisions and loose sources are preserved. A loose letter imported this way seeds chats until they write their own. With \`commit = true\`, edit the configured files directly. In every project, explicit file sources stay in use at their configured paths.
3. Review the content before cleanup. Keep the board's current goals and focus. Move lasting decisions and lessons to the appropriate records. If a legacy \`knowledge/glossary.md\` blocks import, merge and verify its terms first. With approval move its loose source into the backup. To retire a verified database copy with approval, use \`shift_record(action="delete", name="knowledge/glossary.md", revision=...)\` with its current revision. Preserve unresolved owner rules and update the record to the current format when editing it. If the board, owner record or letter is missing, use the guide's \`records\` and \`flow\` sections to rebuild it from the project's current evidence.
4. Read records back with \`shift_record(action="read", name=...)\` and compare with the loose sources, including sources the import skipped because the database already had a record. Reconcile differences before retiring either version. For \`SHIFT.md\`, compare the project-authored rules because Shift regenerates the map. Run \`shift_setup\` again. Only retire verified loose duplicates into the private archive with authorization. Check references to an external map before retiring that copy. Keep \`settings.toml\`, \`history.db\`, recoverable drafts, configured files and the optional \`bin/\` and \`beads/\` directories.
5. With approval, archive the old \`shifts/\`, \`briefs/\` and \`archive/\` after checking their contents. Read those loose snapshots in the private archive. \`shift_history\` lists shifts saved in the database. Review \`TASKS.md\` and \`tasks/\` separately. Check IDs and outstanding work before creating any corresponding cases on the Shift board. Keep historical tasks in their original archive. Keep other files until you know their purpose.

### Verify and continue

Review old tracker references in owner decisions and project-authored map rules, including any local backlog or beads data. Preserve open work, IDs, history and explicit owner constraints. Resolve contradictory instructions before switching trackers. Earlier traps, lessons and facts remain readable. No bulk rewrite is required.

Repeat \`shift_setup(section="migration")\`, compare records and retained shifts against the backup and check delivery of any waiting letter for this chat. A successful import alone does not verify the result. A migration note is a one-time request to shift early after verification. Review the affected records and documentation, update the board, write a fresh four-section letter with the original task and next step, then call \`shift\` with \`review\` even before a hint. Use \`continue\` for remaining work you can resume yourself, otherwise \`wait\`. On return check the board and resume the task. Do not repeat the migration shift just because an old backup remains.`;

// adapters/npm/core/texts/doctrine.ts
function described(names, texts) {
  return names.map((name, at) => `- "${name}" — ${texts[name]}${at === names.length - 1 ? "." : ";"}`).join(`
`);
}
var BOARD_RULES = `The board returns in full after each shift. Keep only current state:
- rewrite in place when focus changes. Remove completed work and expired conditions. Leave outcomes on the case and release history in the changelog;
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
var TASK_TRACKING = "Track cases and ideas in Shift with the sft CLI. Check cases.language with sft settings --json. Find work with sft case list, read sft case show ID --json, then update the card with its current revision and record the verified result. Use sft idea for thoughts before committing to work. For one list item use sft case item or sft idea item. Writes return a short receipt. Request --json only when you need the full result. Run sft for the command map and sft case edit --help for flags and examples.";
var OWNER_PLACEMENT = `\`${OWNER}\` holds project-wide owner rules. Keep decisions and evidence specific to a case on its Shift card.`;
var OWNER_FORMAT = "Write each rule as a bullet followed by Permanent or Until <observable outcome>. Permanent defaults to all. Keep one recipient per group of permanent rules. Repeat Permanent main or Permanent worker on each rule in a targeted group. Read the complete owner record before editing it, since the session copy omits rules for the other role. The optional prefix [tasks ID] · or [tasks ID, ID] · points to related cards.";
var CLOSE_CASE = `When closing a case, preserve any lasting project rule in \`${OWNER}\` and useful knowledge according to the project's documentation rules. Remove expired rules and empty groups without separate approval.`;
var SECTION_SUMMARIES = `When you create or edit a \`##\` section in an active mapped document or a local runbook or experience file, put a one-line summary on the next nonblank line after the heading. Use \`<!-- shift:summary Read before changing delivery during a shift. -->\` and say when to open the section. When revising a section, check the summary against the finished text and update it if the meaning changed. When a section matches your situation, open it with \`${READ_TOOL}\` before acting.`;
var NEXT_CONTENT = "the known result so far, the next concrete action and how to tell when that action is complete";
var OWNER_RULES = `${OWNER_PLACEMENT}

Group rules under ## headings, up to ${OWNER_MAX_LINES} lines. Write "none" when empty. Quote wording that determines the rule. ${OWNER_FORMAT}

\`\`\`md
## Project tools
- Use the project launcher.
  Permanent

## Release policy
- Keep the preview private.
  Until the owner approves public access
\`\`\`

${CLOSE_CASE} ${REVIEW_OWNER}`;
var OWNER_LEGACY = `A closed case settles an expiry condition when the rule names that closure. Keep an uncertain rule in force until it is clarified. Remove exact duplicates of standing instructions. Keep one-off requests in the letter or on the case card. An existing free-form record can cross its first shift and later shifts while it matches the latest saved OWNER. Convert the whole record on edit.`;
var KNOWLEDGE_RULES = `At first verification, record what you would otherwise rediscover. Update an existing topic first. Keep one-offs on the case, hypotheses in Unverified, private details local and terms in \`${GLOSSARY}\`.

In \`${KNOWLEDGE}/\` use one file per subject, frontmatter kind and about. No dates. Limit files to ${KNOWLEDGE_MAX_LINES} lines.
- runbook-<subject>.md: trigger, steps and outcome. Each ### task needs a command or **Steps.**, then ${KINDS.runbook.join(" and ")}.
- experience-<subject>.md: symptom and remedy. Each ### entry needs ${KINDS.experience.join(" and ")}. Preserve legacy formats.
- mechanism-<subject>.md: explain hard-to-trace code. Refine the same record as you learn more. See shift_guide(section="mechanism"). Keep it self-contained. No links to docs or section hints.

For runbook and experience use ## topics with shift:summary hints. Use sft link --help for links to managed docs or from experience to a runbook. Correct stale knowledge on use.`;
var MECHANISM_RULES = `Save yourself a second investigation. Read the existing mechanism first. If a step is unclear or you verify an exception, refine it in place and recheck it. Write a new one in your own words only for a distinct, hard-to-trace behavior that lacks a clear explanation.

Save knowledge/mechanism-<subject>.md with kind: mechanism and about in frontmatter. Give it a # title and scope. Under ## Entry points use only bullets, one per key file:
- \`src/session.ts\` — resume checks for a pending letter

In ## Flow explain steps or components and what must hold, e.g. a lost letter retries until acknowledged. Under ## Verification give a check and expected result. No links or section hints.

Saving never confirms. Call shift_record(action="inspect", name=...) on the saved explanation. Review the full text against the sources and perform its check. If correct, call shift_record(action="confirm", name=..., revision="m-...") with the inspection token. On conflict reread, inspect and verify again. Edit file-backed Markdown directly and use the same two calls.

Use ordinary shift_read for change warnings. On a warning, recheck before relying on the explanation. Matching files cannot prove dependencies or behavior unchanged.`;
var NATIVE_DOCS = `Native documentation. Find, read and update project docs using project tools and conventions. Update affected guidance alongside the code. Leave existing structure intact. Shift does not map these docs or require metadata, section hints or a table of contents. Use shift_read for local knowledge. Keep shared requirements accessible without Shift.`;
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
function doctrineBody(tools, knowledge = "local") {
  const docs = tools.includes(MENTIONS_TOOL) ? `Managed docs: update mapped documents with the code. Pass all changed paths to ${MENTIONS_TOOL} in one files array. Maintain shift:summary under each new or revised ## in mapped docs.` : NATIVE_DOCS;
  return `# Shift

Your records are your project memory. After a shift, use your letter to pick up where you left off.

Read \`${BOARD}\` at startup or create it. Keep current goals and focus only. Remove finished work and save results on the case when tracked. On return check Next against the board. Update your short working letter as next steps or risks change.

Follow \`${SHIFT_FILE}\`. ${knowledgePlacement(knowledge)} Open relevant sections and linked ↳ topics with ${READ_TOOL} before acting. ${docs} Check and fix stale guidance. Record verified reusable procedures and non-obvious pitfalls as you discover them. In runbooks and experience keep \`<!-- shift:summary When to open this section. -->\` under ## headings. Save mechanisms so your next stretch can skip retracing complex code. Refine existing explanations in place when needed. See shift_guide(section="mechanism").

Track cases and ideas with sft. Check cases.language with sft settings --json. Run sft case list, then sft case show ID --json. Save decisions and results at that revision. Run sft for commands or sft case edit --help for examples.

\`${OWNER}\` holds project-wide owner rules. Read it in full before editing. This copy is filtered. Revise rules in place and remove expired rules when decisions change or cases close. Keep terms in \`${GLOSSARY}\`.

Use ${RECORD_TOOL} for internal records, configured paths for files. After any revision conflict reread the whole item and reassess the edit. Never just substitute a newer revision. For unfamiliar edits see ${GUIDE_TOOL}(section="board") or select owner, glossary, knowledge, docs or editing.

Keep working until a hint unless the owner requests a shift. A soft hint allows a shift at a stage boundary. At the final hint shift now. Review ${REVIEW_SCOPE}. Update records, finish the letter and call ${TOOL} with review. For the format use ${GUIDE_TOOL}(section="letter").`;
}
function doctrine(tools, knowledge = "local") {
  return `<${MOD} note="how the ${MOD} mod works: records and when to shift">
${doctrineBody(tools, knowledge)}
</${MOD}>`;
}
var DOC_WRITING = `When you change what someone using or maintaining the project needs to know, update the relevant document in the same change, before taking the next item. When you encounter stale guidance, check the implementation and correct it within the project's knowledge rules. Keep descriptions and headings accurate so you can find the details again after a shift.

1. Name the reader's question. If a message can arrive during a shift, for example, the reader needs to know whether the agent receives its letter before answering. Use the map to find the document that explains that behavior. Where enabled, use \`${MENTIONS_TOOL}\` once with all changed paths in \`files\` to catch other documents naming those files. A document can explain the behavior without naming the file.
2. Rewrite the affected passage in place. Say what happens, under which conditions, and why the distinction matters. Put exact commands and limits with the interface they belong to. For example, attach a character limit to the specific field and file. Link other mentions to that passage. Create a document when a distinct topic has no home. Give it a short \`description:\` saying what question it answers and when to open it. For example: "Which message reaches the agent first. Read before changing delivery during a shift." Use \`##\` headings a reader can choose from the map, such as "Messages received during a shift". Verify any command, field name or limit you publish against its source.
3. Keep durable behavior in its document. Update Current focus when the change affects what other chats should do during this stage. For example, while two adapters still deliver messages in different orders, say which adapter needs the ordering check. Retire the line once both pass.
4. When the owner gives a decision, find earlier wording on the same subject. Name the scope (project, harness, task or field), fold refinements into the existing rule, and keep a quote where its wording matters. Recover an ambiguous reference from its source when possible. Ask if the evidence leaves two meanings that would lead to different actions.
5. When a design is superseded and its rationale is still useful, mark the reference \`archived: true\` and describe when to consult it. Keep current instructions in the active document. Read the resulting map entry as a new agent would: can you find the right document and tell when its instructions apply? Edit the description, heading or section summary that needs clarification.`;
var GRAPH_LAYOUT = `Default internal Markdown records live in .shift/history.db. Each chat writes its own letter. Record paths in the guide identify their logical names. An explicit project file source, or commit = true, stays file-backed. .shift/history.db stores letters and versioned project records for retained shifts. Copy the whole project with all writers stopped to transfer both stores and configured files.`;
function editingRules(managed) {
  const mapped = managed ? ` For existing mapped documents use ${READ_TOOL}(path, numbered=true).` : "";
  return `Use ${RECORD_TOOL}(action="read", name="BOARD.md", numbered=true) for stored records.${mapped} Use section or sections for whole topics including children. Batch files with reads, each with name or path and optional section. Reuse the revision. Replace with ${RECORD_TOOL}(action="replace", revision=..., lines="7-12", replacement=...) and the same name or path. Use new Markdown and absolute 1-based lines, inclusive. Use "7" for one line or "all" for the whole text. Internal records also accept a unique find instead of lines. For one or more leaf sections use edits=[{"section":"Next","replacement":"Check the result."},{"section":"Hold","append":"Keep the sample."}] instead. Use revision="new" for a missing record. After a conflict reread the whole item and reassess the edit.

For a draft use checkout, edit the returned file, then apply with its revision. Recover with drafts or remove with discard. Import validates all candidate records before adopting them together. To retire current knowledge, move any loose original first, then delete at its revision. Edit file-backed records directly.`;
}
var DOC_FORMAT = `Managed documentation. Follow the knowledge rules in \`${SHIFT_FILE}\`. Give each mapped document a frontmatter description saying when to open it. Group topics under ## headings. ${SECTION_SUMMARIES}

Update the relevant passage when behavior changes. Verify commands and limits. Where enabled, pass all changed paths to ${MENTIONS_TOOL} in one files array. Keep pins (> [!IMPORTANT]) brief and essential. Shift generates the map and any enabled table of contents. Leave both to Shift. Use ${SETUP_TOOL} for missing summaries and the records section for detailed writing guidance.`;
function recordGuide(managed) {
  return [
    "## What goes where",
    GRAPH_LAYOUT,
    editingRules(managed),
    `Write the next step in the letter. ${TASK_TRACKING}`,
    BOARD_RULES,
    OWNER_RULES,
    OWNER_LEGACY,
    GLOSSARY_RULES,
    KNOWLEDGE_RULES,
    MECHANISM_RULES,
    ...managed ? [SHIFT_RULES, DOC_WRITING] : [NATIVE_DOCS]
  ].join(`

`);
}
var GUIDE_RECORDS = recordGuide(true);
var LETTER_RULES = `Check the board and update affected records. Write ${LETTER} with four nonempty sections under ## headings. Write "none" where empty.
${described(LETTER_SECTIONS, {
  "Where I am": `open with 2–3 short sentences in one paragraph (up to ${ABOUT_MAX} characters) describing the work, evidence and current state. It becomes the history description`,
  Next: `include the case ID if applicable, ${NEXT_CONTENT}`,
  Unverified: "what still needs evidence",
  Hold: "details and constraints to keep through the shift"
})}

Start fresh this stretch. Use shift_record(action="list", name="letter.md") for the revision, then replace with lines="all". Reuse the receipt revision and update changed sections with edits. Check all four before shifting. On conflict reread and reconcile. Edit file-backed letters directly.

Call shift with the letter path, after and review. ${REVIEW_DESCRIPTION} Choose continue for autonomous work and wait for the owner's input.`;
var GUIDE_FLOW = `## How to shift

${REVIEW_OWNER}

${LETTER_RULES} After acceptance end the turn with one line for continue, or your complete answer to the owner for wait. If refused, correct the named record and call again. Shift checks the board, owner rules, glossary, knowledge, settings, letter and recorded progress. Read the restored letter with the board and current project records. When the letter names a case, read its current card with sft case show ID --json.

List saved shifts with shift_history. For an older page, pass the oldest listed ID as before. Use its stable IDs to read a record, compare any pair, export or delete a completed entry. Search saved records locally with action="search" and query. The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. Continue from the current letter, delivered last. Read any retained letter by ID. An explicit wait expires after a full window of later completions. Pending shifts remain protected. For a missed restore use action="take" once with the offered ID. Check Next against the current board and the owner's request. The original chat keeps its wait.`;
var GUIDE = `${GUIDE_FLOW.trimEnd()}

${GUIDE_RECORDS}

${UPGRADE_GUIDE}`;
var GUIDES = {
  board: BOARD_RULES,
  owner: OWNER_RULES,
  glossary: GLOSSARY_RULES,
  knowledge: KNOWLEDGE_RULES,
  mechanism: MECHANISM_RULES,
  docs: DOC_FORMAT,
  editing: editingRules(true),
  letter: LETTER_RULES,
  flow: GUIDE_FLOW,
  records: GUIDE_RECORDS,
  migration: UPGRADE_GUIDE
};
function guideFor(section, managed, files) {
  if (section === "migration")
    return UPGRADE_GUIDE;
  const place = (text) => files ? atPlaces(text, files) : text;
  if (!section)
    return [place(GUIDE_FLOW.trimEnd()), place(managed ? GUIDE_RECORDS : recordGuide(false)), UPGRADE_GUIDE].join(`

`);
  if (!managed) {
    if (section === "docs")
      return place(NATIVE_DOCS);
    if (section === "editing")
      return place(editingRules(false));
    if (section === "records")
      return place(recordGuide(false));
  }
  return place(GUIDES[section]);
}

// adapters/npm/core/documents.ts
var DOCUMENT_CONFLICT = "Revision conflict: reread the whole document, review the changes and reapply only the edits still needed.";
function documentPath(project, path) {
  const { settings, problem } = project;
  const { docs, files } = settings;
  if (problem || !project.started || !settings.enabled || !isDoc(path, docs.dirs, docs.maxDepth) || excludedDoc(settings, path) || [files.shift, files.owner, files.glossary].includes(path) || /[\\:\0]/.test(path) || path.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git") || dirname(path).toLowerCase() === KNOWLEDGE || project.working?.key(path))
    throw Error("Use an existing editable Markdown document from the project map.");
  return path;
}
async function documentVersion(project, path, change) {
  const file = documentPath(project, path);
  const kept = await keepRecordsOut(project, true);
  if ("deny" in kept)
    throw Error(kept.deny);
  const row = await archiveCall(project, change ? {
    action: "document-write",
    file,
    revision: change.revision,
    text: project.settings.docs.toc ? withToc(change.text) ?? change.text : change.text
  } : { action: "document-read", file });
  if (!row)
    throw Error(DOCUMENT_CONFLICT);
  if (row.text === null)
    throw Error("Document removed. Read the current map before editing.");
  return { text: row.text, revision: row.revision };
}

// adapters/npm/core/mechanisms.ts
async function request(project, path, text) {
  const problem = checkKnowledge({ name: path.slice(KNOWLEDGE.length + 1), text });
  if (problem)
    throw Error(problem);
  const file = path.slice(DIR.length + 1);
  const current = project.working?.key(path) ? (await project.working.all())[file] : undefined;
  if (current && current.text !== text)
    throw Error("Mechanism changed. Reopen it before checking.");
  return { file, text, revision: current?.revision ?? "", sources: mechanismSources(text) };
}
async function mechanismStatus(project, path, text) {
  try {
    return await archiveCall(project, { action: "mechanism-status", ...await request(project, path, text) });
  } catch {
    return { state: "unknown" };
  }
}
async function mechanismNotice(project, path, text) {
  const status = await mechanismStatus(project, path, text);
  if (status.state === "match")
    return "";
  const issues = [
    status.changed?.length && `Changed: ${status.changed.join(", ")}`,
    status.unavailable?.length && `Unavailable: ${status.unavailable.join(", ")}`
  ].filter(Boolean).join(". ");
  const reason = issues || (status.state === "unknown" ? "Check unavailable" : "Unverified mechanism");
  return `[${reason}. Recheck the explanation before relying on it.]

`;
}
async function verifyMechanism(project, raw) {
  const path = `${DIR}/${String(raw.name)}`;
  if (!isMechanism(path) || project.problem)
    throw Error("Choose knowledge/mechanism-<subject>.md in a configured project.");
  const text = await project.store.read(`${project.root}/${path}`);
  if (!text)
    throw Error("Save the mechanism before inspecting it.");
  const entry = await request(project, path, text);
  if (raw.action === "inspect") {
    const { token } = await archiveCall(project, { action: "mechanism-inspect", ...entry });
    return `${token}
Review this explanation against the entry points and run its verification before confirming.`;
  }
  if (typeof raw.revision !== "string" || !/^m-[a-f0-9]{64}$/.test(raw.revision))
    throw Error("Pass the m- revision from inspect after verifying the mechanism.");
  const kept = await keepRecordsOut(project, "history");
  if ("deny" in kept)
    throw Error(kept.deny);
  await archiveCall(project, { action: "mechanism-confirm", key: raw.revision, ...entry });
  return `${entry.file} confirmed.`;
}

// adapters/npm/core/editing.ts
function field(raw, name) {
  const value = raw[name];
  if (typeof value !== "string")
    throw new Error(`Expected a string for ${name}.`);
  return value;
}
function recordLines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
function replaceLines(text, lines, replacement) {
  if (lines === "all")
    return replacement;
  const rows = recordLines(text);
  const { start, end, value } = lineChange(rows, lines, replacement);
  return rows.slice(0, start).join("") + value + rows.slice(end).join("");
}
function lineChange(rows, lines, replacement) {
  const range = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(lines);
  if (!range)
    throw new Error('Expected lines like "7", "7-12" or "all".');
  const first = Number(range[1]);
  const last = Number(range[2] ?? range[1]);
  if (last < first || last > rows.length)
    throw new Error(`Invalid lines for this record (${rows.length} lines). Read with numbered=true and retry.`);
  const end = rows[last - 1] ?? "";
  const start = rows[first - 1] ?? "";
  const sample = start.endsWith(`
`) ? start : rows[first - 2];
  const eol = sample?.endsWith(`\r
`) ? `\r
` : `
`;
  const body = replacement.replace(/\r?\n/g, eol);
  const suffix = body && !body.endsWith(`
`) && end.endsWith(`
`) ? eol : "";
  return { start: first - 1, end: last, value: body + suffix };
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
function numberedText(text, section) {
  const range = section === undefined ? { first: 0, after: undefined } : sectionRange(text, section);
  return recordLines(text).slice(range.first, range.after).map((line, i) => `${range.first + i + 1} | ${line}`).join("");
}
function readBatch(raw, key) {
  if (raw.reads === undefined)
    return;
  if (Object.keys(raw).some((k) => raw[k] !== undefined && k !== "reads" && !(key === "name" && k === "action")) || !Array.isArray(raw.reads) || !raw.reads.length)
    throw Error("Supply reads alone as a nonempty array.");
  return raw.reads.map((row) => {
    if (!row || typeof row !== "object" || typeof row[key] !== "string" || !row[key].trim() || Object.keys(row).some((k) => row[k] !== undefined && ![key, "section", "numbered"].includes(k)) || row.numbered !== undefined && typeof row.numbered !== "boolean")
      throw Error(`Each read needs a ${key} and optional section and numbered.`);
    return row;
  });
}
function readSelection(text, raw) {
  const numbered = raw.numbered === true;
  if (raw.sections === undefined && raw.section === undefined)
    return numbered ? numberedText(text) : text;
  if (raw.sections !== undefined && raw.section !== undefined)
    throw Error("Use section or sections, not both.");
  const titles = raw.sections === undefined ? [raw.section] : raw.sections;
  if (!Array.isArray(titles) || !titles.length || titles.some((title) => typeof title !== "string" || !title.trim()))
    throw Error("Provide exact section headings.");
  const rows = recordLines(text);
  const ranges = [...new Set(titles)].map((title) => sectionRange(text, title)).sort((a, b) => a.first - b.first);
  let through = 0;
  const blocks = [];
  for (const { first, after } of ranges) {
    if (first < through)
      continue;
    through = after ?? rows.length;
    blocks.push(rows.slice(first, through).map((line, i) => numbered ? `${i + first + 1} | ${line}` : line).join(""));
  }
  return blocks.join(`
`);
}
function editBatch(text, edits) {
  if (!Array.isArray(edits) || !edits.length)
    throw Error("Supply a nonempty edits array.");
  const rows = recordLines(text);
  if (edits.some((edit) => edit?.lines !== undefined)) {
    const ranges = edits.map((edit) => {
      if (!edit || typeof edit !== "object" || Object.keys(edit).some((k) => k !== "lines" && k !== "replacement"))
        throw Error("Use only line ranges with replacement in a line batch.");
      return lineChange(rows, field(edit, "lines"), field(edit, "replacement"));
    }).sort((a, b) => b.start - a.start);
    let before = rows.length;
    for (const { start, end, value } of ranges) {
      if (end > before)
        throw Error("Batch ranges overlap.");
      rows.splice(start, end - start, value);
      before = start;
    }
    return rows.join("");
  }
  const outline = headings(text);
  const changes = edits.map((edit) => {
    if (!edit || typeof edit !== "object" || Object.keys(edit).some((k) => !["section", "replacement", "append"].includes(k)) || edit.replacement === undefined === (edit.append === undefined))
      throw Error("Each edit needs a section and either replacement or append.");
    const { first, after = rows.length } = sectionRange(text, field(edit, "section"));
    if (outline.some((h) => h.line > first + 1 && h.line <= after))
      throw Error("Choose a nested section or use lines to edit a parent.");
    const append = edit.append !== undefined;
    const body = field(edit, append ? "append" : "replacement");
    const before = rows.slice(0, first + 1).join("");
    if (before.lastIndexOf("<!--") > before.lastIndexOf("-->") || /<!--|-->/.test(body))
      throw Error("Use lines for changes involving comments.");
    let start = first + 1;
    while (start < after && !rows[start]?.trim())
      start++;
    if (start < after && rows[start]?.trim().startsWith("<!-- shift:summary")) {
      if (!rows[start]?.trim().endsWith("-->"))
        throw Error("Use lines to edit a multiline summary.");
      start++;
      while (start < after && !rows[start]?.trim())
        start++;
    }
    let end = after;
    while (end > start && !rows[end - 1]?.trim())
      end--;
    if (rows.slice(start, end).some((row) => /<!--|-->/.test(row)))
      throw Error("Use lines to preserve embedded comments.");
    if (append)
      start = end;
    const last = rows[end - 1] ?? "";
    const eol = (rows[first]?.endsWith(`
`) ? rows[first] : rows[first - 1])?.endsWith(`\r
`) ? `\r
` : `
`;
    const prefix = start === end && !last.endsWith(`
`) ? eol : "";
    const suffix = last.endsWith(`
`) && !body.endsWith(`
`) ? eol : "";
    const value = body ? prefix + body.replace(/\r?\n/g, eol) + suffix : "";
    return { first, start, end, value };
  }).sort((a, b) => b.first - a.first);
  if (new Set(changes.map((c) => c.first)).size !== changes.length)
    throw Error("Edit each section only once.");
  for (const { start, end, value } of changes)
    rows.splice(start, end - start, value);
  const next = rows.join("");
  const updated = headings(next);
  if (outline.length !== updated.length || outline.some((h, i) => h.title !== updated[i]?.title || h.level !== updated[i]?.level))
    throw Error("Section edits must preserve headings. Use lines for structural changes.");
  return next;
}
function replacementText(text, raw) {
  if (raw.edits !== undefined) {
    if (["replacement", "lines", "find", "section"].some((k) => raw[k] !== undefined))
      throw Error("Use edits without lines, find, section or replacement at the top level.");
    return editBatch(text, raw.edits);
  }
  const replacement = field(raw, "replacement");
  if (raw.lines !== undefined) {
    if (raw.find !== undefined || raw.section !== undefined)
      throw Error("Use lines without find or section.");
    return replaceLines(text, field(raw, "lines"), replacement);
  }
  return replacePassage(text, field(raw, "find"), replacement, raw.section === undefined ? undefined : field(raw, "section"));
}
async function editDocument(p, raw, receipt) {
  const path = field(raw, "path");
  if (raw.action !== "replace" || raw.name !== undefined || raw.find !== undefined || raw.section !== undefined)
    throw Error("Use path with replace, revision and either lines with replacement or edits.");
  const revision = field(raw, "revision");
  const current = await documentVersion(p, path);
  if (current.revision !== revision)
    throw Error(DOCUMENT_CONFLICT);
  const text = replacementText(current.text, raw);
  const saved = await documentVersion(p, path, { revision, text });
  await receipt?.(p, path, current.text, saved.text).catch(() => {});
  return `${path} ${saved.revision}`;
}
async function editRecord(p, raw, receipt) {
  if (raw.reads !== undefined) {
    if (raw.action !== "read")
      throw Error("Use reads only with read.");
    const results = [];
    for (const request of readBatch(raw, "name") ?? [])
      results.push(`${request.name}
${await editRecord(p, { ...request, action: "read" })}`);
    return results.join(`

`);
  }
  if (raw.sections !== undefined && raw.action !== "read")
    throw Error("Use sections with read.");
  if (raw.edits !== undefined && raw.action !== "replace")
    throw Error("Use edits with replace.");
  if (raw.path !== undefined)
    return editDocument(p, raw, receipt);
  if (raw.action === "inspect" || raw.action === "confirm")
    return verifyMechanism(p, raw);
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
  if (action === "list" && raw.name === undefined)
    return Object.entries(all).filter(([n]) => w.key(`${DIR}/${n}`)).map(([n, r]) => `${n} ${r.revision}`).join(`
`) || "No current records. Use checkout to create one, or import existing internal files.";
  const name = recordName(field(raw, "name"));
  if (w.key(`${DIR}/${name}`) !== name)
    throw new Error("Unknown or file-backed record. Use a logical name such as BOARD.md or knowledge/experience-build.md. Edit configured files at their paths.");
  const r = all[name] ?? { revision: "", text: "" };
  if (`${DIR}/${name}` === SHIFT_FILE && pendingMap(r.text))
    throw new Error("Map import is pending. Retry at the next session start.");
  if (!r.revision && await w.disk.exists(`${p.root}/${DIR}/${name}`))
    throw new Error("Existing Markdown record. Use import to adopt the internal files, or edit the original file.");
  if (action === "list")
    return `${name} ${r.revision || "new"}`;
  if (action === "read") {
    if (!r.revision)
      return 'Record missing. Use checkout or replace with lines="all" and revision="new" to create it.';
    const text = readSelection(r.text, raw);
    const path = `${DIR}/${name}`;
    const note = isMechanism(path) && !raw.numbered ? await mechanismNotice(p, path, r.text) : "";
    return `${r.revision}
${note}${text}`;
  }
  const session = w.session;
  if (!session)
    throw new Error("A session identity is required to edit records.");
  const draft = (op, revision, text = "") => archiveCall(p, { action: `draft-${op}`, session, file: storageName(name), revision, text });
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
    await receipt?.(p, `${DIR}/${name}`, r.text, null).catch(() => {});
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
  if (action === "apply") {
    next = await draft("read", revision);
  } else {
    if (!version || revision !== r.revision)
      throw new Error("Record changed. Read the whole record, review the changes and reapply only the edits still needed.");
    next = replacementText(r.text, raw);
  }
  const bad = recordProblem(name, next);
  if (bad)
    throw new Error(bad);
  const expected = action === "apply" && r.text === next && r.revision ? r.revision : revision;
  const written = await w.put({ [name]: { text: next, revision: expected } });
  const saved = written[name];
  if (!saved)
    throw new Error("Missing record after write.");
  await receipt?.(p, `${DIR}/${name}`, r.revision ? r.text : null, saved.text).catch(() => {});
  const result = `${name} ${saved.revision}`;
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
var labels = {
  session: "Session",
  doctrine: "Instructions",
  continuation: "Continue message",
  recent: "Recent shifts",
  remarks: "Document remarks",
  draft: "Working letter",
  estimate: "Letter estimate (latest completion)",
  missing: "Letter (missing)",
  framing: "Message framing",
  map: "Documentation and knowledge map",
  rules: "Project rules and framing",
  documentation: "Documentation",
  runbook: "Runbooks",
  experience: "Experience",
  mechanism: "Mechanisms",
  saved: "Saved letters",
  available: "On demand",
  file: "File",
  unavailable: "Unavailable"
};
function grouped(rows) {
  const groups = ["documentation", ...KNOWLEDGE_GROUPS];
  return groups.flatMap((kind) => {
    const children = rows.filter(({ path = "" }) => (path.startsWith(`${KNOWLEDGE}/`) ? knowledgeGroup(path.slice(KNOWLEDGE.length + 1)) : "documentation") === kind);
    return children.length ? [{ kind, children }] : [];
  });
}
async function measure(project, role, included, outside) {
  const texts = [];
  function collect(row) {
    if (row.text !== undefined)
      texts.push(row.text);
    row.children?.forEach(collect);
  }
  included.forEach(collect);
  outside.forEach(collect);
  let counts;
  if (project.store.archive) {
    const result = await archiveCall(project, { action: "count-tokens", texts }).catch(() => null);
    if (Array.isArray(result) && result.length === texts.length && result.every((n) => Number.isSafeInteger(n) && n >= 0))
      counts = result;
  }
  const totalOf = (rows) => rows.reduce((n, row) => n + row.tokens, 0);
  let next = 0;
  function render({ kind, path, text, children, target, remainder }) {
    const measured = text === undefined ? undefined : counts ? counts[next++] : Math.ceil(text.length / 4);
    const items = children?.map(render);
    const sum = items ? totalOf(items) : 0;
    if (items && remainder && measured !== undefined && measured > sum)
      items.push({ kind: remainder, tokens: measured - sum });
    return { kind, path, target, tokens: measured ?? sum, children: items };
  }
  const rows = included.map(render);
  return { role, method: counts ? "o200k_base" : "estimate", total: totalOf(rows), included: rows, outside: outside.map(render) };
}
async function contextSizes(project, { role = "main", details = true } = {}) {
  const files = await sessionFiles(project, { refresh: false, role });
  const worker = role === "worker" ? renderWorkerContext(files, project.settings.docs.dirs.length > 0) : null;
  const doctrine = worker?.observation.doctrine ?? sessionDoctrine(project.settings).doctrine;
  const session = worker?.text ?? [doctrine, renderSessionFiles(files)].filter(Boolean).join(`

`);
  const rows = [
    { kind: "doctrine", text: doctrine },
    ...files.map(({ path, text }) => ({ kind: "file", path, text: fileBlock(path, text) }))
  ];
  const included = [{ kind: "session", text: session, children: rows, remainder: "framing" }];
  const outside = [];
  const paths = project.settings.files;
  for (const { path, text } of files) {
    const target = path === paths.owner ? "decisions" : path === paths.shift || path === paths.glossary ? "record" : undefined;
    const file = rows.find((row) => row.path === path);
    if (!file)
      continue;
    if (target)
      file.target = target;
    if (path !== paths.shift)
      continue;
    const lines = text.split(`
`);
    const { start, end } = mapBounds(lines);
    if (end < 0)
      continue;
    const map = { kind: "map", text: lines.slice(start, end + 1).join(`
`) };
    file.children = [map];
    file.remainder = "rules";
    if (!details)
      continue;
    const hints = [], available = [];
    for (const [name, entry] of mapParts(text).entries) {
      const hint = { kind: "file", path: name, text: entry };
      hints.push(hint);
      if (name === LETTER)
        continue;
      if (name === BOARD || name === paths.glossary || name === paths.owner) {
        hint.target = name === paths.owner ? "decisions" : "record";
        continue;
      }
      const body = await readMapped(project, name, undefined, role).catch(() => null);
      if (body === null)
        available.push({ kind: "unavailable", path: name });
      else {
        hint.target = "document";
        const includedFile = rows.find((item) => item.path === name);
        if (includedFile)
          includedFile.target = "document";
        else
          available.push({ kind: "file", path: name, text: body, target: "document" });
      }
    }
    map.children = grouped(hints);
    map.remainder = "framing";
    if (available.length)
      outside.push({ kind: "available", children: grouped(available) });
  }
  if (role === "main") {
    const retained = await hasArchive(project) ? (await archiveCall(project, { action: "list", key: "sizes", letters: 3 })).reverse() : [];
    const latest = retained.filter((e) => e.state === "complete").sort((a, b) => (b.completion ?? 0) - (a.completion ?? 0))[0];
    const draft = project.actor ? await project.store.read(`${project.root}/${LETTER}`) : null;
    const saved = [];
    for (const e of retained.slice(0, 3)) {
      const letter = e.files?.[NAMES.letter];
      if (letter !== undefined)
        saved.push({ kind: "file", path: e.id, text: letter, target: "letter" });
    }
    if (saved.length)
      outside.push({ kind: "saved", children: saved });
    const back = await handBack(project, NEXT_SAVED, project.actor);
    const letter = draft ?? latest?.files?.[NAMES.letter] ?? "";
    const children = [];
    if (back.work)
      children.push({ kind: "file", path: BOARD, text: back.work.board, target: "record" });
    const recent = { kind: "recent", text: renderRecent(back.recent) };
    if (details && back.recent.entries.length) {
      recent.children = back.recent.entries.map((entry) => ({
        kind: "file",
        path: entry.name,
        text: renderHistoryEntry(entry),
        target: "history"
      }));
      recent.remainder = "framing";
    }
    children.push(recent);
    if (back.remarks)
      children.push({ kind: "remarks", text: back.remarks });
    if (draft === null && letter && latest)
      children.push({ kind: "estimate", text: letter.trim(), path: latest.id, target: "letter" });
    else
      children.push({ kind: draft !== null ? "draft" : "missing", text: letter.trim() });
    included.push({ kind: "continuation", text: continuePrompt(letter, back), children, remainder: "framing" });
  }
  return measure(project, role, included, outside);
}
async function sizeReport(project, options = {}) {
  if (!project.settings.enabled)
    return "Shift is disabled in this project.";
  const report = await contextSizes(project, { ...options, details: options.details ?? false });
  const row = (label, n) => `${String(n).padStart(7)}  ${label.replace(/[\r\n]/g, " ")}`;
  const lines = [
    report.method === "estimate" ? "Estimated text tokens (4 characters per token)." : "Text tokens (o200k_base).",
    row(report.role === "main" ? "Session + continue" : "Worker session", report.total)
  ];
  function list(rows, indent = "") {
    for (const item of rows) {
      lines.push(row(indent + (item.kind === "estimate" ? labels.estimate : item.path ?? labels[item.kind]) + (item.kind === "unavailable" ? " (unavailable)" : ""), item.tokens));
      if (item.children)
        list(item.children, `${indent}  `);
    }
  }
  list(report.included);
  if (report.outside.length) {
    lines.push("Outside total:");
    list(report.outside);
  }
  return lines.join(`
`);
}

// adapters/npm/core/tools.ts
var WORKER_TOOLS = new Set([READ_TOOL, OUTLINE_TOOL, MENTIONS_TOOL]);
function mayUseShiftTool(name, role) {
  return role === "main" || role === "worker" && WORKER_TOOLS.has(name);
}
async function readOne(project, call, raw) {
  const path = parsePath(raw, "path");
  if (!path)
    throw Error("Provide a knowledge or document path from the map.");
  if (raw.section !== undefined && (typeof raw.section !== "string" || !raw.section.trim()))
    throw Error("Name a section heading.");
  let result;
  const resolved = readingPath(path, project.settings.docs.dirs, project.settings.docs.maxDepth);
  if (isMechanism(resolved)) {
    const text = await readMapped(project, path, undefined, !call.subagent && call.role === "main" ? "main" : "worker");
    if (raw.numbered)
      result = numberedText(text, raw.section);
    else {
      const section = raw.section === undefined ? undefined : sectionRange(text, raw.section);
      result = await mechanismNotice(project, resolved, text) + (section ? text.split(`
`).slice(section.first, section.after).join(`
`).trimEnd() : text);
    }
  } else if (raw.numbered === true) {
    if (call.subagent || call.role !== undefined && call.role !== "main") {
      const source = await readMapped(project, path, undefined, "worker");
      result = numberedText(source, raw.section);
    } else {
      const saved = await documentVersion(project, path);
      result = `${saved.revision}
${numberedText(saved.text, raw.section)}`;
    }
  } else
    result = await readMapped(project, path, raw.section, !call.subagent && call.role === "main" ? "main" : "worker");
  return { path: resolved, text: result, ...raw.section === undefined ? {} : { heading: raw.section } };
}
var ROWS = [
  {
    name: START_TOOL,
    writes: true,
    run: async (raw, call) => {
      if (raw.language !== undefined && raw.language !== "ru" && raw.language !== "en")
        return { deny: "Expected language ru or en." };
      const started = await startProject(await call.project(), raw.language);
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
      const guide = guideFor(section, project.settings.docs.dirs.length > 0, project.settings.files);
      const showPlacement = !section || section === "knowledge" || section === "records";
      const prefix = showPlacement ? `${knowledgePlacement(project.settings.knowledge, project.settings.files.owner)}

` : "";
      return { result: prefix + guide.trimEnd() };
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
          if (raw.action === "take" && (await call.loop.read()).pending)
            return { deny: "A shift is already pending here." };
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
        return stale ? { deny: stale } : { result: await editRecord(project, raw, call.receipt) };
      } catch (error) {
        return { deny: String(error) };
      }
    }
  },
  {
    name: READ_TOOL,
    run: async (raw, call) => {
      try {
        const project = await call.project();
        const requests = readBatch(raw, "path");
        const blocks = [];
        for (const request of requests ?? [raw])
          blocks.push(await readOne(project, call, request));
        if (call.host)
          for (const block of blocks) {
            await observeContext(project, call.host, call.subagent ? call.childSession : project.actor, "shift-read", {
              kind: "read",
              role: call.role === "worker" || call.subagent ? "worker" : "main",
              ...block
            });
          }
        return { result: requests ? blocks.map((block) => `${block.path}
${block.text}`).join(`

`) : blocks[0]?.text ?? "" };
      } catch (error) {
        return { deny: String(error) };
      }
    }
  },
  { name: STATUS_TOOL, run: async (_raw, call) => ({ result: await call.status() }) },
  {
    name: SIZES_TOOL,
    run: async (raw, call) => {
      if (raw.role !== undefined && raw.role !== "main" && raw.role !== "worker")
        return { deny: "Choose main or worker." };
      return { result: await sizeReport(await call.project(), { role: raw.role, details: raw.details === true }) };
    }
  },
  {
    name: SETUP_TOOL,
    writes: true,
    run: async (raw, call) => {
      const project = await call.project();
      if (raw.section === undefined)
        return { result: await setupReport(project, await call.loaded()) };
      if (raw.section === "migration")
        return { result: await migrationReport(project) };
      if (raw.section === "tasks" || raw.section === "sbd")
        return { result: await tasksView(project) };
      if (raw.section === "runtime")
        return { result: "LMDB archive" };
      return { deny: "Expected section migration, runtime or tasks." };
    }
  },
  {
    name: OUTLINE_TOOL,
    docs: true,
    run: async (raw, call) => {
      const path = parsePath(raw, "path");
      if (path === null)
        return { deny: "path is the document, from the project's root." };
      try {
        return { result: await docOutline(await call.project(), path, call.role !== "main") };
      } catch (error) {
        return { deny: String(error) };
      }
    }
  },
  {
    name: MENTIONS_TOOL,
    docs: true,
    run: async (raw, call) => {
      const files = raw.files;
      if (files !== undefined) {
        if (raw.file !== undefined || !Array.isArray(files) || !files.length || files.some((file) => typeof file !== "string" || !file.trim()))
          return { deny: "Pass files as a nonempty array of paths, or file alone for one path." };
        return {
          result: await docsMentioning(await call.project(), files.map((file) => file.trim()), call.role !== "main")
        };
      }
      const file = parsePath(raw, "file");
      if (!file)
        return { deny: "Pass the changed paths in files or one path in file." };
      return { result: await docsMentioning(await call.project(), file, call.role !== "main") };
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
    doctrine: atPlaces(doctrine(names, settings.knowledge), settings.files),
    doctrineBody: atPlaces(doctrineBody(names, settings.knowledge), settings.files)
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
  const doctrineChars = sessionDoctrine(settings).doctrine.length;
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
    "## Migration",
    "",
    await migrationReport(project, false),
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
    return `No board yet: create ${BOARD} using ${GUIDE_TOOL}(section="board") before the first shift.`;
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
async function migrationReport(project, focused = true) {
  if (!project.started || !project.settings.enabled)
    return "Shift is not active here.";
  if (project.problem)
    return "Resolve the settings error before migration. See shift_setup.";
  const stale = await staleLayout(project);
  if (stale)
    return stale;
  try {
    const rows = await migrationInventory(project);
    if (focused) {
      rows.push(await migrationChecks(project, rows));
      const docs = await docsReport(project, "migration");
      if (docs)
        rows.push(docs);
    }
    rows.push('For upgrade steps use shift_guide(section="migration").');
    return rows.join(`
`);
  } catch {
    return "Migration check incomplete. Check archive and file access. Preserve all sources.";
  }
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
  realPath: (path) => realpath(path).then((value) => value.replaceAll("\\", "/"), () => null),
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

// workspace/settings.ts
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join as join2 } from "node:path";

// node_modules/smol-toml/dist/error.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
function getLineColFromPtr(string, ptr) {
  let lines = string.slice(0, ptr).split(/\r?\n/);
  return [lines.length, lines.pop().length + 1];
}
function makeCodeBlock(string, line, column) {
  let lines = string.split(/\r?\n/);
  let codeblock = "";
  let numberLen = (Math.log10(line + 1) | 0) + 1;
  for (let i = line - 1;i <= line + 1; i++) {
    let l = lines[i - 1];
    if (!l)
      continue;
    codeblock += i.toString().padEnd(numberLen, " ");
    codeblock += ":  ";
    codeblock += l;
    codeblock += `
`;
    if (i === line) {
      codeblock += " ".repeat(numberLen + column + 2);
      codeblock += `^
`;
    }
  }
  return codeblock;
}

class TomlError extends Error {
  line;
  column;
  codeblock;
  constructor(message, options) {
    const [line, column] = getLineColFromPtr(options.toml, options.ptr);
    const codeblock = makeCodeBlock(options.toml, line, column);
    super(`Invalid TOML document: ${message}

${codeblock}`, options);
    this.line = line;
    this.column = column;
    this.codeblock = codeblock;
  }
  static x(message, ctx, ptr) {
    throw new TomlError(message, { toml: ctx.s, ptr: ptr ?? ctx.p });
  }
}

// node_modules/smol-toml/dist/primitive.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
function parseString(ctx) {
  let startPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p++);
  let first = c;
  let isLiteral = c === 39;
  let isMultiline = c === ctx.s.charCodeAt(ctx.p) && c === ctx.s.charCodeAt(ctx.p + 1);
  if (isMultiline) {
    if ((c = ctx.s.charCodeAt(ctx.p += 2)) === 10)
      ctx.p++;
    else if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)
      ctx.p += 2;
  }
  let parsed = "";
  let sliceStart = ctx.p;
  let state = 0;
  for (;ctx.p < ctx.s.length; ctx.p++) {
    c = ctx.s.charCodeAt(ctx.p);
    if (isMultiline && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)) {
      state = state && 3;
    } else if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in strings", ctx);
    } else if ((!state || state === 3) && c === first && (!isMultiline || ctx.s.charCodeAt(ctx.p + 1) === first && ctx.s.charCodeAt(ctx.p + 2) === first)) {
      if (isMultiline) {
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
      }
      if (!state) {
        let s = ctx.s.slice(sliceStart, ctx.p);
        parsed = parsed ? parsed + s : s;
      }
      ctx.p += isMultiline ? 3 : 1;
      return parsed;
    } else if (!state) {
      if (!isLiteral && c === 92) {
        parsed += ctx.s.slice(sliceStart, sliceStart = ctx.p);
        state = 1;
      }
    } else if (state === 1) {
      if (c === 120 || c === 117 || c === 85) {
        let errPtr = ctx.p++ - 1;
        let value = 0;
        let len = c === 120 ? 2 : c === 117 ? 4 : 8;
        for (let j = 0;j < len; j++, ctx.p++) {
          let hex = ctx.s.charCodeAt(ctx.p);
          let digit = hex >= 48 && hex <= 57 ? hex - 48 : hex >= 65 && hex <= 70 ? hex - 65 + 10 : hex >= 97 && hex <= 102 ? hex - 97 + 10 : -1;
          if (digit < 0)
            TomlError.x("invalid non-hex character in unicode escape", ctx);
          value = value << 4 | digit;
        }
        if (value < 0 || value > 1114111 || value >= 55296 && value <= 57343) {
          TomlError.x("invalid unicode escape", ctx, errPtr);
        }
        parsed += String.fromCodePoint(value);
        sliceStart = ctx.p--;
        state = 0;
      } else if (isMultiline && (c === 32 || c === 9)) {
        state = 2;
      } else {
        if (c === 98)
          parsed += "\b";
        else if (c === 116)
          parsed += "\t";
        else if (c === 110)
          parsed += `
`;
        else if (c === 102)
          parsed += "\f";
        else if (c === 114)
          parsed += "\r";
        else if (c === 101)
          parsed += "\x1B";
        else if (c === 34)
          parsed += '"';
        else if (c === 92)
          parsed += "\\";
        else
          TomlError.x("unrecognised escape sequence", ctx);
        sliceStart = ctx.p + 1;
        state = 0;
      }
    } else if (c !== 32 && c !== 9) {
      if (state === 2)
        TomlError.x("invalid escape: only line-ending whitespace may be escaped", ctx, sliceStart);
      state = !isLiteral && c === 92 ? 1 : 0;
      sliceStart = ctx.p;
    }
  }
  TomlError.x("unfinished string", ctx, startPtr);
}

// node_modules/smol-toml/dist/date.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
var DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})?[Tt ]?(?:(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|z|[-+]\d{2}:\d{2})?$/i;

class TomlDate extends Date {
  #hasDate = false;
  #hasTime = false;
  #offset = null;
  constructor(date, fasttype, unsafeDelim) {
    let hasDate = true;
    let hasTime = true;
    let offset = "Z";
    let c;
    if (typeof date === "string") {
      if (fasttype)
        prep: {
          if (fasttype < 3) {
            if (+date.slice(11, 13) > 23) {
              date = "";
              break prep;
            }
            if (fasttype === 2) {
              offset = null;
              date += "Z";
            } else if ((c = date.charCodeAt(date.length - 1)) !== 90 && c !== 122) {
              offset = date.slice(date.length - 6);
            }
            if (unsafeDelim)
              date = date.slice(0, 10) + "T" + date.slice(11);
          } else if (fasttype === 4) {
            date = +date.slice(0, 2) > 23 ? "" : `0000-01-01T${date}Z`;
          }
          hasDate = fasttype !== 4;
          hasTime = fasttype !== 3;
        }
      else {
        let match = date.match(DATE_TIME_RE);
        if (match) {
          if (!match[1]) {
            hasDate = false;
            date = `0000-01-01T${date}`;
          }
          hasTime = !!match[2];
          hasTime && date[10] === " " && (date = date.replace(" ", "T"));
          if (match[2] && +match[2] > 23) {
            date = "";
          } else {
            offset = match[3] || null;
            if (!offset && hasTime)
              date += "Z";
          }
        } else {
          date = "";
        }
      }
    }
    super(date);
    if (!isNaN(this.getTime())) {
      this.#hasDate = hasDate;
      this.#hasTime = hasTime;
      this.#offset = offset;
    }
  }
  isDateTime() {
    return this.#hasDate && this.#hasTime;
  }
  isLocal() {
    return !this.#hasDate || !this.#hasTime || !this.#offset;
  }
  isDate() {
    return this.#hasDate && !this.#hasTime;
  }
  isTime() {
    return this.#hasTime && !this.#hasDate;
  }
  isValid() {
    return this.#hasDate || this.#hasTime;
  }
  toISOString() {
    let iso = super.toISOString();
    if (this.isDate())
      return iso.slice(0, 10);
    if (this.isTime())
      return iso.slice(11, 23);
    if (this.#offset === null)
      return iso.slice(0, -1);
    if (this.#offset === "Z" || this.#offset === "z")
      return iso;
    let offset = +this.#offset.slice(1, 3) * 60 + +this.#offset.slice(4, 6);
    offset = this.#offset[0] === "-" ? offset : -offset;
    let offsetDate = new Date(this.getTime() - offset * 60000);
    return offsetDate.toISOString().slice(0, -1) + this.#offset;
  }
  static wrapAsOffsetDateTime(jsDate, offset = "Z") {
    let date = new TomlDate(jsDate);
    date.#offset = offset;
    return date;
  }
  static wrapAsLocalDateTime(jsDate) {
    let date = new TomlDate(jsDate);
    date.#offset = null;
    return date;
  }
  static wrapAsLocalDate(jsDate) {
    let date = new TomlDate(jsDate);
    date.#hasTime = false;
    date.#offset = null;
    return date;
  }
  static wrapAsLocalTime(jsDate) {
    let date = new TomlDate(jsDate);
    date.#hasDate = false;
    date.#offset = null;
    return date;
  }
}

// node_modules/smol-toml/dist/extract.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
function isDigit(char, base = 10) {
  return base === 16 ? char > 47 && char < 58 || char > 64 && char < 71 || char > 96 && char < 103 : char > 47 && char < 48 + base;
}
function isEndOfValue(char, delim) {
  return char === 32 || char === 9 || char === 10 || char === 13 || delim && (char === delim || char === 44) || char === 35;
}
function extractValue(ctx, end) {
  let errPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p);
  if (c === 91 || c === 123) {
    ctx.d-- || TomlError.x("document contains excessively nested structures. aborting.", ctx);
    let value = c === 91 ? parseArray(ctx) : parseInlineTable(ctx);
    ctx.d++;
    return value;
  }
  if (c === 34 || c === 39) {
    return parseString(ctx);
  }
  if (c === 116) {
    if (ctx.s.charCodeAt(++ctx.p) !== 114 || ctx.s.charCodeAt(++ctx.p) !== 117 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, true;
  }
  if (c === 102) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 108 || ctx.s.charCodeAt(++ctx.p) !== 115 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, false;
  }
  if (c === 43 || c === 45) {
    return parseNumber(ctx, ctx.p, ctx.s.charCodeAt(++ctx.p), 44 - c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 4) === 45 && ctx.s.charCodeAt(ctx.p + 7) === 45) {
    return parseDate(ctx, c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 2) === 58) {
    return parseTime(ctx, c, end);
  }
  return parseNumber(ctx, ctx.p, c, 0, end);
}
function parseNumber(ctx, startPtr, startChr, sign, endChr) {
  let c = startChr;
  let state = 0;
  let hasUnderscores = false;
  if (c === 105) {
    if (ctx.s.charCodeAt(++ctx.p) !== 110 || ctx.s.charCodeAt(++ctx.p) !== 102)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, (sign || 1) / 0;
  }
  if (c === 110) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 110)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, NaN;
  }
  if (c === 48) {
    if (++ctx.p >= ctx.s.length || isEndOfValue(c = ctx.s.charCodeAt(ctx.p), endChr))
      return ctx.bi === true ? 0n : 0;
    if (!sign) {
      if (c === 120)
        return parseIntegerBaseN(ctx, startPtr, 16, endChr);
      else if (c === 98)
        return parseIntegerBaseN(ctx, startPtr, 2, endChr);
      else if (c === 111)
        return parseIntegerBaseN(ctx, startPtr, 8, endChr);
    }
    if (c === 46)
      state = 2;
    else if (c === 101 || c === 69)
      state = 4;
    else
      TomlError.x("illegal leading zero", ctx, startPtr);
  } else if (!isDigit(c))
    TomlError.x("invalid value", ctx, startPtr);
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (!state)
      state = 1;
    if (c === 95) {
      if (!(state & 1))
        TomlError.x("illegal underscore", ctx);
      state += 11;
      hasUnderscores = true;
    } else if (state === 1 && c === 46)
      state = 2;
    else if ((state === 1 || state === 3) && (c === 101 || c === 69))
      state = 4;
    else if (state === 4 && (c === 43 || c === 45)) {
      state = 6;
    } else if (!isDigit(c))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (state > 9)
      state -= 11;
    else if (!(state & 1))
      state++;
  }
  if (!state) {
    let val = (startChr - 48) * (sign || 1);
    return ctx.bi === true ? BigInt(val) : val;
  }
  if (!(state & 1))
    TomlError.x("unfinished numeric value", ctx, startPtr);
  let str = ctx.s.slice(startPtr, ctx.p);
  if (hasUnderscores)
    str = str.replaceAll("_", "");
  return state > 1 ? parseFloat(str) : parseInteger(ctx, str, 10, startPtr);
}
function parseIntegerBaseN(ctx, startPtr, base, endChr) {
  let c, underscore = 1;
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (c === 95) {
      if (underscore & 1)
        TomlError.x("illegal underscore", ctx);
      underscore = 3;
    } else if (!isDigit(c, base))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (underscore & 1)
      underscore--;
  }
  if (underscore & 1)
    TomlError.x("unfinished numeric value", ctx);
  let str = ctx.s.slice(startPtr + 2, ctx.p);
  if (underscore)
    str = str.replaceAll("_", "");
  return parseInteger(ctx, str, base, startPtr);
}
function parseInteger(ctx, str, base, startPtr) {
  if (ctx.bi !== true)
    int: {
      let val = parseInt(str, base);
      if (!Number.isSafeInteger(val)) {
        if (ctx.bi)
          break int;
        TomlError.x("integer value cannot be represented losslessly", ctx, startPtr);
      }
      return val;
    }
  return base === 10 ? BigInt(str) : BigInt((base === 2 ? "0b" : base === 8 ? "0o" : "0x") + str);
}
function parseDate(ctx, c, endChr) {
  let startPtr = ctx.p++, unsafeSeparator;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++))) {
    return parseNumber(ctx, ctx.p = startPtr, c, 0, endChr);
  }
  ctx.p += 5;
  if (!isDigit(ctx.s.charCodeAt(ctx.p++)))
    TomlError.x("invalid date-time: date part is malformed", ctx, startPtr);
  if (ctx.p >= ctx.s.length || ((c = ctx.s.charCodeAt(ctx.p)) !== 32 || (unsafeSeparator = true, !isDigit(ctx.s.charCodeAt(ctx.p + 1)))) && c !== 84 && c !== 116) {
    let t = ctx.s.slice(startPtr, ctx.p);
    return readDate(ctx, t, 3, false, startPtr);
  }
  if (ctx.s.charCodeAt(ctx.p += 3) !== 58)
    TomlError.x("invalid date-time: time part is malformed", ctx, startPtr);
  if (ctx.s.charCodeAt(ctx.p += 3) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  if (c = ctx.s.charCodeAt(ctx.p)) {
    if (c === 90 || c === 122) {
      let t = ctx.s.slice(startPtr, ++ctx.p);
      return readDate(ctx, t, 1, unsafeSeparator, startPtr, "[+00:00]");
    }
    if (c === 43 || c === 45) {
      let t = ctx.s.slice(startPtr, ctx.p += 6);
      return readDate(ctx, t, 1, unsafeSeparator, startPtr, !ctx.ld && "[" + ctx.s.slice(ctx.p - 6, ctx.p) + "]");
    }
  }
  let t = ctx.s.slice(startPtr, ctx.p);
  return readDate(ctx, t, 2, unsafeSeparator, startPtr);
}
function parseTime(ctx, c, endChr) {
  let start = ctx.p;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(++ctx.p))) {
    return parseNumber(ctx, --ctx.p, c, 0, endChr);
  }
  if (ctx.s.charCodeAt(ctx.p += 4) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  let t = ctx.s.slice(start, ctx.p);
  return readDate(ctx, t, 4, false, start);
}
function readDate(ctx, str, type, unsafeDelim, errPtr, temporalSuffix) {
  if (ctx.ld) {
    let date = new TomlDate(str, type, unsafeDelim);
    if (!date.isValid())
      TomlError.x("invalid date", ctx, errPtr);
    return date;
  }
  try {
    if (temporalSuffix)
      str += temporalSuffix;
    switch (type) {
      case 1:
        return Temporal.ZonedDateTime.from(str);
      case 2:
        return Temporal.PlainDateTime.from(str);
      case 3:
        return Temporal.PlainDate.from(str);
      case 4:
        return Temporal.PlainTime.from(str);
    }
  } catch (e) {
    TomlError.x(e instanceof Error ? e.message : "" + e, ctx, errPtr);
  }
}

// node_modules/smol-toml/dist/util.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
function skipComment(ctx) {
  for (;ctx.p < ctx.s.length; ctx.p++) {
    let c = ctx.s.charCodeAt(ctx.p);
    if (c === 10)
      break;
    if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10) {
      ctx.p++;
      break;
    }
    if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in comments", ctx);
    }
  }
}
function skipVoid(ctx, banNewLines, banComments) {
  let c;
  while (ctx.p < ctx.s.length) {
    while (ctx.p < ctx.s.length && ((c = ctx.s.charCodeAt(ctx.p)) === 32 || c === 9 || !banNewLines && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)))
      ctx.p++;
    if (banComments || c !== 35)
      break;
    skipComment(ctx);
  }
}

// node_modules/smol-toml/dist/struct.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
function parseKey(ctx, end = 61) {
  let startPtr;
  let state = 0;
  let parsed = [];
  let sliceStart;
  let c = ctx.s.charCodeAt(startPtr = ctx.p);
  do {
    if (c === end) {
      if (!state)
        TomlError.x("unexpected end of key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      return ctx.p++, parsed;
    } else if (c === 46) {
      if (!state)
        TomlError.x("illegal empty bare key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      state = 0;
    } else if (!state && (c === 34 || c === 39)) {
      if (c === ctx.s.charCodeAt(ctx.p + 1) && c === ctx.s.charCodeAt(ctx.p + 2))
        TomlError.x("illegal quoted key: multiline strings are not allowed", ctx);
      parsed.push(parseString(ctx));
      state = 2;
      ctx.p--;
    } else if (c === 32 || c === 9) {
      if (state === 1) {
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
        state = 2;
      }
    } else if (state === 2 || c < 48 && c !== 45 || c > 57 && c < 65 || c > 90 && c < 97 && c !== 95 || c > 122) {
      TomlError.x("illegal character in key", ctx);
    } else if (!state) {
      state = 1;
      sliceStart = ctx.p;
    }
  } while (c = ctx.s.charCodeAt(++ctx.p));
  TomlError.x("incomplete key-value: cannot find end of key", ctx, startPtr);
}
function parseInlineTable(ctx) {
  let startPtr = ctx.p++;
  let res = Object.create(null);
  let seen = new Set;
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 125) {
      ctx.p++;
      return res;
    }
    let k;
    let t = res;
    let hasOwn = false;
    let errPtr = ctx.p;
    let key = parseKey(ctx);
    for (let i = 0;i < key.length; i++) {
      if (i)
        t = hasOwn ? t[k] : t[k] = Object.create(null);
      k = key[i];
      if ((hasOwn = Object.hasOwn(t, k)) && (typeof t[k] !== "object" || seen.has(t[k]))) {
        TomlError.x("trying to redefine an already defined value", ctx, errPtr);
      }
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor")) {
        t = ctx.uk !== 1 && TomlError.x("document contains an unsafe property", ctx, errPtr);
        break;
      }
      if (!hasOwn && unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
      }
    }
    if (hasOwn) {
      TomlError.x("trying to redefine an already defined value", ctx, errPtr);
    }
    skipVoid(ctx, true, true);
    let value = extractValue(ctx, 125);
    if (t && typeof (t[k] = value) === "object")
      seen.add(value);
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 125) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished table", ctx, startPtr);
}
function parseArray(ctx) {
  let startPtr = ctx.p++;
  let res = [];
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 93) {
      ctx.p++;
      return res;
    }
    res.push(extractValue(ctx, 93));
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 93) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished array", ctx, startPtr);
}

// node_modules/smol-toml/dist/parse.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
function peekTable(ctx, key, table, meta, type) {
  let t = table;
  let m = meta;
  let k;
  let hasOwn = false;
  let state;
  for (let i = 0;i < key.length; i++) {
    if (i) {
      t = hasOwn ? t[k] : t[k] = Object.create(null);
      m = (state = m[k]).c;
      if (type === 0 && (state.t === 1 || state.t === 2)) {
        return null;
      }
      if (state.t === 2) {
        let l = t.length - 1;
        t = t[l];
        m = m[l].c;
      }
    }
    k = key[i];
    if ((hasOwn = Object.hasOwn(t, k)) && m[k]?.t === 0 && m[k]?.d) {
      return null;
    }
    if (!hasOwn) {
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor"))
        return false;
      if (unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
        Object.defineProperty(m, k, { enumerable: true, configurable: true, writable: true });
      }
      m[k] = {
        t: i < key.length - 1 && type === 2 ? 3 : type,
        d: false,
        i: 0,
        c: Object.create(null)
      };
    }
  }
  state = m[k];
  if (state.t !== type && !(type === 1 && state.t === 3)) {
    return null;
  }
  if (type === 2) {
    if (!state.d) {
      state.d = true;
      t[k] = [];
    }
    t[k].push(t = Object.create(null));
    state.c[state.i++] = state = { t: 1, d: false, i: 0, c: Object.create(null) };
  }
  if (state.d) {
    return null;
  }
  state.d = true;
  if (type === 1) {
    t = hasOwn ? t[k] : t[k] = Object.create(null);
  } else if (type === 0 && hasOwn) {
    return null;
  }
  return [k, t, state.c];
}
function validateTablePeek(ctx, peek, ptr) {
  if (peek === null || ctx.uk === 2)
    TomlError.x(peek === null ? "trying to redefine an already defined table or value" : "document contains an unsafe property", ctx, ptr);
}
function parse(toml, options = {}) {
  let ctx = {
    s: toml,
    p: 0,
    d: options.maxDepth ?? 1000,
    bi: options.integersAsBigInt ?? false,
    ld: options.useLegacyDate ?? true,
    uk: options.unsafeKeyBehaviour === "throw" ? 2 : options.unsafeKeyBehaviour === "drop" ? 1 : 0
  };
  let res = Object.create(null);
  let meta = Object.create(null);
  let tmp;
  let skipping = false;
  let tbl = res;
  let m = meta;
  if (toml.charCodeAt(0) === 65279)
    ctx.p++;
  skipVoid(ctx);
  while (ctx.p < toml.length) {
    if (toml.charCodeAt(ctx.p) === 91) {
      let isTableArray = toml.charCodeAt(++ctx.p) === 91;
      tmp = ctx.p += +isTableArray;
      skipping = false;
      let k = parseKey(ctx, 93);
      if (isTableArray) {
        if (toml.charCodeAt(ctx.p) !== 93) {
          TomlError.x("expected end of table array declaration", ctx);
        }
        ctx.p++;
      }
      let p = peekTable(ctx, k, res, meta, isTableArray ? 2 : 1);
      if (!p) {
        validateTablePeek(ctx, p, tmp);
        skipping = true;
      } else {
        m = p[2];
        tbl = p[1];
      }
    } else {
      tmp = ctx.p;
      let k = parseKey(ctx);
      let p = peekTable(ctx, k, tbl, m, 0);
      if (!p && !skipping)
        validateTablePeek(ctx, p, tmp);
      skipVoid(ctx, true, true);
      let v = extractValue(ctx, undefined);
      if (p && !skipping)
        p[1][p[0]] = v;
    }
    skipVoid(ctx, true);
    if (ctx.p < toml.length && (tmp = toml.charCodeAt(ctx.p)) !== 10 && (tmp !== 13 || toml.charCodeAt(ctx.p + 1) !== 10)) {
      TomlError.x("each key-value declaration must be followed by an end-of-line", ctx);
    }
    skipVoid(ctx);
  }
  return res;
}

// node_modules/smol-toml/dist/stringify.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
var HAS_WELLFORMED = !!"".isWellFormed;

// node_modules/smol-toml/dist/index.js
/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

// node_modules/zod/v4/core/util.js
function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array, separator = "|") {
  return array.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}

class Cached {
  constructor(getter) {
    this._getter = getter;
    this._value = undefined;
  }
  get value() {
    const getter = this._getter;
    if (getter !== undefined) {
      this._value = getter();
      this._getter = undefined;
    }
    return this._value;
  }
}
function cached(getter) {
  return new Cached(getter);
}
function nullish(input) {
  return input === null || input === undefined;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const ratio = val / step;
  const roundedRatio = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function rawShape(def) {
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
  return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key, getter) {
  Object.defineProperty(target, key, {
    get() {
      const value = getter();
      assignProp(this, key, value);
      return value;
    },
    enumerable: true,
    configurable: true
  });
}
function putProp(target, key, value) {
  if (key in target)
    assignProp(target, key, value);
  else
    target[key] = value;
}
function mirrorShape(target, source, keys, wrap) {
  const raw = sourceShape(source);
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc.enumerable)
      continue;
    if (desc.get) {
      deferProp(target, key, () => {
        const value = source._zod.def.shape[key];
        return wrap ? wrap(value, key) : value;
      });
    } else
      putProp(target, key, wrap ? wrap(desc.value, key) : desc.value);
  }
}
function mirrorProps(target, source) {
  for (const key of Reflect.ownKeys(source)) {
    const desc = Object.getOwnPropertyDescriptor(source, key);
    if (!desc.enumerable)
      continue;
    if (desc.get)
      deferProp(target, key, () => source[key]);
    else
      putProp(target, key, desc.value);
  }
}
function mergeDefs(...defs) {
  const mergedDescriptors = {};
  for (const def of defs) {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    Object.assign(mergedDescriptors, descriptors);
  }
  return Object.defineProperties({}, mergedDescriptors);
}
function esc(str) {
  return JSON.stringify(str);
}
function slugify(input) {
  return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = /* @__PURE__ */ cached(() => {
  if (globalConfig.jitless) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === undefined)
    return true;
  if (typeof ctor !== "function")
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function shallowClone(o) {
  if (isPlainObject(o))
    return { ...o };
  if (Array.isArray(o))
    return [...o];
  if (o instanceof Map)
    return new Map(o);
  if (o instanceof Set)
    return new Set(o);
  return o;
}
var propertyKeyTypes = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== undefined) {
    if (params?.error !== undefined)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin !== undefined && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = /* @__PURE__ */ (() => ({
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-340282346638528860000000000000000000000, 340282346638528860000000000000000000000],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const newShape = {};
  mirrorShape(newShape, schema, maskedKeys(schema, mask));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function maskedKeys(schema, mask) {
  const raw = sourceShape(schema);
  const keys = [];
  for (const key of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable) {
      throw new Error(`Unrecognized key: "${String(key)}"`);
    }
    if (mask[key])
      keys.push(key);
  }
  return keys;
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const omitted = new Set(maskedKeys(schema, mask));
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key) => !omitted.has(key)));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = sourceShape(schema);
    for (const key of Reflect.ownKeys(shape)) {
      if (Object.getOwnPropertyDescriptor(existingShape, key) !== undefined) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
  mirrorProps(newShape, shape);
  return newShape;
}
function safeExtend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
  if (!b?._zod?.def) {
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  }
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const newShape = {};
  mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
  mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
  const def = mergeDefs(a._zod.def, {
    shape: newShape,
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class, schema, mask, name = "partial") {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
  }
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class && ((value, key) => selected && !selected.has(key) ? value : new Class({ type: "optional", innerType: value })));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape, checks: [] }));
}
function required(Class, schema, mask) {
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key) => selected && !selected.has(key) ? value : new Class({ type: "nonoptional", innerType: value }));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true) {
      return true;
    }
  }
  return false;
}
function explicitlyAborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue === false) {
      return true;
    }
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a;
    (_a = iss).path ?? (_a.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
  const caps = [];
  for (const ch of defChecks ?? []) {
    const d = ch._zod.def;
    if (!/_(length|size)$|_equals$/.test(d.check))
      break;
    const max = d.maximum ?? d.length ?? d.size;
    if (max >= 0)
      caps.push([max, ch]);
  }
  return caps;
}
function attachSchema(issues, start, inst) {
  var _a;
  for (let i = start;i < issues.length; i++) {
    (_a = issues[i]).schema ?? (_a.schema = inst);
  }
}
function finalizeIssue(iss, ctx, config) {
  var _a;
  const traits = iss.inst?._zod?.traits;
  if (traits?.has("$ZodType")) {
    if (traits.has("$ZodCheck"))
      (_a = iss).schema ?? (_a.schema = iss.inst);
    else
      iss.schema = iss.inst;
  }
  const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : undefined;
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
  const full = {};
  for (const k of Object.keys(iss)) {
    if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__")
      continue;
    full[k] = iss[k];
  }
  full.path ?? (full.path = []);
  full.message = message;
  if (ctx?.reportInput) {
    full.input = iss.input;
  }
  return full;
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
  const units = str.length;
  if (!highSurrogate.test(str))
    return units;
  let count = units;
  for (let i = 0;i < units - 1; i++) {
    if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
      count--;
      i++;
    }
  }
  return count;
}
function getLengthableOrigin(input) {
  if (Array.isArray(input))
    return "array";
  if (typeof input === "string")
    return "string";
  return "unknown";
}
function parsedType(data) {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "nan" : "number";
    }
    case "object": {
      if (data === null) {
        return "null";
      }
      if (Array.isArray(data)) {
        return "array";
      }
      const obj = data;
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
        return obj.constructor.name;
      }
    }
  }
  return t;
}
function issue(...args) {
  const [iss, input, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input,
      inst
    };
  }
  return { ...iss };
}
function members(proto, table) {
  for (const key in table) {
    const desc = Object.getOwnPropertyDescriptor(table, key);
    if (desc.get)
      Object.defineProperty(proto, key, { ...desc, enumerable: false });
    else
      defineBound(proto, key, desc.value);
  }
}
function own(inst, key, value, enumerable = true) {
  Object.defineProperty(inst, key, { configurable: true, writable: true, enumerable, value });
  return value;
}
function hide(inst, key, value) {
  return own(inst, key, value, false);
}
function derived(computes, table) {
  for (const key in computes) {
    const compute = computes[key];
    Object.defineProperty(table, key, {
      configurable: true,
      enumerable: true,
      get() {
        return own(this, key, compute(this));
      },
      set(value) {
        own(this, key, value);
      }
    });
  }
  return table;
}
function defineBound(proto, key, fn) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      return this == null ? fn : own(this, key, fn.bind(this));
    },
    set(value) {
      own(this, key, value);
    }
  });
}
function claim(inst, sentinel) {
  const proto = Object.getPrototypeOf(inst);
  return sentinel in proto ? undefined : proto;
}
var installing;
var broke = false;
var breaker = {
  configurable: true,
  get() {
    broke = true;
    return;
  }
};
function defineLazyInternal(inst, key, compute) {
  const proto = Object.getPrototypeOf(inst._zod);
  if (key in proto && installing !== inst._zod) {
    installing = undefined;
    return;
  }
  installing = inst._zod;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      Object.defineProperty(this, key, breaker);
      const outer = broke;
      broke = false;
      try {
        const value = compute(this);
        if (broke)
          delete this[key];
        else
          Object.defineProperty(this, key, { configurable: true, writable: true, value });
        broke = broke || outer;
        return value;
      } catch (err) {
        delete this[key];
        broke = broke || outer;
        throw err;
      }
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, value });
    }
  });
}
function installLazyProp(inst, key, make, enumerable) {
  const proto = claim(inst, key);
  if (!proto)
    return;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      const desc = { configurable: true, writable: true, enumerable, value: undefined };
      Object.defineProperty(this, key, desc);
      desc.value = make(this);
      Object.defineProperty(this, key, desc);
      return desc.value;
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, enumerable, value });
    }
  });
}
var CONSTANT_CATCH = "~constantCatch";
function constantCatch(value) {
  const fn = () => value;
  fn[CONSTANT_CATCH] = true;
  return fn;
}

// node_modules/zod/v4/core/core.js
var _a;
var _zodDesc = { value: undefined, enumerable: false };
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
  const E = _E;
  if (E) {
    const saved = E.stackTraceLimit;
    if (typeof saved === "number") {
      try {
        E.stackTraceLimit = 0;
      } catch {
        _E = null;
        return new Definition;
      }
      try {
        return new Definition;
      } finally {
        E.stackTraceLimit = saved;
      }
    }
  }
  return new Definition;
}
function $constructor(name, initializer, proto, params) {
  const zodProto = {};
  function Internals(def) {
    this.def = def;
    this.constr = _;
    this.traits = new Set;
  }
  Internals.prototype = zodProto;
  const protoMembers = proto;
  const initialized = protoMembers && new WeakSet;
  function init(inst, def) {
    if (!inst._zod) {
      _zodDesc.value = new Internals(def);
      try {
        Object.defineProperty(inst, "_zod", _zodDesc);
      } finally {
        _zodDesc.value = undefined;
      }
    } else if (inst._zod.traits.has(name)) {
      return;
    }
    inst._zod.traits.add(name);
    initializer(inst, def);
    if (initialized) {
      const own = Object.getPrototypeOf(inst);
      const ctorProto = inst._zod.constr.prototype;
      let up = own;
      while (up && up !== ctorProto)
        up = Object.getPrototypeOf(up);
      const target = up ?? own;
      if (!initialized.has(target)) {
        initialized.add(target);
        members(target, protoMembers);
      }
    }
    const proto = _.prototype;
    for (const k in proto) {
      if (!Object.prototype.hasOwnProperty.call(proto, k))
        continue;
      if (!(k in inst)) {
        inst[k] = proto[k].bind(inst);
      }
    }
  }
  const Parent = params?.Parent ?? Object;

  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name });
  function _(def) {
    const inst = params?.Parent ? newError(Definition) : this;
    init(inst, def);
    const deferred = inst._zod.deferred;
    if (deferred) {
      for (const fn of deferred) {
        fn();
      }
      inst._zod.deferred = undefined;
    }
    const pp = globalThis.__zod_globalConfig?.postProcessor;
    if (pp)
      pp(inst);
    return inst;
  }
  Object.defineProperty(_, "init", { value: init });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name);
    }
  });
  Object.defineProperty(_, "name", { value: name });
  return _;
}
class $ZodAsyncError extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
}

class $ZodEncodeError extends Error {
  constructor(name) {
    super(`Encountered unidirectional transform during encode: ${name}`);
    this.name = "ZodEncodeError";
  }
}
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}
// node_modules/zod/v4/core/errors.js
function _getMessage() {
  const internals = this._zod;
  internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
  return internals.message;
}
function _setMessage(value) {
  this._zod.message = value;
}
var _messageDesc = {
  get: _getMessage,
  set: _setMessage,
  enumerable: true,
  configurable: true
};
var _issuesDesc = { value: undefined, enumerable: false };
var _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  _issuesDesc.value = def;
  Object.defineProperty(inst, "issues", _issuesDesc);
  _issuesDesc.value = undefined;
  Object.defineProperty(inst, "message", _messageDesc);
  const proto = Object.getPrototypeOf(inst);
  if (!_installedToString.has(proto)) {
    _installedToString.add(proto);
    Object.defineProperty(proto, "toString", {
      configurable: true,
      enumerable: false,
      get() {
        const value = () => this.message;
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
      }
    });
  }
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, undefined, {
  Parent: Error
});
function node(obj, key, make) {
  if (!Object.prototype.hasOwnProperty.call(obj, key)) {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: make(), writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = make();
    }
  }
  return obj[key];
}
function flattenError(error, mapper = (issue) => issue.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error.issues) {
    if (sub.path.length > 0) {
      node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error, mapper = (issue) => issue.message) {
  const fieldErrors = { _errors: [] };
  const processError = (error, path = []) => {
    for (const issue of error.issues) {
      if (issue.code === "invalid_union" && issue.errors.length) {
        issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
      } else if (issue.code === "invalid_key") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else if (issue.code === "invalid_element") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else {
        const fullpath = [...path, ...issue.path];
        if (fullpath.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < fullpath.length) {
            const el = fullpath[i];
            const terminal = i === fullpath.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              Object.defineProperty(curr, el, {
                value: { _errors: [] },
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
            const node = curr[el];
            if (terminal) {
              node._errors.push(mapper(issue));
            }
            curr = node;
            i++;
          }
        }
      }
    }
  };
  processError(error);
  return fieldErrors;
}
function toDotPath(_path) {
  const segs = [];
  const path = _path.map((seg) => typeof seg === "object" ? seg.key : seg);
  for (const seg of path) {
    if (typeof seg === "number")
      segs.push(`[${seg}]`);
    else if (typeof seg === "symbol")
      segs.push(`[${JSON.stringify(String(seg))}]`);
    else if (/[^\w$]/.test(seg))
      segs.push(`[${JSON.stringify(seg)}]`);
    else {
      if (segs.length)
        segs.push(".");
      segs.push(seg);
    }
  }
  return segs.join("");
}
function prettifyError(error) {
  const lines = [];
  const issues = [...error.issues].sort((a, b) => (a.path ?? []).length - (b.path ?? []).length);
  for (const issue of issues) {
    lines.push(`✖ ${issue.message}`);
    if (issue.path?.length)
      lines.push(`  → at ${toDotPath(issue.path)}`);
  }
  return lines.join(`
`);
}

// node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
  return { callee: params?.callee ?? callee, Err: params?.Err };
}
var _parse = (_Err) => {
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
    const result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise) {
      throw new $ZodAsyncError;
    }
    if (result.issues.length) {
      const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, _params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _parseAsync = (_Err) => {
  const fn = async (schema, value, _ctx, params) => {
    const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
    let result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise)
      result = await result;
    if (result.issues.length) {
      const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
function failure(Err, issues, ctx) {
  let error;
  return {
    success: false,
    get error() {
      if (!error) {
        error = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
        issues = undefined;
        ctx = undefined;
      }
      return error;
    },
    set error(e) {
      error = e;
      issues = undefined;
      ctx = undefined;
    }
  };
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
var COMPILE_INVALID = /* @__PURE__ */ Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = /* @__PURE__ */ Symbol.for("zod.compile.fallback");
var validate = (schema, value, _ctx) => {
  const validator = schema._zod.bag.validator;
  if (validator !== undefined) {
    if (validator(value) !== COMPILE_INVALID)
      return true;
    if (validator.definite === true && _ctx === undefined)
      return false;
  }
  return validateFallback(schema, value, _ctx);
};
function validateFallback(schema, value, _ctx) {
  const ctx = _ctx ? { ..._ctx, async: false, abortEarly: true } : { async: false, abortEarly: true };
  const fallbackRun = schema._zod.bag.fallbackRun;
  let result;
  if (fallbackRun) {
    ctx[COMPILE_FALLBACK] = true;
    result = fallbackRun({ value, issues: [] }, ctx);
  } else {
    result = schema._zod.run({ value, issues: [] }, ctx);
  }
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length === 0;
}
var validateAsync = async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true, abortEarly: true } : { async: true, abortEarly: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length === 0;
};
var _encode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return parse(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    return parse(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _encodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return await parseAsync(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    return await parseAsync(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
  return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _safeParseAsync(_Err)(schema, value, _ctx);
};
// node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
  return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version) => {
  if (!version)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
function anchor(source) {
  return new RegExp(`^${source}$`);
}
var date = /* @__PURE__ */ anchor(dateSource);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const opts = ["Z"];
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const qualified = `${timeSource({ precision: args.precision, seconds: true })}(?:${opts.join("|")})`;
  const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var number = /^-?\d+(?:\.\d+)?$/;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// node_modules/zod/v4/core/checks.js
var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a = inst._zod).onattach ?? (_a.onattach = []);
});
var _whenHasLength = (payload) => {
  const val = payload.value;
  return !nullish(val) && val.length !== undefined;
};
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_big",
      maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = /* @__PURE__ */ $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_small",
      minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = /* @__PURE__ */ $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? def.value !== BigInt(0) && payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = /* @__PURE__ */ $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.check = (payload) => {
    const input = payload.value;
    if (isInt) {
      if (!Number.isInteger(input)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          continue: false,
          input,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input)) {
        if (input > 0) {
          payload.issues.push({
            input,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input < minimum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input > maximum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_big",
        maximum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCheckMaxLength = /* @__PURE__ */ $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units > def.maximum ? codePointLength(input) : units;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = /* @__PURE__ */ $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = /* @__PURE__ */ $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = /* @__PURE__ */ $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a, _b;
  $ZodCheck.init(inst, def);
  if (def.pattern)
    (_a = inst._zod).check ?? (_a.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {});
});
var $ZodCheckRegex = /* @__PURE__ */ $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = /* @__PURE__ */ $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /* @__PURE__ */ $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /* @__PURE__ */ $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = /* @__PURE__ */ $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = /* @__PURE__ */ $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = /* @__PURE__ */ $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

// node_modules/zod/v4/core/doc.js
class Doc {
  constructor(args = [], closed = {}) {
    this.content = [];
    this.indent = 0;
    this.args = args;
    this.closed = closed;
  }
  indented(fn) {
    this.indent += 1;
    try {
      fn(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split(`
`).filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const content = this?.content ?? [``];
    const factory = new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${content.join(`
`)}
};`);
    return factory(...Object.values(this.closed));
  }
}

// node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 6,
  patch: 7
};

// node_modules/zod/v4/core/schemas.js
var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const defChecks = inst._zod.def.checks;
  const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks, ctx) => {
      if (payload.memo)
        return payload;
      let isAborted = aborted(payload);
      let asyncResult;
      for (const ch of checks) {
        if (ch._zod.def.when) {
          if (explicitlyAborted(payload))
            continue;
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError;
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            attachSchema(payload.issues, currLen, inst);
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          attachSchema(payload.issues, currLen, inst);
          if (!isAborted)
            isAborted = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    const handleCanaryResult = (canary, payload, ctx) => {
      if (aborted(canary)) {
        canary.aborted = true;
        return canary;
      }
      const checkResult = runChecks(payload, checks, ctx);
      if (checkResult instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
      }
      return inst._zod.parse(checkResult, ctx);
    };
    inst._zod.run = (payload, ctx) => {
      if (ctx.skipChecks) {
        return inst._zod.parse(payload, ctx);
      }
      if (ctx.direction === "backward") {
        const canary = inst._zod.parse({ value: payload.value, issues: [] }, { ...ctx, skipChecks: true });
        if (canary instanceof Promise) {
          return canary.then((canary) => {
            return handleCanaryResult(canary, payload, ctx);
          });
        }
        return handleCanaryResult(canary, payload, ctx);
      }
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return result.then((result) => runChecks(result, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
}, {
  get "~standard"() {
    return hide(this, "~standard", standardProps(this));
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  }
});
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync2(inst, value) {
  const ctx = { async: true };
  return toStandardResult(await inst._zod.run({ value, issues: [] }, ctx), ctx);
}
function standardProps(inst) {
  return {
    validate: (value) => {
      const ctx = { async: false };
      try {
        const r = inst._zod.run({ value, issues: [] }, ctx);
        if (!(r instanceof Promise))
          return toStandardResult(r, ctx);
      } catch (_) {}
      return validateAsync2(inst, value);
    },
    vendor: "zod",
    version: 1
  };
}
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = def.pattern ?? anyString;
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_) {}
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = /* @__PURE__ */ $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = /* @__PURE__ */ $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = /* @__PURE__ */ $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === undefined)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = /* @__PURE__ */ $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var URL_BAD_FORMAT = 1;
var URL_UNPARSEABLE = 2;
function canParseURL(input) {
  try {
    if (typeof URL !== "undefined" && typeof URL.canParse === "function")
      return URL.canParse(input);
    new URL(input);
    return true;
  } catch {
    return false;
  }
}
function validateURL(trimmed, def) {
  if (!("normalize" in def) && !("hostname" in def) && !("protocol" in def)) {
    return canParseURL(trimmed) || URL_UNPARSEABLE;
  }
  return parseURLObject(trimmed, def);
}
function parseURLObject(trimmed, def) {
  if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) {
    return URL_BAD_FORMAT;
  }
  try {
    if (typeof URL !== "undefined") {
      const URLStatic = URL;
      if (typeof URLStatic.parse === "function")
        return URLStatic.parse(trimmed) ?? URL_UNPARSEABLE;
    }
    return new URL(trimmed);
  } catch {
    return URL_UNPARSEABLE;
  }
}
var asciiTabOrNewline = /[\t\n\r]/g;
function stripTabAndNewline(value) {
  return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
  hostname.lastIndex = 0;
  return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
  protocol.lastIndex = 0;
  return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      const url = validateURL(trimmed, def);
      if (url === URL_BAD_FORMAT) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === URL_UNPARSEABLE) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === true) {
        payload.value = stripTabAndNewline(trimmed);
        return;
      }
      if (def.hostname && !urlHostnameOk(url, def.hostname)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid hostname",
          pattern: def.hostname.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      if (def.protocol && !urlProtocolOk(url, def.protocol)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid protocol",
          pattern: def.protocol.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = /* @__PURE__ */ $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /* @__PURE__ */ $constructor("$ZodNanoID", (inst, def) => {
  if (def.length !== undefined && (!Number.isInteger(def.length) || def.length < 1))
    throw new Error(`Invalid nanoid length: ${def.length}`);
  def.pattern ?? (def.pattern = def.length === undefined ? nanoid : nanoidOfLength(def.length));
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = /* @__PURE__ */ $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /* @__PURE__ */ $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = /* @__PURE__ */ $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = /* @__PURE__ */ $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /* @__PURE__ */ $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /* @__PURE__ */ $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = /* @__PURE__ */ $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /* @__PURE__ */ $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /* @__PURE__ */ $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /* @__PURE__ */ $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
});
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
  if (!ipv6Alphabet.test(value))
    return false;
  return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidIPv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = /* @__PURE__ */ $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
  const parts = value.split("/");
  if (parts.length !== 2)
    return false;
  const [address, prefix] = parts;
  if (!prefix)
    return false;
  const prefixNum = Number(prefix);
  if (`${prefixNum}` !== prefix)
    return false;
  if (prefixNum < 0 || prefixNum > 128)
    return false;
  return isValidIPv6(address);
}
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidCIDRv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (/\s/.test(data))
    return false;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64Charset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
  if (!base64urlCharset.test(data))
    return false;
  const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64urlCharset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = /* @__PURE__ */ $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = /* @__PURE__ */ $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : undefined : undefined;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input,
      inst,
      ...received ? { received } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = /* @__PURE__ */ $constructor("$ZodNumberFormat", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodUnknown = /* @__PURE__ */ $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = /* @__PURE__ */ $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function capSize(inst, size) {
  const caps = sizeCaps(inst._zod.def.checks);
  if (!caps.length)
    return;
  const cap = Math.min(...caps.map((c) => c[0]));
  const parse = inst._zod.parse;
  inst._zod.parse = (payload, ctx) => {
    const n = size(payload.value);
    if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
      for (const [max, ch] of sizeCaps(inst._zod.def.checks)) {
        if (n > max && ch._zod.def.when(payload)) {
          const start = payload.issues.length;
          ch._zod.check(payload);
          payload.issues[start].continue = false;
          attachSchema(payload.issues, start, inst);
          return payload;
        }
      }
    }
    return parse(payload, ctx);
  };
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!Array.isArray(input)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
    const proms = [];
    const abortEarly = ctx?.abortEarly;
    for (let i = 0;i < input.length; i++) {
      const item = input[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result) => handleArrayResult(result, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
        if (abortEarly && result.issues.length !== 0 && aborted(result))
          break;
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
  capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
  const isPresent = key in input;
  const isOptionalOut = optout === "optional";
  if (!isPresent && isOptionalOut && optin === "optional") {
    return;
  }
  if (result.issues.length) {
    if (optin !== undefined && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key, result.issues));
  }
  if (!isPresent && optin === undefined) {
    if (!result.issues.length) {
      final.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: undefined,
        path: [key]
      });
    }
    return;
  }
  if (result.value === undefined) {
    if (isPresent || optin === "defaulted" && !isOptionalOut) {
      final.value[key] = undefined;
    }
  } else {
    final.value[key] = result.value;
  }
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  const ownSymbols = Object.getOwnPropertySymbols(def.shape);
  const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
  const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
  for (const k of allKeys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    allKeys,
    symbolKeys,
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const optin = _catchall.optin;
  const optout = _catchall.optout;
  let seen = 0;
  for (const key in input) {
    if (abortEarly && payload.issues.length !== seen) {
      if (aborted(payload, seen))
        break;
      seen = payload.issues.length;
    }
    if (keySet.has(key))
      continue;
    if (key === "__proto__") {
      if (t === "never")
        unrecognized.push(key);
      continue;
    }
    if (t === "never") {
      unrecognized.push(key);
      continue;
    }
    const r = _catchall.run({ value: input[key], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
    } else {
      handlePropertyResult(r, payload, key, input, optin, optout);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst,
      continue: true
    });
  }
  if (!proms.length)
    return payload;
  return Promise.all(proms).then(() => {
    return payload;
  });
}
var $ZodObject = /* @__PURE__ */ $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  const sh = desc?.get ? desc.get.raw : def.shape ?? {};
  if (sh) {
    const get = () => {
      const newSh = { ...sh };
      Object.defineProperty(def, "shape", { value: newSh });
      get.raw = newSh;
      return newSh;
    };
    get.raw = sh;
    Object.defineProperty(def, "shape", { get });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazyInternal(inst, "propValues", (zod) => {
    const shape = zod.def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        if (!Object.prototype.hasOwnProperty.call(propValues, key)) {
          assignProp(propValues, key, new Set);
        }
        for (const v of field.values)
          propValues[key].add(v);
        if (field.optin !== undefined)
          propValues[key].add(undefined);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
  const catchall = def.catchall;
  let value;
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
    const proms = [];
    const shape = value.shape;
    const abortEarly = ctx?.abortEarly;
    let seen = payload.issues.length;
    for (const key of value.allKeys) {
      if (abortEarly && payload.issues.length !== seen) {
        if (aborted(payload, seen))
          break;
        seen = payload.issues.length;
      }
      if (key === "__proto__")
        continue;
      const el = shape[key];
      const optin = el._zod.optin;
      const optout = el._zod.optout;
      const r = el._zod.run({ value: input[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
      } else {
        handlePropertyResult(r, payload, key, input, optin, optout);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
  };
});
var $ZodObjectJIT = /* @__PURE__ */ $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const memo = globalConfig.memoizer;
  const generateFastpass = (shape) => {
    const normalized = _normalized.value;
    const syms = normalized.symbolKeys;
    const doc = new Doc(["payload", "ctx"], { shape, inst, memo, syms });
    const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    doc.write(`const input = payload.value;`);
    const ids = Object.create(null);
    let counter = 0;
    for (const key of normalized.allKeys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(memo ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
    for (const key of normalized.allKeys) {
      if (key === "__proto__")
        continue;
      const id = ids[key];
      const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
      const isPresent = `${k} in input`;
      const schema = shape[key];
      const optin = schema?._zod?.optin;
      const isOptionalIn = optin !== undefined;
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(k)};`);
      if (isOptionalIn && isOptionalOut) {
        const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
        doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
        if (optin === "defaulted") {
          doc.write(`newResult[${k}] = ${id}.value;`);
        } else {
          doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
        }
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    return doc.compile();
  };
  let fastpass;
  const isObject2 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
      if (!catchall)
        return payload;
      return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
    }
    return superParse(payload, ctx);
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  const nonaborted = results.filter((r) => !aborted(r));
  if (nonaborted.length === 1) {
    final.value = nonaborted[0].value;
    return nonaborted[0];
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = /* @__PURE__ */ $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== undefined) ? "optional" : undefined);
  defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : undefined);
  defineLazyInternal(inst, "values", (zod) => {
    if (zod.def.options.every((o) => o._zod.values)) {
      return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    if (zod.def.options.every((o) => o._zod.pattern)) {
      const patterns = zod.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return;
  });
  const first = def.options.length === 1 ? def.options[0]._zod.run : null;
  inst._zod.parse = (payload, ctx) => {
    if (first) {
      return first(payload, ctx);
    }
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results) => {
      return handleUnionResults(results, payload, inst, ctx);
    });
  };
});
function discriminatorMap(def) {
  const map = new Map;
  for (const option of def.options) {
    const values = option._zod.propValues?.[def.discriminator];
    if (!values || values.size === 0)
      throw new Error(`Invalid discriminated union option at index "${def.options.indexOf(option)}"`);
    for (const value of values) {
      if (map.has(value)) {
        if (value !== undefined)
          throw new Error(`Duplicate discriminator value "${String(value)}"`);
        map.set(value, null);
      } else {
        map.set(value, option);
      }
    }
  }
  return map;
}
var $ZodDiscriminatedUnion = /* @__PURE__ */ $constructor("$ZodDiscriminatedUnion", (inst, def) => {
  def.inclusive = false;
  $ZodUnion.init(inst, def);
  const _super = inst._zod.parse;
  defineLazyInternal(inst, "propValues", (zod) => {
    const propValues = {};
    let undefinedCount = 0;
    for (const option of zod.def.options) {
      const pv = option._zod.propValues;
      if (!pv || Object.keys(pv).length === 0)
        throw new Error(`Invalid discriminated union option at index "${zod.def.options.indexOf(option)}"`);
      if (pv[zod.def.discriminator]?.has(undefined))
        undefinedCount++;
      for (const [k, v] of Object.entries(pv)) {
        if (!Object.prototype.hasOwnProperty.call(propValues, k)) {
          assignProp(propValues, k, new Set);
        }
        for (const val of v) {
          propValues[k].add(val);
        }
      }
    }
    if (!zod.def.unionFallback && undefinedCount > 1)
      propValues[zod.def.discriminator]?.delete(undefined);
    return propValues;
  });
  def.options.forEach((option, i) => {
    const propShape = rawShape(option._zod.def);
    if (propShape && !Object.prototype.hasOwnProperty.call(propShape, def.discriminator)) {
      throw new Error(`Invalid discriminated union option at index "${i}"`);
    }
  });
  const disc = cached(() => discriminatorMap(def));
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!isObject(input)) {
      payload.issues.push({
        code: "invalid_type",
        expected: "object",
        input,
        inst
      });
      return payload;
    }
    const value = input?.[def.discriminator];
    const opt = disc.value.get(value);
    if (opt && (value !== undefined || ctx.direction !== "backward")) {
      return opt._zod.run(payload, ctx);
    }
    if (def.unionFallback || ctx.direction === "backward") {
      return _super(payload, ctx);
    }
    payload.issues.push({
      code: "invalid_union",
      errors: [],
      note: "No matching discriminator",
      discriminator: def.discriminator,
      options: Array.from(disc.value.keys()).filter((value) => disc.value.get(value) !== null),
      input,
      path: [def.discriminator],
      inst
    });
    return payload;
  };
});
var $ZodIntersection = /* @__PURE__ */ $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    const left = def.left._zod.run({ value: input, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left, right]) => {
        return handleIntersectionResults(payload, left, right);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key of sharedKeys) {
      if (key === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0;index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  const unrecKeys = new Map;
  let unrecIssue;
  const keyIssues = new Map;
  const collect = (iss, side) => {
    let keys;
    if (iss.code === "unrecognized_keys" && !iss.path?.length) {
      unrecIssue ?? (unrecIssue = iss);
      keys = iss.keys;
    } else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
      const k = String(iss.path[0]);
      if (!keyIssues.has(k))
        keyIssues.set(k, iss);
      keys = [k];
    } else {
      return false;
    }
    for (const k of keys) {
      if (!unrecKeys.has(k))
        unrecKeys.set(k, {});
      unrecKeys.get(k)[side] = true;
    }
    return true;
  };
  for (const iss of left.issues) {
    if (!collect(iss, "l"))
      result.issues.push(iss);
  }
  for (const iss of right.issues) {
    if (!collect(iss, "r"))
      result.issues.push(iss);
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length) {
    const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
    if (aggregated.length)
      result.issues.push({ ...unrecIssue, keys: aggregated });
    for (const k of bothKeys) {
      if (!aggregated.includes(k) && keyIssues.has(k))
        result.issues.push(keyIssues.get(k));
    }
  }
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    if (aborted(result))
      return result;
    throw new Error(`Unmergable intersection. Error path: ` + `${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodEnum = /* @__PURE__ */ $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  const valuesSet = new Set(values);
  inst._zod.values = valuesSet;
  defineLazyInternal(inst, "pattern", (zod) => {
    const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
    return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (valuesSet.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = /* @__PURE__ */ $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  const values = new Set(def.values);
  inst._zod.values = values;
  defineLazyInternal(inst, "pattern", (zod) => {
    const vals = zod.def.values;
    return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (values.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodTransform = /* @__PURE__ */ $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  globalConfig.memoizer?.guard(inst);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError;
    }
    payload.value = _out;
    return payload;
  };
});
function handleOptionalResult(payload, result) {
  payload.value = result.issues.length ? undefined : result.value;
  return payload;
}
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  inst._zod.optout = "optional";
  defineLazyInternal(inst, "values", (zod) => {
    const values = zod.def.innerType._zod.values;
    return values ? new Set([...values, undefined]) : undefined;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === undefined) {
      if (def.innerType._zod.optin !== "defaulted")
        return payload;
      const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
      if (result instanceof Promise)
        return result.then((result) => handleOptionalResult(payload, result));
      return handleOptionalResult(payload, result);
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = /* @__PURE__ */ $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : undefined;
  });
  defineLazyInternal(inst, "values", (zod) => {
    return zod.def.innerType._zod.values ? new Set([...zod.def.innerType._zod.values, null]) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleDefaultResult(result, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === undefined) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = /* @__PURE__ */ $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = /* @__PURE__ */ $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => {
    const v = zod.def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== undefined)) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleNonOptionalResult(result, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === undefined) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
function handleCatchResult(payload, result, def, ctx) {
  if (!result.issues.length) {
    payload.value = result.value;
    if (result.memo)
      payload.memo = true;
    return payload;
  }
  payload.value = def.catchValue({
    ...result,
    value: payload.value,
    error: {
      issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
    },
    input: payload.value
  });
  return payload;
}
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleCatchResult(payload, result, def, ctx));
    }
    return handleCatchResult(payload, result, def, ctx);
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      const right = def.out._zod.run(payload, ctx);
      if (right instanceof Promise) {
        return right.then((right) => handlePipeResult(right, def.in, ctx));
      }
      return handlePipeResult(right, def.in, ctx);
    }
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left) => handlePipeResult(left, def.out, ctx));
    }
    return handlePipeResult(left, def.out, ctx);
  };
});
function handlePipeResult(left, next, ctx) {
  if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  if (!payload.memo)
    payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = /* @__PURE__ */ $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input = payload.value;
    const r = def.fn(input);
    if (r instanceof Promise) {
      return r.then((r) => handleRefineResult(r, payload, input, inst));
    }
    handleRefineResult(r, payload, input, inst);
    return;
  };
});
function handleRefineResult(result, payload, input, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input,
      inst,
      path: [...inst._zod.def.path ?? []],
      continue: !inst._zod.def.abort
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}
// node_modules/zod/v4/core/memoizer.js
class $ZodCyclicError extends Error {
  constructor() {
    super(`Cannot parse a reference cycle that closes through a transform`);
    this.name = "ZodCyclicError";
  }
}
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
  return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
  return issues.map((iss) => iss.path ? { ...iss, path: iss.path.slice() } : { ...iss });
}
var recursive = /* @__PURE__ */ new WeakMap;
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
function isRecursive(inst, stack, resolve) {
  const cached = recursive.get(inst);
  if (cached !== undefined)
    return cached ? PROVEN : NONE;
  if (stack.has(inst))
    return PROVEN;
  stack.add(inst);
  let result = NONE;
  const check = (child) => {
    if (result !== PROVEN && child?._zod) {
      const answer = isRecursive(child, stack, resolve);
      if (answer > result)
        result = answer;
    }
  };
  const shape = (sh, spread) => {
    let answer = NONE;
    for (const key of Reflect.ownKeys(sh)) {
      const desc = Object.getOwnPropertyDescriptor(sh, key);
      if (spread && !desc.enumerable)
        continue;
      const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve) : NONE;
      if (child > answer)
        answer = child;
    }
    return answer;
  };
  const merge = (answer) => {
    if (answer > result)
      result = answer;
  };
  const def = inst._zod.def;
  const kind = def.type;
  switch (kind) {
    case "object": {
      const raw = rawShape(def);
      merge(raw ? shape(raw, true) : ASSUMED);
      check(def.catchall);
      break;
    }
    case "array":
      check(def.element);
      break;
    case "tuple":
      for (const el of def.items)
        check(el);
      check(def.rest);
      break;
    case "record":
    case "map":
      check(def.keyType);
      check(def.valueType);
      break;
    case "set":
      check(def.valueType);
      break;
    case "union":
      for (const el of def.options)
        check(el);
      break;
    case "intersection":
      check(def.left);
      check(def.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      check(def.innerType);
      break;
    case "pipe":
      check(def.in);
      check(def.out);
      break;
    case "function":
      check(def.input);
      check(def.output);
      break;
    case "lazy": {
      const inner = def._cachedInner ?? (resolve ? inst._zod.innerType : undefined);
      merge(inner ? isRecursive(inner, stack, false) : ASSUMED);
      break;
    }
    case "template_literal":
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default: {
      for (const key in def) {
        const desc = Object.getOwnPropertyDescriptor(def, key);
        if (!desc || desc.get)
          continue;
        const value = desc.value;
        if (!value || typeof value !== "object")
          continue;
        if (value._zod)
          check(value);
        else if (Array.isArray(value))
          for (const el of value)
            check(el);
      }
    }
  }
  stack.delete(inst);
  return settle(inst, result);
}
function settle(inst, answer) {
  if (answer !== ASSUMED)
    recursive.set(inst, answer === PROVEN);
  return answer;
}
function bucketFor(state, inst) {
  let bucket = state.buckets.get(inst);
  if (!bucket) {
    bucket = new WeakMap;
    state.buckets.set(inst, bucket);
  }
  return bucket;
}
var handoff;
var open = [];
var memo = {
  alloc(_inst, payload, empty) {
    const bucket = handoff;
    if (!bucket)
      return empty;
    handoff = undefined;
    const entry = { value: empty, issues: null };
    bucket.set(payload.value, entry);
    open.push(entry);
    return empty;
  },
  guard(inst) {
    var _a;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value))
          throw new $ZodCyclicError;
        return base(payload, ctx);
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  },
  attach(inst) {
    var _a;
    let isRecursiveInst;
    let rechecked = false;
    let lastCtx;
    let lastBucket;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (isRecursiveInst === undefined) {
          const walked = isRecursive(inst, new Set, false);
          if (walked === NONE) {
            inst._zod.parse = base;
            if (inst._zod.run === wrapped)
              inst._zod.run = base;
            return base(payload, ctx);
          }
          if (walked === PROVEN || rechecked)
            isRecursiveInst = true;
          else
            rechecked = true;
        }
        const input = payload.value;
        if (!isRef(input))
          return base(payload, ctx);
        let state = ctx[STATE];
        if (!state) {
          state = { buckets: new WeakMap, backEdges: undefined };
          ctx[STATE] = state;
        }
        let bucket;
        if (lastCtx === ctx) {
          bucket = lastBucket;
        } else {
          bucket = bucketFor(state, inst);
          lastCtx = ctx;
          lastBucket = bucket;
        }
        const hit = bucket.get(input);
        if (hit) {
          payload.value = hit.value;
          if (hit.issues) {
            if (hit.issues.length)
              payload.issues.push(...cloneIssues(hit.issues));
          } else {
            payload.memo = true;
            state.backEdges ?? (state.backEdges = new WeakSet);
            state.backEdges.add(hit.value);
          }
          return payload;
        }
        handoff = bucket;
        const depth = open.length;
        const result = base(payload, ctx);
        handoff = undefined;
        const entry = open.length > depth ? open.pop() : undefined;
        if (result instanceof Promise) {
          return result.then((r) => {
            if (entry)
              entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
            return r;
          });
        }
        if (entry)
          entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
        return result;
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  }
};
function memoizer() {
  return memo;
}
function isBackEdge(ctx, value) {
  const backEdges = ctx[STATE]?.backEdges;
  return backEdges !== undefined && isRef(value) && backEdges.has(value);
}
// node_modules/zod/v4/locales/en.js
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const FormatDictionary = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    nan: "NaN"
  };
  function getTypeName(type, input) {
    if (type === "number" && typeof input === "number" && !Number.isFinite(input)) {
      return String(input);
    }
    return TypeDictionary[type] ?? type;
  }
  return (issue) => {
    switch (issue.code) {
      case "invalid_type": {
        const expected = getTypeName(issue.expected);
        const receivedType = parsedType(issue.input);
        const received = getTypeName(receivedType, issue.input);
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
      case "too_big": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? "<=" : "<";
        const sizing = getSizing(issue.origin);
        if (sizing)
          return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? ">=" : ">";
        const sizing = getSizing(issue.origin);
        if (sizing) {
          return `Too small: expected ${issue.origin} to have ${adj}${issue.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue.origin} to be ${adj}${issue.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${FormatDictionary[_issue.format] ?? issue.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${joinValues(issue.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue.origin}`;
      case "invalid_union":
        if (issue.options && Array.isArray(issue.options) && issue.options.length > 0) {
          const opts = issue.options.map((o) => `'${o}'`).join(" | ");
          return `Invalid discriminator value. Expected ${opts}`;
        }
        if (issue.inclusive === false) {
          return "Invalid input: more than one option matched";
        }
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}
// node_modules/zod/v4/core/registries.js
var _a2;
class $ZodRegistry {
  constructor() {
    this._map = new WeakMap;
    this._idmap = new Map;
  }
  add(schema, ..._meta) {
    const meta = _meta[0];
    this._map.set(schema, meta);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.set(meta.id, schema);
    }
    return this;
  }
  clear() {
    this._map = new WeakMap;
    this._idmap = new Map;
    return this;
  }
  remove(schema) {
    const meta = this._map.get(schema);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.delete(meta.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      const f = { ...pm, ...this._map.get(schema) };
      return Object.keys(f).length ? f : undefined;
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
}
function registry() {
  return new $ZodRegistry;
}
(_a2 = globalThis).__zod_globalRegistry ?? (_a2.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;
// node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
  if (def.checks)
    def.checks = [...def.checks];
  return def;
}
function _string(Class, params) {
  return new Class(snapshotChecks({ type: "string", ...normalizeParams(params) }));
}
function _email(Class, params) {
  return new Class({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _guid(Class, params) {
  return new Class({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuid(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _uuidv4(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
function _uuidv6(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
function _uuidv7(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
function _url(Class, params) {
  return new Class({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _emoji2(Class, params) {
  return new Class({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _nanoid(Class, params) {
  return new Class({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid(Class, params) {
  return new Class({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cuid2(Class, params) {
  return new Class({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ulid(Class, params) {
  return new Class({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _xid(Class, params) {
  return new Class({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ksuid(Class, params) {
  return new Class({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv4(Class, params) {
  return new Class({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _ipv6(Class, params) {
  return new Class({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv4(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _cidrv6(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64(Class, params) {
  return new Class({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _base64url(Class, params) {
  return new Class({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _e164(Class, params) {
  return new Class({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _jwt(Class, params) {
  return new Class({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
function _isoDateTime(Class, params) {
  return new Class({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDate(Class, params) {
  return new Class({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _isoTime(Class, params) {
  return new Class({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
function _isoDuration(Class, params) {
  return new Class({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
function _int(Class, params) {
  return new Class({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
function _unknown(Class) {
  return new Class({
    type: "unknown"
  });
}
function _never(Class, params) {
  return new Class({
    type: "never",
    ...normalizeParams(params)
  });
}
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
function _normalize(form) {
  return _overwrite((input) => input.normalize(form));
}
function _trim() {
  return _overwrite((input) => input.trim());
}
function _toLowerCase() {
  return _overwrite((input) => input.toLowerCase());
}
function _toUpperCase() {
  return _overwrite((input) => input.toUpperCase());
}
function _slugify() {
  return _overwrite((input) => slugify(input));
}
function _array(Class, element, params) {
  return new Class({
    type: "array",
    element,
    ...normalizeParams(params)
  });
}
function _refine(Class, fn, _params) {
  const schema = new Class({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}
function _superRefine(fn, params) {
  const ch = _check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(issue(_issue));
      }
    };
    return fn(payload.value, payload);
  }, params);
  return ch;
}
function _check(fn, params) {
  const ch = new $ZodCheck({
    check: "custom",
    ...normalizeParams(params)
  });
  ch._zod.check = fn;
  return ch;
}
// node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
  for (const source of sources) {
    for (const key of Reflect.ownKeys(source)) {
      if (Object.prototype.propertyIsEnumerable.call(source, key)) {
        assignProp(target, key, source[key]);
      }
    }
  }
  return target;
}
function initializeContext(params) {
  let target = params?.target ?? "draft-2020-12";
  if (target === "draft-4")
    target = "draft-04";
  if (target === "draft-7")
    target = "draft-07";
  return {
    processors: params.processors ?? {},
    metadataRegistry: params?.metadata ?? globalRegistry,
    target,
    unrepresentable: params?.unrepresentable ?? "throw",
    override: params?.override ?? (() => {}),
    io: params?.io ?? "output",
    counter: 0,
    seen: new Map,
    sharedDefsExtractedFor: undefined,
    sharedEmitDoneFor: undefined,
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    intersections: [],
    deferred: [],
    external: params?.external ?? undefined
  };
}
function handleUnrepresentable(schema, ctx, json, params, message) {
  const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({ zodSchema: schema, path: params.path, message }) : ctx.unrepresentable;
  if (result === "any")
    return false;
  if (result === undefined || result === "throw")
    throw new Error(message);
  Object.assign(json, result);
  return true;
}
function processSchema(schema, ctx, _params = { path: [], schemaPath: [] }) {
  var _a;
  const def = schema._zod.def;
  const seen = ctx.seen.get(schema);
  if (seen) {
    seen.count++;
    const isCycle = _params.schemaPath.includes(schema);
    if (isCycle) {
      seen.cycle = _params.path;
    }
    return seen.schema;
  }
  const result = { schema: {}, count: 1, cycle: undefined, path: _params.path };
  ctx.seen.set(schema, result);
  ctx.sharedDefsExtractedFor = undefined;
  ctx.sharedEmitDoneFor = undefined;
  const overrideSchema = schema._zod.toJSONSchema?.();
  if (overrideSchema) {
    result.schema = overrideSchema;
  } else {
    const params = {
      ..._params,
      schemaPath: [..._params.schemaPath, schema],
      path: _params.path
    };
    if (schema._zod.processJSONSchema) {
      schema._zod.processJSONSchema(ctx, result.schema, params);
    } else {
      const _json = result.schema;
      const processor = ctx.processors[def.type];
      if (!processor) {
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
      }
      processor(schema, ctx, _json, params);
    }
    const parent = schema._zod.parent;
    if (parent) {
      if (!result.ref)
        result.ref = parent;
      processSchema(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta = ctx.metadataRegistry.get(schema);
  if (meta)
    assignProps(result.schema, meta);
  if (ctx.io === "input" && isTransforming(schema)) {
    delete result.schema.examples;
    delete result.schema.default;
  }
  if (ctx.io === "input" && "_prefault" in result.schema)
    (_a = result.schema).default ?? (_a.default = result.schema._prefault);
  delete result.schema._prefault;
  const _result = ctx.seen.get(schema);
  return _result.schema;
}
function encodeJSONPointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external)
    return;
  const idToSchema = new Map;
  for (const entry of ctx.seen.entries()) {
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      const existing = idToSchema.get(id);
      if (existing && existing !== entry[0]) {
        throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      }
      idToSchema.set(id, entry[0]);
    }
  }
  const makeURI = (entry) => {
    const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
    if (ctx.external) {
      const externalId = ctx.external.registry.get(entry[0])?.id;
      const uriGenerator = ctx.external.uri ?? ((id) => id);
      if (externalId) {
        return { ref: uriGenerator(externalId) };
      }
      const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
      entry[1].defId = id;
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}` };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    if (entry[1] === root && !entry[1].schema.id) {
      return { ref: uriPrefix };
    }
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + encodeJSONPointerSegment(defId) };
  };
  const extractToDef = (entry) => {
    if (entry[1].schema.$ref) {
      return;
    }
    const seen = entry[1];
    const { ref, defId } = makeURI(entry);
    seen.def = { ...seen.schema };
    if (defId)
      seen.defId = defId;
    const schema = seen.schema;
    for (const key in schema) {
      delete schema[key];
    }
    schema.$ref = ref;
  };
  if (ctx.cycles === "throw") {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.cycle) {
        throw new Error("Cycle detected: " + `#/${seen.cycle?.join("/")}/<root>` + '\n\nSet the `cycles` parameter to `"ref"` to resolve cyclical schemas with defs.');
      }
    }
  }
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (schema === entry[0]) {
      extractToDef(entry);
      continue;
    }
    if (ctx.external) {
      const ext = ctx.external.registry.get(entry[0])?.id;
      if (schema !== entry[0] && ext) {
        extractToDef(entry);
        continue;
      }
    }
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      extractToDef(entry);
      continue;
    }
    if (seen.cycle) {
      extractToDef(entry);
      continue;
    }
    if (seen.count > 1) {
      if (ctx.reused === "ref") {
        extractToDef(entry);
      }
    }
  }
  if (ctx.external)
    ctx.sharedDefsExtractedFor = ctx.external;
}
function compactTypeUnion(schema) {
  const options = schema.anyOf;
  if (!Array.isArray(options) || options.length === 0 || schema.type !== undefined)
    return;
  const types = [];
  for (const option of options) {
    if (!option || typeof option !== "object")
      return;
    compactTypeUnion(option);
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type")
      return;
    const type = option.type;
    for (const member of Array.isArray(type) ? type : [type]) {
      if (typeof member !== "string")
        return;
      if (!types.includes(member))
        types.push(member);
    }
  }
  delete schema.anyOf;
  schema.type = types.length === 1 ? types[0] : types;
}
var FOLDABLE_KEYS = new Set(["type", "properties", "required", "additionalProperties"]);
var UNION_KEYS = ["oneOf", "anyOf"];
function undeclaredConstraint(member) {
  const extra = member.additionalProperties;
  if (extra === undefined || extra === false || typeof extra !== "object" || extra === null)
    return null;
  return Object.keys(extra).length ? extra : null;
}
function foldObjects(members) {
  const objects = [];
  for (const member of members) {
    if (typeof member !== "object" || member.type !== "object")
      return null;
    for (const key in member) {
      if (!FOLDABLE_KEYS.has(key))
        return null;
    }
    objects.push(member);
  }
  const properties = {};
  const required = new Set;
  for (const object of objects) {
    for (const key in object.properties) {
      if (Object.prototype.hasOwnProperty.call(properties, key))
        continue;
      const parts = [];
      for (const other of objects) {
        const part = other.properties?.[key] ?? undeclaredConstraint(other);
        if (part === null || part === undefined)
          continue;
        if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part)))
          parts.push(part);
      }
      const merged = parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts };
      assignProp(properties, key, merged);
    }
    for (const key of object.required ?? [])
      required.add(key);
  }
  const folded = { type: "object", properties };
  if (required.size)
    folded.required = [...required];
  if (objects.every((object) => object.additionalProperties === false)) {
    folded.additionalProperties = false;
  } else {
    const constraints = [];
    for (const object of objects) {
      const constraint = undeclaredConstraint(object);
      if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint)))
        constraints.push(constraint);
    }
    if (constraints.length === 1)
      folded.additionalProperties = constraints[0];
    else if (constraints.length > 1)
      folded.additionalProperties = { allOf: constraints };
  }
  return folded;
}
function foldIntersection(json) {
  const allOf = json.allOf;
  if (!Array.isArray(allOf) || allOf.length < 2)
    return;
  for (const key of FOLDABLE_KEYS)
    if (key in json)
      return;
  const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
  let folded = null;
  if (!unions.length) {
    folded = foldObjects(allOf);
  } else {
    const union = unions[0];
    const keyword = UNION_KEYS.find((k) => Array.isArray(union[k]));
    if (Object.keys(union).length !== 1)
      return;
    const rest = allOf.filter((m) => m !== union);
    const branches = union[keyword].map((branch) => foldObjects([...rest, branch]));
    if (branches.some((b) => !b))
      return;
    folded = { [keyword]: branches };
  }
  if (!folded)
    return;
  delete json.allOf;
  assignProps(json, folded);
}
function finalize(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const flattenRef = (zodSchema) => {
    const seen = ctx.seen.get(zodSchema);
    if (seen.ref === null)
      return;
    const schema = seen.def ?? seen.schema;
    const _cached = { ...schema };
    const ref = seen.ref;
    seen.ref = null;
    if (ref) {
      flattenRef(ref);
      const refSeen = ctx.seen.get(ref);
      const refSchema = refSeen.schema;
      if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
        schema.allOf = schema.allOf ?? [];
        schema.allOf.push(refSchema);
      } else {
        assignProps(schema, refSchema);
      }
      assignProps(schema, _cached);
      const isParentRef = zodSchema._zod.parent === ref;
      if (isParentRef) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (!(key in _cached)) {
            delete schema[key];
          }
        }
      }
      if (refSchema.$ref && refSeen.def) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) {
            delete schema[key];
          }
        }
      }
    }
    const parent = zodSchema._zod.parent;
    if (parent && parent !== ref) {
      flattenRef(parent);
      const parentSeen = ctx.seen.get(parent);
      if (parentSeen?.schema.$ref) {
        schema.$ref = parentSeen.schema.$ref;
        if (parentSeen.def) {
          for (const key in schema) {
            if (key === "$ref" || key === "allOf")
              continue;
            if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) {
              delete schema[key];
            }
          }
        }
      }
    }
    ctx.override({
      zodSchema,
      jsonSchema: schema,
      path: seen.path ?? []
    });
  };
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of [...ctx.seen.entries()].reverse()) {
      flattenRef(entry[0]);
    }
    if (ctx.target !== "openapi-3.0") {
      for (const entry of ctx.seen.entries()) {
        compactTypeUnion(entry[1].def ?? entry[1].schema);
      }
    }
    for (const rewrite of ctx.deferred)
      rewrite();
    if (ctx.intersections.length) {
      const carriers = new Map;
      for (const seen of ctx.seen.values()) {
        for (const json of [seen.schema, seen.def]) {
          const allOf = json?.allOf;
          if (!Array.isArray(allOf))
            continue;
          const existing = carriers.get(allOf);
          if (existing)
            existing.push(json);
          else
            carriers.set(allOf, [json]);
        }
      }
      for (const allOf of ctx.intersections) {
        for (const json of carriers.get(allOf) ?? [])
          foldIntersection(json);
      }
    }
  }
  const result = {};
  if (ctx.target === "draft-2020-12") {
    result.$schema = "https://json-schema.org/draft/2020-12/schema";
  } else if (ctx.target === "draft-07") {
    result.$schema = "http://json-schema.org/draft-07/schema#";
  } else if (ctx.target === "draft-04") {
    result.$schema = "http://json-schema.org/draft-04/schema#";
  } else if (ctx.target === "openapi-3.0") {}
  if (ctx.external?.uri) {
    const id = ctx.external.registry.get(schema)?.id;
    if (!id)
      throw new Error("Schema is missing an `id` property");
    result.$id = ctx.external.uri(id);
  }
  assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== undefined && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.def && seen.defId) {
        if (seen.def.id === seen.defId)
          delete seen.def.id;
        assignProp(defs, seen.defId, seen.def);
      }
    }
  }
  if (ctx.external)
    ctx.sharedEmitDoneFor = ctx.external;
  if (ctx.external) {} else {
    if (Object.keys(defs).length > 0) {
      if (ctx.target === "draft-2020-12") {
        result.$defs = defs;
      } else {
        result.definitions = defs;
      }
    }
  }
  try {
    const finalized = JSON.parse(JSON.stringify(result));
    Object.defineProperty(finalized, "~standard", {
      value: {
        ...schema["~standard"],
        jsonSchema: {
          input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
          output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
        }
      },
      enumerable: false,
      writable: false
    });
    return finalized;
  } catch (_err) {
    throw new Error("Error converting schema to JSON.");
  }
}
function isTransforming(_schema, _ctx) {
  const ctx = _ctx ?? { seen: new Set };
  if (ctx.seen.has(_schema))
    return false;
  ctx.seen.add(_schema);
  const def = _schema._zod.def;
  if (def.type === "transform")
    return true;
  if (def.type === "array")
    return isTransforming(def.element, ctx);
  if (def.type === "set")
    return isTransforming(def.valueType, ctx);
  if (def.type === "lazy")
    return isTransforming(def.getter(), ctx);
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return isTransforming(def.innerType, ctx);
  }
  if (def.type === "intersection") {
    return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
  }
  if (def.type === "record" || def.type === "map") {
    return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
  }
  if (def.type === "pipe") {
    if (_schema._zod.traits.has("$ZodCodec"))
      return true;
    return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
  }
  if (def.type === "object") {
    for (const key in def.shape) {
      if (isTransforming(def.shape[key], ctx))
        return true;
    }
    return false;
  }
  if (def.type === "union") {
    for (const option of def.options) {
      if (isTransforming(option, ctx))
        return true;
    }
    return false;
  }
  if (def.type === "tuple") {
    for (const item of def.items) {
      if (isTransforming(item, ctx))
        return true;
    }
    if (def.rest && isTransforming(def.rest, ctx))
      return true;
    return false;
  }
  return false;
}
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
  const ctx = initializeContext({ ...params, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
// node_modules/zod/v4/core/json-schema-processors.js
var narrowMin = (agg, key, value) => {
  if (agg[key] === undefined || value > agg[key])
    agg[key] = value;
};
var narrowMax = (agg, key, value) => {
  if (agg[key] === undefined || value < agg[key])
    agg[key] = value;
};
var narrowBoth = (agg, value) => {
  narrowMin(agg, "minimum", value);
  narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
  agg.multipleOf ?? (agg.multipleOf = []);
  if (!agg.multipleOf.includes(value))
    agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
  agg.patterns ?? (agg.patterns = new Set);
  agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
  agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
  agg.format = format;
  if (format.includes("int"))
    agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
  setFormat(agg, def.format);
  const [minimum, maximum] = ranges[def.format];
  narrowMin(agg, "minimum", minimum);
  narrowMax(agg, "maximum", maximum);
};
var contributors = {
  greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
  less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
  multiple_of: (agg, def) => addDivisor(agg, def.value),
  number_format: formatContributor(NUMBER_FORMAT_RANGES),
  bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
  min_length: minContributor,
  max_length: maxContributor,
  length_equals: (agg, def) => narrowBoth(agg, def.length),
  min_size: minContributor,
  max_size: maxContributor,
  size_equals: (agg, def) => narrowBoth(agg, def.size),
  string_format: (agg, def) => {
    setFormat(agg, def.format);
    if (def.pattern)
      addPattern(agg, def.pattern);
    if (def.format === "base64" || def.format === "base64url")
      agg.contentEncoding = def.format;
    if (def.local || def.precision === -1)
      agg.laxFormat = true;
  },
  mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
  const agg = {};
  const def = schema._zod.def;
  const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
  for (const ch of list)
    contributors[ch._zod.def.check]?.(agg, ch._zod.def);
  const bag = schema._zod.bag;
  if (bag.minimum !== undefined)
    narrowMin(agg, "minimum", bag.minimum);
  if (bag.exclusiveMinimum !== undefined)
    narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
  if (bag.maximum !== undefined)
    narrowMax(agg, "maximum", bag.maximum);
  if (bag.exclusiveMaximum !== undefined)
    narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
  if (bag.multipleOf !== undefined)
    addDivisor(agg, bag.multipleOf);
  if (bag.format !== undefined) {
    agg.format ?? (agg.format = bag.format);
    if (bag.format.includes("int"))
      agg.isInt = true;
  }
  if (bag.mime)
    intersectMime(agg, bag.mime);
  for (const pattern of bag.patterns ?? [])
    addPattern(agg, pattern);
  return agg;
}
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
};
var exactPatterns = new Map([
  [base64Charset, base64],
  [base64urlCharset, base64url]
]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time" || laxFormat) {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const patternList = [...patterns].map(exactPattern);
    if (patternList.length === 1)
      json.pattern = patternList[0].source;
    else if (patternList.length > 1) {
      json.allOf = [
        ...patternList.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
  json.type = isInt ? "integer" : "number";
  const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
  const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
  const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
  if (exMin) {
    if (legacy) {
      json.minimum = exclusiveMinimum;
      json.exclusiveMinimum = true;
    } else {
      json.exclusiveMinimum = exclusiveMinimum;
    }
  } else if (typeof minimum === "number") {
    json.minimum = minimum;
  }
  if (exMax) {
    if (legacy) {
      json.maximum = exclusiveMaximum;
      json.exclusiveMaximum = true;
    } else {
      json.exclusiveMaximum = exclusiveMaximum;
    }
  } else if (typeof maximum === "number") {
    json.maximum = maximum;
  }
  if (multipleOf) {
    const divisors = new Set;
    for (const divisor of multipleOf) {
      if (Number.isFinite(divisor) && divisor !== 0)
        divisors.add(Math.abs(divisor));
      else
        handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
    }
    const [first, ...rest] = divisors;
    if (first !== undefined)
      json.multipleOf = first;
    if (rest.length)
      json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
  }
};
var neverProcessor = (_schema, _ctx, json, _params) => {
  json.not = {};
};
var unknownProcessor = (_schema, _ctx, _json, _params) => {};
var enumProcessor = (schema, _ctx, json, _params) => {
  const def = schema._zod.def;
  const values = getEnumValues(def.entries);
  if (values.length === 0) {
    json.not = {};
    return;
  }
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  if (def.values.length === 0) {
    json.not = {};
    return;
  }
  const vals = [];
  for (const val of def.values) {
    if (val === undefined) {
      if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema"))
        return;
    } else if (typeof val === "bigint") {
      if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema"))
        return;
      vals.push(Number(val));
    } else {
      vals.push(val);
    }
  }
  if (vals.length === 0) {} else if (vals.length === 1) {
    const val = vals[0];
    json.type = val === null ? "null" : typeof val;
    if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") {
      json.enum = [val];
    } else {
      json.const = val;
    }
  } else {
    if (vals.every((v) => typeof v === "number"))
      json.type = "number";
    if (vals.every((v) => typeof v === "string"))
      json.type = "string";
    if (vals.every((v) => typeof v === "boolean"))
      json.type = "boolean";
    if (vals.every((v) => v === null))
      json.type = "null";
    json.enum = vals;
  }
};
var customProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = processSchema(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
function inputOptin(schema) {
  const def = schema._zod.def;
  if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) {
    return inputOptin(def.out);
  }
  if (def.type === "catch") {
    return inputOptin(def.innerType);
  }
  return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const shape = def.shape;
  const symbolKeys = Object.getOwnPropertySymbols(shape);
  if (symbolKeys.length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) {
    return;
  }
  json.type = "object";
  json.properties = {};
  for (const key in shape) {
    assignProp(json.properties, key, processSchema(shape[key], ctx, {
      ...params,
      path: [...params.path, "properties", key]
    }));
  }
  const requiredKeys = [];
  for (const key of Object.keys(shape)) {
    const field = def.shape[key];
    if (ctx.io === "input" ? inputOptin(field) === undefined : field._zod.optout === undefined) {
      requiredKeys.push(key);
    }
  }
  if (requiredKeys.length > 0) {
    json.required = requiredKeys;
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = processSchema(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, isExclusive ? "oneOf" : "anyOf", i]
  }));
  if (isExclusive) {
    json.oneOf = options;
  } else {
    json.anyOf = options;
  }
};
var intersectionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const a = processSchema(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = processSchema(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => ("allOf" in val) && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
  ctx.intersections.push(allOf);
};
var pendingRecords = new WeakMap;
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  if (ctx.target === "openapi-3.0") {
    seen.ref = def.innerType;
    json.nullable = true;
  } else {
    json.anyOf = [inner, { type: "null" }];
  }
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var UNREPRESENTABLE_DEFAULT = Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
  let unrepresentable = false;
  const serialized = JSON.stringify(value, (_, val) => {
    if (typeof val !== "bigint")
      return val;
    unrepresentable = true;
    return null;
  });
  if (!unrepresentable)
    return JSON.parse(serialized);
  handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
  return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io !== "input")
    return;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(undefined);
  } catch {
    handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
// node_modules/zod/v4/classic/errors.js
var _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
  Object.defineProperty(proto, key, {
    configurable: true,
    enumerable: false,
    get() {
      const value = make(this);
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
      return value;
    },
    set(value) {
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
    }
  });
}
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  const proto = Object.getPrototypeOf(inst);
  if (_installedErrorProtos.has(proto))
    return;
  _installedErrorProtos.add(proto);
  _lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
  _lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
  _lazyMethod(proto, "addIssue", (self) => (issue) => {
    self.issues.push(issue);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  _lazyMethod(proto, "addIssues", (self) => (issues) => {
    self.issues.push(...issues);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  Object.defineProperty(proto, "isEmpty", {
    configurable: true,
    enumerable: false,
    get() {
      return this.issues.length === 0;
    }
  });
};
var ZodRealError = /* @__PURE__ */ $constructor("ZodError", initializer2, undefined, {
  Parent: Error
});

// node_modules/zod/v4/classic/parse.js
var parse3 = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);

// node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
  if (!globalConfig.localeError)
    config(en_default());
}
function _ensureDefaultMemoizer() {
  if (!globalConfig.memoizer)
    config({ memoizer: memoizer() });
}
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  _ensureDefaultLocale();
  $ZodType.init(inst, def);
  inst.def = def;
  inst.type = def.type;
  return inst;
}, {
  check(...chks) {
    const def = this.def;
    return this.clone(mergeDefs(def, {
      checks: [
        ...def.checks ?? [],
        ...chks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
      ]
    }), { parent: true });
  },
  with(...chks) {
    return this.check(...chks);
  },
  clone(def, params) {
    return clone(this, def, params);
  },
  brand() {
    return this;
  },
  register(reg, meta) {
    reg.add(this, meta);
    return this;
  },
  refine(check, params) {
    return this.check(refine(check, params));
  },
  superRefine(refinement, params) {
    return this.check(superRefine(refinement, params));
  },
  overwrite(fn) {
    return this.check(_overwrite(fn));
  },
  optional() {
    return optional2(this);
  },
  exactOptional() {
    return exactOptional(this);
  },
  nullable() {
    return nullable(this);
  },
  nullish() {
    return optional2(nullable(this));
  },
  nonoptional(params) {
    return nonoptional(this, params);
  },
  array() {
    return array(this);
  },
  or(arg) {
    return union([this, arg]);
  },
  and(arg) {
    return intersection(this, arg);
  },
  transform(tx) {
    return pipe(this, transform(tx));
  },
  default(d) {
    return _default(this, d);
  },
  prefault(d) {
    return prefault(this, d);
  },
  catch(params) {
    return _catch(this, params);
  },
  pipe(target) {
    return pipe(this, target);
  },
  readonly() {
    return readonly(this);
  },
  describe(description) {
    const cl = this.clone();
    globalRegistry.add(cl, { description });
    return cl;
  },
  meta(...args) {
    if (args.length === 0)
      return globalRegistry.get(this);
    const cl = this.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  },
  isOptional() {
    return this.safeParse(undefined).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(fn, ...args) {
    return args.length === 0 ? fn(this) : fn(this, ...args);
  },
  get "~standard"() {
    return hide(this, "~standard", {
      ...standardProps(this),
      jsonSchema: {
        input: createStandardJSONSchemaMethod(this, "input"),
        output: createStandardJSONSchemaMethod(this, "output")
      }
    });
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  },
  parse: function _parse(data, params) {
    return parse3(this, data, params, { callee: _parse });
  },
  parseAsync: async function _parseAsync(data, params) {
    return await parseAsync(this, data, params, { callee: _parseAsync });
  },
  safeParse(data, params) {
    return safeParse(this, data, params);
  },
  async safeParseAsync(data, params) {
    return safeParseAsync(this, data, params);
  },
  get spa() {
    return this?.safeParseAsync;
  },
  set spa(value) {
    own(this, "spa", value);
  },
  validate(data, params) {
    return validate(this, data, params);
  },
  validateAsync(data, params) {
    return validateAsync(this, data, params);
  },
  encode: function _encode(data, params) {
    return encode(this, data, params, { callee: _encode });
  },
  decode: function _decode(data, params) {
    return decode(this, data, params, { callee: _decode });
  },
  encodeAsync: async function _encodeAsync(data, params) {
    return await encodeAsync(this, data, params, { callee: _encodeAsync });
  },
  decodeAsync: async function _decodeAsync(data, params) {
    return await decodeAsync(this, data, params, { callee: _decodeAsync });
  },
  safeEncode(data, params) {
    return safeEncode(this, data, params);
  },
  safeDecode(data, params) {
    return safeDecode(this, data, params);
  },
  async safeEncodeAsync(data, params) {
    return safeEncodeAsync(this, data, params);
  },
  async safeDecodeAsync(data, params) {
    return safeDecodeAsync(this, data, params);
  },
  toJSONSchema(params) {
    return createToJSONSchemaMethod(this, {})(params);
  },
  get description() {
    return globalRegistry.get(this)?.description;
  },
  get _def() {
    return this._zod.def;
  }
});
var _ZodString = /* @__PURE__ */ $constructor("_ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
}, /* @__PURE__ */ derived({
  format: (inst) => aggregateChecks(inst).format ?? null,
  minLength: (inst) => aggregateChecks(inst).minimum ?? null,
  maxLength: (inst) => aggregateChecks(inst).maximum ?? null
}, {
  regex(...args) {
    return this.check(_regex(...args));
  },
  includes(...args) {
    return this.check(_includes(...args));
  },
  startsWith(...args) {
    return this.check(_startsWith(...args));
  },
  endsWith(...args) {
    return this.check(_endsWith(...args));
  },
  min(...args) {
    return this.check(_minLength(...args));
  },
  max(...args) {
    return this.check(_maxLength(...args));
  },
  length(...args) {
    return this.check(_length(...args));
  },
  nonempty(...args) {
    return this.check(_minLength(1, ...args));
  },
  lowercase(params) {
    return this.check(_lowercase(params));
  },
  uppercase(params) {
    return this.check(_uppercase(params));
  },
  trim() {
    return this.check(_trim());
  },
  normalize(...args) {
    return this.check(_normalize(...args));
  },
  toLowerCase() {
    return this.check(_toLowerCase());
  },
  toUpperCase() {
    return this.check(_toUpperCase());
  },
  slugify() {
    return this.check(_slugify());
  }
}));
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
}, {
  email(params) {
    return this.check(_email(ZodEmail, params));
  },
  url(params) {
    return this.check(_url(ZodURL, params));
  },
  jwt(params) {
    return this.check(_jwt(ZodJWT, params));
  },
  emoji(params) {
    return this.check(_emoji2(ZodEmoji, params));
  },
  guid(params) {
    return this.check(_guid(ZodGUID, params));
  },
  uuid(params) {
    return this.check(_uuid(ZodUUID, params));
  },
  uuidv4(params) {
    return this.check(_uuidv4(ZodUUID, params));
  },
  uuidv6(params) {
    return this.check(_uuidv6(ZodUUID, params));
  },
  uuidv7(params) {
    return this.check(_uuidv7(ZodUUID, params));
  },
  nanoid(params) {
    return this.check(_nanoid(ZodNanoID, params));
  },
  cuid(params) {
    return this.check(_cuid(ZodCUID, params));
  },
  cuid2(params) {
    return this.check(_cuid2(ZodCUID2, params));
  },
  ulid(params) {
    return this.check(_ulid(ZodULID, params));
  },
  base64(params) {
    return this.check(_base64(ZodBase64, params));
  },
  base64url(params) {
    return this.check(_base64url(ZodBase64URL, params));
  },
  xid(params) {
    return this.check(_xid(ZodXID, params));
  },
  ksuid(params) {
    return this.check(_ksuid(ZodKSUID, params));
  },
  ipv4(params) {
    return this.check(_ipv4(ZodIPv4, params));
  },
  ipv6(params) {
    return this.check(_ipv6(ZodIPv6, params));
  },
  cidrv4(params) {
    return this.check(_cidrv4(ZodCIDRv4, params));
  },
  cidrv6(params) {
    return this.check(_cidrv6(ZodCIDRv6, params));
  },
  e164(params) {
    return this.check(_e164(ZodE164, params));
  },
  datetime(params) {
    return this.check(_isoDateTime(ZodISODateTime, params));
  },
  date(params) {
    return this.check(_isoDate(ZodISODate, params));
  },
  time(params) {
    return this.check(_isoTime(ZodISOTime, params));
  },
  duration(params) {
    return this.check(_isoDuration(ZodISODuration, params));
  }
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmail = /* @__PURE__ */ $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = /* @__PURE__ */ $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = /* @__PURE__ */ $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = /* @__PURE__ */ $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmoji = /* @__PURE__ */ $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = /* @__PURE__ */ $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = /* @__PURE__ */ $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /* @__PURE__ */ $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = /* @__PURE__ */ $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = /* @__PURE__ */ $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = /* @__PURE__ */ $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /* @__PURE__ */ $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /* @__PURE__ */ $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /* @__PURE__ */ $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /* @__PURE__ */ $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = /* @__PURE__ */ $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /* @__PURE__ */ $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = /* @__PURE__ */ $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = /* @__PURE__ */ $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = /* @__PURE__ */ $constructor("ZodNumber", (inst, def) => {
  $ZodNumber.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
  inst.isFinite = true;
}, /* @__PURE__ */ derived({
  minValue: (inst) => {
    const { minimum, exclusiveMinimum } = aggregateChecks(inst);
    return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
  },
  maxValue: (inst) => {
    const { maximum, exclusiveMaximum } = aggregateChecks(inst);
    return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
  },
  isInt: (inst) => {
    const { isInt, multipleOf } = aggregateChecks(inst);
    return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
  },
  format: (inst) => aggregateChecks(inst).format ?? null
}, {
  gt(value, params) {
    return this.check(_gt(value, params));
  },
  gte(value, params) {
    return this.check(_gte(value, params));
  },
  min(value, params) {
    return this.check(_gte(value, params));
  },
  lt(value, params) {
    return this.check(_lt(value, params));
  },
  lte(value, params) {
    return this.check(_lte(value, params));
  },
  max(value, params) {
    return this.check(_lte(value, params));
  },
  int(params) {
    return this.check(int(params));
  },
  safe(params) {
    return this.check(int(params));
  },
  positive(params) {
    return this.check(_gt(0, params));
  },
  nonnegative(params) {
    return this.check(_gte(0, params));
  },
  negative(params) {
    return this.check(_lt(0, params));
  },
  nonpositive(params) {
    return this.check(_lte(0, params));
  },
  multipleOf(value, params) {
    return this.check(_multipleOf(value, params));
  },
  step(value, params) {
    return this.check(_multipleOf(value, params));
  },
  finite() {
    return this;
  }
}));
var ZodNumberFormat = /* @__PURE__ */ $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodUnknown = /* @__PURE__ */ $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unknownProcessor(inst, ctx, json, params);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = /* @__PURE__ */ $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = /* @__PURE__ */ $constructor("ZodArray", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
}, {
  min(n, params) {
    return this.check(_minLength(n, params));
  },
  nonempty(params) {
    return this.check(_minLength(1, params));
  },
  max(n, params) {
    return this.check(_maxLength(n, params));
  },
  length(n, params) {
    return this.check(_length(n, params));
  },
  unwrap() {
    return this.element;
  }
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
  keyof() {
    return _enum(Object.keys(this._zod.def.shape));
  },
  catchall(catchall) {
    return this.clone(mergeDefs(this._zod.def, { catchall }));
  },
  passthrough() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  loose() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  strict() {
    return this.clone(mergeDefs(this._zod.def, { catchall: never() }));
  },
  strip() {
    return this.clone(mergeDefs(this._zod.def, { catchall: undefined }));
  },
  extend(incoming) {
    return extend(this, incoming);
  },
  safeExtend(incoming) {
    return safeExtend(this, incoming);
  },
  merge(other) {
    return merge(this, other);
  },
  pick(mask) {
    return pick(this, mask);
  },
  omit(mask) {
    return omit(this, mask);
  },
  partial(...args) {
    return partial(ZodOptional, this, args[0]);
  },
  exactPartial(...args) {
    return partial(ZodExactOptional, this, args[0], "exactPartial");
  },
  required(...args) {
    return required(ZodNonOptional, this, args[0]);
  }
});
function strictObject(shape, params) {
  return new ZodObject({
    type: "object",
    shape,
    catchall: never(),
    ...normalizeParams(params)
  });
}
var ZodUnion = /* @__PURE__ */ $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...normalizeParams(params)
  });
}
var ZodDiscriminatedUnion = /* @__PURE__ */ $constructor("ZodDiscriminatedUnion", (inst, def) => {
  ZodUnion.init(inst, def);
  $ZodDiscriminatedUnion.init(inst, def);
});
function discriminatedUnion(discriminator, options, params) {
  return new ZodDiscriminatedUnion({
    type: "union",
    options,
    discriminator,
    ...normalizeParams(params)
  });
}
var ZodIntersection = /* @__PURE__ */ $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodEnum = /* @__PURE__ */ $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
  inst.enum = def.entries;
  inst.options = [...inst._zod.values];
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...normalizeParams(params)
  });
}
var ZodLiteral = /* @__PURE__ */ $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...normalizeParams(params)
  });
}
var ZodTransform = /* @__PURE__ */ $constructor("ZodTransform", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
  inst._zod.parse = (payload, _ctx) => {
    if (_ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    payload.value = output;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = /* @__PURE__ */ $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional2(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodExactOptional = /* @__PURE__ */ $constructor("ZodExactOptional", (inst, def) => {
  $ZodExactOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
  return new ZodExactOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = /* @__PURE__ */ $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = /* @__PURE__ */ $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodPrefault = /* @__PURE__ */ $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodNonOptional = /* @__PURE__ */ $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...normalizeParams(params)
  });
}
var ZodCatch = /* @__PURE__ */ $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : constantCatch(catchValue)
  });
}
var ZodPipe = /* @__PURE__ */ $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
  });
}
var ZodReadonly = /* @__PURE__ */ $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = /* @__PURE__ */ $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
  return _superRefine(fn, params);
}
// workspace/options.ts
var statusValues = { hold: "Hold", todo: "To Do", in_progress: "In Progress", done: "Done" };
var languages = ["ru", "en"];
var defaults = {
  schema_version: 1,
  ui: { language: "ru", theme: "light" },
  cases: { language: "ru", default_status: "todo" },
  board: { statuses: Object.keys(statusValues) }
};

// workspace/settings.ts
var ids = defaults.board.statuses;
var status = _enum(ids);
var language = _enum(languages);
var schema = strictObject({
  schema_version: literal(1),
  ui: strictObject({ language, theme: _enum(["light", "dark"]) }).partial().optional(),
  cases: strictObject({ language: string2().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), default_status: status }).partial().optional(),
  board: strictObject({
    statuses: array(status).length(ids.length).refine((list) => new Set(list).size === ids.length, "Include each status exactly once")
  }).partial().optional()
});
function layer(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info)
    return;
  if (!info.isFile() || info.size > 65536)
    throw Error(`${path}: expected a regular file up to 64 KiB`);
  try {
    const raw = parse(readFileSync(path, "utf8"));
    if (raw.schema_version !== 1)
      throw Error("Expected schema_version = 1");
    for (const [name, value] of Object.entries(raw)) {
      if (value instanceof Date)
        throw Error(`Expected a table for ${name}`);
    }
    const result = schema.safeParse(raw);
    if (!result.success)
      throw Error(prettifyError(result.error));
    return result.data;
  } catch (error) {
    throw Error(`${path}: ${error instanceof Error ? error.message : error}`);
  }
}
function workspaceSettings(root) {
  const file = (dir) => join2(dir, ".shift", "workspace.toml");
  const global = layer(file(homedir()));
  const project = root && file(root) !== file(homedir()) ? layer(file(root)) : undefined;
  return {
    schema_version: defaults.schema_version,
    ui: { ...defaults.ui, ...global?.ui, ...project?.ui },
    cases: { ...defaults.cases, ...global?.cases, ...project?.cases },
    board: { ...defaults.board, ...global?.board, ...project?.board }
  };
}

// workspace/idea-input.ts
var text2 = string2().trim().min(1);
var points = array(text2);
var identity = { id: int().positive(), revision: int().positive() };
var batch = array(discriminatedUnion("action", [
  strictObject({ action: literal("create"), input: strictObject({ text: text2, points: points.optional() }) }),
  strictObject({ action: literal("update"), input: strictObject({ ...identity, text: text2, points }) }),
  strictObject({ action: literal("delete"), input: strictObject(identity) })
]));
function parseIdeaChanges(value) {
  const result = batch.safeParse(value);
  if (!result.success)
    throw Error(`Invalid idea changes. See sft idea save --help.
${prettifyError(result.error)}`);
  return result.data;
}
// workspace/knowledge-links.ts
async function targets(project, wanted) {
  const { root, settings, store } = project;
  const { dirs, maxDepth } = settings.docs;
  const rows = (await readKnowledge(project)).filter(({ name }) => !isMechanism(`${KNOWLEDGE}/${name}`) && linkablePath(`${KNOWLEDGE}/${name}`)).map(({ name, text }) => linkTarget(`${KNOWLEDGE}/${name}`, text));
  for (const path of await docPaths(store, root, dirs, maxDepth)) {
    if (wanted && !wanted.has(path))
      continue;
    if (!linkablePath(path) || path.startsWith(`${KNOWLEDGE}/`) || excludedDoc(settings, path))
      continue;
    const text = await store.read(`${root}/${path}`);
    if (text !== null && frontmatter(text).get("archived") !== "true")
      rows.push(linkTarget(path, text));
  }
  return rows;
}
async function linkView(project, choices = false) {
  const links = await knowledgeLinks(project);
  const items = choices ? await targets(project) : links.length ? await targets(project, new Set(links.map((row) => row.document))) : [];
  return { links: links.map((row) => ({ ...row, problem: linkProblem(row, items) })), ...choices ? { targets: items } : {} };
}
async function changeLink(project, action, input) {
  if (action !== "add" && action !== "remove")
    throw Error("Expected add or remove");
  const { file, topic, document, section = "", id } = input ?? {};
  if (action === "remove") {
    if (typeof id !== "string" || !/^k-[0-9a-f]+$/.test(id))
      throw Error("Choose a link ID from sft links.");
  } else {
    if (typeof file !== "string" || typeof topic !== "string" || typeof document !== "string" || typeof section !== "string")
      throw Error("Choose a knowledge topic and a mapped document or runbook.");
    const problem = linkProblem({ file, topic, document, section }, await targets(project, new Set([document])));
    if (problem)
      throw Error(`${problem}. Choose exact, unique ## headings from the current files.`);
  }
  const kept = await keepRecordsOut(project, "history");
  if ("deny" in kept)
    throw Error(kept.deny);
  return archiveCall(project, action === "remove" ? { action: "link-remove", id } : { action: "link-add", file, topic, document, section });
}
// workspace/record-edit.ts
import { createHash } from "node:crypto";
import { lstatSync as lstatSync2, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join as join3 } from "node:path";
var conflict = "Revision conflict: Markdown changed. Reread the whole document and reapply only the edits still needed.";
function claim2(file) {
  const lock = `${file}.shift-lock`;
  const stage = mkdtempSync(`${lock}-`);
  const token = `${process.pid}-${stage.slice(-6)}`;
  try {
    writeFileSync(join3(stage, token), "");
    try {
      renameSync(stage, lock);
    } catch (error) {
      if (!lstatSync2(lock, { throwIfNoEntry: false })?.isDirectory())
        throw error;
      const names = readdirSync(lock);
      const old = names[0];
      if (old) {
        if (names.length !== 1 || !/^[1-9]\d*-[a-zA-Z0-9]{6}$/.test(old))
          throw Error(conflict);
        try {
          process.kill(Number(old.split("-")[0]), 0);
          throw Error(conflict);
        } catch (cause) {
          if (cause.code !== "ESRCH")
            throw Error(conflict);
        }
        unlinkSync(join3(lock, old));
      }
      rmdirSync(lock);
      renameSync(stage, lock);
    }
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    if (["ENOTEMPTY", "EEXIST", "ENOENT", "EPERM"].includes(error.code ?? ""))
      throw Error(conflict);
    throw error;
  }
  return () => {
    unlinkSync(join3(lock, token));
    try {
      rmdirSync(lock);
    } catch (error) {
      if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(error.code ?? ""))
        throw error;
    }
  };
}
function destination(project, section, id) {
  const { docs, files } = project.settings;
  const path = section === "decisions" ? files.owner : readingPath(id || "", docs.dirs, docs.maxDepth);
  if (!isInside(path) || /[\\:\0]/.test(path) || path.split("/").some((name) => !name || name === ".") || !path.endsWith(".md"))
    throw Error("Invalid Markdown path");
  const owner = path === files.owner;
  const knowledge = dirname(path) === KNOWLEDGE;
  if (path === files.shift || !owner && path === files.glossary)
    throw Error("Read-only record");
  let file = realpathSync(project.root);
  for (const part of path.split("/")) {
    file = join3(file, part);
    const stats = lstatSync2(file, { throwIfNoEntry: false });
    if (stats?.isSymbolicLink() || stats && !(stats.isDirectory() || stats.isFile()))
      throw Error("Linked or invalid Markdown path");
  }
  return { path, owner, knowledge, file };
}
async function editRecord2(project, section, id, change) {
  const { path, file, owner, knowledge } = destination(project, section, id);
  if (!owner && !knowledge)
    return { ...await documentVersion(project, path, change), generatedToc: project.settings.docs.toc };
  const address = `${project.root}/${path}`;
  const base = section === "decisions" ? await project.store.read(address) : await readMapped(project, path);
  if (base === null && await project.store.exists(address, "checked"))
    throw Error("Unreadable owner record");
  if (base?.includes("�") || base?.includes("\x00"))
    throw Error("Expected UTF-8 Markdown");
  const name = project.working?.key(path);
  const record = name && (await project.working?.all())?.[name];
  const version = (text, rev) => createHash("sha256").update(JSON.stringify([path, rev ?? "file", text])).digest("hex");
  const revision = version(base, record ? record.revision : undefined);
  const result = async (text, revision) => ({
    text,
    revision,
    ...knowledge && isMechanism(path) ? { mechanism: await mechanismStatus(project, path, text) } : {}
  });
  if (!change)
    return result(base ?? "", revision);
  if (change.revision !== revision)
    throw Error(conflict);
  if (typeof change.text !== "string" || !change.text.trim() || change.text.includes("\x00"))
    throw Error("Expected nonempty Markdown");
  if (change.text === base)
    return result(base, revision);
  const problem = owner ? checkOwner(change.text) : knowledge ? checkKnowledge({ name: basename(path), text: change.text }) : null;
  if (problem)
    throw Error(problem);
  const text = change.text;
  const release = !record && base !== null ? claim2(file) : undefined;
  try {
    await project.store.write(address, text, base);
  } catch (error) {
    if (error instanceof Error && /changed during initialization|changed\. Reread the whole record/.test(error.message))
      throw Error(conflict);
    throw error;
  } finally {
    release?.();
  }
  const saved = name && (await project.working?.all())?.[name];
  return result(text, version(text, saved ? saved.revision : undefined));
}
// core/src/layout.ts
var DIR2 = ".shift";
var NAMES2 = {
  board: "BOARD.md",
  letter: "letter.md",
  owner: "OWNER.md",
  glossary: "GLOSSARY.md",
  shift: "SHIFT.md",
  settings: "settings.toml",
  knowledge: "knowledge",
  about: "about.md"
};
var BOARD2 = `${DIR2}/${NAMES2.board}`;
var LETTER2 = `${DIR2}/${NAMES2.letter}`;
var SETTINGS2 = `${DIR2}/${NAMES2.settings}`;
var SHIFT_FILE2 = `${DIR2}/${NAMES2.shift}`;
var GLOSSARY2 = `${DIR2}/${NAMES2.glossary}`;
var OWNER2 = `${DIR2}/${NAMES2.owner}`;
var KNOWLEDGE2 = `${DIR2}/${NAMES2.knowledge}`;
var BOARD_SECTIONS2 = ["Goal", "Current focus"];
var EMPTY_BOARD2 = `${BOARD_SECTIONS2.map((name) => `## ${name}

none`).join(`

`)}
`;
var LETTER_SECTIONS2 = ["Where I am", "Next", "Unverified", "Hold"];
var NEXT2 = LETTER_SECTIONS2[1];
var HOLD2 = LETTER_SECTIONS2[3];

// core/src/markdown.ts
var quote2 = (names, separator = ", ") => names.map((name) => `"${name}"`).join(separator);

// core/src/paths.ts
function normalize2(path) {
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
function isInside2(path) {
  return path !== "" && !path.startsWith("/") && !path.split("/").includes("..");
}

// core/src/settings.ts
var PLACEMENTS2 = ["local", "project", "split"];
var KINDS3 = {
  flag: (value) => typeof value === "boolean" ? null : "true or false",
  path: (value) => typeof value === "string" && isInside2(value) ? null : "a path inside the project",
  files: (value) => Array.isArray(value) && value.every(isInside2) ? null : "a list of files inside the project",
  docs: (value) => Array.isArray(value) && value.every(isInside2) ? null : "a list of folders or documents inside the project",
  limit: (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? null : "a safe whole number above 0",
  count: (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? null : "a safe whole number of 0 or more",
  placement: (value) => PLACEMENTS2.includes(value) ? null : `one of ${quote2(PLACEMENTS2)}`
};
var SETTING_KEYS2 = [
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
    key: "hints.progress",
    since: "schema 3",
    kind: "flag",
    at: ["hints", "progress"],
    about: "Show estimated context remaining every 50,000 tokens of growth. Off by default, independent of shift reminders."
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
    about: "List of project-relative directories or individual Markdown files to map and maintain. [] selects Native (use existing docs as written). A nonempty list selects Managed."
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
var MIGRATIONS2 = [migrateUnversioned2, migrateHistoryWindow2, retireTaskLauncher2];
var SETTINGS_SCHEMA2 = MIGRATIONS2.length;
var EXAMPLES2 = {
  knowledge: '"local"',
  "files.owner": `"${OWNER2}"`,
  "files.glossary": `"${GLOSSARY2}"`,
  "docs.max_description": "200",
  "docs.max_lines": "150"
};
var SCHEMA_HELP2 = "Settings format version, maintained by Shift during migration.";
var GENERATED_HELP2 = new Set([SCHEMA_HELP2, ...SETTING_KEYS2.map((key) => key.about)].map((help) => `# Shift: ${help}`));
function commentsOf2(row) {
  const comment = row.raw.slice(withoutComment2(row.raw).length);
  return comment ? [{ raw: comment }] : [];
}
function migrateUnversioned2(sections) {
  const documents = sections.get("docs");
  if (documents)
    sections.set("docs", documents.flatMap((row) => row.name === "max_chars" ? commentsOf2(row) : [row]));
  const files = sections.get("files") ?? [];
  const old = files.find((row) => row.name === "shift");
  if (!old)
    return {};
  const former = old.value === undefined ? null : asPaths2(old.value);
  if (typeof former !== "string" || !isInside2(former))
    return `${SETTINGS2}: \`files.shift\` must be a path inside the project.`;
  files.splice(files.indexOf(old), 1, ...commentsOf2(old));
  if (former === SHIFT_FILE2)
    return {};
  const docs = sections.get("docs") ?? [{ raw: "[docs]" }];
  const exclude = docs.find((row) => row.name === "exclude");
  if (exclude && !Array.isArray(exclude.value))
    return `${SETTINGS2}: \`docs.exclude\` must be a list of files inside the project.`;
  const paths = exclude && Array.isArray(exclude.value) ? exclude.value : [];
  if (!paths.some((path) => (normalize2(path) ?? path) === former)) {
    const value = [...paths, former];
    const array = value.map((path) => /["\\]/.test(path) ? `'${path}'` : `"${path}"`).join(", ");
    const comment = exclude ? exclude.raw.slice(withoutComment2(exclude.raw).length) : "";
    const row = { name: "exclude", value, raw: `exclude = [${array}]${comment ? ` ${comment}` : ""}` };
    if (exclude)
      docs[docs.indexOf(exclude)] = row;
    else
      docs.push(row);
    sections.set("docs", docs);
  }
  return { legacyMap: former };
}
function retireTaskLauncher2(sections) {
  const rows = sections.get("tasks");
  if (rows) {
    const comments = rows.filter((row) => !row.raw.startsWith("# Shift: Prepare the optional tracker on first request")).flatMap(commentsOf2);
    sections.get("")?.push(...comments);
    sections.delete("tasks");
  }
  return {};
}
function migrateHistoryWindow2(sections) {
  const root = sections.get("") ?? [];
  const old = root.find((row) => row.name === "history_limit");
  if (!old)
    return {};
  if (typeof old.value !== "number" || KINDS3.limit(old.value))
    return `${SETTINGS2}: history_limit must be a safe whole number above 0.`;
  const history = sections.get("history") ?? [{ raw: "[history]" }];
  for (const [name, value] of [
    ["full", 1],
    ["brief", Math.min(10, old.value) - 1]
  ]) {
    if (!history.some((row) => row.name === name))
      history.push({ name, value, raw: `${name} = ${value}` });
  }
  root.splice(root.indexOf(old), 1, ...commentsOf2(old));
  sections.set("history", history);
  return {};
}
var TABLES2 = new Set(SETTING_KEYS2.flatMap(({ key }) => key.includes(".") ? [key.slice(0, key.indexOf("."))] : []));
var PATH_KINDS2 = new Set(["path", "files", "docs"]);
function asPaths2(value) {
  const one = (path) => path.startsWith("/") ? path : normalize2(path) ?? path;
  return typeof value === "string" ? one(value) : Array.isArray(value) ? value.map(one) : value;
}
function withoutComment2(line) {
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

// core/src/saved.ts
var ARCHIVE_DB2 = `${DIR2}/history.db`;

// core/src/records.ts
function decisionScope2(line) {
  const match = /^(\[tasks [\w.-]+(?:, [\w.-]+)*\] · )?(?:Permanent(?: (main|worker|all))?|Until (\S.*))$/.exec(line);
  if (!match)
    return null;
  return { tasks: match[1] ?? "", recipient: match[2] ?? "all", until: match[3] ?? "" };
}

// workspace/decisions.ts
var belongs = (rule, page) => !!rule.until === (page === "temporary");
function grouped2() {
  const groups = [];
  function add(heading) {
    const group = { heading, rules: [] };
    groups.push(group);
    return group;
  }
  return { groups, add };
}
function parse5(source) {
  const { groups, add } = grouped2();
  let group = add("");
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const title = lines[0]?.startsWith("# ") ? lines.shift() ?? "" : "";
  if (lines.at(-1) === "none" && lines.slice(0, -1).every((line) => line.startsWith("## ")))
    lines.pop();
  for (let i = 0;i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("## ")) {
      group = add(line);
      continue;
    }
    const match = decisionScope2(lines[++i] ?? "");
    if (!line.startsWith("- ") || !match)
      return null;
    group.rules.push({ text: line.slice(2), ...match });
  }
  return { title, groups };
}
function format(group, write) {
  return [group.heading, group.rules.map(write).join(`
`)].filter(Boolean).join(`

`);
}
function sharedRecipient(rules) {
  const first = rules[0];
  return first && rules.every((value) => value === first) ? first : "all";
}
var hardBreak = ["  ", "  "].join(`
`);
function decisionPage(source, page, cli = false) {
  const record = parse5(source);
  if (!record)
    return null;
  return record.groups.map((group) => {
    const rules = group.rules.filter((rule) => belongs(rule, page));
    if (!rules.length)
      return "";
    return format({ ...group, rules }, (rule) => `- ${cli && rule.recipient !== "all" ? `[${rule.recipient}] · ` : ""}${rule.tasks}${rule.text}${rule.until ? `${hardBreak}${cli ? "Until " : ""}${rule.until}` : ""}`);
  }).filter(Boolean).join(`

`);
}

class DecisionError extends Error {
  problem;
  rule;
  constructor(problem, rule = "") {
    super(problem === "legacy" ? "Convert the existing OWNER record before editing a category." : problem === "condition" ? `Supply an end condition for "${rule}".` : `Invalid decision "${rule}".`);
    this.problem = problem;
    this.rule = rule;
  }
}
function writeRecord(source, title, groups) {
  const body = groups.filter((group) => group.rules.length).map((group) => format(group, (rule) => `- ${rule.text}
  ${rule.tasks}${rule.until ? `Until ${rule.until}` : rule.recipient === "all" ? "Permanent" : `Permanent ${rule.recipient}`}`)).join(`

`);
  const text = [title, body || "none"].filter(Boolean).join(`

`) + (source.endsWith(`
`) ? `
` : "");
  return source.includes(`\r
`) ? text.replaceAll(`
`, `\r
`) : text;
}
function addDecision(source, page, heading, text, until, recipient) {
  if (recipient !== undefined && (page !== "permanent" || !["main", "worker", "all"].includes(recipient)))
    throw Error("Use --recipient main, all or worker on permanent rules only.");
  const setting = text === undefined && recipient !== undefined;
  if (!heading?.trim() || !setting && !text?.trim() || [heading, text, until].some((part) => /[\r\n]/.test(part ?? "")))
    throw Error("Supply a single-line group, rule and condition.");
  if (page === "permanent" && until !== undefined)
    throw Error("Only temporary rules accept --until.");
  if (page === "temporary" && !until?.trim())
    throw new DecisionError("condition", text);
  const record = parse5(source);
  if (!record)
    throw new DecisionError("legacy");
  const name = `## ${heading.trim()}`;
  const matches = record.groups.filter((item) => item.heading === name);
  if (matches.length > 1)
    throw Error("Choose a unique group name.");
  let group = matches[0];
  if (setting && !group?.rules.some((rule) => !rule.until))
    throw Error("No permanent rules in this group.");
  if (!group) {
    group = { heading: name, rules: [] };
    record.groups.push(group);
  }
  const permanent = group.rules.filter((rule) => !rule.until);
  const current = permanent.length ? sharedRecipient(permanent.map((rule) => rule.recipient)) : undefined;
  if (text !== undefined && recipient && current && current !== recipient)
    throw Error("Change the group recipient with --group and --recipient before adding a rule.");
  const selected = recipient ?? current ?? "all";
  if (page === "permanent")
    for (const rule of permanent)
      rule.recipient = selected;
  if (text !== undefined)
    group.rules.push({ text: text.trim(), tasks: "", recipient: page === "permanent" ? selected : "all", until: until?.trim() || "" });
  return writeRecord(source, record.title, record.groups);
}
// workspace/project.ts
var disk = {
  ...nodeStore,
  archive: async (root, request) => {
    const parent = resolve2(import.meta.dirname, "..");
    const bin = existsSync(join4(parent, "archive/cli.mjs")) ? join4(parent, "archive/cli.mjs") : join4(parent, "runtime/archive/cli.mjs");
    const proc = promisify2(execFile2)(process.execPath, [bin, join4(root, ".shift/history.db")], {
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
    if (existsSync(join4(path, ".shift"))) {
      const project = await loadProject(disk, path);
      if (project.started)
        return project.settings.enabled && !project.problem ? project : null;
    }
    if (exact || dirname3(path) === path || existsSync(join4(path, ".git")))
      return null;
  }
}
function currentRecords(project) {
  const { files } = project.settings;
  return [
    { name: NAMES.shift, path: files.shift },
    { name: NAMES.glossary, path: files.glossary },
    { name: NAMES.board, path: BOARD }
  ];
}
async function currentText(project, path) {
  const { root, working } = project;
  const visible = (text) => path === project.settings.files.shift ? visibleMap(project, text) : text;
  const privatePaths = [LETTER, OWNER, project.settings.files.owner];
  if (privatePaths.some((name) => resolve2(root, name) === resolve2(root, path)))
    return null;
  const key = working?.key(path);
  if (working && key) {
    const saved = (await working.all())[key];
    if (saved)
      return visible(saved.text);
  }
  try {
    const target = await realpath2(join4(root, path === BOARD ? project.store.boardPath ?? BOARD : path));
    const local = relative(await realpath2(root), target);
    if (isAbsolute(local) || local.startsWith(`..${sep}`) || !/\.(md|markdown)$/i.test(target) || !(await stat2(target)).isFile())
      return null;
    const file = await open2(target, "r");
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile())
        return null;
      for (const name of privatePaths) {
        const other = statSync(join4(root, name), { bigint: true, throwIfNoEntry: false });
        if (other && info.dev === other.dev && info.ino === other.ino)
          return null;
      }
      return visible(await file.readFile("utf8"));
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
async function currentView(project, section, key) {
  const records = currentRecords(project);
  const name = section === "map" ? NAMES.shift : section === "glossary" ? NAMES.glossary : key;
  if (name != null) {
    const item = records.find((record) => record.name === recordName(name));
    const text = item ? await currentText(project, item.path) : null;
    if (text === null && section === "records")
      throw Error("Unknown Shift record. Run sft records to list available names.");
    return name === NAMES.shift && text ? presentedMap(project, text) : text ?? "";
  }
  const texts = await Promise.all(records.map((item) => currentText(project, item.path)));
  const available = records.filter((_, index) => texts[index] !== null);
  return section === "navigation" ? { map: texts[0] ? await presentedMap(project, texts[0]) : "", records: available, glossaryPath: project.settings.files.glossary } : available;
}
async function sessionPreview(project, section, role) {
  const map = section === "map";
  const path = map ? project.settings.files.shift : project.settings.files.owner;
  const allowed = role === "worker" ? workerAccess(project) : undefined;
  if (allowed && !await allowed(path, false))
    throw Error("Record unavailable");
  const text = map ? await currentText(project, path) : await project.store.read(join(project.root, path));
  if (text === null)
    throw Error("Record unavailable");
  return map ? presentedMap(project, text, allowed) : ownerForSession(text, role);
}
function discardShift(project, id, revision) {
  if (!isSaved(id) || !revision || typeof revision !== "string")
    throw Error("Invalid shift ID");
  return archiveCall(project, { action: "discard", id, revision });
}
async function projectView(project, section, key, heading) {
  const { root } = project;
  if (section === "sizes")
    return contextSizes(project, { role: key === "worker" ? "worker" : "main" });
  if (section === "settings")
    return workspaceSettings(root);
  if (section === "history")
    return key ? readSaved(project, key, undefined, "cleanup") : (await savedEntries(project)).map(({ id, state, about }) => ({ id, state, about }));
  if (section === "document" && key)
    return readMapped(project, key, heading);
  if (section === "contexts")
    return JSON.parse(await disk.archive(root, JSON.stringify(key ? { action: "context-read", id: key } : { action: "context-list", limit: 100 })));
  const read = (path) => project.store.read(join(root, path));
  const { files } = project.settings;
  if (section === "decisions")
    return await read(files.owner) ?? "";
  if (["map", "navigation", "glossary", "records"].includes(section))
    return currentView(project, section, key);
  throw Error("Unknown project view");
}
export {
  addDecision,
  changeLink,
  decisionPage,
  discardShift,
  editRecord2 as editRecord,
  linkView,
  parseIdeaChanges,
  projectView,
  sessionPreview,
  statusValues,
  workspaceProject,
  workspaceSettings
};
