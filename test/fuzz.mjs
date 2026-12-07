// Generates random change history scripts for the differential test, together with the
// text they produce so the test can also check the outcome independently.
//
// The generator keeps its own naive model of the text and of undo/redo groups; each
// script operation is one undo group, matching how the port groups one editor event.

const mulberry32 = (seed) => {
    let state = seed >>> 0

    return () => {
        state = (state + 0x6D2B79F5) >>> 0
        let t = state

        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const escape = (text) => text.replace(/[\n\r\t\\]/g, (character) => {
    switch (character) {
    case '\n': return '\\n'
    case '\r': return '\\r'
    case '\t': return '\\t'
    default: return '\\\\'
    }
})

const letters = 'abcdefghij'

export function generateScript(seed, operations = 60) {
    const random = mulberry32(seed)
    const pick = (list) => list[Math.floor(random() * list.length)]
    const int = (max) => Math.floor(random() * (max + 1))
    const word = () => {
        let value = ''

        for (let index = int(3); index >= 0; index--) {
            value += pick(letters.split(''))
        }

        return value
    }
    const lineBreak = () => (random() < 0.5 ? '\n' : '\r\n')

    let text = `${word()}${lineBreak()}${word()}${lineBreak()}${word()}`

    const lines = [`# fuzz seed ${seed}`, `I 0 ${escape(text)}`, 'M']
    const done = [{position: 0, deleted: '', insert: text}]
    const undone = []
    const trace = [text]

    const record = (group) => {
        done.push(group)
        undone.length = 0
    }

    const applyGroup = (group) => {
        text = text.slice(0, group.position) + group.insert + text.slice(group.position + group.deleted.length)
    }

    const revertGroup = (group) => {
        text = text.slice(0, group.position) + group.deleted + text.slice(group.position + group.insert.length)
    }

    for (let operation = 0; operation < operations; operation++) {
        const roll = random()

        if (roll < 0.34) {
            const position = int(text.length)
            const value = random() < 0.3 ? lineBreak() : word()
            const group = {position, deleted: '', insert: value}

            lines.push(`I ${position} ${escape(value)}`)
            applyGroup(group)
            record(group)
        } else if (roll < 0.6) {
            if (!text.length) {
                continue
            }

            const position = int(text.length - 1)
            const length = 1 + int(Math.min(4, text.length - position) - 1)
            const group = {position, deleted: text.slice(position, position + length), insert: ''}

            lines.push(`D ${position} ${length}`)
            applyGroup(group)
            record(group)
        } else if (roll < 0.72) {
            const position = int(text.length)
            const length = text.length ? int(Math.min(3, text.length - position)) : 0
            const value = random() < 0.3 ? lineBreak() : word()
            const group = {position, deleted: text.slice(position, position + length), insert: value}

            lines.push(`F ${position} ${length} ${escape(value)}`)
            applyGroup(group)
            record(group)
        } else if (roll < 0.84) {
            const groups = 1 + int(2)

            lines.push(`U ${groups}`)

            for (let count = 0; count < groups && done.length; count++) {
                const group = done.pop()

                revertGroup(group)
                undone.push(group)
            }
        } else if (roll < 0.92) {
            const groups = 1 + int(2)

            lines.push(`R ${groups}`)

            for (let count = 0; count < groups && undone.length; count++) {
                const group = undone.pop()

                applyGroup(group)
                done.push(group)
            }
        } else if (roll < 0.985) {
            lines.push('S')
        } else {
            lines.push('C')
            done.length = 0
            undone.length = 0
        }

        trace.push(text)

        if (random() < 0.25) {
            lines.push('M')
        }
    }

    lines.push('M', `T ${escape(text)}`)

    return {script: lines.join('\n') + '\n', text, trace}
}
