# @morning-start/dsh-git-graph

给 DeepSeek Harness 的 Git 提交图：在会话里直接看一个仓库的分支、合并与标签，输出是对齐好的车道图，不是原始 `git log` 的输出。

```text
merge-demo · main · 8 commits

*   4056062 [main] <v1.0> merge side  (merge)
|\
|*  5eff798 (side) side-a
*|  4660f0d main-b
|\
 *  bb9c95b merge feature  (merge)
|/
*|  265fed0 (feature) feat-b
|*  2afc9a6 main-a
|/
*   e95ad21 base

showing 1–8 of 8 · end of history
```

## 用法

工具名 `dsh_git_graph`，只读。

| 参数 | 说明 |
|---|---|
| `path` | 仓库路径；省略时用会话工作目录。相对路径按会话目录解析 |
| `pageSize` | 每页提交数，1–500，默认 100 |
| `cursor` | 上一页返回的游标，取下一页；第一页不要传 |
| `commit` | 传提交 id 时改为输出这一个提交的详情（作者、时间、父提交、改动文件与行数） |

历史上限：单次快照最多读 200000 条提交；超出时页面会带 `truncated` 标记。

## 架构（0.1.0）

0.1.0 用纯 JS 实现内核，但**接口是按将来换 Rust 内核的形状定的**。这也是从
[`vscode-git-graph-rs`](https://github.com/neophack/vscode-git-graph-rs)（读用 Rust、写用 git CLI）
和 [`dsh-git-panel`](https://github.com/xbzbing/dsh-git-panel)（宿主/客户端分层、安全约束）学到的两条：

- **读写分离**：内核只读，写操作不进内核，将来留给宿主用受约束的 `git` CLI 做。
- **页级粗粒度**：一次调用返回一整页已布局好的数据，不做逐提交跨边界调用。

```text
tools/git-graph.js   工具适配：解析路径、复用会话、把页渲染成文本
lib/backend.js       契约实现：会话、分页、游标、能力、错误
lib/layout.js        DAG 车道布局（0.1.0 里唯一自己写的算法）
lib/log-reader.js    git log 读取与解析
lib/signature.js     仓库签名（HEAD + refs + stash 的摘要）
lib/render.js        ASCII 渲染（只画布局结果，不重算）
lib/git-runner.js    唯一的子进程边界：argv、cwd 锁定、超时、输出上限
lib/repository.js    仓库发现（worktree / bare / 非仓库）
lib/errors.js        错误分类：可恢复 vs 可展示
```

后端契约（`lib/backend.js`）的六个方法，将来的 Rust 后端逐个对齐即可：

| 方法 | 作用 |
|---|---|
| `openRepository(path)` | 只读打开，返回句柄 |
| `closeRepository(handle)` | 关闭；该句柄的所有游标作废 |
| `getCapabilities(handle)` | 能力探测（`backendKind`、`contractVersion`、页大小上限…） |
| `getSignature(handle)` | 轻量签名，供轮询判断「仓库动了没有」 |
| `getGraphPage(handle, cursor, pageSize)` | 取一页已布局的图 |
| `getCommitDetails(handle, oid)` | 单个提交详情 |

### 三条不变量

1. **游标不透明且绑定快照**：游标只由后端生成和消费。仓库签名一变（新提交、切分支、
   动 stash），旧游标即返回可恢复错误 `cursor-stale`，绝不混用两套布局。
2. **跨页边显式声明**：页末仍指向下一页的边放在 `openEdges` 里，下一页补齐；不丢不重。
3. **前端/渲染器不重算 DAG**：布局结果（`lane`、`laneBefore`、`laneAfter`、`edges`）随行返回，
   ASCII 渲染和将来的面板画的是同一份数据。

### 安全边界

内核读路径只读对象库与 refs，不执行 shell、不跑 hooks。唯一的外部调用是 `lib/git-runner.js`，
约束是固定的：argv 数组（拼不了字符串）、cwd 锁定仓库根、超时、stdout/stderr 上限、
`GIT_TERMINAL_PROMPT=0`（不会卡在凭据提示）、`GIT_OPTIONAL_LOCKS=0`（读命令不抢 index 锁）、
locale 固定（解析结果不受宿主语言影响）。

## 宿主路由（面板的数据端）

除工具外，宿主行还注册两条只读路由，供浏览器半边或本机其它客户端读取同一份页面：

| 路由 | 参数 | 返回 |
|---|---|---|
| `GET /api/git-graph/page` | `sessionId` 或 `path`、`cursor`、`pageSize` | `{ ok, value: { page, text, lines } }` |
| `GET /api/git-graph/signature` | `sessionId` 或 `path` | `{ ok, value: { value, changed, … } }` |

两条都带 `auth: 'required'`：鉴权交给宿主自己的会话闸，插件不碰 token；只接受 GET，
不具有任何写副作用。`text` 与 `lines` 来自同一个渲染器，所以面板和工具看到的图永远一致。

## 已知限制（0.1.0）

- **一次性读取历史**：每个快照 O(n) 读一次、布局一次，之后每页 O(页大小)。十万级提交可用，
  百万级需要流式内核（Rust 那一版的活）。
- **ASCII 是紧凑近似**：合并用 `|\` / `|/` 表示，不做多行斜线排布；真正的几何留给面板。
- **只读**：没有 checkout / merge / commit 等写操作，这是刻意的边界，不是缺口。
- **单仓库**：一次一个仓库；多仓库 / worktree / 外部 workspace 根的授权策略未做。
- **没有浏览器面板**：数据端（路由）已经能用并有测试，但面板本身还没接。实测结论：
  动态客户端半体跑在受限 realm 里，`fetch` 与 `XMLHttpRequest` 都不会真正出网（请求既不到
  达宿主、也不超时），DOM 与 `ctx.get('connection').rpc` 可用。因此面板必须走宿主 Remote
  （`ctx.get('remote.<name>')`，即 `TypertRemoteService` + `@Remote(...)` 那套），
  而不能直接打路由。这条路要额外的构建与装饰器支持，留给下一步。

## 开发

```bash
npm test    # node --test：布局、渲染、真实仓库上的分页/游标/合并/空仓库
```

项目自检规则在 `checks.json`（`dsh_project_check` 或 toolkit 的 `check-project.mjs` 可跑），
结构检查用 `dsh_plugin_check`。

改代码时的注意点：本包以 `link:` 装进 profile 时，宿主 HMR 不监听 `node_modules`。
改函数体没事；改**模块的 import/export 结构**后必须重启宿主，否则工具会静默消失。

## 安装

开发中的本地包只进沙盒：

```
dsh_sandbox { action: 'create', name: 'dev', plugin: '<本目录>' }
dsh_sandbox { action: 'start', name: 'dev' }
```

装进当前环境要走发布版本，或者由用户自己设 `DSH_ALLOW_LOCAL_PLUGIN_INSTALL=1` 并明确要求。

## 发布

推到 `v<version>` tag 即由 `.github/workflows/release.yml` 发 npm 并建 GitHub Release；
`package.json` 版本用 `dsh_plugin_release { action: 'version', part: 'patch' }` 改，别手改。
认证优先用 `NPM_TOKEN` 秘密；没有则在 npmjs.com 该包 Settings → Trusted Publisher 配
GitHub Actions / `release.yml` 走 OIDC。注意 **首次发布必须本地做一次**（Trusted Publisher
只能配在已存在的包上）。

## 0.2 方向

- Rust 内核（`gix`）替换 `log-reader` / `signature`，接口不变；黄金仓库对齐 JS 与 Rust 的布局输出。
- 浏览器面板：虚拟滚动 + 跨页开放边 + 锚点恢复。
- 流式读取与真正的大仓库预算（首屏不再等全量）。