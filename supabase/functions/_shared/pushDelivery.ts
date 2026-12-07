import { sendNotification, setVapidDetails } from 'npm:web-push@4.0.0'
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

type PushSubscriptionRow = {
  id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
}

type AnnouncementForPush = {
  id: string
  title: string
  message: string
  category: string
  destination_path: string | null
  audience: string
  target_plan: string | null
}

type PushDeliverySummary = {
  status: 'complete' | 'partial' | 'not_configured' | 'no_devices' | 'failed'
  attempted: number
  sent: number
  failed: number
  expired: number
  skipped: number
  warning?: string
}

const PAGE_SIZE = 500
const PUSH_BATCH_SIZE = 20

function isSupportedPushEndpoint(value: string) {
  try {
    const endpoint = new URL(value)
    const host = endpoint.hostname.toLowerCase()
    return endpoint.protocol === 'https:'
      && !endpoint.username
      && !endpoint.password
      && (!endpoint.port || endpoint.port === '443')
      && (
        host === 'fcm.googleapis.com'
        || host === 'updates.push.services.mozilla.com'
        || host === 'push.services.mozilla.com'
        || host === 'web.push.apple.com'
        || host.endsWith('.notify.windows.com')
      )
  } catch {
    return false
  }
}

function getErrorStatus(error: unknown) {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return null
  const status = error.statusCode
  return typeof status === 'number' && Number.isInteger(status) ? status : null
}

function getErrorName(error: unknown) {
  if (error instanceof Error && error.name) return error.name.slice(0, 64)
  return 'PushDeliveryError'
}

async function loadActiveSubscriberIds(admin: SupabaseClient, targetPlan: string | null) {
  const ids = new Set<string>()
  const now = new Date().toISOString()

  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = admin
      .from('subscriptions')
      .select('user_id')
      .eq('status', 'active')
      .gt('current_period_end', now)
      .order('user_id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)

    if (targetPlan) query = query.eq('plan', targetPlan)
    const { data, error } = await query
    if (error) throw error
    for (const item of data || []) ids.add(item.user_id)
    if (!data || data.length < PAGE_SIZE) break
  }

  return [...ids]
}

async function loadPushSubscriptions(
  admin: SupabaseClient,
  audience: string,
  targetPlan: string | null,
) {
  const subscriptions: PushSubscriptionRow[] = []

  const loadPages = async (userIds?: string[]) => {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      let query = admin
        .from('push_subscriptions')
        .select('id,user_id,endpoint,p256dh,auth')
        .order('id', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1)
      if (userIds) query = query.in('user_id', userIds)
      const { data, error } = await query
      if (error) throw error
      subscriptions.push(...((data || []) as PushSubscriptionRow[]))
      if (!data || data.length < PAGE_SIZE) break
    }
  }

  if (audience === 'all') {
    await loadPages()
    return subscriptions
  }

  const userIds = await loadActiveSubscriberIds(admin, audience === 'plan' ? targetPlan : null)
  for (let index = 0; index < userIds.length; index += 100) {
    await loadPages(userIds.slice(index, index + 100))
  }
  return subscriptions
}

async function hashEndpoint(endpoint: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function saveDeliveryResult(
  admin: SupabaseClient,
  deliveryId: string,
  status: 'sent' | 'failed' | 'expired',
  httpStatus: number | null,
  errorCode: string | null,
  retryable = false,
) {
  const { error } = await admin
    .from('push_notification_deliveries')
    .update({
      status,
      http_status: httpStatus,
      error_code: errorCode,
      retryable,
      completed_at: new Date().toISOString(),
    })
    .eq('id', deliveryId)
    .eq('status', 'pending')
  if (error) throw error
}

function isRetryableStatus(statusCode: number | null) {
  return statusCode === 408
    || statusCode === 429
    || (statusCode !== null && statusCode >= 500 && statusCode <= 599)
}

function safeDestination(value: string | null) {
  if (!value || value.length > 500 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return '/welcome'
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) return '/welcome'
  try {
    const target = new URL(value, 'https://tradejournal.invalid')
    return target.origin === 'https://tradejournal.invalid' ? `${target.pathname}${target.search}${target.hash}` : '/welcome'
  } catch {
    return '/welcome'
  }
}

export async function deliverAnnouncementPush(
  admin: SupabaseClient,
  announcement: AnnouncementForPush,
): Promise<PushDeliverySummary> {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT')

  if (!publicKey || !privateKey || !subject) {
    console.error('Browser push delivery is missing VAPID server configuration.')
    return {
      status: 'not_configured',
      attempted: 0,
      sent: 0,
      failed: 0,
      expired: 0,
      skipped: 0,
      warning: 'Push is not configured. The in-app announcement is still published.',
    }
  }

  try {
    setVapidDetails(subject, publicKey, privateKey)
    const subscriptions = await loadPushSubscriptions(admin, announcement.audience, announcement.target_plan)
    if (!subscriptions.length) {
      return {
        status: 'no_devices',
        attempted: 0,
        sent: 0,
        failed: 0,
        expired: 0,
        skipped: 0,
        warning: 'No eligible devices have browser notifications enabled.',
      }
    }

    const summary: PushDeliverySummary = {
      status: 'complete',
      attempted: 0,
      sent: 0,
      failed: 0,
      expired: 0,
      skipped: 0,
    }
    const body = Array.from(announcement.message).length > 220
      ? `${Array.from(announcement.message).slice(0, 219).join('')}…`
      : announcement.message
    const payload = JSON.stringify({
      id: announcement.id,
      title: announcement.title,
      body,
      category: announcement.category,
      url: safeDestination(announcement.destination_path),
    })
    const topic = announcement.id.replaceAll('-', '').slice(0, 32)

    for (let start = 0; start < subscriptions.length; start += PUSH_BATCH_SIZE) {
      const batch = subscriptions.slice(start, start + PUSH_BATCH_SIZE)
      await Promise.all(batch.map(async (subscription) => {
        const endpointHash = await hashEndpoint(subscription.endpoint)
        const { data: claimRows, error: claimError } = await admin.rpc(
          'claim_push_notification_delivery',
          {
            p_announcement_id: announcement.id,
            p_user_id: subscription.user_id,
            p_endpoint_hash: endpointHash,
            p_stale_before: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
          },
        )

        if (claimError) {
          summary.failed += 1
          summary.warning = 'Some push attempts could not be recorded.'
          console.error('Could not atomically claim a push attempt:', claimError)
          return
        }

        const claim = Array.isArray(claimRows) ? claimRows[0] : null
        if (!claim?.delivery_id) {
          summary.skipped += 1
          return
        }
        if (!claim.claimed) {
          summary.skipped += 1
          return
        }

        summary.attempted += 1
        if (!isSupportedPushEndpoint(subscription.endpoint)) {
          summary.failed += 1
          summary.warning = 'Some registered devices have invalid push endpoints.'
          try {
            await saveDeliveryResult(admin, claim.delivery_id, 'failed', null, 'UnsupportedEndpoint', false)
          } catch (recordError) {
            console.error('Could not record an invalid push endpoint:', recordError)
          }
          return
        }

        let response: { statusCode?: number }
        try {
          response = await sendNotification({
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          }, payload, {
            TTL: 86_400,
            urgency: announcement.category === 'Important' || announcement.category === 'Security' ? 'high' : 'normal',
            topic,
            timeout: 10_000,
          })
        } catch (sendError) {
          const statusCode = getErrorStatus(sendError)
          const expired = statusCode === 404 || statusCode === 410
          const status = expired ? 'expired' : 'failed'

          try {
            await saveDeliveryResult(
              admin,
              claim.delivery_id,
              status,
              statusCode,
              getErrorName(sendError),
              !expired && isRetryableStatus(statusCode),
            )
          } catch (recordError) {
            console.error('Could not record push delivery result:', recordError)
          }

          if (expired) {
            summary.expired += 1
            const { error: removeError } = await admin
              .from('push_subscriptions')
              .delete()
              .eq('id', subscription.id)
            if (removeError) {
              summary.warning = 'An expired device could not be removed automatically.'
              console.error('Could not remove expired push subscription:', removeError)
            }
          } else {
            summary.failed += 1
            summary.warning = 'Some devices did not accept the push notification.'
            console.error('Push delivery failed:', {
              statusCode,
              error: getErrorName(sendError),
            })
          }
          return
        }

        try {
          const responseStatus = typeof response.statusCode === 'number' ? response.statusCode : null
          await saveDeliveryResult(admin, claim.delivery_id, 'sent', responseStatus, null, false)
          summary.sent += 1
        } catch (recordError) {
          summary.failed += 1
          summary.warning = 'A push was accepted, but its result could not be recorded.'
          console.error('Could not record successful push delivery:', recordError)
        }
      }))
    }

    if (summary.failed || summary.expired) summary.status = 'partial'
    if (summary.warning) {
      summary.warning = `${summary.warning} The in-app announcement is still available.`
    }
    return summary
  } catch (error) {
    console.error('Could not deliver announcement push notifications:', error)
    return {
      status: 'failed',
      attempted: 0,
      sent: 0,
      failed: 0,
      expired: 0,
      skipped: 0,
      warning: 'Push delivery could not be completed. The in-app announcement is still available.',
    }
  }
}
