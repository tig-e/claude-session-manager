<h1 align="center">Claude Session Manager</h1>

<p align="center"><b>Your Claude Code sessions, sorted into your own folders.</b><br>
A side panel for the <a href="https://herdr.dev">Herdr</a> app: colour-coded folders up to five deep, live status at a glance, and one click to any session.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-3da8ff?style=for-the-badge&labelColor=000000" alt="MIT licence"></a>
  <a href="https://herdr.dev/mods"><img src="https://img.shields.io/badge/herdr-mod-90f14b?style=for-the-badge&labelColor=000000" alt="Herdr mod"></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Linux-7c8aa5?style=for-the-badge&labelColor=000000" alt="macOS and Linux">
</p>

<p align="center"><img src="preview.png" alt="Claude Session Manager: the panel with nested colour-coded folders, sessions working, waiting and done, a task list under the selected session, and closed folders summing up what is inside, beside a list of its features"></p>

<p align="center"><i>The picture uses made-up folders and sessions.</i></p>

> [!NOTE]
> **Unofficial.** A community mod, not made, endorsed or supported by Anthropic or Herdr.

## Features

- **Your own folders.** Nest them up to five deep and give each a colour. A thin line in the folder's colour runs down everything inside it, so you can tell where a session belongs at any depth.
- **Status you can scan.** A spinner while a session works, a yellow dot when it needs you, green when it's done. Close a folder and it rolls up everything inside it, subfolders included: a spinner if anything is working, "1 needs you" if something is waiting, "1 new" if something finished that you haven't seen. Open folders stay quiet, since their sessions show their own status.
- **Unread marks.** A session that finishes while you're elsewhere gets a ringed dot and a bold name until you open it.
- **Jump to what needs you.** <kbd>⌘</kbd><kbd>⌥</kbd><kbd>J</kbd> goes to the next session waiting for you, then the next unread one.
- **Claude's task list.** The session you're on shows its tasks underneath. Any other session with tasks has a count (`2/5`) you can click to open its list.
- **New sessions where they belong.** Press **+** on any folder, name the session and pick where it starts. The path box autocompletes, and **Choose…** opens your system's folder picker. Give a folder a location and sessions started there file themselves into it.
- **One tab per session.** Click a session to open it in its own Herdr tab, or jump back to it if it's already open.
- **Drag and drop.** Move sessions between folders. Reorder folders, or drop one into another.
- **Remove when done.** Remove a session from its menu: its tab closes and it comes off Claude's list. The conversation is kept, so `claude --resume` can bring it back.
- **Rename for real.** Double-click a session to rename it. The panel sends `/rename` once the session is idle, so Claude and agent view get the new name too.

## Requirements

- The [Herdr app](https://herdr.dev) on macOS or Linux.
- [Claude Code](https://claude.com/claude-code), with `claude` on your `PATH` (or in `~/.local/bin`).

## Install

With the Herdr app open, ask its agent to *add the mod at herdr.dev/mods/jtighe123/claude-session-manager*.

Or by hand:

```sh
git clone https://github.com/jtighe123/claude-session-manager
cp -R claude-session-manager/mods/claude-session-manager ~/.config/herdr-app/mods/
```

Herdr docks the panel on the right the first time it sees it. **Claude Session Manager** in the command palette opens it in a window too.

For the jump shortcut, add the key from [`keys.json`](keys.json) to `~/.config/herdr-app/keys.json` (the agent does this for you). Or use **Go to next session that needs you** in the command palette.

To remove it:

1. Delete `~/.config/herdr-app/mods/claude-session-manager`, and `~/.config/herdr-app/claude-session-manager.json` if you made one.
2. Take its block (`"mod": "claude-session-manager"`) out of your layout in `~/.config/herdr-app/layouts/`, or ask Herdr's agent to. Deleting the folder alone leaves the panel's column in your layout.
3. Take `cmd-alt-j` out of `~/.config/herdr-app/keys.json` if you added it.

## Using it

| Do this | To |
| --- | --- |
| Folder-plus button at the top | Make a folder |
| Hover a folder, press **+** | Start a session in it |
| Hover a folder, press **…** (or right-click it) | New subfolder, edit, remove |
| Double-click a folder | Edit its name, colour and location |
| Click a session | Open its tab |
| Double-click a session | Rename it |
| Right-click a session (or **…**) | Rename, mark as read or unread, move it to another folder, or remove it |
| Click a session's task count (`2/5`) | Show or hide its task list |
| <kbd>⌘</kbd><kbd>⌥</kbd><kbd>J</kbd> | Go to the next session that needs you, then the next unread one |
| Drag a session onto a folder | Move it there |
| Drag a folder onto the middle of another | Put it inside |
| Drag a folder onto the top edge of another | Put it above |
| In the path box: <kbd>↑</kbd> <kbd>↓</kbd>, <kbd>Tab</kbd>, <kbd>Enter</kbd> | Pick a suggestion, accept it, start the session |

A folder can only be removed once it's empty, so nothing ever disappears by accident. Sessions you start elsewhere land in **Unsorted**.

## Settings

The gear at the top opens `~/.config/herdr-app/claude-session-manager.json` in your `$EDITOR`. It lives outside the mod's folder, so updating the mod never overwrites it. Changes apply within a few seconds.

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeConfigDirs` | `["~/.claude"]` | The Claude Code config folders to read. List several if you use more than one (`CLAUDE_CONFIG_DIR`). New sessions use the first. |
| `defaultLocation` | `"~"` | Where new sessions start, unless their folder has a location. |
| `askForLocation` | `true` | Ask where to start each new session. |
| `newSessionMode` | `"background"` | `background`: a background session, also shown in agent view. `interactive`: a normal session in its tab. |
| `claudeCommand` | `"claude"` | The command that runs Claude Code. |
| `maxDepth` | `5` | How deep folders can nest, 1 to 5. |
| `unsortedName` | `"Unsorted"` | The name for sessions in no folder. |
| `colors` | 9 colours | The folder colours on offer, as `#rrggbb`. |

<details>
<summary><b>Questions</b></summary>

- **Does it send anything anywhere?** No. It makes no network requests. Everything stays on your machine.
- **What does it run and read?**
  - It runs `ps` to see which interactive sessions are alive.
  - It uses Herdr's `hc` to open tabs and send `/rename`, and runs Claude Code through its own `start.sh`.
  - It reads your Claude Code config folders and the folders the path box lists.
  - It writes only its settings file and Herdr's mod state.
- **Why does Claude ask whether to trust the folder?** Claude Code asks the first time a session starts in a folder, and every time for your home folder. The question appears in the new tab, and the panel never answers it for you.
- **Will a Claude Code update break it?** It might. Claude Code has no public API for listing sessions, so the panel reads Claude Code's own files (`jobs/*/state.json`, `sessions/*.json`) and relies on `claude --bg`, `claude attach` and the `❯` prompt. If an update breaks it, please open an issue.
- **Why did a session jump out of another window?** A background session can only be open in one place. Opening it from the panel moves it there. Renaming a session that has no tab briefly opens it out of sight to send `/rename`.
- **Where are my folders kept?** In Herdr's mod state, so they survive restarts and updates.
- **Windows?** Not yet: it relies on `sh` and Unix paths.

</details>

## More

[Recipe](RECIPE.md): the brief to build it from scratch · MIT ([licence](LICENSE)) · Not affiliated with Anthropic or Herdr.
