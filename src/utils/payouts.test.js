import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterAndSortPayouts,
  formatPayoutMoney,
  payoutFromRow,
  payoutsToCsv,
  payoutToRow,
  summarizePayoutsByCurrency,
} from './payouts.js'

test('summarizePayoutsByCurrency never combines different currencies', () => {
  const now = new Date('2026-12-14T10:00:00Z')
  const summary = summarizePayoutsByCurrency([
    { id: '1', date: '2026-12-10', amount: 1500, currency: 'USD', status: 'Received' },
    { id: '2', date: '2026-11-20', amount: 500, currency: 'USD', status: 'Requested' },
    { id: '3', date: '2026-12-05', amount: 25000, currency: 'ETB', status: 'Received' },
    { id: '4', date: '2026-12-01', amount: 800, currency: 'EUR', status: 'Received' },
  ], now)

  assert.equal(summary.totalCount, 4)
  assert.equal(summary.receivedCount, 3)
  assert.equal(summary.requestedCount, 1)
  assert.equal(summary.currencies.length, 3)

  const usd = summary.currencies.find((item) => item.currency === 'USD')
  const etb = summary.currencies.find((item) => item.currency === 'ETB')
  const eur = summary.currencies.find((item) => item.currency === 'EUR')

  assert.deepEqual(usd, {
    currency: 'USD',
    count: 2,
    monthTotal: 1500,
    allTimeTotal: 2000,
    receivedTotal: 1500,
    requestedTotal: 500,
    largest: 1500,
    average: 1000,
  })
  assert.equal(etb.allTimeTotal, 25000)
  assert.equal(etb.monthTotal, 25000)
  assert.equal(eur.allTimeTotal, 800)
})

test('filterAndSortPayouts filters by date, account/firm, type, status, currency, and search query', () => {
  const accounts = [{ id: 'acc-1', name: 'FTMO 100k', broker: 'FTMO' }]
  const items = [
    {
      id: 'p1',
      date: '2026-12-12',
      amount: 1200,
      currency: 'USD',
      type: 'Payout withdrawn',
      status: 'Received',
      accountId: 'acc-1',
      firm: 'FTMO',
      periodLabel: 'Week 12',
      description: 'First December withdrawal via Rise',
      tags: ['prop-firm', 'december'],
    },
    {
      id: 'p2',
      date: '2026-12-03',
      amount: 45000,
      currency: 'ETB',
      type: 'Challenge passed',
      status: 'Requested',
      accountId: '',
      firm: 'FundedNext',
      periodLabel: 'Phase 2',
      description: 'Passed evaluation target',
      tags: ['milestone'],
    },
  ]

  assert.equal(filterAndSortPayouts(items, { currency: 'ETB' }, accounts).length, 1)
  assert.equal(filterAndSortPayouts(items, { accountOrFirm: 'account:acc-1' }, accounts)[0].id, 'p1')
  assert.equal(filterAndSortPayouts(items, { accountOrFirm: 'firm:FundedNext' }, accounts)[0].id, 'p2')
  assert.equal(filterAndSortPayouts(items, { query: 'rise' }, accounts)[0].id, 'p1')
  assert.equal(filterAndSortPayouts(items, { query: 'milestone' }, accounts)[0].id, 'p2')
  assert.equal(filterAndSortPayouts(items, { startDate: '2026-12-10' }, accounts)[0].id, 'p1')
  assert.equal(filterAndSortPayouts(items, { sort: 'amount-desc' }, accounts)[0].id, 'p2')
})

test('payoutsToCsv exports entries without screenshots/images', () => {
  const csv = payoutsToCsv([
    {
      id: 'p1',
      date: '2026-12-12',
      amount: 1250.5,
      currency: 'USD',
      type: 'Payout withdrawn',
      status: 'Received',
      accountId: 'acc-1',
      firm: 'FTMO',
      periodLabel: 'Week 12',
      tags: ['prop', 'q4'],
      description: 'Line 1\nLine "2"',
      screenshots: ['user/payouts/p1/proof.jpg'],
    },
  ], [{ id: 'acc-1', name: 'Main Prop', broker: 'FTMO' }])

  assert.equal(csv.includes('proof.jpg'), false)
  assert.equal(csv.includes('screenshots'), false)
  assert.ok(csv.includes('Date,Amount,Currency,Type,Status,Period,Account,Firm,Tags,Description'))
  assert.ok(csv.includes('"1250.50"'))
  assert.ok(csv.includes('"Main Prop (FTMO)"'))
  assert.ok(csv.includes('"prop; q4"'))
  assert.ok(csv.includes('"Line 1\nLine ""2"""'))
})

test('formatPayoutMoney formats standard and custom currencies cleanly', () => {
  assert.equal(formatPayoutMoney(1200, 'USD'), '$1,200')
  assert.equal(formatPayoutMoney(1200.5, 'EUR'), '€1,200.50')
  assert.equal(formatPayoutMoney(45000, 'ETB'), 'ETB 45,000')
})

test('payoutToRow never emits user_id and maps fields safely', () => {
  const row = payoutToRow({
    id: '11111111-1111-4111-8111-111111111111',
    userId: 'spoofed-user',
    user_id: 'spoofed-user',
    date: '2026-12-14',
    amount: 2500.456,
    currency: 'ETB',
    type: 'Payout withdrawn',
    periodLabel: 'Week 12',
    periodType: 'Week',
    accountId: 'not-a-uuid',
    firm: 'FTMO',
    status: 'Received',
    description: 'First payout',
    tags: ['prop', 'prop', '  december  '],
    screenshots: ['u1/payouts/p1/1.jpg', 'u1/payouts/p1/2.jpg'],
  })

  assert.equal('user_id' in row, false)
  assert.equal('userId' in row, false)
  assert.equal('id' in row, false)
  assert.equal(row.payout_date, '2026-12-14')
  assert.equal(row.amount, 2500.46)
  assert.equal(row.account_id, null)
  assert.deepEqual(row.tags, ['prop', 'december'])
  assert.deepEqual(row.extra, { periodType: 'Week' })

  const mapped = payoutFromRow({
    ...row,
    id: '11111111-1111-4111-8111-111111111111',
    created_at: '2026-12-14T10:00:00Z',
    updated_at: '2026-12-14T10:00:00Z',
  })
  assert.equal(mapped.periodType, 'Week')
  assert.equal(mapped.periodLabel, 'Week 12')
  assert.equal(mapped.amount, 2500.46)
})
