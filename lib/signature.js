/**
 * Repository signature: a cheap "has anything changed?" digest.
 *
 * This is what makes refresh possible without re-reading history. The UI polls
 * it; when the value moves, pages built on the old value are invalid and a new
 * snapshot (and a new layout epoch) is created.
 *
 * The signature is deliberately *not* a hash of the whole repository: it covers
 * what can change the graph — HEAD, every ref, and the stash — and nothing else.
 * Two different repositories can share a signature; that is fine, because the
 * signature is only ever compared against the same repository's previous value.
 */

import { createHash } from 'node:crypto'
import { runGit } from './git-runner.js'

/** Build a stable, short digest out of the parts. */
function digest(parts) {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part).update('\u0000')
  return hash.digest('hex').slice(0, 16)
}

/**
 * Compute the current signature.
 *
 * Never throws for an empty repository: an unborn HEAD is a valid state with its
 * own signature, and the graph of "no commits" must still be renderable.
 *
 * @param {object} runner
 * @param {string} root
 * @returns {Promise<{value: string, headOid: string|null, refsDigest: string, stashDigest: string, refCount: number, computedAt: number}>}
 */
export async function computeSignature(runner, root) {
  const head = await runGit(runner, root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  const headOid = head.exitCode === 0 ? head.stdout.trim() || null : null

  // One line per ref: name and object id. Sorted by git, so the digest is stable.
  const refs = await runGit(runner, root, ['for-each-ref', '--format=%(refname)%00%(objectname)'])
  const refLines = refs.exitCode === 0 ? refs.stdout.split('\n').filter(line => line !== '') : []
  const refsDigest = digest(refLines)

  // The stash is not a ref in the ordinary sense, but it draws a line in the graph.
  const stash = await runGit(runner, root, ['stash', 'list', '--format=%H'])
  const stashLines = stash.exitCode === 0 ? stash.stdout.split('\n').filter(line => line !== '') : []
  const stashDigest = digest(stashLines)

  return {
    value: digest([headOid ?? '-', refsDigest, stashDigest]),
    headOid,
    refsDigest,
    stashDigest,
    refCount: refLines.length,
    computedAt: Date.now(),
  }
}