// SPDX-License-Identifier: AGPL-3.0-only
// A region that bends round past one height field — the S-curved side of a
// handle, marked in patches along its length — comes out as one smooth
// face, fitted unrolled along its bend; one that bends both ways is
// refused as before.
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../../../src/core/types'
import { Builder } from '../core/build'
import type { Feature } from '../core/features'
import { ReKernel } from '../core/kernel'
import { DEFAULT_SURFACE_FIT, fitSurfaceReported } from '../core/surfaceFit'
import { fitUnrolled } from '../core/surfaceUnroll'
import { build } from './reKit'

const kernelPromise = ReKernel.load()

/** A handle's side: an arc of `turn` degrees at radius 18, then a long
 *  gentle counter-bend at radius 150, 14 mm wide, crowned by 0.6 mm, with a
 *  ragged edge and a gap across it as the Smart tool marks one. Turned in
 *  space so no axis is the bend's. `on` measures a point's distance off it. */
function handle(turn: number, noise = 0.03) {
  const a1 = (turn * Math.PI) / 180, r1 = 18, r2 = 150, l1 = r1 * a1, l2 = 60
  const line = (s: number) => {
    const a = Math.min(s, l1) / r1
    let x = r1 * Math.sin(a), y = r1 * (1 - Math.cos(a)), t = a
    if (s > l1) {
      const b = (s - l1) / r2
      x += r2 * (Math.sin(a1) - Math.sin(a1 - b))
      y += r2 * (Math.cos(a1 - b) - Math.cos(a1))
      t = a1 - b
    }
    return { x, y, t }
  }
  const at = (s: number, w: number, off = 0): Vec3 => {
    const { x, y, t } = line(s)
    const h = 0.6 * (1 - (w / 7) ** 2) + off
    const p = [x - h * Math.sin(t), y + h * Math.cos(t), w]
    const [c, d] = [Math.cos(0.7), Math.sin(0.7)]
    const q = [p[0], c * p[1] - d * p[2], d * p[1] + c * p[2]]
    return [c * q[0] - d * q[2] + 100, q[1] + 30, d * q[0] + c * q[2] - 250]
  }
  const pts: number[] = []
  let k = 0
  for (let s = 0; s <= l1 + l2; s += 0.5) {
    if (s > l1 + 5 && s < l1 + 8) continue
    const edge = 6 + Math.sin(s / 3)
    for (let w = -edge; w <= edge; w += 0.5) pts.push(...at(s, w, noise * Math.sin(12.9898 * ++k) * Math.cos(78.233 * k)))
  }
  const truth: Vec3[] = []
  for (let s = 0; s <= l1 + l2; s += 3) for (let w = -5; w <= 5; w += 2.5) truth.push(at(s, w))
  return { xyz: Float64Array.from(pts), truth }
}

async function fitted(xyz: Float64Array, fit: object = {}) {
  const builder = new Builder(await kernelPromise)
  const positions = Float32Array.from(xyz)
  builder.setScan(null, positions)
  const region = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
  const f = { id: 1, kind: 'surface', name: 'Surface 1', region, fit: { ...DEFAULT_SURFACE_FIT, ...fit }, visible: true } as unknown as Feature
  const out = await build(builder, [f])
  builder.dispose()
  return { result: out.results[0], body: out.bodies[0] }
}

describe('a surface through a region that bends round', () => {
  for (const turn of [100, 130, 170]) {
    it(`is one face on the scan round a ${turn}° bend`, async () => {
      const { xyz, truth } = handle(turn)
      expect(() => fitSurfaceReported(xyz, DEFAULT_SURFACE_FIT)).toThrow(/runs away from its points/)
      const un = fitUnrolled(xyz, DEFAULT_SURFACE_FIT)
      expect(un).not.toBeNull()
      expect(un!.flat.rms).toBeLessThan(0.05)
      // The surface as sampled passes by the handle's true side everywhere.
      const g = un!.grid.points
      let worst = 0
      for (const t of truth) {
        let best = Infinity
        for (let i = 0; i < g.length; i += 3) best = Math.min(best, Math.hypot(g[i] - t[0], g[i + 1] - t[1], g[i + 2] - t[2]))
        worst = Math.max(worst, best)
      }
      expect(worst).toBeLessThan(1.6)
      const { result, body } = await fitted(xyz)
      expect(result.message).toBeUndefined()
      expect(result.status).toBe('ok')
      expect(result.surface!.rms).toBeLessThan(0.05)
      expect(body.surface).toBe(true)
      expect(body.faces).toBe(1)
      // Its worst points are given where they are on the scan.
      for (const w of result.surface!.worst!) {
        let best = Infinity
        for (let i = 0; i < xyz.length; i += 3) best = Math.min(best, Math.hypot(xyz[i] - w.at[0], xyz[i + 1] - w.at[1], xyz[i + 2] - w.at[2]))
        expect(best).toBeLessThan(0.02)
      }
    })
  }

  it('leaves out scraps of other faces marked beside it, at any margin', async () => {
    // As Smart marks a scanned handle: a click takes a scrap of the end
    // face with the wall, and one of the wall behind it.
    const { xyz } = handle(100)
    const n = xyz.length / 3
    const wall: number[] = [...xyz]
    const line: Vec3[] = [[0, 0, 0], [0, 0, 0]]
    // The end's frame, read off the last two stretches.
    const mean = (from: number, to: number) => [0, 1, 2].map((k) => {
      let sum = 0
      for (let i = from; i < to; i++) sum += xyz[i * 3 + k]
      return sum / (to - from)
    }) as Vec3
    line[0] = mean(n - 120, n - 80)
    line[1] = mean(n - 24, n)
    const d = line[1].map((x, k) => x - line[0][k])
    const len = Math.hypot(...d)
    const speck = (along: number, step: Vec3) => {
      for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) wall.push(...line[1].map((x, k) => x + (d[k] / len) * along + step[k] * (4 + a * 0.4) + (k === 2 ? b * 0.4 : 0)))
    }
    speck(3, [0, 1, 0])
    speck(-25, [0, 1.5, 0])
    const points = Float64Array.from(wall)
    for (const expandPct of [0, 5, 35]) {
      const un = fitUnrolled(points, { ...DEFAULT_SURFACE_FIT, expandPct })
      expect(un).not.toBeNull()
      expect(un!.flat.rms).toBeLessThan(0.15)
      const { result, body } = await fitted(points, { expandPct })
      expect(result.message).toBeUndefined()
      expect(body.faces).toBe(1)
    }
  })

  it('is not laid flat through the bend where the fit over a plane does not run away', async () => {
    // A whole marking of a longer bend, no gap in it: the plane's fit came
    // out 4 mm off its points and was taken for good.
    const xyz: number[] = []
    for (let a = 0; a <= 150; a += 1) for (let w = -7; w <= 7; w += 0.7) {
      const t = (a * Math.PI) / 180
      xyz.push(22 * Math.sin(t), -22 * Math.cos(t), w)
    }
    const points = Float64Array.from(xyz)
    const { result } = await fitted(points, { net: { u: 4, v: 4 }, smoothness: 1 })
    expect(result.status).toBe('ok')
    expect(result.surface!.rms).toBeLessThan(0.1)
  })

  it('is refused still where a height direction was asked for', async () => {
    const { result } = await fitted(handle(130).xyz, { normal: [0, 0, 1] })
    expect(result.status).toBe('failed')
    expect(result.message).toMatch(/runs away from its points/)
  })

  it('is not unrolled where it bends both ways, or hardly at all', () => {
    const ball: number[] = []
    for (let i = 0; i < 4000; i++) {
      const z = 1 - (2 * i + 1) / 4000, a = i * 2.399963
      ball.push(20 * Math.sqrt(1 - z * z) * Math.cos(a), 20 * Math.sqrt(1 - z * z) * Math.sin(a), 20 * z)
    }
    expect(fitUnrolled(Float64Array.from(ball), DEFAULT_SURFACE_FIT)).toBeNull()
    const flat: number[] = []
    for (let x = 0; x < 60; x++) for (let y = 0; y < 30; y++) flat.push(x, y, (x * x) / 200)
    expect(fitUnrolled(Float64Array.from(flat), DEFAULT_SURFACE_FIT)).toBeNull()
  })
})
