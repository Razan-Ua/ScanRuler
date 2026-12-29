// SPDX-License-Identifier: AGPL-3.0-only
// A sketch started on a flat face of a body, the face's own outline
// projected into it — from the chip by the face, or by clicking the face
// when the Sketch key asks for a plane.

import { useStore } from '../../../src/state/store'
import { frameOnFace } from '../core/features'
import { projectFaceOutline } from '../core/project'
import { type ReSelection, useReverse } from '../state/reStore'

/** What the status line says once a sketch is open on a plane. */
export const SKETCH_STARTED = 'Fit the slice chains, or draw the profile with the tools, then create the sketch.'

/** Starts it, and says so; false for a face that is not flat. */
export function sketchOnFace(sel: Extract<ReSelection, { kind: 'bodyFace' }>): boolean {
  const frame = frameOnFace(sel.face.fingerprint)
  if (!frame) return false
  const { entities, skipped } = projectFaceOutline(sel.edges, frame, sel.bodyId)
  useReverse.getState().startSketch({ kind: 'bodyFace', body: sel.bodyId, face: sel.face.fingerprint, frame }, frame, entities)
  useStore.getState().setStatus(`Sketch on the face — its outline is projected in${skipped > 0 ? `, all but ${skipped} curved edge${skipped === 1 ? '' : 's'} the sketcher has no piece for` : ''}. Draw on it, or Finish and extrude the outline itself.`)
  return true
}
