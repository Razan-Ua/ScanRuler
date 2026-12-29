// SPDX-License-Identifier: AGPL-3.0-only
// An Extend's arrow on the bodies the session holds as drawn: the viewport
// puts it up, and a drag of it is read through it.

import { extendGrip } from '../core/extendGrip'
import type { FeatureDraft } from '../state/reTypes'
import { reverseSession } from './reSession'

/** The arrow of an Extend being set up — see extendGrip — or null while
 *  nothing is picked or the body is not drawn yet. */
export function extendGripOf(d: FeatureDraft | null): ReturnType<typeof extendGrip> {
  if (d?.kind !== 'extend' || d.body === null) return null
  const mesh = reverseSession()?.meshes.get(d.body)
  return mesh ? extendGrip(mesh, d.edges, d.distance) : null
}
