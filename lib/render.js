/**
 * Compact ASCII rendering of a laid-out page.
 *
 * Two shapes per commit, the same convention `git log --graph` uses:
 *
 * - a **node line** — `*` at the commit's lane, `|` for lanes that were already
 *   running above it;
 * - a **transition line**, emitted only when an edge changes lane, so a fork or
 *   a merge is visible as `|\` or `|/` instead of a mystery pipe.
 *
 * The renderer trusts the layout absolutely: it never decides which lane a
 * commit belongs to, it only draws what `computeLayout` decided. A browser panel
 * draws the same `rows` and `edges` as geometry and gets the same picture.
 */

/** One badge per ref, in the order git reported them. */
function renderRefs(refs) {
  if (!Array.isArray(refs) || refs.length === 0) return ''
  const parts = refs.map(ref => {
    if (ref.type === 'head') return `[${ref.name}]`
    if (ref.type === 'tag') return `<${ref.name}>`
    return `(${ref.name})`
  })
  return `${parts.join(' ')} `
}

/** Trim only trailing blanks so lane columns stay aligned. */
function finish(cells) {
  return cells.join('').replace(/\s+$/, '')
}

/**
 * The commit's own line: `*` in its lane, plus pipes for lanes already running.
 
 * Lanes opened *by* this commit are not drawn here — they start on the
 * transition line, which is what makes a merge read top-down.
 *
 * @param {object} row - a layout row (needs lane, laneBefore, laneAfter).
 * @param {number} laneCount - page-wide lane count, so columns line up.
 */
export function renderNodeLine(row, laneCount) {
  const width = Math.max(laneCount, row.lane + 1)
  const cells = new Array(width).fill(' ')
  const before = new Set(row.laneBefore ?? [])

  for (const lane of row.laneAfter) {
    if (lane === row.lane) continue
    // Only lanes that were already running above get a pipe on this line.
    if (before.has(lane)) cells[lane] = '|'
  }
  cells[row.lane] = '*'
  return finish(cells)
}

/**
 * The line between a commit and the row below it, drawing every edge that moves
 * sideways. Returns `null` when nothing moves, so linear history stays one line
 * per commit.
 *
 * @param {object} row - a layout row (needs lane, laneAfter, edges).
 * @param {number} laneCount
 */
export function renderTransitionLine(row, laneCount) {
  const passes = row.edges.filter(edge => edge.toLane !== row.lane)
  if (passes.length === 0) return null

  const width = Math.max(laneCount, row.lane + 1, ...passes.map(edge => edge.toLane + 1))
  const cells = new Array(width).fill(' ')

  // Every lane still waiting gets a pipe; edges overwrite where they diverge.
  for (const lane of row.laneAfter) cells[lane] = '|'

  for (const edge of passes) {
    const from = row.lane
    const to = edge.toLane
    if (to > from) {
      cells[to] = '\\'
      for (let index = from + 1; index < to; index += 1) cells[index] = '-'
      cells[from] = '|'
    } else {
      cells[from] = '/'
      for (let index = to + 1; index < from; index += 1) cells[index] = '-'
      cells[to] = '|'
    }
  }

  return finish(cells)
}

/**
 * A page as display lines, the one shape both renderings share.
 *
 * The text rendering pads the graph column; a DOM rendering draws the same
 * strings as monospace cells with the commit on the side. Neither derives a lane
 * or an edge — that stays in the layout, which is the point of returning them.
 *
 * @param {object} page
 * @returns {Array<{kind: 'node'|'transition', graph: string, row?: object}>}
 */
export function renderPageLines(page) {
  const lines = []
  for (const row of page.rows) {
    lines.push({
      kind: 'node',
      graph: renderNodeLine(row, page.laneCount),
      row: {
        oid: row.oid,
        short: row.short,
        subject: row.subject,
        refs: row.refs,
        isMerge: row.isMerge,
        lane: row.lane,
        author: row.author,
        time: row.time,
      },
    })
    const transition = renderTransitionLine(row, page.laneCount)
    if (transition !== null) lines.push({ kind: 'transition', graph: transition })
  }
  return lines
}

/**
 * Render a whole page as text.
 *
 * @param {object} page - the GraphPage returned by the backend.
 * @returns {string}
 */
export function renderPageText(page) {
  const lines = []

  const repo = page.repository
  const branch = repo?.branch ?? (repo?.detached === true ? 'detached HEAD' : null)
  const where = branch === null ? repo?.name ?? 'repository' : `${repo.name} · ${branch}`
  lines.push(`${where}${page.total > 0 ? ` · ${page.total} commits` : ''}`)

  if (page.rows.length === 0) {
    lines.push('')
    lines.push(page.total === 0 ? '(no commits yet)' : '(no commits on this page)')
    return lines.join('\n')
  }

  lines.push('')

  // The graph column is padded to a single width so subjects line up.
  const rendered = renderPageLines(page)
  const graphWidth = Math.max(...rendered.filter(line => line.kind === 'node').map(line => line.graph.length))

  for (const line of rendered) {
    if (line.kind === 'transition') {
      lines.push(line.graph)
      continue
    }
    const row = line.row
    const refs = renderRefs(row.refs)
    const merge = row.isMerge ? '  (merge)' : ''
    lines.push(`${line.graph.padEnd(graphWidth)}  ${row.short} ${refs}${row.subject}${merge}`)
  }

  if (page.openEdges.length > 0) {
    // Say it plainly: an edge leaves this page. The next page closes it.
    lines.push('')
    lines.push(`… ${page.openEdges.length} edge(s) continue past this page`)
  }
  if (page.unresolvedParents.length > 0) {
    lines.push(`… ${page.unresolvedParents.length} parent commit(s) are not in this repository (shallow clone or graft)`)
  }

  lines.push('')
  const firstIndex = page.startIndex + 1
  const lastIndex = page.startIndex + page.rows.length
  lines.push(`showing ${firstIndex}–${lastIndex} of ${page.total}${page.hasMore ? '' : ' · end of history'}`)
  if (page.hasMore && page.nextCursor !== null) {
    lines.push(`nextCursor: ${page.nextCursor}`)
  }

  return lines.join('\n')
}