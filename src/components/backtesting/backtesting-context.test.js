import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearBacktestingContext,
  getLatestBacktestingContext,
  publishBacktestingContext,
  subscribeToBacktestingContext,
} from './backtesting-context.js'

test('a late subscriber can read the latest published replay context', () => {
  clearBacktestingContext()
  const replay = { replayActive: true, simulatedTradeCount: 2 }
  publishBacktestingContext(replay)

  let notifications = 0
  const unsubscribe = subscribeToBacktestingContext(() => { notifications += 1 })

  assert.equal(getLatestBacktestingContext(), replay)
  assert.equal(notifications, 0)
  unsubscribe()
  clearBacktestingContext()
})

test('clearing Backtesting context removes the latest replay snapshot', () => {
  publishBacktestingContext({ replayActive: true, simulatedTradeCount: 4 })
  let snapshot
  const unsubscribe = subscribeToBacktestingContext(() => {
    snapshot = getLatestBacktestingContext()
  })

  clearBacktestingContext()

  assert.equal(snapshot, null)
  assert.equal(getLatestBacktestingContext(), null)
  unsubscribe()
})
