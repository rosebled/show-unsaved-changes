import * as vscode from 'vscode'
import * as documents from './documents'

/* Navigation --------------------------------------------------------------- */
// Port of Notepad_plus::changedHistoryGoTo: skip the current contiguous block of
// changed lines in the requested direction and wrap around at the ends.

const isMarked = (states: number[], line: number) => line >= 0 && line < states.length && states[line] > 0

// Notepad++ uses SCI_MARKERPREVIOUS, which searches the start line too
function markerPrevious(states: number[], lineStart: number): number {
    for (let line = Math.min(lineStart, states.length - 1); line >= 0; line--) {
        if (isMarked(states, line)) {
            return line
        }
    }

    return -1
}

export function goToNextChange(): void {
    goTo(1)
}

export function goToPrevChange(): void {
    goTo(-1)
}

function goTo(direction: number): void {
    const editor = vscode.window.activeTextEditor

    if (!editor) {
        return
    }

    const document = editor.document

    // files in HEAD are left to the editor's own git gutter
    if (documents.isGitTracked(document)) {
        return
    }

    const states = documents.lineStatesFor(document)
    const lastLine = Math.min(states.length, document.lineCount)

    if (!states.some((state) => state > 0)) {
        return
    }

    let line = -1
    let blockIndicator = Math.min(editor.selection.active.line, Math.max(0, lastLine - 1))
    const currentLine = blockIndicator

    if (direction === 1) {
        // start from currentLine (not currentLine + 1) in case currentLine is unchanged
        // and the next line is changed
        for (let index = currentLine; index < lastLine; index++) {
            if (isMarked(states, index)) {
                if (index !== blockIndicator) {
                    line = index
                    break
                }

                blockIndicator++
            }
        }

        if (line === -1) {
            // wrap around, "+ 1" because currentLine might be 0
            for (let index = 0; index < currentLine + 1; index++) {
                if (isMarked(states, index)) {
                    line = index
                    break
                }
            }
        }
    } else {
        for (;;) {
            line = markerPrevious(states, blockIndicator)

            if (line === -1 || line !== blockIndicator) {
                break
            }

            blockIndicator--
        }

        if (line === -1) {
            line = markerPrevious(states, lastLine - 1)
        }
    }

    if (line === -1) {
        return
    }

    const position = new vscode.Position(line, 0)

    editor.selection = new vscode.Selection(position, position)
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter)
}
