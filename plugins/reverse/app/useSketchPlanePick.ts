// SPDX-License-Identifier: AGPL-3.0-only
// The Sketch key's "On a plane": the next plane clicked in the viewport — a
// measured one, a coordinate plane, offered through the part's centre while
// it is asked for, or a flat face of a body — starts the sketch. The clicks
// are the selection's own; what is selected is taken from it here.

import { type RefObject, useEffect } from 'react'
import { useStore } from '../../../src/state/store'
import type { SceneManager } from '../../../src/viewer/SceneManager'
import { useShell } from '../../../src/state/shellStore'
import { coordinatePlaneOffers } from '../core/resolve'
import { useReverse } from '../state/reStore'
import { sketchOnFace, SKETCH_STARTED } from './sketchOnFace'

export function useSketchPlanePick(sceneRef: RefObject<SceneManager | null>): void {
  const asked = useReverse((s) => s.sketchPick?.how === 'plane')
  const picking = useReverse((s) => s.sketchPick !== null)
  const selection = useReverse((s) => s.selection)
  const onReverse = useShell((s) => s.workspace === 'reverse')
  const centre = useStore((s) => s.modelCenter)
  const hasScan = useStore((s) => s.fileName !== null)

  // Left for another workspace, the ask is dropped.
  useEffect(() => {
    if (!onReverse && picking) useReverse.getState().cancelSketchPick()
  }, [onReverse, picking])

  useEffect(() => {
    const scene = sceneRef.current
    if (!scene || !asked || !onReverse) return
    const offers = coordinatePlaneOffers({ centre: hasScan ? centre : null, atZero: !hasScan })
    const before = scene.onWorldPlanePick
    scene.setWorldPlanes(hasScan ? centre : [0, 0, 0])
    scene.onWorldPlanePick = (axis) => {
      const o = offers.find((x) => x.ref.axis === axis)
      if (o && useReverse.getState().startSketchOn(o.ref)) useStore.getState().setStatus(SKETCH_STARTED)
    }
    return () => {
      scene.setWorldPlanes(null)
      scene.onWorldPlanePick = before
    }
  }, [asked, onReverse, centre, hasScan, sceneRef])

  useEffect(() => {
    if (!asked || !selection) return
    const re = useReverse.getState()
    const say = useStore.getState().setStatus
    re.setSelection(null)
    if (selection.kind === 'coordinatePlane' && re.startSketchOn({ kind: 'world', axis: selection.axis, offset: 0 })) say(SKETCH_STARTED)
    else if (selection.kind === 'element' && useStore.getState().elements.find((e) => e.id === selection.id)?.fit?.kind === 'plane' && re.startSketchOn({ kind: 'plane', id: selection.id })) say(SKETCH_STARTED)
    else if (!(selection.kind === 'bodyFace' && sketchOnFace(selection))) say('A sketch lies on something flat. Click a plane or a flat face, or use Through 3 points.')
  }, [asked, selection])
}
