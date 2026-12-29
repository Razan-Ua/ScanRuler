// SPDX-License-Identifier: AGPL-3.0-only
// The panel's Sketch key: pressed, it asks what the sketch goes on — a plane
// clicked on the part, or the plane through three points clicked on it —
// and while the clicks are awaited its box says which one is next.

import { useId, useRef, useState } from 'react'
import { Icon } from '../../../src/ui/icons'
import { useDismiss } from '../../../src/ui/useDismiss'
import { useOpenUp } from '../../../src/ui/useOpenUp'
import { useReverse } from '../state/reStore'

export function SketchButton() {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  useDismiss(open, () => setOpen(false), { outside: `[data-menu="${menuId}"]` })
  const list = useRef<HTMLDivElement>(null)
  const up = useOpenUp(open, list)
  const start = (how: 'plane' | 'points') => {
    setOpen(false)
    useReverse.getState().startSketchPick(how)
  }
  return (
    <div className={'exportmesh trimkey' + (open ? ' open' : '')} data-menu={menuId}>
      <button data-test="feature-sketch" aria-haspopup="menu" aria-expanded={open} title="Draw a sketch on a plane you click, or on the plane through three points you click" onClick={() => setOpen((o) => !o)}>
        <Icon name="sketch" />
        <span>
          Sketch <i aria-hidden>▾</i>
        </span>
      </button>
      {open && (
        <div className={'picklist' + (up ? ' up' : '')} role="menu" ref={list}>
          <button type="button" role="menuitem" className="pickoption" data-test="feature-sketch-plane" title="Click a plane or a flat face of a body, and sketch on it" onClick={() => start('plane')}>
            On a plane
          </button>
          <button type="button" role="menuitem" className="pickoption" data-test="feature-sketch-points" title="Click three points on the scan or a body, and sketch on the plane through them" onClick={() => start('points')}>
            Through 3 points
          </button>
        </div>
      )}
    </div>
  )
}

/** What to click next, while the key's plane is being clicked. */
export function SketchPickBox() {
  const pick = useReverse((s) => s.sketchPick)
  if (!pick) return null
  const re = useReverse.getState
  const down = pick.how === 'points' ? pick.points.length : 0
  return (
    <div className="group" data-test="sketch-pick">
      <div className="g-label">{pick.how === 'plane' ? 'Sketch on a plane' : 'Sketch through 3 points'}</div>
      <p className="hint" data-test="sketch-pick-hint">
        {pick.how === 'plane' ? 'Click a plane or a flat face of a body in the viewport.' : `Click three points on the scan or a body. ${down} of 3 down.`}
      </p>
      <div className="sketchpick-keys">
        {pick.how === 'points' && (
          <button data-test="sketch-pick-undo" disabled={down === 0} onClick={() => re().undoSketchPoint()}>
            Undo point
          </button>
        )}
        <button data-test="sketch-pick-cancel" onClick={() => re().cancelSketchPick()}>
          Cancel
        </button>
      </div>
    </div>
  )
}
