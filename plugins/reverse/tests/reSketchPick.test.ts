// SPDX-License-Identifier: AGPL-3.0-only
// A sketch on the plane through three points clicked on the part: the third
// opens it, facing the viewer whichever way round they were clicked, and a
// third in line with the first two is asked for again.

import { beforeEach, describe, expect, it } from 'vitest'
import type { Vec3 } from '../../../src/core/types'
import { useReverse } from '../state/reStore'

const re = () => useReverse.getState()
const tap = (...points: Vec3[]) => points.map((p) => re().addSketchPoint(p, [0, 0, 1]))

beforeEach(() => useReverse.setState({ sketchDraft: null, sketchPick: null }))

describe('a sketch through three points', () => {
  it('opens on their plane at the third, facing the viewer either way round', () => {
    for (const order of [[0, 1, 2], [2, 1, 0]]) {
      const p: Vec3[] = [[0, 0, -290], [10, 0, -290], [0, 10, -280]]
      re().startSketchPick('points')
      tap(...order.map((i) => p[i]))
      expect(re().sketchPick).toBeNull()
      const { frame, plane } = re().sketchDraft!
      expect(plane.kind).toBe('fitted')
      expect(frame.normal[2]).toBeCloseTo(Math.SQRT1_2, 6)
      for (const q of p) expect(q.reduce((n, v, i) => n + (v - frame.origin[i]) * frame.normal[i], 0)).toBeCloseTo(0, 6)
      useReverse.setState({ sketchDraft: null })
    }
  })

  it('asks for another third where the three lie on a line, and takes the last back', () => {
    re().startSketchPick('points')
    const said = tap([0, 0, 0], [10, 0, 0], [20, 0, 0])
    expect(said[2]).toMatch(/one line/)
    expect(re().sketchDraft).toBeNull()
    expect(re().sketchPick).toMatchObject({ points: [[0, 0, 0], [10, 0, 0]] })
    re().undoSketchPoint()
    expect(re().sketchPick).toMatchObject({ points: [[0, 0, 0]] })
    // Another feature started puts the ask away.
    re().startFeature('extend')
    expect(re().sketchPick).toBeNull()
  })
})
