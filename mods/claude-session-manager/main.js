// Claude Session Manager: your Claude Code sessions in your own folders (up to five deep),
// each folder with its own colour and, optionally, a place on disk. Start a session in any
// folder; it opens in its own tab, and clicking a session switches to that tab.
//
// Needs Claude Code with background sessions (`claude --bg`, `claude attach`). Unofficial:
// Claude Code has no public API for sessions, so this reads its files and may need updating
// when Claude Code changes.
//
// Reads, per Claude config folder (setting "claudeConfigDirs"):
//   jobs/<id>/state.json                              background sessions (what agent view lists)
//   sessions/<pid>.json                               interactive sessions
//   projects/<cwd>/<session>/subagents/*.meta.json    each session's subagents
//   tasks/<session>/<n>.json (or todos/<session>-agent-<session>.json)   its task list
// Keeps its state in shared("claude-session-manager"):
//   folders   [{ id, name, parent, color, path, order }]
//   assigned  { "job:<id>" | "sid:<sessionId>": folderId | "__unsorted__" }
//   pending   [{ name, folder, at }]          sessions started here, not yet seen
//   names     { key: name }                    names given here, until Claude has them
//   renames   [{ key, name, at, tries, next }] /rename commands still to send
//   recent    [path]                           recent start locations
//   unread    { key: true }                    finished while you were elsewhere
//   gone      { key: time }                    just removed here, hidden until Claude's files catch up
//   removing  [{ key, m, discard, at }]        removals the panel is still carrying out
// Your settings: ~/.config/herdr-app/claude-session-manager.json (made by the gear button).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popup } from "gpui-base";
import * as fs from "fs/promises";
import { exec, hc, home, appHome, pickFolder, spaces, checking, terminals, agents, run, theme, shared, setShared, openOverlay, closeOverlay, props, window, nextCommand, notify } from "herdr";

const KEY = "claude-session-manager";
const START = `${appHome()}/mods/${KEY}/start.sh`;
const SETTINGS_FILE = `${appHome()}/${KEY}.json`;
const UNSORTED = "__unsorted__";
const POLL_MS = 4000;
const RANK = { blocked: 4, working: 3, done: 2, idle: 1 };
const NEUTRAL = "#7c8aa5";
const GREEN = "#5fd35f";
const YELLOW = "#ffc53d";
const INDENT = 16;

// Your settings file is laid over these.
const DEFAULTS = {
  claudeConfigDirs: ["~/.claude"],
  defaultLocation: "~",
  askForLocation: true,
  newSessionMode: "background",
  claudeCommand: "claude",
  maxDepth: 5,
  unsortedName: "Unsorted",
  colors: ["#ff3d4c", "#ff8a3d", "#ffc53d", "#90f14b", "#2ee6d6", "#3da8ff", "#c56bff", "#f472b6", "#7c8aa5"],
};

// ---- small helpers ----

const expand = (p) => {
  const s = String(p ?? "").trim();
  if (s === "~") return home();
  return s.startsWith("~/") ? `${home()}/${s.slice(2)}` : s;
};
const tidy = (p) => expand(p).replace(/\/+$/, "") || "/";
const shortPath = (p) => (p && p.startsWith(home()) ? `~${p.slice(home().length)}` : p ?? "");
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c ?? "");
// The colour at low opacity, for a highlight behind text.
const tint = (c, alpha = "80") => (isHex(c) ? c + alpha : null);
const uid = () => `f${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const time = (v) => (typeof v === "number" ? v : Date.parse(v ?? "") || 0);
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}~/[("']+/u, "").trim();
const slug = (cwd) => (cwd ?? "").replace(/[^A-Za-z0-9]/g, "-");
const mapStatus = (s) => {
  const w = String(s ?? "").toLowerCase();
  if (/block|input|wait|review|permission/.test(w)) return "blocked";
  if (/busy|work|run/.test(w)) return "working";
  if (/done|complete|finish/.test(w)) return "done";
  return "idle";
};
const sleep = (ms) => exec("sleep", [String(ms / 1000)]).catch(() => {});
const plural = (n, one, many) => (n === 1 ? one : many);
const readJson = async (path) => {
  try { return JSON.parse(await fs.readFile(path, "utf8")); } catch { return null; }
};
const list = async (dir) => {
  try { return await fs.readdir(dir); } catch { return []; }
};

// ---- settings ----

let SETTINGS = DEFAULTS;
let SETTINGS_ERROR = null;
async function loadSettings() {
  let own = {};
  SETTINGS_ERROR = null;
  try {
    own = JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8"));
  } catch (e) {
    // No file yet is fine; a broken one says so.
    if (!(e instanceof SyntaxError)) own = {};
    else SETTINGS_ERROR = `${shortPath(SETTINGS_FILE)} isn't valid JSON (${String(e.message).slice(0, 80)}); using the defaults.`;
  }
  const s = { ...DEFAULTS, ...own };
  if (!Array.isArray(s.claudeConfigDirs) || !s.claudeConfigDirs.length) s.claudeConfigDirs = DEFAULTS.claudeConfigDirs;
  s.colors = (Array.isArray(s.colors) ? s.colors : []).filter(isHex);
  if (!s.colors.length) s.colors = DEFAULTS.colors;
  s.maxDepth = Math.max(1, Math.min(5, Number(s.maxDepth) || 5));
  SETTINGS = s;
}
const configDirs = () => SETTINGS.claudeConfigDirs.map(tidy);

// ---- the folder tree ----

function data() {
  const d = shared(KEY) ?? {};
  return {
    folders: Array.isArray(d.folders) ? d.folders : [],
    assigned: d.assigned && typeof d.assigned === "object" ? d.assigned : {},
    pending: Array.isArray(d.pending) ? d.pending : [],
    names: d.names && typeof d.names === "object" ? d.names : {},
    recent: Array.isArray(d.recent) ? d.recent : [],
    renames: Array.isArray(d.renames) ? d.renames : [],
    unread: d.unread && typeof d.unread === "object" ? d.unread : {},
    gone: d.gone && typeof d.gone === "object" ? d.gone : {},
    removing: Array.isArray(d.removing) ? d.removing : [],
  };
}
const save = (fn) => setShared(KEY, fn(data()));
const byId = (d, id) => d.folders.find((f) => f.id === id) ?? null;
const childrenOf = (d, parent) => d.folders.filter((f) => (f.parent ?? null) === parent).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const depthOf = (d, f) => { let n = 0; for (let x = f; x?.parent; x = byId(d, x.parent)) n++; return n; };
const ancestors = (d, f) => { const out = []; for (let x = f; x; x = x.parent ? byId(d, x.parent) : null) out.push(x); return out; };
// A folder's colour: its own, else its nearest parent's.
const colorOf = (d, f) => ancestors(d, f).find((x) => isHex(x.color))?.color ?? NEUTRAL;
// Where a new session in a folder starts: its own location, a parent's, else the default.
const locationOf = (d, f) => tidy(ancestors(d, f).find((x) => x.path)?.path ?? SETTINGS.defaultLocation);
const keyOf = (s) => (s.jobId ? `job:${s.jobId}` : `sid:${s.sessionId}`);

// The folder a session is in: where it was put, else the deepest folder whose location
// holds its working folder (not the home folder: too many sessions start there).
function folderOf(d, s) {
  const id = d.assigned[keyOf(s)];
  if (id === UNSORTED) return null;
  if (id && byId(d, id)) return id;
  if (!s.cwd) return null;
  let best = null, bestLen = -1;
  for (const f of d.folders) {
    if (!f.path) continue;
    const p = tidy(f.path);
    if (p === home() || p === "/") continue;
    if ((s.cwd === p || s.cwd.startsWith(`${p}/`)) && p.length > bestLen) { best = f.id; bestLen = p.length; }
  }
  return best;
}

// The name shown here straight away, while /rename waits for the session to be idle.
const renameSession = (key, name) => save((d) => {
  const names = { ...d.names };
  if (name) names[key] = name; else delete names[key];
  return { ...d, names };
});
// Renames waiting to be typed into their session as /rename.
const queueRename = (key, name) => save((d) => ({
  ...d,
  renames: [...d.renames.filter((r) => r.key !== key), { key, name, at: Date.now(), tries: 0, next: 0 }],
}));
// Counts an attempt before it's made, and waits a while before the next, so a failing
// or slow-to-land rename is never sent more than a few times.
const noteRenameTry = (key) => save((d) => ({
  ...d,
  renames: d.renames.map((r) => (r.key === key ? { ...r, tries: (r.tries ?? 0) + 1, next: Date.now() + 15_000 } : r)),
}));
const finishRename = (key, keepName = false) => save((d) => {
  const names = { ...d.names };
  if (!keepName) delete names[key];
  return { ...d, names, renames: d.renames.filter((r) => r.key !== key) };
});
// Whether Claude's prompt (❯) is on screen, i.e. it's ready for input.
const showsPrompt = (screen) => String(screen ?? "").split("\n").slice(-60).some((line) => /^\s*❯/.test(line));
const setUnread = (changes) => save((d) => {
  const unread = { ...d.unread };
  for (const [key, on] of Object.entries(changes)) { if (on) unread[key] = true; else delete unread[key]; }
  return { ...d, unread };
});
// Forgets everything kept about a removed session, and hides it for a minute meanwhile.
const forgetSession = (key) => save((d) => {
  const drop = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  const now = Date.now();
  const gone = Object.fromEntries(Object.entries(d.gone).filter(([, at]) => now - at < 60_000));
  return { ...d, assigned: drop(d.assigned), names: drop(d.names), unread: drop(d.unread),
    renames: d.renames.filter((r) => r.key !== key), gone: { ...gone, [key]: now },
    removing: d.removing.filter((r) => r.key !== key) };
});
// Remove pressed: hidden at once, carried out by the panel (see processRemovals).
const queueRemove = (m, discard) => save((d) => ({ ...d,
  gone: { ...d.gone, [m.key]: Date.now() },
  removing: [...d.removing.filter((r) => r.key !== m.key), { key: m.key, m, discard: discard ?? null, at: Date.now() }] }));
// Claude kept it: shown again.
const unqueueRemove = (key) => save((d) => {
  const gone = { ...d.gone };
  delete gone[key];
  return { ...d, gone, removing: d.removing.filter((r) => r.key !== key) };
});
// Hidden while being removed, and for a minute after, until Claude's files catch up.
const hidden = (d, s) => d.removing.some((r) => r.key === keyOf(s)) || Date.now() - (d.gone[keyOf(s)] ?? 0) < 60_000;
const addRecent = (path) => save((d) => ({ ...d, recent: [path, ...d.recent.filter((x) => x !== path)].slice(0, 8) }));

// How many levels of folders hang below this one (0 for none).
const heightOf = (d, id) => Math.max(0, ...childrenOf(d, id).map((c) => 1 + heightOf(d, c.id)));
const isInside = (d, id, maybeParent) => ancestors(d, byId(d, id)).some((x) => x.id === maybeParent);
// Where a dragged folder would land: { parent, index } among its new siblings, or null if it can't go there.
function landing(d, id, target) {
  if (!target || target.invalid) return null;
  let parent, ref = null;
  if (target.pos === "into") parent = target.id ?? null;
  else { ref = byId(d, target.id); if (!ref) return null; parent = ref.parent ?? null; }
  if (target.id === id && target.pos !== "into") return null;
  if (parent && (parent === id || isInside(d, parent, id))) return null;
  const depth = parent ? depthOf(d, byId(d, parent)) + 1 : 0;
  if (depth + heightOf(d, id) >= SETTINGS.maxDepth) return null;
  const sibs = childrenOf(d, parent).filter((x) => x.id !== id);
  const index = ref ? sibs.findIndex((x) => x.id === ref.id) + (target.pos === "after" ? 1 : 0) : sibs.length;
  return { parent, index };
}
const moveFolderTo = (id, target) => save((d) => {
  const at = landing(d, id, target);
  const f = byId(d, id);
  if (!at || !f) return d;
  const sibs = childrenOf(d, at.parent).filter((x) => x.id !== id);
  sibs.splice(at.index, 0, f);
  const order = new Map(sibs.map((x, n) => [x.id, n]));
  const folders = d.folders.map((x) => {
    if (x.id === id) return { ...x, parent: at.parent, order: order.get(id) };
    return order.has(x.id) ? { ...x, order: order.get(x.id) } : x;
  });
  return { ...d, folders };
});

const assign = (s, folder) => save((d) => ({ ...d, assigned: { ...d.assigned, [keyOf(s)]: folder ?? UNSORTED } }));
const upsertFolder = (f) => save((d) => {
  const exists = d.folders.some((x) => x.id === f.id);
  if (exists) return { ...d, folders: d.folders.map((x) => (x.id === f.id ? { ...x, ...f } : x)) };
  const order = Math.max(-1, ...childrenOf(d, f.parent ?? null).map((x) => x.order ?? 0)) + 1;
  return { ...d, folders: [...d.folders, { ...f, order }] };
});
// Only an empty folder is removed (the menu offers nothing else); stale assignments go with it.
const removeFolder = (id) => save((d) => {
  if (childrenOf(d, id).length) return d;
  const assigned = Object.fromEntries(Object.entries(d.assigned).filter(([, v]) => v !== id));
  return { ...d, folders: d.folders.filter((x) => x.id !== id), assigned };
});

// ---- sessions ----

async function subagents(configDir, sessionId, cwds) {
  for (const cwd of [...new Set(cwds.filter(Boolean))]) {
    const subDir = `${configDir}/projects/${slug(cwd)}/${sessionId}/subagents`;
    const files = (await list(subDir)).filter((f) => f.endsWith(".meta.json"));
    if (!files.length) continue;
    const subs = [];
    for (const f of files) {
      const m = await readJson(`${subDir}/${f}`);
      if (m) subs.push({ id: f.replace(/^agent-|\.meta\.json$/g, ""), type: m.agentType ?? "agent", description: m.description ?? "", finished: Boolean(m.finished) });
    }
    return subs;
  }
  return [];
}

// A session's task list: Claude's tasks (TaskCreate), else its older todo list (TodoWrite).
async function taskList(configDir, sessionId) {
  const dir = `${configDir}/tasks/${sessionId}`;
  const files = (await list(dir)).filter((f) => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b));
  const tasks = [];
  for (const f of files) {
    const t = await readJson(`${dir}/${f}`);
    if (t?.subject && t.status !== "deleted") tasks.push({ text: t.subject, doing: t.activeForm ?? null, status: t.status });
  }
  if (tasks.length) return tasks;
  const todos = await readJson(`${configDir}/todos/${sessionId}-agent-${sessionId}.json`);
  return Array.isArray(todos) ? todos.filter((t) => t?.content).map((t) => ({ text: t.content, doing: t.activeForm ?? null, status: t.status })) : [];
}

async function loadSessions() {
  const out = [];
  const interactive = [];
  for (const dir of configDirs()) {
    for (const id of await list(`${dir}/jobs`)) {
      const j = await readJson(`${dir}/jobs/${id}/state.json`);
      if (!j?.sessionId) continue;
      const needs = typeof j.needs === "string" ? j.needs : j.needs ? "needs input" : null;
      // tempo is what it's doing now; state stays "working" until the job ends.
      const status = needs || j.tempo === "blocked" ? "blocked"
        : j.tempo && j.tempo !== "active" && mapStatus(j.state) === "working" ? "idle"
        : mapStatus(j.state);
      out.push({
        pid: null, sessionId: j.sessionId, configDir: dir, kind: "bg", jobId: id,
        name: j.name || (j.intent ?? id).slice(0, 60), derivedName: false,
        status, detail: needs ?? j.detail ?? null, intent: j.intent ?? null,
        cwd: j.originCwd ?? j.cwd ?? null,
        createdAt: time(j.createdAt), activeAt: time(j.updatedAt) || time(j.createdAt),
        // Only running subagents are shown, and only a busy session has any.
        subs: status === "working" || status === "blocked" ? await subagents(dir, j.sessionId, [j.cwd, j.originCwd]) : [],
        tasks: await taskList(dir, j.sessionId),
      });
    }
    for (const f of await list(`${dir}/sessions`)) {
      if (!f.endsWith(".json")) continue;
      const s = await readJson(`${dir}/sessions/${f}`);
      // Interactive only; a parked one is the agent view shell, not a task.
      if (s?.kind === "interactive" && s.sessionId && s.pid && !s.parkedJobId) interactive.push({ ...s, configDir: dir });
    }
  }
  if (interactive.length) {
    // The registry keeps files of sessions that ended: keep the live pids only.
    let live;
    try {
      const r = await exec("ps", ["-o", "pid=", "-p", interactive.map((s) => s.pid).join(",")]);
      live = new Set(r.stdout.split(/\s+/).filter(Boolean).map(Number));
    } catch { live = new Set(); }
    for (const s of interactive) {
      if (!live.has(s.pid)) continue;
      const status = mapStatus(s.status);
      out.push({
        pid: s.pid, sessionId: s.sessionId, configDir: s.configDir, kind: "interactive", jobId: null,
        name: s.name ?? s.sessionId.slice(0, 8), derivedName: s.nameSource === "derived",
        status, detail: null, intent: null, cwd: s.cwd ?? null,
        createdAt: time(s.startedAt), activeAt: time(s.startedAt),
        subs: status === "working" || status === "blocked" ? await subagents(s.configDir, s.sessionId, [s.cwd]) : [],
        tasks: await taskList(s.configDir, s.sessionId),
      });
    }
  }
  return out;
}

// Files sessions started from the panel once they show up: by name, made after the request.
function settlePending(sessions) {
  const d = data();
  if (!d.pending.length) return;
  const now = Date.now();
  const left = [];
  const assigned = { ...d.assigned };
  for (const p of d.pending) {
    const s = sessions.find((x) => x.name === p.name && !assigned[keyOf(x)] && (x.createdAt || x.activeAt) >= p.at - 60_000);
    if (s) assigned[keyOf(s)] = p.folder ?? UNSORTED;
    else if (now - p.at < 15 * 60_000) left.push(p);
  }
  if (left.length !== d.pending.length) setShared(KEY, { ...d, assigned, pending: left });
}

// ---- the view ----

export default class ClaudeSessionManager extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.sessions = [];
    this.error = null;
    this.loaded = false;
    if (p.menu || p.pick || p.sessionMenu) return;
    // Reopened by the panel when Claude kept the session: why, and what it offers.
    if (p.removeDialog) { this.handle = cx.focus_handle(); this.problem = p.problem ?? null; this.discard = p.discard ?? null; return; }
    if (p.folderDialog || p.sessionDialog || p.renameDialog) return this.initDialog(p, cx);
    this.drag = null;
    this.over = undefined;
    this.ptr = null;
    this.dragged = false;
    try { this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]")); } catch { this.folded = new Set(); }
    try { this.open = new Set(JSON.parse(localStorage.getItem("open") ?? "[]")); } catch { this.open = new Set(); }
    try { this.shut = new Set(JSON.parse(localStorage.getItem("shut") ?? "[]")); } catch { this.shut = new Set(); }
    this.seen = new Map(); // each session's status at the last refresh, to spot one finishing
    this.refresh(cx);
    if (checking()) return;
    // Key and palette commands: "next" jumps to the next session that needs you.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const name = typeof c === "string" ? c : c?.name ?? c?.command ?? "";
        if (String(name).endsWith("next")) this.jumpNext();
        cx.notify();
      }
    });
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible === false) return;
      this.refresh(cx);
    });
  }

  initDialog(p, cx) {
    const d = data();
    const f = p.folderDialog && p.id ? byId(d, p.id) : null;
    this.text = p.renameDialog ? p.name ?? "" : f?.name ?? "";
    this.where = p.sessionDialog ? shortPath(p.location) : f?.path ?? "";
    this.whereEdited = false;
    this.suggest = [];
    this.hi = 0;
    this.whereFocus = false;
    this.color = f ? f.color ?? null : p.parent ? null : SETTINGS.colors[d.folders.filter((x) => !x.parent).length % SETTINGS.colors.length];
    this.problem = null;
    this.nameInput = InputState.new({ value: this.text });
    this.nameInput.on("change", (_e, cx) => { this.text = this.nameInput.value(); this.problem = null; cx.notify(); });
    this.nameInput.on("submit", (_e, cx) => this.submit(cx));
    this.whereInput = InputState.new({ value: this.where });
    this.whereInput.on("change", (_e, cx) => {
      this.where = this.whereInput.value();
      this.whereEdited = true;
      this.problem = null;
      this.updateSuggest(cx);
    });
    this.whereInput.on("submit", (_e, cx) => this.submit(cx));
    this.whereInput.on("focus", (_e, cx) => { this.whereFocus = true; this.updateSuggest(cx); });
    this.whereInput.on("blur", (_e, cx) => { this.whereFocus = false; cx.notify(); });
    this.nameInput.focus();
    cx.timer.after(300, () => this.nameInput.focus());
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => { await loadSettings(); cx.notify(); });
  }

  // ---- the location box: suggestions as you type, like a shell or "Go to Folder" ----

  updateSuggest(cx) {
    const text = (this.where ?? "").trim();
    const seq = (this.suggestSeq = (this.suggestSeq ?? 0) + 1);
    cx.spawn(async (cx) => {
      let out = [];
      if (!this.whereEdited || !text) {
        // Not typed yet: places you're likely to want.
        const d = data();
        const places = [tidy(SETTINGS.defaultLocation), ...d.folders.filter((f) => f.path).map((f) => tidy(f.path)), ...d.recent.map(tidy)];
        const seen = new Set();
        for (const path of places) {
          if (seen.has(path)) continue;
          seen.add(path);
          let ok = false;
          try { ok = await fs.exists(path); } catch {}
          if (ok) out.push({ path, hint: path === tidy(SETTINGS.defaultLocation) ? "default" : d.recent.map(tidy).includes(path) ? "recent" : "folder" });
        }
      } else {
        const full = expand(text);
        const cut = full.lastIndexOf("/");
        const dir = full.endsWith("/") ? full.replace(/\/+$/, "") || "/" : cut > 0 ? full.slice(0, cut) : "/";
        const prefix = full.endsWith("/") ? "" : full.slice(cut + 1).toLowerCase();
        let entries = [];
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch {}
        out = entries
          .filter((e) => e.isDirectory() && e.name.toLowerCase().startsWith(prefix) && (prefix.startsWith(".") || !e.name.startsWith(".")))
          .map((e) => e.name).sort((a, b) => a.localeCompare(b)).slice(0, 8)
          .map((name) => ({ path: `${dir === "/" ? "" : dir}/${name}`, hint: null }));
      }
      if (seq !== this.suggestSeq) return;
      this.suggest = out.slice(0, 8);
      this.hi = 0;
      cx.notify();
    });
  }

  // Puts a suggestion in the box and lists what's inside it.
  acceptSuggest(i, cx) {
    const pick = this.suggest[i];
    if (!pick) return;
    const text = `${shortPath(pick.path)}/`;
    this.whereInput.set_value(text);
    this.whereInput.set_selected_range({ start: text.length, end: text.length });
    this.whereInput.focus();
    this.where = text;
    this.whereEdited = true;
    this.updateSuggest(cx);
  }

  // The system folder picker (Finder on a Mac).
  browse(cx) {
    cx.spawn(async (cx) => {
      let path = null;
      try { path = await pickFolder({ prompt: "Start the session in" }); } catch {}
      if (!path) return;
      const text = shortPath(path.replace(/\/+$/, "") || "/");
      this.whereInput.set_value(text);
      this.where = text;
      this.whereEdited = true;
      this.suggest = [];
      cx.notify();
    });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        await loadSettings();
        const d = data();
        this.sessions = (await loadSessions()).filter((s) => !hidden(d, s));
        settlePending(this.sessions);
        if (!props()?.menu) this.noteFinished();
        this.processRenames().catch(() => { this.renaming = false; });
        this.loaded = true;
        this.error = null;
      } catch (e) {
        this.error = String(e);
      }
      cx.notify();
    });
  }

  // Types /rename into the session, one at a time, never while it's working. `hc send` itself
  // waits for anything you've half-typed and won't type into a session that's asking you something.
  async processRenames() {
    if (this.renaming || checking()) return;
    const job = data().renames[0];
    if (!job) return;
    const s = this.sessions.find((x) => keyOf(x) === job.key);
    if (!s || Date.now() - job.at > 30 * 60_000 || job.tries >= 3) return finishRename(job.key, Boolean(s));
    if (s.name === job.name) return finishRename(job.key);
    if (Date.now() < (job.next ?? 0)) return;
    const look = this.snapshot();
    if (this.statusOf(s, look) === "working") return;
    const term = look.termByPid.get(s.pid) ?? look.termByJob.get(s.jobId);
    if (!term && !(s.kind === "bg" && s.jobId)) return finishRename(job.key, true);
    this.renaming = true;
    noteRenameTry(job.key);
    try {
      if (term) await this.renameInTab(term.address, job.name);
      else await this.renameHidden(s, job.name);
    } finally {
      this.renaming = false;
    }
  }
  // Open in a tab: type it there.
  async renameInTab(address, name) {
    await hc(["send", address, `/rename ${name}`]);
  }
  // Not open anywhere here: a short-lived hidden terminal attached to it.
  async renameHidden(s, name) {
    const r = await hc(["run", "--bg", "--json", "--rm", "--no-parent", "--name", `csm-rename-${s.jobId}`,
      "--", "/bin/sh", START, "attach", s.configDir, SETTINGS.claudeCommand, s.jobId]);
    const address = JSON.parse(r.stdout).address;
    try {
      let ready = false;
      for (let i = 0; i < 24 && !ready; i++) {
        await sleep(500);
        ready = showsPrompt((await hc(["read", address])).stdout);
      }
      if (ready) {
        await hc(["send", address, `/rename ${name}`]);
        await sleep(2500);
      }
    } finally {
      await hc(["kill", address]).catch(() => {});
    }
  }

  // A session that stops working while you're not on its tab is unread; looking at it,
  // or it starting again, clears that.
  noteFinished() {
    const d = data();
    const look = this.snapshot();
    const changes = {};
    for (const s of this.sessions) {
      const key = keyOf(s);
      const now = this.statusOf(s, look);
      const before = this.seen.get(key);
      this.seen.set(key, { status: now, at: s.activeAt });
      const term = this.openIn(s, look);
      const viewing = Boolean(term) && look.tabByAddress.get(term.address) === look.activeTab;
      const finished = now === "idle" || now === "done";
      // Polls are 4s apart, so a short turn can start and end between two of them: count a
      // finished session whose activity moved on, or a new one that's already finished, too.
      const news = before ? before.status === "working" || s.activeAt > before.at : this.loaded;
      if (viewing || now === "working") { if (d.unread[key]) changes[key] = false; }
      else if (finished && news && !d.unread[key]) changes[key] = true;
    }
    // Forget sessions that are gone.
    const live = new Set(this.sessions.map(keyOf));
    if (this.sessions.length) for (const key of Object.keys(d.unread)) if (!live.has(key)) changes[key] = false;
    if (Object.keys(changes).length) setUnread(changes);
  }

  // The sessions in the order the panel shows them (folded folders included).
  inOrder(d, status) {
    const rank = (s) => RANK[status.get(s)] ?? 0;
    const byFolder = new Map();
    for (const s of this.sessions) {
      const f = folderOf(d, s) ?? UNSORTED;
      if (!byFolder.has(f)) byFolder.set(f, []);
      byFolder.get(f).push(s);
    }
    for (const list of byFolder.values()) list.sort((a, b) => rank(b) - rank(a) || b.activeAt - a.activeAt);
    const out = [];
    const walk = (parent) => childrenOf(d, parent).forEach((f) => { out.push(...(byFolder.get(f.id) ?? [])); walk(f.id); });
    walk(null);
    return { byFolder, all: [...out, ...(byFolder.get(UNSORTED) ?? [])] };
  }

  // Jumps to the next session waiting for you, then the next unread one, in panel order.
  jumpNext() {
    const d = data();
    const look = this.snapshot();
    const status = new Map(this.sessions.map((s) => [s, this.statusOf(s, look)]));
    const { all } = this.inOrder(d, status);
    const queue = [...all.filter((s) => status.get(s) === "blocked"), ...all.filter((s) => status.get(s) !== "blocked" && d.unread[keyOf(s)])];
    if (!queue.length) {
      notify({ title: "Nothing needs you", body: "No session is waiting for you or has news you haven't seen.", timeout: 2500 });
      return;
    }
    const current = queue.findIndex((s) => {
      const term = this.openIn(s, look);
      return term && look.tabByAddress.get(term.address) === look.activeTab;
    });
    const target = queue[(current + 1) % queue.length];
    // Open the folders it's in, so its row is in view.
    const f = byId(d, folderOf(d, target));
    for (const x of f ? ancestors(d, f) : [{ id: UNSORTED }]) if (this.folded.has(x.id)) this.toggle(this.folded, x.id, "folded");
    this.go(target);
  }

  toggle(set, key, store) {
    if (set.has(key)) set.delete(key); else set.add(key);
    localStorage.setItem(store, JSON.stringify([...set]));
  }

  // ---- tabs ----

  // Who's open where, worked out once per render rather than per row.
  snapshot() {
    const live = terminals().filter((t) => t.state === "live");
    const termByPid = new Map();
    const termByJob = new Map();
    const tabByAddress = new Map();
    for (const t of live) {
      const tab = t.labels?.["herdr.tab"] ?? null;
      tabByAddress.set(t.address, tab);
      if (t.foreground?.pid) termByPid.set(t.foreground.pid, t);
      // A background session is open where something runs `claude attach <id>`, or start.sh's
      // attach (`sh start.sh attach <config> <cmd> <id>`) before it hands over to Claude.
      for (const argv of [t.foreground?.argv ?? [], t.argv ?? []]) {
        const at = argv.indexOf("attach");
        if (at < 0) continue;
        const id = argv[at - 1] === START ? argv[at + 3] : argv[at + 1];
        if (id && (!termByJob.has(id) || (tab && !tabByAddress.get(termByJob.get(id).address)))) termByJob.set(id, t);
      }
    }
    const agentStatus = new Map(agents().map((a) => [a.address, a.status]));
    const space = spaces().find((sp) => sp.active);
    const activeTab = space?.tabs.find((tb) => tb.active)?.id ?? null;
    return { termByPid, termByJob, tabByAddress, agentStatus, activeTab };
  }
  // The terminal a session is open in, if any.
  openIn(s, look) {
    return (s.pid ? look.termByPid.get(s.pid) : null) ?? (s.jobId ? look.termByJob.get(s.jobId) : null) ?? null;
  }
  helper(args, name) {
    run("tab.new", { name, argv: ["/bin/sh", START, ...args], focus: true });
  }

  // Each session gets its own tab: switch to it, or open it the first time.
  go(s) {
    if (data().unread[keyOf(s)]) setUnread({ [keyOf(s)]: false });
    const look = this.snapshot();
    const open = this.openIn(s, look);
    if (open) {
      const tab = look.tabByAddress.get(open.address);
      if (tab) run("tab.select", { id: tab });
      else run("terminal.keep", { terminal: open.address, place: "tab" });
      return;
    }
    if (s.kind !== "bg" || !s.jobId) return;
    this.helper(["attach", s.configDir, SETTINGS.claudeCommand, s.jobId], this.title(s, null, data()));
  }

  // Opens your settings file in $EDITOR (nano if unset), first making it from the defaults.
  openSettings(cx) {
    cx.spawn(async () => {
      let there = false;
      try { there = await fs.exists(SETTINGS_FILE); } catch {}
      if (!there) {
        try { await fs.writeFile(SETTINGS_FILE, `${JSON.stringify(DEFAULTS, null, 2)}\n`); } catch {}
      }
      run("tab.new", { name: "Claude Session Manager settings", argv: ["/bin/sh", "-c", 'exec ${EDITOR:-nano} "$1"', "sh", SETTINGS_FILE], focus: true });
    });
  }

  title(s, term, d) {
    const own = d.names[keyOf(s)];
    if (own) return own;
    if (!s.derivedName) return s.name;
    const t = clean(term?.title);
    if (t && t !== "claude" && !/^[~/]/.test(t)) return t;
    return s.intent ?? s.name;
  }

  newSession(folder) {
    const d = data();
    const f = folder ? byId(d, folder) : null;
    openOverlay({ mod: KEY, kind: "dialog", width: 460, height: SETTINGS.askForLocation ? 340 : 250,
      props: { sessionDialog: true, folder: folder ?? null, location: f ? locationOf(d, f) : tidy(SETTINGS.defaultLocation) } });
  }
  renameDialog(key, name) {
    openOverlay({ mod: KEY, kind: "dialog", width: 420, height: 230, props: { renameDialog: true, key, name } });
  }
  folderDialog(parent, id) {
    openOverlay({ mod: KEY, kind: "dialog", width: 460, height: 380, props: { folderDialog: true, parent: parent ?? null, id: id ?? null } });
  }

  // ---- dialogs ----

  submit(cx) {
    const p = props();
    const name = (this.text ?? "").trim().replace(/\s+/g, " ");
    if (p.renameDialog) {
      if (!name) { this.problem = "Give it a name."; cx?.notify(); return; }
      if (name !== p.name) {
        renameSession(p.key, name);
        queueRename(p.key, name);
      }
      closeOverlay(p.overlay);
      return;
    }
    if (!name) { this.problem = "Give it a name."; cx?.notify(); return; }
    if (p.folderDialog) {
      const path = (this.where ?? "").trim();
      upsertFolder({ id: p.id ?? uid(), name, parent: p.id ? byId(data(), p.id)?.parent ?? null : p.parent ?? null, color: this.color, path: path || null });
      closeOverlay(p.overlay);
      return;
    }
    if (this.busy) return;
    const where = tidy(SETTINGS.askForLocation ? this.where || p.location : p.location);
    if (!where.startsWith("/")) { this.problem = "Use a full path, or one starting with ~/."; cx?.notify(); return; }
    this.busy = true;
    cx.spawn(async (cx) => {
      let ok = false;
      try { ok = await fs.exists(where); } catch {}
      if (!ok) { this.busy = false; this.problem = `No folder at ${shortPath(where)}.`; cx.notify(); return; }
      save((d) => ({ ...d, pending: [...d.pending, { name, folder: p.folder ?? null, at: Date.now() }] }));
      addRecent(where);
      // Its own tab: Claude asks there whether to trust a new folder, then it opens.
      const mode = SETTINGS.newSessionMode === "interactive" ? "interactive" : "background";
      this.helper(["new", configDirs()[0], SETTINGS.claudeCommand, mode, where, name, JSON.stringify(name)], name);
      closeOverlay(p.overlay);
    });
  }

  renderDialog(t, p) {
    const d = data();
    const button = (id, text, primary, action) => h_flex().id(id).h(38).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(15).cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const label = (text) => div().pt(14).pb(6).text_size(13.8).text_color(t.muted).child(text);
    const field = (state) => Input.new(state).h(41).px(10).rounded(9).border_1().border_color(t.input).bg(t.background).text_size(15).text_color(t.foreground);
    const editing = p.folderDialog && p.id ? byId(d, p.id) : null;
    const parent = p.folderDialog ? byId(d, editing ? editing.parent : p.parent) : null;
    const inFolder = p.sessionDialog && p.folder ? byId(d, p.folder) : null;
    const pathOf = inFolder ? ancestors(d, inFolder).reverse().map((x) => x.name).join(" / ") : SETTINGS.unsortedName;
    const inherited = parent ? colorOf(d, parent) : NEUTRAL;
    const swatch = (c, i) => div().id(`sw-${i}`).size(26).rounded(13).cursor_pointer().bg(c ?? inherited)
      .border_2().border_color(this.color === c ? t.foreground : "#00000000")
      .when(!c, (el) => el.flex().items_center().justify_center().text_size(11).text_color("#ffffff").child("–"))
      .tooltip(c ? c : parent ? "Same as parent" : "No colour")
      .on_click((_e, cx) => { this.color = c; cx.notify(); });
    const title = p.renameDialog ? "Rename session" : p.sessionDialog ? "New session" : editing ? "Edit folder" : parent ? `New folder in ${parent.name}` : "New folder";
    // The location box: a field, a Choose… button, and suggestions under it while it has the keyboard.
    const showList = this.whereFocus && this.suggest.length > 0;
    const list = v_flex().id("where-list").w(312).p(4).rounded(9).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .children(this.suggest.map((sg, i) => h_flex().id(`sg-${i}`).h(30).px(8).gap(8).rounded(6).items_center().cursor_pointer()
        .when(i === this.hi, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.acceptSuggest(i, cx); })
        .child(svg(`mods/${KEY}/folder.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(14).text_color(t.foreground).child(shortPath(sg.path)))
        .when(Boolean(sg.hint), (el) => el.child(div().flex_none().text_size(12.5).text_color(t.dim).child(sg.hint)))));
    const whereBox = h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(Popup.new("where-pop", field(this.whereInput).w_full()).w_full().anchor("top_left")
        .when(showList, (el) => el.content(list))))
      .child(h_flex().id("browse").h(41).px(12).gap(6).flex_none().items_center().rounded(9).border_1().border_color(t.input).bg(t.raised)
        .text_size(14.4).text_color(t.foreground).cursor_pointer().hover((x) => x.bg(t.hover)).tooltip("Choose a folder")
        .on_click((_e, cx) => this.browse(cx))
        .child(svg(`mods/${KEY}/folder.svg`).size(15)).child("Choose…"));
    return v_flex().id("dialog").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (showList) { this.suggest = []; cx.notify(); } else closeOverlay(p.overlay);
          cx.stop_propagation();
          return;
        }
        if (!showList) return;
        if (e.key === "down") { this.hi = (this.hi + 1) % this.suggest.length; cx.notify(); cx.stop_propagation(); }
        else if (e.key === "up") { this.hi = (this.hi - 1 + this.suggest.length) % this.suggest.length; cx.notify(); cx.stop_propagation(); }
        else if (e.key === "tab") { this.acceptSuggest(this.hi, cx); cx.stop_propagation(); }
      })
      .w_full().p(18).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(18).font_semibold().child(title))
      .when(Boolean(p.sessionDialog), (el) => el.child(h_flex().pt(8).gap(7).items_center()
        .child(svg(inFolder ? `mods/${KEY}/folder.svg` : `mods/${KEY}/tray.svg`).size(16).flex_none().text_color(inFolder ? colorOf(d, inFolder) : t.muted))
        .child(div().truncate().text_size(14.4).text_color(t.muted).child(pathOf))))
      .when(Boolean(p.renameDialog), (el) => el.child(div().pt(6).text_size(13.8).text_color(t.muted)
        .child("Renames it in Claude too (with /rename), once it isn't busy.")))
      .child(label(p.renameDialog ? "Name" : p.sessionDialog ? "What should the session be called?" : "Name"))
      .child(field(this.nameInput))
      .when(Boolean(p.folderDialog), (el) => el
        .child(label("Colour"))
        .child(h_flex().gap(8).flex_wrap().children([null, ...SETTINGS.colors].map(swatch)))
        .child(label("Location on disk (optional: new sessions start here, and sessions started here are filed here)"))
        .child(whereBox))
      .when(Boolean(p.sessionDialog) && SETTINGS.askForLocation, (el) => el
        .child(label("Start in"))
        .child(whereBox))
      .when(Boolean(this.problem), (el) => el.child(div().pt(8).text_size(13.8).text_color(t.blocked).child(this.problem)))
      .child(h_flex().pt(18).gap(8).justify_end()
        .child(button("dlg-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("dlg-ok", p.sessionDialog ? "Start" : editing || p.renameDialog ? "Save" : "Add", true, (_e, cx) => this.submit(cx))));
  }

  menuItem(t, p, id, text, action, danger = false) {
    return h_flex().id(id).h(34).px(10).rounded(7).items_center().text_size(15)
      .text_color(danger ? t.blocked : t.foreground).hover((el) => el.bg(t.hover)).cursor_pointer()
      .on_click(() => { closeOverlay(p.overlay); action(); }).child(text);
  }

  // A folder's menu: … or right-click. Only an empty folder can be removed.
  renderMenu(t, p) {
    const d = data();
    const f = byId(d, p.menu);
    if (!f) return div();
    const deep = depthOf(d, f) + 1 >= SETTINGS.maxDepth;
    const item = (...a) => this.menuItem(t, p, ...a);
    return v_flex().id("menu").w_full().p(5).bg(t.popover)
      .child(item("m-new", "New session", () => this.newSession(f.id)))
      .when(!deep, (el) => el.child(item("m-sub", "New subfolder", () => this.folderDialog(f.id))))
      .child(item("m-edit", "Edit name, colour, location…", () => this.folderDialog(null, f.id)))
      .child(div().h(1).my(4).bg(t.border))
      .child(p.empty
        ? item("m-rm", "Remove folder", () => removeFolder(f.id), true)
        : h_flex().id("m-rm").h(34).px(10).rounded(7).items_center().text_size(15).text_color(t.dim)
          .tooltip("Move or finish everything in this folder first: only an empty folder can be removed")
          .child("Remove folder"));
  }

  // A session's menu: … or right-click.
  renderSessionMenu(t, p) {
    const m = p.sessionMenu;
    const n = data().folders.length + 2;
    return v_flex().id("smenu").w_full().p(5).bg(t.popover)
      .child(this.menuItem(t, p, "sm-rename", "Rename…", () => this.renameDialog(m.key, m.name)))
      .child(this.menuItem(t, p, "sm-unread", m.unread ? "Mark as read" : "Mark as unread", () => setUnread({ [m.key]: !m.unread })))
      .child(this.menuItem(t, p, "sm-move", "Move to…", () => openOverlay({ mod: KEY, kind: "popup", width: 260,
        height: Math.min(520, 50 + n * 32), props: { pick: { jobId: m.jobId, sessionId: m.sessionId, cwd: m.cwd } } })))
      .child(div().h(1).my(4).bg(t.border))
      .child(this.menuItem(t, p, "sm-remove", "Remove session…", () => openOverlay({ mod: KEY, kind: "dialog", width: 440,
        height: m.status === "working" ? 210 : 182,
        props: { removeDialog: m } }), true));
  }

  // Removing a session: its tab closes, a background one is stopped and taken off Claude's list
  // (its conversation stays, for `claude --resume`), an interactive one's Claude is ended.
  // `claude rm` refuses (and exits non-zero) when the session's worktree has commits on no remote;
  // `discard` is the value it offers to go ahead anyway, passed back once the person agrees.
  async removeSession(m, discard) {
    const look = this.snapshot();
    const term = this.openIn({ pid: m.pid, jobId: m.jobId }, look);
    if (term) await hc(["kill", term.address]).catch(() => {});
    if (m.kind === "bg" && m.jobId) {
      const r = await exec("/bin/sh", [START, "remove", m.configDir, SETTINGS.claudeCommand, m.jobId,
        ...(discard ? ["--discard-unpushed", discard] : [])], { timeout: 30_000 });
      const said = `${r.stdout}\n${r.stderr}`;
      // Already off Claude's list (say, removed twice): done.
      if (r.code !== 0 && !/No session matching/.test(said)) {
        const n = said.match(/(\d+) unpushed commits?/)?.[1];
        const e = new Error(n
          ? `Kept: its worktree has ${n} commit${n === "1" ? "" : "s"} on no remote. Push ${n === "1" ? "it" : "them"} first, or discard and remove.`
          : `Claude didn't remove it: ${said.trim().split("\n").pop().slice(0, 160)}`);
        e.discard = said.match(/--discard-unpushed (\S+)/)?.[1] ?? null;
        throw e;
      }
    } else if (!term && m.pid) {
      await exec("kill", [String(m.pid)]);
    }
    forgetSession(m.key);
  }

  // Carries out queued removals, each once. If Claude keeps one, it's shown again and its
  // dialog reopens saying why (with "Discard and remove" when Claude offers that).
  processRemovals(d, cx) {
    if (checking() || !d.removing.length) return;
    if (!this.removingNow) this.removingNow = new Set();
    for (const r of d.removing) {
      if (this.removingNow.has(r.key)) continue;
      this.removingNow.add(r.key);
      cx.spawn(async (cx) => {
        try {
          await this.removeSession(r.m, r.discard);
        } catch (e) {
          unqueueRemove(r.key);
          openOverlay({ mod: KEY, kind: "dialog", width: 440, height: 182,
            props: { removeDialog: { ...r.m, status: null }, problem: String(e?.message ?? e), discard: e?.discard ?? null } });
        } finally {
          this.removingNow.delete(r.key);
        }
        cx.notify();
      });
    }
  }

  renderRemove(t, p) {
    const m = p.removeDialog;
    const button = (id, text, danger, action) => h_flex().id(id).h(38).px(14).items_center().rounded(8)
      .border_1().border_color(danger ? t.blocked : t.input).bg(danger ? t.blocked : t.raised)
      .text_color(danger ? "#ffffff" : t.foreground).text_size(15).cursor_pointer()
      .when(!this.busy, (el) => el.hover((s) => s.opacity(0.88)).on_click(action)).when(Boolean(this.busy), (el) => el.opacity(0.6))
      .child(text);
    // Closes at once; the panel does the slow part (stopping it, deleting its worktree).
    const remove = () => { queueRemove(m, this.discard); closeOverlay(p.overlay); };
    const what = m.kind === "bg"
      ? "Its tab closes and it's taken off Claude's list. The conversation is kept: claude --resume can reopen it."
      : "Claude is ended in its terminal. The conversation is kept: claude --resume can reopen it.";
    // Fills the dialog, buttons at the foot, so no bare strip shows below them. A failure takes
    // the explanation's place: the dialog's height is fixed when it opens.
    return v_flex().id("remove").track_focus(this.handle).size_full().p(18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
      .child(div().text_size(18).font_semibold().truncate().child(`Remove “${m.name}”?`))
      .when(m.status === "working", (el) => el.child(div().pt(8).text_size(14.4).text_color(YELLOW).child("It's working right now: this stops it.")))
      .child(this.problem
        ? div().pt(8).text_size(13.8).text_color(t.blocked).child(this.problem)
        : div().pt(8).text_size(14.4).text_color(t.muted).child(what))
      .child(div().flex_1().min_h(18))
      .child(h_flex().gap(8).justify_end()
        .child(button("rm-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("rm-ok", this.discard ? "Discard and remove" : "Remove", true, remove)));
  }

  // A session's "Move to" list.
  renderPick(t, p) {
    const d = data();
    const s = { jobId: p.pick.jobId, sessionId: p.pick.sessionId, cwd: p.pick.cwd };
    const here = folderOf(d, s);
    const rows = [];
    const walk = (parent, depth) => childrenOf(d, parent).forEach((f) => { rows.push({ f, depth }); walk(f.id, depth + 1); });
    walk(null, 0);
    const item = (id, text, color, depth, folder) => h_flex().id(id).h(32).pl(10 + depth * 16).pr(8).gap(8).rounded(7).items_center()
      .text_size(14.4).text_color(t.foreground).hover((el) => el.bg(t.hover)).cursor_pointer()
      .on_click(() => { assign(s, folder); closeOverlay(p.overlay); })
      .child(div().size(8).flex_none().rounded(4).bg(color))
      .child(div().flex_1().truncate().child(text))
      .when((here ?? null) === folder, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(15).flex_none()));
    return v_flex().id("pick").w_full().p(5).bg(t.popover).overflow_y_scrollbar()
      .child(div().px(8).pt(4).pb(4).text_size(13.2).text_color(t.muted).child("Move to"))
      .children(rows.map(({ f, depth }, i) => item(`pk-${i}`, f.name, colorOf(d, f), depth, f.id)))
      .child(item("pk-none", SETTINGS.unsortedName, NEUTRAL, 0, null));
  }

  // ---- the panel ----
  // Quiet rows, neutral text; a folder's colour is its icon and a thin spine down the left of
  // everything inside it. Actions show on hover (and on right-click). Only a closed folder shows a
  // roll-up, so each session's status shows once: on its own row, or on the closed folder hiding it.

  dot(t, status, size = 8, unread = false) {
    // Braille frames read crisp at any rate; a turning svg is capped near 30 fps.
    if (status === "working") return div().w(16).flex_none().flex().justify_center().text_size(17).line_height(1).text_color(t.working)
      .frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 80);
    // Waiting for you: yellow. Idle or done: green, ringed until you've looked at it.
    const dot = div().size(size).rounded(size / 2).bg(status === "blocked" ? YELLOW : GREEN);
    return div().w(16).flex_none().flex().justify_center().items_center()
      .child(unread && status !== "blocked"
        ? div().size(size + 7).rounded((size + 7) / 2).border_2().border_color(tint(GREEN, "66")).flex().items_center().justify_center().child(dot)
        : dot);
  }
  // A closed folder's (or Unsorted's) roll-up of everything inside it, subfolders included: a
  // spinner while anything works, how many need you, and how many finished that you haven't
  // seen. Pass no sessions for an open one.
  rollup(t, el, members, v) {
    const statuses = members.map((s) => v.status.get(s));
    const waiting = statuses.filter((x) => x === "blocked").length;
    const fresh = members.filter((s) => v.d.unread[keyOf(s)] && v.status.get(s) !== "blocked" && v.status.get(s) !== "working").length;
    const badge = (color, text) => h_flex().flex_none().gap(5).items_center().text_size(12.8).text_color(color)
      .child(div().size(7).rounded(4).bg(color)).child(text);
    return el
      .when(statuses.includes("working"), (el) => el.child(this.dot(t, "working")))
      .when(waiting > 0, (el) => el.child(badge(YELLOW, `${waiting} ${plural(waiting, "needs", "need")} you`)))
      .when(fresh > 0, (el) => el.child(badge(GREEN, `${fresh} new`)));
  }
  // Claude's status, unless Herdr sees something more urgent in the session's terminal.
  statusOf(s, look) {
    const term = this.openIn(s, look);
    const herdr = term ? look.agentStatus.get(term.address) : null;
    return herdr && RANK[herdr] > RANK[s.status] ? herdr : s.status;
  }
  iconButton(t, id, icon, tip, action, size = 15) {
    return h_flex().id(id).size(26).flex_none().rounded(6).items_center().justify_center().text_color(t.foreground)
      .hover((x) => x.bg(t.raised)).cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(icon).size(size));
  }
  hovering(el, id) {
    return el.on_hover((on, cx) => {
      if (on) this.hover = id; else if (this.hover === id) this.hover = null;
      cx.notify();
    });
  }

  // ---- dragging ----

  // Where a drag would drop: { id: folder (null: top level / Unsorted), pos: into | before | after },
  // or { invalid } where a dragged folder can't go. Sessions only ever go into a folder.
  setOver(target, cx) {
    const dr = this.drag;
    if (!dr?.moved) return;
    let next = dr.kind === "session" ? { id: target.id, pos: "into" } : target;
    if (dr.kind === "folder" && !landing(data(), dr.id, next)) next = { invalid: true };
    const k = (o) => (o ? `${o.invalid ? "x" : ""}|${o.id ?? ""}|${o.pos ?? ""}` : "");
    if (k(next) === k(this.over)) return;
    this.over = next;
    // Resting on a collapsed folder for half a second opens it.
    const id = next.pos === "into" ? next.id : null;
    if (id && this.folded.has(id)) {
      cx.timer.after(500, (cx) => {
        const still = this.drag?.moved && this.over?.id === id && this.over.pos === "into";
        if (still && this.folded.has(id)) { this.toggle(this.folded, id, "folded"); cx.notify(); }
      });
    }
    cx.notify();
  }
  isOver(id, pos) {
    const o = this.over;
    return Boolean(this.drag?.moved) && Boolean(o) && !o.invalid && (o.id ?? null) === (id ?? null) && o.pos === pos;
  }
  target(el, folder) {
    return el.on_mouse_move((_e, cx) => this.setOver({ id: folder, pos: "into" }, cx));
  }
  endDrag() {
    this.drag = null;
    this.over = undefined;
    this.ptr = null;
  }
  // The label that follows the pointer: what's moving and where it will land.
  dragLabel(t, d) {
    const dr = this.drag;
    const o = this.over;
    const oName = o?.id ? byId(d, o.id)?.name : null;
    const whereTo = !o ? null : o.invalid ? "can't go here"
      : !o.id ? (dr.kind === "folder" ? "to the top level" : `to ${SETTINGS.unsortedName}`)
      : o.pos === "before" ? `above ${oName}` : o.pos === "after" ? `below ${oName}` : `into ${oName}`;
    const into = o && !o.invalid && o.pos === "into" && o.id ? byId(d, o.id) : null;
    const color = o?.invalid ? t.blocked : into ? colorOf(d, into) : dr.color ?? NEUTRAL;
    return h_flex().absolute().left(this.ptr.x + 14).top(this.ptr.y + 6).gap(6).items_center()
      .px(8).py(4).rounded(7).border_1().border_color(color).bg(t.popover)
      .text_size(14).text_color(t.foreground).shadow_md()
      .child(dr.kind === "folder"
        ? svg(`mods/${KEY}/folder.svg`).size(15).flex_none().text_color(dr.color ?? NEUTRAL)
        : div().size(8).rounded(4).bg(color))
      .child(dr.name)
      .when(Boolean(whereTo), (el) => el.child(div().text_size(12.8).text_color(o?.invalid ? t.blocked : t.muted).child(whereTo)));
  }

  // ---- rows ----

  // The spine: one 16px column per level, a 2px line in that level's folder colour.
  rails(colors) {
    return colors.map((c) => div().w(INDENT).flex_none().self_stretch().flex().justify_center()
      .child(div().w(2).h_full().bg(tint(c, "a6") ?? NEUTRAL)));
  }

  sessionRow(t, v, s, color, spine, folder) {
    const term = this.openIn(s, v.look);
    const status = v.status.get(s);
    const name = this.title(s, term, v.d);
    const key = keyOf(s);
    const lifted = this.drag?.moved && this.drag.kind === "session" && this.drag.key === key;
    const on = Boolean(term) && v.look.tabByAddress.get(term.address) === v.look.activeTab;
    const unread = Boolean(v.d.unread[key]) && status !== "working";
    // Its task list: shown under the session you're on, or one you've opened by its count.
    const tasks = s.tasks ?? [];
    const done = tasks.filter((x) => x.status === "completed").length;
    const showTasks = tasks.length > 0 && (this.open.has(key) || (on && !this.shut.has(key)));
    const toggleTasks = (cx) => {
      if (showTasks) { this.open.delete(key); if (on) this.shut.add(key); }
      else { this.open.add(key); this.shut.delete(key); }
      localStorage.setItem("open", JSON.stringify([...this.open]));
      localStorage.setItem("shut", JSON.stringify([...this.shut]));
      cx.notify();
    };
    const line = s.detail ?? (s.cwd && s.cwd !== home() ? shortPath(s.cwd) : null);
    const tip = [
      unread ? "Finished while you were elsewhere" : null,
      s.cwd ? `Started in ${shortPath(s.cwd)}` : null,
      configDirs().length > 1 ? `Profile ${s.configDir.split("/").pop()}` : null,
      "Double-click to rename",
    ].filter(Boolean).join("\n");
    const menu = (_e, cx) => {
      cx?.stop_propagation?.();
      openOverlay({ mod: KEY, kind: "popup", width: 210, height: 163,
        props: { sessionMenu: { key, jobId: s.jobId, sessionId: s.sessionId, cwd: s.cwd, name, unread,
          kind: s.kind, pid: s.pid, configDir: s.configDir, status } } });
    };
    const sub = (a) => h_flex().w_full().h(24).items_center().children(this.rails(spine))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().pl(30).text_size(13.2)
        .child(this.dot(t, "working"))
        .child(div().flex_none().text_color(t.muted).child(a.type))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(a.description)));
    const mark = (x) => div().w(16).flex_none().flex().justify_center().items_center()
      .child(x.status === "completed" ? svg("mods/workspace-chrome/check.svg").size(12).text_color(t.dim)
        : x.status === "in_progress" && status === "working" ? div().text_size(14).line_height(1).text_color(t.working)
          .frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 80)
        : x.status === "in_progress" ? div().size(7).rounded(4).bg(t.accent)
        : div().size(7).rounded(4).border_1().border_color(t.muted));
    const task = (x) => h_flex().w_full().h(22).items_center().children(this.rails(spine))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().pl(30).pr(8).text_size(13.2)
        .child(mark(x))
        .child(div().flex_1().min_w(0).truncate()
          .text_color(x.status === "completed" ? t.dim : x.status === "in_progress" ? t.foreground : t.muted)
          .when(x.status === "completed", (el) => el.line_through())
          .child(x.status === "in_progress" && status === "working" && x.doing ? x.doing : x.text)));
    const more = tasks.length - 8;
    const chip = h_flex().id(`tk-${key}`).h(22).px(6).gap(4).flex_none().items_center().rounded(6)
      .text_size(12.5).text_color(done === tasks.length ? GREEN : t.muted).hover((x) => x.bg(t.raised)).cursor_pointer()
      .tooltip(showTasks ? "Hide its tasks" : "Show its tasks")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); toggleTasks(cx); })
      .child(svg(`mods/workspace-chrome/chevron-${showTasks ? "down" : "right"}.svg`).size(11))
      .child(`${done}/${tasks.length}`);
    const row = h_flex().id(`s-${key}`).w_full().h(46).items_center().rounded(7)
      .when(!this.drag?.moved, (el) => el.hover((x) => x.bg(t.hover)))
      .when(on, (el) => el.bg(t.selected))
      .when(Boolean(lifted), (el) => el.opacity(0.4))
      .cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (e) => {
        this.drag = { kind: "session", key, s, name, color, x: e.position.x, y: e.position.y, moved: false };
        this.dragged = false;
      })
      // Click opens it; double-click renames it.
      .on_click((e, cx) => {
        if (this.drag?.moved || this.dragged) return;
        if (e.click_count >= 2) this.renameDialog(key, name); else this.go(s);
        cx.notify();
      })
      .on_mouse_down("right", menu)
      .children(this.rails(spine))
      // The selection bar, in the folder's colour.
      .child(div().w(2).h(28).flex_none().rounded(1).bg(on ? color : "#00000000"))
      .child(h_flex().flex_1().min_w(0).h_full().pl(4).pr(8).gap(8).items_center()
        .child(this.dot(t, status, 9, unread))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(14.8).text_color(t.foreground).child(name)
            .when(unread, (el) => el.font_semibold()).when(!unread, (el) => el.font_medium()))
          .when(Boolean(line), (el) => el.child(div().truncate().text_size(12.8).text_color(t.muted).child(line))))
        .when(tasks.length > 0, (el) => el.child(chip))
        .when(this.hover === `s-${key}` && !this.drag?.moved, (el) => el
          .child(this.iconButton(t, `sm-${key}`, `mods/${KEY}/more.svg`, "Rename, move to…", () => menu()))));
    const wrap = v_flex().id(`sw-${key}`).w_full().when(this.isOver(folder, "into"), (el) => el.bg(tint(color, "14") ?? t.hover));
    return this.target(wrap, folder)
      .child(this.hovering(row, `s-${key}`))
      .when(showTasks, (el) => el.children(tasks.slice(0, 8).map(task))
        .when(more > 0, (el) => el.child(h_flex().w_full().h(20).items_center().children(this.rails(spine))
          .child(div().pl(52).text_size(12.5).text_color(t.dim).child(`${more} more`)))))
      .children(s.subs.filter((a) => !a.finished).map(sub));
  }

  folderRow(t, v, f, spine) {
    const d = v.d;
    const color = colorOf(d, f);
    const folded = this.folded.has(f.id);
    const dragging = Boolean(this.drag?.moved);
    const lineAt = this.isOver(f.id, "before") ? "before" : this.isOver(f.id, "after") ? "after" : null;
    const lifted = dragging && this.drag.kind === "folder" && this.drag.id === f.id;
    const top = spine.length === 0;
    const hovered = this.hover === `f-${f.id}` && !dragging;
    const members = v.members.get(f.id) ?? [];
    const deep = spine.length + 1 >= SETTINGS.maxDepth;
    const empty = !members.length && !childrenOf(d, f.id).length;
    const menu = () => openOverlay({ mod: KEY, kind: "popup", width: 260, height: deep ? 170 : 204, props: { menu: f.id, empty } });
    // While dragging: the top edge = above it; the rest = inside it. A closed folder's bottom edge
    // = below it (an open one's bottom edge is where its contents start, so that's inside too).
    const zone = (pos, el) => el.on_mouse_move((_e, cx) => this.setOver({ id: f.id, pos }, cx));
    const zones = v_flex().absolute().inset_0()
      .child(zone("before", div().w_full().h(8).flex_none()))
      .child(zone("into", div().w_full().flex_1()))
      .when(folded, (el) => el.child(zone("after", div().w_full().h(8).flex_none())));
    const line = (at) => div().absolute().h(2).rounded(1).bg(t.accent).left(spine.length * INDENT + 16).right(6)
      .when(at === "before", (el) => el.top(-1)).when(at === "after", (el) => el.bottom(-1));
    const tip = [f.path ? `New sessions start in ${shortPath(tidy(f.path))}` : null, "Drag to move, double-click to edit"]
      .filter(Boolean).join("\n");
    const label = div().truncate().text_size(top ? 15.6 : 14.8).text_color(t.foreground).child(f.name)
      .when(top, (el) => el.font_semibold()).when(!top, (el) => el.font_medium());
    const row = h_flex().id(`f-${f.id}`).relative().w_full().h(top ? 34 : 30).items_center().rounded(7)
      // Space above a top-level folder only where the one before it is open: closed ones sit close.
      .when(top, (el) => {
        const roots = childrenOf(d, null);
        const prev = roots[roots.findIndex((x) => x.id === f.id) - 1];
        return el.mt(prev && !this.folded.has(prev.id) ? 10 : 2);
      })
      .when(this.isOver(f.id, "into"), (el) => el.bg(tint(color, "33") ?? t.hover))
      .when(Boolean(lifted), (el) => el.opacity(0.4))
      .when(!dragging, (el) => el.hover((x) => x.bg(t.hover)))
      .cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (e) => {
        this.drag = { kind: "folder", id: f.id, name: f.name, color, x: e.position.x, y: e.position.y, moved: false };
        this.dragged = false;
      })
      // Click folds it; double-click edits it (the second click undoes the first one's fold).
      .on_click((e, cx) => {
        if (this.drag?.moved || this.dragged) return;
        this.toggle(this.folded, f.id, "folded");
        if (e.click_count >= 2) this.folderDialog(null, f.id);
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); menu(); })
      .children(this.rails(spine))
      .child(div().w(INDENT).flex_none().flex().justify_center().text_color(t.muted)
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(13)))
      .child(svg(`mods/${KEY}/${folded ? "folder" : "folder-open"}.svg`).size(top ? 18 : 16).flex_none().text_color(color))
      .child(this.rollup(t, h_flex().flex_1().min_w(0).pl(8).pr(4).gap(8).items_center().child(label), folded ? members : [], v))
      .when(hovered, (el) => el.child(h_flex().pr(4).gap(2)
        .child(this.iconButton(t, `fn-${f.id}`, "mods/workspace-chrome/plus.svg", "New session", () => this.newSession(f.id), 16))
        .child(this.iconButton(t, `fm-${f.id}`, `mods/${KEY}/more.svg`, "Folder options", menu))))
      .when(Boolean(lineAt), (el) => el.child(line(lineAt)))
      .when(dragging && !lifted, (el) => el.child(zones));
    return this.hovering(row, `f-${f.id}`);
  }

  // An open folder with nothing in it: one quiet way in.
  ghostRow(t, f, spine) {
    return h_flex().id(`g-${f.id}`).w_full().h(30).items_center().rounded(7).cursor_pointer().text_color(t.dim)
      .hover((x) => x.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.newSession(f.id))
      .children(this.rails(spine))
      .child(div().w(2).flex_none())
      .child(h_flex().pl(4).gap(8).items_center().text_size(13.8)
        .child(div().w(16).flex_none().flex().justify_center().child(svg("mods/workspace-chrome/plus.svg").size(14)))
        .child("New session"));
  }

  // Unsorted: sessions in no folder. Always last.
  unsortedRow(t, v, unsorted) {
    const folded = this.folded.has(UNSORTED);
    const dragging = Boolean(this.drag?.moved);
    const hovered = this.hover === "unsorted" && !dragging;
    const label = div().text_size(15.6).font_semibold().text_color(t.foreground).child(SETTINGS.unsortedName);
    const row = h_flex().id("unsorted").w_full().h(34).items_center().rounded(7)
      .when(this.isOver(null, "into"), (el) => el.bg(tint(NEUTRAL, "33")))
      .when(!dragging, (el) => el.hover((x) => x.bg(t.hover))).cursor_pointer()
      .on_click((_e, cx) => { if (this.dragged) return; this.toggle(this.folded, UNSORTED, "folded"); cx.notify(); })
      .child(div().w(INDENT).flex_none().flex().justify_center().text_color(t.muted)
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(13)))
      .child(svg(`mods/${KEY}/tray.svg`).size(17).flex_none().text_color(t.muted))
      .child(this.rollup(t, h_flex().flex_1().min_w(0).pl(8).gap(8).items_center().child(label), folded ? unsorted : [], v))
      .when(hovered, (el) => el.child(h_flex().pr(4)
        .child(this.iconButton(t, "un-new", "mods/workspace-chrome/plus.svg", "New session", () => this.newSession(null), 16))));
    return this.target(this.hovering(row, "unsorted"), null);
  }

  emptyState(t) {
    return v_flex().mx(8).mt(12).p(12).gap(8).rounded(9).border_1().border_color(t.border)
      .child(div().text_size(14.4).text_color(t.foreground).child("Sort your sessions into folders"))
      .child(div().text_size(13.2).text_color(t.muted)
        .child(`Folders can nest ${SETTINGS.maxDepth} deep and each gets a colour. Hover one to start a session in it.`))
      .child(h_flex().id("empty-add").h(32).px(10).gap(6).items_center().rounded(7).bg(t.raised).cursor_pointer().self_start()
        .hover((x) => x.bg(t.hover)).on_click(() => this.folderDialog(null))
        .child(svg("mods/workspace-chrome/folder-plus.svg").size(15)).child(div().text_size(14).child("New folder")));
  }

  // ---- the panel ----

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (p.menu) return this.renderMenu(t, p);
    if (p.pick) return this.renderPick(t, p);
    if (p.sessionMenu) return this.renderSessionMenu(t, p);
    if (p.removeDialog) return this.renderRemove(t, p);
    if (p.folderDialog || p.sessionDialog || p.renameDialog) return this.renderDialog(t, p);

    // Everything the rows need, worked out once.
    const d = data();
    const look = this.snapshot();
    // A session removed in its dialog vanishes at once (the remove re-renders every mod),
    // not at the next refresh.
    this.sessions = this.sessions.filter((s) => !hidden(d, s));
    this.processRemovals(d, cx);
    const status = new Map(this.sessions.map((s) => [s, this.statusOf(s, look)]));
    const inFolder = this.inOrder(d, status).byFolder;
    // Every session at or below each folder, for its roll-up.
    const members = new Map();
    const gather = (id) => {
      const all = [...(inFolder.get(id) ?? []), ...childrenOf(d, id).flatMap((c) => gather(c.id))];
      members.set(id, all);
      return all;
    };
    childrenOf(d, null).forEach((f) => gather(f.id));
    const v = { d, look, status, members };

    // The tree, flattened into rows; `spine` is the colour of each level above.
    const rows = [];
    const walk = (parent, spine) => {
      for (const f of childrenOf(d, parent)) {
        rows.push(this.folderRow(t, v, f, spine));
        if (this.folded.has(f.id)) continue;
        const color = colorOf(d, f);
        const inner = [...spine, color];
        const mine = inFolder.get(f.id) ?? [];
        for (const s of mine) rows.push(this.sessionRow(t, v, s, color, inner, f.id));
        walk(f.id, inner);
        if (!mine.length && !childrenOf(d, f.id).length) rows.push(this.ghostRow(t, f, inner));
      }
    };
    walk(null, []);
    const unsorted = inFolder.get(UNSORTED) ?? [];
    const dragging = Boolean(this.drag?.moved);

    return v_flex().id("root").relative().size_full().bg(t.chrome).text_color(t.foreground)
      .on_mouse_down("left", () => { this.dragged = false; })
      .on_window_mouse_move((e, cx) => {
        const dr = this.drag;
        if (!dr) return;
        if (e.pressed_button !== "left") { this.endDrag(); cx.notify(); return; }
        if (!dr.moved && Math.hypot(e.position.x - dr.x, e.position.y - dr.y) < 5) return;
        dr.moved = true;
        this.ptr = e.local_position;
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => {
        const dr = this.drag;
        if (dr?.moved) {
          const o = this.over;
          if (o && !o.invalid) {
            if (dr.kind === "folder") moveFolderTo(dr.id, o);
            else assign(dr.s, o.id ?? null);
          }
          this.dragged = true;
        }
        this.endDrag();
        cx.notify();
      })
      .child(h_flex().pl(14).pr(8).pt(10).pb(6).items_center().gap(2)
        .child(div().flex_1().text_size(15.6).font_semibold().child("Claude Session Manager"))
        .child(this.iconButton(t, "add-folder", "mods/workspace-chrome/folder-plus.svg", "New folder", () => this.folderDialog(null), 16))
        .child(this.iconButton(t, "settings", "mods/workspace-chrome/settings.svg", "Settings", (cx) => this.openSettings(cx), 15)))
      .when(Boolean(SETTINGS_ERROR || this.error), (el) => el
        .child(div().px(14).pb(6).text_size(13.2).text_color(t.blocked).child(SETTINGS_ERROR ?? this.error)))
      .child(v_flex().id("list").flex_1().min_h(0).px(6).pb(12).overflow_y_scrollbar()
        .when(this.loaded && d.folders.length === 0, (el) => el.child(this.emptyState(t)))
        .children(rows)
        .child(div().h(1).mx(8).mt(14).mb(4).bg(t.border))
        .child(this.unsortedRow(t, v, unsorted))
        .when(!this.folded.has(UNSORTED), (el) => el
          .children(unsorted.map((s) => this.sessionRow(t, v, s, NEUTRAL, [NEUTRAL], null)))))
      .when(dragging && Boolean(this.ptr), (el) => el.child(this.dragLabel(t, d)));
  }
}
