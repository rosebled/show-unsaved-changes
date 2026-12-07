# Show Unsaved Changes

Notepad++'s **Change History** for VS Code: every line tells you whether it was changed since the file was opened, and whether that change has been saved.

## How it works

This is a port of Scintilla's change history, the editor component behind Notepad++'s "Change History" margin. It works in VS Code and editors built on it, such as Devin. It tracks the document from the moment it opens, so it knows more than "diff against the saved file":

| mark | meaning |
| ---- | ------- |
| 🟧 **modified** `#FF8000` | changed since the file was opened or last saved |
| 🟩 **saved** `#00A000` | changed, and those changes are saved |
| 🟨 **reverted to modified** `#A0C000` | undone past the last save, back to an earlier change |
| 🟦 **reverted to origin** `#40A0BF` | undone back to the content the file had when it was opened |

One mark per line, highest priority wins (reverted to modified > modified > saved > reverted to origin).

Because the history keeps track of deletions too, some things behave differently from a diff:

- typing a character and removing it again still leaves the line marked (the deletion happened there)
- pressing Enter at the end of a line marks that line, not the new empty line
- saving turns the modified lines saved, but the marks stay until the document is closed
- undoing back to the save point removes the marks of the edits made after it
- undoing past the save point shows the reverted colors
- deleting a whole line marks the line the deletion ends up on

## Which files get marks

Files that exist in `HEAD` are left to the editor's own git gutter, which already shows their unsaved changes. Everything else is marked here:

| file case    | who draws the marks |
| ------------ | ------------------- |
| tracked      | native git gutter   |
| new + staged | this extension      |
| untracked    | this extension      |
| gitignored   | this extension      |
| non-repo     | this extension      |

`untitled` and `vscode-userdata` documents are marked as well.

## Commands

- `Go To Prev Change` / `Go To Next Change` jump between the changed blocks, skipping the block you are in and wrapping around at the ends of the file (the same way Notepad++ does it)
- `Clear Change History` forgets everything the document did so far and starts again from its current text, so it becomes the new baseline

They are available from the editor context menu, the editor title bar and the command palette while the active document has marks.

## Settings

| setting | default | description |
| ------- | ------- | ----------- |
| `showUnsavedChanges.showInGutter` | `true` | show the marks in the gutter |
| `showUnsavedChanges.showInOverView` | `true` | show the marks in the overview ruler |
| `showUnsavedChanges.gitPath` | `git` | git executable used to find out which files are tracked |
| `showUnsavedChanges.schemeTypes` | `["file", "untitled", "vscode-userdata"]` | document schemes to track |
| `showUnsavedChanges.schemeTypesIgnore` | `["vscode-terminal", "output", "git", "vscode-chat-code-block"]` | document schemes to ignore |
| `showUnsavedChanges.styles` | the Notepad++ colors | `gutter.size` and the `modified` / `saved` / `revertedToModified` / `revertedToOrigin` colors for the gutter and the overview ruler (`overview.opacity`) |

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

## Notes

- `git` must be installed globally to tell tracked files apart from the ones this extension marks (`showUnsavedChanges.gitPath` points at another executable if needed)
- reloading a file from disk starts a new history
- the history of a document is dropped when it is closed; "Save As" moves it to the new document

## Development

```sh
npm install
npm run esbuild   # bundle into out/main.js
npx tsc --noEmit -p .
```

Tests:

- `npm run test:diff` compares the change history port in `src/libs/changeHistory.ts` against the real Scintilla (downloaded and built by `test/cpp/build-harness.sh`) for scripted and 500 random edit/undo/redo/save sequences
- `npm test` runs the extension in a real VS Code extension host (`@vscode/test-electron`) and checks the marks through the internal `showUnsavedChanges._lineStates` command

## Credits

Based on [ctf0/vscode-show-unsaved-changes](https://github.com/ctf0/vscode-show-unsaved-changes) by ctf0. Licensed under GPL-3.0, like the original.
