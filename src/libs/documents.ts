import * as vscode from 'vscode'
import * as changeHistory from './changeHistory'
import * as decorations from './decorations'
import * as git from './git'
import * as utils from './utils'

/* Documents ---------------------------------------------------------------- */
// Every supported document is tracked from the moment it opens: the history starts
// empty with the document's current text as its baseline. Saving sets a save point,
// reloading from disk clears the history and closing drops it.

type TrackedDocument = {
    document    : vscode.TextDocument
    history     : changeHistory.ChangeHistoryDocument
    states      : number[]
    gitTracked  : boolean
    renderTimer : ReturnType<typeof setTimeout> | undefined
}

const tracked = new Map<string, TrackedDocument>()

// Save As opens a new document and closes the old one (in either order): the history
// of the closed document is handed to the new one when both hold the same text.
type ClosedDocument = {
    uri     : string
    text    : string
    history : changeHistory.ChangeHistoryDocument
    time    : number
}

type OpenedDocument = {
    key  : string
    text : string
    time : number
}

const recentlyClosed: ClosedDocument[] = []
const recentlyOpened: OpenedDocument[] = []

const RENDER_DELAY = 50
const HANDOVER_WINDOW = 2000

const keyOf = (document: vscode.TextDocument) => document.uri.toString()

// a document with nothing but original text has no history worth handing over
const hasMarks = (history: changeHistory.ChangeHistoryDocument) => history.lineStates().some((state) => state > 0)

const prune = () => {
    const now = Date.now()

    while (recentlyClosed.length && now - recentlyClosed[0].time > HANDOVER_WINDOW) {
        recentlyClosed.shift()
    }

    while (recentlyOpened.length && now - recentlyOpened[0].time > HANDOVER_WINDOW) {
        recentlyOpened.shift()
    }
}

/* Rendering ---------------------------------------------------------------- */

function render(document: vscode.TextDocument): void {
    const entry = tracked.get(keyOf(document))

    if (!entry) {
        return
    }

    entry.states = entry.history.lineStates()

    for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document === document) {
            decorations.apply(editor, entry.gitTracked ? [] : entry.states)
        }
    }

    updateContext()
}

function scheduleRender(document: vscode.TextDocument): void {
    const entry = tracked.get(keyOf(document))

    if (!entry) {
        return
    }

    if (entry.renderTimer) {
        clearTimeout(entry.renderTimer)
    }

    entry.renderTimer = setTimeout(() => {
        entry.renderTimer = undefined

        try {
            render(document)
        } catch (error) {
            console.error(error)
        }
    }, RENDER_DELAY)
}

export function refreshEditor(editor: vscode.TextEditor): void {
    const entry = tracked.get(keyOf(editor.document))

    if (!entry || entry.gitTracked) {
        decorations.clear(editor)

        return
    }

    decorations.apply(editor, entry.states)
}

export function refreshVisible(): void {
    for (const editor of vscode.window.visibleTextEditors) {
        refreshEditor(editor)
    }

    updateContext()
}

export function updateContext(): void {
    const editor = vscode.window.activeTextEditor
    const entry = editor ? tracked.get(keyOf(editor.document)) : undefined
    const value = !!entry && !entry.gitTracked && entry.states.some((state) => state > 0)

    void vscode.commands.executeCommand('setContext', 'sucFilePath', value)
}

/* Tracking ----------------------------------------------------------------- */

export async function track(document: vscode.TextDocument): Promise<void> {
    const key = keyOf(document)

    if (tracked.has(key) || !utils.isSupportedScheme(document.uri)) {
        return
    }

    const text = document.getText()

    // Save As: the new document takes over the history of the one that just closed
    prune()

    const handoverIndex = recentlyClosed.findIndex((closed) =>
        closed.uri !== key && closed.text === text && hasMarks(closed.history))
    const handover = handoverIndex >= 0 ? recentlyClosed.splice(handoverIndex, 1)[0] : undefined
    const history = handover?.history ?? changeHistory.create(text)

    const entry: TrackedDocument = {
        document    : document,
        history,
        states      : [],
        gitTracked  : false,
        renderTimer : undefined,
    }

    tracked.set(key, entry)

    if (handover) {
        if (!document.isDirty) {
            entry.history.setSavePoint()
        }
    } else {
        recentlyOpened.push({key, text, time: Date.now()})
    }

    try {
        entry.gitTracked = await git.isTracked(document.uri)
    } catch {
        entry.gitTracked = false
    }

    render(document)
}

export function onClose(document: vscode.TextDocument): void {
    const key = keyOf(document)
    const entry = tracked.get(key)

    if (!entry) {
        return
    }

    tracked.delete(key)

    // Save As the other way round: the new document was opened just before this one closed
    prune()

    const text = entry.history.getText()
    const openedIndex = hasMarks(entry.history)
        ? recentlyOpened.findIndex((opened) => opened.key !== key && opened.text === text)
        : -1

    if (openedIndex >= 0) {
        const {key: openedKey} = recentlyOpened.splice(openedIndex, 1)[0]
        const opened = tracked.get(openedKey)

        if (opened) {
            opened.history = entry.history

            if (!opened.document.isDirty) {
                opened.history.setSavePoint()
            }

            render(opened.document)
        }
    } else if (utils.isSupportedScheme(document.uri)) {
        recentlyClosed.push({uri: key, text, history: entry.history, time: Date.now()})
    }

    const editor = vscode.window.visibleTextEditors.find((visible) => visible.document === document)

    if (editor) {
        decorations.clear(editor)
    }

    updateContext()
}

export async function onSave(document: vscode.TextDocument): Promise<void> {
    const entry = tracked.get(keyOf(document))

    if (!entry) {
        return
    }

    // a save may be the first time the file exists in HEAD (git add + commit)
    git.forget(document.uri.fsPath)

    try {
        entry.gitTracked = await git.isTracked(document.uri)
    } catch {
        entry.gitTracked = false
    }

    entry.history.setSavePoint()
    render(document)
}

/**
 * Maps one editor change event onto the change history and the shadow text.
 *
 * `reason` is undefined for ordinary edits and for a reload from disk, so a reload is
 * recognised by its shape: one change replacing the whole document. Whether the
 * document ended up clean is only settled after the event (the dirty flag is updated
 * after change events are dispatched), so that decision is taken on the next tick.
 */
export function onChange(event: vscode.TextDocumentChangeEvent): void {
    const entry = tracked.get(keyOf(event.document))

    if (!entry) {
        return
    }

    const document = event.document

    try {
        const text = document.getText()
        // change ranges refer to the document as it was before the change
        const before = entry.history.getText()
        const only = event.contentChanges.length === 1 ? event.contentChanges[0] : undefined
        const replacesEverything = !!only &&
            only.range.start.line === 0 && only.range.start.character === 0 &&
            changeHistory.offsetAt(before, only.range.end.line, only.range.end.character) === before.length

        if (event.reason === vscode.TextDocumentChangeReason.Undo) {
            undoUntil(entry, text)
        } else if (event.reason === vscode.TextDocumentChangeReason.Redo) {
            redoUntil(entry, text)
        } else {
            entry.history.applyContentChanges(event.contentChanges.map((change) => {
                const start = changeHistory.offsetAt(before, change.range.start.line, change.range.start.character)

                return {
                    offset       : start,
                    deleteLength : changeHistory.offsetAt(before, change.range.end.line, change.range.end.character) - start,
                    text         : change.text,
                }
            }))
        }

        // Never let the shadow drift: anything that could not be replayed is applied as
        // one forward edit, which also drops the redo stack.
        if (entry.history.getText() !== text) {
            entry.history.resync(text)
        }

        // only documents backed by a file on disk can be reloaded from it
        if (replacesEverything && event.reason === undefined && document.uri.scheme === 'file') {
            checkReload(entry, document)
        }
    } catch (error) {
        console.error(error)

        try {
            entry.history.clear(document.getText())
        } catch {
            // nothing else can be done
        }
    }

    scheduleRender(document)
}

/**
 * A change event that replaced the whole document and left it clean is a reload from
 * disk (or a revert): Notepad++ clears the change history when a file is reloaded.
 */
function checkReload(entry: TrackedDocument, document: vscode.TextDocument): void {
    const version = document.version

    setTimeout(() => {
        try {
            if (document.version !== version || document.isDirty) {
                return
            }

            entry.history.clear(document.getText())
            render(document)
        } catch (error) {
            console.error(error)
        }
    }, 0)
}

function undoUntil(entry: TrackedDocument, text: string): void {
    const history = entry.history

    // one editor undo may cover several of our groups
    while (history.getText() !== text && history.canUndo()) {
        if (!history.undoGroup()) {
            break
        }
    }
}

function redoUntil(entry: TrackedDocument, text: string): void {
    const history = entry.history

    while (history.getText() !== text && history.canRedo()) {
        if (!history.redoGroup()) {
            break
        }
    }
}

/* Commands ----------------------------------------------------------------- */

export function clearChangeHistory(document: vscode.TextDocument): void {
    const entry = tracked.get(keyOf(document))

    if (!entry) {
        return
    }

    entry.history.clear(document.getText())
    render(document)
}

/** "Clear Change History" on the active document, if it has any. */
export function clearActiveChangeHistory(): void {
    const editor = vscode.window.activeTextEditor

    if (editor) {
        clearChangeHistory(editor.document)
    }
}

export function lineStatesFor(document: vscode.TextDocument): number[] {
    return tracked.get(keyOf(document))?.states ?? []
}

export function isGitTracked(document: vscode.TextDocument): boolean {
    return tracked.get(keyOf(document))?.gitTracked ?? false
}

/* Wiring ------------------------------------------------------------------- */

export async function initialize(context: vscode.ExtensionContext): Promise<void> {
    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument((document) => {
            void track(document)
        }),
        vscode.workspace.onDidCloseTextDocument(onClose),
        vscode.workspace.onDidSaveTextDocument((document) => {
            void onSave(document)
        }),
        vscode.workspace.onDidChangeTextDocument(onChange),
        vscode.window.onDidChangeActiveTextEditor(refreshVisible),
        vscode.window.onDidChangeVisibleTextEditors(refreshVisible),
    )

    await Promise.all(vscode.workspace.textDocuments.map((document) => track(document)))
}

export function dispose(): void {
    for (const entry of tracked.values()) {
        if (entry.renderTimer) {
            clearTimeout(entry.renderTimer)
        }
    }

    tracked.clear()
}
