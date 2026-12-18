/**
 * Git Graph — host row.
 *
 * Two things are wired here, and they share one backend:
 *
 * - the `dsh_git_graph` tool, so an agent can read a graph in any Session;
 * - two read-only HTTP routes, so a browser half (or any local client) can read
 *   the same pages. The routes are the data endpoint a panel will use; a panel
 *   must reach them through a host Remote, because a dynamic client half runs in
 *   a sandbox where `fetch`/`XMLHttpRequest` never complete.
 *
 * `lib/backend.js` stays free of DSH imports: it is the seam where a Rust kernel
 * will later replace the JS reader without touching the tool, the routes, or
 * anything that consumes a page.
 */
import { gitGraphTool } from './tools/git-graph.js'
import { registerGitGraphRoutes } from './lib/service.js'

export const name = 'dsh-git-graph'
export const inject = ['tools']

/** Register the panel routes now, or when a web server appears. */
function wireRoutes(ctx) {
  const dispose = registerGitGraphRoutes(ctx)
  if (dispose !== null) {
    ctx.effect(() => dispose, 'dsh-git-graph/http routes')
    return
  }
  // A headless host has no web server: the tool still works and there is simply
  // no panel to serve. A web host may attach the server after this row loads.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], scope => {
      const late = registerGitGraphRoutes(scope)
      if (late !== null) scope.effect(() => late, 'dsh-git-graph/http routes')
    })
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(gitGraphTool), 'dsh-git-graph/dsh_git_graph')
  wireRoutes(ctx)
}