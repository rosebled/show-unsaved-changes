// Differential test: the TypeScript port must produce exactly what Scintilla's change
// history produces for the same script of edits, undo/redo and save points.
//
// The reference is a clang++ harness (test/cpp/harness.cpp) driving Scintilla's own
// CellBuffer with change history enabled; it is built from the pinned Scintilla release
// by test/cpp/build-harness.sh.
import {execFileSync, spawnSync} from 'node:child_process'
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {generateScript} from './fuzz.mjs'
import {runScript} from './driver.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const harness = path.join(here, 'cpp', 'harness')

if (!existsSync(harness)) {
    const build = spawnSync('bash', [path.join(here, 'cpp', 'build-harness.sh')], {stdio: 'inherit'})

    if (build.status !== 0) {
        throw new Error('could not build the Scintilla harness')
    }
}

const temp = mkdtempSync(path.join(tmpdir(), 'change-history-'))
process.on('exit', () => rmSync(temp, {recursive: true, force: true}))

const compare = (name, script) => {
    const scriptPath = path.join(temp, `${name}.script`)

    writeFileSync(scriptPath, script)

    const expected = execFileSync(harness, [scriptPath], {encoding: 'utf8'})
    const actual = runScript(script)

    assert.equal(actual, expected, `${name} diverged from Scintilla`)
}

const scenarios = readdirSync(path.join(here, 'scenarios')).filter((file) => file.endsWith('.script')).sort()

for (const scenario of scenarios) {
    test(`scenario ${scenario}`, () => {
        compare(scenario, readFileSync(path.join(here, 'scenarios', scenario), 'utf8'))
    })
}

test('random sequences match Scintilla', () => {
    for (let seed = 1; seed <= 500; seed++) {
        const {script, text} = generateScript(seed)

        compare(`fuzz-${seed}`, script)

        // the generator's own model must agree too, otherwise the comparison is vacuous
        const lastText = runScript(script).split('\n').filter((line) => line.startsWith('T ')).pop()

        assert.equal(lastText, `T ${escapeFor(text)}`, `fuzz-${seed} text`)

        // keep the per-test output small: any failure above identifies the seed
        assert.ok(script.length > 0)
    }
})

function escapeFor(text) {
    return text.replace(/[\n\r\t\\]/g, (character) => {
        switch (character) {
        case '\n': return '\\n'
        case '\r': return '\\r'
        case '\t': return '\\t'
        default: return '\\\\'
        }
    })
}
