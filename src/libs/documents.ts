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
    document       : vscode.TextDocument
    history        : changeHistory.ChangeHistoryDocument
    states         : number[]
    gitTracked     : boolean
    renderTimer    : ReturnType<typeof setTimeout> | undefined
    saveInProgress : boolean
    saveTimer      : ReturnType<typeof setTimeout> | undefined
    reload         : ReloadCandidate | undefined
}

type ReloadCandidate = {
    version : number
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
// a save that is cancelled never sends onDidSaveTextDocument, so its flag expires; it
// outlasts the time VS Code gives save participants such as format-on-save
const saveFlagTimeout = () =>
    Math.max(5000, vscode.workspace.getConfiguration('files').get<number>('participants.timeout', 5000)) + 1000

const keyOf = (document: vscode.TextDocument) => document.uri.toString()

// a document with nothing but original text has no history worth handing over
const hasMarks = (history: changeHistory.ChangeHistoryDocument) => history.lineStates().some((state) => state > 0)

/**
 * A save (including the edits format-on-save applies through the willSave event) must not
 * look like a reload from disk, so the document is flagged for its duration.
 */
function setSaveInProgress(entry: TrackedDocument): void {
    entry.saveInProgress = true
    entry.reload = undefined

    if (entry.saveTimer) {
        clearTimeout(entry.saveTimer)
    }

    entry.saveTimer = setTimeout(() => {
        entry.saveTimer = undefined
        entry.saveInProgress = false
    }, saveFlagTimeout())
}

function clearSaveInProgress(entry: TrackedDocument): void {
    if (entry.saveTimer) {
        clearTimeout(entry.saveTimer)
        entry.saveTimer = undefined
    }

    entry.saveInProgress = false
}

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
        document       : document,
        history,
        states         : [],
        gitTracked     : false,
        renderTimer    : undefined,
        saveInProgress : false,
        saveTimer      : undefined,
        reload         : undefined,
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

    if (entry.renderTimer) {
        clearTimeout(entry.renderTimer)
        entry.renderTimer = undefined
    }

    clearSaveInProgress(entry)

    // Save As the other way round: the new document was opened just before this one closed
    prune()

    const text = entry.history.getText()
    const marks = hasMarks(entry.history)
    let handedOver = false

    if (marks) {
        // only a document that still holds exactly this text and has no history of its
        // own may take the history over
        const eligible = (candidate: OpenedDocument) => {
            const opened = candidate.key !== key && candidate.text === text ? tracked.get(candidate.key) : undefined

            return !!opened && opened.document.getText() === text && !hasMarks(opened.history)
        }
        const openedIndex = recentlyOpened.findIndex(eligible)
        const opened = openedIndex >= 0 ? tracked.get(recentlyOpened[openedIndex].key) : undefined

        if (opened) {
            recentlyOpened.splice(openedIndex, 1)
            opened.history = entry.history

            if (!opened.document.isDirty) {
                opened.history.setSavePoint()
            }

            render(opened.document)
            handedOver = true
        }
    }

    if (!handedOver && marks && utils.isSupportedScheme(document.uri)) {
        recentlyClosed.push({uri: key, text, history: entry.history, time: Date.now()})
    }

    for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document === document) {
            decorations.clear(editor)
        }
    }

    updateContext()
}

export async function onSave(document: vscode.TextDocument): Promise<void> {
    const entry = tracked.get(keyOf(document))

    if (!entry) {
        return
    }

    // The save point belongs to the text that was written, so it is taken before the git
    // lookup: edits typed while that lookup runs happen after this point and stay modified.
    entry.reload = undefined
    entry.history.setSavePoint()
    render(document)

    // a save may be the first time the file exists in HEAD (git add + commit)
    git.forget(document.uri.fsPath)

    let gitTracked = false

    try {
        gitTracked = await git.isTracked(document.uri)
    } catch {
        gitTracked = false
    }

    // the document may have been closed or replaced (Save As) while git was checked
    if (tracked.get(keyOf(document)) === entry) {
        entry.gitTracked = gitTracked
        render(document)
    }
}

/**
 * Maps one editor change event onto the change history and the shadow text.
 *
 * `reason` is undefined for ordinary edits and for a reload from disk, so every such
 * change on a file document is a reload candidate; whether it really was one is settled
 * on the next tick by `checkReload`.
 */
export function onChange(event: vscode.TextDocumentChangeEvent): void {
    const entry = tracked.get(keyOf(event.document))

    if (!entry) {
        return
    }

    const document = event.document

    try {
        const text = document.getText()

        if (event.reason === vscode.TextDocumentChangeReason.Undo) {
            entry.history.undoUntil(text)
        } else if (event.reason === vscode.TextDocumentChangeReason.Redo) {
            entry.history.redoUntil(text)
        } else {
            // change ranges refer to the document as it was before the change, so the
            // changes are applied from the last one backwards to keep earlier offsets valid
            const changes = [...event.contentChanges].sort((left, right) => right.rangeOffset - left.rangeOffset)

            entry.history.applyContentChanges(changes.map((change) => ({
                offset       : change.rangeOffset,
                deleteLength : change.rangeLength,
                text         : change.text,
            })))
        }

        // Never let the shadow drift: anything that could not be replayed is applied as
        // one forward edit, which also drops the redo stack.
        if (entry.history.getText() !== text) {
            entry.history.resync(text)
        }

        // A reload from disk (or a revert) arrives as ordinary changes without a reason,
        // and VS Code applies it as minimal edits, not as one whole document replacement.
        // Events without content changes report a dirty state change (a save, an undo to
        // the save point), and edits format-on-save applies happen during a save.
        if (event.reason === undefined && event.contentChanges.length > 0 &&
            document.uri.scheme === 'file' && !entry.saveInProgress) {
            scheduleReloadCheck(entry, document)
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
 * Checks on the next tick whether the change was a reload from disk: Notepad++ clears the
 * change history when a file is reloaded. A reload puts exactly the file's content into
 * the document, while an ordinary edit leaves the two different. The dirty flag is only
 * updated after change events are dispatched, so it cannot be relied on here.
 */
function scheduleReloadCheck(entry: TrackedDocument, document: vscode.TextDocument): void {
    const candidate: ReloadCandidate = {version: document.version}
    const key = keyOf(document)

    entry.reload = candidate

    setTimeout(() => {
        void checkReload(entry, document, key, candidate)
    }, 0)
}

async function checkReload(
    entry: TrackedDocument,
    document: vscode.TextDocument,
    key: string,
    candidate: ReloadCandidate,
): Promise<void> {
    try {
        if (entry.reload !== candidate || entry.saveInProgress) {
            return
        }

        if (tracked.get(key) !== entry || document.version !== candidate.version || document.isDirty) {
            return
        }

        let diskText: string

        try {
            diskText = new TextDecoder('utf-8', {fatal: true}).decode(await vscode.workspace.fs.readFile(document.uri))
        } catch {
            // a file that is not there (yet) or not UTF-8 cannot be compared
            return
        }

        // the state may have moved on during the read, in particular a save may have
        // completed, which makes the document match its file without being a reload
        if (entry.reload !== candidate || entry.saveInProgress || tracked.get(key) !== entry) {
            return
        }

        if (document.version !== candidate.version || document.isDirty || document.getText() !== diskText) {
            return
        }

        entry.reload = undefined
        entry.history.clear(diskText)
        render(document)
    } catch (error) {
        console.error(error)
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
    const entry = tracked.get(keyOf(document))

    if (!entry) {
        return []
    }

    // navigation must not act on the states of a render that has not happened yet
    if (entry.renderTimer) {
        clearTimeout(entry.renderTimer)
        entry.renderTimer = undefined
        render(document)
    }

    return entry.states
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
        vscode.workspace.onWillSaveTextDocument((event) => {
            const entry = tracked.get(keyOf(event.document))

            if (entry) {
                setSaveInProgress(entry)
            }
        }),
        vscode.workspace.onDidSaveTextDocument((document) => {
            const entry = tracked.get(keyOf(document))

            if (entry) {
                clearSaveInProgress(entry)
            }

            void onSave(document)
        }),
        vscode.workspace.onDidChangeTextDocument(onChange),
        vscode.window.onDidChangeActiveTextEditor(refreshVisible),
        vscode.window.onDidChangeVisibleTextEditors(refreshVisible),
    )

    await Promise.all(vscode.workspace.textDocuments.map((document) => track(document)))
}

/**
 * Re-applies the scheme and git settings: documents that are no longer supported are
 * dropped (clearing their decorations), newly supported ones start tracking, and the git
 * tracking of every remaining document is looked up again with the new git path.
 */
export async function refreshTracking(): Promise<void> {
    git.clearCache()

    for (const [key, entry] of [...tracked]) {
        if (utils.isSupportedScheme(entry.document.uri)) {
            continue
        }

        tracked.delete(key)

        if (entry.renderTimer) {
            clearTimeout(entry.renderTimer)
            entry.renderTimer = undefined
        }

        clearSaveInProgress(entry)

        for (const editor of vscode.window.visibleTextEditors) {
            if (editor.document === entry.document) {
                decorations.clear(editor)
            }
        }
    }

    await Promise.all(vscode.workspace.textDocuments
        .filter((document) => utils.isSupportedScheme(document.uri))
        .map((document) => track(document)))

    await Promise.all([...tracked.values()].map(async (entry) => {
        let gitTracked = false

        try {
            gitTracked = await git.isTracked(entry.document.uri)
        } catch {
            gitTracked = false
        }

        if (tracked.get(keyOf(entry.document)) === entry && entry.gitTracked !== gitTracked) {
            entry.gitTracked = gitTracked
            render(entry.document)
        }
    }))

    refreshVisible()
}

export function dispose(): void {
    for (const entry of tracked.values()) {
        if (entry.renderTimer) {
            clearTimeout(entry.renderTimer)
        }

        clearSaveInProgress(entry)
    }

    tracked.clear()
    recentlyClosed.length = 0
    recentlyOpened.length = 0
}
