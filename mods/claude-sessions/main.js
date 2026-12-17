// Claude session manager: your Claude Code sessions in your own folders (up to five deep),
// each folder with its own colour and, optionally, a place on disk. Start a session in any
// folder; it opens in its own tab. Clicking a session switches to its tab.
//
// Reads, per Claude config folder (settings.json "claudeConfigDirs"):
//   jobs/<id>/state.json      background sessions (what agent view lists)
//   sessions/<pid>.json       interactive sessions
//   projects/<cwd>/<session>/subagents/*.meta.json   each session's subagents
// Keeps the folders in shared("claude-sessions"):
//   { folders: [{ id, name, parent, color, path, order }],
//     assigned: { "job:<id>" | "sid:<sessionId>": folderId },
//     pending: [{ name, folder, at }] }

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popup } from "gpui-base";
import * as fs from "fs/promises";
import { exec, hc, home, spaces, checking, terminals, agents, run, theme, shared, setShared, openOverlay, closeOverlay, props, window } from "herdr";

const KEY = "claude-sessions";
const DIR = `${home()}/.config/herdr-app/mods/${KEY}`;
const START = `${DIR}/start.sh`;
// settings.json here holds the defaults and is replaced when the mod updates; your own
// settings live in ~/.config/herdr-app/claude-sessions.json and win over it.
const DEFAULTS_FILE = `${DIR}/settings.json`;
const SETTINGS_FILE = `${home()}/.config/herdr-app/claude-sessions.json`;
const UNSORTED = "__unsorted__";
const POLL_MS = 4000;
const RANK = { blocked: 4, working: 3, done: 2, idle: 1 };
const WHITE = "#ffffff";
const NEUTRAL = "#7c8aa5";
const GREEN = "#5fd35f";
const YELLOW = "#ffc53d";
const INDENT = 16;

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
const readJson = async (path) => {
  try { return JSON.parse(await fs.readFile(path, "utf8")); } catch { return null; }
};
const list = async (dir) => {
  try { return await fs.readdir(dir); } catch { return []; }
};

// ---- settings: settings.json beside this file, over the defaults ----

let SETTINGS = DEFAULTS;
let SETTINGS_ERROR = null;
async function loadSettings() {
  const read = async (path) => {
    let raw;
    try { raw = await fs.readFile(path, "utf8"); } catch { return {}; }
    return JSON.parse(raw);
  };
  let shipped = {}, own = {};
  SETTINGS_ERROR = null;
  try { shipped = await read(DEFAULTS_FILE); } catch {}
  try { own = await read(SETTINGS_FILE); } catch (e) {
    SETTINGS_ERROR = `${shortPath(SETTINGS_FILE)} isn't valid JSON (${String(e.message ?? e).slice(0, 80)}); using the defaults.`;
  }
  const s = { ...DEFAULTS, ...shipped, ...own };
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

// A session's name in this panel (Claude has no way to rename a running session from outside it).
const renameSession = (key, name) => save((d) => {
  const names = { ...d.names };
  if (name) names[key] = name; else delete names[key];
  return { ...d, names };
});
// Renames waiting to be typed into their session as /rename.
const queueRename = (key, name) => save((d) => ({ ...d, renames: [...d.renames.filter((r) => r.key !== key), { key, name, at: Date.now(), tries: 0 }] }));
const finishRename = (key, keepName = false) => save((d) => {
  const names = { ...d.names };
  if (!keepName) delete names[key];
  return { ...d, names, renames: d.renames.filter((r) => r.key !== key) };
});
// The text after Claude's prompt mark (❯) on the last line that has one; null if there's none.
const promptText = (screen) => {
  const lines = String(screen ?? "").split("\n").slice(-60);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*❯\s?(.*)$/.exec(lines[i]);
    if (m) return m[1].trim();
  }
  return null;
};
const pause = (ms) => exec("sleep", [String(ms / 1000)]).catch(() => {});

const addRecent = (path) => save((d) => ({ ...d, recent: [path, ...d.recent.filter((x) => x !== path)].slice(0, 8) }));

// How many levels of folders hang below this one (0 for none).
const heightOf = (d, id) => Math.max(0, ...childrenOf(d, id).map((c) => 1 + heightOf(d, c.id)));
const isInside = (d, id, maybeParent) => { for (let x = byId(d, id); x; x = x.parent ? byId(d, x.parent) : null) if (x.id === maybeParent) return true; return false; };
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
  return { ...d, folders: d.folders.map((x) => (x.id === id ? { ...x, parent: at.parent, order: order.get(id) } : order.has(x.id) ? { ...x, order: order.get(x.id) } : x)) };
});

const assign = (s, folder) => save((d) => ({ ...d, assigned: { ...d.assigned, [keyOf(s)]: folder ?? UNSORTED } }));
const upsertFolder = (f) => save((d) => {
  const exists = d.folders.some((x) => x.id === f.id);
  if (exists) return { ...d, folders: d.folders.map((x) => (x.id === f.id ? { ...x, ...f } : x)) };
  const order = Math.max(-1, ...childrenOf(d, f.parent ?? null).map((x) => x.order ?? 0)) + 1;
  return { ...d, folders: [...d.folders, { ...f, order }] };
});
// Removing a folder hands its subfolders and sessions to its parent.
const removeFolder = (id) => save((d) => {
  const f = byId(d, id);
  if (!f) return d;
  const parent = f.parent ?? null;
  const assigned = {};
  for (const [k, v] of Object.entries(d.assigned)) assigned[k] = v === id ? (parent ?? UNSORTED) : v;
  return { ...d, folders: d.folders.filter((x) => x.id !== id).map((x) => (x.parent === id ? { ...x, parent } : x)), assigned };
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

async function loadSessions() {
  const out = [];
  const interactive = [];
  for (const dir of configDirs()) {
    for (const id of await list(`${dir}/jobs`)) {
      const j = await readJson(`${dir}/jobs/${id}/state.json`);
      if (!j?.sessionId) continue;
      const needs = typeof j.needs === "string" ? j.needs : j.needs ? "needs input" : null;
      out.push({
        pid: null, sessionId: j.sessionId, configDir: dir, kind: "bg", jobId: id,
        name: j.name || (j.intent ?? id).slice(0, 60), derivedName: false,
        // tempo is what it's doing now; state stays "working" until the job ends.
        status: needs || j.tempo === "blocked" ? "blocked"
          : j.tempo && j.tempo !== "active" && mapStatus(j.state) === "working" ? "idle"
          : mapStatus(j.state),
        detail: needs ?? j.detail ?? null, intent: j.intent ?? null,
        cwd: j.originCwd ?? j.cwd ?? null,
        createdAt: time(j.createdAt), startedAt: time(j.updatedAt) || time(j.createdAt),
        subs: await subagents(dir, j.sessionId, [j.cwd, j.originCwd]),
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
      out.push({
        pid: s.pid, sessionId: s.sessionId, configDir: s.configDir, kind: "interactive", jobId: null,
        name: s.name ?? s.sessionId.slice(0, 8), derivedName: s.nameSource === "derived",
        status: mapStatus(s.status), detail: null, intent: null, cwd: s.cwd ?? null,
        createdAt: s.startedAt ?? 0, startedAt: s.startedAt ?? 0,
        subs: await subagents(s.configDir, s.sessionId, [s.cwd]),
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
    const s = sessions.find((x) => x.name === p.name && !assigned[keyOf(x)] && (x.createdAt || x.startedAt) >= p.at - 60_000);
    if (s) assigned[keyOf(s)] = p.folder ?? UNSORTED;
    else if (now - p.at < 15 * 60_000) left.push(p);
  }
  if (left.length !== d.pending.length) setShared(KEY, { ...d, assigned, pending: left });
}

// ---- the view ----

export default class ClaudeSessions extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.sessions = [];
    this.error = null;
    this.loaded = false;
    if (p.menu) return this.refresh(cx);
    if (p.pick || p.sessionMenu) return;
    if (p.folderDialog || p.sessionDialog || p.renameDialog) return this.initDialog(p, cx);
    this.drag = null;
    this.over = undefined;
    this.ptr = null;
    this.dragged = false;
    try { this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]")); } catch { this.folded = new Set(); }
    try { this.open = new Set(JSON.parse(localStorage.getItem("open") ?? "[]")); } catch { this.open = new Set(); }
    this.refresh(cx);
    if (checking()) return;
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
    const start = tidy(this.where || SETTINGS.defaultLocation);
    const mac = window()?.platform === "macos";
    cx.spawn(async (cx) => {
      let path = "";
      try {
        if (mac) {
          const script = `POSIX path of (choose folder with prompt "Start the session in" default location (POSIX file ${JSON.stringify(start)}))`;
          path = (await exec("osascript", ["-e", script])).stdout.trim();
        } else {
          path = (await exec("zenity", ["--file-selection", "--directory", `--filename=${start}/`])).stdout.trim();
        }
      } catch {}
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
        this.sessions = await loadSessions();
        settlePending(this.sessions);
        if (!props()?.menu) this.processRenames().catch(() => { this.renaming = false; });
        this.loaded = true;
        this.error = null;
      } catch (e) {
        this.error = String(e);
      }
      cx.notify();
    });
  }

  // Types /rename into the session, one at a time, only while it's idle with nothing typed.
  async processRenames() {
    if (this.renaming || checking()) return;
    const job = data().renames[0];
    if (!job) return;
    const s = this.sessions.find((x) => keyOf(x) === job.key);
    if (!s || Date.now() - job.at > 30 * 60_000 || job.tries >= 3) return finishRename(job.key, Boolean(s));
    if (s.name === job.name) return finishRename(job.key);
    const status = this.statusOf(s);
    if (status === "working" || status === "blocked") return;
    this.renaming = true;
    try {
      const term = this.attached(s) ?? this.terminalOf(s);
      const bump = () => save((d) => ({ ...d, renames: d.renames.map((r) => (r.key === job.key ? { ...r, tries: (r.tries ?? 0) + 1 } : r)) }));
      if (term) {
        // Open in a tab: type it there, unless something's half-typed.
        const text = promptText((await hc(["read", term.address])).stdout);
        if (text !== "") return;
        await hc(["send", term.address, `/rename ${job.name}`]);
        bump();
      } else if (s.kind === "bg" && s.jobId) {
        // Not open: a short-lived hidden terminal for it.
        const r = await hc(["run", "--bg", "--json", "--rm", "--no-parent", "--name", `cs-rename-${s.jobId}`,
          "--", "/bin/sh", START, "attach", s.configDir, SETTINGS.claudeCommand, s.jobId]);
        const addr = JSON.parse(r.stdout).address;
        try {
          let ready = false;
          for (let i = 0; i < 24 && !ready; i++) {
            await pause(500);
            ready = promptText((await hc(["read", addr])).stdout) === "";
          }
          if (ready) { await hc(["send", addr, `/rename ${job.name}`]); await pause(2500); }
        } finally {
          await hc(["kill", addr]).catch(() => {});
        }
        bump();
      }
    } finally {
      this.renaming = false;
    }
  }

  toggle(set, key, store) {
    if (set.has(key)) set.delete(key); else set.add(key);
    localStorage.setItem(store, JSON.stringify([...set]));
  }

  // ---- tabs ----

  terminalOf(s) {
    if (!s.pid) return null;
    return terminals().find((t) => t.state === "live" && t.foreground?.pid === s.pid) ?? null;
  }
  tabOf(address) {
    return terminals().find((t) => t.address === address)?.labels?.["herdr.tab"] ?? null;
  }
  attached(s) {
    if (s.kind !== "bg" || !s.jobId) return null;
    const all = terminals().filter((t) => {
      if (t.state !== "live") return false;
      const a = [...(t.argv ?? []), ...(t.foreground?.argv ?? [])];
      const i = a.indexOf(s.jobId);
      return i > 0 && (a[i - 1] === "attach" || a.join(" ").includes(`attach ${s.jobId}`));
    });
    return all.find((t) => t.labels?.["herdr.tab"]) ?? all[0] ?? null;
  }
  activeTab() {
    const space = spaces().find((sp) => sp.active);
    return space?.tabs.find((tb) => tb.active)?.id ?? null;
  }
  helper(args, name) {
    run("tab.new", { name, argv: ["/bin/sh", START, ...args], focus: true });
  }

  // Each session gets its own tab: switch to it, or open it the first time.
  go(s, term) {
    const open = term ?? this.attached(s);
    if (open) {
      const tab = this.tabOf(open.address);
      if (tab) run("tab.select", { id: tab });
      else run("terminal.keep", { terminal: open.address, place: "tab" });
      return;
    }
    if (s.kind !== "bg" || !s.jobId) return;
    this.helper(["attach", s.configDir, SETTINGS.claudeCommand, s.jobId], this.title(s, null));
  }

  // Opens your settings file in $EDITOR (nano if unset), first making it from the defaults.
  openSettings(cx) {
    cx.spawn(async () => {
      let there = false;
      try { there = await fs.exists(SETTINGS_FILE); } catch {}
      if (!there) {
        let text = JSON.stringify(DEFAULTS, null, 2);
        try { text = await fs.readFile(DEFAULTS_FILE, "utf8"); } catch {}
        try { await fs.writeFile(SETTINGS_FILE, text); } catch {}
      }
      run("tab.new", { name: "Claude sessions settings", argv: ["/bin/sh", "-c", 'exec ${EDITOR:-nano} "$1"', "sh", SETTINGS_FILE], focus: true });
    });
  }

  title(s, term) {
    const own = data().names[keyOf(s)];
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
  renameDialog(s) {
    openOverlay({ mod: KEY, kind: "dialog", width: 420, height: 230, props: { renameDialog: true, key: keyOf(s), name: this.title(s, this.terminalOf(s)), original: s.name } });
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
    const where = tidy(SETTINGS.askForLocation ? this.where || p.location : p.location);
    cx.spawn(async (cx) => {
      let ok = false;
      try { ok = await fs.exists(where); } catch {}
      if (!ok) { this.problem = `No folder at ${shortPath(where)}.`; cx.notify(); return; }
      save((d) => ({ ...d, pending: [...d.pending, { name, folder: p.folder ?? null, at: Date.now() }] }));
      addRecent(where);
      // Its own tab: Claude asks there whether to trust a new folder, then it opens.
      this.helper(["new", configDirs()[0], SETTINGS.claudeCommand, SETTINGS.newSessionMode === "interactive" ? "interactive" : "background",
        where, name, JSON.stringify(name)], name);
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
      .when(!c, (el) => el.flex().items_center().justify_center().text_size(11).text_color(WHITE).child("–"))
      .tooltip(c ? c : parent ? "Same as parent" : "No colour")
      .on_click((_e, cx) => { this.color = c; cx.notify(); });
    const title = p.renameDialog ? "Rename session" : p.sessionDialog ? "New session" : editing ? "Edit folder" : parent ? `New folder in ${parent.name}` : "New folder";
    // The location box: a field, a Choose… button, and suggestions under it while it has the keyboard.
    const showList = this.whereFocus && this.suggest.length > 0;
    const list = v_flex().id("where-list").w(p.folderDialog ? 312 : 312).p(4).rounded(9).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .children(this.suggest.map((sg, i) => h_flex().id(`sg-${i}`).h(30).px(8).gap(8).rounded(6).items_center().cursor_pointer()
        .when(i === this.hi, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.acceptSuggest(i, cx); })
        .child(svg("mods/workspace-chrome/folder.svg").size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(14).text_color(t.foreground).child(shortPath(sg.path)))
        .when(Boolean(sg.hint), (el) => el.child(div().flex_none().text_size(12.5).text_color(t.dim).child(sg.hint)))));
    const whereBox = h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(Popup.new("where-pop", field(this.whereInput).w_full()).w_full().anchor("top_left")
        .when(showList, (el) => el.content(list))))
      .child(h_flex().id("browse").h(41).px(12).gap(6).flex_none().items_center().rounded(9).border_1().border_color(t.input).bg(t.raised)
        .text_size(14.4).text_color(t.foreground).cursor_pointer().hover((x) => x.bg(t.hover)).tooltip("Choose a folder")
        .on_click((_e, cx) => this.browse(cx))
        .child(svg("mods/workspace-chrome/folder.svg").size(15)).child("Choose…"));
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

  // A folder's menu: ⋯ or right-click.
  renderMenu(t, p) {
    const d = data();
    const f = byId(d, p.menu);
    if (!f) return div();
    const deep = depthOf(d, f) + 1 >= SETTINGS.maxDepth;
    const item = (id, text, action, danger = false) => h_flex().id(id).h(34).px(10).rounded(7).items_center().text_size(15)
      .text_color(danger ? t.blocked : t.foreground).hover((el) => el.bg(t.hover)).cursor_pointer()
      .on_click(() => { closeOverlay(p.overlay); action(); }).child(text);
    // Only an empty folder can go, so nothing is ever removed by surprise.
    const empty = this.loaded && !childrenOf(d, f.id).length && !this.sessions.some((s) => folderOf(d, s) === f.id);
    return v_flex().id("menu").w_full().p(5).bg(t.popover)
      .child(item("m-new", "New session", () => this.newSession(f.id)))
      .when(!deep, (el) => el.child(item("m-sub", "New subfolder", () => this.folderDialog(f.id))))
      .child(item("m-edit", "Edit name, colour, location…", () => this.folderDialog(null, f.id)))
      .child(div().h(1).my(4).bg(t.border))
      .child(empty
        ? item("m-rm", "Remove folder", () => removeFolder(f.id), true)
        : h_flex().id("m-rm").h(34).px(10).rounded(7).items_center().text_size(15).text_color(t.dim)
          .tooltip("Move or finish everything in this folder first: only an empty folder can be removed")
          .child("Remove folder"));
  }

  // A session's menu: … or right-click.
  renderSessionMenu(t, p) {
    const m = p.sessionMenu;
    const item = (id, text, action) => h_flex().id(id).h(34).px(10).rounded(7).items_center().text_size(15)
      .text_color(t.foreground).hover((el) => el.bg(t.hover)).cursor_pointer()
      .on_click(() => { closeOverlay(p.overlay); action(); }).child(text);
    const n = data().folders.length + 2;
    return v_flex().id("smenu").w_full().p(5).bg(t.popover)
      .child(item("sm-rename", "Rename…", () => openOverlay({ mod: KEY, kind: "dialog", width: 420, height: 230,
        props: { renameDialog: true, key: m.key, name: m.name, original: m.original } })))
      .child(item("sm-move", "Move to…", () => openOverlay({ mod: KEY, kind: "popup", width: 260, height: Math.min(520, 50 + n * 32),
        props: { pick: { jobId: m.jobId, sessionId: m.sessionId, cwd: m.cwd } } })));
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
  // everything inside it. Actions show on hover (and on right-click); collapsed folders say only
  // what needs you.

  dot(t, status, size = 8) {
    // Braille frames read crisp at any rate; a turning svg is capped near 30 fps.
    if (status === "working") return div().w(16).flex_none().flex().justify_center().text_size(17).line_height(1).text_color(t.working)
      .frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 80);
    // Idle or done: green. Waiting for you: yellow.
    return div().w(16).flex_none().flex().justify_center()
      .child(div().size(size).rounded(size / 2).bg(status === "blocked" ? YELLOW : GREEN));
  }
  statusOf(s, term = this.terminalOf(s)) {
    const herdr = term ? agents().find((a) => a.address === term.address)?.status : null;
    return herdr && RANK[herdr] > RANK[s.status] ? herdr : s.status;
  }
  worst(members) {
    return members.map((s) => this.statusOf(s)).sort((a, b) => (RANK[b] ?? 0) - (RANK[a] ?? 0))[0] ?? null;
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
        if (this.drag?.moved && this.over?.id === id && this.over.pos === "into" && this.folded.has(id)) { this.toggle(this.folded, id, "folded"); cx.notify(); }
      });
    }
    cx.notify();
  }
  isOver(id, pos) {
    return Boolean(this.drag?.moved) && Boolean(this.over) && !this.over.invalid && (this.over.id ?? null) === (id ?? null) && this.over.pos === pos;
  }
  target(el, folder) {
    return el.on_mouse_move((_e, cx) => this.setOver({ id: folder, pos: "into" }, cx));
  }
  // The spine: one 16px column per level, a 1px line in that level's folder colour.
  rails(colors) {
    return colors.map((c, i) => div().w(INDENT).flex_none().self_stretch().flex().justify_center()
      .child(div().w(2).h_full().bg(tint(c, "a6") ?? NEUTRAL)));
  }

  sessionRow(t, s, color, spine, folder) {
    const term = this.terminalOf(s);
    const status = this.statusOf(s, term);
    const running = s.subs.filter((a) => !a.finished);
    const shown = running;
    const name = this.title(s, term);
    const key = keyOf(s);
    const lifted = this.drag?.moved && this.drag.kind === "session" && this.drag.key === key;
    const open = term ?? this.attached(s);
    const on = Boolean(open) && this.tabOf(open.address) === this.activeTab();
    const dropHere = this.isOver(folder, "into");
    const line = s.detail ?? (s.cwd && s.cwd !== home() ? shortPath(s.cwd) : null);
    const tip = [s.cwd ? `Started in ${shortPath(s.cwd)}` : null, configDirs().length > 1 ? `Profile ${s.configDir.split("/").pop()}` : null].filter(Boolean).join("\n");
    const pick = (_e, cx) => {
      cx?.stop_propagation?.();
      openOverlay({ mod: KEY, kind: "popup", width: 200, height: 86,
        props: { sessionMenu: { key, jobId: s.jobId, sessionId: s.sessionId, cwd: s.cwd, name, original: s.name } } });
    };
    const sub = (a, i) => h_flex().w_full().h(24).items_center().children(this.rails(spine))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().pl(30).text_size(13.2)
        .child(a.finished ? div().w(16).flex_none().flex().justify_center().child(div().size(6).rounded(3).bg(t.dim)) : this.dot(t, "working"))
        .child(div().flex_none().text_color(t.muted).child(a.type))
        .child(div().flex_1().min_w(0).truncate().text_color(a.finished ? t.dim : t.foreground).child(a.description)));
    return this.target(v_flex().id(`sw-${key}`).w_full().when(Boolean(dropHere), (el) => el.bg(tint(color, "14") ?? t.hover)), folder)
      .child(this.hovering(h_flex().id(`s-${key}`).w_full().h(46).items_center().rounded(7)
        .when(!this.drag?.moved, (el) => el.hover((x) => x.bg(t.hover)))
        .when(on, (el) => el.bg(t.selected))
        .when(Boolean(lifted), (el) => el.opacity(0.4))
        .cursor_pointer().tooltip([tip, "Double-click to rename"].filter(Boolean).join("\n"))
        .on_mouse_down("left", (e) => { this.drag = { kind: "session", key, s, name, color, x: e.position.x, y: e.position.y, moved: false }; this.dragged = false; })
        // Click opens it; double-click renames it.
        .on_click((e, cx) => {
          if (this.drag?.moved || this.dragged) return;
          if (e.click_count >= 2) this.renameDialog(s); else this.go(s, term);
          cx.notify();
        })
        .on_mouse_down("right", pick)
        .children(this.rails(spine))
        // The selection bar, in the folder's colour.
        .child(div().w(2).h(28).flex_none().rounded(1).bg(on ? color : "#00000000"))
        .child(h_flex().flex_1().min_w(0).h_full().pl(4).pr(8).gap(8).items_center()
          .child(this.dot(t, status, 9))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(14.8).font_medium().text_color(t.foreground).child(name))
            .when(Boolean(line), (el) => el.child(div().truncate().text_size(12.8).text_color(t.muted).child(line))))
          .when(this.hover === `s-${key}` && !this.drag?.moved, (el) => el.child(this.iconButton(t, `sm-${key}`, `mods/${KEY}/more.svg`, "Rename, move to…", () => pick())))), `s-${key}`))
      .children(shown.map(sub));
  }

  folderRow(t, d, f, spine, all, deep) {
    const color = colorOf(d, f);
    const folded = this.folded.has(f.id);
    const dragging = Boolean(this.drag?.moved);
    const dropHere = this.isOver(f.id, "into");
    const lineAt = this.isOver(f.id, "before") ? "before" : this.isOver(f.id, "after") ? "after" : null;
    const lifted = dragging && this.drag.kind === "folder" && this.drag.id === f.id;
    const top = spine.length === 0;
    const hovered = this.hover === `f-${f.id}` && !dragging;
    const waiting = all.filter((s) => this.statusOf(s) === "blocked").length;
    const working = all.filter((s) => this.statusOf(s) === "working").length;
    const menu = () => openOverlay({ mod: KEY, kind: "popup", width: 260, height: deep ? 170 : 204, props: { menu: f.id } });
    // While dragging: the top edge = above it; the rest = inside it. A closed folder's bottom edge
    // = below it (an open one's bottom edge is where its contents start, so that's inside too).
    const zone = (pos, el) => el.on_mouse_move((_e, cx) => this.setOver({ id: f.id, pos }, cx));
    const zones = v_flex().absolute().inset_0()
      .child(zone("before", div().w_full().h(8).flex_none()))
      .child(zone("into", div().w_full().flex_1()))
      .when(folded, (el) => el.child(zone("after", div().w_full().h(8).flex_none())));
    const line = (at) => div().absolute().h(2).rounded(1).bg(t.accent).left(spine.length * INDENT + 16).right(6)
      .when(at === "before", (el) => el.top(-1)).when(at === "after", (el) => el.bottom(-1));
    return this.hovering(h_flex().id(`f-${f.id}`).relative().w_full().h(top ? 34 : 30).items_center().rounded(7)
      .when(top, (el) => el.mt(10))
      .when(dropHere, (el) => el.bg(tint(color, "33") ?? t.hover))
      .when(Boolean(lifted), (el) => el.opacity(0.4))
      .when(!dragging, (el) => el.hover((x) => x.bg(t.hover)))
      .cursor_pointer().tooltip([f.path ? `New sessions start in ${shortPath(tidy(f.path))}` : null, "Drag to move · double-click to edit"].filter(Boolean).join("\n"))
      .on_mouse_down("left", (e) => { this.drag = { kind: "folder", id: f.id, name: f.name, color, x: e.position.x, y: e.position.y, moved: false }; this.dragged = false; })
      // Click folds it; double-click edits it (the first click's fold is undone).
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
      .child(h_flex().flex_1().min_w(0).pl(8).pr(4).gap(8).items_center()
        .child(div().truncate().text_size(top ? 15.6 : 14.8).when(top, (el) => el.font_semibold()).when(!top, (el) => el.font_medium())
          .text_color(t.foreground).child(f.name))
        // What's going on inside, open or closed: a spinner while anything works, and how many need you.
        .when(working > 0, (el) => el.child(this.dot(t, "working")))
        .when(waiting > 0, (el) => el.child(h_flex().flex_none().gap(5).items_center().text_size(12.8).text_color(YELLOW)
          .child(div().size(7).rounded(4).bg(YELLOW)).child(`${waiting} need${waiting === 1 ? "s" : ""} you`))))
      .when(hovered, (el) => el.child(h_flex().pr(4).gap(2)
        .child(this.iconButton(t, `fn-${f.id}`, "mods/workspace-chrome/plus.svg", "New session", () => this.newSession(f.id), 16))
        .child(this.iconButton(t, `fm-${f.id}`, `mods/${KEY}/more.svg`, "Folder options", menu))))
      .when(Boolean(lineAt), (el) => el.child(line(lineAt)))
      .when(dragging && !lifted, (el) => el.child(zones)), `f-${f.id}`);
  }

  // An open folder with nothing in it: one quiet way in.
  ghostRow(t, f, spine, color) {
    return h_flex().id(`g-${f.id}`).w_full().h(30).items_center().rounded(7).cursor_pointer().text_color(t.dim)
      .hover((x) => x.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.newSession(f.id))
      .children(this.rails(spine))
      .child(div().w(2).flex_none())
      .child(h_flex().pl(4).gap(8).items_center().text_size(13.8)
        .child(div().w(16).flex_none().flex().justify_center().child(svg("mods/workspace-chrome/plus.svg").size(14)))
        .child("New session"));
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (p.menu) return this.renderMenu(t, p);
    if (p.pick) return this.renderPick(t, p);
    if (p.sessionMenu) return this.renderSessionMenu(t, p);
    if (p.folderDialog || p.sessionDialog || p.renameDialog) return this.renderDialog(t, p);

    const d = data();
    const order = (a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0) || b.startedAt - a.startedAt;
    const inFolder = new Map();
    for (const s of this.sessions) {
      const f = folderOf(d, s) ?? UNSORTED;
      if (!inFolder.has(f)) inFolder.set(f, []);
      inFolder.get(f).push(s);
    }
    const under = (id) => [...(inFolder.get(id) ?? []), ...childrenOf(d, id).flatMap((c) => under(c.id))];

    // The tree, flattened into rows; `spine` is the colour of each level above.
    const rows = [];
    const walk = (parent, spine) => {
      for (const f of childrenOf(d, parent)) {
        const color = colorOf(d, f);
        rows.push(this.folderRow(t, d, f, spine, under(f.id), spine.length + 1 >= SETTINGS.maxDepth));
        if (this.folded.has(f.id)) continue;
        const inner = [...spine, color];
        const mine = (inFolder.get(f.id) ?? []).sort(order);
        for (const s of mine) rows.push(this.sessionRow(t, s, color, inner, f.id));
        walk(f.id, inner);
        if (!mine.length && !childrenOf(d, f.id).length) rows.push(this.ghostRow(t, f, inner, color));
      }
    };
    walk(null, []);

    const unsorted = (inFolder.get(UNSORTED) ?? []).sort(order);
    const dragging = Boolean(this.drag?.moved);
    const dropUnsorted = this.isOver(null, "into");
    const o = this.over;
    const oName = o?.id ? byId(d, o.id)?.name : null;
    const whereTo = !dragging || !o ? null : o.invalid ? "can't go here"
      : !o.id ? (this.drag.kind === "folder" ? "to the top level" : `to ${SETTINGS.unsortedName}`)
      : o.pos === "before" ? `above ${oName}` : o.pos === "after" ? `below ${oName}` : `into ${oName}`;
    const overFolder = this.over && !this.over.invalid && this.over.pos === "into" && this.over.id ? byId(d, this.over.id) : null;
    const dragColor = !dragging ? NEUTRAL : this.over?.invalid ? t.blocked : overFolder ? colorOf(d, overFolder) : this.drag.color ?? NEUTRAL;
    const unFolded = this.folded.has(UNSORTED);
    const unHover = this.hover === "unsorted" && !dragging;
    const unWaiting = unsorted.filter((s) => this.statusOf(s) === "blocked").length;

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
        .child(div().flex_1().text_size(15.6).font_semibold().child("Claude sessions"))
        .child(this.iconButton(t, "add-folder", "mods/workspace-chrome/folder-plus.svg", "New folder", () => this.folderDialog(null), 16))
        .child(this.iconButton(t, "settings", "mods/workspace-chrome/settings.svg", "Settings", (cx) => this.openSettings(cx), 15)))
      .when(Boolean(SETTINGS_ERROR || this.error), (el) => el.child(div().px(14).pb(6).text_size(13.2).text_color(t.blocked).child(SETTINGS_ERROR ?? this.error)))
      .child(v_flex().id("list").flex_1().min_h(0).px(6).pb(12).overflow_y_scrollbar()
        .when(this.loaded && d.folders.length === 0, (el) => el.child(v_flex().mx(8).mt(12).p(12).gap(8).rounded(9).border_1().border_color(t.border)
          .child(div().text_size(14.4).text_color(t.foreground).child("Sort your sessions into folders"))
          .child(div().text_size(13.2).text_color(t.muted).child("Folders can nest five deep and each gets a colour. Hover one to start a session in it."))
          .child(h_flex().id("empty-add").h(32).px(10).gap(6).items_center().rounded(7).bg(t.raised).cursor_pointer().self_start()
            .hover((x) => x.bg(t.hover)).on_click(() => this.folderDialog(null))
            .child(svg("mods/workspace-chrome/folder-plus.svg").size(15)).child(div().text_size(14).child("New folder")))))
        .children(rows)
        // Unsorted: sessions not in a folder. Always here.
        .child(div().h(1).mx(8).mt(14).mb(4).bg(t.border))
        .child(this.target(this.hovering(h_flex().id("unsorted").w_full().h(34).items_center().rounded(7)
          .when(dropUnsorted, (el) => el.bg(tint(NEUTRAL, "33")))
          .when(!dragging, (el) => el.hover((x) => x.bg(t.hover))).cursor_pointer()
          .on_click((_e, cx) => { if (this.dragged) return; this.toggle(this.folded, UNSORTED, "folded"); cx.notify(); })
          .child(div().w(INDENT).flex_none().flex().justify_center().text_color(t.muted)
            .child(svg(`mods/workspace-chrome/chevron-${unFolded ? "right" : "down"}.svg`).size(13)))
          .child(svg(`mods/${KEY}/tray.svg`).size(17).flex_none().text_color(t.muted))
          .child(h_flex().flex_1().min_w(0).pl(8).gap(8).items_center()
            .child(div().text_size(15.6).font_semibold().text_color(t.foreground).child(SETTINGS.unsortedName))
            .when(unsorted.some((s) => this.statusOf(s) === "working"), (el) => el.child(this.dot(t, "working")))
            .when(unWaiting > 0, (el) => el.child(h_flex().gap(5).items_center().text_size(12.8).text_color(YELLOW)
              .child(div().size(7).rounded(4).bg(YELLOW)).child(`${unWaiting} need${unWaiting === 1 ? "s" : ""} you`))))
          .when(unHover, (el) => el.child(h_flex().pr(4).child(this.iconButton(t, "un-new", "mods/workspace-chrome/plus.svg", "New session", () => this.newSession(null), 16)))), "unsorted"), null))
        .when(!unFolded, (el) => el.children(unsorted.map((s) => this.sessionRow(t, s, NEUTRAL, [NEUTRAL], null)))))
      .when(dragging && Boolean(this.ptr), (el) => el.child(h_flex().absolute()
        .left(this.ptr.x + 14).top(this.ptr.y + 6).gap(6).items_center()
        .px(8).py(4).rounded(7).border_1().border_color(dragColor).bg(t.popover)
        .text_size(14).text_color(t.foreground).shadow_md()
        .child(this.drag.kind === "folder" ? svg(`mods/${KEY}/folder.svg`).size(15).flex_none().text_color(this.drag.color ?? NEUTRAL) : div().size(8).rounded(4).bg(dragColor))
        .child(this.drag.name)
        .when(Boolean(whereTo), (el) => el.child(div().text_size(12.8).text_color(this.over?.invalid ? t.blocked : t.muted).child(whereTo)))));
  }

  endDrag() {
    this.drag = null;
    this.over = undefined;
    this.ptr = null;
  }
}
