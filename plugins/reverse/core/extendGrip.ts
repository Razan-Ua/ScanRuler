// SPDX-License-Identifier: AGPL-3.0-only
// The arrow that pulls a surface on past its edges (an Extend's): at the
// middle of an edge, straight off the sheet; at the corner two picked edges
// meet in, out between them. Read off the bodies as they are drawn — a
// sheet's edge has one face beside it, and its fingerprint alone does not
// say on which side of it that face lies.

import type { Vec3 } from '../../../src/core/types'
import { add, addScaled, dot, len, normalize, scale, sub } from '../../../src/core/vec'
import type { EdgeInfo } from './buildTypes'
import { ARROW_PX, type FeatureGrip } from './preview'

/** How near two edges' ends are to be the same corner, mm. */
const CORNER_MM = 1e-3

/** The outer edges of a sheet that end at a point of it. */
export function cornerEdges(edges: readonly EdgeInfo[], point: Vec3): EdgeInfo[] {
  return edges.filter((e) => new Set(e.faces).size === 1 && e.faces.length === 1 && e.ends.some((p) => len(sub(p, point)) < CORNER_MM) && len(sub(e.ends[0], e.ends[1])) > CORNER_MM)
}

/** The arrow for the edges picked last, and how many millimetres it runs
 *  for each one the edges are carried on by: more than one at a corner,
 *  which goes further than the edges do. */
export function extendGrip(mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }, edges: readonly EdgeInfo[], distance: number): { grip: FeatureGrip; run: number } | null {
  const placed = edges.filter((e) => e.hash >= 0 && e.polyline.length >= 6)
  const last = placed.at(-1)
  if (!last) return null
  const arrow = (at: Vec3, way: Vec3) => {
    const dir = normalize(way)
    return dir && { grip: { side: 'radius' as const, shape: 'arrow' as const, position: addScaled(at, way, distance), dir, size: ARROW_PX, pixels: true }, run: len(way) }
  }
  const before = placed.at(-2)
  const corner = before && last.ends.find((p) => before.ends.some((q) => len(sub(p, q)) < CORNER_MM))
  if (corner) {
    const a = outwardAt(mesh, last.polyline, corner)
    const b = outwardAt(mesh, before.polyline, corner)
    const made = a && b && dot(a.out, b.out) > -0.9 ? arrow(corner, add(a.out, b.out)) : null
    if (made) return made
  }
  const mid = outwardAt(mesh, last.polyline)
  return mid && arrow(mid.at, mid.out)
}

/** Where along an edge as drawn (`line`), and which way the sheet drawn as
 *  `mesh` runs out there: half way along it, or at the end `end`. */
export function outwardAt(mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }, line: ArrayLike<number>, end?: Vec3): { at: Vec3; out: Vec3 } | null {
  const points = line.length / 3
  if (points < 2) return null
  const pt = (a: ArrayLike<number>, i: number): Vec3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]
  // The piece of the line half way along it.
  let total = 0
  for (let i = 0; i + 1 < points; i++) total += len(sub(pt(line, i + 1), pt(line, i)))
  let k = 0
  let run = 0
  while (k + 2 < points && run + len(sub(pt(line, k + 1), pt(line, k))) < total / 2) run += len(sub(pt(line, k + 1), pt(line, k++)))
  // Or its first piece or its last, to stand at an end of it.
  if (end) k = len(sub(pt(line, 0), end)) <= len(sub(pt(line, points - 1), end)) ? 0 : points - 2
  const a = pt(line, k)
  const b = pt(line, k + 1)
  const along = normalize(sub(b, a))
  if (!along) return null
  const at = end ?? addScaled(a, along, Math.max(0, Math.min(len(sub(b, a)), total / 2 - run)))
  const beside = end ? scale(add(a, b), 0.5) : at
  // The triangle beside it: the one whose side passes nearest.
  let best = Infinity
  let out: Vec3 | null = null
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const c = [0, 1, 2].map((i) => pt(mesh.positions, mesh.indices[t + i]))
    for (let i = 0; i < 3; i++) {
      const p = c[i]
      const side = sub(c[(i + 1) % 3], p)
      const l2 = dot(side, side)
      if (l2 < 1e-18) continue
      const s = Math.max(0, Math.min(1, dot(sub(beside, p), side) / l2))
      const d = len(sub(beside, addScaled(p, side, s)))
      if (d >= best) continue
      // Square to the edge, in the triangle, away from its third corner.
      const inward = sub(c[(i + 2) % 3], p)
      const way = normalize(sub(inward, scale(along, dot(inward, along))))
      if (!way || Math.abs(dot(normalize(side)!, along)) < 0.9) continue
      best = d
      out = scale(way, -1)
    }
  }
  return out && { at, out }
}
