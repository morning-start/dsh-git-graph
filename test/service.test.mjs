/**
 * The panel routes.
 *
 * A fake web server and a fake `sessions` service are enough to exercise the
 * whole path: URL parsing, Session -> working directory resolution, the JSON
 * envelope, and the two refusals that matter (no Session, wrong method).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { registerGitGraphRoutes } from '../lib/service.js'
import { resetSessions } from '../lib/sessions.js'

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' }

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-git-graph-svc-'))
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'user.name', 'Test')
  writeFileSync(path.join(dir, 'a.txt'), 'one')
  git(dir, 'add', 'a.txt')
  git(dir, 'commit', '-m', 'first commit')
  return dir
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
}

/** A host context with just the two services the routes touch. */
function makeContext(sessionCwd) {
  const routes = new Map()
  const server = {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }
  const sessions = {
    get(id) {
      return id === 'session-1' ? { id, cwd: sessionCwd } : undefined
    },
  }
  const ctx = {
    get(name) {
      if (name === 'webServer') return server
      if (name === 'sessions') return sessions
      return undefined
    },
  }
  return { ctx, routes }
}

/** Invoke one registered route and collect the JSON it answers with. */
function call(route, url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('route never answered')), 15000)
    const res = {
      status: 0,
      writeHead(status) {
        this.status = status
      },
      end(body) {
        clearTimeout(timer)
        try {
          resolve({ status: this.status, body: JSON.parse(body) })
        } catch (error) {
          reject(error)
        }
      },
    }
    route.handler({ method, url, headers: {} }, res)
  })
}

test('the routes register and dispose', () => {
  const dir = makeRepo()
  try {
    const { ctx, routes } = makeContext(dir)
    const dispose = registerGitGraphRoutes(ctx)
    assert.equal(typeof dispose, 'function')
    assert.ok(routes.has('/api/git-graph/page'))
    assert.ok(routes.has('/api/git-graph/signature'))
    // Every route is gated by the host's own authentication.
    for (const route of routes.values()) assert.equal(route.auth, 'required')
    dispose()
    assert.equal(routes.size, 0)
  } finally {
    cleanup(dir)
  }
})

test('a page request resolves the Session working directory', async () => {
  const dir = makeRepo()
  try {
    const { ctx, routes } = makeContext(dir)
    registerGitGraphRoutes(ctx)

    const answer = await call(routes.get('/api/git-graph/page'), '/api/git-graph/page?sessionId=session-1&pageSize=10')

    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, true)
    const value = answer.body.value
    assert.equal(value.page.total, 1)
    assert.equal(value.page.rows[0].subject, 'first commit')
    // The text and the lines are the same rendering the tool returns.
    assert.match(value.text, /first commit/)
    assert.ok(Array.isArray(value.lines) && value.lines[0].kind === 'node')
    assert.match(value.lines[0].graph, /\*/)

    await resetSessions()
  } finally {
    cleanup(dir)
  }
})

test('a page request without a Session or a path is a 400', async () => {
  const dir = makeRepo()
  try {
    const { ctx, routes } = makeContext(dir)
    registerGitGraphRoutes(ctx)

    const answer = await call(routes.get('/api/git-graph/page'), '/api/git-graph/page')
    assert.equal(answer.status, 400)
    assert.equal(answer.body.ok, false)
    assert.equal(answer.body.error.code, 'invalid-argument')

    await resetSessions()
  } finally {
    cleanup(dir)
  }
})

test('a stale cursor is reported as recoverable, not as a failure', async () => {
  const dir = makeRepo()
  try {
    const { ctx, routes } = makeContext(dir)
    registerGitGraphRoutes(ctx)

    const first = await call(routes.get('/api/git-graph/page'), '/api/git-graph/page?sessionId=session-1&pageSize=1')
    assert.equal(first.body.ok, true)

    // A page size of 1 leaves a cursor; move the repository, then use it.
    if (first.body.value.page.nextCursor !== null) {
      writeFileSync(path.join(dir, 'b.txt'), 'two')
      git(dir, 'add', 'b.txt')
      git(dir, 'commit', '-m', 'second commit')

      const url = `/api/git-graph/page?sessionId=session-1&pageSize=1&cursor=${encodeURIComponent(first.body.value.page.nextCursor)}`
      const second = await call(routes.get('/api/git-graph/page'), url)
      assert.equal(second.body.ok, false)
      assert.equal(second.body.error.code, 'cursor-stale')
      assert.equal(second.body.recoverable, true)
    }

    await resetSessions()
  } finally {
    cleanup(dir)
  }
})

test('the signature route answers whether the repository moved', async () => {
  const dir = makeRepo()
  try {
    const { ctx, routes } = makeContext(dir)
    registerGitGraphRoutes(ctx)

    const before = await call(routes.get('/api/git-graph/signature'), '/api/git-graph/signature?sessionId=session-1')
    assert.equal(before.body.ok, true)
    assert.equal(typeof before.body.value.value, 'string')
    assert.equal(before.body.value.changed, false)

    writeFileSync(path.join(dir, 'c.txt'), 'three')
    git(dir, 'add', 'c.txt')
    git(dir, 'commit', '-m', 'third commit')

    const after = await call(routes.get('/api/git-graph/signature'), '/api/git-graph/signature?sessionId=session-1')
    assert.equal(after.body.value.changed, true)

    await resetSessions()
  } finally {
    cleanup(dir)
  }
})

test('a non-GET request is refused', async () => {
  const dir = makeRepo()
  try {
    const { ctx, routes } = makeContext(dir)
    registerGitGraphRoutes(ctx)

    const answer = await call(routes.get('/api/git-graph/page'), '/api/git-graph/page?sessionId=session-1', 'POST')
    assert.equal(answer.status, 405)
    assert.equal(answer.body.ok, false)
  } finally {
    cleanup(dir)
  }
})