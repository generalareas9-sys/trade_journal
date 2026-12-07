
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bell, CheckCheck, ChevronRight, X, Smartphone } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import useAnnouncementNotifications from '../hooks/useAnnouncementNotifications'
import useBrowserPush from '../hooks/useBrowserPush'
import './notification-center.css'

function formatAnnouncementDate(value) {
  if (!value) return 'Just now'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Recently'
    : date.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
}

function categoryClass(category) {
  return category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function getSafeInAppDestination(value) {
  if (typeof value !== 'string'
    || value.length > 500
    || !value.startsWith('/')
    || value.startsWith('//')
    || value.includes('\\')
    || /[\u0000-\u001f\u007f]/.test(value)) {
    return '/welcome'
  }
  try {
    const target = new URL(value, window.location.origin)
    return target.origin === window.location.origin ? `${target.pathname}${target.search}${target.hash}` : '/welcome'
  } catch {
    return '/welcome'
  }
}

export default function NotificationCenter({ localNotifications, open, onOpenChange }) {
  const navigate = useNavigate()
  const wrapRef = useRef(null)
  const [filter, setFilter] = useState('all')
  const [actionBusy, setActionBusy] = useState(false)

  const {
    supported: pushSupported,
    iosInstallRequired,
    permission: pushPermission,
    enabled: pushEnabled,
    devices: pushDevices,
    busy: pushBusy,
    error: pushError,
    enable: enablePush,
    disable: disablePush,
    removeDevice,
  } = useBrowserPush()

  const {
    announcements,
    loading,
    error,
    realtimeIssue,
    refresh,
    markRead,
    markAllRead,
    archiveRead,
  } = useAnnouncementNotifications()

  const unreadCount = useMemo(
    () => announcements.filter((item) => !item.read_at && !item.archived_at).length,
    [announcements],
  )

  const visibleAnnouncements = useMemo(
    () => announcements.filter(
      (item) => !item.archived_at && (filter === 'all' || !item.read_at),
    ),
    [announcements, filter],
  )

  const readCount = announcements.filter(
    (item) => item.read_at && !item.archived_at,
  ).length

  const totalUnread = unreadCount + localNotifications.length

  useEffect(() => {
    if (!open) return undefined

    const closeOnOutsidePointer = (event) => {
      if (!wrapRef.current?.contains(event.target)) onOpenChange(false)
    }

    document.addEventListener('pointerdown', closeOnOutsidePointer)

    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer)
  }, [open, onOpenChange])

  const toggle = () => {
    const nextOpen = !open
    onOpenChange(nextOpen)
    if (nextOpen) void refresh()
  }

  const handleAnnouncementClick = async (item) => {
    if (!item.read_at && !(await markRead(item.id))) return

    if (item.destination_path) {
      onOpenChange(false)
      navigate(getSafeInAppDestination(item.destination_path))
    }
  }

  const handleBulkAction = async (action) => {
    setActionBusy(true)

    try {
      if (action === 'read') await markAllRead()
      else await archiveRead()
    } finally {
      setActionBusy(false)
    }
  }

  const handlePushToggle = async () => {
    if (pushEnabled) {
      await disablePush()
    } else {
      await enablePush()
    }
  }

  const handleDeviceRemove = async (device) => {
    if (!window.confirm(`Remove notifications for ${device.label || 'this device'}?`)) return
    await removeDevice(device)
  }

  return (
    <div className="notification-wrap" ref={wrapRef}>
      <button
        type="button"
        className="icon-button notification-button"
        aria-label={totalUnread ? `Notifications, ${totalUnread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="notification-center-panel"
        onClick={toggle}
      >
        <Bell size={18} />
        {totalUnread > 0 && (
          <span className="notification-count-badge">
            {totalUnread > 99 ? '99+' : totalUnread}
          </span>
        )}
      </button>

      {open && (
        <section
          id="notification-center-panel"
          className="notification-center-panel"
          role="dialog"
          aria-label="Notification center"
          aria-modal="false"
        >
          <header className="notification-center-header">
            <div>
              <strong>Notifications</strong>
              <span>
                {totalUnread ? `${totalUnread} unread` : 'You’re all caught up'}
              </span>
            </div>

            <button
              type="button"
              className="notification-center-close"
              aria-label="Close notifications"
              onClick={() => onOpenChange(false)}
            >
              <X size={17} />
            </button>
          </header>

          <div className="notification-center-toolbar">
            <div
              className="notification-filter-tabs"
              role="tablist"
              aria-label="Notification history filter"
            >
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'all'}
                className={filter === 'all' ? 'active' : ''}
                onClick={() => setFilter('all')}
              >
                History
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={filter === 'unread'}
                className={filter === 'unread' ? 'active' : ''}
                onClick={() => setFilter('unread')}
              >
                Unread{unreadCount ? ` (${unreadCount})` : ''}
              </button>
            </div>

            <div className="notification-bulk-actions">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleBulkAction('read')}
                  disabled={actionBusy}
                >
                  <CheckCheck size={14} /> Mark all read
                </button>
              )}

              {readCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleBulkAction('archive')}
                  disabled={actionBusy}
                >
                  Clear read
                </button>
              )}
            </div>
          </div>

          <div className="notification-center-content" aria-live="polite">

            {/* Browser push notification settings */}
            <section className="notification-push-settings" aria-label="Browser notification settings">
              <div className="notification-push-info">
                <Smartphone size={19} />
                <div>
                  <strong>Browser notifications</strong>
                  <small>
                    {pushEnabled
                      ? 'This browser is enabled for push notifications.'
                      : pushPermission === 'granted'
                        ? 'Permission is granted. Enable this device to receive push notifications.'
                        : 'Get updates even when TradeJournal is not open.'}
                  </small>
                </div>
              </div>

              {pushSupported ? (
                <button
                  type="button"
                  className="notification-push-button"
                  onClick={() => void handlePushToggle()}
                  disabled={pushBusy || (pushPermission === 'denied' && !pushEnabled)}
                >
                  {pushBusy
                    ? 'Please wait…'
                    : pushEnabled
                      ? 'Disable'
                      : pushPermission === 'denied'
                        ? 'Permission blocked'
                        : 'Enable'}
                </button>
              ) : (
                <small className="notification-center-state">
                  {iosInstallRequired
                    ? 'Install TradeJournal on your Home Screen to enable push notifications.'
                    : 'Browser push notifications are not supported in this browser or require a secure HTTPS connection.'}
                </small>
              )}

              {iosInstallRequired && (
                <p className="notification-center-live-note" role="status">
                  On iPhone or iPad, use Safari’s Share menu and choose “Add to Home Screen.” Web Push requires iOS/iPadOS 16.4 or newer and the installed Home Screen app.
                </p>
              )}

              {pushError && (
                <p className="notification-center-error" role="alert">
                  {pushError}
                </p>
              )}

              {pushPermission === 'denied' && (
                <p className="notification-center-live-note">
                  Notifications are blocked by your browser. Change the site permission in your browser settings to enable them.
                </p>
              )}

              {pushDevices.length > 0 && (
                <div className="notification-device-list" aria-label="Registered notification devices">
                  <strong>Registered devices</strong>
                  {pushDevices.map((device) => (
                    <div className="notification-device-row" key={device.id}>
                      <span>
                        <b>{device.label || 'Browser device'}{device.is_current ? ' · This device' : ''}</b>
                        <small>Added {formatAnnouncementDate(device.created_at)}</small>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeviceRemove(device)}
                        disabled={pushBusy}
                        aria-label={`Remove notifications for ${device.label || 'this device'}`}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {error && (
              <p className="notification-center-error" role="alert">
                {error}
              </p>
            )}

            {realtimeIssue && (
              <p className="notification-center-live-note" role="status">
                Live updates are unavailable. Reopen notifications to refresh.
              </p>
            )}

            {localNotifications.length > 0 && (
              <section className="notification-local-section" aria-label="Activity alerts">
                <h3>Activity alerts</h3>

                {localNotifications.map((item, index) => (
                  <button
                    type="button"
                    className="notification-item notification-local-item"
                    key={`${item.title}-${index}`}
                    onClick={() => {
                      onOpenChange(false)
                      navigate(item.route)
                    }}
                  >
                    <span className="notification-item-copy">
                      <strong>{item.title}</strong>
                      <small>{item.text}</small>
                    </span>

                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                ))}
              </section>
            )}

            <section
              className="notification-announcements-section"
              aria-label="Product announcements"
            >
              <h3>Announcements</h3>

              {loading && announcements.length === 0 ? (
                <p className="notification-center-state" role="status">
                  Loading notifications…
                </p>
              ) : visibleAnnouncements.length ? (
                <div className="notification-announcement-list">
                  {visibleAnnouncements.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      className={`notification-item notification-announcement-item${item.read_at ? ' is-read' : ' is-unread'}`}
                      onClick={() => void handleAnnouncementClick(item)}
                    >
                      <span className="notification-item-copy">
                        <span className="notification-item-meta">
                          <span className={`notification-category notification-category-${categoryClass(item.category)}`}>
                            {item.category}
                          </span>

                          <time dateTime={item.published_at || item.scheduled_at}>
                            {formatAnnouncementDate(item.published_at || item.scheduled_at)}
                          </time>
                        </span>

                        <strong>{item.title}</strong>
                        <small>{item.message}</small>
                      </span>

                      {!item.read_at && (
                        <span className="notification-unread-dot" aria-label="Unread" />
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="notification-center-state">
                  {filter === 'unread'
                    ? 'No unread announcements.'
                    : 'No announcements yet.'}
                </p>
              )}
            </section>
          </div>
        </section>
      )}
    </div>
  )
}
