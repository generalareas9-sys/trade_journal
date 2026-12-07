import { useCallback, useEffect, useState } from 'react'
import { Archive, BellRing, Pencil, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { PLANS } from '../config/plans'
import { supabase } from '../lib/supabase'
import './notification-center.css'

const CATEGORIES = ['Product Update', 'New Feature', 'Maintenance', 'Important', 'Security']
const EMPTY_FORM = {
  title: '',
  message: '',
  category: 'Product Update',
  destination_path: '',
  audience: 'all',
  target_plan: 'pro',
  status: 'draft',
  scheduled_at: '',
  expires_at: '',
}

function localDateTimeValue(value) {
  const date = value ? new Date(value) : new Date()
  if (Number.isNaN(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function toIsoDateTime(value) {
  return value ? new Date(value).toISOString() : null
}

function displayStatus(announcement) {
  if (announcement.status === 'archived') return 'Archived'
  if (announcement.status === 'draft') return 'Draft'
  if (announcement.expires_at && new Date(announcement.expires_at).getTime() <= Date.now()) return 'Expired'
  if (new Date(announcement.scheduled_at).getTime() > Date.now()) return 'Scheduled'
  return 'Published'
}

async function invokeAdminNotifications(body) {
  const { data, error } = await supabase.functions.invoke('admin-notifications', { body })
  if (error) {
    let message = error.message || 'Notification management request failed.'
    if (error.context && typeof error.context.json === 'function') {
      try {
        const responseBody = await error.context.json()
        if (typeof responseBody?.error === 'string') message = responseBody.error
      } catch (parseError) {
        console.warn('Could not read the notification management error response:', parseError)
      }
    }
    throw new Error(message)
  }
  if (data?.error) throw new Error(data.error)
  return data
}

function announcementForm(announcement) {
  return {
    title: announcement.title,
    message: announcement.message,
    category: announcement.category,
    destination_path: announcement.destination_path || '',
    audience: announcement.audience,
    target_plan: announcement.target_plan || 'pro',
    status: announcement.status === 'archived' ? 'draft' : announcement.status,
    scheduled_at: localDateTimeValue(announcement.scheduled_at),
    expires_at: localDateTimeValue(announcement.expires_at),
  }
}

export default function AdminNotificationManager() {
  const [announcements, setAnnouncements] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [editingId, setEditingId] = useState('')
  const [form, setForm] = useState(() => ({ ...EMPTY_FORM, scheduled_at: localDateTimeValue() }))

  const loadAnnouncements = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await invokeAdminNotifications({ action: 'list' })
      setAnnouncements(Array.isArray(data?.announcements) ? data.announcements : [])
    } catch (loadError) {
      console.error('Could not load announcements in admin:', loadError)
      setError(loadError instanceof Error ? loadError.message : 'Could not load announcements.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAnnouncements()
  }, [loadAnnouncements])

  const resetForm = () => {
    setEditingId('')
    setForm({ ...EMPTY_FORM, scheduled_at: localDateTimeValue() })
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const payload = {
        ...form,
        destination_path: form.destination_path.trim() || null,
        target_plan: form.audience === 'plan' ? form.target_plan : null,
        scheduled_at: toIsoDateTime(form.scheduled_at),
        expires_at: toIsoDateTime(form.expires_at),
      }
      const result = await invokeAdminNotifications({
        action: editingId ? 'update' : 'create',
        ...(editingId ? { id: editingId } : {}),
        ...payload,
      })
      const delivery = result?.pushDelivery
      if (delivery) {
        const deliveryCount = `${delivery.sent || 0} device${delivery.sent === 1 ? '' : 's'} received push`
        const duplicateCount = delivery.skipped
          ? ` ${delivery.skipped} previously attempted device${delivery.skipped === 1 ? ' was' : 's were'} skipped.`
          : ''
        setSuccess(delivery.warning
          ? `Announcement is published in-app. ${delivery.warning} Push result: ${deliveryCount}; ${delivery.failed || 0} failed, ${delivery.expired || 0} expired.${duplicateCount}`
          : `Announcement is published in-app. ${deliveryCount}.${duplicateCount}`)
      } else {
        setSuccess(editingId
          ? 'Announcement updated.'
          : form.status === 'published'
            ? 'Announcement published or scheduled.'
            : 'Draft saved.')
      }
      resetForm()
      await loadAnnouncements()
    } catch (saveError) {
      console.error('Could not save announcement:', saveError)
      setError(saveError instanceof Error ? saveError.message : 'Could not save announcement.')
    } finally {
      setSaving(false)
    }
  }

  const handleArchive = async (announcement) => {
    setBusyId(announcement.id)
    setError('')
    setSuccess('')
    try {
      await invokeAdminNotifications({ action: 'archive', id: announcement.id })
      setSuccess('Announcement archived for all users.')
      await loadAnnouncements()
    } catch (archiveError) {
      console.error('Could not archive announcement:', archiveError)
      setError(archiveError instanceof Error ? archiveError.message : 'Could not archive announcement.')
    } finally {
      setBusyId('')
    }
  }

  const handleRestore = async (announcement) => {
    setBusyId(announcement.id)
    setError('')
    setSuccess('')
    try {
      await invokeAdminNotifications({ action: 'restore', id: announcement.id })
      setSuccess('Announcement restored to in-app visibility. No push was sent.')
      await loadAnnouncements()
    } catch (restoreError) {
      console.error('Could not restore announcement:', restoreError)
      setError(restoreError instanceof Error ? restoreError.message : 'Could not restore announcement.')
    } finally {
      setBusyId('')
    }
  }

  const handleResendPush = async (announcement) => {
    if (!window.confirm(`Explicitly resend this announcement’s push notification to eligible devices?`)) return
    setBusyId(announcement.id)
    setError('')
    setSuccess('')
    try {
      const result = await invokeAdminNotifications({ action: 'resend', id: announcement.id })
      const delivery = result?.pushDelivery
      if (!delivery) {
        setSuccess('No push resend result was returned.')
      } else {
        const sent = Number(delivery.sent || 0)
        const failed = Number(delivery.failed || 0)
        const skipped = Number(delivery.skipped || 0)
        const expired = Number(delivery.expired || 0)
        const attempted = Number(delivery.attempted || 0)

        if (delivery.status === 'not_configured') {
          setSuccess(`No push was sent. ${delivery.warning || 'VAPID push configuration is missing.'} The in-app announcement remains available.`)
        } else if (delivery.status === 'no_devices') {
          setSuccess('No push was sent because no eligible devices are registered. The in-app announcement remains available.')
        } else if (delivery.status === 'failed' && attempted === 0) {
          setSuccess(`No push was sent. ${delivery.warning || 'Push delivery could not be completed.'} The in-app announcement remains available.`)
        } else if (sent > 0) {
          let message = `${sent} device${sent === 1 ? '' : 's'} received the push.`
          if (failed > 0) message += ` ${failed} delivery${failed === 1 ? '' : 's'} failed.`
          if (expired > 0) message += ` ${expired} subscription${expired === 1 ? '' : 's'} expired.`
          if (skipped > 0) message += skipped === 1
            ? ' 1 previous or ineligible delivery was skipped.'
            : ` ${skipped} previous or ineligible deliveries were skipped.`
          setSuccess(message)
        } else if (skipped > 0 && failed === 0) {
          let message = 'No new push was sent because previous deliveries were already completed, uncertain, or not eligible for retry.'
          if (expired > 0) message += ` ${expired} subscription${expired === 1 ? '' : 's'} expired.`
          setSuccess(message)
        } else {
          let message = 'No device received the push.'
          if (failed > 0) message += ` ${failed} delivery${failed === 1 ? '' : 's'} failed.`
          if (expired > 0) message += ` ${expired} subscription${expired === 1 ? '' : 's'} expired.`
          if (skipped > 0) message += skipped === 1
            ? ' 1 previous or ineligible delivery was skipped.'
            : ` ${skipped} previous or ineligible deliveries were skipped.`
          setSuccess(message)
        }
      }
      await loadAnnouncements()
    } catch (resendError) {
      console.error('Could not resend push notification:', resendError)
      setError(resendError instanceof Error ? resendError.message : 'Could not resend push notification.')
    } finally {
      setBusyId('')
    }
  }

  const handleDelete = async (announcement) => {
    if (!window.confirm(`Permanently delete "${announcement.title}" and its read history?`)) return
    setBusyId(announcement.id)
    setError('')
    setSuccess('')
    try {
      await invokeAdminNotifications({ action: 'delete', id: announcement.id })
      setAnnouncements((current) => current.filter((item) => item.id !== announcement.id))
      if (editingId === announcement.id) resetForm()
      setSuccess('Announcement deleted.')
    } catch (deleteError) {
      console.error('Could not delete announcement:', deleteError)
      setError(deleteError instanceof Error ? deleteError.message : 'Could not delete announcement.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <section className="admin-notifications" aria-labelledby="admin-notifications-title">
      <header className="admin-notifications-heading">
        <div>
          <span className="admin-notifications-eyebrow"><BellRing size={14} /> IN-APP MESSAGING</span>
          <h2 id="admin-notifications-title">Announcements</h2>
          <p>Publish product updates to all users or target active subscriptions.</p>
        </div>
        <button type="button" className="button-secondary" onClick={() => void loadAnnouncements()} disabled={loading}>
          <RefreshCw size={15} /> Refresh
        </button>
      </header>

      {error && <p className="admin-notification-feedback is-error" role="alert">{error}</p>}
      {success && <p className="admin-notification-feedback is-success" role="status">{success}</p>}

      <form className="admin-announcement-form" onSubmit={handleSubmit}>
        <div className="admin-announcement-form-heading">
          <div>
            <h3>{editingId ? 'Edit announcement' : 'Create announcement'}</h3>
            <p>Only published announcements that are scheduled and eligible are shown to users.</p>
          </div>
          {editingId && <button type="button" className="button-secondary" onClick={resetForm}>Cancel edit</button>}
        </div>

        <div className="admin-announcement-fields">
          <label>
            Title
            <input required maxLength={140} value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} />
          </label>
          <label>
            Category
            <select value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}>
              {CATEGORIES.map((category) => <option key={category}>{category}</option>)}
            </select>
          </label>
          <label className="admin-announcement-message">
            Message
            <textarea required maxLength={5000} rows={4} value={form.message} onChange={(event) => setForm((current) => ({ ...current, message: event.target.value }))} />
          </label>
          <label>
            Destination path <span>(optional, in-app path)</span>
            <input value={form.destination_path} placeholder="/reports" onChange={(event) => setForm((current) => ({ ...current, destination_path: event.target.value }))} />
          </label>
          <label>
            Audience
            <select value={form.audience} onChange={(event) => setForm((current) => ({
              ...current,
              audience: event.target.value,
              target_plan: event.target.value === 'plan' ? current.target_plan || 'pro' : '',
            }))}>
              <option value="all">All registered users</option>
              <option value="active_subscribers">Active subscribers</option>
              <option value="plan">Active subscribers on a plan</option>
            </select>
          </label>
          {form.audience === 'plan' && (
            <label>
              Subscription plan
              <select value={form.target_plan || 'pro'} onChange={(event) => setForm((current) => ({ ...current, target_plan: event.target.value }))}>
                {PLANS.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
              </select>
            </label>
          )}
          <label>
            Publication date
            <input required type="datetime-local" value={form.scheduled_at} onChange={(event) => setForm((current) => ({ ...current, scheduled_at: event.target.value }))} />
          </label>
          <label>
            Expiration date <span>(optional)</span>
            <input type="datetime-local" value={form.expires_at} onChange={(event) => setForm((current) => ({ ...current, expires_at: event.target.value }))} />
          </label>
          <label>
            Status
            <select value={form.status} onChange={(event) => setForm((current) => ({ ...current, status: event.target.value }))}>
              <option value="draft">Draft</option>
              <option value="published">Published / scheduled</option>
            </select>
          </label>
        </div>
        <div className="admin-announcement-form-actions">
          <button type="submit" className="button-primary" disabled={saving}>
            {saving ? 'Saving…' : editingId ? 'Save changes' : form.status === 'published' ? 'Publish announcement' : 'Save draft'}
          </button>
        </div>
      </form>

      <section className="admin-announcement-list" aria-labelledby="admin-announcement-list-title">
        <div className="admin-announcement-list-heading">
          <div>
            <h3 id="admin-announcement-list-title">Announcement history</h3>
            <span>{announcements.length} {announcements.length === 1 ? 'announcement' : 'announcements'}</span>
          </div>
        </div>
        {loading ? (
          <p className="admin-notification-empty" role="status">Loading announcements…</p>
        ) : announcements.length === 0 ? (
          <p className="admin-notification-empty">No announcements yet. Create a draft or publish an update above.</p>
        ) : (
          <div className="admin-announcement-list-items">
            {announcements.map((announcement) => (
              <article className="admin-announcement-row" key={announcement.id}>
                <div className="admin-announcement-row-copy">
                  <div className="admin-announcement-row-meta">
                    <span className={`admin-announcement-status status-${displayStatus(announcement).toLowerCase()}`}>{displayStatus(announcement)}</span>
                    <span>{announcement.category}</span>
                    <time dateTime={announcement.scheduled_at}>{new Date(announcement.scheduled_at).toLocaleString()}</time>
                  </div>
                  <h4>{announcement.title}</h4>
                  <p>{announcement.message}</p>
                  <small>
                    {announcement.audience === 'all'
                      ? 'All registered users'
                      : announcement.audience === 'active_subscribers'
                        ? 'Active subscribers'
                        : `Active ${PLANS.find((plan) => plan.id === announcement.target_plan)?.name || announcement.target_plan} plan users`}
                    {announcement.destination_path && ` · ${announcement.destination_path}`}
                  </small>
                </div>
                <div className="admin-announcement-row-actions">
                  <button type="button" className="button-secondary" onClick={() => {
                    setEditingId(announcement.id)
                    setForm(announcementForm(announcement))
                    setSuccess('')
                  }}>
                    <Pencil size={14} /> Edit
                  </button>
                  {announcement.status === 'archived' ? (
                    <button type="button" className="button-secondary" onClick={() => void handleRestore(announcement)} disabled={busyId === announcement.id}>
                      <RotateCcw size={14} /> Restore
                    </button>
                  ) : (
                    <button type="button" className="button-secondary" onClick={() => void handleArchive(announcement)} disabled={busyId === announcement.id}>
                      <Archive size={14} /> Archive
                    </button>
                  )}
                  {announcement.status === 'published' && (
                    <button type="button" className="button-secondary" onClick={() => void handleResendPush(announcement)} disabled={busyId === announcement.id}>
                      <BellRing size={14} /> Resend push
                    </button>
                  )}
                  <button type="button" className="admin-announcement-delete" aria-label={`Delete ${announcement.title}`} onClick={() => void handleDelete(announcement)} disabled={busyId === announcement.id}>
                    <Trash2 size={15} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  )
}
