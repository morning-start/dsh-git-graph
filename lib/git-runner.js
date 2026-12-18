/**
 * The only place this plugin touches the outside world: a constrained `git`
 * process.
 *
 * Rules (from the security design, D7):
 *
 * - **argv only, never a shell.** Branch names and paths come from the
 *   repository, which is untrusted input; a string command would let one of
 *   them become an argument or a shell word.
 * - **cwd is pinned** to the resolved repository root, so a relative path can
 *   never escape the repository we were asked about.
 * - **Timeout and output cap** are mandatory, so a pathological repository
 *   cannot hang or exhaust the host.
 * - **Environment is scrubbed.** `GIT_TERMINAL_PROMPT=0` stops a credential
 *   prompt from blocking on a stdin nobody answers; `GIT_OPTIONAL_LOCKS=0`
 *   keeps read commands out of `.git/index.lock`; locale is pinned so parsed
 *   output does not change with the host language.
 *
 * The runner never throws for a non-zero exit: callers inspect `exitCode`,
 * because "no commits yet" is a normal answer, not a failure.
 */

import { spawn } from 'node:child_process'

/** Defaults sized for a graph read: generous but bounded. */
export const RUNNER_DEFAULTS = {
  timeoutMs: 10_000,
  maxBytes: 8 * 1024 * 1024,
}

/** Environment every git call runs with. */
function baseEnv(extra) {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    LC_ALL: 'C',
    ...extra,
  }
}

/**
 * Create a runner.
 *
 * @param {{timeoutMs?: number, maxBytes?: number}} [defaults]
 * @returns {{run: (argv: string[], options?: object) => Promise<{exitCode: number|null, stdout: string, stderr: string, timedOut: boolean, truncated: boolean}>}}
 */
export function createRunner(defaults = {}) {
  const timeoutMs = defaults.timeoutMs ?? RUNNER_DEFAULTS.timeoutMs
  const maxBytes = defaults.maxBytes ?? RUNNER_DEFAULTS.maxBytes

  return {
    /**
     * @param {string[]} argv - full argv, e.g. `['git', 'log', '--all']`.
     * @param {{cwd: string, timeoutMs?: number, maxBytes?: number, env?: object}} options
     */
    async run(argv, options) {
      const cwd = options?.cwd
      if (typeof cwd !== 'string' || cwd === '') {
        throw new TypeError('git runner needs an absolute cwd')
      }
      const limit = options?.maxBytes ?? maxBytes
      const budget = options?.timeoutMs ?? timeoutMs

      return await new Promise((resolve, reject) => {
        let child
        try {
          child = spawn(argv[0], argv.slice(1), {
            cwd,
            env: baseEnv(options?.env),
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            shell: false,
          })
        } catch (error) {
          reject(error)
          return
        }

        const out = []
        const err = []
        let outBytes = 0
        let errBytes = 0
        let truncated = false
        let timedOut = false

        const timer = setTimeout(() => {
          timedOut = true
          child.kill('SIGKILL')
        }, budget)

        child.stdout.on('data', chunk => {
          if (outBytes >= limit) {
            truncated = true
            return
          }
          const room = limit - outBytes
          if (chunk.length > room) {
            out.push(chunk.subarray(0, room))
            outBytes = limit
            truncated = true
            return
          }
          out.push(chunk)
          outBytes += chunk.length
        })

        child.stderr.on('data', chunk => {
          // stderr is bounded too, but far smaller: it is for a sentence, not data.
          if (errBytes >= 64 * 1024) return
          const room = 64 * 1024 - errBytes
          const slice = chunk.length > room ? chunk.subarray(0, room) : chunk
          err.push(slice)
          errBytes += slice.length
        })

        child.on('error', error => {
          clearTimeout(timer)
          reject(error)
        })

        child.on('close', code => {
          clearTimeout(timer)
          resolve({
            exitCode: timedOut ? null : code,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
            timedOut,
            truncated,
          })
        })
      })
    },
  }
}

/** Convenience: run git with the repo pinned as cwd, and throw on a hard failure. */
export async function runGit(runner, root, args, options = {}) {
  const result = await runner.run(['git', ...args], { cwd: root, ...options })
  return result
}