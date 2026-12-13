import assert from 'node:assert/strict'
import test from 'node:test'
import { tradeExtraFromRow, tradeExtraToRow } from './tradeExtra.js'

test('stores setup and confluence selections in trade extra metadata and restores them on edit', () => {
  const trade = {
    tradingWeekday: 'Monday',
    tradingMonth: 'December',
    strategy: 'Trend Following',
    setupUsed: 'Liquidity Sweep + MSS + FVG',
    confluencesObserved: ['RSI', 'Liquidity Sweep', 'MSS', 'FVG', 'Order Block'],
    mostImportantConfluence: 'Liquidity Sweep',
  }
  const storedExtra = tradeExtraToRow(trade)
  const restored = tradeExtraFromRow(storedExtra)

  assert.equal(storedExtra.tradingWeekday, 'Monday')
  assert.equal(storedExtra.tradingMonth, 'December')
  assert.equal(storedExtra.setupUsed, trade.setupUsed)
  assert.deepEqual(storedExtra.confluencesObserved, trade.confluencesObserved)
  assert.equal(storedExtra.mostImportantConfluence, trade.mostImportantConfluence)
  assert.equal('strategy' in storedExtra, false)
  assert.deepEqual(restored, {
    tradingWeekday: 'Monday',
    tradingMonth: 'December',
    setupUsed: trade.setupUsed,
    confluencesObserved: trade.confluencesObserved,
    mostImportantConfluence: trade.mostImportantConfluence,
  })
})

test('legacy trades without calendar selections remain valid and invalid selections are not retained', () => {
  assert.deepEqual(tradeExtraFromRow({}), {})
  assert.deepEqual(tradeExtraFromRow({ tradingWeekday: 'Someday', tradingMonth: 'Smarch' }), {
    tradingWeekday: '',
    tradingMonth: '',
  })
  assert.deepEqual(tradeExtraToRow({ tradingWeekday: '', tradingMonth: 'Not a month' }), {
    tradingWeekday: '',
    tradingMonth: '',
  })
})

test('calendar selections can be edited without deriving them from the stored date', () => {
  const saved = tradeExtraToRow({
    date: '2026-12-07',
    tradingWeekday: 'Monday',
    tradingMonth: 'December',
    notes: 'Keep existing trade details',
  })
  const reopened = tradeExtraFromRow(saved)
  const edited = tradeExtraFromRow(tradeExtraToRow({
    ...reopened,
    date: '2026-12-07',
    tradingWeekday: 'Friday',
    tradingMonth: 'January',
  }))

  assert.equal(edited.tradingWeekday, 'Friday')
  assert.equal(edited.tradingMonth, 'January')
  assert.equal(edited.date, '2026-12-07')
})

test('legacy trades without setup metadata remain loadable and malformed confluence values are sanitized', () => {
  assert.deepEqual(tradeExtraFromRow({}), {})
  assert.deepEqual(tradeExtraFromRow({
    confluencesObserved: ['RSI', null, 2],
  }), {
    confluencesObserved: ['RSI'],
  })
  assert.deepEqual(tradeExtraToRow({
    confluencesObserved: 'invalid',
  }), {
    confluencesObserved: [],
  })
})
