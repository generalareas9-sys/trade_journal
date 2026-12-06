
export type SendEmailInput = {
  to: string
  subject: string
  html: string
  text: string
  idempotencyKey?: string
}

export type SendEmailResult = {
  messageId: string | null
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function requiredSecret(name: string): string {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new Error(`${name} is not configured.`)
  return value
}

function validateEmailAddress(value: string, label: string) {
  if (value.length > 254 || !EMAIL_PATTERN.test(value) || /[\r\n]/.test(value)) {
    throw new Error(`${label} is invalid.`)
  }
}

function validateEmailInput(input: SendEmailInput) {
  validateEmailAddress(input.to, 'Recipient email')

  if (
    !input.subject.trim() ||
    input.subject.length > 200 ||
    /[\r\n]/.test(input.subject)
  ) {
    throw new Error('Email subject is invalid.')
  }
}

function safeBrevoError(error: unknown, apiKey: string): string {
  let message = error instanceof Error ? error.message : 'Unknown provider error.'
  if (apiKey) message = message.split(apiKey).join('[redacted]')
  return message.replace(/[\r\n]+/g, ' ').slice(0, 300)
}

async function sendWithSmtp(
  input: SendEmailInput,
  replyTo: string,
  sender: string,
): Promise<SendEmailResult> {
  const host = requiredSecret('SMTP_HOST')
  const port = Number(requiredSecret('SMTP_PORT'))
  const user = requiredSecret('SMTP_USER')
  const pass = requiredSecret('SMTP_PASS')

  if (/[\r\n]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP host or port configuration is invalid.')
  }

  if (port === 25 || port === 587) {
    throw new Error('Supabase Edge Functions block SMTP ports 25 and 587. Use an allowed TLS port such as 465.')
  }

  const nodemailer = await import('npm:nodemailer@6.10.1')
  const transporter = nodemailer.default.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    auth: { user, pass },
    tls: { minVersion: 'TLSv1.2' },
  })

  try {
    const result = await transporter.sendMail({
      from: sender,
      to: input.to,
      replyTo,
      subject: input.subject,
      html: input.html,
      text: input.text,
    })

    return {
      messageId: typeof result.messageId === 'string' ? result.messageId : null,
    }
  } finally {
    transporter.close()
  }
}

async function sendWithResend(
  input: SendEmailInput,
  from: string,
  replyTo: string,
): Promise<SendEmailResult> {
  const apiKey = requiredSecret('RESEND_API_KEY')

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  }

  if (input.idempotencyKey) {
    headers['Idempotency-Key'] = input.idempotencyKey
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      from,
      to: [input.to],
      reply_to: replyTo,
      subject: input.subject,
      html: input.html,
      text: input.text,
    }),
  })

  const responseText = await response.text()
  let responseBody: { id?: unknown; message?: unknown; name?: unknown } = {}

  try {
    responseBody = JSON.parse(responseText)
  } catch {
    responseBody = {}
  }

  if (!response.ok) {
    const reason = String(
      responseBody.message || responseBody.name || 'email delivery failed',
    ).slice(0, 300)

    throw new Error(`Resend returned ${response.status}: ${reason}`)
  }

  return {
    messageId: typeof responseBody.id === 'string' ? responseBody.id : null,
  }
}

async function sendWithBrevo(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = requiredSecret('BREVO_API_KEY')
  const senderEmail = requiredSecret('BREVO_FROM_EMAIL')
  const senderName = requiredSecret('BREVO_FROM_NAME')

  if (input.idempotencyKey && !UUID_PATTERN.test(input.idempotencyKey)) {
    throw new Error('Brevo idempotency key must be a UUID.')
  }

  validateEmailAddress(senderEmail, 'BREVO_FROM_EMAIL')
  if (/[\r\n]/.test(senderName)) {
    throw new Error('BREVO_FROM_NAME is invalid.')
  }

  const supportEmail = Deno.env.get('SUPPORT_EMAIL')?.trim()
  if (supportEmail) validateEmailAddress(supportEmail, 'SUPPORT_EMAIL')

  const body = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: input.to }],
    subject: input.subject,
    htmlContent: input.html,
    textContent: input.text,
    ...(input.idempotencyKey
      ? { headers: { idempotencyKey: input.idempotencyKey } }
      : {}),
    ...(supportEmail ? { replyTo: { email: supportEmail } } : {}),
  }

  let response: Response
  try {
    response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify(body),
    })
  } catch (error) {
    throw new Error(`Brevo request failed: ${safeBrevoError(error, apiKey)}`)
  }

  const responseText = await response.text()
  let responseBody: { messageId?: unknown; message?: unknown; code?: unknown } = {}

  try {
    responseBody = JSON.parse(responseText)
  } catch {
    responseBody = {}
  }

  if (!response.ok) {
    const reason = responseBody.message || responseBody.code || 'email delivery failed'
    throw new Error(
      `Brevo returned ${response.status}: ${safeBrevoError(new Error(String(reason)), apiKey)}`,
    )
  }

  return {
    messageId: typeof responseBody.messageId === 'string' ? responseBody.messageId : null,
  }
}

export async function sendCustomerEmail(
  input: SendEmailInput,
): Promise<SendEmailResult> {
  validateEmailInput(input)
  return await sendWithBrevo(input)
}

export async function sendEmail(
  input: SendEmailInput,
): Promise<SendEmailResult> {
  validateEmailInput(input)
  const provider = requiredSecret('EMAIL_PROVIDER').toLowerCase()
  const from = requiredSecret('EMAIL_FROM')
  const replyTo = requiredSecret('SUPPORT_EMAIL')

  if (from.length > 320 || /[\r\n]/.test(from)) {
    throw new Error('EMAIL_FROM is invalid.')
  }

  validateEmailAddress(replyTo, 'SUPPORT_EMAIL')

  if (provider === 'resend') {
    return await sendWithResend(input, from, replyTo)
  }

  if (provider === 'smtp') {
    return await sendWithSmtp(input, replyTo, from)
  }

  throw new Error('EMAIL_PROVIDER must be either "resend" or "smtp".')
}
