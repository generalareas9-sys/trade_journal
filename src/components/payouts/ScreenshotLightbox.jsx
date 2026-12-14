import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import SignedScreenshot from './SignedScreenshot'

export default function ScreenshotLightbox({ images = [], index = 0, title = 'Payout screenshot', onChangeIndex, onClose }) {
  const closeButtonRef = useRef(null)
  const isOpen = Array.isArray(images) && images.length > 0 && index >= 0 && index < images.length

  useEffect(() => {
    if (!isOpen) return undefined
    closeButtonRef.current?.focus()

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowRight' && images.length > 1) {
        event.preventDefault()
        onChangeIndex((index + 1) % images.length)
      } else if (event.key === 'ArrowLeft' && images.length > 1) {
        event.preventDefault()
        onChangeIndex((index - 1 + images.length) % images.length)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, index, images.length, onChangeIndex, onClose])

  if (!isOpen) return null

  const current = images[index]
  const path = typeof current === 'string' ? current : current?.path || ''
  const previewUrl = typeof current === 'object' ? current?.previewUrl || '' : ''

  return (
    <div
      className="payout-lightbox-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="payout-lightbox" role="dialog" aria-modal="true" aria-label={`${title} (${index + 1} of ${images.length})`}>
        <div className="payout-lightbox-bar">
          <span>{title} · {index + 1} of {images.length}</span>
          <button
            ref={closeButtonRef}
            type="button"
            className="payout-lightbox-close"
            aria-label="Close full-size preview"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="payout-lightbox-stage">
          {images.length > 1 && (
            <button
              type="button"
              className="payout-lightbox-nav payout-lightbox-prev"
              aria-label="Previous screenshot"
              onClick={() => onChangeIndex((index - 1 + images.length) % images.length)}
            >
              <ChevronLeft size={22} />
            </button>
          )}

          <SignedScreenshot
            path={path}
            previewUrl={previewUrl}
            alt={`${title} screenshot ${index + 1} of ${images.length}`}
            className="payout-lightbox-image"
          />

          {images.length > 1 && (
            <button
              type="button"
              className="payout-lightbox-nav payout-lightbox-next"
              aria-label="Next screenshot"
              onClick={() => onChangeIndex((index + 1) % images.length)}
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
