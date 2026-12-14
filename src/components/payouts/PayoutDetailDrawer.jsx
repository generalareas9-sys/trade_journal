import { useEffect, useRef, useState } from 'react'
import { format } from 'date-fns'
import { Building2, Calendar, Edit3, FileText, Image as ImageIcon, LoaderCircle, Tag, Trash2, X } from 'lucide-react'
import { formatPayoutMoney } from '../../utils/payouts'
import SignedScreenshot from './SignedScreenshot'
import ScreenshotLightbox from './ScreenshotLightbox'

export default function PayoutDetailDrawer({ payout, accountLabel, onClose, onEdit, onDelete }) {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  const closeRef = useRef(null)

  useEffect(() => {
    setConfirmDeleteOpen(false)
    setDeleting(false)
    setDeleteError('')
    setLightboxIndex(-1)
    if (payout) {
      window.requestAnimationFrame(() => closeRef.current?.focus())
    }
  }, [payout?.id])

  useEffect(() => {
    if (!payout || lightboxIndex >= 0) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (confirmDeleteOpen && !deleting) setConfirmDeleteOpen(false)
      else if (!deleting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [payout, lightboxIndex, confirmDeleteOpen, deleting, onClose])

  if (!payout) return null

  const screenshots = Array.isArray(payout.screenshots) ? payout.screenshots : []
  const formattedDate = payout.date
    ? format(new Date(`${payout.date}T12:00:00`), 'EEEE, MMMM d, yyyy')
    : '—'

  const handleConfirmDelete = async () => {
    if (deleting) return
    setDeleting(true)
    setDeleteError('')
    const result = await onDelete?.(payout)
    setDeleting(false)
    if (result?.error) {
      setDeleteError(result.error.message || 'Could not delete payout. Please try again.')
      return
    }
    setConfirmDeleteOpen(false)
    onClose()
  }

  return (
    <>
      <button
        type="button"
        className="drawer-scrim"
        aria-label="Close payout details"
        onClick={() => { if (!deleting) onClose() }}
      />
      <aside className="trade-drawer payout-drawer" role="dialog" aria-modal="true" aria-labelledby="payout-drawer-title">
        <div className="drawer-header">
          <div>
            <span className="eyebrow">PAYOUT DETAILS</span>
            <h2 id="payout-drawer-title">{payout.type}</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-button"
            aria-label="Close payout details"
            disabled={deleting}
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </div>

        <p className="drawer-date">
          <Calendar size={13} aria-hidden="true" /> {formattedDate}
        </p>

        <div className="drawer-pnl payout-drawer-amount">
          <span>{formatPayoutMoney(payout.amount, payout.currency)}</span>
          <div className="payout-drawer-badges">
            <span className="payout-currency-pill">{payout.currency}</span>
            <span className={`payout-status-badge status-${payout.status === 'Requested' ? 'requested' : 'received'}`}>
              {payout.status}
            </span>
          </div>
        </div>

        <div className="drawer-stats">
          <div>
            <span>Period</span>
            <strong>{payout.periodLabel || '—'}</strong>
          </div>
          <div>
            <span>Account / firm</span>
            <strong><Building2 size={13} aria-hidden="true" />{accountLabel || '—'}</strong>
          </div>
        </div>

        <div className="drawer-section">
          <h3><FileText size={15} aria-hidden="true" /> Description</h3>
          {payout.description ? (
            <p className="payout-drawer-description">{payout.description}</p>
          ) : (
            <p className="payout-muted-text">No notes added for this entry.</p>
          )}
        </div>

        {Array.isArray(payout.tags) && payout.tags.length > 0 && (
          <div className="drawer-section">
            <h3><Tag size={15} aria-hidden="true" /> Tags</h3>
            <div className="payout-tags-list">
              {payout.tags.map((tag) => (
                <span className="tag-chip" key={tag}>#{tag}</span>
              ))}
            </div>
          </div>
        )}

        <div className="drawer-section">
          <h3><ImageIcon size={15} aria-hidden="true" /> Screenshots ({screenshots.length})</h3>
          {screenshots.length > 0 ? (
            <div className="payout-drawer-shots">
              {screenshots.map((path, index) => (
                <button
                  key={path}
                  type="button"
                  className="payout-drawer-shot-btn"
                  aria-label={`Open screenshot ${index + 1} of ${screenshots.length} full size`}
                  onClick={() => setLightboxIndex(index)}
                >
                  <SignedScreenshot
                    path={path}
                    alt={`${payout.type} proof screenshot ${index + 1}`}
                  />
                </button>
              ))}
            </div>
          ) : (
            <p className="payout-muted-text">No screenshots attached.</p>
          )}
        </div>

        <div className="drawer-actions">
          <button
            type="button"
            className="button-secondary payout-delete-trigger"
            disabled={deleting}
            onClick={() => {
              setDeleteError('')
              setConfirmDeleteOpen(true)
            }}
          >
            <Trash2 size={15} /> Delete
          </button>
          <button
            type="button"
            className="button-primary drawer-edit"
            disabled={deleting}
            onClick={() => onEdit?.(payout)}
          >
            <Edit3 size={15} /> Edit entry
          </button>
        </div>
      </aside>

      {confirmDeleteOpen && (
        <div
          className="modal-backdrop payout-confirm-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleting) setConfirmDeleteOpen(false)
          }}
        >
          <section className="payout-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="payout-delete-title">
            <h3 id="payout-delete-title">Delete this payout entry?</h3>
            <p>
              This permanently removes the <strong>{formatPayoutMoney(payout.amount, payout.currency)} ({payout.currency})</strong> entry
              from {payout.date} and deletes {screenshots.length} attached screenshot{screenshots.length === 1 ? '' : 's'} from storage.
            </p>
            {deleteError && <p className="field-error" role="alert">{deleteError}</p>}
            <div className="payout-confirm-actions">
              <button
                type="button"
                className="button-secondary"
                disabled={deleting}
                onClick={() => setConfirmDeleteOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="payout-danger-btn"
                disabled={deleting}
                onClick={handleConfirmDelete}
              >
                {deleting ? <><LoaderCircle size={14} className="spin" /> Deleting…</> : 'Delete payout'}
              </button>
            </div>
          </section>
        </div>
      )}

      <ScreenshotLightbox
        images={screenshots}
        index={lightboxIndex}
        title={`${payout.type} · ${formatPayoutMoney(payout.amount, payout.currency)}`}
        onChangeIndex={setLightboxIndex}
        onClose={() => setLightboxIndex(-1)}
      />
    </>
  )
}
