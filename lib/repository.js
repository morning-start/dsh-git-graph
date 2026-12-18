/**
 * Repository discovery: turn a user-supplied path into a repository root we can
 * safely pin `git` to.
 *
 * Deliberate choices:
 *
 * - We resolve the **toplevel**, not the directory the user typed. Asking for a
 *   file deep inside a work tree should still produce a graph of the whole
 *   repository, and pinning every later call to the toplevel keeps relative
 *   paths meaningful.
 * - We accept bare repositories: a graph is a read of the object database, which
 *   never needed a work tree.
 * - We never trust the path's spelling. Everything after this module uses the
 *   resolved root.
 */

import { stat } from 'node:fs/promises'
import path from 'node:path'
import { GitGraphError, ERROR_CODES } from './errors.js'
import { runGit } from './git-runner.js'

/** Strip a trailing `.git` so a bare repo reports a readable name. */
function repoName(root, isBare) {
  const base = path.basename(root)
  if (isBare && base.toLowerCase().endsWith('.git')) return base.slice(0, -4)
  return base
}

/** Map a failed git call into the error model. */
function classify(result, root) {
  if (result.timedOut) {
    throw new GitGraphError(ERROR_CODES.TIMEOUT, 'git did not answer in time', { phase: 'resolve' })
  }
  const stderr = (result.stderr ?? '').trim()
  if (/not a git repository/i.test(stderr)) {
    throw new GitGraphError(ERROR_CODES.NOT_A_REPOSITORY, `${path.basename(root)} is not a git repository`)
  }
  if (/permission denied|access is denied/i.test(stderr)) {
    throw new GitGraphError(ERROR_CODES.PERMISSION_DENIED, 'the repository could not be read with the current permissions')
  }
  throw new GitGraphError(ERROR_CODES.GIT_FAILED, stderr.split('\n')[0] || 'git failed while opening the repository')
}

/**
 * Resolve a path to a repository.
 *
 * @param {object} runner - from createRunner().
 * @param {string} inputPath - absolute or relative; relative is resolved by the caller.
 * @returns {Promise<{root: string, name: string, isBare: boolean}>}
 */
export async function resolveRepository(runner, inputPath) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new GitGraphError(ERROR_CODES.INVALID_ARGUMENT, 'a repository path is required')
  }
  const absolute = path.resolve(inputPath)

  let info
  try {
    info = await stat(absolute)
  } catch {
    throw new GitGraphError(ERROR_CODES.REPO_UNAVAILABLE, `${path.basename(absolute)} does not exist`)
  }
  if (!info.isDirectory()) {
    throw new GitGraphError(ERROR_CODES.NOT_A_REPOSITORY, `${path.basename(absolute)} is not a directory`)
  }

  const toplevel = await runGit(runner, absolute, ['rev-parse', '--show-toplevel'])
  if (toplevel.exitCode === 0) {
    const root = toplevel.stdout.trim()
    if (root !== '') return { root, name: repoName(root, false), isBare: false }
  }

  // Not inside a work tree: a bare repository, or nothing at all.
  const bare = await runGit(runner, absolute, ['rev-parse', '--is-bare-repository', '--absolute-git-dir'])
  if (bare.exitCode === 0) {
    const [isBareRaw] = bare.stdout.trim().split('\n')
    if (isBareRaw === 'true') {
      return { root: absolute, name: repoName(absolute, true), isBare: true }
    }
  }

  classify(toplevel, absolute)
  throw new GitGraphError(ERROR_CODES.NOT_A_REPOSITORY, `${path.basename(absolute)} is not a git repository`)
}

/** The current branch name, or `null` for a detached HEAD / unborn branch. */
export async function readHeadBranch(runner, root) {
  const symbolic = await runGit(runner, root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (symbolic.exitCode === 0) {
    const name = symbolic.stdout.trim()
    return name === '' ? null : name
  }
  return null
}