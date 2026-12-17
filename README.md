# Claude sessions for Herdr

A side panel for [Herdr](https://herdr.dev) that sorts your Claude Code sessions into your own colour-coded folders, up to five deep. Start a new session in any folder, see what's working and what needs you at a glance, and switch to a session with one click.

![Claude sessions](preview.png)

> **Unofficial.** This is a community mod. It isn't made, endorsed or supported by Anthropic or by Herdr.

## What it does

- **Your own folders.** Nest them up to five deep and give each one a colour. Subfolders use their parent's colour unless you pick one. A thin line in the folder's colour runs down everything inside it, so you can see where a session belongs at any depth.
- **Status you can scan.** Each session shows a spinner while it works, a yellow dot when it needs you and a green dot when it's idle or finished. Folders show the same: a spinner if anything inside is working, "1 needs you" if a session is waiting.
- **Start a session anywhere.** Hover a folder and press **+**. You choose the name and where on disk it starts. The location box autocompletes as you type, and **Choose…** opens your system's folder picker. A folder can have its own location, and sessions started there are filed into it automatically.
- **One tab per session.** Click a session to open it in its own Herdr tab, or switch to that tab if it's already open.
- **Drag and drop.** Drag sessions between folders. Drag folders to reorder them or to move them in and out of other folders.
- **Rename.** Double-click a session to rename it. The panel types `/rename` into the session once it's idle, so Claude and agent view get the new name too.
- **Unsorted.** Sessions you start elsewhere, such as from agent view or a terminal, land here unless a folder's location claims them.

## Install

Ask the agent in your Herdr window to add `herdr.dev/mods/jtighe123/claude-sessions`. Or copy `mods/claude-sessions` into `~/.config/herdr-app/mods/`. Herdr docks it on the right the first time it sees it.

You need:

- Herdr, and Claude Code (`claude`) installed.
- macOS or Linux. Windows isn't supported.
- On Linux, `zenity` for the **Choose…** folder picker. Typing a path works without it.

## Settings

Press the gear at the top of the panel. It opens `~/.config/herdr-app/claude-sessions.json` in your `$EDITOR`, creating it from the defaults first. Your file lives outside the mod's folder, so updating the mod never overwrites it. Changes apply within a few seconds.

| Setting | Default | What it does |
|---|---|---|
| `claudeConfigDirs` | `["~/.claude"]` | The Claude Code config folders to read. List several if you use more than one profile (`CLAUDE_CONFIG_DIR`). New sessions use the first. |
| `defaultLocation` | `"~"` | Where new sessions start unless the folder sets its own location. |
| `askForLocation` | `true` | Show the start-location box when you start a session. |
| `newSessionMode` | `"background"` | `background` starts a background session, which shows in agent view. `interactive` starts a normal session in the tab. |
| `claudeCommand` | `"claude"` | The command that runs Claude Code. |
| `maxDepth` | `5` | How deep folders can nest, from 1 to 5. |
| `unsortedName` | `"Unsorted"` | What the list of unfiled sessions is called. |
| `colors` | 9 colours | The colours offered for folders, as `#rrggbb`. |

## Good to know

- **It depends on Claude Code's internals.** Claude Code has no public API for listing sessions, so the panel reads Claude Code's own files, mainly `jobs/*/state.json` and `sessions/*.json` in each config folder. It also relies on `claude --bg`, `claude attach` and the `❯` prompt mark. Any of these can change in a Claude Code update without notice, and the panel may then show sessions wrongly or not at all. If it breaks after an update, please open an issue.
- **What it runs.** `ps` to see which interactive sessions are alive, and `osascript` (macOS) or `zenity` (Linux) for **Choose…**. It uses Herdr's `hc` to rename and to open sessions. It also runs Claude Code through its own `start.sh`.
- **What it reads.** Your Claude Code config folders, and the folders it lists in the location box. It only writes its own settings file and Herdr's shared mod state.
- **Trust prompts.** Claude Code asks whether to trust a folder the first time a session starts there. It asks every time for your home folder. The prompt appears in the new tab, and the panel never answers it for you.
- **One place at a time.** A background session can only be open in one terminal. Opening it from the panel moves it away from anywhere else it's open.
- **Renaming a session that isn't open in a tab.** The panel briefly opens a hidden terminal for the session, types `/rename`, then closes it. If you're viewing that session somewhere else at that moment, such as inside agent view, it moves away from that view.
- **Your folders are Herdr state.** They're kept in Herdr's shared mod state, so they survive restarts and mod updates.

## Licence

MIT
