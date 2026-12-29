// SPDX-License-Identifier: AGPL-3.0-only
// A freeform surface through a region that bends round past one height
// field: the side of a handle, S-curved along its length. No plane has
// all of it under it, so the fit over a plane runs away — but such a
// region bends mostly one way. Its points are looked at along the axis
// they bend about, where they draw a curve; the curve (the spine) is laid
// straight, the points with it, the height field fitted over the flat
// strip, and the surface bent back along the spine. One smooth face, not
// patches with seams. A region that bends both ways — a ball, a closed
// tube — does not come out flatter for it, and is left refused.

import { principalFrame } from '../../../src/core/deviation/prealign'
import { symmetricEigen3 } from '../../../src/core/fit/linalg'
import type { Vec3 } from '../../../src/core/types'
import type { SurfaceFitParams } from './features'
import { fitSurfaceReported, gridOf, HEIGHT_FIELD_DEG, normalSpread, pointNormals, type Stray, type SurfaceFitResult } from './surfaceFit'

/** A region is unrolled only where its normals turn at least this far from
 *  its plane's, degrees, and where unrolling takes this much off it. */
const BENT_DEG = 25
const FLATTER_DEG = 10
/** The spine's nodes, and the rounds the points are laid on it again. */
const SPINE_NODES = 24
const SPINE_ROUNDS = 6
/** Cells across the region the points are ordered along the bend by. */
const ORDER_CELLS = 50
/** The least a strip of the surface may shrink to where it lies inside
 *  the bend, as a share of the spine's: at nought it folds over. */
const FOLD_LIMIT = 0.15
/** The most a fit may miss its points by, RMS, as a share of its region's
 *  longer side, and be taken for a surface of them. */
const MISS_SHARE = 0.01

type P2 = [number, number]

/** A natural cubic spline through points in the plane, carried straight on
 *  past its ends — where its curvature is nought, so nothing kinks. */
class Spine {
  readonly t: number[]
  private readonly m: [number[], number[]]
  constructor(private readonly p: P2[]) {
    this.t = [0]
    for (let i = 1; i < p.length; i++) this.t.push(this.t[i - 1] + Math.max(1e-9, Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])))
    this.m = [this.bends(0), this.bends(1)]
  }

  get length(): number {
    return this.t[this.t.length - 1]
  }

  /** The second derivatives at the nodes (Thomas's algorithm). */
  private bends(k: 0 | 1): number[] {
    const { t, p } = this
    const n = p.length
    const c = new Array<number>(n).fill(0)
    const d = new Array<number>(n).fill(0)
    for (let i = 1; i < n - 1; i++) {
      const a = t[i] - t[i - 1], b = t[i + 1] - t[i]
      const rhs = 6 * ((p[i + 1][k] - p[i][k]) / b - (p[i][k] - p[i - 1][k]) / a)
      const w = 2 * (a + b) - a * c[i - 1]
      c[i] = b / w
      d[i] = (rhs - a * d[i - 1]) / w
    }
    for (let i = n - 2; i > 0; i--) d[i] -= c[i] * d[i + 1]
    return d
  }

  /** Point, first and second derivative at s. */
  at(s: number): { q: P2; d: P2; dd: P2 } {
    const { t, p, m } = this
    const c = Math.max(0, Math.min(this.length, s))
    let lo = 0, hi = t.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (t[mid] <= c) lo = mid
      else hi = mid
    }
    const w = t[hi] - t[lo], a = (t[hi] - c) / w, b = 1 - a
    const q: P2 = [0, 0], d: P2 = [0, 0], dd: P2 = [0, 0]
    for (const k of [0, 1] as const) {
      const ma = m[k][lo], mb = m[k][hi]
      d[k] = (p[hi][k] - p[lo][k]) / w + (w / 6) * ((1 - 3 * a * a) * ma + (3 * b * b - 1) * mb)
      q[k] = a * p[lo][k] + b * p[hi][k] + ((a ** 3 - a) * ma + (b ** 3 - b) * mb) * (w * w) / 6 + d[k] * (s - c)
      dd[k] = s === c ? a * ma + b * mb : 0
    }
    return { q, d, dd }
  }

  /** The points laid on the spine: how far along it, and how far off to
   *  its left. */
  lay(xy: Float64Array): { s: Float64Array; h: Float64Array } {
    const n = xy.length / 2
    const s = new Float64Array(n), h = new Float64Array(n)
    const steps = (this.t.length - 1) * 8
    const line = Array.from({ length: steps + 1 }, (_, i) => this.at((this.length * i) / steps).q)
    for (let i = 0; i < n; i++) {
      const x = xy[i * 2], y = xy[i * 2 + 1]
      let best = Infinity, near = 0
      line.forEach((q, j) => {
        const d = (q[0] - x) ** 2 + (q[1] - y) ** 2
        if (d < best) [best, near] = [d, j]
      })
      let at = (this.length * near) / steps
      for (let round = 0; round < 8; round++) {
        const { q, d, dd } = this.at(at)
        const rx = x - q[0], ry = y - q[1]
        const dd2 = d[0] * d[0] + d[1] * d[1]
        const slope = Math.max(0.2 * dd2, dd2 - rx * dd[0] - ry * dd[1])
        const move = (rx * d[0] + ry * d[1]) / slope
        at += move
        if (Math.abs(move) < 1e-9) break
      }
      const { q, d } = this.at(at)
      s[i] = at
      h[i] = (-(x - q[0]) * d[1] + (y - q[1]) * d[0]) / Math.hypot(d[0], d[1])
    }
    return { s, h }
  }
}

/** How far along the bend each point lies, roughly: the shortest way to it
 *  from one end through the cells the points fill. Short hops are cheap
 *  and long ones dear, so gaps in a marking are crossed, and a bend is
 *  followed rather than cut across. */
function orderAlong(xy: Float64Array): Float64Array {
  const n = xy.length / 2
  const lo: P2 = [Infinity, Infinity], hi: P2 = [-Infinity, -Infinity]
  for (let i = 0; i < n; i++) for (const k of [0, 1] as const) {
    lo[k] = Math.min(lo[k], xy[i * 2 + k])
    hi[k] = Math.max(hi[k], xy[i * 2 + k])
  }
  const cell = Math.max(hi[0] - lo[0], hi[1] - lo[1], 1e-9) / ORDER_CELLS
  const index = new Map<number, number>()
  const cells: { x: number; y: number; n: number }[] = []
  const of = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const key = Math.floor((xy[i * 2] - lo[0]) / cell) * (ORDER_CELLS + 2) + Math.floor((xy[i * 2 + 1] - lo[1]) / cell)
    let c = index.get(key)
    if (c === undefined) {
      c = cells.push({ x: 0, y: 0, n: 0 }) - 1
      index.set(key, c)
    }
    of[i] = c
    cells[c].x += xy[i * 2]
    cells[c].y += xy[i * 2 + 1]
    cells[c].n++
  }
  for (const c of cells) {
    c.x /= c.n
    c.y /= c.n
  }
  const from = (start: number) => {
    const cost = new Float64Array(cells.length).fill(Infinity)
    const way = new Float64Array(cells.length)
    const done = new Uint8Array(cells.length)
    cost[start] = 0
    for (;;) {
      let a = -1
      for (let i = 0; i < cells.length; i++) if (!done[i] && (a < 0 || cost[i] < cost[a])) a = i
      if (a < 0) return way
      done[a] = 1
      for (let b = 0; b < cells.length; b++) {
        if (done[b]) continue
        const d = Math.hypot(cells[a].x - cells[b].x, cells[a].y - cells[b].y)
        const c = cost[a] + Math.max(d, (d * d) / (2 * cell))
        if (c < cost[b]) {
          cost[b] = c
          way[b] = way[a] + d
        }
      }
    }
  }
  const furthest = (way: Float64Array) => way.reduce((best, w, i) => (w > way[best] ? i : best), 0)
  const way = from(furthest(from(0)))
  return Float64Array.from(of, (c) => way[c])
}

/** The spine through the points in their order along the bend: the mean of
 *  each stretch, evened once, a stretch with no points passed over. */
function spineOf(xy: Float64Array, s: Float64Array): Spine | null {
  let lo = Infinity, hi = -Infinity
  for (const x of s) {
    lo = Math.min(lo, x)
    hi = Math.max(hi, x)
  }
  const sum = Array.from({ length: SPINE_NODES }, () => [0, 0, 0])
  for (let i = 0; i < s.length; i++) {
    const b = sum[Math.min(SPINE_NODES - 1, Math.floor(((s[i] - lo) / Math.max(hi - lo, 1e-9)) * SPINE_NODES))]
    b[0] += xy[i * 2]
    b[1] += xy[i * 2 + 1]
    b[2]++
  }
  const p = sum.filter((b) => b[2] > 0).map((b): P2 => [b[0] / b[2], b[1] / b[2]])
  if (p.length < 6) return null
  return new Spine(p.map((q, i): P2 => (i === 0 || i === p.length - 1 ? q : [0, 1].map((k) => (p[i - 1][k] + 2 * q[k] + p[i + 1][k]) / 4) as P2)))
}

/** Whether a fit lies far off its points for its size: flat through a bend
 *  Auto's pilot net read as noise, or — unrolled — through more than one
 *  surface, a side marked with the wall beside it. */
export function missesPoints(fit: SurfaceFitResult, params: SurfaceFitParams): boolean {
  const reach = Math.max(fit.uRange[1] - fit.uRange[0], fit.vRange[1] - fit.vRange[0]) / (1 + Math.max(0, params.expandPct) / 100)
  return fit.rms > MISS_SHARE * reach
}

export interface UnrolledFit {
  /** The fit over the flat strip: x along the spine, y along the axis the
   *  region bends about, z off the spine. Its frame is not the part's. */
  flat: SurfaceFitResult
  /** The surface sampled for the kernel, in the part's frame. */
  grid: (perSpan?: number) => { points: Float64Array; rows: number; cols: number }
  worst: { at: Vec3; off: number }[]
  dropped: number
  strays?: Stray[]
}

/** The region fitted unrolled, or null where that does not help: it does
 *  not bend that far, does not come out flatter, its fit runs away all the
 *  same or misses its points, or the surface would fold over inside the bend. */
export function fitUnrolled(xyz: Float32Array | Float64Array, params: SurfaceFitParams): UnrolledFit | null {
  const n = Math.floor(xyz.length / 3)
  if (n < 50) return null
  const { centroid: c, axes } = principalFrame(xyz)
  const before = normalSpread(xyz, axes[2]).p95
  if (before < BENT_DEG) return null
  // The axis it bends about: the way its normals point least.
  const m = new Float64Array(9)
  for (const q of pointNormals(xyz)) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m[a * 3 + b] += q[a] * q[b]
  const e = symmetricEigen3(m).vectors
  const [axis, ex] = [e[0], e[1]]
  const ey: Vec3 = [axis[1] * ex[2] - axis[2] * ex[1], axis[2] * ex[0] - axis[0] * ex[2], axis[0] * ex[1] - axis[1] * ex[0]]
  const xy = new Float64Array(n * 2)
  const along = new Float64Array(n)
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const d = xyz[i * 3 + k] - c[k]
    xy[i * 2] += d * ex[k]
    xy[i * 2 + 1] += d * ey[k]
    along[i] += d * axis[k]
  }
  let spine = spineOf(xy, orderAlong(xy))
  for (let round = 0; spine && round < SPINE_ROUNDS; round++) spine = spineOf(xy, spine.lay(xy).s)
  if (!spine) return null
  const { s, h } = spine.lay(xy)
  const flatXyz = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) flatXyz.set([s[i], along[i], h[i]], i * 3)
  const up: Vec3 = [0, 0, 1]
  const after = normalSpread(flatXyz, up).p95
  if (after > HEIGHT_FIELD_DEG || after > before - FLATTER_DEG) return null
  let reported: ReturnType<typeof fitSurfaceReported>
  try {
    reported = fitSurfaceReported(flatXyz, { ...params, normal: up })
  } catch {
    // The refusal over the plane is the one the caller answers with.
    return null
  }
  const line = spine
  const bend = (x: number, y: number, z: number): Vec3 => {
    const { q, d } = line.at(x)
    const len = Math.hypot(d[0], d[1])
    const a = q[0] - (z * d[1]) / len, b = q[1] + (z * d[0]) / len
    return [0, 1, 2].map((k) => c[k] + a * ex[k] + b * ey[k] + y * axis[k]) as Vec3
  }
  const { fit, worst, dropped, strays } = reported
  if (missesPoints(fit, params)) return null
  const flatGrid = gridOf(fit).points
  for (let i = 0; i < flatGrid.length; i += 3) {
    const { d, dd } = line.at(flatGrid[i])
    const curvature = (d[0] * dd[1] - d[1] * dd[0]) / Math.hypot(d[0], d[1]) ** 3
    if (1 - curvature * flatGrid[i + 2] < FOLD_LIMIT) return null
  }
  return {
    flat: fit,
    grid: (perSpan) => {
      const g = gridOf(fit, perSpan)
      for (let i = 0; i < g.points.length; i += 3) g.points.set(bend(g.points[i], g.points[i + 1], g.points[i + 2]), i)
      return g
    },
    worst: worst.map((w) => ({ at: bend(...w.at), off: w.off })),
    dropped,
    ...(strays ? { strays: strays.map((x) => ({ ...x, box: bentBox(x.box, bend) })) } : {}),
  }
}

/** The box in the part's frame round a box of the flat strip. */
function bentBox(box: Stray['box'], bend: (x: number, y: number, z: number) => Vec3): Stray['box'] {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i <= 16; i++) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
    bend(box.min[0] + ((box.max[0] - box.min[0]) * i) / 16, y, z).forEach((x, k) => {
      min[k] = Math.min(min[k], x)
      max[k] = Math.max(max[k], x)
    })
  }
  return { min, max }
}
