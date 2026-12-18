/**
 * Git Graph — host row.
 *
 * Registers the graph tool on the deployment context, so every preset's sessions
 * can read a repository's commit graph. The heavy lifting lives in `lib/`; this
 * module only wires the tool in.
 *
 * The backend is deliberately a plain module (`lib/backend.js`) with no DSH
 * imports: it is the seam where a Rust kernel will later replace the JS reader
 * without touching the tool, the contract, or anything that consumes a page.
 */
import { gitGraphTool } from './tools/git-graph.js'

export const name = 'dsh-git-graph'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(gitGraphTool), 'dsh-git-graph/dsh_git_graph')
}