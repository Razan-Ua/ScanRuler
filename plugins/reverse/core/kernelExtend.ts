// SPDX-License-Identifier: AGPL-3.0-only
// A sheet carried on past its outer edges, as CAD's Extend: from each edge
// asked for a strip runs out straight along the surface's own slope there,
// square to the edge, and is sewn to the sheet. The sheet itself stays the
// face it was, to the last digit; where two edges asked for meet at a
// corner, the corner between their strips is filled.
// The part of ReKernel (kernel.ts extendSheet) that is more than one call
// to the kernel.

import type { Vec3 } from '../../../src/core/types'
import { add, addScaled, cross, dot, len, normalize, scale, sub } from '../../../src/core/vec'
import { parseHistory, vec, xyz } from './kernelMath'
import { HASH_BOUND } from './kernelOps'
import type { Shape } from './kernelTypes'
import type { OcctLike } from './occtTypes'
import { basisFunctions, findSpan } from './surfaceFit'

/** How near a strip's own edge has to lie to the sheet's, mm — well inside
 *  what the two are sewn within. */
const EDGE_MM = 5e-4
/** The points an edge is read at, more of them until the strip follows it. */
const SAMPLES = [17, 33, 65, 129, 257]
/** Two directions closer than this, as a cosine, are one: the edges run on
 *  into each other and need no corner between them. */
const SAME_WAY = 1 - 1e-7
/** A strip whose far side shrinks under this share of its near one has all
 *  but folded over itself. */
const LEAST_WIDTH = 0.02

/** One point along an edge: where, which way it runs, and which way is out
 *  of the sheet along its surface. */
export interface RimPoint {
  at: Vec3
  along: Vec3
  out: Vec3
}

/** How far a strip can run before its far side folds over itself — where
 *  the edge curves in on the side it runs to — or Infinity. */
export function foldsAt(rim: readonly RimPoint[]): number {
  let least = Infinity
  for (let i = 0; i + 1 < rim.length; i++) {
    const step = sub(rim[i + 1].at, rim[i].at)
    const closing = -dot(sub(rim[i + 1].out, rim[i].out), step)
    if (closing > 1e-12) least = Math.min(least, ((1 - LEAST_WIDTH) * dot(step, step)) / closing)
  }
  return least
}

/** The cubic B-spline through points at their parameters: its knots with
 *  their multiplicities, and its poles — for several rows of points at the
 *  same parameters at once. */
export function splineThrough(rows: readonly (readonly Vec3[])[], params: readonly number[]): { knots: number[]; times: number[]; poles: Vec3[][] } {
  const n = params.length
  const p = 3
  const full = new Float64Array(n + p + 1)
  for (let i = 0; i <= p; i++) {
    full[i] = params[0]
    full[n + i] = params[n - 1]
  }
  // Each inner knot the mean of the parameters it lies among.
  for (let j = 1; j < n - p; j++) full[j + p] = (params[j] + params[j + 1] + params[j + 2]) / 3
  // Banded about the diagonal, and solved within it.
  const m = Array.from({ length: n }, () => new Float64Array(n))
  const b = new Float64Array(p + 1)
  for (let i = 0; i < n; i++) {
    const span = findSpan(full, n, p, params[i])
    basisFunctions(full, span, p, params[i], b)
    for (let k = 0; k <= p; k++) m[i][span - p + k] = b[k]
  }
  const poles = rows.map((r) => r.map((q) => [...q] as Vec3))
  for (let i = 0; i < n; i++) {
    for (let r = i + 1; r < Math.min(n, i + p + 1); r++) {
      const f = m[r][i] / m[i][i]
      if (f === 0) continue
      for (let c = i; c < Math.min(n, i + 2 * p + 1); c++) m[r][c] -= f * m[i][c]
      for (const q of poles) q[r] = addScaled(q[r], q[i], -f)
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (const q of poles) {
      let v = q[i]
      for (let c = i + 1; c < Math.min(n, i + 2 * p + 1); c++) v = addScaled(v, q[c], -m[i][c])
      q[i] = scale(v, 1 / m[i][i])
    }
  }
  const knots = [params[0], ...full.subarray(p + 1, n), params[n - 1]]
  return { knots, times: knots.map((_, i) => (i === 0 || i === knots.length - 1 ? p + 1 : 1)), poles }
}

/** The faces that carry a sheet on by `distance` past these of its edges,
 *  by hash: the caller's, to sew to it. Throws, in words, for an edge that
 *  is no outer edge and for a strip that would fold over itself. */
export function extensionFaces(o: OcctLike, sheet: Shape, edges: readonly number[], distance: number, face: (corners: readonly Vec3[]) => Shape): Shape[] {
  const made: Shape[] = []
  const all = o.getSubShapes(sheet, 'edge')
  const faces = o.getSubShapes(sheet, 'face')
  const hashOf = (s: number) => o.hashCode(s, HASH_BOUND)
  const facesOf = parseHistory(o.edgeToFaceMap(sheet, HASH_BOUND))
  /** Each end of each strip, to fill the corners by: where, which way the
   *  strip runs out there, and which way its edge leaves the corner. */
  const ends: { at: Vec3; out: Vec3; leaves: Vec3 }[] = []
  let done = false
  try {
    for (const hash of new Set(edges)) {
      const edge = all.find((e) => hashOf(e) === hash)
      if (edge === undefined) throw new Error('An edge to extend is gone from the surface.')
      const beside = [...new Set(facesOf.get(hash) ?? [])]
      if (beside.length !== 1) throw new Error('This edge lies between two faces of the surface. Pick one of its outer edges.')
      const on = faces.find((f) => hashOf(f) === beside[0])!
      const { first, last } = o.curveParameters(edge)
      const raw = (t: number): RimPoint => {
        const at = o.curvePointAtParam(edge, t)
        const { u, v } = o.uvFromPoint(on, at)
        const along = normalize(vec(o.curveTangent(edge, t))) ?? [0, 0, 1]
        return { at: vec(at), along, out: normalize(cross(along, vec(o.surfaceNormal(on, u, v)))) ?? [0, 0, 1] }
      }
      // Which of the two ways is off the sheet: a hair along it, the face
      // is a hair away, and the other way it is underfoot.
      const mid = raw(first + (last - first) * 0.5)
      const hair = Math.max(1e-3, Math.min(0.05, o.curveLength(edge) * 1e-3))
      const off = (way: number) => {
        const v = o.makeVertex(...(addScaled(mid.at, mid.out, way * hair) as [number, number, number]))
        try {
          return o.distanceBetween(v, on)
        } finally {
          o.release(v)
        }
      }
      const [ahead, back] = [off(1), off(-1)]
      // Underfoot both ways: the seam of a face closed round on itself.
      if (Math.max(ahead, back) < hair / 2) throw new Error('This edge is a seam in the middle of a face. Pick one of the outer edges of the surface.')
      const sign = ahead >= back ? 1 : -1
      const rimAt = (t: number): RimPoint => {
        const r = raw(t)
        return { ...r, out: scale(r.out, sign) }
      }
      let strip: Shape | null = null
      let rim: RimPoint[] = []
      for (const n of SAMPLES) {
        const ts = Array.from({ length: n }, (_, i) => first + ((last - first) * i) / (n - 1))
        rim = ts.map(rimAt)
        const most = foldsAt(rim)
        // units-ok: build message, also the agent's answer.
        if (distance > most) throw new Error(`The edge curves in on itself: this far out the surface would fold over. It takes ${Math.floor(most * 10) / 10} mm at most here.`)
        const far = rim.map((r) => addScaled(r.at, r.out, distance))
        const a = rim[0]
        // A straight edge with one way out: a flat piece.
        const length = len(sub(rim[n - 1].at, a.at))
        if (rim.every((r) => dot(r.out, a.out) > 1 - 1e-12 && len(cross(sub(r.at, a.at), a.along)) < 1e-6) && length > 1e-6) {
          strip = face([a.at, rim[n - 1].at, far[n - 1], far[0]])
          break
        }
        // Along the edge by its own parameter, so that the strip's edge is
        // the sheet's and not merely near it.
        const { knots, times, poles } = splineThrough([rim.map((r) => r.at), far], ts)
        const net = o.nurbsSurface({ degreeU: 1, degreeV: 3, poles: poles.map((row) => row.map(xyz)), knotsU: [0, 1], knotsV: knots, multiplicitiesU: [2, 2], multiplicitiesV: times }) as Shape
        let worst = 0
        for (let i = 0; i + 1 < n; i += Math.max(1, (n - 1) >> 4)) {
          const v = o.makeVertex(...(vec(o.curvePointAtParam(edge, (ts[i] + ts[i + 1]) / 2)) as [number, number, number]))
          worst = Math.max(worst, o.distanceBetween(v, net))
          o.release(v)
        }
        if (worst <= EDGE_MM || n === SAMPLES[SAMPLES.length - 1]) {
          strip = net
          break
        }
        o.release(net)
      }
      made.push(strip!)
      const a = rim[0]
      const b = rim[rim.length - 1]
      // A closed edge meets itself, and has no corner.
      if (len(sub(a.at, b.at)) > 1e-4) ends.push({ at: a.at, out: a.out, leaves: a.along }, { at: b.at, out: b.out, leaves: scale(b.along, -1) })
    }
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        const a = ends[i]
        const b = ends[j]
        if (len(sub(a.at, b.at)) > 1e-3 || dot(a.out, b.out) > SAME_WAY) continue
        if (dot(a.out, b.leaves) > 1e-6) throw new Error('Two of the edges meet in an inner corner, where their extensions would run into each other. Extend them one at a time.')
        const p = a.at
        made.push(face([p, addScaled(p, a.out, distance), addScaled(p, add(a.out, b.out), distance), addScaled(p, b.out, distance)]))
      }
    }
    done = true
    return made
  } finally {
    for (const s of [...all, ...faces, ...(done ? [] : made)]) o.release(s)
  }
}
