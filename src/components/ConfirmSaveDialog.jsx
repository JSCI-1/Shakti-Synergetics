import React, { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import './ConfirmSaveDialog.css'

/**
 * "Do you want to save?" popup for the Batch Operator Save buttons
 * (Save Job Card / Save Record / Save Report).
 *
 *   open    – show the popup
 *   onYes   – operator confirmed: run the real save
 *   onNo    – operator declined (also Esc): just close, nothing is saved
 *
 * Rendered into document.body so it covers the whole screen on a phone, and
 * the page behind it cannot be scrolled or tapped while it is open. Tapping
 * the dimmed area does nothing. Focus starts on "No" so a stray Enter /
 * double-tap cannot save by accident.
 */
export default function ConfirmSaveDialog({ open, onYes, onNo, note }) {
  const noRef = useRef(null)
  const answered = useRef(false)

  useEffect(() => {
    if (!open) return undefined
    answered.current = false
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const t = setTimeout(() => noRef.current && noRef.current.focus(), 0)
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); onNo() } }
    document.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(t)
      document.body.style.overflow = prevOverflow
      document.removeEventListener('keydown', onKey)
    }
  }, [open])  // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null

  // Only the first answer counts (a quick double-tap on Yes must save once).
  const yes = () => { if (answered.current) return; answered.current = true; onYes() }
  const no  = () => { if (answered.current) return; answered.current = true; onNo() }

  return createPortal(
    <div className="csd-overlay">
      <div className="csd-box" role="dialog" aria-modal="true" aria-labelledby="csd-title">
        <div className="csd-title" id="csd-title">
          Do you want to save? / <span className="csd-hi">क्या आप सहेजना चाहते हैं?</span>
        </div>
        <div className="csd-note">
          {note || "Once saved, this date's entry is locked and cannot be saved again."}{' '}
          /{' '}
          <span className="csd-hi">सहेजने के बाद इस तारीख की प्रविष्टि लॉक हो जाएगी और दोबारा सहेजी नहीं जा सकेगी।</span>
        </div>
        <div className="csd-actions">
          <button type="button" className="csd-btn csd-no" ref={noRef} onClick={no}>
            No / नहीं
          </button>
          <button type="button" className="csd-btn csd-yes" onClick={yes}>
            Yes / हाँ
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
