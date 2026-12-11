// workspace/web/ui.js
var $ = (id) => document.getElementById(id);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text)
    node.textContent = text;
  if (cls)
    node.className = cls;
  return node;
}
var paths = {
  board: "M3 4h18v16H3z M9 4v16 M15 4v16",
  list: "M9 5h12 M9 12h12 M9 19h12 M3 5h1 M3 12h1 M3 19h1",
  tasks: "M8 5H5v16h14V5h-3 M9 3h6v4H9z M9 13l2 2 4-4",
  archive: "M3 4h18v4H3z M5 8v12h14V8 M10 12h4",
  folder: "M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v10H3z",
  file: "M6 3h8l5 5v13H6z M14 3v6h5 M9 13h7 M9 17h5",
  check: "M4 12l5 5L20 6",
  shield: "M12 2l8 4v6q0 6-8 10-8-4-8-10V6z M9 12l2 2 4-4",
  history: "M3 4v6h6 M3 10a9 9 0 1 1 2 8 M12 7v6l4 2",
  chat: "M4 4h16v13H9l-5 4z M8 9h8 M8 13h5",
  projects: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  left: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  menu: "M3 6h18 M3 12h18 M3 18h18",
  moon: "M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M5 19l1-1 M18 6l1-1",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
  plus: "M5 12h14 M12 5v14",
  close: "M6 6l12 12 M18 6L6 18",
  edit: "M14 5l5 5 M4 20l5-1L21 7l-5-5L4 14z",
  copy: "M9 9h12v12H9z M15 6V3H3v12h3"
};
function icon(key) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[key]);
  svg.append(path);
  return svg;
}
async function run(action) {
  const alert = $("modal-error") || $("error");
  alert.textContent = "";
  try {
    await action();
  } catch (error) {
    alert.textContent = error.message.startsWith("Revision conflict") ? "Дело уже изменено. Скопируйте свои правки и откройте карточку заново." : error.message;
    alert.scrollIntoView({ block: "nearest" });
  }
}
function button(text, action, symbol, cls) {
  const b = el("button", text, cls);
  if (symbol)
    b.prepend(icon(symbol));
  b.onclick = async () => {
    if (b.disabled)
      return;
    b.disabled = true;
    try {
      await run(action);
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
function tool(label, action, symbol) {
  const b = button("", action, symbol, "tool");
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}
function select(label, options, value, change) {
  const node = el("select");
  node.setAttribute("aria-label", label);
  for (const [key, name] of Object.entries(options))
    node.append(new Option(name, key));
  node.value = value;
  node.onchange = () => change(node.value);
  return node;
}
async function api(path, data) {
  return (await request(path, data)).data;
}
async function request(path, data, etag) {
  const res = await fetch(`/api/${path}`, {
    method: data ? "POST" : "GET",
    headers: data ? { "Content-Type": "application/json" } : etag ? { "If-None-Match": etag } : undefined,
    body: data ? JSON.stringify(data) : undefined
  });
  if (res.status === 304)
    return null;
  const result = await res.json();
  if (!res.ok)
    throw Error(result.error);
  return { data: result, etag: res.headers.get("ETag") };
}
var date = (value) => new Date(value).toLocaleString("ru", { dateStyle: "short", timeStyle: "short" });
function heading(title, ...actions) {
  const head = el("div", "", "heading");
  head.append(el("h2", title), ...actions);
  return head;
}

// workspace/web/board.js
var names = { Hold: "Отложено", "To Do": "К работе", "In Progress": "В работе", Done: "Готово" };
var views = { cases: "Канбан-доска", list: "Все дела", archive: "Архив" };
function card(row, open) {
  const b = button("", () => open(row.id), null, "card");
  b.title = row.title;
  const top = el("div", row.id, "meta");
  if (row.total) {
    const n = row.done;
    const progress = el("span", `${n}/${row.total}`, "progress");
    progress.prepend(icon(n === row.total ? "check" : "tasks"));
    top.append(progress);
  }
  b.append(top, el("strong", row.title));
  const info = el("div", "", "meta details");
  if (row.updatedAt)
    info.append(el("span", date(row.updatedAt)));
  if (row.commentCount) {
    const comments = el("span", String(row.commentCount));
    comments.prepend(icon("chat"));
    info.append(comments);
  }
  if (row.shiftId)
    info.append(icon("history"));
  if (info.childNodes.length)
    b.append(info);
  return b;
}
function renderBoard(content, page, data, filters, open, move) {
  const board = page === "cases";
  const head = heading(views[page]);
  if (page !== "archive")
    head.append(button("Новое дело", () => open(null), "plus", "primary"));
  const tools = el("div", "", "filters"), group = el("div", "", "group");
  const body = el("div");
  function filter(key, label, choices) {
    return select(label, choices, filters[key] || "", (v) => {
      filters[key] = v;
      draw();
    });
  }
  for (const [v, label] of [
    ["", "Все дела"],
    ["open", "Незавершенные"]
  ]) {
    const toggle = button(label, () => {
      filters.state = v;
      draw();
    });
    toggle.dataset.state = v;
    group.append(toggle);
  }
  tools.append(group);
  if (!board)
    tools.append(filter("status", "Статус", { "": "Все статусы", ...names }));
  tools.append(filter("criteria", "Критерии", { "": "Все критерии", any: "С критериями", todo: "Не все выполнены", none: "Без критериев" }), filter("link", "Связь со сдвигом", { "": "Все связи", yes: "Со сдвигом", no: "Без сдвига" }), filter("order", "Сортировка", { "": "По номеру", recent: "По обновлению", title: "По названию" }));
  content.append(head, tools, body);
  function draw() {
    for (const tab of group.children)
      tab.setAttribute("aria-pressed", String(tab.dataset.state === (filters.state || "")));
    const rows = data.filter((row) => {
      if (filters.state && row.status === "Done")
        return false;
      if (!board && filters.status && row.status !== filters.status)
        return false;
      if (filters.link && !!row.shiftId !== (filters.link === "yes"))
        return false;
      return !filters.criteria || (filters.criteria === "todo" ? row.done < row.total : !!row.total === (filters.criteria === "any"));
    });
    rows.sort((a, b) => filters.order === "title" ? a.title.localeCompare(b.title, "ru") : filters.order === "recent" ? (b.updatedAt || "").localeCompare(a.updatedAt || "") : a.id.localeCompare(b.id, "en", { numeric: true }));
    body.replaceChildren();
    if (rows.length < data.length) {
      body.append(button(`Сбросить фильтры (${rows.length} из ${data.length})`, () => {
        for (const k in filters)
          delete filters[k];
        for (const s of tools.querySelectorAll("select"))
          s.value = "";
        draw();
      }, "close", "reset"));
    }
    if (!board) {
      for (const row of rows) {
        const b = button("", () => open(row.id), null, "entry");
        b.append(el("small", row.id), el("strong", row.title), el("span", names[row.status], "tag"));
        body.append(b);
      }
      if (!rows.length)
        body.append(el("p", data.length ? "Нет подходящих дел" : "Здесь пока нет дел", "empty"));
      return;
    }
    const grid = el("div", "", "board");
    let dragging;
    for (const [status, label] of Object.entries(names)) {
      const items = rows.filter((row) => row.status === status);
      const column = el("section", "", "column"), title = el("h3", label);
      column.dataset.status = status;
      column.classList.toggle("occupied", !!items.length);
      title.append(el("span", String(items.length), "count"));
      column.append(title);
      if (!items.length)
        column.append(el("p", "Пусто", "empty"));
      for (const row of items) {
        const b = card(row, open);
        b.draggable = true;
        b.ondragstart = (e) => {
          dragging = row;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", row.id);
        };
        b.ondragend = () => {
          dragging = null;
          for (const c of grid.children)
            c.classList.remove("drop");
        };
        column.append(b);
      }
      column.ondragover = (e) => {
        if (!dragging || dragging.status === status)
          return;
        e.preventDefault();
        column.classList.add("drop");
      };
      column.ondragleave = (e) => {
        if (!column.contains(e.relatedTarget))
          column.classList.remove("drop");
      };
      column.ondrop = (e) => {
        e.preventDefault();
        column.classList.remove("drop");
        const row = dragging;
        if (row && row.status !== status)
          run(() => move(row, status));
      };
      grid.append(column);
    }
    body.append(grid);
  }
  draw();
}
function statusField(value, change) {
  return select("Статус", names, value, change);
}

// workspace/criteria.mjs
function criteria(text) {
  return text.split(/\r?\n/).map((line, index) => {
    const match = /^(\s*(?:[-*] )?)(?:\[([xX ])\]\s*)?([\s\S]*)$/.exec(line);
    return { index, prefix: match[1], done: match[2]?.toLowerCase() === "x", text: match[3] };
  }).filter((item) => item.text.trim());
}

// workspace/web/editor.js
function changedFields(controls, initial) {
  const changes = {};
  for (const [key, control] of Object.entries(controls)) {
    if (control.value !== initial[key])
      changes[key] = control.value;
  }
  return changes;
}
function editor(row, { save, comment, close, openShift, projects }) {
  const dialog = el("section", "", "dialog");
  dialog.setAttribute("role", "dialog");
  const error = el("p");
  error.id = "modal-error";
  error.setAttribute("role", "alert");
  const columns = el("div", "", "columns"), left = el("div"), right = el("div");
  const actions = heading(row ? `${row.id} — ${row.title}` : "Новое дело");
  dialog.setAttribute("aria-label", row?.id || "Новое дело");
  columns.append(left, right);
  dialog.append(actions, error, columns);
  const initial = {}, controls = {};
  let busy = false, noteInput;
  dialog.classList.toggle("editing", !row);
  dialog.setAttribute("aria-modal", "true");
  function group(container, label) {
    const box = el("section", "", "panel");
    if (label)
      box.append(el("h3", label));
    container.append(box);
    return box;
  }
  function field(container, key, label, lines = 0) {
    const box = group(container);
    const title = el("label", label), input = el(lines ? "textarea" : "input");
    input.value = row?.[key] || "";
    if (lines)
      input.rows = lines;
    controls[key] = input;
    title.append(input);
    if (lines && container === left) {
      box.append(el("h3", label, "preview"));
      if (key !== "criteria" || !criteria(input.value).length)
        box.append(el("div", input.value, "readout"));
    }
    box.append(title);
    return box;
  }
  async function persist(changes) {
    if (busy)
      return;
    busy = true;
    try {
      await save(row, changes, dialog);
    } finally {
      busy = false;
    }
  }
  const commit = button(row ? "Сохранить" : "Создать", () => {
    if (!controls.title.value.trim()) {
      controls.title.focus();
      throw Error("Укажите название дела.");
    }
    const changes = changedFields(controls, initial);
    if (row && !Object.keys(changes).length)
      return close();
    return persist(changes);
  }, "check", "primary");
  actions.append(tool("К проектам с черновиком", projects, "projects"));
  if (row) {
    const archive = button(row.archived ? "На доску" : "В архив", () => persist({ archived: !row.archived }), "archive", "outline");
    const change = button("Изменить", () => {
      dialog.classList.add("editing");
      change.remove();
      archive.remove();
      controls.description.focus();
    }, "edit", "outline");
    actions.append(archive, change);
    dialog.addEventListener("input", (e) => {
      if (e.target !== noteInput)
        archive.disabled = true;
    });
  } else
    actions.append(button("Отмена", close, "close", "outline"));
  actions.append(commit, tool("Закрыть", close, "close"));
  if (row) {
    if (row.createdAt || row.updatedAt) {
      const dates = group(right);
      if (row.createdAt)
        dates.append(el("div", `Создано · ${date(row.createdAt)}`));
      if (row.updatedAt)
        dates.append(el("div", `Обновлено · ${date(row.updatedAt)}`));
      dates.classList.add("dates");
    }
    field(right, "title", "Название");
  } else
    field(left, "title", "Название");
  const status = group(right, "Статус");
  controls.status = statusField(row?.status ?? "To Do", () => {});
  status.append(controls.status);
  field(right, "source", "Источник", 2);
  const link = field(right, "shiftId", "Связанный сдвиг");
  if (row?.shiftId)
    link.append(button("Открыть сдвиг", () => openShift(row.shiftId), "history", "link"));
  field(left, "description", "Описание", row ? 5 : 8);
  const checks = field(left, "criteria", "Критерии приемки", 3);
  const list = el("div", "", "checklist");
  checks.append(list);
  function refresh() {
    list.replaceChildren();
    for (const item of criteria(controls.criteria.value)) {
      const label = el("label", item.text), check = el("input");
      check.setAttribute("type", "checkbox");
      check.checked = item.done;
      check.onchange = () => {
        const lines = controls.criteria.value.split(`
`);
        lines[item.index] = item.prefix + (check.checked ? "[x] " : "[ ] ") + item.text;
        controls.criteria.value = lines.join(`
`);
      };
      label.prepend(check);
      list.append(label);
    }
  }
  refresh();
  controls.criteria.placeholder = "По одному критерию на строку";
  field(left, "decision", "Решения по делу", 3);
  const summary = field(left, "summary", "Итог", 3);
  const copy = button("Скопировать итог", async () => {
    await navigator.clipboard.writeText(controls.summary.value);
    copy.textContent = "Скопировано";
  }, "copy", "link");
  controls.summary.oninput = () => {
    copy.disabled = !controls.summary.value;
    copy.textContent = "Скопировать итог";
  };
  copy.disabled = !controls.summary.value;
  summary.append(copy);
  if (row) {
    let append = function(c) {
      feed.append(el("small", date(c.at)), el("p", c.text));
    };
    const notes = group(left, "Комментарии");
    const feed = el("div");
    for (const note of row.comments)
      append(note);
    const input = el("textarea");
    noteInput = input;
    input.placeholder = "Новый комментарий";
    input.setAttribute("aria-label", input.placeholder);
    notes.append(feed, input, button("Добавить комментарий", async () => {
      const text = input.value;
      if (!text.trim())
        throw Error("Введите комментарий.");
      const fresh = await comment(row.id, text);
      if (fresh.revision === row.revision + 1)
        row.revision = fresh.revision;
      append(fresh.comments.at(-1));
      if (text === input.value)
        input.value = "";
    }, "plus", "outline"));
  }
  if (row)
    for (const [key, control] of Object.entries(controls))
      initial[key] = control.value;
  return dialog;
}

// core/src/layout.ts
var MOD = "shift";
var START_TOOL = "shift_start";
var RECORD_TOOL = "shift_record";
var GUIDE_TOOL = "shift_guide";
var RESUME_COMMAND = "unshift";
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
var KNOWLEDGE = `${DIR}/${NAMES.knowledge}`;
var BOARD_SECTIONS = ["Goal", "Current focus"];
var EMPTY_BOARD = `${BOARD_SECTIONS.map((name) => `## ${name}

none`).join(`

`)}
`;
var LETTER_SECTIONS = ["Where I am", "Next", "Unverified", "Hold"];
var NEXT = LETTER_SECTIONS[1];
var HOLD = LETTER_SECTIONS[3];

// core/src/markdown.ts
var FENCE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/;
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
var quote = (names, separator = ", ") => names.map((name) => `"${name}"`).join(separator);

// core/src/paths.ts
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
function isInside(path) {
  return path !== "" && !path.startsWith("/") && !path.split("/").includes("..");
}

// core/src/texts/prompts.ts
var GUIDE_KNOWN = `You have shifted here before: use ${GUIDE_TOOL} for a specific record format or refusal.`;
var WAKE = `The shift is done and your letter is above. Continue from "${NEXT}".`;
var RESUME_GO = `<${MOD} note="from the mod after /${RESUME_COMMAND}">Pick up from the shift above: continue from "${NEXT}".</${MOD}>`;
var NOT_STARTED = `Shift is not started in this project. Its tools work only after ${START_TOOL}, which is for the owner's explicit request to start using Shift here.`;
var OFF_START = `Shift is off in this project: ${SETTINGS} has enabled = false. It is the owner's switch — ask them to turn it on.`;
var STARTED = `Shift is started in this project: ${BOARD} is an empty board. Its other tools are shown from your next message on; until then go by the instructions below. Read the board — it says "none" — and write the current goal and focus into it as soon as ${RECORD_TOOL} is available, then go on with the owner's task. Starting Shift is not a reason to write a letter, to shift or to prepare the task tracker.`;
var NO_BOARD = `Shift is already running in this project, and it has no board; the start wrote nothing. Create ${BOARD} with the current goal and focus — the format is in ${GUIDE_TOOL}, section "records" — then go on. Its instructions and current records follow.`;
var DISABLED = `Shift is off in this project: ${SETTINGS} has enabled = false.`;
var NOT_IGNORED = `${DIR}/ could not be excluded from this project's git. Check the local exclude file and any overriding rules. Add "${DIR}/" to the project's .gitignore, or ask the owner to set commit = true in ${SETTINGS}, and call again.`;

// core/src/settings.ts
var PLACEMENTS = ["local", "project", "split"];
var KINDS = {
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
  if (typeof old.value !== "number" || KINDS.limit(old.value))
    return `${SETTINGS}: history_limit must be a safe whole number above 0.`;
  const history2 = sections.get("history") ?? [{ raw: "[history]" }];
  for (const [name, value] of [
    ["full", 1],
    ["brief", Math.min(10, old.value) - 1]
  ]) {
    if (!history2.some((row) => row.name === name))
      history2.push({ name, value, raw: `${name} = ${value}` });
  }
  root.splice(root.indexOf(old), 1, ...commentsOf(old));
  sections.set("history", history2);
  return {};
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

// core/src/saved.ts
var ARCHIVE_DB = `${DIR}/history.db`;

// core/src/docs.ts
var MAP_START = `<!-- ${MOD}:docs — generated from document descriptions, ## headings and shift:summary comments -->`;
var MAP_END = `<!-- /${MOD}:docs -->`;
function mapBounds(lines) {
  const opener = `${MAP_START.slice(0, MAP_START.indexOf(" — "))} — `;
  const start = lineOutside(lines, (line) => {
    const trimmed = line.trim();
    return trimmed.startsWith(opener) && trimmed.indexOf("-->") === trimmed.length - 3;
  });
  const end = start === -1 ? -1 : lineOutside(lines, (line) => line.trim() === MAP_END, start + 1);
  return { start, end };
}

// workspace/web/records.js
function mapLinks(text) {
  const lines = text.split(`
`), { start, end } = mapBounds(lines);
  let path;
  return lines.map((line, i) => {
    if (i <= start || i >= end)
      return { line };
    const file = /^- `([^`]+)`/.exec(line);
    if (file)
      path = file[1];
    else if (line.trim() && !line.startsWith(" "))
      path = null;
    const section = path && /^ {2}- (.+?)\\?$/.exec(line)?.[1];
    return file || section ? { line, path, section } : { line };
  });
}
function renderMap(text, open) {
  const body = el("pre");
  for (const { line, path, section } of mapLinks(text)) {
    if (!path) {
      body.append(`${line}
`);
      continue;
    }
    const label = section || path;
    const at = line.indexOf(label);
    body.append(line.slice(0, at), button(label, () => open(path, section)), `${line.slice(at + label.length)}
`);
  }
  return body;
}
function renderRecords(content, key, data, open) {
  if (key === "decisions") {
    content.append(heading("Решения владельца"), el("pre", data || "Правила пока не записаны."));
  } else if (key === "map") {
    content.append(heading("Документация"), renderMap(data || "Карта пока не составлена.", open.document));
  } else if (key === "contexts") {
    content.append(heading("Контекст сессий"));
    if (!data.length)
      content.append(el("p", "В этом проекте пока нет сохраненного контекста сессий.", "empty"));
    for (const item of data) {
      const b = button("", () => open.context(item.id), null, "entry context");
      const main = el("div");
      main.append(el("strong", [item.kind === "read" ? "Чтение" : "Контекст", item.host, item.role].join(" · ")), el("small", [item.session, item.path, item.heading].filter(Boolean).join(" · ")));
      b.append(main, el("small", date(item.at)));
      content.append(b);
    }
  } else if (key === "history") {
    content.append(heading("Сдвиги"));
    if (!data.length)
      content.append(el("p", "Сохраненных сдвигов пока нет.", "empty"));
    for (const row of data) {
      const b = button("", () => open.shift(row.id), null, "entry shift");
      b.append(el("strong", row.id), el("span", row.about));
      content.append(b);
    }
  }
}
function renderContext(content, snapshot) {
  if (!snapshot)
    throw Error("Снимок больше не хранится.");
  content.append(heading(snapshot.kind === "read" ? "Чтение через shift_read" : "Контекст сессии"), el("p", [snapshot.host, snapshot.role, snapshot.session].join(" · ")), el("small", `${snapshot.source} · ${date(snapshot.at)}`));
  if (snapshot.kind === "read") {
    content.append(el("h3", [snapshot.path, snapshot.heading].filter(Boolean).join(" · ")), el("pre", snapshot.text));
    return;
  }
  for (const [name, label] of Object.entries({ doctrine: "Инструкция", files: "Записи", map: "Карта" }))
    if (snapshot[name])
      content.append(el("h3", label), el("pre", snapshot[name]));
}
function renderShift(content, snap, open) {
  content.append(heading(snap.id), el("pre", snap.about), el("p", snap.receipt ? `Адаптер подтвердил получение письма · ${snap.receipt.session} · ${snap.receipt.at}` : "Подтверждение доставки письма отсутствует."));
  for (const [name, text] of Object.entries(snap.files)) {
    const body = el("pre", text);
    if (name === "letter.md") {
      body.replaceChildren();
      for (const part of text.split(/(\bCASE-[1-9]\d*\b)/g)) {
        body.append(/^CASE-[1-9]\d*$/.test(part) ? button(part, () => open(part)) : part);
      }
    }
    content.append(el("h3", name), body);
  }
}

// workspace/web/main.js
var content = $("content");
var nav = $("nav");
var overlay = $("overlay");
var opened = new Map(JSON.parse(sessionStorage.getItem("open-projects") || "[]"));
var drafts = new Map;
var folded = new Set;
var narrow = matchMedia("(max-width: 800px)");
var known = [];
var selected;
var page;
var generation = 0;
var live;
var refreshing = false;
var filters = {};
var query = "";
var boardPath = "cases?view=board";
var boards = ["cases", "list", "archive"];
var searchTimer;
var initialId = new URLSearchParams(location.search).get("project");
var endpoint = (section) => `project/${selected}/${section}`;
var search = el("input");
search.setAttribute("type", "search");
search.setAttribute("aria-label", "Поиск по проекту");
search.placeholder = "Поиск (Ctrl+K)…";
$("search").append(icon("search"), search);
$("foot").append(button("Проекты", overview, "projects"), el("small", "Shift"));
var toggle = tool("Свернуть меню", () => {
  document.body.classList.toggle(narrow.matches ? "expanded" : "collapsed");
  updateMenu();
}, "left");
function updateMenu() {
  const closed = narrow.matches ? !document.body.classList.contains("expanded") : document.body.classList.contains("collapsed");
  toggle.setAttribute("aria-expanded", String(!closed));
  toggle.title = closed ? "Открыть меню" : "Свернуть меню";
  toggle.setAttribute("aria-label", toggle.title);
  toggle.replaceChildren(icon(narrow.matches ? "menu" : closed ? "right" : "left"));
}
narrow.onchange = updateMenu;
$("collapse").append(toggle);
updateMenu();
function theme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme").replaceChildren(tool(dark ? "Светлая тема" : "Темная тема", () => {
    localStorage.setItem("theme", dark ? "light" : "dark");
    theme(!dark);
  }, dark ? "sun" : "moon"));
}
theme(localStorage.getItem("theme") === "dark");
function clearSearch() {
  clearTimeout(searchTimer);
  query = "";
  search.value = "";
  $("results")?.remove();
}
function dismissMenu() {
  clearSearch();
  document.body.classList.remove("expanded");
  updateMenu();
}
function frame() {
  const project = known.find((p) => p.id === selected);
  const title = project?.name || "Проекты";
  $("project-name").textContent = title;
  document.title = `${title} · Shift`;
  history.replaceState(null, "", project ? `/?project=${project.id}` : "/");
  const strip = $("open-projects");
  strip.replaceChildren();
  for (const id of opened.keys()) {
    const item = known.find((p) => p.id === id);
    if (item && item !== project) {
      const tab = button(item.name, () => activate(id), "folder");
      tab.title = item.root;
      strip.append(tab);
    }
  }
  if (!project) {
    nav.replaceChildren(el("h3", "Проекты"));
    for (const item of known)
      nav.append(button(item.name, () => activate(item.id), "folder"));
    return;
  }
  const active = nav.querySelectorAll("[data-page]");
  for (const tab of active)
    tab.setAttribute("aria-current", String(tab.dataset.page === page));
}
var docs = [];
var rules = [];
var cases = [];
function group(label, symbol, count, children) {
  const box = el("div", "", "tree");
  const head = button(`${label} (${count})`, () => {
    if (folded.has(label))
      folded.delete(label);
    else
      folded.add(label);
    sidebar();
  }, symbol, "tree-head");
  head.prepend(icon(folded.has(label) ? "right" : "down"));
  head.setAttribute("aria-expanded", String(!folded.has(label)));
  box.append(head);
  if (!folded.has(label))
    box.append(...children);
  return box;
}
function sidebar() {
  if (!selected)
    return;
  const tasks = el("h3", `Дела (${cases.length})`);
  tasks.prepend(icon("tasks"));
  nav.replaceChildren(tasks);
  function tab(key, title, symbol) {
    const b = button(title, () => show(key), symbol);
    b.dataset.page = key;
    b.setAttribute("aria-current", String(page === key));
    return b;
  }
  nav.append(tab("cases", "Канбан-доска", "board"), tab("list", "Все дела", "list"), tab("archive", "Архив", "archive"));
  const history2 = el("div", "", "tree");
  history2.append(tab("history", "Сдвиги", "history"), tab("contexts", "Контекст сессий", "chat"));
  nav.append(history2);
  const folders = new Map;
  for (const { path } of docs) {
    const at = path.lastIndexOf("/"), dir = path.slice(0, at + 1);
    if (!folders.has(dir))
      folders.set(dir, []);
    const b = button(path.slice(at + 1), () => open.document(path), "file");
    b.title = path;
    folders.get(dir).push(b);
  }
  const links = [tab("map", "Карта проекта", "board")];
  for (const [folder, items] of folders) {
    if (!folder) {
      links.push(...items);
      continue;
    }
    const tree = el("details"), title = el("summary", folder.slice(0, -1));
    title.prepend(icon("folder"));
    tree.open = folded.has(folder);
    tree.ontoggle = () => tree.open ? folded.add(folder) : folded.delete(folder);
    tree.append(title, ...items);
    links.push(tree);
  }
  nav.append(group("Документация", "folder", docs.length, links));
  nav.append(group("Решения", "shield", rules.length, [
    tab("decisions", "Правила владельца", "file"),
    ...rules.map((rule) => button(rule, () => show("decisions", rule), "check"))
  ]));
}
function results() {
  clearTimeout(searchTimer);
  $("results")?.remove();
  if (!query)
    return;
  const list = el("div");
  list.id = "results";
  const add = (label, action, symbol) => {
    const item = button(label, action, symbol);
    item.title = label;
    list.append(item);
  };
  const casesFound = el("div");
  list.append(casesFound);
  for (const { path } of docs)
    if (path.toLowerCase().includes(query))
      add(path, () => open.document(path), "file");
  for (const rule of rules)
    if (rule.toLowerCase().includes(query))
      add(rule, () => show("decisions", rule), "shield");
  for (const p of known)
    if (p.name.toLowerCase().includes(query))
      add(p.name, () => activate(p.id), "folder");
  $("sidebar").append(list);
  async function findCases() {
    const matches = selected ? await api(endpoint(`${boardPath}&q=${encodeURIComponent(query)}`)) : [];
    if (!list.isConnected)
      return;
    for (const row of matches)
      casesFound.append(button(`${row.id} · ${row.title}`, () => edit(row.id), "tasks"));
    if (!matches.length && list.childElementCount === 1)
      list.append(el("p", "Ничего не найдено", "empty"));
  }
  searchTimer = setTimeout(() => run(findCases), 150);
}
search.oninput = () => {
  query = search.value.trim().toLowerCase();
  results();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (query)
      clearSearch();
    else if (overlay.firstChild)
      close();
    else
      dismissMenu();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !overlay.firstChild) {
    e.preventDefault();
    document.body.classList.remove("collapsed");
    if (narrow.matches)
      document.body.classList.add("expanded");
    updateMenu();
    search.focus();
  }
});
function begin() {
  dismissMenu();
  live = null;
  $("error").textContent = "";
  content.replaceChildren();
  window.scrollTo(0, 0);
  return ++generation;
}
function setDialog(node) {
  $("sidebar").inert = !!node;
  $("shell").inert = !!node;
  if (node)
    overlay.replaceChildren(node);
  else
    overlay.replaceChildren();
}
function keepDraft() {
  if (selected && overlay.firstChild)
    drafts.set(selected, overlay.firstChild);
  setDialog(null);
}
function close() {
  setDialog(null);
  if (live)
    run(refreshVisible);
}
async function overview() {
  keepDraft();
  selected = null;
  docs = [];
  rules = [];
  cases = [];
  const token = begin();
  known = await api("projects");
  if (token !== generation)
    return;
  frame();
  content.append(heading("Проекты"));
  for (const item of known) {
    const b = button("", () => activate(item.id), "folder", "entry project");
    const label = el("div");
    label.append(el("strong", item.name), el("small", item.root));
    b.append(label, icon("right"));
    content.append(b);
  }
  if (!known.length)
    content.append(el("p", "Откройте sft web в проекте с включенным Shift."));
}
async function activate(id) {
  if (id === selected) {
    dismissMenu();
    return;
  }
  keepDraft();
  selected = id;
  filters = {};
  docs = [];
  rules = [];
  cases = [];
  const key = opened.get(id) || "cases";
  sidebar();
  const draft = drafts.get(id);
  if (draft) {
    setDialog(draft);
    drafts.delete(id);
  }
  for (const section of ["map", "decisions", "cases"]) {
    if (section === key || section === "cases" && key === "list")
      continue;
    api(endpoint(section === "cases" ? boardPath : section)).then((data) => {
      if (id === selected)
        index(section, data);
    }).catch(() => {});
  }
  await show(key);
}
function index(key, data) {
  if (key === "map")
    docs = mapLinks(data).filter((item) => item.path && !item.section);
  else if (key === "decisions")
    rules = Array.from(data.matchAll(/^## (.+)$/gm), (m) => m[1]);
  else if (["cases", "list"].includes(key))
    cases = data;
  else
    return;
  sidebar();
  results();
}
async function show(key, rule) {
  page = key;
  opened.set(selected, key);
  sessionStorage.setItem("open-projects", JSON.stringify([...opened]));
  const token = begin();
  frame();
  const section = key === "archive" ? `${boardPath}&archive=true` : boards.includes(key) ? boardPath : key;
  const { data, etag } = await request(endpoint(section));
  if (token !== generation)
    return;
  render(key, section, data, etag);
  if (rule) {
    const body = content.querySelector("pre"), at = data.indexOf(`## ${rule}`);
    if (at < 0)
      return;
    const mark = el("mark", `## ${rule}`);
    body.replaceChildren(data.slice(0, at), mark, data.slice(at + rule.length + 3));
    mark.scrollIntoView({ block: "center" });
  }
}
function render(key, section, data, etag) {
  index(key, data);
  if (key === "contexts")
    live = { section, signature: JSON.stringify(data) };
  if (boards.includes(key)) {
    live = { section, etag };
    const id = selected;
    renderBoard(content, key, data, filters, edit, async (row, status) => {
      const token = generation;
      await api(`project/${id}/cases`, { action: "update", input: { id: row.id, revision: row.revision, status } });
      if (token === generation)
        await show(key);
    });
  } else
    renderRecords(content, key, data, open);
}
async function detail(key, path, render) {
  const token = begin();
  page = key;
  frame();
  const data = await api(endpoint(path));
  if (token !== generation)
    return;
  content.append(button("Назад", () => show(key), "left", "back"));
  render(data);
}
var open = {
  document(path, section) {
    const query = new URLSearchParams({ id: path });
    if (section)
      query.set("heading", section);
    return detail("map", `document?${query}`, (data) => content.append(heading(section || path), el("pre", data)));
  },
  shift: (id) => detail("history", `history?id=${encodeURIComponent(id)}`, (data) => renderShift(content, data, edit)),
  context: (id) => detail("contexts", `contexts?id=${encodeURIComponent(id)}`, (data) => renderContext(content, data))
};
async function edit(id) {
  dismissMenu();
  const token = generation;
  const row = id ? await api(endpoint(`cases?id=${encodeURIComponent(id)}`)) : null;
  if (token !== generation || overlay.firstChild)
    return;
  const project = selected, path = endpoint("cases");
  const dialog = editor(row, {
    close,
    projects: overview,
    openShift: (id) => {
      close();
      return open.shift(id);
    },
    comment: (id, text) => api(path, { action: "comment", input: { id, text } }),
    async save(current, changes, node) {
      await api(path, {
        action: current ? "update" : "create",
        input: { ...changes, ...current ? { id: current.id, revision: current.revision } : {} }
      });
      if (drafts.get(project) === node)
        drafts.delete(project);
      if (selected !== project || overlay.firstChild !== node)
        return;
      setDialog(null);
      if (boards.includes(page))
        await show(page);
      if (!["cases", "list"].includes(page)) {
        const active = await api(`${path}?view=board`);
        if (project === selected)
          index("cases", active);
      }
    }
  });
  setDialog(dialog);
  dialog.querySelector(row ? ".outline" : "input")?.focus({ preventScroll: true });
}
async function refreshVisible() {
  if (document.visibilityState !== "visible" || !live || refreshing || overlay.firstChild || document.querySelector(".drop"))
    return;
  const view = live, token = generation;
  refreshing = true;
  try {
    const result = await request(endpoint(view.section), undefined, view.etag);
    if (!result || token !== generation || overlay.firstChild || document.querySelector(".drop"))
      return;
    if (view.signature && JSON.stringify(result.data) === view.signature)
      return;
    content.replaceChildren();
    render(page, view.section, result.data, result.etag);
  } finally {
    refreshing = false;
  }
}
document.addEventListener("visibilitychange", () => refreshVisible().catch(() => {}));
setInterval(() => refreshVisible().catch(() => {}), 15000);
setInterval(() => {
  if (document.visibilityState === "visible")
    api("health").catch(() => {});
}, 60000);
run(async () => {
  known = await api("projects");
  if (known.some((p) => p.id === initialId))
    await activate(initialId);
  else
    await overview();
});
