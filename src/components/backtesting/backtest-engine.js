function findCandleIndexAtOrAfter(candles, requestedTime) {
  let low = 0
  let high = candles.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (candles[middle].time < requestedTime) low = middle + 1
    else high = middle
  }
  return low < candles.length ? low : -1
}

export const MAX_HISTORICAL_CANDLES = 100000

export function parseHistoricalTimestamp(value) {
  const text = String(value ?? '').trim()
  if (!text) return null

  if (/^-?\d+(?:\.\d+)?$/.test(text)) {
    const numeric = Number(text)
    if (!Number.isFinite(numeric)) return null
    const seconds = Math.floor(Math.abs(numeric) >= 1e12 ? numeric / 1000 : numeric)
    return seconds >= -62135596800 && seconds <= 253402300799 ? seconds : null
  }

  const date = new Date(text)
  const timestamp = date.getTime()
  if (!Number.isFinite(timestamp)) return null

  const isoDate = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/)
  if (isoDate) {
    const [, year, month, day] = isoDate
    const calendarDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
    if (calendarDate.getUTCFullYear() !== Number(year)
      || calendarDate.getUTCMonth() !== Number(month) - 1
      || calendarDate.getUTCDate() !== Number(day)) return null
  }
  const seconds = Math.floor(timestamp / 1000)
  return seconds >= -62135596800 && seconds <= 253402300799 ? seconds : null
}

export function parseHistoricalPrice(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const number = Number(text)
  return Number.isFinite(number) && number > 0 ? number : null
}

export function validateHistoricalCandleRows(rows, timeField) {
  if (!Array.isArray(rows) || !rows.length) {
    return { valid: false, error: 'The CSV contains a header but no candle rows.', candles: [] }
  }
  if (rows.length > MAX_HISTORICAL_CANDLES) {
    return {
      valid: false,
      error: `CSV datasets are limited to ${MAX_HISTORICAL_CANDLES.toLocaleString()} candles for reliable replay.`,
      candles: [],
    }
  }

  const invalidRows = []
  const candles = rows.map((row, index) => {
    const rowNumber = index + 2
    const time = parseHistoricalTimestamp(row[timeField])
    const open = parseHistoricalPrice(row.open)
    const high = parseHistoricalPrice(row.high)
    const low = parseHistoricalPrice(row.low)
    const close = parseHistoricalPrice(row.close)
    const reasons = []

    if (time === null) reasons.push('invalid timestamp/date')
    if ([open, high, low, close].some((price) => price === null)) reasons.push('open, high, low, and close must be finite positive numbers')
    if (open !== null && high !== null && low !== null && close !== null
      && (high < low || high < open || high < close || low > open || low > close)) {
      reasons.push('OHLC values are inconsistent (high must be highest and low must be lowest)')
    }

    if (reasons.length) {
      invalidRows.push(`Row ${rowNumber}: ${reasons.join('; ')}.`)
      return null
    }
    return { time, open, high, low, close }
  })

  if (invalidRows.length) {
    const displayedErrors = invalidRows.slice(0, 5).join(' ')
    return {
      valid: false,
      error: `${displayedErrors}${invalidRows.length > 5 ? ` And ${invalidRows.length - 5} more invalid row(s).` : ''}`,
      candles: [],
    }
  }

  candles.sort((first, second) => first.time - second.time)
  const duplicateIndex = candles.findIndex((candle, index) => index > 0 && candle.time === candles[index - 1].time)
  if (duplicateIndex !== -1) {
    return {
      valid: false,
      error: `Duplicate candle timestamp found on sorted row ${duplicateIndex + 1}. Each candle must have a unique timestamp.`,
      candles: [],
    }
  }
  return { valid: true, error: '', candles }
}

export function findVisibleEventIndex(event, visibleCandles, timeframe) {
  if (!visibleCandles.length) return -1

  if (event.timeframe === timeframe.label) {
    const eventCandle = visibleCandles[event.cursorIndex]
    return eventCandle?.time === event.time ? event.cursorIndex : -1
  }

  const eventCandleTime = Math.floor(event.time / timeframe.seconds) * timeframe.seconds
  if (eventCandleTime > visibleCandles[visibleCandles.length - 1].time) return -1
  return findCandleIndexAtOrAfter(visibleCandles, eventCandleTime)
}

export function findTradeEntryIndex(trade, visibleCandles, timeframe) {
  return findVisibleEventIndex({
    time: trade.entryTime,
    cursorIndex: trade.entryCursorIndex,
    timeframe: trade.entryTimeframe,
  }, visibleCandles, timeframe)
}

export function calculateRiskBudget({ balance, riskPercent, defaultRiskAmount, basis = 'percentage' }) {
  const parsedBalance = Number(balance)
  const parsedPercent = Number(riskPercent)
  const parsedDefaultAmount = Number(defaultRiskAmount)
  if (!Number.isFinite(parsedBalance) || parsedBalance <= 0) {
    return { valid: false, error: 'Starting/current balance must be greater than zero.', amount: null }
  }
  if (basis === 'fixed') {
    if (!Number.isFinite(parsedDefaultAmount) || parsedDefaultAmount <= 0) {
      return { valid: false, error: 'Default risk amount must be greater than zero.', amount: null }
    }
    return { valid: true, error: '', amount: parsedDefaultAmount }
  }
  if (!Number.isFinite(parsedPercent) || parsedPercent <= 0 || parsedPercent > 100) {
    return { valid: false, error: 'Risk percentage must be greater than zero and no more than 100%.', amount: null }
  }
  return {
    valid: true,
    error: '',
    amount: parsedBalance * parsedPercent / 100,
  }
}

export function calculatePositionSizing({
  side,
  entry,
  stopLoss,
  riskBudget,
  mode = 'auto',
  manualSize,
  instrumentSpec,
}) {
  const parsedEntry = Number(entry)
  const parsedStop = Number(stopLoss)
  const parsedTickSize = Number(instrumentSpec?.tickSize)
  const parsedTickValue = Number(instrumentSpec?.tickValue)
  const parsedContractUnits = Number(instrumentSpec?.contractUnits)
  if (!['buy', 'sell'].includes(side)) {
    return { valid: false, error: 'Trade direction must be Buy or Sell.' }
  }
  if (![parsedEntry, parsedStop].every(Number.isFinite)) {
    return { valid: false, error: 'Entry and Stop Loss must be finite prices.' }
  }
  const riskDistance = side === 'buy' ? parsedEntry - parsedStop : parsedStop - parsedEntry
  if (riskDistance <= 0) {
    return { valid: false, error: 'Entry and Stop Loss must define positive risk for this direction.' }
  }
  if (![parsedTickSize, parsedTickValue, parsedContractUnits].every((value) => Number.isFinite(value) && value > 0)) {
    return { valid: false, error: 'Configure positive tick size, tick value, and contract units per lot.' }
  }

  const riskPerLot = (riskDistance / parsedTickSize) * parsedTickValue
  if (!Number.isFinite(riskPerLot) || riskPerLot <= 0) {
    return { valid: false, error: 'Instrument specifications produce an invalid risk per lot.' }
  }

  let positionSize
  if (mode === 'manual') {
    positionSize = Number(manualSize)
  } else {
    const parsedRiskBudget = Number(riskBudget)
    if (!Number.isFinite(parsedRiskBudget) || parsedRiskBudget <= 0) {
      return { valid: false, error: 'Risk budget must be greater than zero.' }
    }
    positionSize = parsedRiskBudget / riskPerLot
  }
  if (!Number.isFinite(positionSize) || positionSize <= 0) {
    return { valid: false, error: 'Position size must be a finite value greater than zero.' }
  }

  const riskAmount = riskPerLot * positionSize
  const contractUnits = positionSize * parsedContractUnits
  if (![riskAmount, contractUnits].every((value) => Number.isFinite(value) && value > 0)) {
    return { valid: false, error: 'Position size or monetary risk exceeds the supported range.' }
  }

  return {
    valid: true,
    error: '',
    riskDistance,
    riskPerLot,
    riskAmount,
    positionSize,
    contractUnits,
  }
}

export function calculateTradePnl(trade, price, quantity = trade.positionSize) {
  const parsedPrice = Number(price)
  const tickSize = Number(trade.instrumentSpec?.tickSize)
  const tickValue = Number(trade.instrumentSpec?.tickValue)
  const parsedQuantity = Number(quantity)
  if (![parsedPrice, tickSize, tickValue, parsedQuantity].every(Number.isFinite)
    || tickSize <= 0 || tickValue <= 0 || parsedQuantity <= 0
    || !['buy', 'sell'].includes(trade.side)) return null

  const priceMovement = trade.side === 'buy'
    ? parsedPrice - trade.entry
    : trade.entry - parsedPrice
  const pnl = (priceMovement / tickSize) * tickValue * parsedQuantity
  return Number.isFinite(pnl) ? pnl : null
}

export function calculateFloatingPnl(trade, marketPrice) {
  const quantity = Number(trade.remainingQuantity)
  if (!Number.isFinite(quantity) || quantity <= 0) return null
  const grossPnl = calculateTradePnl(trade, marketPrice, quantity)
  if (grossPnl === null) return null
  return grossPnl - calculateCostsForSide(trade, quantity).total
}

function calculatePnlAtExit(trade, exitPrice, quantity) {
  const pnl = calculateTradePnl(trade, exitPrice, quantity)
  if (pnl === null) throw new RangeError('Simulated trade has invalid sizing or instrument specifications.')
  return pnl
}

function calculateExecutionCostSettings(trade) {
  const settings = trade.executionCosts || {}
  const costs = {
    spread: Number(settings.spread ?? 0),
    commissionPerLot: Number(settings.commissionPerLot ?? 0),
    slippage: Number(settings.slippage ?? 0),
  }
  if (Object.values(costs).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new RangeError('Simulated trade has invalid execution cost settings.')
  }
  return costs
}

function calculateCostsForSide(trade, quantity) {
  const settings = calculateExecutionCostSettings(trade)
  const tickSize = Number(trade.instrumentSpec?.tickSize)
  const tickValue = Number(trade.instrumentSpec?.tickValue)
  if (![tickSize, tickValue, quantity].every(Number.isFinite) || tickSize <= 0 || tickValue <= 0 || quantity < 0) {
    throw new RangeError('Simulated trade has invalid sizing or instrument specifications.')
  }
  const valuePerPriceUnit = tickValue / tickSize * quantity
  const spread = settings.spread / 2 * valuePerPriceUnit
  const slippage = settings.slippage * valuePerPriceUnit
  const commission = settings.commissionPerLot * quantity
  return { spread, slippage, commission, total: spread + slippage + commission }
}

function sumExecutionCosts(first, second) {
  const spread = first.spread + second.spread
  const slippage = first.slippage + second.slippage
  const commission = first.commission + second.commission
  return { spread, slippage, commission, total: spread + slippage + commission }
}

function calculateRiskAtMarket(trade, marketPrice, quantity = trade.remainingQuantity ?? trade.positionSize) {
  const tickSize = Number(trade.instrumentSpec?.tickSize)
  const tickValue = Number(trade.instrumentSpec?.tickValue)
  const parsedQuantity = Number(quantity)
  const stopLoss = Number(trade.activeStopLoss ?? trade.stopLoss)
  if (![marketPrice, tickSize, tickValue, parsedQuantity, stopLoss].every(Number.isFinite)
    || tickSize <= 0 || tickValue <= 0 || parsedQuantity <= 0) return 0
  const distance = trade.side === 'buy'
    ? Math.max(0, marketPrice - stopLoss)
    : Math.max(0, stopLoss - marketPrice)
  return (distance / tickSize) * tickValue * parsedQuantity
}

export function calculateAccountSnapshot(visibleCandles, trades, startingBalance, { includeEquityCurve = false } = {}) {
  const openingBalance = Number(startingBalance)
  if (!Number.isFinite(openingBalance) || openingBalance <= 0) {
    return {
      valid: false,
      startingBalance: null,
      currentBalance: null,
      currentEquity: null,
      realizedPnl: 0,
      floatingPnl: 0,
      totalOpenRisk: 0,
      dailyPnl: 0,
      currentDrawdown: 0,
      maxDrawdown: 0,
      currentDailyDrawdown: 0,
      maxDailyDrawdown: 0,
      openTrades: 0,
      ...(includeEquityCurve ? { equityCurve: [] } : {}),
    }
  }
  if (!visibleCandles.length) {
    return {
      valid: true,
      startingBalance: openingBalance,
      currentBalance: openingBalance,
      currentEquity: openingBalance,
      realizedPnl: 0,
      floatingPnl: 0,
      totalOpenRisk: 0,
      dailyPnl: 0,
      currentDrawdown: 0,
      maxDrawdown: 0,
      currentDailyDrawdown: 0,
      maxDailyDrawdown: 0,
      openTrades: 0,
      ...(includeEquityCurve ? { equityCurve: [] } : {}),
    }
  }

  let balance = openingBalance
  let peakEquity = openingBalance
  let maxDrawdown = 0
  let activeDay = null
  let dayStartEquity = openingBalance
  let dayPeakEquity = openingBalance
  let currentEquity = openingBalance
  let dailyPnl = 0
  let currentDailyDrawdown = 0
  let maxDailyDrawdown = 0
  let previousEquity = openingBalance
  const equityCurve = includeEquityCurve ? [] : null
  const tradeStates = trades.map((trade) => {
    const executionsByIndex = new Map()
    const executions = trade.executions || []
    executions.forEach((execution) => {
      const current = executionsByIndex.get(execution.index) || []
      current.push(execution)
      executionsByIndex.set(execution.index, current)
    })
    return { trade, executionsByIndex, closedQuantity: 0 }
  })

  visibleCandles.forEach((candle, index) => {
    tradeStates.forEach((state) => {
      const executions = state.executionsByIndex.get(index) || []
      executions.forEach((execution) => {
        balance += execution.netPnl
        state.closedQuantity += execution.quantity
      })
    })

    let floatingPnl = 0
    tradeStates.forEach(({ trade, closedQuantity }) => {
      if (trade.entryIndex > index || (trade.exitIndex !== null && trade.exitIndex <= index)) return
      const remainingQuantity = Math.max(0, Number(trade.positionSize) - closedQuantity)
      if (!remainingQuantity) return
      const markPrice = trade.entryIndex === index ? trade.entry : candle.close
      const grossPnl = calculateTradePnl(trade, markPrice, remainingQuantity)
      if (grossPnl !== null) {
        floatingPnl += grossPnl - calculateCostsForSide(trade, remainingQuantity).total
      }
    })
    currentEquity = balance + floatingPnl

    const day = new Date(candle.time * 1000).toLocaleDateString()
    if (day !== activeDay) {
      activeDay = day
      dayStartEquity = index === 0 ? openingBalance : previousEquity
      dayPeakEquity = dayStartEquity
    }
    dailyPnl = currentEquity - dayStartEquity
    dayPeakEquity = Math.max(dayPeakEquity, currentEquity)
    currentDailyDrawdown = dayPeakEquity - currentEquity
    maxDailyDrawdown = Math.max(maxDailyDrawdown, currentDailyDrawdown)
    peakEquity = Math.max(peakEquity, currentEquity)
    maxDrawdown = Math.max(maxDrawdown, peakEquity - currentEquity)
    previousEquity = currentEquity
    if (equityCurve) {
      const drawdown = peakEquity - currentEquity
      equityCurve.push({
        time: candle.time,
        balance,
        equity: currentEquity,
        floatingPnl,
        cumulativeNetPnl: balance - openingBalance,
        drawdown,
        drawdownPercent: peakEquity > 0 ? (drawdown / peakEquity) * 100 : 0,
      })
    }
  })

  const currentCandleIndex = visibleCandles.length - 1
  const currentClose = visibleCandles[currentCandleIndex].close
  const openTrades = trades.filter((trade) => trade.status === 'OPEN'
    && trade.entryIndex <= currentCandleIndex)
  const totalOpenRisk = openTrades.reduce((total, trade) => {
    const remainingQuantity = Number(trade.remainingQuantity)
    if (!Number.isFinite(remainingQuantity) || remainingQuantity <= 0) return total
    const marketPrice = trade.entryIndex === currentCandleIndex ? trade.entry : currentClose
    return total + calculateRiskAtMarket(trade, marketPrice, remainingQuantity)
  }, 0)

  return {
    valid: true,
    startingBalance: openingBalance,
    currentBalance: balance,
    currentEquity,
    realizedPnl: balance - openingBalance,
    floatingPnl: currentEquity - balance,
    totalOpenRisk,
    dailyPnl,
    currentDrawdown: peakEquity - currentEquity,
    maxDrawdown,
    currentDailyDrawdown,
    maxDailyDrawdown,
    openTrades: openTrades.length,
    ...(equityCurve ? { equityCurve } : {}),
  }
}

export function evaluateRiskLimits({
  limits,
  riskAmount,
  account,
  openTrades,
  dailyTrades,
}) {
  const violations = []
  const checkAmountLimit = (key, label, value, projected) => {
    const limit = Number(limits[key]?.value)
    if (!limits[key]?.enabled) return
    if (!Number.isFinite(limit) || limit <= 0) {
      violations.push(`${label} limit must be greater than zero.`)
      return
    }
    if (projected > limit) violations.push(`${label} limit would be exceeded.`)
  }

  checkAmountLimit('maxRiskPerTrade', 'Maximum risk per trade', Number(riskAmount), Number(riskAmount))
  const dailyLoss = Number(limits.maxDailyLoss?.value)
  if (limits.maxDailyLoss?.enabled) {
    if (!Number.isFinite(dailyLoss) || dailyLoss <= 0) {
      violations.push('Maximum daily loss must be greater than zero.')
    } else if (account.dailyPnl <= -dailyLoss
      || account.dailyPnl - account.totalOpenRisk - Number(riskAmount) < -dailyLoss) {
      violations.push('Maximum daily loss would be exceeded.')
    }
  }

  const maxOpenTrades = Number(limits.maxOpenTrades?.value)
  if (limits.maxOpenTrades?.enabled) {
    if (!Number.isInteger(maxOpenTrades) || maxOpenTrades <= 0) {
      violations.push('Maximum simultaneous open trades must be a positive whole number.')
    } else if (openTrades >= maxOpenTrades) {
      violations.push('Maximum simultaneous open trades has been reached.')
    }
  }

  const maxDailyTrades = Number(limits.maxDailyTrades?.value)
  if (limits.maxDailyTrades?.enabled) {
    if (!Number.isInteger(maxDailyTrades) || maxDailyTrades <= 0) {
      violations.push('Maximum daily trades must be a positive whole number.')
    } else if (dailyTrades >= maxDailyTrades) {
      violations.push('Maximum daily trades has been reached.')
    }
  }

  const maxDailyDrawdown = Number(limits.maxDailyDrawdown?.value)
  if (limits.maxDailyDrawdown?.enabled) {
    if (!Number.isFinite(maxDailyDrawdown) || maxDailyDrawdown <= 0) {
      violations.push('Maximum daily drawdown must be greater than zero.')
    } else if (account.currentDailyDrawdown >= maxDailyDrawdown
      || account.currentDailyDrawdown + account.totalOpenRisk + Number(riskAmount) > maxDailyDrawdown) {
      violations.push('Maximum daily drawdown would be exceeded.')
    }
  }
  return violations
}

function getTargetDefinitions(trade) {
  const targets = Array.isArray(trade.takeProfitTargets) && trade.takeProfitTargets.length
    ? trade.takeProfitTargets
    : [{ price: trade.takeProfit, closePercent: 100 }]
  return targets
    .map((target, index) => ({
      price: Number(target.price),
      closePercent: Number(target.closePercent ?? 100),
      index,
    }))
    .sort((first, second) => trade.side === 'buy'
      ? first.price - second.price
      : second.price - first.price)
}

function addCosts(first, second) {
  return {
    spread: first.spread + second.spread,
    slippage: first.slippage + second.slippage,
    commission: first.commission + second.commission,
    total: first.total + second.total,
  }
}

function moveStopProtectively(side, currentStop, requestedStop) {
  return side === 'buy'
    ? Math.max(currentStop, requestedStop)
    : Math.min(currentStop, requestedStop)
}

export function deriveTradeOutcome(trade, visibleCandles, entryIndex, timeframe) {
  const visibleActions = (trade.actions || [])
    .map((action, order) => ({
      action,
      order,
      index: findVisibleEventIndex(action, visibleCandles, timeframe),
    }))
    .filter((event) => event.index >= entryIndex)
    .sort((first, second) => first.index - second.index || first.order - second.order)
  const terminalEvent = visibleActions.find(({ action }) => ['MANUAL_CLOSE', 'CANCEL'].includes(action.type))
  const stopAtIndex = terminalEvent ? terminalEvent.index : visibleCandles.length - 1
  const effectiveTrade = { ...trade }
  let latestEditIndex = entryIndex - 1

  visibleActions.forEach(({ action, index }) => {
    if (action.type !== 'EDIT' || index > stopAtIndex || index < latestEditIndex) return
    const targets = action.takeProfitTargets
      ? action.takeProfitTargets
      : getTargetDefinitions(effectiveTrade).map((target, targetIndex) => ({
        price: targetIndex === 0 ? action.takeProfit : target.price,
        closePercent: target.closePercent,
      }))
    Object.assign(effectiveTrade, {
      entry: action.entry,
      stopLoss: action.stopLoss,
      takeProfit: action.takeProfit,
      takeProfitTargets: targets,
      risk: action.risk,
      reward: action.reward,
      rr: action.rr,
      positionSize: action.positionSize ?? effectiveTrade.positionSize,
      contractUnits: action.contractUnits ?? effectiveTrade.contractUnits,
      riskAmount: action.riskAmount ?? effectiveTrade.riskAmount,
    })
    latestEditIndex = index
  })

  const positionSize = Number(effectiveTrade.positionSize)
  if (!Number.isFinite(positionSize) || positionSize <= 0) {
    throw new RangeError('Simulated trade has an invalid original position size.')
  }
  const targets = getTargetDefinitions(effectiveTrade)
  const breakEvenSettings = effectiveTrade.breakEvenSettings || {}
  const trailingSettings = effectiveTrade.trailingStopSettings || {}
  const executionCosts = calculateExecutionCostSettings(effectiveTrade)
  const manualBreakEvenActions = visibleActions.filter(({ action }) => action.type === 'MOVE_TO_BREAK_EVEN')
  const history = []
  const executions = []
  const executedTargets = new Set()
  let sequence = 0
  let activeStopLoss = Number(effectiveTrade.stopLoss)
  let remainingQuantity = positionSize
  let closedQuantity = 0
  let cancelledQuantity = 0
  let realizedGrossPnl = 0
  let realizedCosts = { spread: 0, slippage: 0, commission: 0, total: 0 }
  let realizedNetPnl = 0
  let exitType = null
  let exitPrice = null
  let exitTime = null
  let exitIndex = null
  let breakEvenActivated = false
  let trailingActive = false

  const recordHistory = (event, index) => {
    history.push({ ...event, index, sequence: sequence++ })
  }
  const closeQuantity = (index, price, quantity, type, extra = {}) => {
    const closedNow = Math.min(remainingQuantity, Math.max(0, quantity))
    if (closedNow <= 0) return
    const closesEntirePosition = closedNow >= remainingQuantity - Number.EPSILON * Math.max(1, positionSize)
    const executionType = type === 'PARTIAL_TAKE_PROFIT' && closesEntirePosition ? 'TAKE_PROFIT' : type
    const grossPnl = calculatePnlAtExit(effectiveTrade, price, closedNow)
    const entryCosts = calculateCostsForSide(effectiveTrade, closedNow)
    const exitCosts = calculateCostsForSide(effectiveTrade, closedNow)
    const costs = sumExecutionCosts(entryCosts, exitCosts)
    const netPnl = grossPnl - costs.total
    const execution = {
      index,
      time: visibleCandles[index].time,
      type: executionType,
      price,
      quantity: closedNow,
      grossPnl,
      costs,
      entryCosts,
      exitCosts,
      netPnl,
      ...extra,
    }
    executions.push(execution)
    realizedGrossPnl += grossPnl
    realizedCosts = addCosts(realizedCosts, costs)
    realizedNetPnl += netPnl
    closedQuantity += closedNow
    remainingQuantity = Math.max(0, positionSize - closedQuantity)
    recordHistory(execution, index)
    if (remainingQuantity <= Number.EPSILON * Math.max(1, positionSize)) {
      remainingQuantity = 0
      exitType = executionType === 'MANUAL_CLOSE' ? 'MANUAL' : executionType
      exitPrice = price
      exitTime = visibleCandles[index].time
      exitIndex = index
    }
  }
  const applyBreakEven = (index, offset, type) => {
    const parsedOffset = Number(offset ?? 0)
    if (!Number.isFinite(parsedOffset) || remainingQuantity <= 0) return false
    const requestedStop = effectiveTrade.side === 'buy'
      ? effectiveTrade.entry + parsedOffset
      : effectiveTrade.entry - parsedOffset
    const nextStop = moveStopProtectively(effectiveTrade.side, activeStopLoss, requestedStop)
    const oldStopLoss = activeStopLoss
    const changed = nextStop !== oldStopLoss
    activeStopLoss = nextStop
    breakEvenActivated = true
    recordHistory({
      type,
      time: visibleCandles[index].time,
      price: activeStopLoss,
      oldStopLoss,
      stopLoss: activeStopLoss,
      changed,
    }, index)
    return changed
  }
  const applyManualActions = (index) => {
    manualBreakEvenActions
      .filter((event) => event.index === index)
      .forEach(({ action }) => applyBreakEven(index, action.offset, 'BREAK_EVEN_MANUAL'))
  }
  const applyAutomaticProtection = (index, candle) => {
    const initialRisk = Math.abs(Number(effectiveTrade.entry) - Number(effectiveTrade.stopLoss))
    const favorableMove = effectiveTrade.side === 'buy'
      ? candle.high - effectiveTrade.entry
      : effectiveTrade.entry - candle.low

    if (breakEvenSettings.enabled && !breakEvenActivated) {
      const triggerType = breakEvenSettings.triggerType === 'price' ? 'price' : 'r'
      const triggerValue = Number(breakEvenSettings.triggerValue)
      const triggerDistance = triggerType === 'r' ? initialRisk * triggerValue : triggerValue
      if (Number.isFinite(triggerDistance) && triggerDistance >= 0 && favorableMove >= triggerDistance) {
        applyBreakEven(index, breakEvenSettings.offset, 'BREAK_EVEN_AUTO')
      }
    }

    if (!trailingSettings.enabled) return
    const activationDistance = Number(trailingSettings.activationDistance)
    const trailDistance = Number(trailingSettings.distance)
    if (!Number.isFinite(activationDistance) || activationDistance < 0
      || !Number.isFinite(trailDistance) || trailDistance <= 0) return
    if (favorableMove >= activationDistance) trailingActive = true
    if (!trailingActive) return

    const requestedStop = effectiveTrade.side === 'buy'
      ? candle.high - trailDistance
      : candle.low + trailDistance
    const nextStop = moveStopProtectively(effectiveTrade.side, activeStopLoss, requestedStop)
    if (nextStop === activeStopLoss) return
    const oldStopLoss = activeStopLoss
    activeStopLoss = nextStop
    recordHistory({
      type: 'TRAILING_STOP',
      time: candle.time,
      price: activeStopLoss,
      oldStopLoss,
      stopLoss: activeStopLoss,
      changed: true,
    }, index)
  }
  const recordVisibleEdits = (index) => {
    visibleActions
      .filter((event) => event.action.type === 'EDIT' && event.index === index)
      .forEach(({ action }) => recordHistory({ ...action }, index))
  }
  const cancelRemaining = (index, action) => {
    if (remainingQuantity > 0) {
      const entryCosts = calculateCostsForSide(effectiveTrade, remainingQuantity)
      const execution = {
        index,
        time: visibleCandles[index].time,
        type: 'CANCEL',
        price: action.price ?? null,
        quantity: remainingQuantity,
        grossPnl: 0,
        costs: entryCosts,
        entryCosts,
        exitCosts: { spread: 0, slippage: 0, commission: 0, total: 0 },
        netPnl: -entryCosts.total,
      }
      executions.push(execution)
      realizedCosts = addCosts(realizedCosts, entryCosts)
      realizedNetPnl -= entryCosts.total
      cancelledQuantity = remainingQuantity
      remainingQuantity = 0
    }
    recordHistory({ ...action, type: 'CANCEL' }, index)
    exitType = 'CANCEL'
    exitIndex = index
  }

  recordHistory({ type: 'ENTRY', time: effectiveTrade.entryTime, price: effectiveTrade.entry, quantity: positionSize }, entryIndex)
  for (let index = entryIndex; index <= stopAtIndex && remainingQuantity > 0; index += 1) {
    const candle = visibleCandles[index]
    recordVisibleEdits(index)
    if (index > entryIndex) {
      const stopHit = effectiveTrade.side === 'buy'
        ? candle.low <= activeStopLoss
        : candle.high >= activeStopLoss
      if (stopHit) {
        closeQuantity(index, activeStopLoss, remainingQuantity, 'STOP_LOSS')
        break
      }

      targets.forEach((target) => {
        if (remainingQuantity <= 0 || executedTargets.has(target.index)) return
        const targetHit = effectiveTrade.side === 'buy'
          ? candle.high >= target.price
          : candle.low <= target.price
        if (!targetHit) return
        executedTargets.add(target.index)
        const quantity = Math.min(positionSize * target.closePercent / 100, remainingQuantity)
        closeQuantity(index, target.price, quantity, 'PARTIAL_TAKE_PROFIT', {
          targetIndex: target.index,
          closePercent: target.closePercent,
        })
      })
      if (remainingQuantity <= 0) break
      applyAutomaticProtection(index, candle)
    }

    applyManualActions(index)
    const actionEvent = visibleActions.find((event) => event.index === index
      && ['MANUAL_CLOSE', 'CANCEL'].includes(event.action.type))
    if (actionEvent?.action.type === 'MANUAL_CLOSE') {
      closeQuantity(index, Number(actionEvent.action.price), remainingQuantity, 'MANUAL_CLOSE')
    } else if (actionEvent?.action.type === 'CANCEL') {
      cancelRemaining(index, actionEvent.action)
    }
  }

  const isCancelled = exitType === 'CANCEL'
  const isClosed = remainingQuantity === 0 && !isCancelled
  const latestCandle = visibleCandles[Math.min(visibleCandles.length - 1, stopAtIndex)]
  const floatingGrossPnl = remainingQuantity > 0 && latestCandle
    ? calculatePnlAtExit(effectiveTrade, latestCandle.close, remainingQuantity)
    : 0
  const openEntryCosts = remainingQuantity > 0 ? calculateCostsForSide(effectiveTrade, remainingQuantity) : {
    spread: 0, slippage: 0, commission: 0, total: 0,
  }
  const grossPnl = realizedGrossPnl + floatingGrossPnl
  const totalCosts = addCosts(realizedCosts, openEntryCosts)
  const netPnl = grossPnl - totalCosts.total
  const status = isCancelled
    ? 'CANCELLED'
    : isClosed
      ? netPnl > 0 ? 'WIN' : netPnl < 0 ? 'LOSS' : 'CLOSED'
      : 'OPEN'
  const historyWithSequence = history
    .sort((first, second) => first.index - second.index || first.sequence - second.sequence)
    .map(({ index: _index, sequence: _sequence, ...event }) => event)

  return {
    ...effectiveTrade,
    takeProfit: targets[0]?.price ?? effectiveTrade.takeProfit,
    takeProfitTargets: targets.map(({ price, closePercent, index }) => ({ price, closePercent, index })),
    activeStopLoss,
    stopLoss: activeStopLoss,
    breakEvenActivated,
    trailingActive,
    status,
    exitType: isClosed ? exitType : null,
    exitPrice: isClosed ? exitPrice : null,
    exitTime: isClosed ? exitTime : null,
    entryIndex,
    exitIndex: isClosed || isCancelled ? exitIndex : null,
    closedQuantity,
    remainingQuantity,
    cancelledQuantity,
    executions,
    grossPnl,
    costs: totalCosts,
    totalCosts: totalCosts.total,
    netPnl,
    realizedPnl: realizedNetPnl,
    pnl: isCancelled || !isClosed ? null : netPnl,
    history: historyWithSequence,
  }
}

export function calculateTradeStatistics(trades) {
  const openTrades = trades.filter((trade) => trade.status === 'OPEN')
  const cancelledTrades = trades.filter((trade) => trade.status === 'CANCELLED')
  const closedTrades = trades.filter((trade) => !['OPEN', 'CANCELLED'].includes(trade.status))
  const wins = closedTrades.filter((trade) => trade.pnl > 0)
  const losses = closedTrades.filter((trade) => trade.pnl < 0)
  const breakEvens = closedTrades.filter((trade) => trade.pnl === 0)
  const closed = closedTrades.length
  const grossWins = wins.reduce((total, trade) => total + trade.pnl, 0)
  const grossLosses = Math.abs(losses.reduce((total, trade) => total + trade.pnl, 0))
  const realizedPnl = trades.reduce((total, trade) => {
    const closedTradePnl = ['OPEN', 'CANCELLED'].includes(trade.status) ? 0 : trade.pnl
    const realized = Number(trade.realizedPnl ?? closedTradePnl)
    return total + (Number.isFinite(realized) ? realized : 0)
  }, 0)

  return {
    total: trades.length,
    open: openTrades.length,
    closed,
    wins: wins.length,
    losses: losses.length,
    breakEvens: breakEvens.length,
    cancelled: cancelledTrades.length,
    winRate: closed ? (wins.length / closed) * 100 : null,
    realizedPnl,
    averageWin: wins.length ? grossWins / wins.length : null,
    averageLoss: losses.length ? -grossLosses / losses.length : null,
    profitFactor: grossLosses ? grossWins / grossLosses : (grossWins ? Infinity : null),
  }
}

const COMPLETED_TRADE_STATUSES = new Set(['WIN', 'LOSS', 'CLOSED'])
const DEFAULT_CUSTOM_SESSION = { start: '22:00', end: '02:00' }

function isValidDateKey(value) {
  if (!value) return true
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function createAnalyticsDateFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
}

function getZonedParts(timestamp, formatter) {
  const values = formatter.formatToParts(new Date(timestamp * 1000))
  const parts = Object.fromEntries(values.map(({ type, value }) => [type, value]))
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    weekday: parts.weekday,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  }
}

function getDateKey(parts) {
  return `${parts.year}-${parts.month}-${parts.day}`
}

function getMonthKey(parts) {
  return `${parts.year}-${parts.month}`
}

function parseClockTime(value) {
  const match = String(value ?? '').match(/^([01]\d|2[0-3]):([0-5]\d)$/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

function isMinuteWithinSession(minute, start, end) {
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end
}

function getSessionForParts(parts, customSession) {
  const minute = parts.hour * 60 + parts.minute
  const customStart = parseClockTime(customSession.start)
  const customEnd = parseClockTime(customSession.end)
  if (isMinuteWithinSession(minute, customStart, customEnd)) return 'Custom'
  if (isMinuteWithinSession(minute, 13 * 60, 22 * 60)) return 'New York'
  if (isMinuteWithinSession(minute, 8 * 60, 17 * 60)) return 'London'
  if (isMinuteWithinSession(minute, 0, 9 * 60)) return 'Asia'
  return 'Outside sessions'
}

export function classifyTradingSession(timestamp, timeZone = 'UTC', customSession = DEFAULT_CUSTOM_SESSION) {
  const formatter = createAnalyticsDateFormatter(timeZone)
  const start = parseClockTime(customSession.start)
  const end = parseClockTime(customSession.end)
  if (start === null || end === null || start === end) {
    throw new RangeError('Custom session start and end must be different valid HH:mm times.')
  }
  const validTime = validTimestamp(timestamp)
  if (validTime === null) throw new RangeError('Session timestamp must be a valid Unix timestamp in seconds.')
  return getSessionForParts(getZonedParts(validTime, formatter), customSession)
}

function normalizedCategory(value) {
  return String(value ?? '').trim() || 'Unspecified'
}

function finiteValue(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function validTimestamp(value) {
  const timestamp = finiteValue(value)
  return timestamp !== null && Number.isFinite(new Date(timestamp * 1000).getTime())
    ? timestamp
    : null
}

function isCompletedTrade(trade) {
  return COMPLETED_TRADE_STATUSES.has(trade.status)
}

function calculateProfitFactor(trades) {
  const winningProfit = trades.reduce((total, trade) => total + Math.max(0, Number(trade.pnl) || 0), 0)
  const losingLoss = Math.abs(trades.reduce((total, trade) => total + Math.min(0, Number(trade.pnl) || 0), 0))
  if (losingLoss > 0) return winningProfit / losingLoss
  return winningProfit > 0 ? Infinity : null
}

function summarizeTrades(trades) {
  const completedTrades = trades.filter(isCompletedTrade)
  const winners = completedTrades.filter((trade) => Number(trade.pnl) > 0)
  const losers = completedTrades.filter((trade) => Number(trade.pnl) < 0)
  const breakEvens = completedTrades.filter((trade) => Number(trade.pnl) === 0)
  const closedNetProfit = completedTrades.reduce((total, trade) => total + (finiteValue(trade.pnl) ?? 0), 0)
  const winProfit = winners.reduce((total, trade) => total + trade.pnl, 0)
  const lossProfit = losers.reduce((total, trade) => total + trade.pnl, 0)
  const holdingTimes = completedTrades
    .map((trade) => {
      const entryTime = validTimestamp(trade.entryTime)
      const exitTime = validTimestamp(trade.exitTime)
      return entryTime === null || exitTime === null ? null : exitTime - entryTime
    })
    .filter((duration) => duration !== null && duration >= 0)
  const riskRewards = completedTrades
    .map((trade) => finiteValue(trade.rr))
    .filter((rr) => rr !== null && rr >= 0)

  return {
    totalTrades: trades.length,
    openTrades: trades.filter((trade) => trade.status === 'OPEN').length,
    closedTrades: completedTrades.length,
    cancelledTrades: trades.filter((trade) => trade.status === 'CANCELLED').length,
    winningTrades: winners.length,
    losingTrades: losers.length,
    breakevenTrades: breakEvens.length,
    winRate: completedTrades.length ? (winners.length / completedTrades.length) * 100 : null,
    closedNetProfit,
    averageWinningTrade: winners.length ? winProfit / winners.length : null,
    averageLosingTrade: losers.length ? lossProfit / losers.length : null,
    largestWinningTrade: winners.length ? winners.reduce((largest, trade) => Math.max(largest, trade.pnl), -Infinity) : null,
    largestLosingTrade: losers.length ? losers.reduce((largest, trade) => Math.min(largest, trade.pnl), Infinity) : null,
    averageRiskReward: riskRewards.length
      ? riskRewards.reduce((total, rr) => total + rr, 0) / riskRewards.length
      : null,
    profitFactor: calculateProfitFactor(completedTrades),
    expectedValuePerTrade: completedTrades.length ? closedNetProfit / completedTrades.length : null,
    averageHoldingTimeSeconds: holdingTimes.length
      ? holdingTimes.reduce((total, value) => total + value, 0) / holdingTimes.length
      : null,
  }
}

function calculateStreaks(completedTrades) {
  const chronological = [...completedTrades].sort((first, second) => (
    Number(first.exitTime) - Number(second.exitTime)
    || Number(first.entryTime) - Number(second.entryTime)
    || String(first.id).localeCompare(String(second.id))
  ))
  let currentWins = 0
  let currentLosses = 0
  let maxConsecutiveWins = 0
  let maxConsecutiveLosses = 0

  chronological.forEach((trade) => {
    if (trade.pnl > 0) {
      currentWins += 1
      currentLosses = 0
      maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWins)
    } else if (trade.pnl < 0) {
      currentLosses += 1
      currentWins = 0
      maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLosses)
    } else {
      currentWins = 0
      currentLosses = 0
    }
  })

  return { maxConsecutiveWins, maxConsecutiveLosses }
}

function createClosedTradePeriodMap(trades, formatter, periodKey) {
  const periods = new Map()
  trades.filter(isCompletedTrade).forEach((trade) => {
    const timestamp = validTimestamp(trade.exitTime)
    const netPnl = finiteValue(trade.pnl)
    if (timestamp === null || netPnl === null) return
    const key = periodKey(getZonedParts(timestamp, formatter))
    const row = periods.get(key) || {
      key,
      netPnl: 0,
      grossPnl: 0,
      totalCosts: 0,
      executionCount: 0,
      tradeCount: 0,
      winningTrades: 0,
      losingTrades: 0,
      breakevenTrades: 0,
    }
    const executions = trade.executions || []
    row.netPnl += netPnl
    row.grossPnl += executions.reduce((total, execution) => (
      total + (finiteValue(execution.grossPnl) ?? 0)
    ), 0)
    const totalCosts = finiteValue(trade.totalCosts) ?? executions.reduce((total, execution) => (
      total + (finiteValue(execution.costs?.total) ?? 0)
    ), 0)
    row.totalCosts += totalCosts
    row.executionCount += executions.length
    row.tradeCount += 1
    if (trade.pnl > 0) row.winningTrades += 1
    else if (trade.pnl < 0) row.losingTrades += 1
    else row.breakevenTrades += 1
    periods.set(key, row)
  })

  return [...periods.values()]
    .map((row) => ({
      ...row,
      winRate: row.tradeCount ? (row.winningTrades / row.tradeCount) * 100 : null,
    }))
    .sort((first, second) => first.key.localeCompare(second.key))
}

function summarizeTradeGroups(trades, categoryGetter) {
  const groups = new Map()
  trades.forEach((trade) => {
    const label = categoryGetter(trade)
    const row = groups.get(label) || {
      label,
      tradeCount: 0,
      openTrades: 0,
      closedTrades: 0,
      cancelledTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      breakevenTrades: 0,
      netPnl: 0,
      grossProfit: 0,
      grossLoss: 0,
      totalCosts: 0,
      closedNetProfit: 0,
      riskRewardTotal: 0,
      riskRewardCount: 0,
      winningNet: 0,
      losingNet: 0,
    }
    row.tradeCount += 1
    if (trade.status === 'OPEN') row.openTrades += 1
    if (trade.status === 'CANCELLED') row.cancelledTrades += 1
    if (isCompletedTrade(trade)) {
      row.closedTrades += 1
      row.closedNetProfit += finiteValue(trade.pnl) ?? 0
      if (trade.pnl > 0) {
        row.winningTrades += 1
        row.winningNet += trade.pnl
      } else if (trade.pnl < 0) {
        row.losingTrades += 1
        row.losingNet += trade.pnl
      } else {
        row.breakevenTrades += 1
      }
      const rr = finiteValue(trade.rr)
      if (rr !== null && rr >= 0) {
        row.riskRewardTotal += rr
        row.riskRewardCount += 1
      }
    }
    ;(trade.executions || []).forEach((execution) => {
      row.netPnl += finiteValue(execution.netPnl) ?? 0
      const gross = finiteValue(execution.grossPnl) ?? 0
      if (gross > 0) row.grossProfit += gross
      if (gross < 0) row.grossLoss += Math.abs(gross)
    })
    row.totalCosts += finiteValue(trade.totalCosts) ?? 0
    groups.set(label, row)
  })

  return [...groups.values()]
    .map((row) => ({
      ...row,
      winRate: row.closedTrades ? (row.winningTrades / row.closedTrades) * 100 : null,
      profitFactor: row.losingNet < 0
        ? row.winningNet / Math.abs(row.losingNet)
        : row.winningNet > 0 ? Infinity : null,
      averageRiskReward: row.riskRewardCount ? row.riskRewardTotal / row.riskRewardCount : null,
      averageResultPerTrade: row.closedTrades ? row.closedNetProfit / row.closedTrades : null,
    }))
    .sort((first, second) => first.label.localeCompare(second.label))
}

function buildCategoricalPerformance(completedTrades, formatter, categoryGetter) {
  const groups = new Map()
  completedTrades.forEach((trade) => {
    const exitTime = validTimestamp(trade.exitTime)
    if (exitTime === null) return
    const category = categoryGetter(getZonedParts(exitTime, formatter))
    const row = groups.get(category) || { label: category, tradeCount: 0, netPnl: 0, wins: 0 }
    row.tradeCount += 1
    row.netPnl += finiteValue(trade.pnl) ?? 0
    if (trade.pnl > 0) row.wins += 1
    groups.set(category, row)
  })
  return [...groups.values()]
    .map((row) => ({
      ...row,
      winRate: row.tradeCount ? row.wins / row.tradeCount * 100 : null,
    }))
    .sort((first, second) => String(first.label).localeCompare(String(second.label)))
}

function calculateExcursions(trades, visibleCandles) {
  const tradeExcursions = trades
    .filter((trade) => trade.status !== 'CANCELLED')
    .map((trade) => {
      const entryIndex = Number(trade.entryIndex)
      const entry = finiteValue(trade.entry)
      const endIndex = trade.exitIndex === null || trade.exitIndex === undefined
        ? visibleCandles.length - 1
        : Math.min(Number(trade.exitIndex), visibleCandles.length - 1)
      if (!Number.isInteger(entryIndex) || entryIndex < 0 || entry === null || !Number.isInteger(endIndex) || endIndex <= entryIndex) return null
      let maxAdverseExcursion = 0
      let maxFavorableExcursion = 0
      for (let index = entryIndex + 1; index <= endIndex; index += 1) {
        const candle = visibleCandles[index]
        const low = finiteValue(candle?.low)
        const high = finiteValue(candle?.high)
        if (low === null || high === null) continue
        const adverse = trade.side === 'buy'
          ? entry - low
          : high - entry
        const favorable = trade.side === 'buy'
          ? high - entry
          : entry - low
        maxAdverseExcursion = Math.max(maxAdverseExcursion, adverse, 0)
        maxFavorableExcursion = Math.max(maxFavorableExcursion, favorable, 0)
      }
      return { tradeId: trade.id, maxAdverseExcursion, maxFavorableExcursion }
    })
    .filter(Boolean)

  const average = (field) => tradeExcursions.length
    ? tradeExcursions.reduce((total, trade) => total + trade[field], 0) / tradeExcursions.length
    : null
  return {
    trades: tradeExcursions,
    averageAdverseExcursion: average('maxAdverseExcursion'),
    averageFavorableExcursion: average('maxFavorableExcursion'),
    largestAdverseExcursion: tradeExcursions.length
      ? tradeExcursions.reduce((largest, trade) => Math.max(largest, trade.maxAdverseExcursion), 0)
      : null,
    largestFavorableExcursion: tradeExcursions.length
      ? tradeExcursions.reduce((largest, trade) => Math.max(largest, trade.maxFavorableExcursion), 0)
      : null,
  }
}

function buildDistribution(trades, valueGetter, buckets) {
  const rows = buckets.map((bucket) => ({ label: bucket.label, tradeCount: 0 }))
  trades.forEach((trade) => {
    const value = valueGetter(trade)
    if (!Number.isFinite(value) || value < 0) return
    const bucket = buckets.find((item) => value >= item.min && value < item.max)
    if (bucket) rows[buckets.indexOf(bucket)].tradeCount += 1
  })
  return rows
}

function invalidAnalytics(error) {
  return { valid: false, error, filteredTrades: [], summary: null, equityCurve: [] }
}

export function calculatePerformanceAnalytics({
  trades = [],
  visibleCandles = [],
  startingBalance,
  filters = {},
  timeZone = 'UTC',
  customSession = DEFAULT_CUSTOM_SESSION,
  accountSnapshot: precomputedAccountSnapshot = null,
}) {
  if (!Number.isFinite(Number(startingBalance)) || Number(startingBalance) <= 0) {
    return invalidAnalytics('Starting balance must be greater than zero to calculate performance analytics.')
  }
  if (!isValidDateKey(filters.dateFrom) || !isValidDateKey(filters.dateTo)) {
    return invalidAnalytics('Analytics date filters must be valid calendar dates.')
  }
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
    return invalidAnalytics('Analytics start date must be on or before its end date.')
  }

  let formatter
  try {
    formatter = createAnalyticsDateFormatter(timeZone)
  } catch (error) {
    if (error instanceof RangeError) return invalidAnalytics('Enter a valid IANA timezone for analytics.')
    throw error
  }
  const customStart = parseClockTime(customSession.start)
  const customEnd = parseClockTime(customSession.end)
  if (customStart === null || customEnd === null || customStart === customEnd) {
    return invalidAnalytics('Custom session start and end must be different valid HH:mm times.')
  }

  const filteredTrades = trades.filter((trade) => {
    const entryTime = validTimestamp(trade.entryTime)
    if (entryTime === null) return false
    const entryParts = getZonedParts(entryTime, formatter)
    const entryDate = getDateKey(entryParts)
    if (filters.dateFrom && entryDate < filters.dateFrom) return false
    if (filters.dateTo && entryDate > filters.dateTo) return false
    if (filters.symbol && filters.symbol !== 'all'
      && normalizedCategory(trade.symbol).toLowerCase() !== String(filters.symbol).toLowerCase()) return false
    if (filters.strategy && filters.strategy !== 'all'
      && normalizedCategory(trade.strategy).toLowerCase() !== String(filters.strategy).toLowerCase()) return false
    if (filters.side && filters.side !== 'all' && trade.side !== filters.side) return false
    if (filters.status && filters.status !== 'all') {
      if (filters.status === 'closed' && !isCompletedTrade(trade)) return false
      if (filters.status !== 'closed' && trade.status !== String(filters.status).toUpperCase()) return false
    }
    if (filters.session && filters.session !== 'all'
      && getSessionForParts(entryParts, customSession) !== filters.session) return false
    return true
  })

  const summary = summarizeTrades(filteredTrades)
  const completedTrades = filteredTrades.filter(isCompletedTrade)
  const realizedNetProfit = filteredTrades.reduce((total, trade) => (
    total + (trade.executions || []).reduce((tradeTotal, execution) => (
      tradeTotal + (finiteValue(execution.netPnl) ?? 0)
    ), 0)
  ), 0)
  const grossProfit = filteredTrades.reduce((total, trade) => (
    total + (trade.executions || []).reduce((tradeTotal, execution) => (
      tradeTotal + Math.max(0, finiteValue(execution.grossPnl) ?? 0)
    ), 0)
  ), 0)
  const grossLoss = filteredTrades.reduce((total, trade) => (
    total + (trade.executions || []).reduce((tradeTotal, execution) => (
      tradeTotal + Math.abs(Math.min(0, finiteValue(execution.grossPnl) ?? 0))
    ), 0)
  ), 0)
  const totalTradingCosts = filteredTrades.reduce((total, trade) => (
    total + (trade.executions || []).reduce((tradeTotal, execution) => (
      tradeTotal + (finiteValue(execution.costs?.total) ?? 0)
    ), 0)
  ), 0)
  const allTradesSelected = filteredTrades.length === trades.length
    && filteredTrades.every((trade, index) => trade === trades[index])
  const account = allTradesSelected && precomputedAccountSnapshot?.equityCurve
    ? precomputedAccountSnapshot
    : calculateAccountSnapshot(visibleCandles, filteredTrades, startingBalance, { includeEquityCurve: true })
  if (!account.valid) return invalidAnalytics('Account balance is invalid; performance analytics are unavailable.')
  const drawdowns = account.equityCurve.map((point) => point.drawdown)
  const drawdownPercents = account.equityCurve.map((point) => point.drawdownPercent)
  const activeDrawdowns = drawdowns.filter((drawdown) => drawdown > 0)
  const activeDrawdownPercents = drawdownPercents.filter((drawdown) => drawdown > 0)
  const averageDrawdown = activeDrawdowns.length
    ? activeDrawdowns.reduce((total, drawdown) => total + drawdown, 0) / activeDrawdowns.length
    : 0
  const averageDrawdownPercent = activeDrawdownPercents.length
    ? activeDrawdownPercents.reduce((total, drawdown) => total + drawdown, 0) / activeDrawdownPercents.length
    : 0
  const maximumDrawdown = drawdowns.reduce((maximum, drawdown) => Math.max(maximum, drawdown), 0)
  const maximumDrawdownPercent = drawdownPercents.reduce((maximum, drawdown) => Math.max(maximum, drawdown), 0)
  const streaks = calculateStreaks(completedTrades)
  const summaryResult = {
    ...summary,
    grossProfit,
    grossLoss,
    netProfitLoss: realizedNetProfit,
    totalTradingCosts,
    realizedNetProfit,
    returnOnStartingBalancePercent: realizedNetProfit / Number(startingBalance) * 100,
    maximumDrawdown,
    maximumDrawdownPercent,
    averageDrawdown,
    averageDrawdownPercent,
    recoveryFactor: maximumDrawdown > 0 ? realizedNetProfit / maximumDrawdown : null,
    maxConsecutiveWins: streaks.maxConsecutiveWins,
    maxConsecutiveLosses: streaks.maxConsecutiveLosses,
    bestTradingDay: null,
    worstTradingDay: null,
    bestTradingMonth: null,
    worstTradingMonth: null,
  }

  const dailyPerformance = createClosedTradePeriodMap(filteredTrades, formatter, getDateKey)
  const monthlyPerformance = createClosedTradePeriodMap(filteredTrades, formatter, getMonthKey)
  const bestTradingDay = dailyPerformance.filter((row) => row.tradeCount)
    .reduce((best, row) => !best || row.netPnl > best.netPnl ? row : best, null)
  const worstTradingDay = dailyPerformance.filter((row) => row.tradeCount)
    .reduce((worst, row) => !worst || row.netPnl < worst.netPnl ? row : worst, null)
  const bestTradingMonth = monthlyPerformance.filter((row) => row.tradeCount)
    .reduce((best, row) => !best || row.netPnl > best.netPnl ? row : best, null)
  const worstTradingMonth = monthlyPerformance.filter((row) => row.tradeCount)
    .reduce((worst, row) => !worst || row.netPnl < worst.netPnl ? row : worst, null)
  summaryResult.bestTradingDay = bestTradingDay
  summaryResult.worstTradingDay = worstTradingDay
  summaryResult.bestTradingMonth = bestTradingMonth
  summaryResult.worstTradingMonth = worstTradingMonth

  const byStrategy = summarizeTradeGroups(filteredTrades, (trade) => normalizedCategory(trade.strategy))
  const bySymbol = summarizeTradeGroups(filteredTrades, (trade) => normalizedCategory(trade.symbol))
  const bySession = summarizeTradeGroups(filteredTrades, (trade) => {
    const timestamp = validTimestamp(trade.entryTime)
    return timestamp === null ? 'Unspecified' : getSessionForParts(getZonedParts(timestamp, formatter), customSession)
  })
  const longShort = summarizeTradeGroups(filteredTrades, (trade) => trade.side === 'buy' ? 'BUY' : 'SELL')

  const hours = buildCategoricalPerformance(
    completedTrades,
    formatter,
    (parts) => String(parts.hour).padStart(2, '0'),
  ).sort((first, second) => Number(first.label) - Number(second.label))
  const weekdays = buildCategoricalPerformance(
    completedTrades,
    formatter,
    (parts) => parts.weekday,
  ).sort((first, second) => (
    ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].indexOf(first.label)
    - ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].indexOf(second.label)
  ))
  const riskRewardDistribution = buildDistribution(completedTrades, (trade) => Number(trade.rr), [
    { label: '<1R', min: 0, max: 1 },
    { label: '1-2R', min: 1, max: 2 },
    { label: '2-3R', min: 2, max: 3 },
    { label: '3R+', min: 3, max: Infinity },
  ])
  const durationDistribution = buildDistribution(completedTrades, (trade) => (
    ((validTimestamp(trade.exitTime) ?? NaN) - (validTimestamp(trade.entryTime) ?? NaN)) / 3600
  ), [
    { label: '<1h', min: 0, max: 1 },
    { label: '1–4h', min: 1, max: 4 },
    { label: '4–24h', min: 4, max: 24 },
    { label: '1–7d', min: 24, max: 168 },
    { label: '7d+', min: 168, max: Infinity },
  ])
  const excursions = calculateExcursions(filteredTrades, visibleCandles)

  return {
    valid: true,
    error: '',
    filteredTrades,
    summary: summaryResult,
    equityCurve: account.equityCurve,
    dailyPerformance,
    monthlyPerformance,
    byStrategy,
    bySymbol,
    bySession,
    longShort,
    riskRewardDistribution,
    durationDistribution,
    hourOfDayPerformance: hours,
    dayOfWeekPerformance: weekdays,
    excursions,
    timeZone,
  }
}
