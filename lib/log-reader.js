/**
 * Read commit history into plain records.
 *
 * One `git log` call produces the whole ordered list; layout and paging then
 * work on that list in memory. This is the 0.1.0 trade-off: the read is O(n)
 * once per snapshot, and every page afterwards is O(page size). A streaming
 * backend (the planned Rust kernel) can replace this module without touching
 * the contract, because the contract only promises pages, not how they are
 * produced.
 *
 * Ordering is `--topo-order`: a parent never appears before its child, which is
 * exactly what the lane layout needs. It is not the same as `--date-order`, and
 * the difference is deliberate — date order can put a parent above its child and
 * break continuity across pages.
 */

import { GitGraphError, ERROR_CODES } from './errors.js'
import { runGit } from './git-runner.js'

/** Field and record separators. Chosen because they cannot appear in a ref name. */
const FS = '\u001f'
const NUL = '\u0000'

/** `git log` format: oid, parents, author, email, unix time, decorations, subject. */
const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%D', '%s'].join('%x1f')

/** Turn `%D` decorations ("HEAD -> main, origin/main, tag: v1") into typed refs. */
export function parseRefs(decorations) {
  const text = (decorations ?? '').trim()
  if (text === '') return []
  const refs = []
  for (const raw of text.split(',')) {
    const entry = raw.trim()
    if (entry === '') continue
    if (entry.startsWith('HEAD -> ')) {
      refs.push({ type: 'head', name: entry.slice('HEAD -> '.length) })
    } else if (entry === 'HEAD') {
      refs.push({ type: 'head', name: 'HEAD', detached: true })
    } else if (entry.startsWith('tag: ')) {
      refs.push({ type: 'tag', name: entry.slice('tag: '.length) })
    } else {
      refs.push({ type: 'ref', name: entry })
    }
  }
  return refs
}

/** Split one record into a commit, tolerating a missing trailing field. */
function toCommit(record) {
  const fields = record.split(FS)
  if (fields.length < 7) return null
  const [oid, parents, author, email, time, decorations, subject] = fields
  if (oid === undefined || oid === '') return null
  return {
    oid,
    parents: parents === '' ? [] : parents.split(' ').filter(parent => parent !== ''),
    author: author ?? '',
    email: email ?? '',
    time: Number(time ?? 0) || 0,
    refs: parseRefs(decorations),
    subject: subject ?? '',
  }
}

/**
 * Read the ordered commit list for a repository snapshot.
 *
 * @param {object} runner
 * @param {string} root
 * @param {{maxCommits?: number, headDetached?: boolean}} [options]
 * @returns {Promise<{commits: Array<object>, truncated: boolean}>}
 */
export async function readCommits(runner, root, options = {}) {
  const maxCommits = options.maxCommits ?? 200_000
  const args = ['log', '--no-color', '--topo-order', '-z', `--pretty=format:${LOG_FORMAT}`, '--all']

  // `--all` covers every ref, but a detached HEAD is not a ref: name it so the
  // commit the user is standing on is in the graph.
  if (options.headDetached === true) args.push('HEAD')

  // One extra lets us tell "exactly maxCommits" from "there was more".
  args.push(`--max-count=${maxCommits + 1}`)

  const result = await runGit(runner, root, args)

  if (result.timedOut) {
    throw new GitGraphError(ERROR_CODES.TIMEOUT, 'reading history took too long', { phase: 'log' })
  }
  if (result.exitCode !== 0) {
    const stderr = (result.stderr ?? '').trim()
    // An unborn branch is a valid empty repository, not an error.
    if (/does not have any commits yet|bad revision|unknown revision/i.test(stderr)) {
      return { commits: [], truncated: false }
    }
    throw new GitGraphError(ERROR_CODES.GIT_FAILED, stderr.split('\n')[0] || 'git log failed')
  }

  const commits = []
  for (const record of result.stdout.split(NUL)) {
    if (record === '') continue
    const commit = toCommit(record)
    if (commit !== null) commits.push(commit)
  }

  const truncated = commits.length > maxCommits
  if (truncated) commits.length = maxCommits
  return { commits, truncated }
}