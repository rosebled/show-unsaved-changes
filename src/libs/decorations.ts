import hexToRgba from 'hex-to-rgba'
import * as vscode from 'vscode'
import * as utils from './utils'

/* Decorations -------------------------------------------------------------- */
// One decoration type per change history state; the state with the highest marker
// number wins for a line, which is why only one is applied per line.

const decorationTypes = new Map<utils.MarkState, vscode.TextEditorDecorationType>()
const gutterIcons = new Map<utils.MarkState, vscode.Uri>()

/** The gutter icon of each state, for the integration tests. */
export const gutterIconUris = (): Record<string, string> =>
    Object.fromEntries([...gutterIcons].map(([state, uri]) => [state, uri.toString()]))

// hex-to-rgba throws on anything else and an invalid gutter color would end up in the icon
const colorPattern = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

const validColor = (color: string | undefined, fallback: string): string =>
    typeof color === 'string' && colorPattern.test(color) ? color : fallback

// Rebuilds are chained, not run concurrently: a rebuild started while another is still
// running only begins once the previous one has disposed and created its types, so no
// decoration type can leak.
let rebuildQueue: Promise<void> = Promise.resolve()

export function rebuildDecorations(context: vscode.ExtensionContext): Promise<void> {
    rebuildQueue = rebuildQueue
        .then(() => buildDecorations(context))
        .catch((error) => console.error('showUnsavedChanges: could not rebuild the decorations', error))

    return rebuildQueue
}

async function buildDecorations(context: vscode.ExtensionContext): Promise<void> {
    disposeDecorations()

    const {styles} = utils.settings

    for (const state of utils.markStates) {
        const options: vscode.DecorationRenderOptions = {}

        if (utils.settings.showInGutter) {
            const color = validColor(styles.gutter[state], utils.defaultStyles.gutter[state])

            options.gutterIconPath = await utils.gutterIconPath(context, state, color)
            gutterIcons.set(state, options.gutterIconPath as vscode.Uri)
            options.gutterIconSize = styles.gutter.size
        }

        if (utils.settings.showInOverView) {
            const color = validColor(styles.overview[state], utils.defaultStyles.overview[state])

            options.overviewRulerColor = hexToRgba(color, styles.overview.opacity)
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
    gutterIcons.clear()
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
