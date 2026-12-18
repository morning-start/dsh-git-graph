/**
 * Git Graph
 *
 * Git 提交图可视化工具：输入本地 Git 仓库路径，返回该仓库的提交图（提交历史、分支、合并的可视化文本）。在会话中直接调用工具触发。
 *
 * This Host row registers a tool on the deployment context, so every preset's
 * sessions see it. To expose it in one preset only, remove the registration
 * below and mount `./tools/example.js` from that preset's plugin list instead;
 * the comment in cordis.patch.yml points at a worked example.
 */
import { exampleTool } from './tools/example.js'

export const name = 'dsh-git-graph'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(exampleTool), 'dsh-git-graph/dsh_git_graph')
}
