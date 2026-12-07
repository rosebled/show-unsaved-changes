import * as vscode from 'vscode'
import * as decorations from './libs/decorations'
import * as documents from './libs/documents'
import * as navigation from './libs/navigation'
import * as utils from './libs/utils'

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    utils.readSettings()

    await decorations.rebuildDecorations(context)

    await documents.initialize(context)

    context.subscriptions.push(
        vscode.commands.registerCommand('showUnsavedChanges.goToPrevChange', () => navigation.goToPrevChange()),
        vscode.commands.registerCommand('showUnsavedChanges.goToNextChange', () => navigation.goToNextChange()),
        vscode.commands.registerCommand('showUnsavedChanges.clearChangeHistory', () => documents.clearActiveChangeHistory()),

        // internal, used by the integration tests (not contributed in package.json)
        vscode.commands.registerCommand('showUnsavedChanges._lineStates', () => {
            const document = vscode.window.activeTextEditor?.document

            if (!document) {
                return {gitTracked: false, states: [] as number[]}
            }

            const gitTracked = documents.isGitTracked(document)

            return {
                gitTracked,
                // files in HEAD are drawn by the native git gutter, nothing is marked here
                states : gitTracked ? [] : documents.lineStatesFor(document),
            }
        }),

        vscode.commands.registerCommand('showUnsavedChanges._gutterIcons', () => decorations.gutterIconUris()),

        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration(utils.PKG_NAME)) {
                return
            }

            const previous = utils.settings

            utils.readSettings()

            const sameSchemes = (left: string[], right: string[]) => {
                const a = new Set(left)
                const b = new Set(right)

                return a.size === b.size && [...a].every((scheme) => b.has(scheme))
            }
            const trackingChanged = previous.gitPath !== utils.settings.gitPath ||
                !sameSchemes(previous.schemeTypes, utils.settings.schemeTypes) ||
                !sameSchemes(previous.schemeTypesIgnore, utils.settings.schemeTypesIgnore)

            void decorations.rebuildDecorations(context)
                .then(() => trackingChanged ? documents.refreshTracking() : documents.refreshVisible())
                .catch((error) => console.error('showUnsavedChanges: could not apply the settings', error))
        }),
    )

    documents.refreshVisible()
}

export function deactivate(): void {
    documents.dispose()
    decorations.disposeDecorations()
}
