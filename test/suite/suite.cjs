// Tests that run inside a real VS Code extension host (see runTest.mjs).
//
// The extension's internal command `showUnsavedChanges._lineStates` reports
// {gitTracked, states} for the active document, where states are the per-line change
// history marks actually drawn (empty when the editor's own git gutter owns the file):
// 0 none, 1 reverted to origin, 2 saved, 3 modified, 4 reverted to modified.
const assert = require('node:assert')
const fs = require('node:fs/promises')
const path = require('node:path')
const vscode = require('vscode')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const readStates = () => vscode.commands.executeCommand('showUnsavedChanges._lineStates')

async function waitFor(check, what, timeout = 8000) {
    const start = Date.now()
    let seen

    while (Date.now() - start < timeout) {
        const result = await check()

        if (result) {
            return result
        }

        seen = result
        await delay(50)
    }

    throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(seen)})`)
}

async function activeDocumentIs(document) {
    const editor = vscode.window.activeTextEditor

    if (editor && editor.document.uri.toString() === document.uri.toString()) {
        return editor
    }

    const shown = await vscode.window.showTextDocument(document)

    assert.ok(shown, `could not show ${document.uri.toString()}`)

    return shown
}

async function statesOf(document) {
    await activeDocumentIs(document)

    return readStates()
}

async function waitStates(document, predicate, what) {
    const result = await waitFor(async () => {
        const observed = await statesOf(document)

        return predicate(observed) ? {states: observed} : undefined
    }, what).catch(async (error) => {
        const observed = await statesOf(document)

        throw new Error(`${error.message} | observed ${JSON.stringify(observed)}`)
    })

    return result.states
}

const workspaceRoot = () => vscode.workspace.workspaceFolders[0].uri.fsPath

// Documents are opened through the `vscode.open` command rather than
// `workspace.openTextDocument`: a document opened through the api stays alive in the
// extension host after its editor closes, so no close event would ever be seen.
async function openFile(name) {
    const uri = vscode.Uri.file(path.join(workspaceRoot(), name))

    await vscode.commands.executeCommand('vscode.open', uri)
    await delay(150)

    const editor = vscode.window.activeTextEditor

    assert.ok(editor && editor.document.uri.toString() === uri.toString(), `could not open ${name}`)

    return editor.document
}

// closing through the tab api is reliable in a test host without window focus
async function closeDocument(document) {
    for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
            const input = tab.input

            if (input && input.uri && input.uri.toString() === document.uri.toString()) {
                assert.ok(await vscode.window.tabGroups.close(tab), 'could not close the tab')
                await delay(200)

                return
            }
        }
    }

    throw new Error(`no tab for ${document.uri.toString()}`)
}

async function insert(editor, line, character, text) {
    const position = new vscode.Position(line, character)

    assert.ok(await editor.edit((builder) => builder.insert(position, text)), 'edit was not applied')

    await delay(120)
}

async function remove(editor, line, character, length) {
    const range = new vscode.Range(new vscode.Position(line, character), new vscode.Position(line, character + length))

    assert.ok(await editor.edit((builder) => builder.delete(range)), 'edit was not applied')

    await delay(120)
}

const tests = []
const test = (name, run) => tests.push({name, run})

/* -------------------------------------------------------------------------- */

test('untitled typing marks the line modified', async () => {
    const document = await vscode.workspace.openTextDocument({content: '', language: 'plaintext'})
    const editor = await activeDocumentIs(document)
    const entry = await statesOf(document)

    assert.equal(entry.gitTracked, false)
    assert.deepEqual(entry.states, [0])

    await insert(editor, 0, 0, 'hello')

    const modified = await waitStates(document, (state) => state.states[0] === 3, 'modified line')

    assert.deepEqual(modified.states, [3])

    // typing a character and removing it again leaves the line modified
    await insert(editor, 0, 5, 'x')
    await remove(editor, 0, 5, 1)

    const after = await waitStates(document, (state) => state.states[0] === 3, 'modified after removing')

    assert.deepEqual(after.states, [3])

    await closeDocument(document)
})

test('file outside git: edit, save, edit again, undo past the save point', async () => {
    const document = await openFile('plain.txt')
    const entry = await statesOf(document)

    assert.equal(entry.gitTracked, false)
    assert.deepEqual(entry.states, [0, 0, 0, 0])

    const editor = vscode.window.activeTextEditor

    await insert(editor, 0, 0, 'X')
    await waitStates(document, (state) => state.states[0] === 3, 'modified line')

    assert.ok(await document.save(), 'save failed')

    const saved = await waitStates(document, (state) => state.states[0] === 2, 'saved line')

    assert.deepEqual(saved.states, [2, 0, 0, 0])

    // an edit after the save is modified again, the earlier saved line stays saved
    await insert(editor, 2, 0, 'Y')

    const mixed = await waitStates(document, (state) => state.states[2] === 3, 'third line modified')

    assert.deepEqual(mixed.states, [2, 0, 3, 0])

    // undo past the save point shows the reverted to origin colour
    await vscode.commands.executeCommand('undo')
    await vscode.commands.executeCommand('undo')

    const reverted = await waitStates(document, (state) => state.states[0] === 1, 'reverted to origin')

    assert.equal(reverted.states[0], 1)

    // a cleared history rebases on the current text
    await vscode.commands.executeCommand('showUnsavedChanges.clearChangeHistory')

    const cleared = await waitStates(document, (state) => state.states.every((value) => value === 0), 'cleared')

    assert.deepEqual(cleared.states, [0, 0, 0, 0])

    assert.ok(await document.save(), 'save failed')
    await closeDocument(document)
})

test('edits typed while the save checks git stay modified', async () => {
    // a git that takes half a second makes the window between taking the save point and
    // finishing the git lookup deterministic; it reports the file as not tracked
    const fakeGit = path.join(workspaceRoot(), 'fake-git.sh')

    await fs.writeFile(fakeGit, '#!/bin/sh\nsleep 0.5\nexit 1\n', {mode: 0o755})

    const configuration = vscode.workspace.getConfiguration('showUnsavedChanges')

    await configuration.update('gitPath', fakeGit, vscode.ConfigurationTarget.Global)
    await delay(300)

    const document = await openFile('plain.txt')
    const editor = vscode.window.activeTextEditor

    try {
        await insert(editor, 0, 0, 'X')
        await waitStates(document, (state) => state.states[0] === 3, 'modified line')

        assert.ok(await document.save(), 'save failed')

        // this edit lands while the save's git lookup is still running: the save point
        // was already taken for the text that was written, so the edit is not saved
        await insert(editor, 1, 0, 'Z')

        const states = await waitStates(
            document,
            (state) => state.states[0] === 2 && state.states[1] === 3,
            'line 0 saved and line 1 modified',
        )

        assert.deepEqual(states.states, [2, 3, 0, 0])
    } finally {
        await configuration.update('gitPath', 'git', vscode.ConfigurationTarget.Global)
        await delay(200)
    }

    await vscode.commands.executeCommand('workbench.action.files.revert')
    await delay(300)
    await closeDocument(document)
})

test('edits applied by a save do not clear the history', async () => {
    const document = await openFile('format.txt')
    const editor = vscode.window.activeTextEditor

    await insert(editor, 0, 0, 'X')
    await waitStates(document, (state) => state.states[0] === 3, 'modified line')

    // a formatter edits the document through the willSave event, during the save
    const listener = vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.document.uri.toString() !== document.uri.toString()) {
            return
        }

        event.waitUntil(Promise.resolve([vscode.TextEdit.insert(new vscode.Position(2, 0), 'F')]))
    })

    try {
        assert.ok(await document.save(), 'save failed')
    } finally {
        listener.dispose()
    }

    // the formatter's edit is saved along with the rest, so both lines are saved marks
    const saved = await waitStates(
        document,
        (state) => state.states[0] === 2 && state.states[2] === 2,
        'saved lines',
    )

    assert.deepEqual(saved.states, [2, 0, 2, 0])
    assert.equal(document.getText(), 'Xone\ntwo\nFthree\n')

    await closeDocument(document)
})

test('external change on disk clears the history', async () => {
    const document = await openFile('external.txt')
    const editor = vscode.window.activeTextEditor

    await insert(editor, 0, 0, 'X')
    await waitStates(document, (state) => state.states[0] === 3, 'modified line')

    const file = vscode.Uri.file(path.join(workspaceRoot(), 'external.txt'))

    await fs.writeFile(file.fsPath, 'changed\nexternally\n')
    await delay(300)

    // a test host window is never focused, so the file watcher does not reload the model
    // by itself; Revert File goes through the same reload from disk path
    await vscode.commands.executeCommand('workbench.action.files.revert')
    await waitFor(async () => document.getText() === 'changed\nexternally\n', 'reload from disk')

    const cleared = await waitStates(
        document,
        (state) => state.states.every((value) => value === 0),
        'history cleared after reload',
    )

    assert.deepEqual(cleared.states, [0, 0, 0])

    await closeDocument(document)
})

test('a reload that only changes one line clears the history', async () => {
    const document = await openFile('reload.txt')

    const entry = await statesOf(document)

    assert.equal(entry.gitTracked, false)
    assert.deepEqual(entry.states, Array.from({length: 21}, () => 0))

    // the model is clean, so VS Code reloads it with a minimal line edit rather than one
    // change replacing the whole document
    const lines = Array.from({length: 20}, (_value, index) => index === 9 ? 'changed line' : `line ${index + 1}`)
    const reloaded = `${lines.join('\n')}\n`
    const file = vscode.Uri.file(path.join(workspaceRoot(), 'reload.txt'))

    await fs.writeFile(file.fsPath, reloaded)
    await delay(300)

    await vscode.commands.executeCommand('workbench.action.files.revert')
    await waitFor(async () => document.getText() === reloaded, 'reload from disk')

    const cleared = await waitStates(
        document,
        (state) => state.states.every((value) => value === 0),
        'history cleared after a partial reload',
    )

    assert.deepEqual(cleared.states, Array.from({length: 21}, () => 0))

    await closeDocument(document)
})

test('close and reopen the document starts a new history', async () => {
    const document = await openFile('closed.txt')
    const editor = vscode.window.activeTextEditor

    await insert(editor, 1, 0, 'Z')
    await waitStates(document, (state) => state.states[1] === 3, 'modified line')

    // discard the changes so closing does not ask anything
    await vscode.commands.executeCommand('workbench.action.files.revert')
    await delay(300)
    await closeDocument(document)

    const reopened = await openFile('closed.txt')
    const entry = await waitStates(
        reopened,
        (state) => state.states.every((value) => value === 0),
        'no marks after reopening',
    )

    assert.deepEqual(entry.states, [0, 0, 0, 0])
    assert.equal(reopened.getText(), 'one\ntwo\nthree\n')

    await closeDocument(reopened)
})

test('Save As hands the history to the new document', async () => {
    // A real Save As cannot be automated (it opens the native save dialog and closing a
    // dirty untitled document prompts), so this drives the same close/open handover:
    // the edited document is saved, then a new document with identical text is opened
    // and the old one closes.
    const source = await openFile('plain.txt')
    const editor = vscode.window.activeTextEditor

    await insert(editor, 0, 0, 'Q')
    await waitStates(source, (state) => state.states[0] === 3, 'modified line')

    const text = source.getText()
    const target = vscode.Uri.file(path.join(workspaceRoot(), 'saved-as.txt'))

    await fs.writeFile(target.fsPath, text)
    assert.ok(await source.save(), 'save failed')

    await waitStates(source, (state) => state.states[0] === 2, 'saved line')

    // the new document takes over the saved history rather than starting empty
    await vscode.commands.executeCommand('vscode.open', target)
    await delay(200)

    const copy = vscode.window.activeTextEditor.document

    // close the saved source (open then close, the other Save As order)
    await activeDocumentIs(source)
    await closeDocument(source)

    const entry = await waitStates(copy, (state) => state.states[0] === 2, 'saved history in the new document')

    assert.deepEqual(entry.states, [2, 0, 0, 0])

    await vscode.commands.executeCommand('showUnsavedChanges.clearChangeHistory')
    await closeDocument(copy)
})

test('next/prev change skip the current block and wrap around', async () => {
    const document = await openFile('navigation.txt')
    const editor = vscode.window.activeTextEditor

    await insert(editor, 0, 0, 'A')
    await insert(editor, 2, 0, 'B')

    const states = await waitStates(document, (state) => state.states[2] === 3, 'two changed lines')

    assert.equal(states.states[0], 3)
    assert.equal(states.states[2], 3)

    const goTo = async (line) => {
        const position = new vscode.Position(line, 0)

        editor.selection = new vscode.Selection(position, position)
        await delay(50)
    }

    await goTo(0)
    await vscode.commands.executeCommand('showUnsavedChanges.goToNextChange')
    assert.equal(editor.selection.active.line, 2, 'next from the first block')

    await vscode.commands.executeCommand('showUnsavedChanges.goToNextChange')
    assert.equal(editor.selection.active.line, 0, 'next wraps around')

    await goTo(0)
    await vscode.commands.executeCommand('showUnsavedChanges.goToPrevChange')
    assert.equal(editor.selection.active.line, 2, 'prev wraps around')

    await vscode.commands.executeCommand('showUnsavedChanges.goToPrevChange')
    assert.equal(editor.selection.active.line, 0, 'prev from the last block')

    await vscode.commands.executeCommand('showUnsavedChanges.clearChangeHistory')
    await closeDocument(document)
})

test('a file committed in a git repository is left to the native gutter', async () => {
    const document = await openFile(path.join('repo', 'tracked.txt'))

    await insert(vscode.window.activeTextEditor, 0, 0, 'X')

    const entry = await waitStates(document, (state) => state.gitTracked === true, 'git tracked document')

    assert.equal(entry.gitTracked, true)
    assert.deepEqual(entry.states, [])

    await vscode.commands.executeCommand('workbench.action.files.revert')
    await delay(300)
    await closeDocument(document)
})

test('gutter icons are plain files the editor can load', async () => {
    // The editor leaves the gutter blank for icons behind a vscode-userdata: URI, which
    // is what global storage uses on the desktop.
    const icons = await vscode.commands.executeCommand('showUnsavedChanges._gutterIcons')

    assert.deepEqual(Object.keys(icons).sort(), ['modified', 'revertedToModified', 'revertedToOrigin', 'saved'])

    for (const [state, value] of Object.entries(icons)) {
        const uri = vscode.Uri.parse(value)

        assert.equal(uri.scheme, 'file', `${state} icon ${value}`)
        await vscode.workspace.fs.stat(uri)
    }
})

/* -------------------------------------------------------------------------- */

async function run() {
    const extension = vscode.extensions.getExtension('rosebled.show-unsaved-changes')

    assert.ok(extension, 'extension not found')
    await extension.activate()

    // let the startup tracking finish
    await delay(500)

    const failures = []
    const filter = process.env.SUC_TEST_FILTER

    for (const {name, run: body} of tests) {
        if (filter && !name.includes(filter)) {
            continue
        }

        try {
            await body()
            console.log(`PASS ${name}`)
        } catch (error) {
            failures.push({name, error})
            console.error(`FAIL ${name}: ${error && error.stack ? error.stack : error}`)
        }
    }

    if (failures.length) {
        throw new Error(`${failures.length} integration test(s) failed: ${failures.map((failure) => failure.name).join(', ')}`)
    }
}

module.exports = {run}
