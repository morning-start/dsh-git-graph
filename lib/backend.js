/**
 * The 0.1.0 backend: an implementation of the graph contract in plain JS.
 *
 * Everything a caller is allowed to rely on lives here, and nowhere else:
 *
 * - a **session** per opened repository, holding the snapshot and its epoch;
 * - **pages** obtained with an opaque cursor, never by index arithmetic;
 * - a **signature** for cheap change detection;
 * - an **error model** where "the repo moved" is recoverable and everything
 *   else is displayable.
 *
 * A future Rust backend implements the same six methods and the same field
 * meanings. Nothing here is allowed to leak a git command shape, a shell
 * string, or a layout algorithm into the contract: callers see data.
 */

import { computeSignature } from './signature.js'
import { readCommits } from './log-reader.js'
import { computeLayout } from './layout.js'
import { resolveRepository, readHeadBranch } from './repository.js'
import { runGit } from './git-runner.js'
import { createRunner } from './git-runner.js'
import { GitGraphError, ERROR_CODES, asGitGraphError } from './errors.js'

/** Bumped when a field changes meaning. 0.x only ever adds. */
export const CONTRACT_VERSION = 1

/** Page size bounds. Small enough to keep a page cheap, large enough to be useful. */
export const PAGE_SIZE = { min: 1, max: 500, default: 100 }

/** Ceiling on how much history one snapshot may hold. */
export const MAX_COMMITS = 200_000

/** Encode a cursor. Callers treat it as opaque; only this module reads it. */
function encodeCursor(state) {
  return Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')
}

/** Decode a cursor, rejecting anything this module did not produce. */
function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor === '') {
    throw new GitGraphError(ERROR_CODES.INVALID_ARGUMENT, 'cursor must be a non-empty string')
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw new GitGraphError(ERROR_CODES.INVALID_ARGUMENT, 'cursor is not a value this backend produced')
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    typeof parsed.h !== 'string' ||
    typeof parsed.s !== 'string' ||
    typeof parsed.e !== 'number' ||
    typeof parsed.p !== 'number' ||
    parsed.p < 0
  ) {
    throw new GitGraphError(ERROR_CODES.INVALID_ARGUMENT, 'cursor is missing required fields')
  }
  return parsed
}

/** Clamp a requested page size into the supported range. */
export function clampPageSize(value) {
  if (value === undefined || value === null) return PAGE_SIZE.default
  const number = Number(value)
  if (!Number.isFinite(number)) return PAGE_SIZE.default
  return Math.min(PAGE_SIZE.max, Math.max(PAGE_SIZE.min, Math.floor(number)))
}

/** The public row shape: what a renderer draws and a panel lists. */
function toRow(commit, row, shortLength) {
  return {
    oid: commit.oid,
    short: commit.oid.slice(0, shortLength),
    subject: commit.subject,
    author: commit.author,
    email: commit.email,
    time: commit.time,
    parents: commit.parents,
    refs: commit.refs,
    isMerge: commit.parents.length > 1,
    lane: row.lane,
    // Layout results travel with the row. A renderer draws these; it must not
    // recompute them, or two renderers would disagree about the same graph.
    laneBefore: row.laneBefore,
    laneAfter: row.laneAfter,
    openedLanes: row.openedLanes,
    // Where this commit's parent edges go, in lane terms. The page-level `edges`
    // array repeats this with page-boundary information for paginated callers.
    edges: row.edges,
  }
}

/**
 * Create the backend.
 *
 * @param {{runner?: object, maxCommits?: number}} [options]
 */
export function createJsBackend(options = {}) {
  const runner = options.runner ?? createRunner()
  const maxCommits = options.maxCommits ?? MAX_COMMITS

  /** handleId -> session */
  const sessions = new Map()
  let handleCounter = 0

  function mustSession(handleId) {
    const session = sessions.get(handleId)
    if (session === undefined) {
      throw new GitGraphError(ERROR_CODES.REPO_UNAVAILABLE, 'this repository session is closed or was never opened')
    }
    return session
  }

  /** Read history, lay it out, and start a new layout epoch. */
  async function buildSnapshot(session) {
    const signature = await computeSignature(runner, session.root)
    const branch = await readHeadBranch(runner, session.root)
    const detached = branch === null && signature.headOid !== null
    const { commits, truncated } = await readCommits(runner, session.root, {
      maxCommits,
      headDetached: detached,
    })

    let layout
    try {
      layout = computeLayout(commits)
    } catch (error) {
      throw new GitGraphError(ERROR_CODES.LAYOUT_FAILED, `layout failed: ${error instanceof Error ? error.message : String(error)}`)
    }

    const indexByOid = new Map()
    for (let index = 0; index < commits.length; index += 1) indexByOid.set(commits[index].oid, index)

    session.epoch += 1
    session.snapshot = {
      signature,
      commits,
      rows: layout.rows,
      laneCount: layout.laneCount,
      unresolved: layout.unresolved,
      indexByOid,
      truncated,
      branch,
      detached,
    }
    return session.snapshot
  }

  return {
    /** The backend kind reported by getCapabilities. */
    kind: 'js',

    /**
     * Open a repository read-only. Never writes, never runs hooks.
     * @param {string} inputPath
     */
    async openRepository(inputPath) {
      let resolved
      try {
        resolved = await resolveRepository(runner, inputPath)
      } catch (error) {
        throw asGitGraphError(error)
      }

      handleCounter += 1
      const handleId = `repo-${handleCounter}`
      const session = {
        handleId,
        root: resolved.root,
        name: resolved.name,
        isBare: resolved.isBare,
        epoch: 0,
        snapshot: null,
      }
      sessions.set(handleId, session)
      await buildSnapshot(session)

      return {
        handleId,
        rootPath: resolved.root,
        name: resolved.name,
        isBare: resolved.isBare,
        state: 'ready',
      }
    },

    /** Close a session. Every cursor from it becomes invalid. */
    async closeRepository(handleId) {
      sessions.delete(handleId)
    },

    /** What this backend can do. Callers route on this, not on `kind`. */
    async getCapabilities(handleId) {
      mustSession(handleId)
      return {
        backendKind: 'js',
        contractVersion: CONTRACT_VERSION,
        canReadGraph: true,
        canReadDetails: true,
        canPaginate: true,
        supportsOpenEdges: true,
        maxPageSize: PAGE_SIZE.max,
      }
    },

    /**
     * The repository's current signature. This is the polling endpoint: it is
     * cheap, and it is the only thing a UI needs to call to learn "has it moved".
     */
    async getSignature(handleId) {
      const session = mustSession(handleId)
      const signature = await computeSignature(runner, session.root)
      const snapshotValue = session.snapshot?.signature.value ?? null
      return {
        value: signature.value,
        headOid: signature.headOid,
        refsDigest: signature.refsDigest,
        stashDigest: signature.stashDigest,
        refCount: signature.refCount,
        computedAt: signature.computedAt,
        changed: snapshotValue !== null && snapshotValue !== signature.value,
      }
    },

    /** Force a new snapshot and epoch (a manual refresh). */
    async refresh(handleId) {
      const session = mustSession(handleId)
      const snapshot = await buildSnapshot(session)
      return { snapshotId: snapshot.signature.value, layoutEpoch: session.epoch, total: snapshot.commits.length }
    },

    /**
     * One page of the graph.
     *
     * `cursor === null` always starts a fresh snapshot if the repository moved;
     * a non-null cursor from an older snapshot is rejected with the recoverable
     * `CURSOR_STALE`, never silently re-used.
     */
    async getGraphPage(handleId, cursor = null, pageSize = PAGE_SIZE.default) {
      const session = mustSession(handleId)
      const size = clampPageSize(pageSize)

      let startIndex = 0
      let snapshot

      if (cursor === null || cursor === undefined) {
        snapshot = session.snapshot
        if (snapshot === null) {
          snapshot = await buildSnapshot(session)
        } else {
          // Refresh only when the repository actually moved; a signature read is
          // far cheaper than re-reading history.
          const current = await computeSignature(runner, session.root)
          if (current.value !== snapshot.signature.value) snapshot = await buildSnapshot(session)
        }
      } else {
        const decoded = decodeCursor(cursor)
        if (decoded.h !== handleId) {
          throw new GitGraphError(ERROR_CODES.CURSOR_STALE, 'cursor belongs to another repository session')
        }
        if (session.snapshot === null) {
          throw new GitGraphError(ERROR_CODES.CURSOR_STALE, 'the snapshot this cursor was built from is gone')
        }
        // The repository is re-read here on purpose: a cursor is only valid
        // while the signature it was issued under still holds. Paginating
        // through a repository that moved underneath would mix two layouts.
        const current = await computeSignature(runner, session.root)
        if (decoded.s !== current.value || decoded.e !== session.epoch || current.value !== session.snapshot.signature.value) {
          throw new GitGraphError(ERROR_CODES.CURSOR_STALE, 'the repository changed since this cursor was issued')
        }
        snapshot = session.snapshot
        startIndex = decoded.p
      }

      const total = snapshot.commits.length
      const start = Math.min(Math.max(0, startIndex), total)
      const end = Math.min(start + size, total)

      const rows = []
      const edges = []
      const openEdges = []
      const unresolvedParents = []

      for (let index = start; index < end; index += 1) {
        const commit = snapshot.commits[index]
        const layoutRow = snapshot.rows[index]
        rows.push(toRow(commit, layoutRow, 7))

        for (const edge of layoutRow.edges) {
          const parentIndex = snapshot.indexByOid.get(edge.toOid)
          const crossesPage = parentIndex === undefined ? false : parentIndex >= end
          const record = {
            fromOid: commit.oid,
            toOid: edge.toOid,
            fromLane: layoutRow.lane,
            toLane: edge.toLane,
            type: edge.type,
            crossesPage,
          }
          edges.push(record)
          if (crossesPage) openEdges.push(record)
          if (parentIndex === undefined) unresolvedParents.push(record)
        }
      }

      const hasMore = end < total
      const nextCursor = hasMore
        ? encodeCursor({ h: handleId, s: snapshot.signature.value, e: session.epoch, p: end, z: size })
        : null

      return {
        contractVersion: CONTRACT_VERSION,
        repository: {
          handleId,
          rootPath: session.root,
          name: session.name,
          isBare: session.isBare,
          branch: snapshot.branch,
          detached: snapshot.detached,
        },
        snapshotId: snapshot.signature.value,
        layoutEpoch: session.epoch,
        startIndex: start,
        pageSize: size,
        total,
        rows,
        edges,
        openEdges,
        unresolvedParents,
        laneCount: Math.max(snapshot.laneCount, 1),
        nextCursor,
        hasMore,
        truncated: snapshot.truncated,
      }
    },

    /**
     * One commit in detail. Optional in the contract: a backend that cannot read
     * details must throw CAPABILITY_UNSUPPORTED rather than return a wrong shape.
     */
    async getCommitDetails(handleId, oid) {
      const session = mustSession(handleId)
      if (typeof oid !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(oid)) {
        // Hex only, by design: an arbitrary rev would be passed to git as an
        // argument, and a value like `--output=...` is an option, not a commit.
        throw new GitGraphError(
          ERROR_CODES.INVALID_ARGUMENT,
          'pass a commit id taken from the graph (hex, e.g. 8e146f8), not a revision name',
        )
      }

      const meta = await runGit(runner, session.root, [
        'show',
        '-s',
        '--no-color',
        '--no-show-signature',
        '--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%B',
        oid,
      ])
      if (meta.exitCode !== 0) {
        throw new GitGraphError(ERROR_CODES.REPO_UNAVAILABLE, `commit ${oid.slice(0, 7)} is not in this repository`)
      }

      const fields = meta.stdout.split('\u001f')
      const [fullOid, parents, author, email, at, committer, ct, body] = fields

      const numstat = await runGit(runner, session.root, [
        'show',
        '--numstat',
        '--no-color',
        '--no-show-signature',
        '--format=',
        oid,
      ])

      const files = []
      let insertions = 0
      let deletions = 0
      if (numstat.exitCode === 0) {
        for (const line of numstat.stdout.split('\n')) {
          if (line.trim() === '') continue
          const [added, removed, ...rest] = line.split('\t')
          const filePath = rest.join('\t')
          if (filePath === '') continue
          const addedCount = added === '-' ? null : Number(added)
          const removedCount = removed === '-' ? null : Number(removed)
          if (addedCount !== null) insertions += addedCount
          if (removedCount !== null) deletions += removedCount
          if (files.length < 500) files.push({ path: filePath, insertions: addedCount, deletions: removedCount })
        }
      }

      return {
        oid: fullOid ?? oid,
        short: (fullOid ?? oid).slice(0, 7),
        parents: parents === '' || parents === undefined ? [] : parents.split(' ').filter(Boolean),
        author: author ?? '',
        email: email ?? '',
        time: Number(at ?? 0) || 0,
        committer: committer ?? '',
        commitTime: Number(ct ?? 0) || 0,
        message: (body ?? '').replace(/\s+$/, ''),
        files,
        stats: { filesChanged: files.length, insertions, deletions },
      }
    },
  }
}