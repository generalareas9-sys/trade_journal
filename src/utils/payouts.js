import { format } from 'date-fns'

export const PAYOUT_TYPES = [
  'Payout withdrawn',
  'Challenge passed',
  'Milestone / achievement',
  'Other',
]

export const PAYOUT_STATUSES = ['Requested', 'Received']

export const PAYOUT_CURRENCIES = ['USD', 'EUR', 'GBP', 'ETB']

export const PAYOUT_PERIOD_PRESETS = ['Week', 'Month', 'Challenge phase', 'Custom']

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PAYOUT_TYPE_SET = new Set(PAYOUT_TYPES)
const PAYOUT_STATUS_SET = new Set(PAYOUT_STATUSES)

export function payoutFromRow(row) {
  if (!row || typeof row !== 'object') return null
  const extra = row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra) ? row.extra : {}
  const amount = Number(row.amount)
  return {
    id: row.id,
    date: typeof row.payout_date === 'string' ? row.payout_date.slice(0, 10) : '',
    amount: Number.isFinite(amount) ? amount : 0,
    currency: typeof row.currency === 'string' && row.currency.trim() ? row.currency.trim() : 'USD',
    type: PAYOUT_TYPE_SET.has(row.type) ? row.type : 'Payout withdrawn',
    periodLabel: typeof row.period_label === 'string' ? row.period_label : '',
    periodType: typeof extra.periodType === 'string' ? extra.periodType : '',
    accountId: typeof row.account_id === 'string' ? row.account_id : '',
    firm: typeof row.firm === 'string' ? row.firm : '',
    status: PAYOUT_STATUS_SET.has(row.status) ? row.status : 'Received',
    description: typeof row.description === 'string' ? row.description : '',
    tags: Array.isArray(row.tags) ? row.tags.filter((tag) => typeof tag === 'string') : [],
    screenshots: Array.isArray(row.screenshots)
      ? row.screenshots.filter((path) => typeof path === 'string' && path.trim()).slice(0, 5)
      : [],
    extra,
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || '',
  }
}

export function payoutToRow(payout) {
  const value = payout && typeof payout === 'object' ? payout : {}
  const amount = Number(value.amount)
  const rawDate = typeof value.date === 'string' ? value.date.trim() : ''
  const payoutDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : rawDate
  const rawAccountId = typeof value.accountId === 'string' ? value.accountId.trim() : ''
  const accountId = UUID_PATTERN.test(rawAccountId) ? rawAccountId : null
  const extraBase = value.extra && typeof value.extra === 'object' && !Array.isArray(value.extra) ? { ...value.extra } : {}
  if (typeof value.periodType === 'string' && value.periodType.trim()) extraBase.periodType = value.periodType.trim()
  else delete extraBase.periodType

  return {
    payout_date: payoutDate,
    amount: Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0,
    currency: typeof value.currency === 'string' && value.currency.trim() ? value.currency.trim().slice(0, 16) : 'USD',
    type: PAYOUT_TYPE_SET.has(value.type) ? value.type : 'Payout withdrawn',
    period_label: typeof value.periodLabel === 'string' ? value.periodLabel.trim().slice(0, 120) : '',
    account_id: accountId,
    firm: typeof value.firm === 'string' ? value.firm.trim().slice(0, 120) : '',
    status: PAYOUT_STATUS_SET.has(value.status) ? value.status : 'Received',
    description: typeof value.description === 'string' ? value.description.slice(0, 2000) : '',
    tags: Array.isArray(value.tags)
      ? [...new Set(value.tags.filter((tag) => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean))]
      : [],
    screenshots: Array.isArray(value.screenshots)
      ? value.screenshots.filter((path) => typeof path === 'string' && path.trim()).slice(0, 5)
      : [],
    extra: extraBase,
  }
}

const CURRENCY_SYMBOLS = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
}

export function normalizePayoutCurrency(value) {
  const trimmed = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return trimmed ? trimmed.slice(0, 16) : 'USD'
}

export function defaultPayoutCurrency(currencyDisplay) {
  const normalized = normalizePayoutCurrency(currencyDisplay)
  if (PAYOUT_CURRENCIES.includes(normalized)) return normalized
  return normalized || 'USD'
}

export function formatPayoutMoney(amount, currencyCode = 'USD') {
  const safeAmount = Number.isFinite(Number(amount)) ? Number(amount) : 0
  const code = normalizePayoutCurrency(currencyCode)
  const decimals = Math.abs(safeAmount % 1) < 0.005 ? 0 : 2
  const formatted = Math.abs(safeAmount).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: 2,
  })
  const sign = safeAmount < 0 ? '-' : ''
  const symbol = CURRENCY_SYMBOLS[code]
  if (symbol) return `${sign}${symbol}${formatted}`
  return `${sign}${code} ${formatted}`
}

export function summarizePayoutsByCurrency(payouts, now = new Date()) {
  const list = Array.isArray(payouts) ? payouts : []
  const currentMonth = format(now, 'yyyy-MM')
  const groups = new Map()

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const amount = Number(item.amount)
    if (!Number.isFinite(amount) || amount <= 0) continue
    const code = normalizePayoutCurrency(item.currency)
    const entry = groups.get(code) || {
      currency: code,
      count: 0,
      monthTotal: 0,
      allTimeTotal: 0,
      receivedTotal: 0,
      requestedTotal: 0,
      largest: 0,
      average: 0,
    }
    entry.count += 1
    entry.allTimeTotal = Number((entry.allTimeTotal + amount).toFixed(2))
    if (typeof item.date === 'string' && item.date.slice(0, 7) === currentMonth) {
      entry.monthTotal = Number((entry.monthTotal + amount).toFixed(2))
    }
    if (item.status === 'Requested') {
      entry.requestedTotal = Number((entry.requestedTotal + amount).toFixed(2))
    } else {
      entry.receivedTotal = Number((entry.receivedTotal + amount).toFixed(2))
    }
    if (amount > entry.largest) entry.largest = amount
    groups.set(code, entry)
  }

  const currencies = [...groups.values()]
    .map((entry) => ({
      ...entry,
      average: entry.count ? Number((entry.allTimeTotal / entry.count).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.allTimeTotal - a.allTimeTotal || a.currency.localeCompare(b.currency))

  return {
    totalCount: list.length,
    receivedCount: list.filter((item) => item?.status !== 'Requested').length,
    requestedCount: list.filter((item) => item?.status === 'Requested').length,
    currencies,
  }
}

export function resolveAccountLabel(payout, accountsById) {
  if (!payout) return ''
  const account = payout.accountId ? accountsById.get(payout.accountId) : null
  if (account) {
    return account.broker ? `${account.name} (${account.broker})` : account.name
  }
  return payout.firm || ''
}

export function filterAndSortPayouts(payouts, filters = {}, accounts = []) {
  const list = Array.isArray(payouts) ? payouts : []
  const accountsById = new Map((Array.isArray(accounts) ? accounts : []).map((acc) => [acc.id, acc]))
  const query = typeof filters.query === 'string' ? filters.query.trim().toLowerCase() : ''

  const filtered = list.filter((item) => {
    if (!item || typeof item !== 'object') return false
    if (filters.startDate && (!item.date || item.date < filters.startDate)) return false
    if (filters.endDate && (!item.date || item.date > filters.endDate)) return false
    if (filters.type && filters.type !== 'all' && item.type !== filters.type) return false
    if (filters.status && filters.status !== 'all' && item.status !== filters.status) return false
    if (filters.currency && filters.currency !== 'all') {
      if (normalizePayoutCurrency(item.currency) !== normalizePayoutCurrency(filters.currency)) return false
    }
    if (filters.accountOrFirm && filters.accountOrFirm !== 'all') {
      if (filters.accountOrFirm.startsWith('account:')) {
        const targetId = filters.accountOrFirm.slice('account:'.length)
        if (item.accountId !== targetId) return false
      } else if (filters.accountOrFirm.startsWith('firm:')) {
        const targetFirm = filters.accountOrFirm.slice('firm:'.length).toLowerCase()
        if (String(item.firm || '').trim().toLowerCase() !== targetFirm) return false
      }
    }
    if (query) {
      const account = item.accountId ? accountsById.get(item.accountId) : null
      const haystack = [
        item.description || '',
        ...(Array.isArray(item.tags) ? item.tags : []),
        item.firm || '',
        item.periodLabel || '',
        account?.name || '',
        account?.broker || '',
      ].join(' ').toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })

  const sort = filters.sort || 'date-desc'
  return [...filtered].sort((a, b) => {
    if (sort === 'date-asc') {
      return String(a.date || '').localeCompare(String(b.date || ''))
        || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    }
    if (sort === 'amount-desc') {
      return (Number(b.amount) || 0) - (Number(a.amount) || 0)
        || String(b.date || '').localeCompare(String(a.date || ''))
    }
    if (sort === 'amount-asc') {
      return (Number(a.amount) || 0) - (Number(b.amount) || 0)
        || String(b.date || '').localeCompare(String(a.date || ''))
    }
    return String(b.date || '').localeCompare(String(a.date || ''))
      || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  })
}

export function payoutsToCsv(payouts, accounts = []) {
  const list = Array.isArray(payouts) ? payouts : []
  const accountsById = new Map((Array.isArray(accounts) ? accounts : []).map((acc) => [acc.id, acc]))
  const columns = ['Date', 'Amount', 'Currency', 'Type', 'Status', 'Period', 'Account', 'Firm', 'Tags', 'Description']
  const quote = (value) => {
    const raw = Array.isArray(value) ? value.join('; ') : String(value ?? '')
    return `"${raw.replaceAll('"', '""')}"`
  }

  const rows = list.map((item) => {
    const account = item.accountId ? accountsById.get(item.accountId) : null
    const accountLabel = account ? (account.broker ? `${account.name} (${account.broker})` : account.name) : ''
    return [
      item.date || '',
      Number.isFinite(Number(item.amount)) ? Number(item.amount).toFixed(2) : '0.00',
      normalizePayoutCurrency(item.currency),
      item.type || '',
      item.status || '',
      item.periodLabel || '',
      accountLabel,
      item.firm || '',
      Array.isArray(item.tags) ? item.tags : [],
      item.description || '',
    ].map(quote).join(',')
  })

  return [columns.join(','), ...rows].join('\r\n')
}
