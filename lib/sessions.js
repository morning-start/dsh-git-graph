/**
 * One backend, one session per repository, shared by the tool and the panel.
 *
 * The session cache lives here rather than in either caller because a snapshot
 * is expensive to build: the tool and the browser panel asking about the same
 * repository should read the same one, and a change in the repository should
 * invalidate both at once.
 */

import { createJsBackend } from './backend.js'

/** The single backend instance this plugin exposes. */
export const backend = createJsBackend()

/** Resolved repository path -> backend handle id. */
const handles = new Map()

/**
 * Open, or reuse, a session for a repository path.
 *
 * The path must already be absolute and resolved by the caller; this function
 * does not guess what a relative path is relative to, because the tool and the
 * panel have different answers to that question.
 *
 * @param {string} target - absolute path.
 * @returns {Promise<string>} the backend handle id.
 */
export async function sessionForPath(target) {
  const existing = handles.get(target)
  if (existing !== undefined) {
    try {
      // A cached handle can be gone after a backend reset; prove it is alive.
      await backend.getCapabilities(existing)
      return existing
    } catch {
      handles.delete(target)
    }
  }
  const handle = await backend.openRepository(target)
  handles.set(target, handle.handleId)
  return handle.handleId
}

/** Forget every cached session. Used by tests. */
export async function resetSessions() {
  for (const handleId of handles.values()) {
    try {
      await backend.closeRepository(handleId)
    } catch {
      /* already closed */
    }
  }
  handles.clear()
}