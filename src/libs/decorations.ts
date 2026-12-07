import hexToRgba from 'hex-to-rgba'
import * as vscode from 'vscode'
import * as utils from './utils'

/* Decorations -------------------------------------------------------------- */
// One decoration type per change history state; the state with the highest marker
// number wins for a line, which is why only one is applied per line.

const decorationTypes = new Map<utils.MarkState, vscode.TextEditorDecorationType>()

export async function rebuildDecorations(context: vscode.ExtensionContext): Promise<void> {
    disposeDecorations()

    const {styles} = utils.settings

    for (const state of utils.markStates) {
        const color = styles.gutter[state]
        const options: vscode.DecorationRenderOptions = {}

        if (utils.settings.showInGutter) {
            options.gutterIconPath = await utils.gutterIconPath(context, state, color)
            options.gutterIconSize = styles.gutter.size
        }

        if (utils.settings.showInOverView) {
            options.overviewRulerColor = hexToRgba(styles.overview[state], styles.overview.opacity)
            options.overviewRulerLane = vscode.OverviewRulerLane.Right
        }

        decorationTypes.set(state, vscode.window.createTextEditorDecorationType(options))
    }
}

export function disposeDecorations(): void {
    for (const type of decorationTypes.values()) {
        type.dispose()
    }

    decorationTypes.clear()
}

const stateName = (state: number): utils.MarkState | undefined => {
    switch (state) {
    case 1: return 'revertedToOrigin'
    case 2: return 'saved'
    case 3: return 'modified'
    case 4: return 'revertedToModified'
    default: return undefined
    }
}

export function apply(editor: vscode.TextEditor, states: number[]): void {
    const ranges = new Map<utils.MarkState, vscode.Range[]>()

    utils.markStates.forEach((state) => ranges.set(state, []))

    for (let line = 0; line < states.length && line < editor.document.lineCount; line++) {
        const name = stateName(states[line])

        if (!name) {
            continue
        }

        const position = new vscode.Position(line, 0)

        ranges.get(name)!.push(new vscode.Range(position, position))
    }

    for (const [state, type] of decorationTypes) {
        editor.setDecorations(type, ranges.get(state) ?? [])
    }
}

export function clear(editor: vscode.TextEditor): void {
    for (const type of decorationTypes.values()) {
        editor.setDecorations(type, [])
    }
}
