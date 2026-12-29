// SPDX-License-Identifier: AGPL-3.0-only
// The panel's Trim key: pressed, it asks which trim — the one the scan
// decides, or the one whose pieces are clicked — and opens the box on it.

import { useId, useRef, useState } from 'react'
import { Icon } from '../../../src/ui/icons'
import { useDismiss } from '../../../src/ui/useDismiss'
import { useOpenUp } from '../../../src/ui/useOpenUp'
import { useReverse } from '../state/reStore'

export function TrimButton({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  useDismiss(open, () => setOpen(false), { outside: `[data-menu="${menuId}"]` })
  const list = useRef<HTMLDivElement>(null)
  const up = useOpenUp(open && !disabled, list)
  const start = (byHand: boolean) => {
    setOpen(false)
    useReverse.getState().startFeature('trim', byHand ? { hand: { planes: [], away: [] } } : undefined)
  }
  return (
    <div className={'exportmesh trimkey' + (open ? ' open' : '')} data-menu={menuId}>
      <button data-test="feature-trim" disabled={disabled} aria-haspopup="menu" aria-expanded={open} title="Trim surfaces: the scan chooses the pieces that stay and closes them into a solid, or you cut with a plane and click what to cut away" onClick={() => setOpen((o) => !o)}>
        <Icon name="trim" />
        <span>
          Trim <i aria-hidden>▾</i>
        </span>
      </button>
      {open && !disabled && (
        <div className={'picklist' + (up ? ' up' : '')} role="menu" ref={list}>
          <button type="button" role="menuitem" className="pickoption" data-test="feature-trim-auto" title="Keep the pieces lying on the scan, and close them into a solid" onClick={() => start(false)}>
            Trim auto
          </button>
          <button type="button" role="menuitem" className="pickoption" data-test="feature-trim-manual" title="Choose a plane to cut with, then click the pieces to cut away" onClick={() => start(true)}>
            Trim manual
          </button>
        </div>
      )}
    </div>
  )
}
