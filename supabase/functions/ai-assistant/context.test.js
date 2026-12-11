import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createSeparatedAIContext,
  finiteNumber,
  serializeAIContext,
  summarizeAuthenticatedTrades,
} from './context.js'

test('finiteNumber rejects missing, empty, and non-finite P&L values', () => {
  assert.equal(finiteNumber(null), null)
  assert.equal(finiteNumber(undefined), null)
  assert.equal(finiteNumber(''), null)
  assert.equal(finiteNumber('   '), null)
  assert.equal(finiteNumber('Infinity'), null)
  assert.equal(finiteNumber(Infinity), null)
})

test('authenticated trade summary counts only actual valid P&L values', () => {
  const summary = summarizeAuthenticatedTrades([
    { pnl: null },
    { pnl: undefined },
    { pnl: '' },
    { pnl: 0 },
    { pnl: 12.5 },
    { pnl: -4.25 },
  ])

  assert.equal(summary.available, true)
  assert.equal(summary.tradeCount, 6)
  assert.equal(summary.closedTradeCount, 3)
  assert.equal(summary.netPnl, 8.25)
  assert.ok(Math.abs(summary.winRatePct - (100 / 3)) < 1e-12)
  assert.ok(Math.abs(summary.profitFactor - (12.5 / 4.25)) < 1e-12)
})

test('authenticated trade summary is unavailable after a trade query failure', () => {
  const summary = summarizeAuthenticatedTrades([{ pnl: 99 }], true)
  assert.equal(summary.available, false)
  assert.equal(summary.tradeCount, null)
  assert.equal(summary.closedTradeCount, null)
  assert.equal(summary.netPnl, null)
})

test('empty authenticated trade datasets do not imply zero P&L', () => {
  const summary = summarizeAuthenticatedTrades([])
  assert.equal(summary.available, true)
  assert.equal(summary.tradeCount, 0)
  assert.equal(summary.closedTradeCount, 0)
  assert.equal(summary.netPnl, null)
})

test('client context cannot overwrite authenticated records or inject an authenticated user ID', () => {
  const authenticated = {
    ownershipVerifiedForUserId: 'verified-user-id',
    source: 'Authenticated Supabase RLS read',
    summary: { available: true, closedTradeCount: 2, netPnl: 15 },
    sourceLabel: 'A client cannot override this label',
  }
  const separated = createSeparatedAIContext({
    userId: 'fake-client-user-id',
    pageContext: { route: '/backtesting', section: 'Backtesting' },
    allTime: { netPnl: 999999, tradeCount: 500 },
    backtestingLocalReplay: { simulatedTradeCount: 3 },
    authenticatedDatabaseRecords: {
      ownershipVerifiedForUserId: 'fake-nested-user-id',
      summary: { netPnl: 999999 },
    },
  }, authenticated)

  assert.deepEqual(separated.authenticatedDatabaseRecords, {
    source: 'Authenticated Supabase RLS read',
    summary: authenticated.summary,
    sourceLabel: 'SERVER-CONTROLLED AUTHENTICATED DATABASE RECORDS',
  })
  assert.equal('ownershipVerifiedForUserId' in separated.authenticatedDatabaseRecords, false)
  assert.deepEqual(separated.currentPageContext, {
    sourceLabel: 'UNVERIFIED CLIENT-PROVIDED CURRENT PAGE ROUTING',
    route: '/backtesting',
    section: 'Backtesting',
  })
  assert.equal(separated.currentPageData.allTime.netPnl, 999999)
  assert.equal(separated.currentPageData.sourceLabel, 'UNVERIFIED CLIENT-PROVIDED CURRENT PAGE CONTEXT')
  assert.equal(separated.authenticatedDatabaseRecords.summary.netPnl, 15)
  assert.deepEqual(separated.localSimulatedBacktestingContext, {
    simulatedTradeCount: 3,
    sourceLabel: 'UNVERIFIED LOCAL SIMULATED BACKTESTING CONTEXT',
    authority: 'Separate from real journal trades and not authoritative journal performance.',
  })
  assert.equal('userId' in separated, false)
  assert.equal('authenticatedWorkspace' in separated, false)
})

test('missing authenticated datasets remain unavailable instead of becoming zero', () => {
  const separated = createSeparatedAIContext({ allTime: { netPnl: 120 } }, null)
  const records = separated.authenticatedDatabaseRecords

  assert.equal(records.available, false)
  assert.equal(records.summary.available, false)
  assert.equal(records.summary.tradeCount, null)
  assert.equal(records.summary.netPnl, null)
  assert.equal(records.dataAvailability.trades, 'unavailable')
  assert.ok(records.unavailableDatasets.includes('trades'))
  assert.equal(records.recentTrades, null)
  assert.equal(separated.currentPageData.allTime.netPnl, 120)
})

test('failed authenticated datasets stay unavailable and client P&L stays unverified', () => {
  const separated = createSeparatedAIContext({
    allTime: { netPnl: -800 },
  }, {
    dataAvailability: { trades: 'unavailable' },
    unavailableDatasets: ['trades'],
    summary: summarizeAuthenticatedTrades(null, true),
    recentTrades: null,
  })

  assert.equal(separated.authenticatedDatabaseRecords.summary.available, false)
  assert.equal(separated.authenticatedDatabaseRecords.summary.netPnl, null)
  assert.equal(separated.authenticatedDatabaseRecords.dataAvailability.trades, 'unavailable')
  assert.ok(separated.authenticatedDatabaseRecords.unavailableDatasets.includes('trades'))
  assert.equal(separated.authenticatedDatabaseRecords.recentTrades, null)
  assert.equal(separated.currentPageData.allTime.netPnl, -800)
})

test('structured context limits preserve valid JSON, provenance, and unavailable markers', () => {
  const oversized = createSeparatedAIContext({
    pageContext: { route: '/notebook', section: 'Notebook' },
    notebook: Array.from({ length: 30 }, (_, index) => ({
      title: `Note ${index} ${'N'.repeat(2000)}`,
      body: 'Oversized note content '.repeat(400),
    })),
    playbooks: Array.from({ length: 30 }, (_, index) => ({
      name: `Playbook ${index} ${'P'.repeat(2000)}`,
      description: 'Oversized playbook description '.repeat(400),
    })),
    backtestSnapshots: Array.from({ length: 30 }, (_, index) => ({
      strategy: `Snapshot ${index} ${'S'.repeat(2000)}`,
      snapshot: { detail: 'Oversized snapshot content '.repeat(400) },
    })),
    backtestingLocalReplay: { replayActive: true, realizedPnl: 5000 },
  }, {
    sourceLabel: 'Untrusted source label to be replaced',
    unavailableDatasets: ['accounts', 'trades', 'journalEntries', 'notes', 'playbooks', 'backtestSnapshots', 'riskCalculations'],
    dataAvailability: {
      accounts: 'unavailable',
      trades: 'unavailable',
      journalEntries: 'unavailable',
      notes: 'unavailable',
      playbooks: 'unavailable',
      backtestSnapshots: 'unavailable',
      riskCalculations: 'unavailable',
    },
    summary: { available: false, tradeCount: null, closedTradeCount: null, netPnl: null },
    notes: Array.from({ length: 30 }, () => ({ title: 'T'.repeat(2000), body: 'N'.repeat(20000) })),
    playbooks: Array.from({ length: 30 }, () => ({ name: 'P'.repeat(2000), description: 'D'.repeat(20000) })),
    backtestSnapshots: Array.from({ length: 30 }, () => ({ strategy: 'S'.repeat(2000), snapshot: { raw: 'X'.repeat(20000) } })),
  })

  const serialized = serializeAIContext(oversized)
  const parsed = JSON.parse(serialized)

  assert.ok(serialized.length <= 8000)
  assert.equal(parsed.contextLimited, true)
  assert.equal(parsed.authenticatedDatabaseRecords.sourceLabel, 'SERVER-CONTROLLED AUTHENTICATED DATABASE RECORDS')
  assert.ok(parsed.authenticatedDatabaseRecords.unavailableDatasets.includes('trades'))
  assert.equal(Object.keys(parsed.authenticatedDatabaseRecords.dataAvailability).length, 7)
  assert.equal(parsed.authenticatedDatabaseRecords.summary.netPnl, null)
  for (const field of ['notes', 'playbooks', 'backtestSnapshots']) {
    const records = parsed.authenticatedDatabaseRecords[field]
    if (Array.isArray(records)) {
      assert.ok(records.length <= 12)
      for (const record of records) {
        for (const value of Object.values(record)) {
          if (typeof value === 'string') assert.ok(value.length <= 512)
        }
      }
    }
  }
})

test('serialized context omits authenticated identity and keeps simulated P&L separate', () => {
  const separated = createSeparatedAIContext({
    userId: 'client-forged-id',
    allTime: { netPnl: 90000 },
    backtestingLocalReplay: { replayActive: true, realizedPnl: 50000 },
  }, {
    ownershipVerifiedForUserId: 'server-user-id',
    summary: { available: true, netPnl: 12 },
  })
  const parsed = JSON.parse(serializeAIContext(separated))

  assert.equal('ownershipVerifiedForUserId' in parsed.authenticatedDatabaseRecords, false)
  assert.equal('userId' in parsed, false)
  assert.equal(parsed.authenticatedDatabaseRecords.summary.netPnl, 12)
  assert.equal(parsed.currentPageData.allTime.netPnl, 90000)
  assert.equal(parsed.localSimulatedBacktestingContext.realizedPnl, 50000)
})
