import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { deliverAnnouncementPush } from '../_shared/pushDelivery.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const categories = ['Product Update', 'New Feature', 'Maintenance', 'Important', 'Security']
const plans = ['essential', 'pro', 'ultra']
const audiences = ['all', 'active_subscribers', 'plan']

type AnnouncementStatus = 'draft' | 'published' | 'archived'
type AnnouncementInput = {
  title: string
  message: string
  category: string
  destination_path: string | null
  audience: string
  target_plan: string | null
  status: AnnouncementStatus
  scheduled_at: string
  published_at: string | null
  expires_at: string | null
}

function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDate(value: unknown, label: string, optional = false): string | null {
  if (optional && (value === null || value === '')) return null
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be a valid date and time.`)
  }
  return new Date(value).toISOString()
}

function isSafeInAppDestination(value: string) {
  if (!value) return true
  if (value.length > 500 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false
  if (/[\u0000-\u001f\u007f]/.test(value)) return false
  try {
    const target = new URL(value, 'https://tradejournal.invalid')
    return target.origin === 'https://tradejournal.invalid'
  } catch {
    return false
  }
}

function validateAnnouncement(value: Record<string, unknown>, previousPublishedAt: string | null): AnnouncementInput {
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const message = typeof value.message === 'string' ? value.message.trim() : ''
  const category = typeof value.category === 'string' ? value.category : ''
  const destinationPath = typeof value.destination_path === 'string'
    ? value.destination_path.trim()
    : ''
  const audience = typeof value.audience === 'string' ? value.audience : ''
  const targetPlan = typeof value.target_plan === 'string' ? value.target_plan : null
  const status = value.status as AnnouncementStatus

  if (title.length < 1 || title.length > 140) throw new Error('Title must be between 1 and 140 characters.')
  if (message.length < 1 || message.length > 5000) throw new Error('Message must be between 1 and 5000 characters.')
  if (!categories.includes(category)) throw new Error('Choose a valid notification category.')
  if (!isSafeInAppDestination(destinationPath)) {
    throw new Error('Destination must be a safe in-app path beginning with a single slash and no longer than 500 characters.')
  }
  if (!audiences.includes(audience)) throw new Error('Choose a valid audience.')
  if (audience === 'plan' && (!targetPlan || !plans.includes(targetPlan))) {
    throw new Error('Choose a supported subscription plan.')
  }
  if (audience !== 'plan' && targetPlan !== null) throw new Error('A subscription plan is only valid for a plan audience.')
  if (!['draft', 'published'].includes(status)) throw new Error('Choose draft or published status.')

  const scheduledAt = parseDate(value.scheduled_at, 'Publication date')
  const expiresAt = parseDate(value.expires_at, 'Expiration date', true)
  if (expiresAt && Date.parse(expiresAt) <= Date.parse(scheduledAt!)) {
    throw new Error('Expiration date must be later than the publication date.')
  }

  return {
    title,
    message,
    category,
    destination_path: destinationPath || null,
    audience,
    target_plan: audience === 'plan' ? targetPlan : null,
    status,
    scheduled_at: scheduledAt!,
    published_at: status === 'published' ? previousPublishedAt || scheduledAt : null,
    expires_at: expiresAt,
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed.' })

  try {
    const authorization = request.headers.get('Authorization')
    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const configuredAdminId = Deno.env.get('ADMIN_USER_ID')

    if (!authorization?.startsWith('Bearer ')) {
      return jsonResponse(401, { error: 'Authentication required.' })
    }
    if (!url || !anonKey || !serviceRoleKey) {
      console.error('Notification administration is missing Supabase server configuration.')
      return jsonResponse(500, { error: 'Notification management is not configured.' })
    }
    if (!configuredAdminId) {
      console.error('Notification administration requires ADMIN_USER_ID.')
      return jsonResponse(500, { error: 'Administrator access is not configured.' })
    }

    const token = authorization.slice('Bearer '.length)
    const authClient = createClient(url, anonKey, { auth: { persistSession: false } })
    const { data: authData, error: authError } = await authClient.auth.getUser(token)
    if (authError || !authData.user) return jsonResponse(401, { error: 'Session invalid or expired.' })
    if (authData.user.id !== configuredAdminId) {
      return jsonResponse(403, { error: 'Access denied. You do not have administrator permissions.' })
    }

    const bodyText = await request.text()
    if (bodyText.length > 20_000) return jsonResponse(413, { error: 'Request is too large.' })
    let body: unknown
    try {
      body = JSON.parse(bodyText)
    } catch {
      return jsonResponse(400, { error: 'Request body must be valid JSON.' })
    }
    if (!isRecord(body) || typeof body.action !== 'string') {
      return jsonResponse(400, { error: 'A notification management action is required.' })
    }

    const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } })
    const action = body.action

    if (action === 'list') {
      const { data, error } = await admin
        .from('announcements')
        .select('*')
        .order('created_at', { ascending: false })
      if (error) {
        console.error('Could not list in-app announcements:', error)
        return jsonResponse(500, { error: 'Could not load announcements.' })
      }
      return jsonResponse(200, { announcements: data || [] })
    }

    if (action === 'create' || action === 'update') {
      const id = typeof body.id === 'string' ? body.id : null
      if (action === 'update' && !id) return jsonResponse(400, { error: 'An announcement ID is required.' })

      let existing: { published_at: string | null; status: string } | null = null
      if (action === 'update') {
        const { data, error } = await admin
          .from('announcements')
          .select('id,published_at,status')
          .eq('id', id!)
          .maybeSingle()
        if (error) {
          console.error('Could not load announcement for editing:', error)
          return jsonResponse(500, { error: 'Could not load this announcement for editing.' })
        }
        if (!data) return jsonResponse(404, { error: 'Announcement not found.' })
        existing = data
      }

      let values: AnnouncementInput
      try {
        values = validateAnnouncement(body, existing?.published_at || null)
      } catch (error) {
        return jsonResponse(400, { error: error instanceof Error ? error.message : 'Announcement details are invalid.' })
      }

      const result = action === 'create'
        ? await admin.from('announcements').insert({ ...values, created_by: authData.user.id }).select('*').single()
        : await admin
          .from('announcements')
          .update({ ...values, updated_at: new Date().toISOString() })
          .eq('id', id!)
          .select('*')
          .single()
      const { data, error } = result
      if (error) {
        console.error(`Could not ${action} in-app announcement:`, error)
        return jsonResponse(500, { error: `Could not ${action} announcement.` })
      }

      const shouldSendPush = values.status === 'published'
        && Date.parse(values.scheduled_at) <= Date.now()
        && (!values.expires_at || Date.parse(values.expires_at) > Date.now())
        && (action === 'create' || existing?.status === 'draft')
      const pushDelivery = shouldSendPush
        ? await deliverAnnouncementPush(admin, data)
        : null

      return jsonResponse(200, {
        announcement: data,
        ...(pushDelivery ? { pushDelivery } : {}),
      })
    }

    if (action === 'restore' || action === 'resend') {
      if (typeof body.id !== 'string') return jsonResponse(400, { error: 'An announcement ID is required.' })

      const { data, error } = await admin
        .from('announcements')
        .select('*')
        .eq('id', body.id)
        .maybeSingle()
      if (error) {
        console.error(`Could not load announcement for ${action}:`, error)
        return jsonResponse(500, { error: `Could not ${action} announcement.` })
      }
      if (!data) return jsonResponse(404, { error: 'Announcement not found.' })

      if (action === 'restore') {
        if (data.status !== 'archived') return jsonResponse(409, { error: 'Only archived announcements can be restored.' })
        const { data: restored, error: restoreError } = await admin
          .from('announcements')
          .update({
            status: 'published',
            published_at: data.published_at || data.scheduled_at,
            updated_at: new Date().toISOString(),
          })
          .eq('id', body.id)
          .select('*')
          .single()
        if (restoreError) {
          console.error('Could not restore in-app announcement:', restoreError)
          return jsonResponse(500, { error: 'Could not restore announcement.' })
        }
        return jsonResponse(200, { announcement: restored, pushDelivery: null })
      }

      if (data.status !== 'published') {
        return jsonResponse(409, { error: 'Only published announcements can resend push notifications.' })
      }
      if (Date.parse(data.scheduled_at) > Date.now()) {
        return jsonResponse(409, { error: 'Future scheduled announcements cannot be resent before they are due.' })
      }
      if (data.expires_at && Date.parse(data.expires_at) <= Date.now()) {
        return jsonResponse(409, { error: 'Expired announcements cannot be resent.' })
      }

      const pushDelivery = await deliverAnnouncementPush(admin, data)
      return jsonResponse(200, { announcement: data, pushDelivery })
    }

    if (action === 'archive' || action === 'delete') {
      if (typeof body.id !== 'string') return jsonResponse(400, { error: 'An announcement ID is required.' })
      if (action === 'delete') {
        const { data, error } = await admin
          .from('announcements')
          .delete()
          .eq('id', body.id)
          .select('id')
          .maybeSingle()
        if (error) {
          console.error('Could not delete in-app announcement:', error)
          return jsonResponse(500, { error: 'Could not delete announcement.' })
        }
        if (!data) return jsonResponse(404, { error: 'Announcement not found.' })
        return jsonResponse(200, { deleted: true })
      }

      const { data, error } = await admin
        .from('announcements')
        .update({ status: 'archived', updated_at: new Date().toISOString() })
        .eq('id', body.id)
        .select('*')
        .maybeSingle()
      if (error) {
        console.error('Could not archive in-app announcement:', error)
        return jsonResponse(500, { error: 'Could not archive announcement.' })
      }
      if (!data) return jsonResponse(404, { error: 'Announcement not found.' })
      return jsonResponse(200, { announcement: data })
    }

    return jsonResponse(400, { error: 'Unsupported notification management action.' })
  } catch (error) {
    console.error('Unexpected in-app notification administration failure:', error)
    return jsonResponse(500, { error: 'Unexpected notification management failure.' })
  }
})
