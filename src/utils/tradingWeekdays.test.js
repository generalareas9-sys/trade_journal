import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calculateWeekdayPerformance,
  filterTradesByWeekdayAndMonth,
  getTradeMonth,
  getTradeWeekday,
  tradingMonths,
  tradingWeekdays,
} from './tradingWeekdays.js'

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

test('derives all twelve months from the trade date and rejects invalid dates', () => {
  tradingMonths.forEach((month, index) => {
    const date = `2026-${String(index + 1).padStart(2, '0')}-15`
    assert.equal(getTradeMonth(date), month)
  })
  assert.equal(getTradeMonth('2026-02-30'), null)
  assert.equal(getTradeMonth(''), null)
})

test('filters reports by selected weekday and month without changing trade dates', () => {
  const trades = [
    { id: 'monday-march', date: '2026-03-02' },
    { id: 'wednesday-march', date: '2026-03-04' },
    { id: 'monday-april', date: '2026-04-06' },
    { id: 'saturday-march', date: '2026-03-07' },
  ]

  assert.deepEqual(filterTradesByWeekdayAndMonth(trades, 'Monday', 'March').map(({ id }) => id), ['monday-march'])
  assert.deepEqual(filterTradesByWeekdayAndMonth(trades, '', 'March').map(({ id }) => id), [
    'monday-march',
    'wednesday-march',
    'saturday-march',
  ])
  assert.deepEqual(filterTradesByWeekdayAndMonth(trades, 'Friday', ''), [])
  assert.deepEqual(trades.map(({ date }) => date), ['2026-03-02', '2026-03-04', '2026-04-06', '2026-03-07'])
})

test('supports each weekday and each month filter individually', () => {
  const trades = []
  tradingMonths.forEach((month, monthIndex) => {
    for (let day = 1; day <= 31; day += 1) {
      const date = `2026-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      if (tradingWeekdays.includes(getTradeWeekday(date))) {
        trades.push({ id: `${month}-${day}`, date })
      }
    }
  })

  tradingWeekdays.forEach((weekday) => {
    const matches = filterTradesByWeekdayAndMonth(trades, weekday, '')
    const calendarMatches = trades.filter((trade) => getTradeWeekday(trade.date) === weekday)
    assert.equal(matches.length, calendarMatches.length)
    assert.ok(matches.every((trade) => getTradeWeekday(trade.date) === weekday))
  })

  tradingMonths.forEach((month) => {
    const matches = filterTradesByWeekdayAndMonth(trades, '', month)
    const calendarMatches = trades.filter((trade) => getTradeMonth(trade.date) === month)
    assert.equal(matches.length, calendarMatches.length)
    assert.ok(matches.every((trade) => getTradeMonth(trade.date) === month))
  })
})

test('changing filters repeatedly and no-match selections remain accurate', () => {
  const trades = [
    { id: 'monday-december', date: '2026-12-07' },
    { id: 'tuesday-december', date: '2026-12-08' },
    { id: 'monday-january', date: '2026-01-05' },
  ]

  assert.equal(filterTradesByWeekdayAndMonth(trades, '', '').length, 3)
  assert.equal(filterTradesByWeekdayAndMonth(trades, 'Monday', '').length, 2)
  assert.equal(filterTradesByWeekdayAndMonth(trades, 'Monday', 'December').length, 1)
  assert.equal(filterTradesByWeekdayAndMonth(trades, 'Tuesday', 'January').length, 0)
  assert.equal(filterTradesByWeekdayAndMonth(trades, '', 'February').length, 0)
  assert.equal(filterTradesByWeekdayAndMonth(trades, 'Friday', 'December').length, 0)
  assert.equal(trades.length, 3)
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
