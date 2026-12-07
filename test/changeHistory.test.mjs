// Pure tests for the change history port (no VS Code involved).
import assert from 'node:assert/strict'
import test from 'node:test'
import {ChangeHistoryDocument} from '../src/libs/changeHistory.ts'

test('an undo that reaches no group boundary keeps the earlier saved marks', () => {
    const history = new ChangeHistoryDocument('one\ntwo\nthree\n')

    // one group, a save point, then a second group: line 0 is saved, line 2 modified
    history.insert(0, 'X')
    history.setSavePoint()
    history.insert(9, 'Y')

    assert.deepEqual(history.lineStates(), [2, 0, 3, 0])

    // the editor's undo ends between two of our group boundaries (the trailing newline is
    // gone, so the text matches no boundary), which the editor's undo grouping allows
    const target = 'Xone\ntwo\nYthree'

    history.undoUntil(target)
    history.resync(target)

    // the history is restored before resyncing, so the earlier save survives; unwinding
    // the whole history and resyncing from the original text would have lost it
    assert.deepEqual(history.lineStates(), [2, 0, 3])
})

test('lineStates stays fast on a large document', () => {
    const lineCount = 50000
    const text = `${Array.from({length: lineCount}, (_value, index) => `line ${index}`).join('\n')}\n`
    const history = new ChangeHistoryDocument(text)

    // 5,000 deletion points spread over the document
    for (let index = 0; index < 5000; index++) {
        history.delete(index * 13, 1)
    }

    const start = performance.now()
    const states = history.lineStates()
    const elapsed = performance.now() - start

    assert.ok(states.length > lineCount - 5000, 'a line state per remaining line')
    assert.ok(states.some((state) => state > 0), 'the deletions are marked')
    assert.ok(elapsed < 50, `lineStates took ${elapsed.toFixed(1)} ms`)
})
