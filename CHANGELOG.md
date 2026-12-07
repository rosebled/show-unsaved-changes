# Change Log

## 0.0.1

- Initial release

## 0.0.2

- add option to clear decorations on save

## 0.0.3

- change how we check for document content changes to become like the editor's "don't save document content on save, rather on open only"

## 0.0.4

- extra configs

## 0.0.5

- fix not correctly reseting cached files

## 0.0.7

- fix trying to get content on file close

## 0.0.9

- fix package settings name

## 0.1.0

- remove comments reply box
    - disable comments for now as its giving error
- better api (using `git diff`)
- add new key **change** to `showUnsavedChanges.styles` to show edited/changed lines
- now instead of having a comment per line, it will be a comment per group of consecutive lines, more performant & wont slow/kill the editor
- correct display of changed lines
- update LICENSE
- update rdme
- add new config `showUnsavedChanges.debounceTime`
- add new config `showUnsavedChanges.showDiffOutput`
- add new config `showUnsavedChanges.gitPath`

## 0.1.1

- fix not working after save

## 0.1.2

- add new config `showUnsavedChanges.schemeTypes`

## 0.1.3

- add new config `showUnsavedChanges.terminalShellPath` thanks to [pit00](https://github.com/pit00)

## 0.1.4

- add cmnds to navigate the changes made like git thanks to [pit00](https://github.com/pit00) for suggestion

## 0.1.7

- fix some errors
- update base vscode version to 1.75

## 0.1.8

- add new config `showUnsavedChanges.schemeTypesIgnore`

## 0.2.0

- typo

## 0.3.0

- update deps

## 0.3.1

- remove `showUnsavedChanges.scmDisable` as comments is removed anyway
- listen to the config changes and reapply the decoration, so we dont have to restart the editor
- fix creating too many output channels

## 0.3.5

- update deps

## 2.0.0

- published as `rosebled.show-unsaved-changes`, a standalone continuation of ctf0's extension

- rework the extension to behave like Notepad++'s "Change History", which is Scintilla's change history
    - marks are per character edition (**modified**, **saved**, **reverted to modified**, **reverted to origin**) with Notepad++'s colors, one mark per line, highest priority wins
    - deletions are remembered, so typing and removing a character still marks the line, Enter at the end of a line marks that line, and undoing past a save point shows the reverted colors
    - the history starts when a document opens and is kept by undo/redo instead of being recomputed as a diff
- the history is tracked for every open document, including documents edited in the background
- reloading a file from disk clears the history
- "Save As" moves the history to the new document
- **breaking:** `Clear Diff Indicators` became `Clear Change History` (`showUnsavedChanges.clearChangeHistory`)
- **breaking:** removed the separate added/changed/deleted marks and the deleted content comment threads
- **breaking:** removed `clearOnSave`, `showDiffOutput`, `terminalShellPath` and `debounceTime`
- **breaking:** `showUnsavedChanges.styles` now holds `gutter`/`overview` colors for the four change history states
- gutter icons are generated into the extension's global storage instead of `img/`, so changing a color always takes effect
- files tracked in `HEAD` are still left to the native git gutter
- added a differential test against Scintilla and integration tests in a real VS Code extension host
- added `npm run package` to build the `.vsix`, and Scintilla's license notice in `ThirdPartyNotices.txt`

## 2.0.1

- fix the gutter marks not showing: the icons were handed to the editor as `vscode-userdata:` URIs, which it can't load, so only the overview ruler showed marks
- work in Restricted Mode (untrusted folders); there, a workspace can't set `showUnsavedChanges.gitPath`
