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
import { basisFunctions, carriedHeight, clampedKnots, findSpan, fitSurface, fitSurfaceReported, greville, GRID_PER_SPAN, HEIGHT_FIELD_DEG, normalSpread, pointNormals, type Stray, type SurfaceFitResult } from './surfaceFit'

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

/** A marking's patches are told apart by gaps of this many spacings. One is
 *  the surface's where this share of it lies on the largest one's bend:
 *  within so many times its own reach off the spine, and past its ends by
 *  no more than this share of its length. */
const GAP_SPACINGS = 3
const ON_SHARE = 0.9
const ON_REACH = 2
const ON_PAST = 0.5
/** The least of a region its largest patch must be to lead the rest. */
const LEAD_SHARE = 0.5
/** A patch off the lead's bend is tried with the rest all the same where it
 *  is this share of the region: past a corner the lead stops short of. */
const PIECE_SHARE = 0.05
/** The margins a flat fit that runs away in its own is fitted with instead,
 *  %, and carried on from; and how soon the slope at its edge eases off
 *  there, as a share of the strip's longer side. */
const NARROWER = [5, 0]
const EASE_SHARE = 0.04
/** What a flat fit that runs away at its margin is tried again with: its
 *  net's spans, as shares of the first's, stiffer each time. */
const COARSER = [0.7, 0.5, 0.35, 0.2]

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

/** A cubic B-spline surface by its poles, row-major and flat, and its
 *  clamped knots along the rows and the columns. */
export interface SplineNet {
  poles: Float64Array
  rows: number
  cols: number
  knotsU: Float64Array
  knotsV: Float64Array
}

export interface UnrolledFit {
  /** The fit over the flat strip: x along the spine, y along the axis the
   *  region bends about, z off the spine. Its frame is not the part's. */
  flat: SurfaceFitResult
  /** The surface as the kernel takes it, in the part's frame: points on
   *  it, a cell of the grid each, and the poles of the cubic B-spline
   *  through them. The kernel's own surface through a grid of points
   *  (ReKernel.surfaceThrough) swung thousands of kilometres off one that
   *  was bent back, however dense. */
  grid: { points: Float64Array; rows: number; cols: number }
  net: SplineNet
  worst: { at: Vec3; off: number }[]
  dropped: number
  strays?: Stray[]
}

/** The strip a region unrolls to: its spine and the points laid on it, or
 *  null where it does not bend that far or come out flatter. */
interface Strip {
  spine: Spine
  xyz: Float64Array
  /** From the part's frame to the one the spine is drawn in, and back. */
  c: Vec3
  ex: Vec3
  ey: Vec3
  axis: Vec3
}

function unroll(xyz: ArrayLike<number>): Strip | null {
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
  return { spine, xyz: flatXyz, c: [c[0], c[1], c[2]], ex, ey, axis }
}

/** A region's patches, each the indices of its points, the largest first. */
function patchesOf(xyz: ArrayLike<number>): number[][] {
  const n = Math.floor(xyz.length / 3)
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], xyz[i * 3 + k])
    hi[k] = Math.max(hi[k], xyz[i * 3 + k])
  }
  const sides = [0, 1, 2].map((k) => hi[k] - lo[k]).sort((a, b) => b - a)
  const cell = GAP_SPACINGS * Math.sqrt(Math.max(sides[0] * sides[1], 1e-12) / n)
  const cells = new Map<string, { at: number[]; points: number[]; seen: boolean }>()
  for (let i = 0; i < n; i++) {
    const at = [0, 1, 2].map((k) => Math.floor((xyz[i * 3 + k] - lo[k]) / cell))
    const key = at.join()
    const c = cells.get(key)
    if (c) c.points.push(i)
    else cells.set(key, { at, points: [i], seen: false })
  }
  const out: number[][] = []
  for (const first of cells.values()) {
    if (first.seen) continue
    first.seen = true
    const patch: number[] = []
    const next = [first]
    for (let c = next.pop(); c; c = next.pop()) {
      for (const i of c.points) patch.push(i)
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
        const q = cells.get([c.at[0] + a, c.at[1] + b, c.at[2] + d].join())
        if (!q || q.seen) continue
        q.seen = true
        next.push(q)
      }
    }
    out.push(patch)
  }
  return out.sort((a, b) => b.length - a.length)
}

/** The region without the patches that are not on its largest one's bend —
 *  a speck on the end or the wall behind, lit by a click — or null where
 *  none is off it, or no one patch leads. */
function onTheBend(xyz: ArrayLike<number>, params: SurfaceFitParams): Float64Array | null {
  const n = Math.floor(xyz.length / 3)
  const patches = patchesOf(xyz)
  if (patches.length < 2 || patches[0].length < LEAD_SHARE * n) return null
  const take = (ids: number[]) => Float64Array.from({ length: ids.length * 3 }, (_, j) => xyz[ids[Math.floor(j / 3)] * 3 + (j % 3)])
  const lead = unroll(take(patches[0]))
  if (!lead) return null
  const { c, ex, ey, spine } = lead
  let sLo = Infinity, sHi = -Infinity, reach = 0
  for (let i = 0; i < lead.xyz.length; i += 3) {
    sLo = Math.min(sLo, lead.xyz[i])
    sHi = Math.max(sHi, lead.xyz[i])
    reach = Math.max(reach, Math.abs(lead.xyz[i + 2]))
  }
  const past = ON_PAST * (sHi - sLo)
  let kept = [...patches[0]]
  const off: number[][] = []
  for (const patch of patches.slice(1)) {
    const xy = new Float64Array(patch.length * 2)
    patch.forEach((i, j) => {
      for (let k = 0; k < 3; k++) {
        xy[j * 2] += (xyz[i * 3 + k] - c[k]) * ex[k]
        xy[j * 2 + 1] += (xyz[i * 3 + k] - c[k]) * ey[k]
      }
    })
    const { s, h } = spine.lay(xy)
    let on = 0
    for (let j = 0; j < patch.length; j++) if (Math.abs(h[j]) <= ON_REACH * reach && s[j] >= sLo - past && s[j] <= sHi + past) on++
    if (on >= ON_SHARE * patch.length) for (const i of patch) kept.push(i)
    else if (patch.length >= PIECE_SHARE * n) off.push(patch)
  }
  for (const patch of off) {
    const both = kept.concat(patch)
    if (fitStrip(take(both), params)) kept = both
  }
  return kept.length < n ? take(kept) : null
}

type Reported = ReturnType<typeof fitSurfaceReported>
type Span = [number, number]
/** A strip's fit and the ranges it is sampled over: its own, or wider. */
interface Flat {
  reported: Reported
  u: Span
  v: Span
}

/** The strip's height field, sampled over the margin asked for. Where the
 *  fit runs away in that margin it is fitted with next to none and carried
 *  on from its edge (easedHeight), which keeps the net's detail at the
 *  points; failing that, over a coarser net. */
function fitFlat(strip: Float64Array, params: SurfaceFitParams): Flat | null {
  const flat: SurfaceFitParams = { ...params, normal: [0, 0, 1] }
  const attempt = (p: SurfaceFitParams): Reported | null => {
    try {
      const r = fitSurfaceReported(strip, p)
      return missesPoints(r.fit, p) ? null : r
    } catch {
      // The refusal over the plane is the one the caller answers with.
      return null
    }
  }
  const own = (reported: Reported) => ({ reported, u: reported.fit.uRange, v: reported.fit.vRange })
  const first = attempt(flat)
  if (first) return own(first)
  for (const expandPct of NARROWER) {
    if (expandPct >= params.expandPct) continue
    const r = attempt({ ...flat, expandPct })
    if (!r) continue
    const { fit } = r
    const grown = ([a, b]: [number, number]): [number, number] => {
      const more = ((b - a) / (1 + expandPct / 100)) * ((params.expandPct - expandPct) / 200)
      return [a - more, b + more]
    }
    const u = grown(fit.uRange), v = grown(fit.vRange)
    return { reported: r, u, v }
  }
  // A net asked for is kept to.
  if (params.net) return null
  const { net } = fitSurface(strip, flat)
  for (const share of COARSER) {
    const r = attempt({ ...flat, net: { u: Math.round(net.u * share), v: Math.round(net.v * share) } })
    if (r) return own(r)
  }
  return null
}

/** The fit's height, past its edge leaving along the slope it has there,
 *  which eases off to nothing. The end of a marking often lies on the start
 *  of a rounding, and the plane tangent to that, carried a margin's length,
 *  stands far off the part. */
function easedHeight(fit: SurfaceFitResult, uu: number, vv: number): number {
  const inside = (x: number, [a, b]: Span) => Math.max(a, Math.min(b, x))
  const cu = inside(uu, fit.uRange), cv = inside(vv, fit.vRange)
  const edge = carriedHeight(fit, cu, cv)
  const far = Math.hypot(uu - cu, vv - cv)
  if (far < 1e-9) return edge
  const ease = EASE_SHARE * Math.max(fit.uRange[1] - fit.uRange[0], fit.vRange[1] - fit.vRange[0])
  return edge + ((carriedHeight(fit, uu, vv) - edge) * ease * (1 - Math.exp(-far / ease))) / far
}

/** The points of a grid taken for the poles of a cubic through them, along
 *  one way of it: `n` in each line, `step` apart, at the knots' Greville
 *  abscissae — where the system is banded and needs no pivoting. */
function throughPoints(values: Float64Array, starts: number[], step: number, n: number, knots: Float64Array): void {
  const at = greville(knots, n, 3)
  const a = Array.from({ length: n }, () => new Float64Array(n))
  const basis = new Float64Array(4)
  for (let i = 0; i < n; i++) {
    const span = findSpan(knots, n, 3, at[i])
    basisFunctions(knots, span, 3, at[i], basis)
    for (let k = 0; k < 4; k++) a[i][span - 3 + k] = basis[k]
  }
  const o = (line: number, i: number) => line + i * step
  for (let i = 0; i < n; i++) for (let j = i + 1; j < Math.min(n, i + 4); j++) {
    const f = a[j][i] / a[i][i]
    if (f === 0) continue
    for (let k = i; k < Math.min(n, i + 4); k++) a[j][k] -= f * a[i][k]
    for (const line of starts) values[o(line, j)] -= f * values[o(line, i)]
  }
  for (let i = n - 1; i >= 0; i--) for (const line of starts) {
    let sum = values[o(line, i)]
    for (let k = i + 1; k < Math.min(n, i + 4); k++) sum -= a[i][k] * values[o(line, k)]
    values[o(line, i)] = sum / a[i][i]
  }
}

/** The region fitted unrolled, or null where that does not help: it does
 *  not bend that far, does not come out flatter, its fit runs away all the
 *  same or misses its points, or the surface would fold over inside the bend. */
export function fitUnrolled(xyz: Float32Array | Float64Array, params: SurfaceFitParams): UnrolledFit | null {
  const whole = fitStrip(xyz, params)
  if (whole) return whole
  const kept = onTheBend(xyz, params)
  const fit = kept && fitStrip(kept, params)
  return fit ? { ...fit, dropped: fit.dropped + (xyz.length - kept.length) / 3 } : null
}

function fitStrip(xyz: Float32Array | Float64Array, params: SurfaceFitParams): UnrolledFit | null {
  const strip = unroll(xyz)
  if (!strip) return null
  const { spine: line, c, ex, ey, axis } = strip
  const fitted = fitFlat(strip.xyz, params)
  if (!fitted) return null
  const bend = (x: number, y: number, z: number): Vec3 => {
    const { q, d } = line.at(x)
    const len = Math.hypot(d[0], d[1])
    const a = q[0] - (z * d[1]) / len, b = q[1] + (z * d[0]) / len
    return [0, 1, 2].map((k) => c[k] + a * ex[k] + b * ey[k] + y * axis[k]) as Vec3
  }
  const { fit, worst, dropped, strays } = fitted.reported
  // Sampled as densely as a fit over a plane is for the kernel.
  const { u, v } = fitted
  const count = (n: number, own: Span, wide: Span) => Math.max(8, Math.ceil(((n - 1) * GRID_PER_SPAN * (wide[1] - wide[0])) / (own[1] - own[0])) + 1)
  const rows = count(fit.nu, fit.uRange, u), cols = count(fit.nv, fit.vRange, v)
  const knotsU = clampedKnots(rows, 3, ...u), knotsV = clampedKnots(cols, 3, ...v)
  const us = greville(knotsU, rows, 3), vs = greville(knotsV, cols, 3)
  const points = new Float64Array(rows * cols * 3)
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const h = easedHeight(fit, us[r], vs[q])
    const [x, y, z] = [0, 1, 2].map((k) => fit.origin[k] + us[r] * fit.axisU[k] + vs[q] * fit.axisV[k] + h * fit.normal[k])
    const { d, dd } = line.at(x)
    const curvature = (d[0] * dd[1] - d[1] * dd[0]) / Math.hypot(d[0], d[1]) ** 3
    if (1 - curvature * z < FOLD_LIMIT) return null
    points.set(bend(x, y, z), (r * cols + q) * 3)
  }
  const poles = points.slice()
  throughPoints(poles, Array.from({ length: cols * 3 }, (_, i) => i), cols * 3, rows, knotsU)
  throughPoints(poles, Array.from({ length: rows * 3 }, (_, i) => Math.floor(i / 3) * cols * 3 + (i % 3)), 3, cols, knotsV)
  return {
    flat: fit,
    grid: { points, rows, cols },
    net: { poles, rows, cols, knotsU, knotsV },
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
