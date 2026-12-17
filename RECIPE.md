# Claude Session Manager

A right-hand panel that lists the person's Claude Code sessions in their own folder tree, up to five levels deep. Each folder has a colour, shown as a tinted folder icon and a thin colour line down everything inside it. Each session shows its live status, and the panel can start a new session in any folder. Clicking a session opens it in its own Herdr tab. Unofficial: not made by Anthropic or Herdr.

![Claude Session Manager](preview.png)

## What you see

The panel is 440px wide, docked right, on the theme's `chrome` background. Top to bottom:

- **Header** (padding 10px top, 14px left). "Claude Session Manager" at 15.6px semibold. On the right, two 26px icon buttons in `foreground`: a folder-plus (New folder) and a gear (Settings).
- **Error line** (only when settings fail to parse): 13.2px in `blocked`.
- **Empty state** (only when there are no folders). A bordered card (radius 9, padding 12):
  - "Sort your sessions into folders" at 14.4px.
  - "Folders can nest five deep and each gets a colour. Hover one to start a session in it." at 13.2px `muted`.
  - A "New folder" button.
- **The tree**, a scrolling list with no gaps between rows:
  - **Indent:** every level adds a 16px column holding a 2px vertical line in that level's folder colour at alpha `a6`. The columns of consecutive rows join into continuous lines (the "spine").
  - **Folder row:** 34px at the top level, with a 10px margin above; 30px when nested.
    - The spine columns.
    - A 16px column with a chevron (13px, `muted`): right when closed, down when open.
    - A filled folder icon in the folder's colour (18px at the top level, 16px below), drawn open when the folder is expanded.
    - The name: 15.6px semibold at the top level, 14.8px medium below, in `foreground`.
    - Status after the name, **only while the folder is closed**, rolled up from every session at any depth inside it:
      - a braille spinner if any of them is working;
      - a 7px `#ffc53d` dot with "N needs you" (12.8px, same yellow) if any of them is waiting.
    - An open folder shows nothing after its name: its rows show their own status. So each status shows exactly once, on the nearest visible row: an open folder with a closed subfolder puts the roll-up on the subfolder; a closed folder covers everything below it, whatever its subfolders' own fold state.
  - **Session row:** 46px.
    - The spine columns, including its own folder's colour.
    - A 2px bar, 28px tall: the folder colour when this session's tab is the active tab, otherwise transparent.
    - A 16px status column.
    - The name, 14.8px medium `foreground` (semibold while unread).
    - Under the name, one line at 12.8px `muted`: Claude's current detail (what it's doing, or what it needs), else its working folder if that isn't home.
    - The row background is `selected` when its tab is active.
  - **Task chip** on a session with a task list, right of the name: a 11px chevron and `done/total` at 12.5px, `muted` (`#5fd35f` when all done).
- **Task rows** (22px) under the session when its list is shown, indented 30px past the spine, up to 8 then "N more":
  - Done: a 12px `check.svg` in `dim`, text `dim` and struck through.
  - In progress: a spinner while the session works (showing the task's `activeForm`), else a 7px `accent` dot; text `foreground`.
  - To do: a 7px hollow circle in `muted`; text `muted`.
- **Running subagent rows** (24px) under their session: a spinner, the agent type in `muted` and its description, indented 30px past the spine. Finished subagents aren't shown.
  - **Ghost row** in an open folder with no sessions or subfolders: a `+` and "New session" at 13.8px in `dim`, turning `foreground` on hover.
- **Unsorted.** A 1px `border` divider, then a row like a top-level folder with a `muted` tray icon and "Unsorted" (configurable). Under it, sessions that no folder holds, with a neutral `#7c8aa5` spine.

**Status column:**
- Working: braille frames `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` every 80ms in `working`, 17px.
- Waiting for you: a 9px `#ffc53d` dot.
- Idle or done: a 9px `#5fd35f` dot. Unread, the same dot inside a 16px ring (2px border, `#5fd35f` at alpha `66`).
- A closed folder's roll-up adds a `#5fd35f` dot and "N new" for unread sessions inside it.

**Default folder colours:** `#ff3d4c #ff8a3d #ffc53d #90f14b #2ee6d6 #3da8ff #c56bff #f472b6 #7c8aa5`. A folder with no colour uses its nearest parent's. A top-level folder with no colour is `#7c8aa5`.

## How it behaves

**Statuses.**

| Status | When | Shown as |
|---|---|---|
| working | Claude is running | spinner |
| blocked | Claude needs the person | yellow dot; closed folders say "N needs you" |
| done / idle | Claude has finished or is waiting quietly | green dot |

- A background session's status comes from its job file. It is blocked if `needs` is set or `tempo` is `blocked`, and working only while `tempo` is `active`. A `state` of "working" with an idle tempo counts as idle.
- Herdr's own agent status for the session's terminal wins when it's more urgent.

**Unread.** On each poll, a session that's now idle or done becomes unread if it was working at the last poll, its `updatedAt` moved on, or it's new since the panel loaded, as long as its tab isn't the active one. Opening it (its tab becomes active, or the panel opens it) or it working again clears the mark. Kept in shared state, so it survives restarts. The session menu has Mark as read / Mark as unread.

**Jump.** `claude-session-manager.next` (⌘⌥J in `keys.json`, and a palette entry) goes to the next session waiting for you, then the next unread one, in panel order, starting after the session whose tab is active and wrapping round. It opens any folded folders above it. With none, a toast: "Nothing needs you".

**Task list.** Shown under the session whose tab is active, unless you closed it with its chip; any other session's list opens with its chip. Both choices are remembered (`localStorage` `open` and `shut`).

**Folders.**
- Clicking a folder row folds or unfolds it. Folds are remembered. Folding moves the roll-up onto the folder; unfolding hands it back to the rows inside.
- Double-clicking opens the folder's edit dialog.
- Hovering shows two 26px buttons on the right:
  - `+`: New session.
  - `…`: a menu with New session, New subfolder (hidden at the depth limit), "Edit name, colour, location…", and Remove folder. Remove is greyed out unless the folder holds no sessions and no subfolders; hovering it says why.
- Right-clicking a folder opens the same menu.

**Sessions.**
- Clicking a session switches to its tab, or opens it in a new tab named after it (`claude attach <id>`).
- Double-clicking opens Rename.
- Hovering shows `…` (Rename…, Move to…). Right-clicking opens the same menu.
- Move to… lists every folder, indented, with a coloured dot, plus Unsorted, and a check on the current one.

**New folder / Edit folder dialog** (460×380):
- Name.
- Colour swatches: the first means "same as parent" or "no colour".
- An optional location on disk. New sessions in that folder start there, and sessions whose working folder is inside it (but not home) are filed there automatically.

**New session dialog** (460×340):
- Shows the folder path with its icon.
- "What should the session be called?"
- "Start in": a path box pre-filled with the folder's location (or a parent's, or `defaultLocation`), plus a **Choose…** button.
- While the box has focus, a list under it suggests folders:
  - Before typing: the default location, folder locations and recent start locations, each tagged.
  - While typing: subfolders of the typed path whose names start with the last segment.
  - ↑/↓ move through the list, Tab or a click accepts (adding `/` and listing that folder's subfolders), Esc closes the list, and Enter starts the session.
- **Choose…** opens the system folder picker (`pickFolder`).
- Start checks the folder exists, then opens a new tab named after the session, which runs `start.sh new`. That runs `claude --bg -n <name>` there (Claude may ask to trust the folder) and attaches to the new job. Once the job appears, the panel files it in the folder.

**Rename dialog** (420×230):
- Saving shows the new name in the panel at once and queues `/rename <name>`.
- The panel sends it on a 4s poll, one rename at a time, and never while the session is working.
  - If the session is open in a terminal, it sends with `hc send`. That waits for anything the person has half-typed, and won't type into a session that's asking a question.
  - Otherwise it starts a hidden `claude attach` terminal (`hc run --bg --rm`). It waits up to 12s for the `❯` prompt, sends the command, waits 2.5s and kills the terminal.
- Each attempt counts before it's made, and the next waits 15s. It gives up after 3 attempts or 30 minutes. When Claude's name matches, the panel drops its own copy.

**Remove dialog** (440×236), from **Remove session…** at the foot of the session menu (in `blocked`, under a divider):
- "Remove “name”?", a yellow "It's working right now: this stops it." if it is, and what happens.
- Remove kills the session's terminal (`hc kill`), then for a background session runs `start.sh remove` (`claude stop <id>`, then `claude rm <id>`); an interactive session with no terminal gets `kill <pid>`. The conversation stays for `claude --resume`.
- It then forgets the session's folder, name, unread mark and queued rename, and hides it for a minute (`gone`) so it leaves the panel at once. If Claude refuses, the dialog stays open with Claude's message.

**Drag and drop** (5px threshold):
- The dragged row fades to 40%. A label follows the pointer with a dot or folder icon, the name and where it will land: "into X", "above X", "below X", "to the top level", "to Unsorted" or "can't go here" in `blocked`.
- Sessions drop into the folder under the pointer, or into Unsorted.
- Folders:
  - The top 8px of a folder row places it above that folder, with a 2px `accent` line.
  - The bottom 8px of a **closed** folder places it below.
  - The rest of the row puts it inside.
  - Unsorted makes it top level.
  - A move is refused if the folder would go inside itself or pass the depth limit.
- Resting on a closed folder for 500ms opens it.

**Refresh.**
- The panel re-reads sessions and settings every 4s while the window is visible.
- The `herdr` data (terminals, agents, tabs) re-renders it live.

## Built from

- **Files:** one mod, `mods/claude-session-manager/`:
  - `main.js`
  - `mod.json` (`place: right`, `size: 440`, two palette entries)
  - `keys.json` beside `mods/`: `{"global": {"cmd-alt-j": "claude-session-manager.next"}}`
  - `start.sh`
  - icons `folder.svg`, `folder-open.svg`, `more.svg`, `tray.svg`
- **Shipped mod art:** `workspace-chrome` icons (chevrons, plus, folder-plus, settings, folder, check) and `pane/close.svg`.
- **`props` roles:**
  - none: the panel.
  - `{menu}`: a folder menu popup.
  - `{sessionMenu}`, `{pick}`: session menu and Move to popups.
  - `{folderDialog}`, `{sessionDialog}`, `{renameDialog}`: dialogs.
- **State:**
  - `shared("claude-session-manager")`:
    - `folders [{id, name, parent, color, path, order}]`
    - `assigned {"job:<id>" | "sid:<sessionId>": folderId | "__unsorted__"}`
    - `pending` (sessions being started)
    - `names` (panel names)
    - `recent`
    - `renames`
    - `unread`
    - `gone`
  - `localStorage`: `folded` and `open`.
- **Settings:** defaults in `main.js`, overridden by `~/.config/herdr-app/claude-session-manager.json` (read on each poll). The gear writes that file from the defaults if it's missing and opens it with `${EDITOR:-nano}` in a new tab.
- **Reads, for each folder in `claudeConfigDirs`:**
  - `jobs/<id>/state.json`: `name`, `state`, `tempo`, `needs`, `detail`, `sessionId`, `cwd`, `originCwd`, `createdAt`, `updatedAt`.
  - `sessions/<pid>.json`: `kind: interactive`, skipping `parkedJobId`, kept only while `ps` shows the pid.
  - `tasks/<sessionId>/<n>.json` (`subject`, `activeForm`, `status`), else `todos/<sessionId>-agent-<sessionId>.json` (`content`, `activeForm`, `status`).
  - `projects/<cwd with non-alphanumerics as ->/<sessionId>/subagents/*.meta.json`.
- **`herdr` calls:**
  - `terminals()`, `agents()`, `spaces()`, `theme()`, `window()`, `checking()`.
  - `shared`/`setShared`, `openOverlay`/`closeOverlay`, `props()`, `nextCommand()` for the jump, `notify()` for its toast.
  - `run("tab.new" | "tab.select" | "terminal.keep")`.
  - `hc(["run", "read", "send", "kill"])`.
  - `exec("ps" | "sleep")`, `pickFolder`, `appHome()` for its own paths.
  - `fs` `readFile`, `readdir` (withFileTypes), `exists`, `writeFile`.
  - From `gpui-base`: `Input`/`InputState` and `Popup`, which anchors the suggestion list.
- **A session's tab:** the terminal whose argv or foreground argv has `attach <jobId>`, or for an interactive session the terminal whose foreground pid is the session's pid.

## Watch out

- **Claude Code internals.** The job and session file formats, `claude --bg`, `claude attach` and the `❯` prompt mark are not a public API, so they can change. `claude --bg` ignores `--session-id`, which is why `start.sh` finds the new job as a new folder under `jobs/` whose `state.json` has the name.
- **Home folder trust.** Claude refuses to start in the home folder without a terminal ("trusted one session at a time"). That's why new sessions start inside a visible tab, never in the background from the panel.
- **One client per session.** Attaching moves a session away from other clients. Avoid hidden attaches except for rename.
- **Rendering pitfalls:**
  - A rotating svg spinner is capped near 30fps and looks choppy, so use `frames`.
  - Rows mustn't have borders, even transparent ones, or the spine breaks into segments. Show drop targets with a background tint.
  - An open folder's bottom edge must mean "inside". Otherwise the "below" line draws between the folder and its own contents.
  - `Popup` won't stretch its trigger: wrap it in a `flex_1` div and give the field `w_full`.
- **A new session counts as waiting.** Until its first prompt, Claude marks it `needs: "send a prompt to start"` with tempo `blocked`. So it shows yellow, and rename mustn't skip "blocked" sessions (let `hc send` judge).
- **Claude's placeholder.** An empty prompt shows dim suggestion text after `❯` (`❯ Try "…"`), so the screen text alone can't tell typed text from a placeholder. Leave that to `hc send`.
- **Locations must be absolute** (`/…` or `~/…`): the tab's working folder isn't the app's.
- **Folder location filing.** Ignore folders whose location is the home folder or `/`, or every session would match.
- **Supported systems:** macOS and Linux. It assumes `/bin/sh`.

## Done when

- The panel lists the same background sessions as `claude agents`, each with the right status dot, and a working one shows the spinner.
- An open folder shows no status after its name. Closing it shows a spinner if any session inside it (at any depth) is working and "N needs you" if any is waiting; reopening it hides them again.
- A new folder appears with its colour. A subfolder inherits it, and the spine shows both colours.
- **+** on a folder asks for a name and location, the location box suggests folders as you type, and Start opens a tab that ends attached to a new session. That session appears under the folder.
- Clicking a session switches to its tab, and clicking again from another tab comes back without opening a second tab.
- Dragging a folder onto the middle of another puts it inside. Dragging onto a top edge reorders it. Dragging it inside itself says "can't go here".
- Remove folder is greyed out with a tooltip while the folder has anything in it, and works when it's empty.
- Renaming an idle session changes its name in `claude agents` within a few seconds.
- Remove session… on a background session closes its tab, and it leaves both the panel and `claude agents`.
- Editing `~/.config/herdr-app/claude-session-manager.json` changes the panel without touching the mod folder.
- A background session that finishes while you're on another tab shows the ringed dot, and a closed folder holding it says "1 new"; opening it clears both.
- ⌘⌥J goes to a waiting session, then an unread one; with neither, a "Nothing needs you" toast.
- The session you're on shows its task list; a done task is ticked and struck through.
