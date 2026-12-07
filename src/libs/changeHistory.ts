/**
 * Port of Scintilla's change history, as used by Notepad++'s "Change History".
 *
 * Sources (Scintilla 5.6.0): ChangeHistory.cxx/h, UndoHistory.cxx/h, RunStyles.cxx/h,
 * SparseVector.h and the CellBuffer.cxx glue (InsertString, DeleteChars,
 * PerformUndoStep, PerformRedoStep, SetSavePoint, SetCurrent/RestoreChangeHistory).
 *
 * Positions are UTF-16 offsets (VS Code offsets) instead of Scintilla's byte offsets.
 * Undo collection is always on; the historic epoch / restore APIs are not ported.
 * No `vscode` import: everything here works on plain strings.
 *
 * Scintilla is Copyright 1998-2021 by Neil Hodgson <neilh@scintilla.org>, used under the
 * license reproduced in ThirdPartyNotices.txt.
 */

export const changeOriginal = 0
export const changeRevertedOriginal = 1
export const changeSaved = 2
export const changeModified = 3
export const changeRevertedToChange = 4

// As bit flags, as used by EditionDeletesAt
const bitRevertedToOriginal = 1
const bitSaved = 2
const bitModified = 4
const bitRevertedToModified = 8

export type EditionCount = {
    edition : number
    count   : number
}

type EditionSet = EditionCount[]

/* RunStyles ---------------------------------------------------------------- */

/**
 * Faithful port of the parts of Scintilla's RunStyles (and the Partitioning under it) that
 * the change log uses. As in Scintilla a zero length run may sit at the end of the text,
 * which is what ValueAt(length) reports.
 */
class RunStyles {
    // Run starts, as in Scintilla's Partitioning: the end of the last run is `total`, and
    // a run whose start equals `total` is the zero length run Scintilla keeps at the end.
    private starts: number[] = [0]
    private values: number[] = [0]
    private total = 0

    length(): number {
        return this.total
    }

    valueAt(position: number): number {
        return this.values[this.runFromPosition(position)]
    }

    endRun(position: number): number {
        const run = this.runFromPosition(position)

        return run + 1 < this.starts.length ? this.starts[run + 1] : this.total
    }

    fillRange(position: number, value: number, fillLength: number): void {
        if (fillLength <= 0) {
            return
        }

        let end = position + fillLength

        if (end > this.total) {
            return
        }

        let runEnd = this.runFromPosition(end)
        const valueCurrent = this.values[runEnd]

        if (valueCurrent === value) {
            // end already has value so trim range
            end = this.starts[runEnd]

            if (position >= end) {
                return
            }

            fillLength = end - position
        } else {
            const startRun = this.starts[runEnd]

            if (position > startRun) {
                const runNext = runEnd + 1
                const endRun = runNext < this.starts.length ? this.starts[runNext] : this.total

                if (end < endRun) {
                    // new piece is completely inside a run with a different value
                    this.starts.splice(runEnd + 1, 0, position, end)
                    this.values.splice(runEnd + 1, 0, value, valueCurrent)

                    return
                }
            }

            runEnd = this.splitRun(end)
        }

        let runStart = this.runFromPosition(position)

        if (this.values[runStart] === value) {
            // start is in expected value so trim range
            runStart++
            position = this.starts[runStart] ?? this.total
            fillLength = end - position
        } else if (this.starts[runStart] < position) {
            runStart = this.splitRun(position)
            runEnd++
        }

        if (runStart >= runEnd) {
            return
        }

        this.values[runStart] = value

        for (let run = runStart + 1; run < runEnd; run++) {
            this.removeRun(runStart + 1)
        }

        this.removeRunIfSameAsPrevious(this.runFromPosition(end))
        this.removeRunIfSameAsPrevious(runStart)
        this.removeRunIfEmpty(this.runFromPosition(end))
    }

    insertSpace(position: number, insertLength: number): void {
        if (insertLength <= 0) {
            return
        }

        const runStart = this.runFromPosition(position)

        if (this.starts[runStart] === position) {
            const runStyle = this.valueAt(position)

            if (runStart === 0) {
                // inserting at the start of the document so ensure 0
                if (runStyle) {
                    this.values[0] = 0
                    this.starts.splice(1, 0, 0)
                    this.values.splice(1, 0, runStyle)
                }

                this.insertText(0, insertLength)
            } else if (runStyle) {
                // inserting at the start of a run so make the previous one longer
                this.insertText(runStart - 1, insertLength)
            } else {
                // insert at the end of the run so do not extend the style
                this.insertText(runStart, insertLength)
            }
        } else {
            this.insertText(runStart, insertLength)
        }
    }

    deleteAll(): void {
        this.starts = [0]
        this.values = [0]
        this.total = 0
    }

    deleteRange(position: number, deleteLength: number): void {
        if (deleteLength <= 0) {
            return
        }

        const end = position + deleteLength
        let runStart = this.runFromPosition(position)
        const runEnd = this.runFromPosition(end)

        if (runStart === runEnd) {
            // deleting from inside one run
            this.insertText(runStart, -deleteLength)
            this.removeRunIfEmpty(runStart)

            return
        }

        runStart = this.splitRun(position)
        const splitEnd = this.splitRun(end)

        this.insertText(runStart, -deleteLength)

        // remove each old run over the range
        for (let run = runStart; run < splitEnd; run++) {
            this.removeRun(runStart)
        }

        this.removeRunIfEmpty(runStart)
        this.removeRunIfSameAsPrevious(runStart)
    }

    private runFromPosition(position: number): number {
        let low = 0
        let high = this.starts.length - 1

        while (low < high) {
            const middle = (low + high + 1) >> 1

            if (this.starts[middle] <= position) {
                low = middle
            } else {
                high = middle - 1
            }
        }

        // go to the first run with this position
        while (low > 0 && this.starts[low - 1] === position) {
            low--
        }

        return low
    }

    private splitRun(position: number): number {
        let run = this.runFromPosition(position)

        if (this.starts[run] < position) {
            const runStyle = this.valueAt(position)

            run++
            this.starts.splice(run, 0, position)
            this.values.splice(run, 0, runStyle)
        }

        return run
    }

    private insertText(run: number, delta: number): void {
        for (let index = run + 1; index < this.starts.length; index++) {
            this.starts[index] += delta
        }

        this.total += delta
    }

    private removeRun(run: number): void {
        this.starts.splice(run, 1)
        this.values.splice(run, 1)
    }

    private removeRunIfEmpty(run: number): void {
        if (run < this.starts.length && this.starts.length > 1) {
            if (this.starts[run] === (this.starts[run + 1] ?? this.total)) {
                this.removeRun(run)
            }
        }
    }

    private removeRunIfSameAsPrevious(run: number): void {
        if (run > 0 && run < this.starts.length) {
            if (this.values[run - 1] === this.values[run]) {
                this.removeRun(run)
            }
        }
    }
}

/* SparseVector ------------------------------------------------------------- */

const editionSetPush = (set: EditionSet, ec: EditionCount) => {
    const last = set[set.length - 1]

    if (!last || last.edition !== ec.edition) {
        set.push({...ec})
    } else {
        last.count += ec.count
    }
}

const editionSetPop = (set: EditionSet) => {
    const last = set[set.length - 1]

    if (last.count === 1) {
        set.pop()
    } else {
        last.count--
    }
}

/** Faithful port of the parts of Scintilla's SparseVector<EditionSet> in use. */
class EditionVector {
    private values = new Map<number, EditionSet>()
    private total = 0
    private keysCache: number[] | undefined

    length(): number {
        return this.total
    }

    valueAt(position: number): EditionSet | undefined {
        return this.values.get(position)
    }

    setValueAt(position: number, value: EditionSet | undefined): void {
        if (!value || !value.length) {
            // setting the empty value is equivalent to deleting the position
            this.values.delete(position)
        } else {
            this.values.set(position, value)
        }

        this.keysCache = undefined
    }

    extract(position: number): EditionSet | undefined {
        // the value is moved out of the sparse vector whatever its position is
        const value = this.values.get(position)

        if (value) {
            this.values.delete(position)
            this.keysCache = undefined
        }

        return value
    }

    insertSpace(position: number, insertLength: number): void {
        if (!insertLength) {
            return
        }

        const values = new Map<number, EditionSet>()

        for (const [key, value] of this.values) {
            values.set(key >= position ? key + insertLength : key, value)
        }

        this.values = values
        this.total += insertLength
        this.keysCache = undefined
    }

    deleteRange(position: number, deleteLength: number): void {
        if (position > this.total || deleteLength <= 0) {
            return
        }

        const values = new Map<number, EditionSet>()

        if (position === 0) {
            // Scintilla removes every element starting at or before deleteLength but moves
            // the last of them to the start ("moving values to start")
            let survivor: EditionSet | undefined
            let survivorPosition = -1

            for (const [key, value] of this.values) {
                if (key <= deleteLength && key >= survivorPosition) {
                    survivor = value
                    survivorPosition = key
                }
            }

            for (const [key, value] of this.values) {
                if (key > deleteLength) {
                    values.set(key - deleteLength, value)
                }
            }

            if (survivor) {
                values.set(0, survivor)
            }
        } else {
            const positionEnd = position + deleteLength

            for (const [key, value] of this.values) {
                if (key >= position && key < positionEnd) {
                    continue
                }

                values.set(key >= positionEnd ? key - deleteLength : key, value)
            }
        }

        this.values = values
        this.total -= deleteLength
        this.keysCache = undefined
    }

    deleteAll(): void {
        this.values.clear()
        this.total = 0
        this.keysCache = undefined
    }

    positionNext(position: number): number {
        if (position >= this.total) {
            return this.total + 1 // out of bounds to terminate
        }

        const keys = this.keys()
        let low = 0
        let high = keys.length

        // first key after the position
        while (low < high) {
            const middle = (low + high) >> 1

            if (keys[middle] <= position) {
                low = middle + 1
            } else {
                high = middle
            }
        }

        // partitions always have a boundary at the end of the text
        return low < keys.length ? keys[low] : this.total
    }

    pushDeletionAt(position: number, ec: EditionCount): void {
        let set = this.values.get(position)

        if (!set) {
            set = []
            this.values.set(position, set)
            this.keysCache = undefined
        }

        editionSetPush(set, ec)
    }

    insertFrontDeletionAt(position: number, ec: EditionCount): void {
        let set = this.values.get(position)

        if (!set) {
            set = []
            this.values.set(position, set)
            this.keysCache = undefined
        }

        set.unshift({...ec})
    }

    private keys(): number[] {
        if (!this.keysCache) {
            this.keysCache = [...this.values.keys()].sort((a, b) => a - b)
        }

        return this.keysCache
    }
}

/* ChangeStack -------------------------------------------------------------- */

type ChangeSpan = {
    start     : number
    length    : number
    edition   : number
    count     : number
    direction : 'insertion' | 'deletion'
}

class ChangeStack {
    private steps: number[] = []
    private changes: ChangeSpan[] = []

    clear(): void {
        this.steps = []
        this.changes = []
    }

    addStep(): void {
        this.steps.push(0)
    }

    pushDeletion(positionDeletion: number, ec: EditionCount): void {
        this.steps[this.steps.length - 1] += ec.count

        const last = this.changes[this.changes.length - 1]

        if (!last || !(last.direction === 'deletion' && last.start === positionDeletion && last.length === 0 && last.edition === ec.edition)) {
            this.changes.push({
                start     : positionDeletion,
                length    : 0,
                edition   : ec.edition,
                count     : ec.count,
                direction : 'deletion',
            })
        } else {
            last.count += ec.count
        }
    }

    pushInsertion(positionInsertion: number, length: number, edition: number): void {
        this.steps[this.steps.length - 1]++
        this.changes.push({
            start     : positionInsertion,
            length,
            edition,
            count     : 1,
            direction : 'insertion',
        })
    }

    popStep(): number {
        return this.steps.pop() ?? 0
    }

    popSpan(maxSteps: number): ChangeSpan {
        const last = this.changes[this.changes.length - 1]
        const remove = Math.min(maxSteps, last.count)
        let span: ChangeSpan

        if (last.count === remove) {
            span = this.changes.pop()!
        } else {
            last.count -= remove
            span = {...last, count: remove}
        }

        return span
    }

    setSavePoint(): void {
        for (const change of this.changes) {
            if (change.edition === changeModified) {
                change.edition = changeSaved
            }
        }
    }
}

/* ChangeLog ---------------------------------------------------------------- */

class ChangeLog {
    private changeStack = new ChangeStack()
    private insertEdition = new RunStyles()
    private deleteEdition = new EditionVector()

    clear(length: number): void {
        this.changeStack.clear()
        this.insertEdition.deleteAll()
        this.deleteEdition.deleteAll()
        this.insertSpace(0, length)
    }

    insertSpace(position: number, insertLength: number): void {
        this.insertEdition.insertSpace(position, insertLength)
        this.deleteEdition.insertSpace(position, insertLength)
    }

    deleteRange(position: number, deleteLength: number): void {
        this.insertEdition.deleteRange(position, deleteLength)

        const editions = this.deleteEdition.valueAt(position)

        if (editions && editions.length) {
            const saved = editions.map((edition) => ({...edition}))

            this.deleteEdition.deleteRange(position, deleteLength)
            this.deleteEdition.setValueAt(position, saved)
        } else {
            this.deleteEdition.deleteRange(position, deleteLength)
        }
    }

    insert(start: number, length: number, edition: number): void {
        this.insertEdition.fillRange(start, edition, length)
    }

    collapseRange(position: number, deleteLength: number): void {
        const positionMax = position + deleteLength
        let positionDeletion = position + 1

        while (positionDeletion <= positionMax) {
            const editions = this.deleteEdition.valueAt(positionDeletion)

            if (editions) {
                for (const ec of editions) {
                    this.pushDeletionAt(position, ec)
                }

                this.deleteEdition.setValueAt(positionDeletion, undefined)
            }

            positionDeletion = this.deleteEdition.positionNext(positionDeletion)
        }
    }

    pushDeletionAt(position: number, ec: EditionCount): void {
        this.deleteEdition.pushDeletionAt(position, ec)
    }

    insertFrontDeletionAt(position: number, ec: EditionCount): void {
        this.deleteEdition.insertFrontDeletionAt(position, ec)
    }

    saveRange(position: number, length: number): void {
        this.changeStack.addStep()

        let positionInsertion = position

        if (this.insertEdition.valueAt(positionInsertion) === 0) {
            positionInsertion = this.insertEdition.endRun(positionInsertion)
        }

        const positionMax = position + length
        while (positionInsertion < positionMax) {
            const positionEndInsertion = this.insertEdition.endRun(positionInsertion)

            this.changeStack.pushInsertion(
                positionInsertion,
                Math.min(positionEndInsertion, positionMax) - positionInsertion,
                this.insertEdition.valueAt(positionInsertion),
            )

            positionInsertion = this.insertEdition.endRun(positionEndInsertion)
        }

        let positionDeletion = position + 1

        while (positionDeletion <= positionMax) {
            const editions = this.deleteEdition.valueAt(positionDeletion)

            if (editions) {
                for (const ec of editions) {
                    this.changeStack.pushDeletion(positionDeletion, ec)
                }
            }

            positionDeletion = this.deleteEdition.positionNext(positionDeletion)
        }
    }

    popDeletion(position: number, deleteLength: number): void {
        // Just performed InsertSpace(position, deleteLength) so *this* element in
        // deleteEdition moved forward by deleteLength
        const editions = this.deleteEdition.extract(position + deleteLength)

        this.deleteEdition.setValueAt(position, editions)

        const current = this.deleteEdition.valueAt(position)

        if (!current) {
            throw new Error('ChangeLog::PopDeletion: no editions to pop')
        }

        editionSetPop(current)

        const inserts = this.changeStack.popStep()

        for (let index = 0; index < inserts;) {
            const span = this.changeStack.popSpan(inserts - index)

            if (span.direction === 'insertion') {
                this.insertEdition.fillRange(span.start, span.edition, span.length)
                index++
            } else {
                for (let pop = 0; pop < span.count; pop++) {
                    editionSetPop(current)
                }

                // Iterating backwards through the change stack, the reverse order of the
                // original deletion list, so insert at the front to restore that order.
                this.insertFrontDeletionAt(span.start, {edition: span.edition, count: span.count})
                index += span.count
            }
        }

        if (!current.length) {
            this.deleteEdition.setValueAt(position, undefined)
        }
    }

    saveHistoryForDelete(position: number, deleteLength: number): void {
        this.saveRange(position, deleteLength)
        this.collapseRange(position, deleteLength)
    }

    deleteRangeSavingHistory(position: number, deleteLength: number): void {
        this.saveHistoryForDelete(position, deleteLength)
        this.deleteRange(position, deleteLength)
    }

    setSavePoint(): void {
        this.changeStack.setSavePoint()

        const length = this.insertEdition.length()

        for (let startRun = 0; startRun < length;) {
            const endRun = this.insertEdition.endRun(startRun)

            if (this.insertEdition.valueAt(startRun) === changeModified) {
                this.insertEdition.fillRange(startRun, changeSaved, endRun - startRun)
            }

            startRun = endRun
        }

        let positionDeletion = 0

        for (;;) {
            const editions = this.deleteEdition.valueAt(positionDeletion)

            if (editions) {
                for (const ec of editions) {
                    if (ec.edition === changeModified) {
                        ec.edition = changeSaved
                    }
                }
            }

            positionDeletion = this.deleteEdition.positionNext(positionDeletion)

            if (positionDeletion > length) {
                break
            }
        }
    }

    length(): number {
        return this.insertEdition.length()
    }

    editionAt(position: number): number {
        return this.insertEdition.valueAt(position)
    }

    editionEndRun(position: number): number {
        return this.insertEdition.endRun(position)
    }

    editionDeletesAt(position: number): number {
        let editionSet = 0
        const editions = this.deleteEdition.valueAt(position)

        if (editions) {
            for (const ec of editions) {
                editionSet |= 1 << (ec.edition - 1)
            }
        }

        return editionSet
    }

    editionNextDelete(position: number): number {
        return this.deleteEdition.positionNext(position)
    }

    valueAtDeletion(position: number): EditionSet | undefined {
        return this.deleteEdition.valueAt(position)
    }
}

/* ChangeHistory ------------------------------------------------------------ */

class ChangeHistory {
    private changeLog = new ChangeLog()
    private changeLogReversions: ChangeLog | undefined

    constructor(length: number) {
        this.changeLog.clear(length)
    }

    insert(position: number, insertLength: number, beforeSave: boolean): void {
        this.changeLog.insertSpace(position, insertLength)

        this.changeLog.insert(position, insertLength, beforeSave ? changeSaved : changeModified)

        if (this.changeLogReversions) {
            this.changeLogReversions.insertSpace(position, insertLength)

            if (beforeSave) {
                this.changeLogReversions.popDeletion(position, insertLength)
            }
        }
    }

    deleteRange(position: number, deleteLength: number, reverting: boolean): void {
        this.changeLog.deleteRange(position, deleteLength)

        if (this.changeLogReversions) {
            this.changeLogReversions.deleteRangeSavingHistory(position, deleteLength)

            if (reverting) {
                this.changeLogReversions.pushDeletionAt(position, {edition: changeRevertedOriginal, count: 1})
            }
        }
    }

    deleteRangeSavingHistory(position: number, deleteLength: number, beforeSave: boolean, isDetached: boolean): void {
        this.changeLog.deleteRangeSavingHistory(position, deleteLength)
        this.changeLog.pushDeletionAt(position, {edition: beforeSave ? changeSaved : changeModified, count: 1})

        if (this.changeLogReversions) {
            if (isDetached) {
                this.changeLogReversions.saveHistoryForDelete(position, deleteLength)
            }

            this.changeLogReversions.deleteRange(position, deleteLength)
        }
    }

    startReversion(): void {
        if (!this.changeLogReversions) {
            this.changeLogReversions = new ChangeLog()
            this.changeLogReversions.clear(this.changeLog.length())
        }
    }

    endReversion(): void {
        this.changeLogReversions = undefined
    }

    setSavePoint(): void {
        this.changeLog.setSavePoint()
        this.endReversion()
    }

    undoDeleteStep(position: number, deleteLength: number, isDetached: boolean): void {
        this.changeLog.insertSpace(position, deleteLength)
        this.changeLog.popDeletion(position, deleteLength)

        if (this.changeLogReversions) {
            this.changeLogReversions.insertSpace(position, deleteLength)

            if (!isDetached) {
                this.changeLogReversions.insert(position, deleteLength, changeRevertedOriginal)
            }
        }
    }

    length(): number {
        return this.changeLog.length()
    }

    editionAt(position: number): number {
        const edition = this.changeLog.editionAt(position)

        if (this.changeLogReversions) {
            const editionReversion = this.changeLogReversions.editionAt(position)

            if (editionReversion) {
                return edition ? changeRevertedToChange : changeRevertedOriginal
            }
        }

        return edition
    }

    editionEndRun(position: number): number {
        if (this.changeLogReversions) {
            return Math.min(this.changeLog.editionEndRun(position), this.changeLogReversions.editionEndRun(position))
        }

        return this.changeLog.editionEndRun(position)
    }

    editionDeletesAt(position: number): number {
        let editionSet = this.changeLog.editionDeletesAt(position)

        if (this.changeLogReversions) {
            const editions = this.changeLogReversions.valueAtDeletion(position)

            if (editions && editions.length) {
                // If there is no saved or modified -> revertedToOrigin
                if (!(editionSet & (bitSaved | bitModified))) {
                    editionSet |= bitRevertedToOriginal
                } else {
                    editionSet |= bitRevertedToModified
                }
            }
        }

        return editionSet
    }

    editionNextDelete(position: number): number {
        if (this.changeLogReversions) {
            return Math.min(this.changeLog.editionNextDelete(position), this.changeLogReversions.editionNextDelete(position))
        }

        return this.changeLog.editionNextDelete(position)
    }
}

/* UndoHistory -------------------------------------------------------------- */

type UndoAction = {
    at         : 'insert' | 'remove'
    mayCoalesce: boolean
    position   : number
    length     : number
    // Scintilla keeps the affected text in its undo history scraps; insertions keep the
    // inserted text, deletions the deleted text.
    text       : string
}

class UndoHistory {
    private actions: UndoAction[] = []
    private currentAction = 0
    private savePoint = 0
    private detachPoint: number | undefined

    // Appends one action. Scintilla works out itself whether an action joins the current
    // undo group; here the group is decided by the caller (one VS Code change event).
    appendAction(at: 'insert' | 'remove', position: number, length: number, text: string, mayCoalesce: boolean): void {
        if (this.currentAction < this.savePoint) {
            this.savePoint = -1

            if (this.detachPoint === undefined) {
                this.detachPoint = this.currentAction
            }
        } else if (this.detachPoint !== undefined && this.detachPoint > this.currentAction) {
            this.detachPoint = this.currentAction
        }

        const startSequence = !mayCoalesce

        if (this.currentAction > 0 && startSequence) {
            this.actions[this.currentAction - 1].mayCoalesce = false
        }

        if (this.currentAction < this.actions.length) {
            this.actions.length = this.currentAction
        }

        this.actions.push({at, mayCoalesce, position, length, text})
        this.currentAction++
    }

    // EndUndoAction: closes the current undo group so a later action starts a new one
    closeGroup(): void {
        if (this.currentAction > 0) {
            this.actions[this.currentAction - 1].mayCoalesce = false
        }
    }

    deleteUndoHistory(): void {
        this.actions = []
        this.currentAction = 0
        this.savePoint = 0
        this.detachPoint = undefined
    }

    setSavePoint(): void {
        this.savePoint = this.currentAction
        this.detachPoint = undefined
    }

    isSavePoint(): boolean {
        return this.savePoint === this.currentAction
    }

    beforeSavePoint(): boolean {
        return this.savePoint < 0 || this.savePoint > this.currentAction
    }

    previousBeforeSavePoint(): boolean {
        return this.savePoint < 0 || this.savePoint >= this.currentAction
    }

    beforeReachableSavePoint(): boolean {
        return this.savePoint > 0 && this.savePoint > this.currentAction
    }

    afterSavePoint(): boolean {
        return this.savePoint >= 0 && this.savePoint <= this.currentAction
    }

    afterDetachPoint(): boolean {
        return this.detachPoint !== undefined && this.detachPoint < this.currentAction
    }

    afterOrAtDetachPoint(): boolean {
        return this.detachPoint !== undefined && this.detachPoint <= this.currentAction
    }

    canUndo(): boolean {
        return this.currentAction > 0 && this.actions.length !== 0
    }

    startUndo(): number {
        if (this.currentAction === 0) {
            return 0
        }

        let action = this.currentAction - 1

        while (action > 0 && !this.atStart(action)) {
            action--
        }

        return this.currentAction - action
    }

    getUndoStep(): UndoAction {
        return this.actions[this.currentAction - 1]
    }

    completedUndoStep(): void {
        this.currentAction--
    }

    canRedo(): boolean {
        return this.actions.length > this.currentAction
    }

    startRedo(): number {
        if (this.currentAction >= this.actions.length) {
            return 0
        }

        const maxAction = this.actions.length - 1
        let action = this.currentAction

        while (action <= maxAction && this.actions[action].mayCoalesce) {
            action++
        }

        action = Math.min(action, maxAction)

        return action - this.currentAction + 1
    }

    getRedoStep(): UndoAction {
        return this.actions[this.currentAction]
    }

    completedRedoStep(): void {
        this.currentAction++
    }

    private atStart(index: number): boolean {
        if (index === 0) {
            return true
        }

        return !this.actions[index - 1].mayCoalesce
    }
}

/* Document ----------------------------------------------------------------- */

export type ContentChange = {
    offset       : number
    deleteLength : number
    text         : string
}

const isHighSurrogate = (code: number) => code >= 0xD800 && code <= 0xDBFF
const isLowSurrogate = (code: number) => code >= 0xDC00 && code <= 0xDFFF

/**
 * A document's change history plus the shadow text and undo history that keep it in
 * step with the editor. Mirrors CellBuffer with change history enabled.
 */
export class ChangeHistoryDocument {
    private text: string
    private undoHistory = new UndoHistory()
    private changeHistory: ChangeHistory

    constructor(text: string) {
        this.text = text
        this.changeHistory = new ChangeHistory(text.length)
    }

    getText(): string {
        return this.text
    }

    /** Inserts `value` at `position` as one undo step of its own. */
    insert(position: number, value: string): void {
        if (!value) {
            return
        }

        this.applyActions([{at: 'insert', position, length: value.length, text: value}])
    }

    /** Deletes `length` characters at `position` as one undo step of its own. */
    delete(position: number, length: number): void {
        if (length <= 0) {
            return
        }

        this.applyActions([{at: 'remove', position, length}])
    }

    /** Applies one editor change event: all of its changes form a single undo step. */
    applyContentChanges(changes: ContentChange[]): void {
        const actions: { at: 'insert' | 'remove', position: number, length: number, text?: string }[] = []

        for (const change of changes) {
            // each change is a delete of rangeOffset/rangeLength followed by an insert
            if (change.deleteLength > 0) {
                actions.push({at: 'remove', position: change.offset, length: change.deleteLength})
            }

            if (change.text) {
                actions.push({at: 'insert', position: change.offset, length: change.text.length, text: change.text})
            }
        }

        this.applyActions(actions)
    }

    /** Scintilla's PerformUndoStep over a whole undo group. */
    undoGroup(): boolean {
        const steps = this.undoHistory.startUndo()

        if (!steps) {
            return false
        }

        for (let step = 0; step < steps; step++) {
            this.performUndoStep()
        }

        return true
    }

    /** Scintilla's PerformRedoStep over a whole redo group. */
    redoGroup(): boolean {
        const steps = this.undoHistory.startRedo()

        if (!steps) {
            return false
        }

        for (let step = 0; step < steps; step++) {
            this.performRedoStep()
        }

        return true
    }

    canUndo(): boolean {
        return this.undoHistory.canUndo()
    }

    canRedo(): boolean {
        return this.undoHistory.canRedo()
    }

    /**
     * Undoes whole groups until the shadow text is `target`: one editor undo may cover
     * several of our groups.
     *
     * The editor's undo grouping need not match ours, so the text may never be reached.
     * In that case the groups are redone, and the caller resyncs from the state before
     * the undo instead of unwinding the whole history (which would lose its marks).
     */
    undoUntil(target: string): void {
        let undone = 0

        while (this.text !== target && this.undoGroup()) {
            undone++
        }

        if (this.text !== target) {
            while (undone > 0 && this.redoGroup()) {
                undone--
            }
        }
    }

    /** Redo counterpart of `undoUntil`. */
    redoUntil(target: string): void {
        let redone = 0

        while (this.text !== target && this.redoGroup()) {
            redone++
        }

        if (this.text !== target) {
            while (redone > 0 && this.undoGroup()) {
                redone--
            }
        }
    }

    setSavePoint(): void {
        this.undoHistory.setSavePoint()
        this.changeHistory.setSavePoint()
    }

    /** SCI_EMPTYUNDOBUFFER + recreating the change history, as Notepad++ does. */
    clear(text: string = this.text): void {
        this.undoHistory.deleteUndoHistory()
        this.changeHistory = new ChangeHistory(text.length)
        this.text = text
    }

    /**
     * Brings the shadow back in line with the editor after an edit that could not be
     * replayed (or after undo/redo history was lost), as one forward edit.
     */
    resync(target: string): void {
        if (target === this.text) {
            return
        }

        let prefix = 0
        const maxPrefix = Math.min(this.text.length, target.length)

        while (prefix < maxPrefix && this.text[prefix] === target[prefix]) {
            prefix++
        }

        // do not split a surrogate pair, it would corrupt the text
        if (prefix > 0 && isHighSurrogate(this.text.charCodeAt(prefix - 1))) {
            prefix--
        }

        let suffix = 0
        const maxSuffix = Math.min(this.text.length - prefix, target.length - prefix)

        while (
            suffix < maxSuffix &&
            this.text[this.text.length - 1 - suffix] === target[target.length - 1 - suffix]
        ) {
            suffix++
        }

        if (suffix > 0 && isLowSurrogate(target.charCodeAt(target.length - suffix))) {
            suffix--
        }

        const position = prefix
        const deleteLength = this.text.length - prefix - suffix
        const insertText = target.slice(prefix, target.length - suffix)

        this.applyActions([
            ...(deleteLength > 0 ? [{at: 'remove' as const, position, length: deleteLength}] : []),
            ...(insertText ? [{at: 'insert' as const, position, length: insertText.length, text: insertText}] : []),
        ])
    }

    /** Test only: the edition and delete bits of every position, as the harness prints them. */
    debugState(): string {
        const entries: string[] = []

        for (let position = 0; position <= this.text.length; position++) {
            const edition = this.changeHistory.editionAt(position)
            const bits = this.changeHistory.editionDeletesAt(position)

            if (edition || bits) {
                entries.push(`${position}${edition}/${bits}`)
            }
        }

        const nexts: string[] = []

        for (let position = 0; position <= this.text.length;) {
            const next = this.changeHistory.editionNextDelete(position)

            nexts.push(`${next}`)

            if (next <= position) {
                break
            }

            position = next
        }

        return `W len=${this.text.length}:${entries.length ? ` ${entries.join(' ')}` : ''} next: ${nexts.join(' ')}`
    }

    /** Test only: all delete points, as the harness prints them. */
    debugDeletions(): string {
        const points: string[] = []

        for (let position = 0; position <= this.text.length;) {
            const bits = this.changeHistory.editionDeletesAt(position)

            if (bits) {
                points.push(`${position}:${bits}`)
            }

            const next = this.changeHistory.editionNextDelete(position)

            if (next <= position) {
                break
            }

            position = next
        }

        return points.join(' ')
    }

    /** Document::GetMark for every line: 0 = none, otherwise the highest edition bit. */
    lineStates(): number[] {
        const starts = this.lineStarts()
        const total = this.text.length
        const states = new Array<number>(starts.length).fill(0)

        // One pass over the insertion runs: a run marks every line it touches.
        let line = 0

        for (let position = 0; position < total;) {
            const edition = this.changeHistory.editionAt(position)
            let end = this.changeHistory.editionEndRun(position)

            // a zero length run only exists at the end of the text; this guards the loop
            if (end <= position) {
                end = total
            }

            // skip the lines that ended before this run starts
            while (line + 1 < starts.length && starts[line + 1] <= position) {
                line++
            }

            for (let touched = line; touched < starts.length && starts[touched] < end; touched++) {
                if (edition) {
                    states[touched] |= 1 << (edition - 1)
                }
            }

            position = end
        }

        // One pass over the deletion points in ascending order. A point belongs to the
        // line whose text range contains it; on a CRLF the LF itself belongs to no line,
        // as in Scintilla, so those deletion points are dropped.
        const lineEnds = starts.map((_start, index) => this.lineEnd(index, starts, total))

        line = 0

        for (let position = 0; position <= total;) {
            const bits = this.changeHistory.editionDeletesAt(position)

            if (bits) {
                while (line < starts.length && lineEnds[line] < position) {
                    line++
                }

                if (line < starts.length && starts[line] <= position) {
                    states[line] |= bits
                }
            }

            const next = this.changeHistory.editionNextDelete(position)

            if (next <= position) {
                break
            }

            position = next
        }

        for (let index = 0; index < states.length; index++) {
            states[index] = states[index] ? 32 - Math.clz32(states[index]) : 0
        }

        return states
    }

    private applyActions(pending: { at: 'insert' | 'remove', position: number, length: number, text?: string }[]): void {
        const length = this.text.length
        const actions = pending
            .map((action) => {
                const position = Math.max(0, Math.min(action.position, length))

                return action.at === 'remove'
                    ? {...action, position, length: Math.max(0, Math.min(action.length, length - position))}
                    : {...action, position}
            })
            .filter((action) => action.length > 0)

        // everything appended here belongs to one editor change event, i.e. one undo group
        for (const action of actions) {
            if (action.at === 'insert') {
                this.undoHistory.appendAction('insert', action.position, action.length, action.text ?? '', true)
                this.changeHistory.insert(action.position, action.length, this.undoHistory.beforeReachableSavePoint())
                this.text = this.text.slice(0, action.position) + (action.text ?? '') + this.text.slice(action.position)
            } else {
                this.undoHistory.appendAction(
                    'remove',
                    action.position,
                    action.length,
                    this.text.slice(action.position, action.position + action.length),
                    true,
                )
                this.changeHistory.deleteRangeSavingHistory(
                    action.position,
                    action.length,
                    this.undoHistory.beforeReachableSavePoint(),
                    this.undoHistory.afterOrAtDetachPoint(),
                )
                this.text = this.text.slice(0, action.position) + this.text.slice(action.position + action.length)
            }
        }

        this.undoHistory.closeGroup()
    }

    private performUndoStep(): void {
        const previousStep = this.undoHistory.getUndoStep()

        // acting on the previous action, that is currentAction-1
        if (this.undoHistory.previousBeforeSavePoint()) {
            this.changeHistory.startReversion()
        }

        if (previousStep.at === 'insert') {
            this.changeHistory.deleteRange(
                previousStep.position,
                previousStep.length,
                this.undoHistory.previousBeforeSavePoint() && !this.undoHistory.afterDetachPoint(),
            )
            this.text = this.text.slice(0, previousStep.position) + this.text.slice(previousStep.position + previousStep.length)
        } else {
            this.text = this.text.slice(0, previousStep.position) + previousStep.text + this.text.slice(previousStep.position)
            this.changeHistory.undoDeleteStep(previousStep.position, previousStep.length, this.undoHistory.afterDetachPoint())
        }

        this.undoHistory.completedUndoStep()
    }

    private performRedoStep(): void {
        const actionStep = this.undoHistory.getRedoStep()

        if (actionStep.at === 'insert') {
            this.text = this.text.slice(0, actionStep.position) + actionStep.text + this.text.slice(actionStep.position)
            this.changeHistory.insert(
                actionStep.position,
                actionStep.length,
                this.undoHistory.beforeSavePoint() && !this.undoHistory.afterOrAtDetachPoint(),
            )
        } else {
            this.changeHistory.deleteRangeSavingHistory(
                actionStep.position,
                actionStep.length,
                this.undoHistory.beforeReachableSavePoint(),
                this.undoHistory.afterOrAtDetachPoint(),
            )
            this.text = this.text.slice(0, actionStep.position) + this.text.slice(actionStep.position + actionStep.length)
        }

        if (this.undoHistory.afterSavePoint()) {
            this.changeHistory.endReversion()
        }

        this.undoHistory.completedRedoStep()
    }

    private lineStarts(): number[] {
        const starts = [0]

        for (let index = 0; index < this.text.length; index++) {
            const code = this.text.charCodeAt(index)

            if (code === 10) {
                starts.push(index + 1)
            } else if (code === 13 && this.text.charCodeAt(index + 1) !== 10) {
                starts.push(index + 1)
            }
        }

        return starts
    }

    private lineEnd(line: number, starts: number[], total: number): number {
        if (line >= starts.length - 1) {
            return total
        }

        const next = starts[line + 1]

        if (this.text.charCodeAt(next - 1) === 10) {
            return this.text.charCodeAt(next - 2) === 13 ? next - 2 : next - 1
        }

        return next - 1
    }
}

/**
 * Offset of a line/character pair in `text`, as VS Code reports positions. Change event
 * ranges refer to the document before the change, so this is used on the shadow text.
 */
export function offsetAt(text: string, line: number, character: number): number {
    let start = 0
    let current = 0

    while (current < line) {
        const newline = text.indexOf('\n', start)

        if (newline === -1) {
            return text.length
        }

        start = newline + 1
        current++
    }

    return Math.min(start + character, text.length)
}

export function create(text: string): ChangeHistoryDocument {
    return new ChangeHistoryDocument(text)
}
