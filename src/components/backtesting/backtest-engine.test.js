import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calculateAccountSnapshot,
  calculateFloatingPnl,
  calculatePerformanceAnalytics,
  calculatePositionSizing,
  calculateRiskBudget,
  calculateTradeStatistics,
  classifyTradingSession,
  deriveTradeOutcome,
  evaluateRiskLimits,
  findTradeEntryIndex,
  parseHistoricalTimestamp,
  validateHistoricalCandleRows,
} from './backtest-engine.js'

function makeCandle(time, { high = 104, low = 98, close = 101 } = {}) {
  return { time, open: 100, high, low, close }
}

function makeTrade(side = 'buy') {
  return side === 'buy'
    ? {
      id: 'buy-1',
      side,
      entry: 100,
      stopLoss: 95,
      takeProfit: 110,
      positionSize: 1,
      instrumentSpec: { tickSize: 1, tickValue: 1, contractUnits: 1 },
    }
    : {
      id: 'sell-1',
      side,
      entry: 100,
      stopLoss: 105,
      takeProfit: 90,
      positionSize: 1,
      instrumentSpec: { tickSize: 1, tickValue: 1, contractUnits: 1 },
    }
}

function makeAnalyticsTrade(overrides = {}) {
  const entryTime = overrides.entryTime ?? 1_704_067_200
  const pnl = overrides.pnl ?? 10
  const status = overrides.status ?? (pnl > 0 ? 'WIN' : pnl < 0 ? 'LOSS' : 'CLOSED')
  const execution = {
    index: 1,
    time: entryTime + 60,
    quantity: 1,
    grossPnl: pnl,
    costs: { total: 0 },
    netPnl: pnl,
  }
  return {
    id: overrides.id || 'analytics-trade',
    side: overrides.side || 'buy',
    status,
    entry: 100,
    stopLoss: 95,
    activeStopLoss: 95,
    takeProfit: 110,
    entryTime,
    entryIndex: 0,
    exitTime: status === 'OPEN' ? null : entryTime + 60,
    exitIndex: status === 'OPEN' ? null : 1,
    exitPrice: status === 'OPEN' ? null : 100 + pnl,
    pnl: status === 'OPEN' ? null : pnl,
    rr: overrides.rr ?? 2,
    symbol: overrides.symbol || 'EURUSD',
    strategy: overrides.strategy || 'Breakout',
    positionSize: 1,
    remainingQuantity: status === 'OPEN' ? 1 : 0,
    closedQuantity: status === 'OPEN' ? 0 : 1,
    cancelledQuantity: 0,
    instrumentSpec: { tickSize: 1, tickValue: 1, contractUnits: 1 },
    executionCosts: { spread: 0, commissionPerLot: 0, slippage: 0 },
    totalCosts: 0,
    costs: { spread: 0, commission: 0, slippage: 0, total: 0 },
    executions: status === 'OPEN' ? [] : [execution],
    ...overrides,
  }
}

test('does not evaluate the entry candle', () => {
  const trade = makeTrade()
  const entryCandle = makeCandle(60, { high: 112, low: 94 })

  const outcome = deriveTradeOutcome(trade, [entryCandle], 0)

  assert.equal(outcome.status, 'OPEN')
  assert.equal(outcome.exitTime, null)
  assert.equal(outcome.pnl, null)
})

test('closes BUY trades at the first visible stop or target', () => {
  const trade = makeTrade()
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 105, low: 94 }),
  ]

  const outcome = deriveTradeOutcome(trade, candles, 0)

  assert.equal(outcome.status, 'LOSS')
  assert.equal(outcome.exitPrice, 95)
  assert.equal(outcome.exitTime, 120)
  assert.equal(outcome.pnl, -5)
})

test('closes BUY trades at take profit when only the target is reached', () => {
  const outcome = deriveTradeOutcome(makeTrade(), [
    makeCandle(60),
    makeCandle(120, { high: 111, low: 99 }),
  ], 0)

  assert.equal(outcome.status, 'WIN')
  assert.equal(outcome.exitPrice, 110)
  assert.equal(outcome.exitTime, 120)
  assert.equal(outcome.pnl, 10)
})

test('closes SELL trades at stop loss and take profit using inverse price direction', () => {
  const stopOutcome = deriveTradeOutcome(makeTrade('sell'), [
    makeCandle(60),
    makeCandle(120, { high: 106, low: 96 }),
  ], 0)
  const targetOutcome = deriveTradeOutcome(makeTrade('sell'), [
    makeCandle(60),
    makeCandle(120, { high: 103, low: 89 }),
  ], 0)

  assert.equal(stopOutcome.status, 'LOSS')
  assert.equal(stopOutcome.exitPrice, 105)
  assert.equal(stopOutcome.pnl, -5)
  assert.equal(targetOutcome.status, 'WIN')
  assert.equal(targetOutcome.exitPrice, 90)
  assert.equal(targetOutcome.pnl, 10)
})

test('assumes the stop is reached first when both levels are touched in one candle', () => {
  const buyOutcome = deriveTradeOutcome(makeTrade(), [
    makeCandle(60),
    makeCandle(120, { high: 112, low: 94 }),
  ], 0)
  const sellOutcome = deriveTradeOutcome(makeTrade('sell'), [
    makeCandle(60),
    makeCandle(120, { high: 106, low: 89 }),
  ], 0)

  assert.equal(buyOutcome.status, 'LOSS')
  assert.equal(buyOutcome.exitPrice, 95)
  assert.equal(sellOutcome.status, 'LOSS')
  assert.equal(sellOutcome.exitPrice, 105)
})

test('derives outcomes only from the provided visible candle prefix and supports rewind', () => {
  const trade = makeTrade()
  const entryCandle = makeCandle(60)
  const safeCandle = makeCandle(120)
  const stopCandle = makeCandle(180, { high: 104, low: 94 })
  const fullPrefix = [entryCandle, safeCandle, stopCandle]

  assert.equal(deriveTradeOutcome(trade, fullPrefix.slice(0, 2), 0).status, 'OPEN')
  assert.equal(deriveTradeOutcome(trade, fullPrefix, 0).status, 'LOSS')
  assert.equal(deriveTradeOutcome(trade, fullPrefix.slice(0, 2), 0).status, 'OPEN')
  assert.equal(Object.hasOwn(trade, 'status'), false)
})

test('maps entries within the visible prefix and hides entries that are still ahead', () => {
  const trade = { entryTime: 180, entryCursorIndex: 2, entryTimeframe: '1m' }
  const candles = [makeCandle(60), makeCandle(120), makeCandle(180)]

  assert.equal(findTradeEntryIndex(trade, candles.slice(0, 2), { label: '1m', seconds: 60 }), -1)
  assert.equal(findTradeEntryIndex(trade, candles, { label: '1m', seconds: 60 }), 2)
})

test('maps an entry timestamp to the selected timeframe without reading beyond visible candles', () => {
  const trade = { entryTime: 610, entryCursorIndex: 6, entryTimeframe: '1m' }
  const timeframe = { label: '5m', seconds: 300 }

  assert.equal(findTradeEntryIndex(trade, [makeCandle(300)], timeframe), -1)
  assert.equal(findTradeEntryIndex(trade, [makeCandle(300), makeCandle(600)], timeframe), 1)
})

test('recalculates the revealed prefix using the latest visible edit levels', () => {
  const trade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    actions: [{
      type: 'EDIT',
      time: 180,
      cursorIndex: 2,
      timeframe: '1m',
      entry: 100,
      stopLoss: 99,
      takeProfit: 110,
      risk: 1,
      reward: 10,
      rr: 10,
    }],
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 104, low: 98 }),
    makeCandle(180),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const rewoundOutcome = deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe)
  const outcome = deriveTradeOutcome(trade, candles, 0, timeframe)

  assert.equal(rewoundOutcome.status, 'OPEN')
  assert.equal(rewoundOutcome.stopLoss, 95)
  assert.equal(outcome.status, 'LOSS')
  assert.equal(outcome.exitTime, 120)
  assert.equal(outcome.exitPrice, 99)
  assert.equal(outcome.entry, 100)
  assert.equal(trade.stopLoss, 95)
})

test('manual close and cancellation are visible only at or after their replay event', () => {
  const manualTrade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    actions: [{
      type: 'MANUAL_CLOSE',
      time: 180,
      cursorIndex: 2,
      timeframe: '1m',
      price: 103,
    }],
  }
  const cancelTrade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    actions: [{
      type: 'CANCEL',
      time: 180,
      cursorIndex: 2,
      timeframe: '1m',
    }],
  }
  const candles = [makeCandle(60), makeCandle(120), makeCandle(180)]
  const timeframe = { label: '1m', seconds: 60 }

  const rewoundManual = deriveTradeOutcome(manualTrade, candles.slice(0, 2), 0, timeframe)
  assert.equal(rewoundManual.status, 'OPEN')
  assert.equal(rewoundManual.history.length, 1)
  const manuallyClosed = deriveTradeOutcome(manualTrade, candles, 0, timeframe)
  assert.equal(manuallyClosed.status, 'WIN')
  assert.equal(manuallyClosed.exitType, 'MANUAL')
  assert.equal(manuallyClosed.exitPrice, 103)
  assert.equal(manuallyClosed.pnl, 3)
  assert.equal(deriveTradeOutcome(cancelTrade, candles.slice(0, 2), 0, timeframe).status, 'OPEN')
  assert.equal(deriveTradeOutcome(cancelTrade, candles, 0, timeframe).status, 'CANCELLED')
})

test('calculates balance, floating P&L, equity, open risk and drawdown from the visible prefix', () => {
  const trade = {
    ...makeTrade(),
    stopLoss: 95,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    positionSize: 2,
    instrumentSpec: { tickSize: 1, tickValue: 2, contractUnits: 10 },
  }
  const candles = [
    makeCandle(60, { close: 100 }),
    makeCandle(120, { high: 106, low: 99, close: 105 }),
    makeCandle(180, { high: 100, low: 97, close: 98 }),
  ]
  const outcome = deriveTradeOutcome(trade, candles, 0, { label: '1m', seconds: 60 })
  const snapshot = calculateAccountSnapshot(candles, [outcome], 1000)

  assert.equal(outcome.status, 'OPEN')
  assert.equal(snapshot.currentBalance, 1000)
  assert.equal(snapshot.floatingPnl, -8)
  assert.equal(snapshot.currentEquity, 992)
  assert.equal(snapshot.totalOpenRisk, 12)
  assert.equal(snapshot.currentDrawdown, 28)
  assert.equal(snapshot.maxDrawdown, 28)
  assert.equal(snapshot.dailyPnl, -8)
  assert.equal(snapshot.openTrades, 1)
})

test('recalculates account balance and equity when replay moves backward', () => {
  const trade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
  }
  const candles = [
    makeCandle(60, { close: 100 }),
    makeCandle(120, { high: 105, low: 98, close: 104 }),
    makeCandle(180, { high: 104, low: 94, close: 96 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const openOutcome = deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe)
  const closedOutcome = deriveTradeOutcome(trade, candles, 0, timeframe)
  const openSnapshot = calculateAccountSnapshot(candles.slice(0, 2), [openOutcome], 1000)
  const closedSnapshot = calculateAccountSnapshot(candles, [closedOutcome], 1000)
  const rewoundSnapshot = calculateAccountSnapshot(candles.slice(0, 2), [
    deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe),
  ], 1000)

  assert.equal(closedOutcome.status, 'LOSS')
  assert.equal(closedSnapshot.currentBalance, 995)
  assert.equal(closedSnapshot.currentEquity, 995)
  assert.equal(openSnapshot.currentBalance, 1000)
  assert.equal(openSnapshot.currentEquity, 1004)
  assert.deepEqual(rewoundSnapshot, openSnapshot)
})

test('calculates directional risk, percentage budgets, and automatic or manual size from instrument specs', () => {
  const instrumentSpec = { tickSize: 0.01, tickValue: 1, contractUnits: 100 }
  const riskBudget = calculateRiskBudget({
    balance: 10000,
    riskPercent: 1,
    defaultRiskAmount: 125,
  })
  const fixedBudget = calculateRiskBudget({
    balance: 10000,
    riskPercent: 1,
    defaultRiskAmount: 125,
    basis: 'fixed',
  })
  const buy = calculatePositionSizing({
    side: 'buy',
    entry: 100,
    stopLoss: 99,
    riskBudget: riskBudget.amount,
    instrumentSpec,
  })
  const sell = calculatePositionSizing({
    side: 'sell',
    entry: 100,
    stopLoss: 101,
    riskBudget: riskBudget.amount,
    instrumentSpec,
  })
  const manual = calculatePositionSizing({
    side: 'buy',
    entry: 100,
    stopLoss: 99,
    mode: 'manual',
    manualSize: 0.5,
    instrumentSpec,
  })
  const zeroDistance = calculatePositionSizing({
    side: 'buy',
    entry: 100,
    stopLoss: 100,
    riskBudget: 100,
    instrumentSpec,
  })
  const invalidManualSize = calculatePositionSizing({
    side: 'buy',
    entry: 100,
    stopLoss: 99,
    mode: 'manual',
    manualSize: 0,
    instrumentSpec,
  })
  const invalidInstrument = calculatePositionSizing({
    side: 'buy',
    entry: 100,
    stopLoss: 99,
    riskBudget: 100,
    instrumentSpec: { ...instrumentSpec, tickValue: 0 },
  })

  assert.equal(riskBudget.amount, 100)
  assert.equal(fixedBudget.amount, 125)
  assert.equal(buy.riskPerLot, 100)
  assert.equal(buy.positionSize, 1)
  assert.equal(buy.riskAmount, 100)
  assert.equal(sell.riskPerLot, 100)
  assert.equal(sell.positionSize, 1)
  assert.equal(manual.positionSize, 0.5)
  assert.equal(manual.contractUnits, 50)
  assert.equal(manual.riskAmount, 50)
  assert.equal(zeroDistance.valid, false)
  assert.equal(invalidManualSize.valid, false)
  assert.equal(invalidInstrument.valid, false)
})

test('blocks risk-limit breaches and ignores disabled limits', () => {
  const limits = {
    maxRiskPerTrade: { enabled: true, value: 30 },
    maxDailyLoss: { enabled: true, value: 100 },
    maxOpenTrades: { enabled: true, value: 2 },
    maxDailyTrades: { enabled: true, value: 3 },
    maxDailyDrawdown: { enabled: true, value: 90 },
  }
  const input = {
    limits,
    riskAmount: 40,
    account: { dailyPnl: -50, totalOpenRisk: 20, currentDailyDrawdown: 40 },
    openTrades: 2,
    dailyTrades: 3,
  }
  const violations = evaluateRiskLimits(input)
  const disabled = evaluateRiskLimits({
    ...input,
    limits: Object.fromEntries(Object.keys(limits).map((key) => [key, { enabled: false, value: limits[key].value }])),
  })

  assert.equal(violations.length, 5)
  assert.equal(disabled.length, 0)
})

test('calculates closed-trade statistics and handles empty or zero-loss results', () => {
  const stats = calculateTradeStatistics([
    { status: 'WIN', pnl: 10 },
    { status: 'LOSS', pnl: -5 },
    { status: 'OPEN', pnl: null },
    { status: 'CANCELLED', pnl: null },
  ])
  const noLossStats = calculateTradeStatistics([{ status: 'WIN', pnl: 10 }])
  const emptyStats = calculateTradeStatistics([])

  assert.deepEqual(stats, {
    total: 4,
    open: 1,
    closed: 2,
    wins: 1,
    losses: 1,
    breakEvens: 0,
    cancelled: 1,
    winRate: 50,
    realizedPnl: 5,
    averageWin: 10,
    averageLoss: -5,
    profitFactor: 2,
  })
  assert.equal(noLossStats.profitFactor, Infinity)
  assert.equal(emptyStats.winRate, null)
  assert.equal(emptyStats.profitFactor, null)
  assert.equal(emptyStats.realizedPnl, 0)
})

test('executes multiple targets once and never closes more than the original position', () => {
  const trade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    positionSize: 4,
    takeProfitTargets: [
      { price: 110, closePercent: 75 },
      { price: 120, closePercent: 75 },
    ],
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 121, low: 99, close: 120 }),
  ]
  const outcome = deriveTradeOutcome(trade, candles, 0, { label: '1m', seconds: 60 })

  assert.equal(outcome.executions.length, 2)
  assert.deepEqual(outcome.executions.map((execution) => execution.quantity), [3, 1])
  assert.equal(outcome.closedQuantity, 4)
  assert.equal(outcome.remainingQuantity, 0)
  assert.equal(outcome.executions.reduce((total, execution) => total + execution.quantity, 0), 4)
  assert.equal(outcome.status, 'WIN')
})

test('retains the remainder after a partial target and recalculates it on rewind', () => {
  const trade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    positionSize: 4,
    takeProfitTargets: [{ price: 110, closePercent: 25 }],
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 111, low: 99, close: 110 }),
    makeCandle(180, { high: 104, low: 94, close: 96 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const beforeTarget = deriveTradeOutcome(trade, candles.slice(0, 1), 0, timeframe)
  const afterTarget = deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe)
  const afterStop = deriveTradeOutcome(trade, candles, 0, timeframe)

  assert.equal(beforeTarget.executions.length, 0)
  assert.equal(afterTarget.executions.length, 1)
  assert.equal(afterTarget.closedQuantity, 1)
  assert.equal(afterTarget.remainingQuantity, 3)
  assert.equal(afterTarget.status, 'OPEN')
  assert.equal(afterStop.executions.length, 2)
  assert.equal(afterStop.closedQuantity, 4)
  assert.equal(afterStop.remainingQuantity, 0)
  assert.equal(deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe).executions.length, 1)
})

test('activates automatic break-even for BUY and SELL with favorable offsets', () => {
  const buyTrade = {
    ...makeTrade(),
    stopLoss: 90,
    takeProfit: 200,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    breakEvenSettings: { enabled: true, triggerType: 'r', triggerValue: 1, offset: 1 },
  }
  const sellTrade = {
    ...makeTrade('sell'),
    stopLoss: 110,
    takeProfit: 1,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    breakEvenSettings: { enabled: true, triggerType: 'price', triggerValue: 10, offset: 2 },
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 112, low: 95, close: 108 }),
    makeCandle(180, { high: 102, low: 100, close: 101 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const buy = deriveTradeOutcome(buyTrade, candles, 0, timeframe)
  const sell = deriveTradeOutcome(sellTrade, [
    makeCandle(60),
    makeCandle(120, { high: 105, low: 88, close: 91 }),
    makeCandle(180, { high: 99, low: 95, close: 97 }),
  ], 0, timeframe)

  assert.equal(buy.history.find((event) => event.type === 'BREAK_EVEN_AUTO').stopLoss, 101)
  assert.equal(buy.exitPrice, 101)
  assert.equal(sell.history.find((event) => event.type === 'BREAK_EVEN_AUTO').stopLoss, 98)
  assert.equal(sell.exitPrice, 98)
})

test('applies manual break-even only once its replay event is visible', () => {
  const trade = {
    ...makeTrade(),
    stopLoss: 90,
    takeProfit: 200,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    actions: [{
      type: 'MOVE_TO_BREAK_EVEN',
      time: 120,
      cursorIndex: 1,
      timeframe: '1m',
      offset: 1,
    }],
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 105, low: 95, close: 104 }),
    makeCandle(180, { high: 102, low: 100, close: 101 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const beforeAction = deriveTradeOutcome(trade, candles.slice(0, 1), 0, timeframe)
  const afterAction = deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe)
  const afterStop = deriveTradeOutcome(trade, candles, 0, timeframe)

  assert.equal(beforeAction.activeStopLoss, 90)
  assert.equal(afterAction.activeStopLoss, 101)
  assert.equal(afterAction.breakEvenActivated, true)
  assert.equal(afterStop.exitPrice, 101)
  assert.equal(deriveTradeOutcome(trade, candles.slice(0, 1), 0, timeframe).activeStopLoss, 90)
})

test('trails BUY and SELL stops protectively and takes effect on the following candle', () => {
  const buyTrade = {
    ...makeTrade(),
    stopLoss: 90,
    takeProfit: 200,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    trailingStopSettings: { enabled: true, activationDistance: 5, distance: 3 },
  }
  const sellTrade = {
    ...makeTrade('sell'),
    stopLoss: 110,
    takeProfit: 1,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    trailingStopSettings: { enabled: true, activationDistance: 5, distance: 3 },
  }
  const timeframe = { label: '1m', seconds: 60 }
  const buyCandles = [
    makeCandle(60),
    makeCandle(120, { high: 110, low: 95, close: 109 }),
    makeCandle(180, { high: 108, low: 106, close: 107 }),
  ]
  const sellCandles = [
    makeCandle(60),
    makeCandle(120, { high: 105, low: 90, close: 91 }),
    makeCandle(180, { high: 94, low: 90, close: 92 }),
  ]
  const buy = deriveTradeOutcome(buyTrade, buyCandles, 0, timeframe)
  const sell = deriveTradeOutcome(sellTrade, sellCandles, 0, timeframe)

  assert.equal(buy.history.filter((event) => event.type === 'TRAILING_STOP').length, 1)
  assert.equal(buy.exitPrice, 107)
  assert.equal(sell.history.filter((event) => event.type === 'TRAILING_STOP').length, 1)
  assert.equal(sell.exitPrice, 93)
})

test('never loosens an already advanced trailing stop', () => {
  const buyTrade = {
    ...makeTrade(),
    stopLoss: 90,
    takeProfit: 200,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    trailingStopSettings: { enabled: true, activationDistance: 5, distance: 3 },
  }
  const sellTrade = {
    ...makeTrade('sell'),
    stopLoss: 110,
    takeProfit: 1,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    trailingStopSettings: { enabled: true, activationDistance: 5, distance: 3 },
  }
  const timeframe = { label: '1m', seconds: 60 }
  const buy = deriveTradeOutcome(buyTrade, [
    makeCandle(60),
    makeCandle(120, { high: 110, low: 95, close: 109 }),
    { time: 180, open: 108.5, high: 109.5, low: 108, close: 109 },
  ], 0, timeframe)
  const sell = deriveTradeOutcome(sellTrade, [
    makeCandle(60),
    makeCandle(120, { high: 105, low: 90, close: 91 }),
    { time: 180, open: 92, high: 92.5, low: 91, close: 92 },
  ], 0, timeframe)

  assert.equal(buy.activeStopLoss, 107)
  assert.equal(buy.history.filter((event) => event.type === 'TRAILING_STOP').length, 1)
  assert.equal(sell.activeStopLoss, 93)
  assert.equal(sell.history.filter((event) => event.type === 'TRAILING_STOP').length, 1)
})

test('keeps simultaneous trades independent when targets and stops trigger together', () => {
  const buyTrade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    takeProfitTargets: [{ price: 105, closePercent: 50 }],
  }
  const sellTrade = {
    ...makeTrade('sell'),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 106, low: 99, close: 104 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const buy = deriveTradeOutcome(buyTrade, candles, 0, timeframe)
  const sell = deriveTradeOutcome(sellTrade, candles, 0, timeframe)

  assert.equal(buy.status, 'OPEN')
  assert.equal(buy.closedQuantity, 0.5)
  assert.equal(sell.status, 'LOSS')
  assert.equal(sell.exitPrice, 105)
  assert.equal(buyTrade.stopLoss, 95)
})

test('charges spread, commission and slippage once per side and recalculates fills on rewind', () => {
  const trade = {
    ...makeTrade(),
    positionSize: 2,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    takeProfitTargets: [{ price: 110, closePercent: 50 }],
    executionCosts: { spread: 2, commissionPerLot: 1, slippage: 0.5 },
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 111, low: 99, close: 110 }),
    makeCandle(180, { high: 105, low: 94, close: 96 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const beforeTarget = deriveTradeOutcome(trade, candles.slice(0, 1), 0, timeframe)
  const partial = deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe)
  const closed = deriveTradeOutcome(trade, candles, 0, timeframe)

  assert.equal(beforeTarget.executions.length, 0)
  assert.equal(partial.executions.length, 1)
  assert.equal(partial.executions[0].costs.total, 5)
  assert.equal(partial.realizedPnl, 5)
  assert.equal(closed.executions.length, 2)
  assert.equal(closed.totalCosts, 10)
  assert.equal(closed.grossPnl, 5)
  assert.equal(closed.pnl, -5)
  assert.equal(deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe).executions.length, 1)
})

test('updates account balance and equity with partially realized trades and entry costs', () => {
  const trade = {
    ...makeTrade(),
    positionSize: 2,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    takeProfitTargets: [{ price: 110, closePercent: 50 }],
    executionCosts: { spread: 2, commissionPerLot: 1, slippage: 0.5 },
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 111, low: 99, close: 110 }),
  ]
  const outcome = deriveTradeOutcome(trade, candles, 0, { label: '1m', seconds: 60 })
  const account = calculateAccountSnapshot(candles, [outcome], 1000)

  assert.equal(outcome.remainingQuantity, 1)
  assert.equal(account.currentBalance, 1005)
  assert.equal(account.floatingPnl, 7.5)
  assert.equal(account.currentEquity, 1012.5)
})

test('includes partial executions in realized statistics while keeping the trade open', () => {
  const stats = calculateTradeStatistics([{
    status: 'OPEN',
    pnl: null,
    realizedPnl: 7.5,
  }])

  assert.equal(stats.open, 1)
  assert.equal(stats.closed, 0)
  assert.equal(stats.realizedPnl, 7.5)
})

test('supports manual close and replay reset after partial execution without duplicate fills', () => {
  const trade = {
    ...makeTrade(),
    positionSize: 2,
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
    takeProfitTargets: [{ price: 110, closePercent: 50 }],
    actions: [{
      type: 'MANUAL_CLOSE',
      time: 180,
      cursorIndex: 2,
      timeframe: '1m',
      price: 108,
    }],
  }
  const candles = [
    makeCandle(60),
    makeCandle(120, { high: 111, low: 99, close: 110 }),
    makeCandle(180, { high: 109, low: 105, close: 108 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const reset = deriveTradeOutcome(trade, candles.slice(0, 1), 0, timeframe)
  const forward = deriveTradeOutcome(trade, candles, 0, timeframe)
  const rewound = deriveTradeOutcome(trade, candles.slice(0, 2), 0, timeframe)

  assert.equal(reset.executions.length, 0)
  assert.equal(forward.executions.length, 2)
  assert.equal(forward.exitType, 'MANUAL')
  assert.equal(forward.closedQuantity, 2)
  assert.equal(rewound.executions.length, 1)
  assert.equal(rewound.remainingQuantity, 1)
  assert.equal(deriveTradeOutcome(trade, candles.slice(0, 1), 0, timeframe).executions.length, 0)
})

test('aggregates partial exits once per position and calculates net performance statistics', () => {
  const timestamp = Date.parse('2024-02-01T10:00:00Z') / 1000
  const winning = makeAnalyticsTrade({
    id: 'win',
    status: 'WIN',
    pnl: 40,
    entryTime: timestamp - 3600,
    exitTime: timestamp,
    rr: 2,
    executions: [
      { index: 1, time: timestamp - 30, quantity: 0.5, grossPnl: 22, costs: { total: 2 }, netPnl: 20 },
      { index: 2, time: timestamp, quantity: 0.5, grossPnl: 22, costs: { total: 2 }, netPnl: 20 },
    ],
    totalCosts: 4,
  })
  const losing = makeAnalyticsTrade({
    id: 'loss',
    status: 'LOSS',
    pnl: -20,
    entryTime: timestamp - 1800,
    exitTime: timestamp,
    rr: 1,
    executions: [{ index: 2, time: timestamp, quantity: 1, grossPnl: -18, costs: { total: 2 }, netPnl: -20 }],
    totalCosts: 2,
  })
  const open = makeAnalyticsTrade({
    id: 'open',
    status: 'OPEN',
    pnl: null,
    entryTime: timestamp,
    executions: [{ index: 2, time: timestamp, quantity: 0.25, grossPnl: 6, costs: { total: 1 }, netPnl: 5 }],
    totalCosts: 1,
  })
  const result = calculatePerformanceAnalytics({
    trades: [winning, losing, open],
    visibleCandles: [],
    startingBalance: 1000,
    timeZone: 'UTC',
  })
  const openFilter = calculatePerformanceAnalytics({
    trades: [makeAnalyticsTrade({ id: 'open', status: 'OPEN', pnl: null })],
    visibleCandles: [],
    startingBalance: 1000,
    filters: { status: 'open' },
  })

  assert.equal(result.valid, true)
  assert.equal(result.summary.totalTrades, 3)
  assert.equal(result.summary.openTrades, 1)
  assert.equal(result.summary.closedTrades, 2)
  assert.equal(result.summary.winningTrades, 1)
  assert.equal(result.summary.losingTrades, 1)
  assert.equal(result.summary.winRate, 50)
  assert.equal(result.summary.profitFactor, 2)
  assert.equal(result.summary.expectedValuePerTrade, 10)
  assert.equal(result.summary.averageRiskReward, 1.5)
  assert.equal(result.summary.grossProfit, 50)
  assert.equal(result.summary.grossLoss, 18)
  assert.equal(result.summary.netProfitLoss, 25)
  assert.equal(result.summary.totalTradingCosts, 7)
  assert.equal(openFilter.summary.openTrades, 1)
  assert.equal(openFilter.filteredTrades[0].status, 'OPEN')
  assert.equal(result.monthlyPerformance.length, 1)
  assert.equal(result.monthlyPerformance[0].tradeCount, 2)
  assert.equal(result.monthlyPerformance[0].netPnl, 20)
})

test('groups daily and monthly activity by execution time in the selected timezone', () => {
  const entryTime = Date.parse('2024-01-31T23:30:00Z') / 1000
  const firstExecution = Date.parse('2024-01-31T23:45:00Z') / 1000
  const lastExecution = Date.parse('2024-02-01T01:15:00Z') / 1000
  const trade = makeAnalyticsTrade({
    id: 'period',
    status: 'WIN',
    pnl: 15,
    entryTime,
    exitTime: lastExecution,
    executions: [
      { index: 1, time: firstExecution, quantity: 0.5, grossPnl: 5, costs: { total: 0 }, netPnl: 5 },
      { index: 2, time: lastExecution, quantity: 0.5, grossPnl: 10, costs: { total: 0 }, netPnl: 10 },
    ],
  })
  const result = calculatePerformanceAnalytics({
    trades: [trade],
    visibleCandles: [],
    startingBalance: 1000,
    filters: { dateFrom: '2024-01-31', dateTo: '2024-01-31' },
    timeZone: 'UTC',
  })

  assert.deepEqual(result.dailyPerformance.map(({ key, netPnl, tradeCount }) => ({ key, netPnl, tradeCount })), [
    { key: '2024-02-01', netPnl: 15, tradeCount: 1 },
  ])
  assert.deepEqual(result.monthlyPerformance.map(({ key, netPnl, tradeCount }) => ({ key, netPnl, tradeCount })), [
    { key: '2024-02', netPnl: 15, tradeCount: 1 },
  ])
  assert.equal(result.summary.bestTradingDay.key, '2024-02-01')
  assert.equal(result.summary.bestTradingMonth.key, '2024-02')
})

test('applies symbol, strategy, direction, status, date, and session filters consistently', () => {
  const londonTime = Date.parse('2024-02-01T10:00:00Z') / 1000
  const customTime = Date.parse('2024-02-01T01:00:00Z') / 1000
  const londonBuy = makeAnalyticsTrade({
    id: 'london-buy',
    symbol: 'EURUSD',
    strategy: 'Breakout',
    side: 'buy',
    status: 'WIN',
    pnl: 10,
    entryTime: londonTime,
  })
  const customSell = makeAnalyticsTrade({
    id: 'custom-sell',
    symbol: 'GBPUSD',
    strategy: 'Reversal',
    side: 'sell',
    status: 'LOSS',
    pnl: -5,
    entryTime: customTime,
  })

  assert.equal(classifyTradingSession(londonTime), 'London')
  assert.equal(classifyTradingSession(customTime), 'Custom')
  const allGroups = calculatePerformanceAnalytics({
    trades: [londonBuy, customSell],
    visibleCandles: [],
    startingBalance: 1000,
    timeZone: 'UTC',
  })
  const result = calculatePerformanceAnalytics({
    trades: [londonBuy, customSell],
    visibleCandles: [],
    startingBalance: 1000,
    filters: {
      symbol: 'EURUSD',
      strategy: 'Breakout',
      side: 'buy',
      status: 'WIN',
      session: 'London',
      dateFrom: '2024-02-01',
      dateTo: '2024-02-01',
    },
    timeZone: 'UTC',
  })

  assert.deepEqual(result.filteredTrades.map((trade) => trade.id), ['london-buy'])
  assert.equal(result.byStrategy[0].label, 'Breakout')
  assert.equal(result.byStrategy[0].netPnl, 10)
  assert.equal(result.bySymbol[0].label, 'EURUSD')
  assert.equal(result.bySession[0].label, 'London')
  assert.equal(result.longShort[0].label, 'BUY')
  assert.equal(result.hourOfDayPerformance[0].label, '10')
  assert.equal(result.dayOfWeekPerformance[0].label, 'Thursday')
  assert.deepEqual(allGroups.byStrategy.map((row) => row.label), ['Breakout', 'Reversal'])
  assert.deepEqual(allGroups.bySymbol.map((row) => row.label), ['EURUSD', 'GBPUSD'])
  assert.deepEqual(allGroups.bySession.map((row) => row.label), ['Custom', 'London'])
  assert.deepEqual(allGroups.longShort.map((row) => row.label), ['BUY', 'SELL'])
  assert.equal(allGroups.byStrategy[0].winRate, 100)
  assert.equal(allGroups.bySymbol[1].averageResultPerTrade, -5)
  assert.equal(allGroups.longShort[1].netPnl, -5)
})

test('calculates chronological streaks, duration and safe empty/invalid analytics', () => {
  const start = Date.parse('2024-02-01T10:00:00Z') / 1000
  const trades = [
    makeAnalyticsTrade({ id: 'loss', status: 'LOSS', pnl: -4, entryTime: start, exitTime: start + 3600 }),
    makeAnalyticsTrade({ id: 'win-1', status: 'WIN', pnl: 8, entryTime: start + 4000, exitTime: start + 7200 }),
    makeAnalyticsTrade({ id: 'win-2', status: 'WIN', pnl: 6, entryTime: start + 8000, exitTime: start + 10800 }),
  ]
  const result = calculatePerformanceAnalytics({ trades, visibleCandles: [], startingBalance: 1000 })
  const empty = calculatePerformanceAnalytics({ trades: [], visibleCandles: [], startingBalance: 1000 })
  const noLosses = calculatePerformanceAnalytics({
    trades: [makeAnalyticsTrade({ id: 'only-win', status: 'WIN', pnl: 5 })],
    visibleCandles: [],
    startingBalance: 1000,
  })
  const invalidDate = calculatePerformanceAnalytics({
    trades,
    visibleCandles: [],
    startingBalance: 1000,
    filters: { dateFrom: '2024-02-31' },
  })
  const invalidTimezone = calculatePerformanceAnalytics({
    trades,
    visibleCandles: [],
    startingBalance: 1000,
    timeZone: 'Not/A_Timezone',
  })

  assert.equal(result.summary.maxConsecutiveWins, 2)
  assert.equal(result.summary.maxConsecutiveLosses, 1)
  assert.equal(result.summary.averageHoldingTimeSeconds, 3200)
  assert.equal(result.summary.profitFactor, 3.5)
  assert.equal(result.riskRewardDistribution.find((row) => row.label === '2-3R').tradeCount, 3)
  assert.equal(result.durationDistribution.find((row) => row.label === '<1h').tradeCount, 2)
  assert.equal(empty.summary.winRate, null)
  assert.equal(empty.summary.profitFactor, null)
  assert.equal(empty.summary.expectedValuePerTrade, null)
  assert.equal(noLosses.summary.profitFactor, Infinity)
  assert.equal(invalidDate.valid, false)
  assert.equal(invalidTimezone.valid, false)
})

test('builds equity and drawdown curves from replay-visible candles and recalculates on rewind', () => {
  const trade = {
    ...makeTrade(),
    entryTime: 60,
    entryCursorIndex: 0,
    entryTimeframe: '1m',
  }
  const candles = [
    makeCandle(60, { close: 100 }),
    makeCandle(120, { high: 102, low: 99, close: 101 }),
    makeCandle(180, { high: 100, low: 94, close: 95 }),
  ]
  const timeframe = { label: '1m', seconds: 60 }
  const rewoundCandles = candles.slice(0, 2)
  const closedOutcome = deriveTradeOutcome(trade, candles, 0, timeframe)
  const openOutcome = deriveTradeOutcome(trade, rewoundCandles, 0, timeframe)
  const closed = calculatePerformanceAnalytics({
    trades: [closedOutcome],
    visibleCandles: candles,
    startingBalance: 1000,
  })
  const rewound = calculatePerformanceAnalytics({
    trades: [openOutcome],
    visibleCandles: rewoundCandles,
    startingBalance: 1000,
  })

  assert.equal(closed.summary.closedTrades, 1)
  assert.equal(closed.summary.netProfitLoss, -5)
  assert.equal(closed.equityCurve.length, candles.length)
  assert.equal(closed.equityCurve[1].equity, 1001)
  assert.equal(closed.equityCurve[2].balance, 995)
  assert.equal(closed.equityCurve[2].drawdown, 6)
  assert.equal(closed.summary.maximumDrawdown, 6)
  assert.equal(closed.summary.recoveryFactor, -5 / 6)
  assert.equal(rewound.summary.openTrades, 1)
  assert.equal(rewound.summary.closedTrades, 0)
  assert.equal(rewound.equityCurve.length, rewoundCandles.length)
  assert.equal(rewound.equityCurve[1].equity, 1001)
  assert.equal(rewound.excursions.trades[0].maxAdverseExcursion, 1)
  assert.equal(rewound.excursions.trades[0].maxFavorableExcursion, 2)
})

test('returns a validation error for reversed date ranges and invalid custom session times', () => {
  const trades = [makeAnalyticsTrade()]
  const reversedDates = calculatePerformanceAnalytics({
    trades,
    visibleCandles: [],
    startingBalance: 1000,
    filters: { dateFrom: '2024-02-02', dateTo: '2024-02-01' },
  })
  const invalidSession = calculatePerformanceAnalytics({
    trades,
    visibleCandles: [],
    startingBalance: 1000,
    customSession: { start: '08:00', end: '08:00' },
  })

  assert.equal(reversedDates.valid, false)
  assert.equal(invalidSession.valid, false)
})

test('calculates per-position floating P&L with modeled costs consistent with account equity', () => {
  const trade = {
    ...makeTrade(),
    positionSize: 1.5,
    remainingQuantity: 1.5,
    instrumentSpec: { tickSize: 1, tickValue: 2, contractUnits: 1 },
    executionCosts: { spread: 2, commissionPerLot: 1, slippage: 0.5 },
    status: 'OPEN',
    entryIndex: 0,
    exitIndex: null,
    executions: [],
  }
  const candles = [
    makeCandle(60, { close: 100 }),
    makeCandle(120, { close: 103 }),
  ]
  const account = calculateAccountSnapshot(candles, [trade], 1000)

  assert.equal(calculateFloatingPnl(trade, 103), 3)
  assert.equal(account.floatingPnl, 3)
  assert.equal(calculateFloatingPnl(trade, Number.NaN), null)
})

test('validates and normalizes historical CSV candle rows safely', () => {
  const valid = validateHistoricalCandleRows([
    { datetime: '2024-01-01T02:00:00Z', open: '100', high: '105', low: '99', close: '104' },
    { datetime: '2024-01-01T01:00:00Z', open: '98', high: '101', low: '97', close: '100' },
  ], 'datetime')
  assert.equal(valid.valid, true)
  assert.equal(valid.candles.length, 2)
  assert.ok(valid.candles[0].time < valid.candles[1].time)

  const missing = validateHistoricalCandleRows([
    { datetime: '2024-01-01T00:00:00Z', open: '100', high: '105', low: '', close: '104' },
  ], 'datetime')
  assert.equal(missing.valid, false)
  assert.match(missing.error, /finite positive/)

  const inconsistent = validateHistoricalCandleRows([
    { datetime: '2024-01-01T00:00:00Z', open: '100', high: '99', low: '98', close: '101' },
  ], 'datetime')
  assert.equal(inconsistent.valid, false)
  assert.match(inconsistent.error, /inconsistent/)

  const duplicate = validateHistoricalCandleRows([
    { datetime: '2024-01-01T00:00:00Z', open: '100', high: '101', low: '99', close: '100' },
    { datetime: '2024-01-01T00:00:00Z', open: '100', high: '101', low: '99', close: '100' },
  ], 'datetime')
  assert.equal(duplicate.valid, false)
  assert.match(duplicate.error, /Duplicate candle timestamp/)

  const invalidDate = validateHistoricalCandleRows([
    { datetime: '2024-02-30T00:00:00Z', open: '100', high: '101', low: '99', close: '100' },
  ], 'datetime')
  assert.equal(invalidDate.valid, false)
  assert.match(invalidDate.error, /invalid timestamp/)

  assert.equal(parseHistoricalTimestamp('999999999999999999999'), null)
  assert.equal(parseHistoricalTimestamp('2024-01-01T00:00:00Z') > 0, true)
})

test('performance analytics counts realized execution costs but excludes unrealized open-position costs', () => {
  const trade = {
    ...makeTrade(),
    entryTime: 1700000000,
    status: 'OPEN',
    pnl: null,
    realizedPnl: 5,
    totalCosts: 15,
    executions: [{
      netPnl: 5,
      grossPnl: 10,
      costs: { total: 5, spread: 1, commission: 2, slippage: 2 },
    }],
  }
  const analytics = calculatePerformanceAnalytics({
    trades: [trade],
    visibleCandles: [],
    startingBalance: 1000,
  })

  assert.equal(analytics.summary.totalTradingCosts, 5)
  assert.equal(analytics.summary.netProfitLoss, 5)
})
