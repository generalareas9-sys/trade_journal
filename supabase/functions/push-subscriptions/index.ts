
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function respond(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function isSupportedPushEndpoint(endpoint: URL) {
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
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (request.method !== 'POST') {
    return respond(405, { error: 'Method not allowed.' })
  }

  try {
    const authorization = request.headers.get('Authorization')
    if (!authorization?.startsWith('Bearer ')) {
      return respond(401, { error: 'Authentication required.' })
    }

    const url = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

    if (!url || !anonKey || !serviceRoleKey) {
      return respond(500, { error: 'Server configuration is incomplete.' })
    }

    const token = authorization.slice('Bearer '.length)
    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false },
    })

    const { data: authData, error: authError } =
      await authClient.auth.getUser(token)

    if (authError || !authData.user) {
      return respond(401, { error: 'Session invalid or expired.' })
    }

    const bodyText = await request.text()
    if (bodyText.length > 16_384) {
      return respond(413, { error: 'Request is too large.' })
    }

    let body: unknown
    try {
      body = JSON.parse(bodyText)
    } catch {
      return respond(400, { error: 'Request body must be valid JSON.' })
    }

    if (!isRecord(body) || typeof body.action !== 'string') {
      return respond(400, { error: 'Invalid request body.' })
    }

    const admin = createClient(url, serviceRoleKey, {
      auth: { persistSession: false },
    })

    if (body.action === 'list') {
      const currentEndpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
      const { data, error } = await admin
        .from('push_subscriptions')
        .select('id,endpoint,device_label,created_at,updated_at')
        .eq('user_id', authData.user.id)
        .order('created_at', { ascending: false })

      if (error) {
        console.error('Could not list registered push devices:', error)
        return respond(500, { error: 'Could not load registered devices.' })
      }

      return respond(200, {
        devices: (data || []).map((device) => ({
          id: device.id,
          label: device.device_label,
          created_at: device.created_at,
          updated_at: device.updated_at,
          is_current: Boolean(currentEndpoint && device.endpoint === currentEndpoint),
        })),
      })
    }

    if (body.action === 'subscribe') {
      const subscription = body.subscription

      if (
        !isRecord(subscription) ||
        typeof subscription.endpoint !== 'string' ||
          !isRecord(subscription.keys)
      ) {
        return respond(400, { error: 'Invalid browser subscription.' })
      }

      const keys = subscription.keys
        if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') {
          return respond(400, { error: 'Invalid browser subscription.' })
        }
      let endpoint: URL
      try {
        endpoint = new URL(subscription.endpoint)
      } catch {
        return respond(400, { error: 'Invalid subscription endpoint.' })
      }

      if (
        !isSupportedPushEndpoint(endpoint) ||
        subscription.endpoint.length > 4096 ||
        keys.p256dh.length > 512 ||
        keys.auth.length > 512 ||
        !/^[A-Za-z0-9_-]+$/.test(keys.p256dh) ||
        !/^[A-Za-z0-9_-]+$/.test(keys.auth)
      ) {
        return respond(400, { error: 'Subscription details are invalid.' })
      }

      const values = {
        user_id: authData.user.id,
        endpoint: subscription.endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        device_label: typeof body.deviceLabel === 'string'
          ? body.deviceLabel.replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 64) || 'Browser device'
          : 'Browser device',
        updated_at: new Date().toISOString(),
      }
      const { data: existing, error: lookupError } = await admin
        .from('push_subscriptions')
        .select('id,user_id')
        .eq('endpoint', subscription.endpoint)
        .maybeSingle()

      if (lookupError) {
        console.error('Could not check push subscription ownership:', lookupError)
        return respond(500, { error: 'Could not enable browser notifications.' })
      }

      if (existing && existing.user_id !== authData.user.id) {
        return respond(409, { error: 'This browser subscription is registered to another account. Disable it there before using it here.' })
      }

      const saveResult = existing
        ? await admin
          .from('push_subscriptions')
          .update(values)
          .eq('id', existing.id)
          .eq('user_id', authData.user.id)
        : await admin
          .from('push_subscriptions')
          .insert(values)

      if (saveResult.error) {
        if (saveResult.error.code === '23505') {
          return respond(409, { error: 'This browser subscription changed while it was being saved. Please try again.' })
        }
        console.error('Could not save push subscription:', saveResult.error)
        return respond(500, { error: 'Could not enable browser notifications.' })
      }

      return respond(200, { success: true })
    }

    if (body.action === 'unsubscribe') {
      const subscriptionId = typeof body.subscriptionId === 'string' ? body.subscriptionId : ''
      const endpointValue = typeof body.endpoint === 'string' ? body.endpoint : ''
      if (!subscriptionId && (!endpointValue || endpointValue.length > 4096)) {
        return respond(400, { error: 'A registered device is required.' })
      }

      let removal = admin
        .from('push_subscriptions')
        .delete()
        .eq('user_id', authData.user.id)
      if (subscriptionId) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subscriptionId)) {
          return respond(400, { error: 'The registered device ID is invalid.' })
        }
        removal = removal.eq('id', subscriptionId)
      } else {
        removal = removal.eq('endpoint', endpointValue)
      }
      const { error } = await removal

      if (error) {
        console.error('Could not remove push subscription:', error)
        return respond(500, { error: 'Could not disable browser notifications.' })
      }

      return respond(200, { success: true })
    }

    return respond(400, { error: 'Unsupported subscription action.' })
  } catch (error) {
    console.error('Push subscription request failed:', error)
    return respond(500, { error: 'Unexpected subscription failure.' })
  }
})
