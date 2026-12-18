/**
 * Layout rules, tested without a repository: the algorithm is pure, so the
 * expectations here read like the rules themselves.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { computeLayout } from '../lib/layout.js'

/** Build a commit list from [oid, ...parents] tuples. */
function commits(...entries) {
  return entries.map(([oid, ...parents]) => ({ oid, parents }))
}

test('a linear history stays in one lane', () => {
  const { rows, laneCount, unresolved } = computeLayout(commits(['c', 'b'], ['b', 'a'], ['a']))

  assert.equal(laneCount, 1)
  assert.deepEqual(rows.map(row => row.lane), [0, 0, 0])
  assert.deepEqual(unresolved, [])
  // Every commit hands its lane straight to its first parent.
  assert.deepEqual(rows[0].edges, [{ toOid: 'b', toLane: 0, type: 'parent' }])
})

test('a merge gives the second parent its own lane and closes it again', () => {
  const { rows, laneCount } = computeLayout(commits(['m', 'a', 'b'], ['a', 'c'], ['b', 'c'], ['c']))

  assert.equal(laneCount, 2)
  // The merge commit is in lane 0; its two parents wait in lanes 0 and 1.
  assert.deepEqual(rows[0].edges, [
    { toOid: 'a', toLane: 0, type: 'parent' },
    { toOid: 'b', toLane: 1, type: 'merge' },
  ])
  // `a` continues lane 0; `b` is placed in lane 1; `c` returns to the first lane.
  assert.deepEqual(rows.map(row => row.lane), [0, 0, 1, 0])
})

test('a parent already waiting in another lane is joined, not duplicated', () => {
  // Two children of the same parent: the second child must not open a new lane
  // for a parent that lane 0 is already waiting for.
  const { rows } = computeLayout(commits(['x', 'base'], ['y', 'base'], ['base']))

  assert.equal(rows[0].edges[0].toLane, 0)
  assert.equal(rows[1].edges[0].toLane, 0, 'the shared parent stays in lane 0')
  assert.equal(rows[1].lane, 1)
})

test('a parent outside the read set is reported, not invented', () => {
  const { unresolved } = computeLayout(commits(['tip', 'missing-in-shallow-clone']))
  assert.deepEqual(unresolved, ['missing-in-shallow-clone'])
})

test('an empty history lays out to nothing', () => {
  const { rows, laneCount, unresolved } = computeLayout([])
  assert.deepEqual(rows, [])
  assert.equal(laneCount, 0)
  assert.deepEqual(unresolved, [])
})

test('lane indexes are dense from zero and never reused while occupied', () => {
  // A three-way merge: all three parents must land in distinct lanes.
  const { rows } = computeLayout(commits(['octopus', 'p1', 'p2', 'p3'], ['p1'], ['p2'], ['p3']))
  const lanesUsed = rows[0].edges.map(edge => edge.toLane)
  assert.deepEqual(lanesUsed, [0, 1, 2])
  assert.equal(new Set(lanesUsed).size, 3)
  for (const lane of lanesUsed) assert.ok(lane >= 0 && lane < 3)
})