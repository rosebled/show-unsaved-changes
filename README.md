# Show Unsaved Changes

Notepad++'s **Change History** margin for VS Code and editors built on it, such as Devin. Every line shows whether it changed since the file was opened, and whether that change is saved.

The marks come from a port of Scintilla's change history, the code Notepad++ itself uses. The port is tested against Scintilla's own source, so the marks match Notepad++ line for line.

## The marks

| mark | meaning |
| ---- | ------- |
| 🟧 **modified** `#FF8000` | changed and not saved yet |
| 🟩 **saved** `#00A000` | changed, and the change is saved |
| 🟨 **reverted to modified** `#A0C000` | undone past the last save, back to an earlier change |
| 🟦 **reverted to origin** `#40A0BF` | undone past the last save, back to the text the file had when it was opened |

Each line gets one mark. When a line has several states, the highest one wins: reverted to modified, then modified, then saved, then reverted to origin. The marks show in the gutter and in the overview ruler next to the scrollbar.

## How it behaves

The history follows your edits, not a comparison with the file on disk, so it works like Notepad++ rather than like a diff:

- **Saving keeps the marks.** Orange lines turn green, and stay green until you close the file.
- **Undo is tracked.** Undoing back to the last save removes the marks of the edits made after it. Undoing past the save shows the two "reverted" colors.
- **Every edit counts.** Typing a character and deleting it again still leaves the line orange, because a deletion happened there.
- **Line breaks mark the line they're typed on.** Pressing Enter at the end of a line marks that line, not the new empty one. Deleting a whole line marks the line the deletion ends up on.
- **The history starts when the file opens.** That includes files opened in the background, for example by an agent, and unsaved edits restored at startup, which become the starting point just as in Notepad++.
- **Reloading clears the history.** When a file changes on disk and the editor reloads it, or you use "Revert File", the history starts again from the reloaded text.
- **Closing drops the history.** "Save As" carries it over to the new file and turns it green.

## Which files get marks

Files tracked in git (present in `HEAD`) are left to the editor's own git gutter. Everything else gets Notepad++ marks:

| file | marks come from |
| ---- | --------------- |
| tracked in git | the editor's git gutter |
| new and staged | this extension |
| untracked | this extension |
| ignored by git | this extension |
| outside a git repository | this extension |
| untitled (never saved) | this extension |
| settings and keybindings (`vscode-userdata`) | this extension |

## Install

The extension isn't on a marketplace. Download the `.vsix` from the [latest release](https://github.com/rosebled/show-unsaved-changes/releases/latest), or build it yourself with `npm install` and `npm run package` (see [Development](#development)). Then install it:

- **VS Code:** Extensions view → `…` menu → "Install from VSIX…", or `code --install-extension show-unsaved-changes-2.0.0.vsix`
- **Devin:** Extensions view → `…` menu → "Install from VSIX…", or on macOS:

  ```sh
  /Applications/Devin.app/Contents/Resources/app/bin/devin-desktop --install-extension show-unsaved-changes-2.0.0.vsix
  ```

Uninstall ctf0's original "Show Unsaved Changes" (`ctf0.show-unsaved-changes`) first if you have it. Both use the same settings and commands, so they can't run side by side.

`git` must be installed to tell tracked files apart. Without it, every file gets Notepad++ marks.

## Commands

| command | what it does |
| ------- | ------------ |
| **Go To Next Change** (`showUnsavedChanges.goToNextChange`) | jumps to the next block of marked lines, skipping the block you're in and wrapping around at the end of the file, as Notepad++ does |
| **Go To Prev Change** (`showUnsavedChanges.goToPrevChange`) | the same, backwards |
| **Clear Change History** (`showUnsavedChanges.clearChangeHistory`) | forgets the history of the current file, so its current text becomes the starting point |

They're in the command palette, the editor's right-click menu and the editor title bar whenever the current file has marks.

## Settings

| setting | default | description |
| ------- | ------- | ----------- |
| `showUnsavedChanges.showInGutter` | `true` | show the marks in the gutter |
| `showUnsavedChanges.showInOverView` | `true` | show the marks in the overview ruler |
| `showUnsavedChanges.styles` | Notepad++'s colors | colors for each mark in the gutter and the overview ruler, plus `gutter.size` and `overview.opacity` (see below) |
| `showUnsavedChanges.gitPath` | `git` | git executable used to find out which files git tracks |
| `showUnsavedChanges.schemeTypes` | `["file", "untitled", "vscode-userdata"]` | document schemes that get marks |
| `showUnsavedChanges.schemeTypesIgnore` | `["vscode-terminal", "output", "git", "vscode-chat-code-block"]` | document schemes that never get marks |

Colors are hex values. An invalid color falls back to Notepad++'s default for that mark.

```json
"showUnsavedChanges.styles": {
    "gutter": {
        "size": "auto",
        "modified": "#FF8000",
        "saved": "#00A000",
        "revertedToModified": "#A0C000",
        "revertedToOrigin": "#40A0BF"
    },
    "overview": {
        "opacity": 0.75,
        "modified": "#FF8000",
        "saved": "#00A000",
        "revertedToModified": "#A0C000",
        "revertedToOrigin": "#40A0BF"
    }
}
```

## Upgrading from 1.x

Version 2.0 replaces how changes are found, so some things from 1.x are gone or renamed:

- The added, changed and deleted marks (green, yellow and red) are replaced by the four Notepad++ marks above.
- The pop-ups showing deleted lines and the "Show Unsaved Changes" source control entry are gone.
- **Clear Diff Indicators** is now **Clear Change History**.
- The settings `clearOnSave`, `showDiffOutput`, `terminalShellPath` and `debounceTime` are removed. Saving always keeps the marks, as in Notepad++.
- `styles` now takes `modified`, `saved`, `revertedToModified` and `revertedToOrigin` colors instead of `add`, `change` and `del`.

## Limits

- A reload isn't detected for files that aren't UTF-8 or that mix line endings. Reloading one of those keeps the history, and the reloaded lines turn orange.
- Notepad++ has no git, so it marks every file. Here, files tracked in git get the editor's git gutter instead.

## Development

```sh
npm install
npm run esbuild        # bundle into out/main.js
npx tsc --noEmit -p .  # typecheck
npm run package        # build show-unsaved-changes-<version>.vsix
```

Tests:

- `npm run test:diff` runs the change history port (`src/libs/changeHistory.ts`) and the real Scintilla through 13 scripted scenarios and 500 random edit, undo, redo and save sequences, and checks that every line gets the same mark. The first run downloads Scintilla 5.6.0 and builds a small harness with `clang++` (`test/cpp/build-harness.sh`). It also includes a speed test on a 50,000-line file.
- `npm test` runs the extension in a real VS Code instance (`@vscode/test-electron`, downloaded on first run) and checks the marks through the internal `showUnsavedChanges._lineStates` command. It covers typing, saving, undo past a save, edits during a save, format-on-save, reloads, closing and reopening, Save As, navigation and git-tracked files.

## Credits

Based on [ctf0/vscode-show-unsaved-changes](https://github.com/ctf0/vscode-show-unsaved-changes) by ctf0. The change history logic is ported from [Scintilla](https://www.scintilla.org/) by Neil Hodgson, as used in [Notepad++](https://notepad-plus-plus.org/).

Licensed under GPL-3.0, like the original extension. Scintilla's license notice is in [ThirdPartyNotices.txt](ThirdPartyNotices.txt).
