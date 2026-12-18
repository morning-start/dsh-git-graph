/**
 * Host half of the panel: two read-only HTTP routes over the same backend the
 * tool uses.
 *
 * Why routes and not RPC: the browser half already speaks HTTP to the host, and
 * a route keeps the panel from depending on any remote-protocol version. The
 * route is registered with `auth: 'required'`, so the host's own session gate
 * decides who may read a repository — the panel never sees a token.
 *
 * Nothing here mutates a repository. Both routes are GET and idempotent: a page
 * request either returns a page or explains why it cannot.
 */

import { GitGraphError, ERROR_CODES } from './errors.js'
import { backend, sessionForPath } from './sessions.js'
import { renderPageLines, renderPageText } from './render.js'

/** Send a JSON body with the right headers. */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** Turn any thrown value into the error envelope the panel understands. */
function failure(error) {
  if (error instanceof GitGraphError) {
    return { ok: false, error: error.toJSON(), recoverable: error.recoverable }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code: ERROR_CODES.GIT_FAILED, message }, recoverable: false }
}

/**
 * The repository a request is about.
 *
 * A panel asks about the Session it is showing, so `sessionId` is the normal
 * input and the host resolves the working directory. `path` exists for the
 * tool-shaped caller (and for a panel that lets the user browse elsewhere).
 */
function resolveTarget(ctx, url) {
  const path = url.searchParams.get('path')
  if (path !== null && path.trim() !== '') return path.trim()

  const sessionId = url.searchParams.get('sessionId')
  if (sessionId === null || sessionId === '') {
    throw new GitGraphError(ERROR_CODES.INVALID_ARGUMENT, 'a sessionId or a path is required')
  }

  const sessions = ctx.get?.('sessions')
  if (sessions === undefined || typeof sessions.get !== 'function') {
    throw new GitGraphError(ERROR_CODES.REPO_UNAVAILABLE, 'no Session is available on this host')
  }

  let session
  try {
    session = sessions.get(sessionId)
  } catch {
    session = undefined
  }
  if (session == null) {
    throw new GitGraphError(ERROR_CODES.REPO_UNAVAILABLE, 'this Session is not running any more')
  }

  const cwd = session.cwd ?? session.header?.cwd
  if (typeof cwd !== 'string' || cwd === '') {
    throw new GitGraphError(ERROR_CODES.REPO_UNAVAILABLE, 'this Session has no working directory')
  }
  return cwd
}

/** Read a URL and answer one graph request. */
async function handlePage(ctx, req, res) {
  try {
    const url = new URL(req.url ?? '/', 'http://host.invalid')
    const target = resolveTarget(ctx, url)
    const cursor = url.searchParams.get('cursor')
    const pageSize = url.searchParams.get('pageSize')
    const handleId = await sessionForPath(target)

    const page = await backend.getGraphPage(
      handleId,
      cursor === null || cursor === '' ? null : cursor,
      pageSize === null || pageSize === '' ? undefined : Number(pageSize),
    )

    // The text and the lines come from the same renderer the tool uses, so the
    // panel and the agent never disagree about what a page looks like.
    sendJson(res, 200, {
      ok: true,
      value: { page, text: renderPageText(page), lines: renderPageLines(page) },
    })
  } catch (error) {
    const body = failure(error)
    sendJson(res, body.error.code === ERROR_CODES.INVALID_ARGUMENT ? 400 : 200, body)
  }
}

/** Answer "has this repository moved since the page I hold?" */
async function handleSignature(ctx, req, res) {
  try {
    const url = new URL(req.url ?? '/', 'http://host.invalid')
    const target = resolveTarget(ctx, url)
    const handleId = await sessionForPath(target)
    const signature = await backend.getSignature(handleId)
    sendJson(res, 200, { ok: true, value: signature })
  } catch (error) {
    sendJson(res, 200, failure(error))
  }
}

/**
 * Register the panel routes.
 *
 * Returns a disposer, or `null` when this host has no web server (a headless
 * host still gets the tool; it simply has no panel to serve).
 *
 * @param {object} ctx - the cordis context of the host row.
 */
export function registerGitGraphRoutes(ctx) {
  const server = ctx.get?.('webServer')
  if (server === undefined || server === null || typeof server.register !== 'function') return null

  const disposers = []
  const register = (path, handler) => {
    const dispose = server.register({
      kind: 'exact',
      path,
      auth: 'required',
      handler: (req, res) => {
        // Every route is GET-only: reading a graph must not look like a mutation.
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'GET only' } })
          return
        }
        Promise.resolve(handler(req, res)).catch(error => {
          sendJson(res, 200, failure(error))
        })
      },
    })
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  try {
    register('/api/git-graph/page', (req, res) => handlePage(ctx, req, res))
    register('/api/git-graph/signature', (req, res) => handleSignature(ctx, req, res))
  } catch {
    // A host that refuses route registration keeps the tool; the panel is absent.
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
    return null
  }

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
  }
}