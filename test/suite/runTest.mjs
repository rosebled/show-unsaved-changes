// Integration tests in a real VS Code extension host (@vscode/test-electron).
//
// Prepares a temporary workspace: one plain file (outside any git repository) and one
// git repository with a committed file, then runs test/suite/extension.test.cjs inside
// VS Code with the extension under test loaded.
import {runTests} from '@vscode/test-electron'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

// editors and terminals that are themselves Electron apps export this, which makes the
// downloaded VS Code binary run as plain node instead of as the editor
delete process.env.ELECTRON_RUN_AS_NODE

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')

const plainText = 'one\ntwo\nthree\n'

const twentyLines = (count) => `${Array.from({length: count}, (_value, index) => `line ${index + 1}`).join('\n')}\n`

function prepareWorkspace() {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'suc-workspace-'))

    fs.writeFileSync(path.join(workspace, 'plain.txt'), plainText)
    fs.writeFileSync(path.join(workspace, 'external.txt'), plainText)
    fs.writeFileSync(path.join(workspace, 'closed.txt'), plainText)
    fs.writeFileSync(path.join(workspace, 'navigation.txt'), 'one\ntwo\nthree\nfour\n')
    fs.writeFileSync(path.join(workspace, 'reload.txt'), twentyLines(20))
    fs.writeFileSync(path.join(workspace, 'format.txt'), plainText)

    const repo = path.join(workspace, 'repo')

    fs.mkdirSync(repo)
    fs.writeFileSync(path.join(repo, 'tracked.txt'), plainText)

    const git = (...args) => execFileSync('git', args, {cwd: repo, stdio: 'ignore'})

    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    git('add', 'tracked.txt')
    git('commit', '-q', '-m', 'initial')

    return workspace
}

async function main() {
    if (!fs.existsSync(path.join(root, 'out', 'main.js'))) {
        throw new Error('out/main.js is missing, run "npm run esbuild" first')
    }

    const workspace = prepareWorkspace()

    try {
        await runTests({
            // the minimum version the extension supports; newer builds keep file models
            // open after their last editor closes, so close events never fire there
            version            : process.env.SUC_VSCODE_VERSION ?? '1.110.0',
            extensionDevelopmentPath : root,
            extensionTestsPath : path.join(here, 'suite.cjs'),
            extensionTestsEnv  : {SUC_TEST_FILTER: process.env.SUC_TEST_FILTER},
            launchArgs         : [
                // a bare workspace path first would be taken as the app path by Electron
                `--folder-uri=${encodeURI(`file://${workspace}`)}`,
                '--disable-extensions',
                '--disable-workspace-trust',
                '--skip-welcome',
                '--skip-release-notes',
            ],
        })
    } catch (error) {
        console.error('integration tests failed')
        console.error(error)

        process.exit(1)
    }
}

await main()
