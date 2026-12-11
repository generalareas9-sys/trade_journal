import assert from 'node:assert/strict'
import test from 'node:test'
import { calculateWeekdayPerformance, getTradeWeekday, tradingWeekdays } from './tradingWeekdays.js'

test('derives each weekday from date-only values in local calendar time', () => {
  const dates = [
    ['2026-03-02', 'Monday'],
    ['2026-03-03', 'Tuesday'],
    ['2026-03-04', 'Wednesday'],
    ['2026-03-05', 'Thursday'],
    ['2026-03-06', 'Friday'],
  ]

  dates.forEach(([date, weekday]) => assert.equal(getTradeWeekday(date), weekday))
})

test('changing the selected trade date immediately changes its derived weekday', () => {
  let selectedDate = '2026-03-02'
  assert.equal(getTradeWeekday(selectedDate), 'Monday')

  selectedDate = '2026-03-05'
  assert.equal(getTradeWeekday(selectedDate), 'Thursday')
})

test('groups existing trades by weekday using the trade date and existing statistics', () => {
  const report = calculateWeekdayPerformance([
    { date: '2026-03-02', pnl: 100 },
    { date: '2026-03-02', pnl: -40 },
    { date: '2026-03-04', pnl: -30 },
    { date: '2026-03-07', pnl: 500 },
  ])
  const monday = report.find((item) => item.weekday === 'Monday')
  const tuesday = report.find((item) => item.weekday === 'Tuesday')
  const wednesday = report.find((item) => item.weekday === 'Wednesday')

  assert.deepEqual(report.map((item) => item.weekday), tradingWeekdays)
  assert.equal(monday.trades, 2)
  assert.equal(monday.winRate, 50)
  assert.equal(monday.netPnl, 60)
  assert.equal(monday.profitFactor, 2.5)
  assert.equal(monday.averagePnl, 30)
  assert.equal(tuesday.trades, 0)
  assert.equal(tuesday.winRate, null)
  assert.equal(tuesday.netPnl, null)
  assert.equal(tuesday.profitFactor, null)
  assert.equal(tuesday.averagePnl, null)
  assert.equal(wednesday.trades, 1)
  assert.equal(wednesday.netPnl, -30)
})

test('invalid dates and trades outside Monday through Friday do not enter weekday groups', () => {
  const report = calculateWeekdayPerformance([
    { date: '2026-02-30', pnl: 100 },
    { date: '2026-03-07', pnl: 50 },
    { date: '2026-03-08', pnl: 25 },
  ])

  assert.ok(report.every((item) => item.trades === 0 && item.netPnl === null))
  assert.equal(getTradeWeekday(''), null)
})
