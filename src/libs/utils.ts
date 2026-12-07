import * as vscode from 'vscode'

export const PKG_NAME = 'showUnsavedChanges'

export type MarkState = 'modified' | 'saved' | 'revertedToModified' | 'revertedToOrigin'

/** Highest priority first, the order Notepad++ assigns marker numbers in. */
export const markStates: MarkState[] = ['revertedToOrigin', 'saved', 'modified', 'revertedToModified']

export type Styles = {
    gutter: {
        size: string
        modified: string
        saved: string
        revertedToModified: string
        revertedToOrigin: string
    }
    overview: {
        opacity: number
        modified: string
        saved: string
        revertedToModified: string
        revertedToOrigin: string
    }
}

export type Settings = {
    showInGutter: boolean
    showInOverView: boolean
    gitPath: string
    schemeTypes: string[]
    schemeTypesIgnore: string[]
    styles: Styles
}

export const defaultStyles: Styles = {
    gutter : {
        size               : 'auto',
        modified           : '#FF8000',
        saved              : '#00A000',
        revertedToModified : '#A0C000',
        revertedToOrigin   : '#40A0BF',
    },
    overview : {
        opacity            : 0.75,
        modified           : '#FF8000',
        saved              : '#00A000',
        revertedToModified : '#A0C000',
        revertedToOrigin   : '#40A0BF',
    },
}

const defaultSchemeTypes = ['file', 'untitled', 'vscode-userdata']
const defaultSchemeTypesIgnore = ['vscode-terminal', 'output', 'git', 'vscode-chat-code-block']

export let settings: Settings = {
    showInGutter      : true,
    showInOverView    : true,
    gitPath           : 'git',
    schemeTypes       : defaultSchemeTypes,
    schemeTypesIgnore : defaultSchemeTypesIgnore,
    styles            : defaultStyles,
}

export function readSettings(): Settings {
    const config = vscode.workspace.getConfiguration(PKG_NAME)
    const styles = config.get<Styles>('styles', defaultStyles)

    settings = {
        showInGutter      : config.get('showInGutter', true),
        showInOverView    : config.get('showInOverView', true),
        gitPath           : config.get('gitPath', 'git'),
        schemeTypes       : config.get<string[]>('schemeTypes', defaultSchemeTypes),
        schemeTypesIgnore : config.get<string[]>('schemeTypesIgnore', defaultSchemeTypesIgnore),
        styles            : {
            gutter   : {...defaultStyles.gutter, ...styles?.gutter},
            overview : {...defaultStyles.overview, ...styles?.overview},
        },
    }

    return settings
}

export function isSupportedScheme(uri: vscode.Uri): boolean {
    if (settings.schemeTypesIgnore.includes(uri.scheme)) {
        return false
    }

    return settings.schemeTypes.includes(uri.scheme)
}

/* Gutter icons ------------------------------------------------------------- */

const iconDirectory = 'gutter'

/**
 * Writes the thin bar SVG for a color into the extension's global storage and returns
 * its uri. The color is part of the file name so changing a color takes effect
 * without having to rewrite the same file.
 */
export async function gutterIconPath(context: vscode.ExtensionContext, state: MarkState, color: string): Promise<vscode.Uri> {
    const directory = vscode.Uri.joinPath(context.globalStorageUri, iconDirectory)
    const name = `${state}-${color.replace(/[^a-zA-Z0-9]/g, '')}.svg`
    const file = vscode.Uri.joinPath(directory, name)

    await vscode.workspace.fs.createDirectory(directory)

    const svg = `<svg width="10" height="40" viewBox="0 0 10 40" xmlns="http://www.w3.org/2000/svg"><polygon points="5,0 10,0 10,40 5,40" fill="${color}"/></svg>`

    await vscode.workspace.fs.writeFile(file, Buffer.from(svg, 'utf8'))

    // On the desktop, global storage is a `vscode-userdata:` URI. The editor can't load a
    // gutter icon from that scheme and leaves the gutter blank, so hand it the same path
    // as a plain file URI.
    return file.scheme === 'vscode-userdata' ? vscode.Uri.file(file.fsPath) : file
}
