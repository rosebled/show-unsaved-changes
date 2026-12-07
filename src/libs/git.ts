import path from 'node:path'
import {execa} from 'execa'
import * as vscode from 'vscode'
import * as utils from './utils'

/* Git ---------------------------------------------------------------------- */
// Files that exist in HEAD are left to the editor's native git gutter, which already
// shows their unsaved changes. Everything else (untracked, staged-new, gitignored,
// non-repo, untitled, vscode-userdata) gets this extension's change history marks.

const trackedCache = new Map<string, boolean>()

async function checkTrackedByNativeGit(fsPath: string): Promise<boolean> {
    // run git from the file's dir so it walks up to the enclosing repo;
    // the extension host cwd is not guaranteed to be inside the repo
    const cwd = path.dirname(fsPath)
    const {exitCode} = await execa(utils.settings.gitPath, ['check-ignore', '-q', fsPath], {reject: false, cwd})

    // ignored (0) or not a repo (128) → nothing native to track against
    if (exitCode !== 1) {
        return false
    }

    // native git can only diff files that exist in HEAD (tracked);
    // staged-new and untracked files have no HEAD blob → we handle
    const {stdout} = await execa(utils.settings.gitPath, ['ls-tree', 'HEAD', '--', fsPath], {reject: false, cwd})

    return stdout.trim() !== ''
}

export async function isTrackedByNativeGit(fsPath: string): Promise<boolean> {
    const cached = trackedCache.get(fsPath)

    if (cached !== undefined) {
        return cached
    }

    const tracked = await checkTrackedByNativeGit(fsPath)

    trackedCache.set(fsPath, tracked)

    return tracked
}

/** Forgets the cached answer, so it is looked up again (e.g. after a save). */
export function forget(fsPath: string): void {
    trackedCache.delete(fsPath)
}

/** Forgets every cached answer (e.g. after the git path changed). */
export function clearCache(): void {
    trackedCache.clear()
}

export async function isTracked(uri: vscode.Uri): Promise<boolean> {
    if (uri.scheme !== 'file') {
        return false
    }

    try {
        return await isTrackedByNativeGit(uri.fsPath)
    } catch {
        // git unavailable → nothing native to track against
        return false
    }
}
