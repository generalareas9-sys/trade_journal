import assert from 'node:assert/strict'
import test from 'node:test'
import { isMissingTableError, normalizeSupabaseError, SCHEMA_ERROR_MESSAGE } from './supabaseErrors.js'

test('normalizeSupabaseError distinguishes missing payouts table (PGRST205) from missing column', () => {
  const raw = {
    code: 'PGRST205',
    message: "Could not find the table 'public.payouts' in the schema cache",
  }
  assert.equal(isMissingTableError(raw), true)
  const normalized = normalizeSupabaseError(raw)
  assert.ok(normalized instanceof Error)
  assert.match(normalized.message, /payouts table has not been created/i)
  assert.match(normalized.message, /20261214100000_add_payouts\.sql/)
  assert.doesNotMatch(normalized.message, /missing a column/i)
})

test('normalizeSupabaseError still reports missing column for PGRST204 / 42703', () => {
  const raw = {
    code: 'PGRST204',
    message: "Could not find the 'firm' column of 'payouts' in the schema cache",
  }
  assert.equal(isMissingTableError(raw), false)
  const normalized = normalizeSupabaseError(raw)
  assert.equal(normalized.message, SCHEMA_ERROR_MESSAGE)
})

test('normalizeSupabaseError passes unrelated errors through unchanged', () => {
  const raw = { code: '42501', message: 'new row violates row-level security policy' }
  assert.equal(normalizeSupabaseError(raw), raw)
})
