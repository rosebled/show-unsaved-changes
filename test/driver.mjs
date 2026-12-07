// Runs a change history script through the TypeScript port and prints the same output
// format as test/cpp/harness.cpp, so the two can be compared line by line.
import {readFileSync} from 'node:fs'
import {ChangeHistoryDocument} from '../src/libs/changeHistory.ts'

const unescape = (text) => text.replace(/\\(.)/g, (_match, character) => {
    switch (character) {
    case 'n': return '\n'
    case 'r': return '\r'
    case 't': return '\t'
    case '\\': return '\\'
    default: return character
    }
})

const escape = (text) => text.replace(/[\n\r\t\\]/g, (character) => {
    switch (character) {
    case '\n': return '\\n'
    case '\r': return '\\r'
    case '\t': return '\\t'
    default: return '\\\\'
    }
})

export function runScript(script) {
    const history = new ChangeHistoryDocument('')
    const output = []

    for (const raw of script.split('\n')) {
        const comment = raw.indexOf('#')
        const line = comment === -1 ? raw : raw.slice(0, comment)

        if (!line) {
            continue
        }

        const operation = line[0]
        let index = 1

        const readInt = () => {
            while (line[index] === ' ') {
                index++
            }

            const begin = index

            if (line[index] === '-' || line[index] === '+') {
                index++
            }

            while (line[index] >= '0' && line[index] <= '9') {
                index++
            }

            return index === begin ? undefined : Number.parseInt(line.slice(begin, index), 10)
        }

        const readText = () => {
            if (line[index] === ' ') {
                index++
            }

            return unescape(line.slice(index))
        }

        switch (operation) {
        case 'I': {
            const position = readInt()
            if (position === undefined) break
            const text = readText()
            if (text) history.insert(position, text)
            break
        }
        case 'D': {
            const position = readInt()
            const length = readInt()
            if (position === undefined || length === undefined) break
            history.delete(position, length)
            break
        }
        case 'F': {
            const position = readInt()
            const length = readInt()
            if (position === undefined || length === undefined) break
            const text = readText()
            history.applyContentChanges([{offset: position, deleteLength: length, text}])
            break
        }
        case 'U': {
            const groups = readInt() ?? 1
            for (let group = 0; group < groups; group++) {
                if (!history.undoGroup()) break
            }
            break
        }
        case 'R': {
            const groups = readInt() ?? 1
            for (let group = 0; group < groups; group++) {
                if (!history.redoGroup()) break
            }
            break
        }
        case 'S':
            history.setSavePoint()
            break
        case 'C':
            history.clear(history.getText())
            break
        case 'M':
            output.push(`M ${history.lineStates().join('')}`)
            break
        case 'W':
            output.push(history.debugState())
            break
        case 'X':
            output.push(history.debugDeletions() ? `X ${history.debugDeletions()}` : 'X')
            break
        case 'T':
            output.push(`T ${escape(history.getText())}`)
            break
        default:
            break
        }
    }

    return output.join('\n') + (output.length ? '\n' : '')
}

if (process.argv[1]?.endsWith('driver.mjs')) {
    const file = process.argv[2]
    process.stdout.write(runScript(file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8')))
}
