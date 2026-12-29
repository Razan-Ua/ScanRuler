// SPDX-License-Identifier: AGPL-3.0-only
// Trim by hand: surfaces cut where they cross each other and by planes that
// only cut, every piece staying but the ones taken away. A curved skin cut
// by a plane loses the half clicked and brings it back; the point a click
// is kept as still names its half once the plane has moved; walls crossing
// lose their overshoot, sewn along their seams, and with two lids close into
// the solid between them. The scan is never read.

import { describe, expect, it, vi } from 'vitest'
import type { Vec3 } from '../../../src/core/types'
import { Builder } from '../core/build'
import type { BuildStep } from '../core/buildSteps'
import type { Feature, PlaneRef } from '../core/features'
import { ReKernel } from '../core/kernel'
import { resolveFeatures } from '../core/resolve'
import { addEntity, emptySketch } from '../core/sketch'
import { XY } from './reKit'

vi.setConfig({ testTimeout: 60_000 })

const kernelPromise = ReKernel.load()

function lineSketch(a: [number, number], b: [number, number]) {
  const sketch = emptySketch()
  addEntity(sketch, { kind: 'line', a, b, construction: false })
  return sketch
}

/** An upright sheet through a line, from z −10 to 10. */
function wall(id: number, a: [number, number], b: [number, number]): Feature[] {
  return [
    { id, kind: 'sketch', name: `Sketch ${id}`, plane: { kind: 'world', axis: 'z', offset: 0 }, frame: XY, sketch: lineSketch(a, b), visible: true },
    { id: id + 1, kind: 'sheet', name: `Sheet ${id + 1}`, sketchId: id, from: -10, to: 10, visible: true },
  ]
}

const trim = (id: number, bodies: number[], planes: PlaneRef[], away: Vec3[]): Feature => ({ id, kind: 'trim', name: `Trim ${id}`, tools: bodies.map((b) => ({ kind: 'body', id: b })), tolerance: 0.3, overlap: 0.5, hand: { planes, away }, visible: true })

const ctx = { sections: [], elements: [], modelCenter: [0, 0, 0] as Vec3 }
const atX = (offset: number): PlaneRef => ({ kind: 'world', axis: 'x', offset })

describe('a trim by hand', () => {
  it('cuts a surface by a plane and takes away the piece named, wherever the plane moves to', async () => {
    const k = await kernelPromise
    const builder = new Builder(k)
    const base = wall(1, [-20, 0], [20, 0])
    const steps = (f: Feature[]) => resolveFeatures(f, ctx, () => [])
    builder.build(steps(base), () => undefined)
    const preview = (planes: PlaneRef[], away: Vec3[]) => builder.preview(steps([...base, trim(9, [2], planes, away)]).at(-1) as Extract<BuildStep, { kind: 'trim' }>, undefined)
    const whole = preview([atX(5)], [])
    expect(whole.pieces).toHaveLength(2)
    expect(whole.pieces!.every((p) => p.by.length === 0)).toBe(true)
    const right = whole.pieces!.find((p) => p.at[0] > 5)!
    const cut = preview([atX(5)], [right.at])
    expect(cut.pieces!.map((p) => p.by.length > 0 === p.at[0] > 5)).toEqual([true, true])
    expect(cut.trim).toMatchObject({ faces: 2, kept: 1, closed: false })
    // Both gone: the pieces stay on show, to bring one back.
    const none = preview([atX(5)], whole.pieces!.map((p) => p.at))
    expect(none.pieces).toHaveLength(2)
    expect(none.trim!.kept).toBe(0)
    // Built, and built again with the plane moved: the same half goes.
    for (const x of [5, 0]) {
      const { results, bodies } = builder.build(steps([...base, trim(9, [2], [atX(x)], [right.at])]), () => undefined)
      expect(results.at(-1)).toMatchObject({ status: 'ok' })
      const b = bodies.find((y) => y.id === 9)!
      const xs = Array.from(b.mesh.positions).filter((_, i) => i % 3 === 0)
      expect(Math.max(...xs)).toBeCloseTo(x, 3)
      expect(Math.min(...xs)).toBeCloseTo(-20, 3)
    }
    // A build with nothing left of it says so.
    expect(builder.build(steps([...base, trim(9, [2], [atX(5)], whole.pieces!.map((p) => p.at))]), () => undefined).results.at(-1)).toMatchObject({ status: 'failed', message: expect.stringMatching(/bring one back/) })
    builder.dispose()
  })

  it('reaches a part lying far from zero with a plane through zero', async () => {
    const builder = new Builder(await kernelPromise)
    const base = wall(1, [-20, 900], [20, 900])
    const steps = (f: Feature[]) => resolveFeatures(f, ctx, () => [])
    builder.build(steps(base), () => undefined)
    expect(builder.preview(steps([...base, trim(9, [2], [atX(5)], [])]).at(-1) as Extract<BuildStep, { kind: 'trim' }>, undefined).pieces).toHaveLength(2)
    builder.dispose()
  })

  it('cuts crossing surfaces by each other, and closes a solid of what is left', async () => {
    const k = await kernelPromise
    const builder = new Builder(k)
    const steps = (f: Feature[]) => resolveFeatures(f, ctx, () => [])
    // Three walls crossing past their corners in a triangle: a tube.
    const base = [...wall(1, [-20, 0], [20, 0]), ...wall(3, [-15, -5], [5, 20]), ...wall(5, [15, -5], [-5, 20])]
    builder.build(steps(base), () => undefined)
    const step = (away: Vec3[]) => steps([...base, trim(9, [2, 4, 6], [], away)]).at(-1) as Extract<BuildStep, { kind: 'trim' }>
    const all = builder.preview(step([]), undefined).pieces!
    // Each wall in three: past one corner, between them, past the other.
    expect(all).toHaveLength(9)
    const apex = 13.75
    const inside = (p: Vec3) => p[1] > -0.01 && p[1] < apex + 0.01 && Math.abs(p[0]) < 11.01 - (p[1] * 11) / apex + 0.01
    const over = all.filter((p) => !inside(p.at)).map((p) => p.at)
    expect(over).toHaveLength(6)
    const left = builder.preview(step(over), undefined)
    expect(left.trim).toMatchObject({ faces: 9, kept: 3, closed: false, nonManifoldEdges: [] })
    // Open along the two triangles at its ends only: the seams are sewn.
    expect(left.trim!.openEdges).toHaveLength(6)
    // Two lids across it, lying flat: with their rims gone too, a prism.
    const flat = { origin: [0, 0, 0] as Vec3, normal: [0, -1, 0] as Vec3, basisU: [1, 0, 0] as Vec3, basisV: [0, 0, 1] as Vec3 }
    const lid = (id: number, z: number): Feature[] => [
      { id, kind: 'sketch', name: `Sketch ${id}`, plane: { kind: 'fitted', frame: flat }, frame: flat, sketch: lineSketch([-25, z], [25, z]), visible: true },
      { id: id + 1, kind: 'sheet', name: `Sheet ${id + 1}`, sketchId: id, from: 10, to: -25, visible: true },
    ]
    const boxed = [...base, ...lid(11, 5), ...lid(13, -5)]
    builder.build(steps(boxed), () => undefined)
    const shut = (away: Vec3[]) => builder.preview(steps([...boxed, trim(20, [2, 4, 6, 12, 14], [], away)]).at(-1) as Extract<BuildStep, { kind: 'trim' }>, undefined)
    const within = (p: Vec3) => inside(p) && Math.abs(p[2]) < 5.01
    const prism = shut(shut([]).pieces!.filter((p) => !within(p.at)).map((p) => p.at))
    expect(prism.trim).toMatchObject({ kept: 5, closed: true })
    expect(prism.volume).toBeCloseTo(11 * apex * 10, 1)
    builder.dispose()
  })
})
