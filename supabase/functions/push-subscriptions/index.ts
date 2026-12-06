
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

    const body = await request.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return respond(400, { error: 'Invalid request body.' })
    }

    const admin = createClient(url, serviceRoleKey, {
      auth: { persistSession: false },
    })

    if (body.action === 'subscribe') {
      const subscription = body.subscription

      if (
        !subscription ||
        typeof subscription.endpoint !== 'string' ||
        typeof subscription.keys?.p256dh !== 'string' ||
        typeof subscription.keys?.auth !== 'string'
      ) {
        return respond(400, { error: 'Invalid browser subscription.' })
      }

      let endpoint: URL
      try {
        endpoint = new URL(subscription.endpoint)
      } catch {
        return respond(400, { error: 'Invalid subscription endpoint.' })
      }

      if (
        endpoint.protocol !== 'https:' ||
        subscription.endpoint.length > 4096 ||
        subscription.keys.p256dh.length > 512 ||
        subscription.keys.auth.length > 512
      ) {
        return respond(400, { error: 'Subscription details are invalid.' })
      }

      const { error } = await admin
        .from('push_subscriptions')
        .upsert({
          user_id: authData.user.id,
          endpoint: subscription.endpoint,
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'endpoint' })

      if (error) {
        console.error('Could not save push subscription:', error)
        return respond(500, { error: 'Could not enable browser notifications.' })
      }

      return respond(200, { success: true })
    }

    if (body.action === 'unsubscribe') {
      if (
        typeof body.endpoint !== 'string' ||
        body.endpoint.length > 4096
      ) {
        return respond(400, { error: 'A valid subscription endpoint is required.' })
      }

      const { error } = await admin
        .from('push_subscriptions')
        .delete()
        .eq('user_id', authData.user.id)
        .eq('endpoint', body.endpoint)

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
