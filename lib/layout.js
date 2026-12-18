/**
 * DAG lane layout.
 *
 * This is the one algorithm 0.1.0 owns outright. It is intentionally simple and
 * total: given a topologically ordered commit list, it assigns every commit a
 * lane and records where each parent edge goes. Nothing here knows about pages,
 * rendering, or git.
 *
 * Rules (the minimum that keeps a graph readable and cross-page continuous):
 *
 * 1. A commit takes the lane that is already waiting for it, if any.
 * 2. Otherwise it takes the first free lane, or opens a new one at the end.
 * 3. Its **first parent inherits the commit's lane** — the straight line a
 *    reader follows down a branch.
 * 4. Any further parent (a merge) joins the lane already waiting for that
 *    parent, or is given the first free lane.
 * 5. A lane is "free" again the moment the commit it was waiting for is placed.
 *
 * Because a parent's lane is decided when its child is placed, an edge's target
 * lane is known *before* the parent is reached. That is what lets a page state
 * its open edges without looking ahead: the crossing edge already has both ends.
 */

/** Indices of lanes currently waiting for a commit. */
function occupied(lanes) {
  const result = []
  for (let index = 0; index < lanes.length; index += 1) {
    if (lanes[index] !== null) result.push(index)
  }
  return result
}

/** First lane index that is not waiting for anything, or -1. */
function firstFree(lanes) {
  for (let index = 0; index < lanes.length; index += 1) {
    if (lanes[index] === null) return index
  }
  return -1
}

/** Drop trailing free lanes so lane count tracks the graph, not history. */
function trimTrailing(lanes) {
  let end = lanes.length
  while (end > 0 && lanes[end - 1] === null) end -= 1
  if (end !== lanes.length) lanes.length = end
}

/**
 * Lay out a commit list.
 *
 * @param {Array<{oid: string, parents: string[]}>} commits - topologically ordered.
 * @returns {{rows: Array<object>, laneCount: number, unresolved: string[]}}
 */
export function computeLayout(commits) {
  /** lane index -> oid that lane is waiting for (or null when free). */
  const lanes = []
  const rows = []
  let laneCount = 0

  for (const commit of commits) {
    const laneBefore = occupied(lanes)

    // Rule 1 / 2: find this commit's lane.
    let lane = lanes.indexOf(commit.oid)
    if (lane === -1) {
      lane = firstFree(lanes)
      if (lane === -1) {
        lane = lanes.length
        lanes.push(null)
      }
    }

    // The commit is placed: this lane stops waiting for it.
    lanes[lane] = null

    // Rule 3 / 4: hand the lane(s) to the parents.
    const edges = []
    for (let index = 0; index < commit.parents.length; index += 1) {
      const parentOid = commit.parents[index]
      let parentLane = lanes.indexOf(parentOid)
      if (parentLane === -1) {
        if (index === 0) {
          parentLane = lane
        } else {
          parentLane = firstFree(lanes)
          if (parentLane === -1) {
            parentLane = lanes.length
            lanes.push(null)
          }
        }
        lanes[parentLane] = parentOid
      }
      edges.push({
        toOid: parentOid,
        toLane: parentLane,
        type: index === 0 ? 'parent' : 'merge',
      })
    }

    trimTrailing(lanes)
    const laneAfter = occupied(lanes)
    laneCount = Math.max(laneCount, lane + 1, ...edges.map(edge => edge.toLane + 1))

    rows.push({
      lane,
      laneBefore,
      laneAfter,
      edges,
      // A lane that appears here did not exist above: the renderer draws a branch.
      openedLanes: laneAfter.filter(index => !laneBefore.includes(index)),
    })
  }

  // Lanes still waiting at the end point at commits that were never read: a
  // shallow clone, a replace/graft, or a parent outside the fetched set. These
  // are real boundaries, reported rather than swallowed.
  const unresolved = occupied(lanes).map(index => lanes[index])

  return { rows, laneCount, unresolved }
}