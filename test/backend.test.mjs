/**
 * Backend behaviour against real repositories.
 *
 * These tests build throwaway repositories in the system temp directory. They
 * cover the contract's promises rather than git's: pages that tile the history
 * exactly once, cursors that die when the repository moves, and errors that say
 * what actually happened.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createJsBackend } from '../lib/backend.js'
import { GitGraphError, ERROR_CODES } from '../lib/errors.js'

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' }

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-git-graph-'))
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'user.name', 'Test')
  return dir
}

/** Commit a file with the message as content, so history is deterministic. */
function commit(dir, message) {
  const file = `${message.replace(/[^a-z0-9]/gi, '_')}.txt`
  writeFileSync(path.join(dir, file), message)
  git(dir, 'add', file)
  git(dir, 'commit', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
}

test('a linear repository is one page when it fits', async () => {
  const dir = makeRepo()
  try {
    commit(dir, 'first')
    commit(dir, 'second')
    commit(dir, 'third')

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    const page = await backend.getGraphPage(handle.handleId, null, 50)

    assert.equal(page.total, 3)
    assert.equal(page.rows.length, 3)
    assert.equal(page.hasMore, false)
    assert.equal(page.nextCursor, null)
    assert.deepEqual(page.rows.map(row => row.subject.split('\n')[0]), ['third', 'second', 'first'])
    assert.equal(page.rows[0].refs.some(ref => ref.type === 'head' && ref.name === 'main'), true)
    assert.equal(page.laneCount, 1)
    assert.deepEqual(page.unresolvedParents, [])

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('pages tile the history exactly once, in order', async () => {
  const dir = makeRepo()
  try {
    const expected = []
    for (let index = 0; index < 7; index += 1) expected.push(commit(dir, `c${index}`))
    expected.reverse()

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)

    const seen = []
    let cursor = null
    let pages = 0
    do {
      const page = await backend.getGraphPage(handle.handleId, cursor, 2)
      seen.push(...page.rows.map(row => row.oid))
      cursor = page.nextCursor
      pages += 1
      // Every page but the last leaves an edge hanging into the next page.
      if (page.hasMore) assert.ok(page.openEdges.length >= 1, 'a page with a successor must report its open edge')
      assert.ok(pages < 10, 'pagination must terminate')
    } while (cursor !== null)

    assert.equal(pages, 4)
    assert.deepEqual(seen, expected)
    assert.equal(new Set(seen).size, expected.length, 'no commit appears twice')

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('a cursor dies when the repository moves', async () => {
  const dir = makeRepo()
  try {
    for (let index = 0; index < 4; index += 1) commit(dir, `c${index}`)

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    const first = await backend.getGraphPage(handle.handleId, null, 2)
    assert.notEqual(first.nextCursor, null)

    commit(dir, 'moved')

    await assert.rejects(
      () => backend.getGraphPage(handle.handleId, first.nextCursor, 2),
      error => error instanceof GitGraphError && error.code === ERROR_CODES.CURSOR_STALE && error.recoverable,
    )

    // Starting over is always allowed and reflects the new history.
    const fresh = await backend.getGraphPage(handle.handleId, null, 2)
    assert.equal(fresh.total, 5)

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('an empty repository is a graph of nothing, not an error', async () => {
  const dir = makeRepo()
  try {
    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    const page = await backend.getGraphPage(handle.handleId, null, 10)

    assert.equal(page.total, 0)
    assert.deepEqual(page.rows, [])
    assert.equal(page.hasMore, false)
    assert.equal(page.nextCursor, null)

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('a merge is reported with its second parent in another lane', async () => {
  const dir = makeRepo()
  try {
    commit(dir, 'base')
    git(dir, 'checkout', '-b', 'feature')
    commit(dir, 'feature-work')
    git(dir, 'checkout', 'main')
    commit(dir, 'main-work')
    git(dir, 'merge', '--no-ff', '-m', 'merge-feature', 'feature')

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    const page = await backend.getGraphPage(handle.handleId, null, 50)

    const mergeRow = page.rows.find(row => row.isMerge)
    assert.ok(mergeRow !== undefined, 'the merge commit must be visible')
    assert.equal(mergeRow.parents.length, 2)

    const merges = page.edges.filter(edge => edge.type === 'merge')
    assert.ok(merges.length >= 1)
    assert.notEqual(merges[0].toLane, merges[0].fromLane)

    // Both branches' commits are in the page: nothing was dropped by layout.
    const subjects = page.rows.map(row => row.subject)
    assert.ok(subjects.includes('feature-work'))
    assert.ok(subjects.includes('main-work'))

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('a directory that is not a repository says so', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-git-graph-plain-'))
  try {
    const backend = createJsBackend()
    await assert.rejects(
      () => backend.openRepository(dir),
      error => error instanceof GitGraphError && error.code === ERROR_CODES.NOT_A_REPOSITORY,
    )
  } finally {
    cleanup(dir)
  }
})

test('the signature changes when a commit is added', async () => {
  const dir = makeRepo()
  try {
    commit(dir, 'one')

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    const before = await backend.getSignature(handle.handleId)

    commit(dir, 'two')
    const after = await backend.getSignature(handle.handleId)

    assert.notEqual(before.value, after.value)
    assert.equal(after.changed, true)

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('commit details describe one commit', async () => {
  const dir = makeRepo()
  try {
    const oid = commit(dir, 'detail-me')

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    const details = await backend.getCommitDetails(handle.handleId, oid)

    assert.equal(details.oid, oid)
    assert.equal(details.short, oid.slice(0, 7))
    assert.match(details.message, /detail-me/)
    assert.deepEqual(details.parents, [])
    assert.ok(Array.isArray(details.files))

    await backend.closeRepository(handle.handleId)
  } finally {
    cleanup(dir)
  }
})

test('a closed session rejects its cursors', async () => {
  const dir = makeRepo()
  try {
    commit(dir, 'only')

    const backend = createJsBackend()
    const handle = await backend.openRepository(dir)
    await backend.closeRepository(handle.handleId)

    await assert.rejects(
      () => backend.getGraphPage(handle.handleId, null, 10),
      error => error instanceof GitGraphError && error.code === ERROR_CODES.REPO_UNAVAILABLE,
    )
  } finally {
    cleanup(dir)
  }
})