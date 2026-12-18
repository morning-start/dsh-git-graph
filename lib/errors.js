/**
 * Error model for the git-graph core.
 *
 * Design note (from the 0.1.0 contract): errors are split into two classes, and
 * the class decides what the caller may do.
 *
 * - **recoverable** — the request was well-formed but the world moved
 *   (`CURSOR_STALE`). A UI refreshes; it must not show a failure.
 * - **displayable** — something is genuinely wrong (`NOT_A_REPOSITORY`,
 *   `TIMEOUT`). A UI shows it.
 *
 * `CAPABILITY_UNSUPPORTED` is neither: it is an answer, not a fault.
 */

/** Every code the backend may produce. Kept stable: 0.x adds, never renames. */
export const ERROR_CODES = {
  REPO_UNAVAILABLE: 'repo-unavailable',
  NOT_A_REPOSITORY: 'not-a-repository',
  PERMISSION_DENIED: 'permission-denied',
  REPO_TOO_LARGE: 'repo-too-large',
  TIMEOUT: 'timeout',
  GIT_FAILED: 'git-failed',
  CURSOR_STALE: 'cursor-stale',
  INVALID_ARGUMENT: 'invalid-argument',
  CONTRACT_VERSION_MISMATCH: 'contract-version-mismatch',
  CAPABILITY_UNSUPPORTED: 'capability-unsupported',
  LAYOUT_FAILED: 'layout-failed',
}

/** Codes a caller may retry after refreshing, without treating the call as failed. */
export const RECOVERABLE_CODES = new Set([ERROR_CODES.CURSOR_STALE])

/** Codes that mean "this backend cannot answer", not "something broke". */
export const UNSUPPORTED_CODES = new Set([ERROR_CODES.CAPABILITY_UNSUPPORTED])

/** The error type the backend throws. Carries a stable code plus optional detail. */
export class GitGraphError extends Error {
  /**
   * @param {string} code - one of ERROR_CODES.
   * @param {string} message - a human sentence; never contains a resolved host path.
   * @param {object} [detail] - extra machine-readable context.
   */
  constructor(code, message, detail) {
    super(message)
    this.name = 'GitGraphError'
    this.code = code
    this.detail = detail ?? undefined
  }

  /** Whether a caller should refresh and retry instead of surfacing a failure. */
  get recoverable() {
    return RECOVERABLE_CODES.has(this.code)
  }

  /** Whether the code means "unsupported" rather than "broken". */
  get unsupported() {
    return UNSUPPORTED_CODES.has(this.code)
  }

  /** The wire shape returned to callers: code + message, no stack, no paths. */
  toJSON() {
    return { code: this.code, message: this.message, ...(this.detail === undefined ? {} : { detail: this.detail }) }
  }
}

/** Narrow any thrown value into a GitGraphError, so callers only handle one type. */
export function asGitGraphError(error, fallbackCode = ERROR_CODES.GIT_FAILED) {
  if (error instanceof GitGraphError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new GitGraphError(fallbackCode, message)
}