// SPDX-License-Identifier: AGPL-3.0-only
// Extend: a sheet carried on past its outer edges. A flat one grows by the
// distance, its corner filled when both edges there are pulled; a curved one
// goes on along its slope; one that fell short of a plane is cut by it after.
// An edge between two faces, and a strip that would fold over, say why not.

import { describe, expect, it, vi } from 'vitest'
import type { Vec3 } from '../../../src/core/types'
import { Builder } from '../core/build'
import type { EdgeInfo } from '../core/buildTypes'
import { cornerEdges, extendGrip } from '../core/extendGrip'
import type { Feature } from '../core/features'
import { ReKernel } from '../core/kernel'
import { foldsAt, splineThrough } from '../core/kernelExtend'
import { resolveFeatures } from '../core/resolve'
import { addEntity, emptySketch } from '../core/sketch'
import { XY } from './reKit'

vi.setConfig({ testTimeout: 60_000 })

const kernelPromise = ReKernel.load()
const ctx = { sections: [], elements: [], modelCenter: [0, 0, 0] as Vec3 }

const sheetOf = (draw: (s: ReturnType<typeof emptySketch>) => void): Feature[] => {
  const sketch = emptySketch()
  draw(sketch)
  return [
    { id: 1, kind: 'sketch', name: 'Sketch 1', plane: { kind: 'world', axis: 'z', offset: 0 }, frame: XY, sketch, visible: true },
    { id: 2, kind: 'sheet', name: 'Sheet 1', sketchId: 1, from: 0, to: 10, visible: true },
  ]
}
const flat = sheetOf((s) => addEntity(s, { kind: 'line', a: [0, 0], b: [20, 0], construction: false }))
/** A quarter of a cylinder of radius 10 about z. */
const round = sheetOf((s) => addEntity(s, { kind: 'arc', c: [0, 0], r: 10, start: 0, sweep: Math.PI / 2, construction: false }))

const extend = (edges: EdgeInfo[], distance: number, id = 3): Feature => ({ id, kind: 'extend', name: `Extend ${id}`, body: 2, edges: edges.map((e) => e.fingerprint), distance, visible: true })

async function built(features: Feature[]) {
  const builder = new Builder(await kernelPromise)
  const run = (f: Feature[]) => builder.build(resolveFeatures(f, ctx, () => []), () => undefined)
  const { bodies } = run(features)
  return { builder, run, body: bodies.at(-1)! }
}
const box = (p: ArrayLike<number>) => [0, 1, 2].map((k) => Array.from(p).filter((_, i) => i % 3 === k)).map((v) => [Math.min(...v), Math.max(...v)])
const at = (edges: readonly EdgeInfo[], mid: Vec3) => edges.find((e) => Math.hypot(...e.fingerprint.mid.map((v, i) => v - mid[i])) < 0.01)!

describe('a surface extended', () => {
  it('grows a flat sheet past one edge, and fills the corner between two', async () => {
    const { builder, run, body } = await built(flat)
    const edges = body.topology.edges
    const right = at(edges, [20, 0, 5])
    const one = run([...flat, extend([right], 7)])
    expect(one.results.at(-1)).toMatchObject({ status: 'ok' })
    const b1 = box(one.bodies.at(-1)!.mesh.positions)
    expect(b1[0]).toEqual([expect.closeTo(0, 4), expect.closeTo(27, 4)])
    expect(b1[2]).toEqual([expect.closeTo(0, 4), expect.closeTo(10, 4)])
    expect(one.bodies.at(-1)!.surface).toBe(true)
    // The corner names both its edges.
    const corner = cornerEdges(edges, [20, 0, 10])
    expect(corner).toHaveLength(2)
    const two = run([...flat, extend(corner, 7)]).bodies.at(-1)!
    // Four corners of a whole rectangle, the new one with them.
    const outer = two.topology.edges.filter((e) => e.faces.length === 1)
    expect(outer.reduce((n, e) => n + e.fingerprint.length, 0)).toBeCloseTo(2 * (27 + 17), 3)
    expect(two.topology.edges.flatMap((e) => e.ends).some((p) => Math.hypot(p[0] - 27, p[1], p[2] - 17) < 1e-3)).toBe(true)
    // All four edges at once.
    expect(box(run([...flat, extend([...edges], 3)]).bodies.at(-1)!.mesh.positions).map((v) => v.map((x) => Math.round(x * 1e3) / 1e3 + 0))).toEqual([[-3, 23], [0, 0], [-3, 13]])
    builder.dispose()
  })

  it('carries a curved sheet on along its slope, and goes on being cut and extended', async () => {
    const { builder, run, body } = await built(round)
    const end = at(body.topology.edges, [10, 0, 5])
    const top = body.topology.edges.find((e) => Math.abs(e.fingerprint.mid[2] - 10) < 1e-6)!
    const longer = run([...round, extend([end], 6)])
    // Off the end of the arc at (10, 0) the slope runs down y.
    expect(box(longer.bodies.at(-1)!.mesh.positions)[1][0]).toBeCloseTo(-6, 3)
    const both = run([...round, extend([end, top], 6)])
    expect(both.results.at(-1)).toMatchObject({ status: 'ok' })
    expect(both.bodies.at(-1)!.topology.edges.flatMap((e) => e.ends).some((p) => Math.hypot(p[0] - 10, p[1] + 6, p[2] - 16) < 1e-3)).toBe(true)
    // The plane y = −3, which the sheet fell short of, cuts it now.
    const cut = run([...round, extend([end], 6), { id: 4, kind: 'trim', name: 'Trim 1', tools: [{ kind: 'body', id: 2 }], tolerance: 0.3, overlap: 0.5, hand: { planes: [{ kind: 'world', axis: 'y', offset: -3 }], away: [[10, -5, 5]] }, visible: true }])
    expect(cut.results.at(-1)).toMatchObject({ status: 'ok' })
    expect(box(cut.bodies.find((b) => b.id === 4)!.mesh.positions)[1][0]).toBeCloseTo(-3, 3)
    // The seam it left is no outer edge.
    const seam = longer.bodies.at(-1)!.topology.edges.find((e) => e.faces.length > 1)!
    expect(run([...round, extend([end], 6), extend([seam], 2, 5)]).results.at(-1)).toMatchObject({ status: 'failed', message: expect.stringMatching(/outer edges/) })
    builder.dispose()
  })

  it('stands its arrow off the sheet, and out between two edges at their corner', async () => {
    const { builder, body } = await built(flat)
    const edges = body.topology.edges
    const one = extendGrip(body.mesh, [at(edges, [20, 0, 5])], 4)!
    expect(one.run).toBeCloseTo(1, 6)
    expect(one.grip.position).toEqual([expect.closeTo(24, 4), expect.closeTo(0, 4), expect.closeTo(5, 4)])
    const two = extendGrip(body.mesh, cornerEdges(edges, [20, 0, 10]), 4)!
    expect(two.run).toBeCloseTo(Math.SQRT2, 5)
    expect(two.grip.position).toEqual([expect.closeTo(24, 4), expect.closeTo(0, 4), expect.closeTo(14, 4)])
    builder.dispose()
  })

  it('says how far an edge that curves in can run, and draws the spline through its points', () => {
    // The rim of a hole of radius 5, run to its middle.
    const rim = Array.from({ length: 33 }, (_, i) => {
      const t = (i / 32) * Math.PI
      return { at: [5 * Math.cos(t), 5 * Math.sin(t), 0] as Vec3, along: [-Math.sin(t), Math.cos(t), 0] as Vec3, out: [-Math.cos(t), -Math.sin(t), 0] as Vec3 }
    })
    expect(foldsAt(rim)).toBeCloseTo(4.9, 2)
    expect(foldsAt(rim.map((r) => ({ ...r, out: r.out.map((v) => -v) as Vec3 })))).toBe(Infinity)
    const ts = rim.map((_, i) => i)
    const { knots, times, poles } = splineThrough([rim.map((r) => r.at)], ts)
    expect(times.reduce((a, b) => a + b, 0)).toBe(poles[0].length + 4)
    expect(knots).toHaveLength(times.length)
    expect(poles[0][0]).toEqual(rim[0].at)
  })
})
