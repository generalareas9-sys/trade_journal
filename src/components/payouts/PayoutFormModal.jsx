import { useEffect, useMemo, useRef, useState } from 'react'
import { format } from 'date-fns'
import { ImagePlus, LoaderCircle, Plus, ShieldAlert, Trash2, X } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { useJournal } from '../../hooks/useJournal'
import { deleteScreenshot, uploadPayoutScreenshot } from '../../data/storage'
import {
  defaultPayoutCurrency,
  normalizePayoutCurrency,
  PAYOUT_CURRENCIES,
  PAYOUT_PERIOD_PRESETS,
  PAYOUT_STATUSES,
  PAYOUT_TYPES,
} from '../../utils/payouts'
import SignedScreenshot from './SignedScreenshot'
import ScreenshotLightbox from './ScreenshotLightbox'

const MAX_SCREENSHOTS = 5
const MAX_FILE_BYTES = 5 * 1024 * 1024
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

function createUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16)
    return (char === 'x' ? rand : (rand & 0x3) | 0x8).toString(16)
  })
}

function initialForm(editingPayout, defaultCurrency) {
  const rawCurrency = editingPayout?.currency || defaultCurrency || 'USD'
  const normalizedCurrency = normalizePayoutCurrency(rawCurrency)
  const isPresetCurrency = PAYOUT_CURRENCIES.includes(normalizedCurrency)
  return {
    date: editingPayout?.date || format(new Date(), 'yyyy-MM-dd'),
    amount: editingPayout?.amount ? String(editingPayout.amount) : '',
    currencyChoice: isPresetCurrency ? normalizedCurrency : 'OTHER',
    customCurrency: isPresetCurrency ? '' : normalizedCurrency,
    type: editingPayout?.type || 'Payout withdrawn',
    periodType: editingPayout?.periodType || '',
    periodLabel: editingPayout?.periodLabel || '',
    accountId: editingPayout?.accountId || '',
    firm: editingPayout?.firm || '',
    status: editingPayout?.status || 'Received',
    description: editingPayout?.description || '',
    tags: Array.isArray(editingPayout?.tags) ? editingPayout.tags : [],
    screenshots: Array.isArray(editingPayout?.screenshots) ? editingPayout.screenshots : [],
  }
}

export default function PayoutFormModal({ open, editingPayout = null, onClose, onSaved }) {
  const { user } = useAuth()
  const { accounts = [], settings = {}, addPayout, updatePayout } = useJournal()
  const defaultCurrency = defaultPayoutCurrency(settings.currencyDisplay)
  const [payoutId, setPayoutId] = useState('')
  const [form, setForm] = useState(() => initialForm(editingPayout, defaultCurrency))
  const [tagDraft, setTagDraft] = useState('')
  const [errors, setErrors] = useState({})
  const [submitError, setSubmitError] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploadProgress, setUploadProgress] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [previewUrls, setPreviewUrls] = useState({})
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  const sessionUploadsRef = useRef([])
  const savedSuccessfullyRef = useRef(false)
  const previewUrlsRef = useRef({})
  const submitLockRef = useRef(false)
  const fileInputRef = useRef(null)
  const dateInputRef = useRef(null)

  const isEditing = Boolean(editingPayout?.id)
  previewUrlsRef.current = previewUrls

  useEffect(() => {
    if (!open) return undefined
    savedSuccessfullyRef.current = false
    submitLockRef.current = false
    sessionUploadsRef.current = []
    setPayoutId(editingPayout?.id || createUuid())
    setForm(initialForm(editingPayout, defaultCurrency))
    setTagDraft('')
    setErrors({})
    setSubmitError('')
    setUploadError('')
    setUploadProgress(null)
    setSubmitting(false)
    setLightboxIndex(-1)

    const raf = window.requestAnimationFrame(() => dateInputRef.current?.focus())
    return () => {
      window.cancelAnimationFrame(raf)
      Object.values(previewUrlsRef.current).forEach((url) => {
        if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url)
      })
      setPreviewUrls({})
      if (!savedSuccessfullyRef.current && sessionUploadsRef.current.length) {
        const orphanPaths = [...sessionUploadsRef.current]
        sessionUploadsRef.current = []
        void Promise.all(orphanPaths.map((path) => deleteScreenshot(path)))
      }
    }
  }, [open, editingPayout, defaultCurrency])

  useEffect(() => {
    if (!open || lightboxIndex >= 0) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, lightboxIndex, submitting, onClose])

  const selectedAccount = useMemo(
    () => accounts.find((item) => item.id === form.accountId) || null,
    [accounts, form.accountId],
  )

  if (!open) return null

  const setField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => ({ ...current, [key]: '' }))
    setSubmitError('')
  }

  const addTag = (raw) => {
    const clean = String(raw ?? tagDraft).trim().replace(/^#+/, '').slice(0, 40)
    if (!clean) return
    setForm((current) => {
      if (current.tags.some((existing) => existing.toLowerCase() === clean.toLowerCase())) return current
      if (current.tags.length >= 20) return current
      return { ...current, tags: [...current.tags, clean] }
    })
    setTagDraft('')
  }

  const removeTag = (tagToRemove) => {
    setForm((current) => ({
      ...current,
      tags: current.tags.filter((tag) => tag !== tagToRemove),
    }))
  }

  const handleFilesSelected = async (event) => {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return
    setUploadError('')

    const remainingSlots = MAX_SCREENSHOTS - form.screenshots.length
    if (remainingSlots <= 0) {
      setUploadError(`You can attach up to ${MAX_SCREENSHOTS} screenshots per entry.`)
      return
    }
    const queue = files.slice(0, remainingSlots)
    if (files.length > remainingSlots) {
      setUploadError(`Only ${remainingSlots} more screenshot${remainingSlots === 1 ? '' : 's'} can be added (max ${MAX_SCREENSHOTS}).`)
    }

    if (!user?.id || !payoutId) {
      setUploadError('Sign in before uploading screenshots.')
      return
    }

    const validFiles = []
    for (const file of queue) {
      if (!ALLOWED_MIME_TYPES.has(file.type)) {
        setUploadError('Choose PNG, JPG, or WebP images only.')
        continue
      }
      if (file.size > MAX_FILE_BYTES) {
        setUploadError(`"${file.name}" exceeds the 5 MB limit.`)
        continue
      }
      validFiles.push(file)
    }

    if (!validFiles.length) return

    for (let index = 0; index < validFiles.length; index += 1) {
      const file = validFiles[index]
      setUploadProgress({ current: index + 1, total: validFiles.length, name: file.name })
      const localUrl = URL.createObjectURL(file)
      const uploaded = await uploadPayoutScreenshot(user.id, payoutId, file)
      if (uploaded.error || !uploaded.path) {
        URL.revokeObjectURL(localUrl)
        setUploadError(uploaded.error?.message || `Could not upload "${file.name}".`)
        continue
      }
      sessionUploadsRef.current.push(uploaded.path)
      setPreviewUrls((current) => ({ ...current, [uploaded.path]: localUrl }))
      setForm((current) => ({
        ...current,
        screenshots: current.screenshots.length < MAX_SCREENSHOTS
          ? [...current.screenshots, uploaded.path]
          : current.screenshots,
      }))
    }
    setUploadProgress(null)
  }

  const removeScreenshot = (pathToRemove) => {
    setForm((current) => ({
      ...current,
      screenshots: current.screenshots.filter((path) => path !== pathToRemove),
    }))
    if (sessionUploadsRef.current.includes(pathToRemove)) {
      sessionUploadsRef.current = sessionUploadsRef.current.filter((path) => path !== pathToRemove)
      void deleteScreenshot(pathToRemove)
    }
    const preview = previewUrls[pathToRemove]
    if (preview && preview.startsWith('blob:')) {
      URL.revokeObjectURL(preview)
      setPreviewUrls((current) => {
        const next = { ...current }
        delete next[pathToRemove]
        return next
      })
    }
  }

  const validate = () => {
    const nextErrors = {}
    if (!form.date || !/^\d{4}-\d{2}-\d{2}$/.test(form.date)) {
      nextErrors.date = 'Choose a valid date.'
    }
    const amount = Number(form.amount)
    if (form.amount === '' || !Number.isFinite(amount) || amount <= 0) {
      nextErrors.amount = 'Enter an amount greater than 0.'
    } else if (amount > 999999999999) {
      nextErrors.amount = 'Amount is too large.'
    }
    if (form.currencyChoice === 'OTHER') {
      const custom = form.customCurrency.trim()
      if (!custom || custom.length > 16) {
        nextErrors.customCurrency = 'Enter a currency code or label (1–16 characters).'
      }
    }
    if (form.description.length > 2000) {
      nextErrors.description = 'Description must be 2000 characters or fewer.'
    }
    if (form.periodLabel.trim().length > 120) {
      nextErrors.periodLabel = 'Period label must be 120 characters or fewer.'
    }
    if (form.firm.trim().length > 120) {
      nextErrors.firm = 'Firm or platform name must be 120 characters or fewer.'
    }
    setErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (submitLockRef.current || submitting || uploadProgress) return
    if (!validate()) return

    submitLockRef.current = true
    setSubmitting(true)
    setSubmitError('')

    const resolvedCurrency = form.currencyChoice === 'OTHER'
      ? normalizePayoutCurrency(form.customCurrency)
      : form.currencyChoice

    const payload = {
      id: payoutId,
      date: form.date,
      amount: Number(Number(form.amount).toFixed(2)),
      currency: resolvedCurrency,
      type: form.type,
      periodType: form.periodType,
      periodLabel: form.periodLabel.trim(),
      accountId: form.accountId || '',
      firm: form.firm.trim(),
      status: form.status,
      description: form.description,
      tags: tagDraft.trim() ? [...form.tags, tagDraft.trim().replace(/^#+/, '')] : form.tags,
      screenshots: form.screenshots,
    }

    try {
      const result = isEditing
        ? await updatePayout(editingPayout.id, payload)
        : await addPayout(payload)

      if (result?.error) {
        setSubmitError(result.error.message || 'Could not save payout. Please try again.')
        return
      }
      savedSuccessfullyRef.current = true
      sessionUploadsRef.current = []
      onSaved?.(result?.data || payload)
      onClose()
    } catch (error) {
      setSubmitError(error?.message || 'Could not save payout. Please try again.')
    } finally {
      submitLockRef.current = false
      setSubmitting(false)
    }
  }

  const lightboxItems = form.screenshots.map((path) => ({
    path,
    previewUrl: previewUrls[path] || '',
  }))

  return (
    <>
      <div
        className="modal-backdrop"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !submitting) onClose()
        }}
      >
        <section
          className="payout-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="payout-modal-title"
        >
          <div className="modal-heading">
            <div>
              <span className="eyebrow">{isEditing ? 'EDIT ENTRY' : 'NEW PAYOUT / MILESTONE'}</span>
              <h2 id="payout-modal-title">{isEditing ? 'Edit payout entry' : 'Record a payout or milestone'}</h2>
              <p>Log withdrawals, passed challenges, or account milestones with proof.</p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Close payout modal"
              disabled={submitting}
              onClick={onClose}
            >
              <X size={19} />
            </button>
          </div>

          <form className="payout-form" onSubmit={handleSubmit} noValidate>
            <div className="payout-form-grid">
              <label className="payout-field">
                <span>Date *</span>
                <input
                  ref={dateInputRef}
                  type="date"
                  value={form.date}
                  aria-invalid={Boolean(errors.date)}
                  onChange={(event) => setField('date', event.target.value)}
                />
                {errors.date && <small className="field-error" role="alert">{errors.date}</small>}
              </label>

              <label className="payout-field">
                <span>Status</span>
                <select value={form.status} onChange={(event) => setField('status', event.target.value)}>
                  {PAYOUT_STATUSES.map((status) => (
                    <option key={status} value={status}>{status}</option>
                  ))}
                </select>
              </label>

              <label className="payout-field">
                <span>Amount *</span>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={form.amount}
                  aria-invalid={Boolean(errors.amount)}
                  onChange={(event) => setField('amount', event.target.value)}
                />
                {errors.amount && <small className="field-error" role="alert">{errors.amount}</small>}
              </label>

              <label className="payout-field">
                <span>Currency</span>
                <select
                  value={form.currencyChoice}
                  onChange={(event) => setField('currencyChoice', event.target.value)}
                >
                  {PAYOUT_CURRENCIES.map((code) => (
                    <option key={code} value={code}>{code}</option>
                  ))}
                  <option value="OTHER">Other</option>
                </select>
              </label>

              {form.currencyChoice === 'OTHER' && (
                <label className="payout-field payout-field-full">
                  <span>Custom currency *</span>
                  <input
                    type="text"
                    maxLength={16}
                    placeholder="e.g. CAD, JPY, AED, USDT"
                    value={form.customCurrency}
                    aria-invalid={Boolean(errors.customCurrency)}
                    onChange={(event) => setField('customCurrency', event.target.value)}
                  />
                  {errors.customCurrency && <small className="field-error" role="alert">{errors.customCurrency}</small>}
                </label>
              )}

              <label className="payout-field">
                <span>Type</span>
                <select value={form.type} onChange={(event) => setField('type', event.target.value)}>
                  {PAYOUT_TYPES.map((type) => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
              </label>

              <label className="payout-field">
                <span>Trading account <small>(optional)</small></span>
                <select
                  value={form.accountId}
                  onChange={(event) => setField('accountId', event.target.value)}
                >
                  <option value="">None / external</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}{acc.broker ? ` (${acc.broker})` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <label className="payout-field payout-field-full">
                <span>Prop firm / broker / platform <small>(optional)</small></span>
                <input
                  type="text"
                  maxLength={120}
                  placeholder={selectedAccount?.broker ? `e.g. ${selectedAccount.broker}` : 'e.g. FTMO, Topstep, Exness'}
                  value={form.firm}
                  aria-invalid={Boolean(errors.firm)}
                  onChange={(event) => setField('firm', event.target.value)}
                />
                {errors.firm && <small className="field-error" role="alert">{errors.firm}</small>}
              </label>

              <div className="payout-field payout-field-full">
                <span>Period label <small>(optional)</small></span>
                <div className="payout-period-presets" role="group" aria-label="Period type presets">
                  {PAYOUT_PERIOD_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`payout-preset-btn ${form.periodType === preset ? 'active' : ''}`}
                      onClick={() => {
                        setField('periodType', form.periodType === preset ? '' : preset)
                        if (!form.periodLabel.trim() && preset !== 'Custom') {
                          setField('periodLabel', preset === 'Challenge phase' ? 'Phase 1' : preset)
                        }
                      }}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  maxLength={120}
                  placeholder="e.g. Week 12, Phase 2, December 2026"
                  aria-label="Period label"
                  value={form.periodLabel}
                  aria-invalid={Boolean(errors.periodLabel)}
                  onChange={(event) => setField('periodLabel', event.target.value)}
                />
                {errors.periodLabel && <small className="field-error" role="alert">{errors.periodLabel}</small>}
              </div>

              <label className="payout-field payout-field-full">
                <span className="payout-label-row">
                  <span>Description / notes</span>
                  <small>{form.description.length} / 2000</small>
                </span>
                <textarea
                  rows={4}
                  maxLength={2000}
                  placeholder="Add withdrawal method, payout split, or milestone reflections…"
                  value={form.description}
                  aria-invalid={Boolean(errors.description)}
                  onChange={(event) => setField('description', event.target.value)}
                />
                {errors.description && <small className="field-error" role="alert">{errors.description}</small>}
              </label>

              <div className="payout-field payout-field-full">
                <span>Tags <small>(optional)</small></span>
                <div className="payout-tag-input-row">
                  <input
                    type="text"
                    maxLength={40}
                    placeholder="Add a tag (e.g. prop-firm, first-payout) and press Enter"
                    aria-label="Add tag"
                    value={tagDraft}
                    onChange={(event) => setTagDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ',') {
                        event.preventDefault()
                        addTag()
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={!tagDraft.trim()}
                    onClick={() => addTag()}
                  >
                    <Plus size={14} /> Add
                  </button>
                </div>
                {form.tags.length > 0 && (
                  <div className="payout-tags-list">
                    {form.tags.map((tag) => (
                      <span className="payout-tag-chip" key={tag}>
                        #{tag}
                        <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => removeTag(tag)}>
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="payout-field payout-field-full">
                <div className="payout-label-row">
                  <span>Screenshots / proof ({form.screenshots.length} / {MAX_SCREENSHOTS})</span>
                  <small>PNG, JPG, WebP · max 5 MB each</small>
                </div>

                <p className="payout-privacy-hint">
                  <ShieldAlert size={15} aria-hidden="true" />
                  <span>Crop or hide account numbers and personal details before uploading.</span>
                </p>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  hidden
                  onChange={handleFilesSelected}
                />

                <div className="payout-upload-controls">
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={form.screenshots.length >= MAX_SCREENSHOTS || Boolean(uploadProgress) || submitting}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {uploadProgress ? (
                      <>
                        <LoaderCircle size={15} className="spin" />
                        Uploading {uploadProgress.current} of {uploadProgress.total}…
                      </>
                    ) : (
                      <>
                        <ImagePlus size={15} />
                        Add screenshot{form.screenshots.length >= MAX_SCREENSHOTS ? ' (limit reached)' : ''}
                      </>
                    )}
                  </button>
                </div>

                {uploadProgress && (
                  <div className="payout-upload-progress" role="status" aria-live="polite">
                    <div
                      className="payout-upload-progress-bar"
                      style={{ width: `${Math.round((uploadProgress.current / uploadProgress.total) * 100)}%` }}
                    />
                  </div>
                )}

                {uploadError && <p className="field-error" role="alert">{uploadError}</p>}

                {form.screenshots.length > 0 && (
                  <div className="payout-modal-shots">
                    {form.screenshots.map((path, index) => (
                      <div className="payout-modal-shot" key={path}>
                        <button
                          type="button"
                          className="payout-modal-shot-preview"
                          aria-label={`Preview screenshot ${index + 1} full size`}
                          onClick={() => setLightboxIndex(index)}
                        >
                          <SignedScreenshot
                            path={path}
                            previewUrl={previewUrls[path] || ''}
                            alt={`Payout proof screenshot ${index + 1}`}
                          />
                        </button>
                        <button
                          type="button"
                          className="payout-modal-shot-remove"
                          aria-label={`Remove screenshot ${index + 1}`}
                          onClick={() => removeScreenshot(path)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {submitError && (
              <div className="payout-form-alert" role="alert">
                {submitError}
              </div>
            )}

            <div className="modal-actions">
              <button type="button" className="button-secondary" disabled={submitting} onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="button-primary"
                disabled={submitting || Boolean(uploadProgress)}
              >
                {submitting ? (
                  <>
                    <LoaderCircle size={15} className="spin" />
                    Saving…
                  </>
                ) : isEditing ? 'Save changes' : 'Save payout'}
              </button>
            </div>
          </form>
        </section>
      </div>

      <ScreenshotLightbox
        images={lightboxItems}
        index={lightboxIndex}
        title="Uploaded proof"
        onChangeIndex={setLightboxIndex}
        onClose={() => setLightboxIndex(-1)}
      />
    </>
  )
}
