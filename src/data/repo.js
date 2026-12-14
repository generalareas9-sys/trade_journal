import { supabase } from '../lib/supabase'
import { calculateTradePnl } from '../utils/trading'
import { payoutFromRow, payoutToRow } from '../utils/payouts'
import { isMissingTableError, normalizeSupabaseError } from './supabaseErrors'
import { tradeExtraFromRow, tradeExtraToRow } from './tradeExtra'

/*
 * Exported row mappers: tradeFromRow, tradeToRow, journalFromRow,
 * journalToRow, noteFromRow, noteToRow, playbookFromRow, playbookToRow,
 * accountFromRow, accountToRow, payoutFromRow, payoutToRow.
 * Exported data access: listTrades, createTrade, updateTrade, deleteTrade,
 * insertTradesBulk, deleteTradesByBatch, deleteDemoTrades, listJournalEntries,
 * upsertJournalEntry, deleteJournalEntry, listNotes, createNote, updateNote, deleteNote,
 * listPlaybooks, createPlaybook, updatePlaybook, deletePlaybook, listAccounts,
 * createAccount, updateAccount, deleteAccount, listPayouts, createPayout,
 * updatePayout, deletePayout, upsertPayout, deleteAllPayouts, getProfileSettings,
 * updateProfileSettings, updateProfileDisplayName.
 * Account cleanup: deleteAllUserRows, deleteAllTrades.
 */

const PAGE_SIZE = 1000
const BULK_SIZE = 500
const JOURNAL_MOODS = ['😞', '😐', '🙂', '😄', '🔥']

function journalMoodFromRow(value) {
  if (Number.isInteger(value) && value >= 1 && value <= JOURNAL_MOODS.length) return JOURNAL_MOODS[value - 1]
  return typeof value === 'string' ? value : null
}

function journalMoodToRow(value) {
  if (Number.isInteger(value) && value >= 1 && value <= JOURNAL_MOODS.length) return JOURNAL_MOODS[value - 1]
  if (typeof value === 'string') return value
  return null
}

function journalNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

const tradeFields = [
  ['id', 'id'],
  ['openedAt', 'entry_time'],
  ['closedAt', 'exit_time'],
  ['symbol', 'symbol'],
  ['side', 'side'],
  ['entry', 'entry_price', 'number'],
  ['exit', 'exit_price', 'number'],
  ['size', 'size', 'number'],
  ['pnl', 'pnl', 'number'],
  ['fees', 'fees', 'number'],
  ['riskAmount', 'risk_amount', 'number'],
  ['rrr', 'rrr', 'number'],
  ['strategy', 'strategy'],
  ['result', 'result'],
  ['isDemo', 'is_demo', 'boolean'],
  ['session', 'session'],
  ['preAnalysis', 'pre_analysis'],
  ['followedRules', 'followed_rules'],
  ['entryConditionMet', 'entry_condition_met'],
  ['management', 'management'],
  ['screenshotBefore', 'screenshot_before'],
  ['screenshotAfter', 'screenshot_after'],
  ['psychBefore', 'psych_before'],
  ['psychAfter', 'psych_after'],
  ['riskManagement', 'risk_management'],
  ['stopLossSystem', 'stop_loss_system'],
  ['takeProfitSystem', 'take_profit_system'],
  ['exitCondition', 'exit_condition'],
  ['notes', 'notes'],
  ['account', 'account_id'],
  ['importBatchId', 'import_batch_id'],
]

const noteFields = [
  ['id', 'id'],
  ['title', 'title'],
  ['folder', 'folder'],
  ['body', 'body'],
  ['updatedAt', 'updated_at'],
]

const accountFields = [
  ['id', 'id'],
  ['name', 'name'],
  ['broker', 'broker'],
  ['currency', 'currency'],
]

const numericFields = {
  trades: new Set(['entry', 'exit', 'size', 'pnl', 'fees', 'riskAmount', 'rrr']),
  notes: new Set(),
  accounts: new Set(),
}
const arrayFields = {
  trades: new Set(['mistakes']),
  notes: new Set(),
  accounts: new Set(),
}

const legacyTradeTagPrefixes = {
  'mistake:': ['mistakes', 'array'],
  'outcome:': ['outcome'],
  'point-value:': ['pointValue', 'number'],
  'pnl-override:': ['pnlOverride', 'number'],
  'result-override:': ['resultOverride'],
  'status:': ['status'],
  'r-multiple:': ['rMultiple', 'number'],
  'quantity:': ['quantity', 'number'],
  'tag:': ['tag'],
  'trade-date:': ['date'],
  'pointValue:': ['pointValue', 'number'],
  'pnlOverride:': ['pnlOverride', 'number'],
  'resultOverride:': ['resultOverride'],
  'rMultiple:': ['rMultiple', 'number'],
}

function legacyTradeMetadata(tags) {
  const metadata = { mistakes: [] }
  const userTags = []
  for (const tag of Array.isArray(tags) ? tags : []) {
    if (typeof tag !== 'string') continue
    const prefix = Object.keys(legacyTradeTagPrefixes).find((candidate) => tag.startsWith(candidate))
    if (!prefix) {
      userTags.push(tag)
      continue
    }
    const [field, type] = legacyTradeTagPrefixes[prefix]
    const value = tag.slice(prefix.length)
    if (type === 'array') metadata[field].push(value)
    else if (type === 'number') {
      const numeric = Number(value)
      if (Number.isFinite(numeric)) metadata[field] = numeric
    } else metadata[field] = value
  }
  return { metadata, userTags }
}

function fromRow(row, fields, collection) {
  if (!row || typeof row !== 'object') return null
  const result = {}
  for (const [camel, snake] of fields) {
    if (!Object.prototype.hasOwnProperty.call(row, snake)) continue
    const value = row[snake]
    if (value === null || value === undefined) {
      result[camel] = value
    } else if (numericFields[collection].has(camel)) {
      const numeric = Number(value)
      result[camel] = Number.isNaN(numeric) ? value : numeric
    } else if (arrayFields[collection]?.has(camel)) {
      result[camel] = Array.isArray(value) ? value : []
    } else {
      result[camel] = value
    }
  }
  return result
}

function toRow(value, fields, collection) {
  if (!value || typeof value !== 'object') return {}
  const result = {}
  for (const [camel, snake] of fields) {
    let fieldValue = value[camel]
    if (fieldValue === undefined) continue
    if (numericFields[collection].has(camel) && fieldValue !== null && fieldValue !== '') {
      const numeric = Number(fieldValue)
      if (!Number.isNaN(numeric)) fieldValue = numeric
    } else if (arrayFields[collection]?.has(camel) && !Array.isArray(fieldValue)) {
      fieldValue = []
    }
    result[snake] = fieldValue
  }
  return result
}

export function tradeFromRow(row) {
  const trade = fromRow(row, tradeFields, 'trades')
  if (!trade) return null
  const extra = row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra) ? row.extra : {}
  const legacy = legacyTradeMetadata(row.tags)
  Object.assign(trade, tradeExtraFromRow(extra, legacy.metadata))
  trade.tags = legacy.userTags
  if (!trade.tag) trade.tag = trade.tags[0] || ''
  if (!trade.mistakes) trade.mistakes = []
  trade.setupUsed = typeof trade.setupUsed === 'string' ? trade.setupUsed : ''
  trade.confluencesObserved = Array.isArray(trade.confluencesObserved)
    ? trade.confluencesObserved.filter((value) => typeof value === 'string')
    : []
  trade.mostImportantConfluence = typeof trade.mostImportantConfluence === 'string'
    ? trade.mostImportantConfluence
    : ''
  trade.date = trade.date || (trade.openedAt ? String(trade.openedAt).slice(0, 10) : '')
  trade.entryTime = trade.openedAt
  trade.exitTime = trade.closedAt
  trade.entryPrice = trade.entry
  trade.exitPrice = trade.exit
  trade.outcome = trade.outcome ?? trade.result
  const calculatedPnl = calculateTradePnl(trade)
  const calculatedResult = calculatedPnl > 0 ? 'Win' : calculatedPnl < 0 ? 'Loss' : 'Breakeven'
  if (trade.resultOverride === undefined && trade.result && trade.result !== calculatedResult) trade.resultOverride = trade.result
  trade.status = trade.status || 'Closed'
  return trade
}

export function tradeToRow(trade) {
  const normalized = { ...trade }
  if (normalized.openedAt === undefined && normalized.entryTime !== undefined) normalized.openedAt = normalized.entryTime
  if (normalized.closedAt === undefined && normalized.exitTime !== undefined) normalized.closedAt = normalized.exitTime
  if (normalized.entry === undefined && normalized.entryPrice !== undefined) normalized.entry = normalized.entryPrice
  if (normalized.exit === undefined && normalized.exitPrice !== undefined) normalized.exit = normalized.exitPrice
  const row = toRow(normalized, tradeFields, 'trades')
  row.tags = Array.isArray(normalized.tags) ? normalized.tags.filter((tag) => typeof tag === 'string') : []
  row.result = normalized.result ?? normalized.outcome
  row.extra = tradeExtraToRow(normalized)
  if (['all', 'main', 'funded', ''].includes(row.account_id)) delete row.account_id
  delete row.id
  return row
}

export function journalFromRow(row) {
  if (!row || typeof row !== 'object') return null
  const metadata = row.rules && typeof row.rules === 'object' && !Array.isArray(row.rules) ? row.rules : {}
  const rules = Array.isArray(row.rules) ? row.rules : Array.isArray(metadata.rules) ? metadata.rules : []
  return {
    ...metadata,
    date: row.entry_date,
    mood: journalMoodFromRow(row.mood),
    plan: row.pre_market ?? metadata.plan ?? '',
    review: row.post_trade ?? metadata.review ?? '',
    rules,
    tags: Array.isArray(metadata.tags) ? metadata.tags : [],
    bias: metadata.bias || '',
    levels: metadata.levels || '',
    news: metadata.news || '',
    maxRisk: metadata.maxRisk ?? '',
    maxTrades: metadata.maxTrades ?? '',
    lesson: metadata.lesson || '',
    rating: journalNumber(metadata.rating, 0),
    energy: journalNumber(metadata.energy, 3),
    sleep: journalNumber(metadata.sleep),
    followedPlan: Boolean(metadata.followedPlan),
    mistakes: Array.isArray(metadata.mistakes) ? metadata.mistakes : [],
    images: Array.isArray(metadata.images) ? metadata.images : [],
  }
}

export function journalToRow(entry) {
  const { date, entry_date: ignoredEntryDate, userId: ignoredUserId, mood, plan, preMarket, review, ...extra } = entry || {}
  void ignoredEntryDate
  void ignoredUserId
  const rules = {
    ...extra,
    rules: Array.isArray(entry?.rules) ? entry.rules : [],
    tags: Array.isArray(entry?.tags) ? entry.tags : [],
    bias: entry?.bias || '',
    levels: entry?.levels || '',
    news: entry?.news || '',
    maxRisk: journalNumber(entry?.maxRisk),
    maxTrades: journalNumber(entry?.maxTrades),
    lesson: entry?.lesson || '',
    rating: journalNumber(entry?.rating, 0),
    energy: journalNumber(entry?.energy, 3),
    sleep: journalNumber(entry?.sleep),
    followedPlan: Boolean(entry?.followedPlan),
    mistakes: Array.isArray(entry?.mistakes) ? entry.mistakes : [],
    images: Array.isArray(entry?.images) ? entry.images : [],
  }
  const entryDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : date
  return {
    entry_date: entryDate,
    mood: journalMoodToRow(mood),
    pre_market: String(preMarket ?? plan ?? ''),
    post_trade: String(review ?? ''),
    rules,
  }
}

export function noteFromRow(row) {
  const note = fromRow(row, noteFields, 'notes')
  if (note) note.date = note.updatedAt || ''
  return note
}

export function noteToRow(note) {
  const row = toRow(note, noteFields, 'notes')
  delete row.id
  if (!row.updated_at) row.updated_at = new Date().toISOString()
  return row
}

export function playbookFromRow(row) {
  if (!row || typeof row !== 'object') return null
  const checklist = row.checklist && typeof row.checklist === 'object' && !Array.isArray(row.checklist) ? row.checklist : {}
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    entry: Array.isArray(row.entry_rules) ? row.entry_rules : [],
    exit: Array.isArray(row.exit_rules) ? row.exit_rules : [],
    short: checklist.short || '',
    color: checklist.color || 'purple',
    trades: Number(checklist.trades) || 0,
    winRate: Number(checklist.winRate) || 0,
    profitFactor: Number(checklist.profitFactor) || 0,
    checklist,
  }
}

export function playbookToRow(playbook) {
  const { id: ignoredId, name, description, entry, exit, ...metadata } = playbook || {}
  void ignoredId
  const { checklist = {}, ...extras } = metadata
  return {
    name,
    description: description || '',
    entry_rules: Array.isArray(entry) ? entry : [],
    exit_rules: Array.isArray(exit) ? exit : [],
    checklist: { ...checklist, ...extras },
  }
}

export function accountFromRow(row) {
  const account = fromRow(row, accountFields, 'accounts')
  return account ? { ...account, balance: 0 } : null
}

export function accountToRow(account) {
  const row = toRow(account, accountFields, 'accounts')
  if (!row.currency) row.currency = 'USD'
  delete row.id
  return row
}

export { payoutFromRow, payoutToRow }

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function runQuery(buildQuery, mapData = (data) => data) {
  try {
    const { data, error, count } = await buildQuery()
    if (error) return { data: null, error: normalizeSupabaseError(error) }
    return { data: mapData(data, count), error: null }
  } catch (error) {
    return { data: null, error: normalizeSupabaseError(error) }
  }
}

async function insertOne(table, value, toRow, fromRowMapper) {
  return runQuery(() => supabase.from(table).insert(toRow(value)).select('*').single(), fromRowMapper)
}

async function upsertOne(table, userId, value, toRow, fromRowMapper) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to save data.') }
  const row = toRow(value)
  if (value?.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id)) {
    row.id = value.id
  }
  row.user_id = userId
  return runQuery(() => supabase.from(table).upsert(row, { onConflict: 'id' }).select('*').single(), fromRowMapper)
}

async function deleteOne(table, id) {
  return runQuery(() => supabase.from(table).delete().eq('id', id).select('id'), (rows) => ({ count: rows?.length || 0 }))
}

export async function listTrades(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load trades.') }
  try {
    const trades = []
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('trades')
        .select('*')
        .eq('user_id', userId)
        .order('entry_time', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (error) return { data: null, error: normalizeSupabaseError(error) }
      trades.push(...(data || []).map(tradeFromRow))
      if (!data || data.length < PAGE_SIZE) break
    }
    return { data: trades, error: null }
  } catch (error) {
    return { data: null, error: normalizeSupabaseError(error) }
  }
}

export async function createTrade(trade) {
  return insertOne('trades', trade, tradeToRow, tradeFromRow)
}

export async function upsertTrade(userId, trade) {
  return upsertOne('trades', userId, trade, tradeToRow, tradeFromRow)
}

export async function updateTrade(id, patch) {
  const row = tradeToRow(patch)
  delete row.id
  return runQuery(() => supabase.from('trades').update(row).eq('id', id).select('*').single(), tradeFromRow)
}

export async function deleteTrade(id) {
  return deleteOne('trades', id)
}

export async function insertTradesBulk(trades) {
  const failedChunks = []
  let insertedCount = 0
  const insertedTrades = []
  const items = Array.isArray(trades) ? trades : []
  for (let offset = 0; offset < items.length; offset += BULK_SIZE) {
    const chunk = items.slice(offset, offset + BULK_SIZE)
    try {
      const { data, error } = await supabase.from('trades').insert(chunk.map(tradeToRow)).select('*')
      if (error) failedChunks.push({ chunk: Math.floor(offset / BULK_SIZE), startIndex: offset, count: chunk.length, error: normalizeSupabaseError(error) })
      else {
        insertedCount += data?.length ?? chunk.length
        ;(data || []).forEach((row, index) => insertedTrades.push({ index: offset + index, trade: tradeFromRow(row) }))
      }
    } catch (error) {
      failedChunks.push({ chunk: Math.floor(offset / BULK_SIZE), startIndex: offset, count: chunk.length, error: normalizeSupabaseError(error) })
    }
  }
  return { data: { insertedCount, failedChunks, insertedTrades }, error: failedChunks.length ? failedChunks[0].error : null }
}

export async function upsertTradesBulk(userId, trades) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to save trades.') }
  const failedChunks = []
  const insertedTrades = []
  const items = Array.isArray(trades) ? trades : []
  const indexesById = new Map(items.map((trade, index) => [trade.id, index]))
  for (let offset = 0; offset < items.length; offset += BULK_SIZE) {
    const chunk = items.slice(offset, offset + BULK_SIZE).map((trade) => {
      const row = tradeToRow(trade)
      if (trade.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trade.id)) row.id = trade.id
      row.user_id = userId
      return row
    })
    try {
      const { data, error } = await supabase.from('trades').upsert(chunk, { onConflict: 'id' }).select('*')
      if (error) failedChunks.push({ chunk: Math.floor(offset / BULK_SIZE), startIndex: offset, count: chunk.length, error: normalizeSupabaseError(error) })
      else (data || []).forEach((row) => insertedTrades.push({ index: indexesById.get(row.id), trade: tradeFromRow(row) }))
    } catch (error) {
      failedChunks.push({ chunk: Math.floor(offset / BULK_SIZE), startIndex: offset, count: chunk.length, error: normalizeSupabaseError(error) })
    }
  }
  return {
    data: { insertedCount: insertedTrades.length, failedChunks, insertedTrades },
    error: failedChunks.length ? failedChunks[0].error : null,
  }
}

export async function deleteTradesByBatch(importBatchId) {
  return runQuery(() => supabase.from('trades').delete().eq('import_batch_id', importBatchId).select('id'), (rows) => ({ count: rows?.length || 0 }))
}

export async function deleteDemoTrades() {
  return runQuery(() => supabase.from('trades').delete().eq('is_demo', true).select('id'), (rows) => ({ count: rows?.length || 0 }))
}

export async function deleteAllTrades(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to delete trades.') }
  return runQuery(() => supabase.from('trades').delete().eq('user_id', userId).select('id'), (rows) => ({ count: rows?.length || 0 }))
}

export async function deleteAllUserRows(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required.') }
  const tables = ['trades', 'payouts', 'journal_entries', 'notes', 'playbooks', 'accounts', 'profiles']
  const deleted = {}
  for (const table of tables) {
    const result = await runQuery(
      () => supabase.from(table).delete().eq('user_id', userId).select('user_id'),
      (rows) => rows?.length || 0,
    )
    if (result.error) return { data: { deleted, failedTable: table }, error: result.error }
    deleted[table] = result.data
  }
  return { data: { deleted }, error: null }
}

export async function listJournalEntries(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load journal entries.') }
  return runQuery(() => supabase.from('journal_entries').select('*').eq('user_id', userId).order('entry_date', { ascending: false }), (rows) => (rows || []).map(journalFromRow))
}

export async function upsertJournalEntry(entry) {
  const row = journalToRow(entry)
  if (entry?.userId) row.user_id = entry.userId
  return runQuery(() => supabase.from('journal_entries').upsert(row, { onConflict: 'user_id,entry_date' }).select('*').single(), journalFromRow)
}

export async function deleteJournalEntry(entryDate) {
  return runQuery(() => supabase.from('journal_entries').delete().eq('entry_date', entryDate).select('entry_date'), (rows) => ({ count: rows?.length || 0 }))
}

export async function listNotes(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load notes.') }
  return runQuery(() => supabase.from('notes').select('*').eq('user_id', userId).order('updated_at', { ascending: false }), (rows) => (rows || []).map(noteFromRow))
}

export async function createNote(note) {
  return insertOne('notes', note, noteToRow, noteFromRow)
}

export async function upsertNote(userId, note) {
  return upsertOne('notes', userId, note, noteToRow, noteFromRow)
}

export async function updateNote(id, patch) {
  const row = noteToRow(patch)
  delete row.id
  return runQuery(() => supabase.from('notes').update(row).eq('id', id).select('*').single(), noteFromRow)
}

export async function deleteNote(id) {
  return deleteOne('notes', id)
}

export async function listPlaybooks(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load playbooks.') }
  return runQuery(() => supabase.from('playbooks').select('*').eq('user_id', userId).order('name', { ascending: true }), (rows) => (rows || []).map(playbookFromRow))
}

export async function createPlaybook(playbook) {
  return insertOne('playbooks', playbook, playbookToRow, playbookFromRow)
}

export async function upsertPlaybook(userId, playbook) {
  return upsertOne('playbooks', userId, playbook, playbookToRow, playbookFromRow)
}

export async function updatePlaybook(id, patch) {
  const row = playbookToRow(patch)
  delete row.id
  return runQuery(() => supabase.from('playbooks').update(row).eq('id', id).select('*').single(), playbookFromRow)
}

export async function deletePlaybook(id) {
  return deleteOne('playbooks', id)
}

export async function listAccounts(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load accounts.') }
  return runQuery(() => supabase.from('accounts').select('*').eq('user_id', userId).order('created_at', { ascending: false }), (rows) => (rows || []).map(accountFromRow))
}

export async function createAccount(account) {
  return insertOne('accounts', account, accountToRow, accountFromRow)
}

export async function upsertAccount(userId, account) {
  return upsertOne('accounts', userId, account, accountToRow, accountFromRow)
}

export async function updateAccount(id, patch) {
  const row = accountToRow(patch)
  delete row.id
  return runQuery(() => supabase.from('accounts').update(row).eq('id', id).select('*').single(), accountFromRow)
}

export async function deleteAccount(id) {
  return deleteOne('accounts', id)
}

export async function listPayouts(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load payouts.') }
  try {
    const payouts = []
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('payouts')
        .select('*')
        .eq('user_id', userId)
        .order('payout_date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (error) return { data: null, error: normalizeSupabaseError(error) }
      payouts.push(...(data || []).map(payoutFromRow))
      if (!data || data.length < PAGE_SIZE) break
    }
    return { data: payouts, error: null }
  } catch (error) {
    return { data: null, error: normalizeSupabaseError(error) }
  }
}

export async function createPayout(payout) {
  const row = payoutToRow(payout)
  if (payout?.id && UUID_PATTERN.test(payout.id)) row.id = payout.id
  return runQuery(() => supabase.from('payouts').insert(row).select('*').single(), payoutFromRow)
}

export async function updatePayout(id, patch) {
  const row = payoutToRow(patch)
  delete row.id
  return runQuery(() => supabase.from('payouts').update(row).eq('id', id).select('*').single(), payoutFromRow)
}

export async function upsertPayout(payout) {
  const row = payoutToRow(payout)
  if (payout?.id && UUID_PATTERN.test(payout.id)) row.id = payout.id
  return runQuery(() => supabase.from('payouts').upsert(row, { onConflict: 'id' }).select('*').single(), payoutFromRow)
}

export async function deletePayout(id) {
  return deleteOne('payouts', id)
}

export async function deleteAllPayouts(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to delete payouts.') }
  return runQuery(() => supabase.from('payouts').delete().eq('user_id', userId).select('id'), (rows) => ({ count: rows?.length || 0 }))
}

export async function getProfileSettings(userId) {
  if (!userId) return { data: null, error: new Error('A user id is required to load settings.') }
  return runQuery(() => supabase.from('profiles').select('settings,display_name').eq('user_id', userId).maybeSingle(), (profile) => ({
    ...(profile?.settings || {}),
    profile: { ...(profile?.settings?.profile || {}), name: profile?.display_name || profile?.settings?.profile?.name || '' },
  }))
}

export async function updateProfileSettings(userId, settings) {
  if (!userId) return { data: null, error: new Error('A user id is required to save settings.') }
  return runQuery(() => supabase.from('profiles').update({ settings }).eq('user_id', userId).select('settings').single(), (profile) => profile?.settings || {})
}

export async function updateProfileDisplayName(userId, displayName) {
  if (!userId) return { data: null, error: new Error('A user id is required to update the profile.') }
  return runQuery(() => supabase.from('profiles').update({ display_name: displayName }).eq('user_id', userId).select('display_name').single(), (profile) => ({ name: profile?.display_name || '' }))
}

export async function getUserDataCounts(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to count account data.') }
  const tables = ['trades', 'journal_entries', 'notes', 'playbooks', 'accounts', 'payouts']
  const results = await Promise.all(tables.map(async (table) => {
    try {
      const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).eq('user_id', userId)
      if (error) {
        if (table === 'payouts' && isMissingTableError(error)) return { table, count: 'Not migrated' }
        return { table, error: normalizeSupabaseError(error) }
      }
      return { table, count: count ?? 0 }
    } catch (error) {
      return { table, error: normalizeSupabaseError(error) }
    }
  }))
  const failure = results.find((result) => result.error)
  if (failure) return { data: null, error: failure.error }
  return { data: Object.fromEntries(results.map(({ table, count }) => [table, count])), error: null }
}

export async function getAiConversationHistory(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load AI history.') }
  return runQuery(
    () => supabase.from('ai_conversation_history').select('messages').eq('user_id', userId).maybeSingle(),
    (row) => ({
      exists: Boolean(row),
      messages: Array.isArray(row?.messages) ? row.messages : [],
    }),
  )
}

export async function upsertAiConversationHistory(userId, messages) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to save AI history.') }
  if (!Array.isArray(messages) || messages.length > 30) return { data: null, error: new Error('AI history must contain 30 messages or fewer.') }
  const safeMessages = messages
    .filter((message) => (message?.role === 'user' || message?.role === 'assistant') && typeof message.content === 'string')
    .map(({ role, content, error }) => ({ role, content, ...(error === true ? { error: true } : {}) }))
  return runQuery(
    () => supabase.from('ai_conversation_history')
      .upsert({ user_id: userId, messages: safeMessages, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      .select('messages')
      .single(),
    (row) => Array.isArray(row?.messages) ? row.messages : [],
  )
}

function backtestSnapshotFromRow(row) {
  if (!row || typeof row !== 'object') return null
  const snapshot = row.snapshot && typeof row.snapshot === 'object' && !Array.isArray(row.snapshot) ? row.snapshot : {}
  return {
    id: row.id,
    strategy: row.strategy,
    symbol: row.symbol,
    snapshot,
    createdAt: row.created_at,
  }
}

export async function listBacktestSnapshots(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load backtest snapshots.') }
  return runQuery(
    () => supabase.from('backtest_snapshots').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
    (rows) => (rows || []).map(backtestSnapshotFromRow),
  )
}

export async function upsertBacktestSnapshot(userId, snapshot) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to save a backtest snapshot.') }
  if (!snapshot?.id || !snapshot.strategy || !snapshot.symbol) return { data: null, error: new Error('Backtest snapshot details are incomplete.') }
  const row = {
    id: snapshot.id,
    user_id: userId,
    strategy: snapshot.strategy,
    symbol: snapshot.symbol,
    snapshot: snapshot.snapshot || {},
    ...(snapshot.createdAt ? { created_at: snapshot.createdAt } : {}),
  }
  return runQuery(
    () => supabase.from('backtest_snapshots').upsert(row, { onConflict: 'id' }).select('*').single(),
    backtestSnapshotFromRow,
  )
}

export async function deleteBacktestSnapshot(userId, snapshotId) {
  if (!userId || !snapshotId) return { data: null, error: new Error('A signed-in user and snapshot id are required.') }
  return runQuery(
    () => supabase.from('backtest_snapshots').delete().eq('user_id', userId).eq('id', snapshotId).select('id'),
    (rows) => ({ count: rows?.length || 0 }),
  )
}

function riskCalculationFromRow(row) {
  if (!row || typeof row !== 'object') return null
  return {
    id: row.id,
    title: row.title,
    inputs: row.inputs && typeof row.inputs === 'object' && !Array.isArray(row.inputs) ? row.inputs : {},
    results: row.results && typeof row.results === 'object' && !Array.isArray(row.results) ? row.results : {},
    createdAt: row.created_at,
  }
}

export async function listRiskCalculations(userId) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to load risk calculations.') }
  return runQuery(
    () => supabase.from('risk_calculations').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
    (rows) => (rows || []).map(riskCalculationFromRow),
  )
}

export async function upsertRiskCalculation(userId, calculation) {
  if (!userId) return { data: null, error: new Error('A signed-in user is required to save a risk calculation.') }
  if (!calculation?.id || !calculation.title) return { data: null, error: new Error('Risk calculation details are incomplete.') }
  const row = {
    id: calculation.id,
    user_id: userId,
    title: calculation.title,
    inputs: calculation.inputs || {},
    results: calculation.results || {},
    ...(calculation.createdAt ? { created_at: calculation.createdAt } : {}),
  }
  return runQuery(
    () => supabase.from('risk_calculations').upsert(row, { onConflict: 'id' }).select('*').single(),
    riskCalculationFromRow,
  )
}

export async function deleteRiskCalculation(userId, calculationId) {
  if (!userId || !calculationId) return { data: null, error: new Error('A signed-in user and calculation id are required.') }
  return runQuery(
    () => supabase.from('risk_calculations').delete().eq('user_id', userId).eq('id', calculationId).select('id'),
    (rows) => ({ count: rows?.length || 0 }),
  )
}
