/**
 * `dsh_git_graph` — the 0.1.0 tool surface of the graph backend.
 *
 * This file is an adapter, not an implementation: it resolves the repository
 * path, keeps one backend session per repository, and renders the page as text.
 * Everything it shows comes from `lib/backend.js`, so the same data will drive a
 * browser panel later without a second implementation.
 */

import path from 'node:path'
import { createJsBackend, PAGE_SIZE } from '../lib/backend.js'
import { renderPageText } from '../lib/render.js'
import { GitGraphError, ERROR_CODES } from '../lib/errors.js'

/** One backend for the whole host process, and one session per repository root. */
const backend = createJsBackend()
const sessions = new Map()

/** Resolve the repository path the caller meant, defaulting to the session cwd. */
function resolveTarget(args, exec) {
  const given = typeof args.path === 'string' && args.path.trim() !== '' ? args.path.trim() : null
  const sessionCwd = exec?.agent?.session?.cwd
  const cwd = typeof sessionCwd === 'string' && sessionCwd !== '' ? sessionCwd : process.cwd()
  if (given === null) return cwd
  return path.isAbsolute(given) ? given : path.resolve(cwd, given)
}

/** Open (or reuse) a backend session for a path. */
async function sessionFor(target) {
  const cached = sessions.get(target)
  if (cached !== undefined) {
    // A cached handle can still be gone if the backend was reset; reopen then.
    try {
      await backend.getCapabilities(cached)
      return cached
    } catch {
      sessions.delete(target)
    }
  }
  const handle = await backend.openRepository(target)
  sessions.set(target, handle.handleId)
  return handle.handleId
}

/** Render one commit's details as text. */
function renderDetails(details) {
  const lines = []
  lines.push(`${details.short}  ${details.message.split('\n')[0] ?? ''}`)
  lines.push('')
  lines.push(`author  ${details.author} <${details.email}>`)
  lines.push(`date    ${new Date(details.time * 1000).toISOString()}`)
  if (details.parents.length > 0) {
    lines.push(`parents ${details.parents.map(parent => parent.slice(0, 7)).join(' ')}`)
  }
  lines.push('')
  if (details.message.trim() !== '') {
    for (const line of details.message.split('\n')) lines.push(`  ${line}`.replace(/\s+$/, ''))
    lines.push('')
  }
  const { filesChanged, insertions, deletions } = details.stats
  lines.push(`${filesChanged} file(s) changed, +${insertions} / -${deletions}`)
  const shown = details.files.slice(0, 40)
  for (const file of shown) {
    const plus = file.insertions === null ? 'bin' : `+${file.insertions}`
    const minus = file.deletions === null ? '' : ` -${file.deletions}`
    lines.push(`  ${plus}${minus}  ${file.path}`)
  }
  if (details.files.length > shown.length) lines.push(`  … ${details.files.length - shown.length} more file(s)`)
  return lines.join('\n')
}

export const gitGraphTool = {
  name: 'dsh_git_graph',
  description:
    'Show the commit graph of a git repository as an aligned lane diagram: branches, merges and tags, newest first. ' +
    'Read-only. Point it at a repository (defaults to the session working directory); narrow a large history with pageSize, ' +
    'and continue with the returned cursor. Pass a commit id to read that commit in detail instead.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Repository path (absolute, or relative to the session working directory). Defaults to the session working directory.',
      },
      pageSize: {
        type: 'number',
        description: `Commits per page, ${PAGE_SIZE.min}–${PAGE_SIZE.max}. Defaults to ${PAGE_SIZE.default}.`,
      },
      cursor: {
        type: 'string',
        description: 'Opaque cursor from a previous call, to fetch the next page. Omit for the first page.',
      },
      commit: {
        type: 'string',
        description: 'A commit id copied from the graph (hex, e.g. 8e146f8) to describe instead of drawing a page. Revision names like HEAD are not accepted.',
      },
    },
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The rendered page or commit description.' },
      },
      required: ['text'],
    },
    render: (_args, value) => [{ type: 'text', text: value.text }],
  },

  async execute(args, exec) {
    const input = args ?? {}

    try {
      const target = resolveTarget(input, exec)
      const handleId = await sessionFor(target)

      const wantDetails = typeof input.commit === 'string' && input.commit.trim() !== ''
      if (wantDetails) {
        const details = await backend.getCommitDetails(handleId, input.commit.trim())
        return { text: renderDetails(details) }
      }

      const cursor = typeof input.cursor === 'string' && input.cursor !== '' ? input.cursor : null
      const page = await backend.getGraphPage(handleId, cursor, input.pageSize)
      return { text: renderPageText(page) }
    } catch (error) {
      if (error instanceof GitGraphError) {
        if (error.code === ERROR_CODES.CURSOR_STALE) {
          // Recoverable by design: say what to do, do not pretend it broke.
          return { text: `${error.message}. Call again without a cursor to start from the current history.` }
        }
        return { text: `✗ ${error.code}: ${error.message}` }
      }
      throw error
    }
  },
}