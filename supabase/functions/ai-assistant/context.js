export const TRADE_WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
export const TRADE_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export function finiteNumber(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : null
  return Number.isFinite(number) ? number : null
}

function validTradeSelection(trade, field, allowedValues) {
  const value = trade?.[field] ?? trade?.extra?.[field]
  return allowedValues.includes(value) ? value : null
}

function summarizeTradeGroup(trades, labels = {}) {
  const pnlValues = trades
    .map((trade) => finiteNumber(trade?.pnl))
    .filter((pnl) => pnl !== null)
  const winners = pnlValues.filter((pnl) => pnl > 0)
  const losers = pnlValues.filter((pnl) => pnl < 0)
  const grossProfit = winners.reduce((total, pnl) => total + pnl, 0)
  const grossLoss = Math.abs(losers.reduce((total, pnl) => total + pnl, 0))
  const netPnl = pnlValues.reduce((total, pnl) => total + pnl, 0)

  return {
    ...labels,
    tradeCount: trades.length,
    closedTradeCount: pnlValues.length,
    wins: winners.length,
    losses: losers.length,
    breakevens: pnlValues.length - winners.length - losers.length,
    netPnl: pnlValues.length ? netPnl : null,
    winRatePct: pnlValues.length ? (winners.length / pnlValues.length) * 100 : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    averageProfit: winners.length ? grossProfit / winners.length : null,
    averageLoss: losers.length ? losers.reduce((total, pnl) => total + pnl, 0) / losers.length : null,
    averagePnl: pnlValues.length ? netPnl / pnlValues.length : null,
  }
}

function groupByLabel(trades, labelForTrade) {
  const groups = new Map()
  trades.forEach((trade) => {
    const rawLabels = labelForTrade(trade)
    const labels = Array.isArray(rawLabels) ? rawLabels : [rawLabels]
    new Set(labels.filter((label) => typeof label === 'string').map((label) => label.trim()).filter(Boolean))
      .forEach((label) => groups.set(label, [...(groups.get(label) || []), trade]))
  })
  return [...groups.entries()].sort((first, second) =>
    second[1].length - first[1].length || first[0].localeCompare(second[0]))
}

function compactPerformanceGroups(groups, limit = 10) {
  return groups.slice(0, limit).map(([label, trades]) => {
    const metrics = summarizeTradeGroup(trades)
    return [
      label,
      metrics.tradeCount,
      metrics.closedTradeCount,
      metrics.wins,
      metrics.losses,
      metrics.breakevens,
      metrics.wins ? metrics.averageProfit * metrics.wins : 0,
      metrics.losses ? Math.abs(metrics.averageLoss * metrics.losses) : 0,
      metrics.netPnl,
    ]
  })
}

export function summarizeAuthenticatedTrades(tradeRows, tradeQueryFailed = false) {
  if (tradeQueryFailed || tradeRows === null || tradeRows === undefined || !Array.isArray(tradeRows)) {
    return {
      available: false,
      tradeCount: null,
      closedTradeCount: null,
      netPnl: null,
      winRatePct: null,
      profitFactor: null,
    }
  }

  const trades = Array.isArray(tradeRows) ? tradeRows : []
  const overall = summarizeTradeGroup(trades)
  const byWeekday = TRADE_WEEKDAYS.map((weekday) => summarizeTradeGroup(
    trades.filter((trade) => validTradeSelection(trade, 'tradingWeekday', TRADE_WEEKDAYS) === weekday),
    { weekday },
  ))
  const byMonth = TRADE_MONTHS.map((month) => summarizeTradeGroup(
    trades.filter((trade) => validTradeSelection(trade, 'tradingMonth', TRADE_MONTHS) === month),
    { month },
  ))
  const weekdayMonthGroups = new Map()
  trades.forEach((trade) => {
    const weekday = validTradeSelection(trade, 'tradingWeekday', TRADE_WEEKDAYS)
    const month = validTradeSelection(trade, 'tradingMonth', TRADE_MONTHS)
    if (!weekday || !month) return
    const key = `${weekday}|${month}`
    weekdayMonthGroups.set(key, [...(weekdayMonthGroups.get(key) || []), trade])
  })
  const setupGroups = groupByLabel(trades, (trade) => {
    const value = trade?.setupUsed ?? trade?.extra?.setupUsed
    return typeof value === 'string' ? value.trim() : ''
  })
  const confluenceGroups = groupByLabel(trades, (trade) => {
    const values = trade?.confluencesObserved ?? trade?.extra?.confluencesObserved
    return Array.isArray(values) ? values : []
  })
  const importantConfluenceGroups = groupByLabel(trades, (trade) => {
    const value = trade?.mostImportantConfluence ?? trade?.extra?.mostImportantConfluence
    return typeof value === 'string' ? value.trim() : ''
  })
  const weekdayMistakeGroups = new Map()
  trades.forEach((trade) => {
    const weekday = validTradeSelection(trade, 'tradingWeekday', TRADE_WEEKDAYS)
    const mistakes = trade?.mistakes ?? trade?.extra?.mistakes
    if (!weekday || !Array.isArray(mistakes)) return
    new Set(mistakes.filter((mistake) => typeof mistake === 'string').map((mistake) => mistake.trim()).filter(Boolean))
      .forEach((mistake) => {
      const key = JSON.stringify([weekday, mistake])
        weekdayMistakeGroups.set(key, [...(weekdayMistakeGroups.get(key) || []), trade])
      })
  })
  const weekdayMistakePerformance = [...weekdayMistakeGroups.entries()]
    .sort((first, second) => second[1].length - first[1].length || first[0].localeCompare(second[0]))
    .slice(0, 20)
    .map(([key, group]) => {
      const [weekday, mistake] = JSON.parse(key)
      const metrics = summarizeTradeGroup(group)
      return [weekday, mistake, metrics.tradeCount, metrics.closedTradeCount, metrics.netPnl]
    })

  return {
    available: true,
    ...overall,
    byWeekday,
    byMonth,
    weekdayMonthPerformance: [...weekdayMonthGroups.entries()].map(([key, group]) => {
      const [weekday, month] = key.split('|')
      const metrics = summarizeTradeGroup(group)
      return [
        weekday,
        month,
        metrics.tradeCount,
        metrics.closedTradeCount,
        metrics.wins,
        metrics.losses,
        metrics.breakevens,
        metrics.wins ? metrics.averageProfit * metrics.wins : 0,
        metrics.losses ? Math.abs(metrics.averageLoss * metrics.losses) : 0,
        metrics.netPnl,
      ]
    }),
    performanceBySetup: compactPerformanceGroups(setupGroups),
    setupGroupCount: setupGroups.length,
    setupGroupsOmitted: Math.max(0, setupGroups.length - 10),
    performanceByConfluence: compactPerformanceGroups(confluenceGroups),
    confluenceGroupCount: confluenceGroups.length,
    confluenceGroupsOmitted: Math.max(0, confluenceGroups.length - 10),
    performanceByMostImportantConfluence: compactPerformanceGroups(importantConfluenceGroups),
    importantConfluenceGroupCount: importantConfluenceGroups.length,
    importantConfluenceGroupsOmitted: Math.max(0, importantConfluenceGroups.length - 10),
    weekdayMistakePerformance,
    weekdayMistakeGroupsOmitted: Math.max(0, weekdayMistakeGroups.size - 20),
    unrecordedSetupTradeCount: trades.filter((trade) => {
      const setup = trade?.setupUsed ?? trade?.extra?.setupUsed
      return typeof setup !== 'string' || !setup.trim()
    }).length,
    unrecordedConfluenceTradeCount: trades.filter((trade) => {
      const confluences = trade?.confluencesObserved ?? trade?.extra?.confluencesObserved
      return !Array.isArray(confluences) || !confluences.some((value) => typeof value === 'string' && value.trim())
    }).length,
    unrecordedImportantConfluenceTradeCount: trades.filter((trade) => {
      const confluence = trade?.mostImportantConfluence ?? trade?.extra?.mostImportantConfluence
      return typeof confluence !== 'string' || !confluence.trim()
    }).length,
    unrecordedWeekdayTradeCount: trades.filter((trade) =>
      !validTradeSelection(trade, 'tradingWeekday', TRADE_WEEKDAYS)).length,
    unrecordedMonthTradeCount: trades.filter((trade) =>
      !validTradeSelection(trade, 'tradingMonth', TRADE_MONTHS)).length,
  }
}

export function createSeparatedAIContext(clientContext, authenticatedWorkspaceContext) {
  const client = isRecord(clientContext) ? clientContext : {}
  const rawAuthenticated = isRecord(authenticatedWorkspaceContext)
    ? authenticatedWorkspaceContext
    : {
      source: 'Authenticated database records unavailable',
      available: false,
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
      summary: summarizeAuthenticatedTrades(null),
      accounts: null,
      recentTrades: null,
      journalEntries: null,
      notes: null,
      playbooks: null,
      backtestSnapshots: null,
      riskCalculations: null,
    }
  const authenticated = Object.fromEntries(
    Object.entries(rawAuthenticated).filter(([key]) => key !== 'ownershipVerifiedForUserId'),
  )
  const unverifiedCurrentPageData = {
    today: client.today ?? null,
    allTime: isRecord(client.allTime) ? client.allTime : null,
    last30Days: isRecord(client.last30Days) ? client.last30Days : null,
    last7Days: isRecord(client.last7Days) ? client.last7Days : null,
    bySymbol: isRecord(client.bySymbol) ? client.bySymbol : null,
    bySession: isRecord(client.bySession) ? client.bySession : null,
    byTag: isRecord(client.byTag) ? client.byTag : null,
    recentTrades: Array.isArray(client.recentTrades) ? client.recentTrades.slice(0, 20) : null,
    journalEntries: Array.isArray(client.journalEntries) ? client.journalEntries.slice(0, 14) : null,
    progressTracker: isRecord(client.progressTracker) ? client.progressTracker : null,
    notebook: Array.isArray(client.notebook) ? client.notebook.slice(0, 20) : null,
    playbooks: Array.isArray(client.playbooks) ? client.playbooks.slice(0, 20) : null,
    riskCalculations: Array.isArray(client.riskCalculations) ? client.riskCalculations.slice(0, 20) : null,
    ...(isRecord(client.payoutTotalsSummary) ? {
      payoutTotalsSummary: {
        count: Number(client.payoutTotalsSummary.count) || 0,
        totalsByCurrency: Array.isArray(client.payoutTotalsSummary.totalsByCurrency)
          ? client.payoutTotalsSummary.totalsByCurrency.slice(0, 12).map((item) => ({
            currency: typeof item?.currency === 'string' ? item.currency.slice(0, 16) : 'USD',
            count: Number(item?.count) || 0,
            total: Number(item?.total) || 0,
          }))
          : [],
      },
    } : {}),
  }
  return {
    authenticatedDatabaseRecords: {
      ...authenticated,
      sourceLabel: 'SERVER-CONTROLLED AUTHENTICATED DATABASE RECORDS',
    },
    currentPageContext: isRecord(client.pageContext)
      ? {
        sourceLabel: 'UNVERIFIED CLIENT-PROVIDED CURRENT PAGE ROUTING',
        route: typeof client.pageContext.route === 'string' ? client.pageContext.route : null,
        section: typeof client.pageContext.section === 'string' ? client.pageContext.section : null,
      }
      : null,
    localSimulatedBacktestingContext: isRecord(client.backtestingLocalReplay)
      ? {
        ...client.backtestingLocalReplay,
        sourceLabel: 'UNVERIFIED LOCAL SIMULATED BACKTESTING CONTEXT',
        authority: 'Separate from real journal trades and not authoritative journal performance.',
      }
      : null,
    currentPageData: {
      ...unverifiedCurrentPageData,
      sourceLabel: 'UNVERIFIED CLIENT-PROVIDED CURRENT PAGE CONTEXT',
      authority: 'Not authoritative evidence for real journal performance.',
    },
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const IDENTITY_KEYS = new Set([
  'ownershipverifiedforuserid',
  'userid',
  'user_id',
  'authenticateduserid',
  'authuserid',
])

const PRIORITY_KEYS = [
  'sourceLabel',
  'authority',
  'available',
  'unavailableDatasets',
  'dataAvailability',
  'summary',
  'datasetPolicy',
  'source',
  'authenticatedDatabaseRecords',
  'byWeekday',
  'byMonth',
  'weekdayMonthPerformance',
  'performanceBySetup',
  'performanceByConfluence',
  'performanceByMostImportantConfluence',
  'weekdayMistakePerformance',
  'setupGroupCount',
  'setupGroupsOmitted',
  'confluenceGroupCount',
  'confluenceGroupsOmitted',
  'importantConfluenceGroupCount',
  'importantConfluenceGroupsOmitted',
  'weekdayMistakeGroupsOmitted',
  'unrecordedSetupTradeCount',
  'unrecordedConfluenceTradeCount',
  'unrecordedImportantConfluenceTradeCount',
  'unrecordedWeekdayTradeCount',
  'unrecordedMonthTradeCount',
  'currentPageContext',
  'localSimulatedBacktestingContext',
  'currentPageData',
  'contextLimited',
]

function sanitizeContext(value, limits, state, depth = 0, parentKey = '') {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'string') {
    if (value.length <= limits.text) return value
    state.limited = true
    return `${value.slice(0, limits.text)}...[truncated]`
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    state.limited = true
    return null
  }
  if (typeof value !== 'object') {
    state.limited = true
    return null
  }
  if (depth >= limits.depth) {
    state.limited = true
    return '[Nested context omitted]'
  }
  if (Array.isArray(value)) {
    const itemLimit = parentKey === 'unavailableDatasets'
      ? Math.min(value.length, 20)
      : parentKey === 'byWeekday'
        ? Math.min(value.length, TRADE_WEEKDAYS.length)
        : parentKey === 'byMonth'
          ? Math.min(value.length, TRADE_MONTHS.length)
          : parentKey === 'weekdayMonthPerformance'
            ? Math.min(value.length, 84)
            : parentKey === 'performanceBySetup' || parentKey === 'performanceByConfluence' || parentKey === 'performanceByMostImportantConfluence'
              ? Math.min(value.length, 10)
              : parentKey === 'weekdayMistakePerformance'
                ? Math.min(value.length, 20)
            : limits.array
    if (value.length > itemLimit) state.limited = true
    return value.slice(0, itemLimit).map((item) => sanitizeContext(item, limits, state, depth + 1))
  }

  const entries = Object.entries(value)
    .filter(([key]) => !IDENTITY_KEYS.has(key.toLowerCase()))
  const priority = new Map(PRIORITY_KEYS.map((key, index) => [key, index]))
  entries.sort(([first], [second]) =>
    (priority.get(first) ?? Number.MAX_SAFE_INTEGER) - (priority.get(second) ?? Number.MAX_SAFE_INTEGER))
  const entryLimit = parentKey === 'dataAvailability'
    ? Math.min(entries.length, 20)
    : parentKey === 'summary'
      ? Math.min(entries.length, 40)
      : limits.keys
  if (entries.length > entryLimit) state.limited = true

  const output = {}
  entries.slice(0, entryLimit).forEach(([key, child]) => {
    const boundedKey = key.slice(0, 64)
    if (boundedKey !== key) state.limited = true
    output[boundedKey] = sanitizeContext(child, limits, state, depth + 1, key)
  })
  return output
}

function minimalContext(context) {
  const authenticated = isRecord(context.authenticatedDatabaseRecords)
    ? context.authenticatedDatabaseRecords
    : {}
  const currentPage = isRecord(context.currentPageContext) ? context.currentPageContext : {}
  const localReplay = isRecord(context.localSimulatedBacktestingContext)
    ? context.localSimulatedBacktestingContext
    : null
  const pageData = isRecord(context.currentPageData) ? context.currentPageData : {}
  const replayFields = [
    'replayActive',
    'visibleCandleCount',
    'latestCandleTime',
    'simulatedTradeCount',
    'openTrades',
    'closedTrades',
    'wins',
    'losses',
    'winRate',
    'realizedPnl',
    'profitFactor',
    'account',
    'performanceSummary',
  ]

  return {
    authenticatedDatabaseRecords: {
      sourceLabel: authenticated.sourceLabel,
      source: authenticated.source,
      available: authenticated.available,
      unavailableDatasets: authenticated.unavailableDatasets,
      dataAvailability: authenticated.dataAvailability,
      datasetPolicy: authenticated.datasetPolicy,
      summary: authenticated.summary,
    },
    currentPageContext: {
      sourceLabel: currentPage.sourceLabel,
      route: currentPage.route,
      section: currentPage.section,
      period: currentPage.period,
    },
    localSimulatedBacktestingContext: localReplay
      ? {
        ...Object.fromEntries(replayFields
          .filter((key) => key in localReplay)
          .map((key) => [key, localReplay[key]])),
        sourceLabel: localReplay.sourceLabel,
        authority: localReplay.authority,
      }
      : null,
    currentPageData: {
      sourceLabel: pageData.sourceLabel,
      authority: pageData.authority,
      today: pageData.today,
      allTime: pageData.allTime,
      last30Days: pageData.last30Days,
      last7Days: pageData.last7Days,
    },
    contextLimited: true,
  }
}

export function serializeAIContext(value, maximumLength = 8000) {
  const limits = [
    { text: 500, array: 12, keys: 24, depth: 7 },
    { text: 300, array: 8, keys: 16, depth: 6 },
    { text: 180, array: 5, keys: 12, depth: 5 },
    { text: 100, array: 3, keys: 8, depth: 4 },
    { text: 60, array: 2, keys: 6, depth: 3 },
  ]

  for (const profile of limits) {
    const state = { limited: false }
    const sanitized = sanitizeContext(value, profile, state)
    const output = isRecord(sanitized) ? sanitized : { value: sanitized }
    output.contextLimited = state.limited
    const serialized = JSON.stringify(output)
    if (serialized.length <= maximumLength) return serialized
  }

  const state = { limited: true }
  const fallback = sanitizeContext(
    minimalContext(isRecord(value) ? value : {}),
    { ...limits[limits.length - 1], array: 4, keys: 12, depth: 4 },
    state,
  )
  const serializedFallback = JSON.stringify(fallback)
  if (serializedFallback.length <= maximumLength) return serializedFallback

  const unavailable = JSON.stringify({
    authenticatedDatabaseRecords: {
      sourceLabel: 'SERVER-CONTROLLED AUTHENTICATED DATABASE RECORDS',
      unavailableDatasets: ['Context omitted due to size limit'],
      dataAvailability: { context: 'unavailable' },
      summary: { available: false, tradeCount: null, closedTradeCount: null, netPnl: null },
    },
    currentPageContext: { sourceLabel: 'UNVERIFIED CLIENT-PROVIDED CURRENT PAGE ROUTING' },
    localSimulatedBacktestingContext: null,
    currentPageData: { sourceLabel: 'UNVERIFIED CLIENT-PROVIDED CURRENT PAGE CONTEXT' },
    contextLimited: true,
  })
  if (unavailable.length > maximumLength) {
    throw new RangeError('Context size limit is too small to preserve source and availability labels.')
  }
  return unavailable
}
