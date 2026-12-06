import { supabaseService } from './activation.ts'
import { fetch } from 'https://deno.land/std@0.203.0/fetch/mod.ts'

/** Send activation congratulatory email via Resend */
export async function processActivationEmail(event: any) {
  // Ensure we have a claim; if not, claim now
  const activation = event ?? (await claimActivation())
  if (!activation) return

  const idempotencyKey = activation.payment_reference // unique per payment
  const body = {
    from: 'no-reply@tradejournal.io',
    to: activation.user_email, // assume we can join user email later
    subject: 'Your subscription is active!',
    html: await Deno.readTextFile('./_shared/emailTemplates/activationEmail.html')
      .then((t) => t.replace('{{user}}', activation.user_name ?? 'Trader')),
  }

  try {
    const response = await fetch('https://api.resend.com/v1/email', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`Resend error ${response.status}`)
    await supabaseService
      .from('subscription_activation_events')
      .update({ email_status: 'sent' })
      .eq('id', activation.id)
    return { success: true }
  } catch (e) {
    await supabaseService
      .from('subscription_activation_events')
      .update({ email_status: 'failed' })
      .eq('id', activation.id)
    return { success: false, error: e }
  }
}

/** Helper to claim an event for processing */
async function claimActivation() {
  const now = new Date().toISOString()
  const leaseTimeout = new Date(Date.now() - 10 * 60 * 1000).toISOString()

  const { data, error } = await supabaseService
    .from('subscription_activation_events')
    .update({ email_status: 'sending', claim_at: now })
    .match({ email_status: 'pending' })
    .or(
      `email_status.eq.failed,first_attempt_at.gt.${new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()},email_status.eq.sending,claim_at.lt.${leaseTimeout}`
    )
    .select()
    .limit(1)
    .single()
  if (error) return null
  return data
}
