import { useEffect, useState } from 'react'
import { Image as ImageIcon, LoaderCircle } from 'lucide-react'
import { getSignedUrl } from '../../data/storage'

export default function SignedScreenshot({ path, previewUrl = '', alt, className = '', onLoaded }) {
  const [url, setUrl] = useState(() => (previewUrl || (path?.startsWith('data:') ? path : '')))
  const [loading, setLoading] = useState(() => Boolean(path && !previewUrl && !path.startsWith('data:')))
  const [failed, setFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    if (previewUrl) {
      setUrl(previewUrl)
      setLoading(false)
      setFailed(false)
      return () => { active = false }
    }
    if (!path) {
      setUrl('')
      setLoading(false)
      setFailed(false)
      return () => { active = false }
    }
    if (path.startsWith('data:')) {
      setUrl(path)
      setLoading(false)
      setFailed(false)
      return () => { active = false }
    }

    setLoading(true)
    setFailed(false)
    void getSignedUrl(path).then(({ url: signedUrl, error }) => {
      if (!active) return
      if (error || !signedUrl) {
        setUrl('')
        setFailed(true)
      } else {
        setUrl(signedUrl)
        onLoaded?.(path, signedUrl)
      }
      setLoading(false)
    }).catch(() => {
      if (!active) return
      setUrl('')
      setFailed(true)
      setLoading(false)
    })

    return () => { active = false }
  }, [path, previewUrl, reloadKey, onLoaded])

  if (url) {
    return <img src={url} alt={alt} className={className} loading="lazy" />
  }

  if (loading) {
    return (
      <div className={`payout-shot-placeholder ${className}`.trim()} role="status" aria-label="Loading screenshot">
        <LoaderCircle size={18} className="spin" aria-hidden="true" />
        <span>Loading…</span>
      </div>
    )
  }

  if (failed) {
    return (
      <div className={`payout-shot-placeholder payout-shot-error ${className}`.trim()}>
        <ImageIcon size={18} aria-hidden="true" />
        <span>Unavailable</span>
        <button
          type="button"
          className="link-btn"
          onClick={(event) => {
            event.stopPropagation()
            setReloadKey((count) => count + 1)
          }}
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <div className={`payout-shot-placeholder ${className}`.trim()}>
      <ImageIcon size={18} aria-hidden="true" />
      <span>No screenshot</span>
    </div>
  )
}
