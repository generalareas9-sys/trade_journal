export const SCHEMA_ERROR_MESSAGE =
  'Your database is missing a required column. Apply the latest additive migration in supabase/migrations/ (do not reset existing tables).'

export function isMissingTableError(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const message = typeof error?.message === 'string' ? error.message : ''
  return code === 'PGRST205'
    || code === '42P01'
    || /could not find the table/i.test(message)
    || /relation .* does not exist/i.test(message)
}

export function normalizeSupabaseError(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const message = typeof error?.message === 'string' ? error.message : ''
  if (isMissingTableError(error)) {
    console.warn(error)
    const tableMatch = message.match(/table ['"]?(?:public\.)?([a-z0-9_]+)['"]?/i)
      || message.match(/relation ['"]?(?:public\.)?([a-z0-9_]+)['"]?/i)
    const tableName = tableMatch?.[1] || ''
    if (tableName === 'payouts') {
      return new Error(
        'The payouts table has not been created in Supabase yet. Apply supabase/migrations/20261214100000_add_payouts.sql (additive only).',
      )
    }
    return new Error(
      `The database table${tableName ? ` "${tableName}"` : ''} is missing. Apply the pending migration in supabase/migrations/.`,
    )
  }
  if (code === 'PGRST204' || code === '42703' || /\bcolumn\b|schema cache/i.test(message)) {
    console.warn(error)
    return new Error(SCHEMA_ERROR_MESSAGE)
  }
  return error
}
