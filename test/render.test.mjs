/**
 * Rendering rules. The ASCII graph is the agent-facing view of a layout, so its
 * shape is part of the contract and is pinned here.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { computeLayout } from '../lib/layout.js'
import { renderNodeLine, renderTransitionLine } from '../lib/render.js'

function layout(...entries) {
  return computeLayout(entries.map(([oid, ...parents]) => ({ oid, parents })))
}

test('linear history draws one star per commit and no transition lines', () => {
  const { rows, laneCount } = layout(['c', 'b'], ['b', 'a'], ['a'])

  assert.deepEqual(rows.map(row => renderNodeLine(row, laneCount)), ['*', '*', '*'])
  assert.deepEqual(rows.map(row => renderTransitionLine(row, laneCount)), [null, null, null])
})

test('a merge forks on a transition line, not on the commit line', () => {
  const { rows, laneCount } = layout(['m', 'a', 'b'], ['a', 'c'], ['b', 'c'], ['c'])

  // The merge commit itself is a lone star: its second parent starts below.
  assert.equal(renderNodeLine(rows[0], laneCount), '*')
  assert.equal(renderTransitionLine(rows[0], laneCount), '|\\')

  // `a` continues lane 0 while lane 1 waits for `b`.
  assert.equal(renderNodeLine(rows[1], laneCount), '*|')

  // `b` joins the lane waiting for the shared parent `c`.
  assert.equal(renderNodeLine(rows[2], laneCount), '|*')
  assert.equal(renderTransitionLine(rows[2], laneCount), '|/')

  // The shared parent ends with a single star.
  assert.equal(renderNodeLine(rows[3], laneCount), '*')
  assert.equal(renderTransitionLine(rows[3], laneCount), null)
})

test('a lane already running above is a pipe, a lane opened here is not', () => {
  const { rows, laneCount } = layout(['m', 'a'], ['a'])

  // `m` opens lane 0 for `a`; the node line shows only the commit.
  assert.equal(renderNodeLine(rows[0], laneCount), '*')
  // `a` is the last commit: no lane survives it.
  assert.equal(renderNodeLine(rows[1], laneCount), '*')
  assert.equal(renderTransitionLine(rows[1], laneCount), null)
})