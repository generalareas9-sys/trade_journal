import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Papa from 'papaparse'
import { CandlestickSeries, ColorType, createChart, createSeriesMarkers, CrosshairMode, LineStyle } from 'lightweight-charts'
import { FileUp, Maximize2, Pause, Play, RotateCcw, Search, SkipBack, SkipForward } from 'lucide-react'
import {
  Brush,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  calculateAccountSnapshot,
  calculateFloatingPnl,
  calculatePerformanceAnalytics,
  calculatePositionSizing,
  calculateRiskBudget,
  calculateTradeStatistics,
  deriveTradeOutcome,
  evaluateRiskLimits,
  findTradeEntryIndex,
  validateHistoricalCandleRows,
} from './backtest-engine'
import {
  clearBacktestingContext,
  publishBacktestingContext,
} from './backtesting-context'
import './backtest-chart.css'

const REPLAY_INTERVAL_MS = 1000
const REPLAY_BAR_SPACING = 8
const REPLAY_RIGHT_PADDING = 8
const EMPTY_CANDLES = []
const TIMEFRAMES = [
  { label: '1m', seconds: 60 },
  { label: '5m', seconds: 5 * 60 },
  { label: '15m', seconds: 15 * 60 },
  { label: '1H', seconds: 60 * 60 },
  { label: '4H', seconds: 4 * 60 * 60 },
  { label: '1D', seconds: 24 * 60 * 60 },
]
const RISK_LIMITS_DEFAULTS = {
  maxRiskPerTrade: { enabled: false, value: '' },
  maxDailyLoss: { enabled: false, value: '' },
  maxOpenTrades: { enabled: false, value: '' },
  maxDailyTrades: { enabled: false, value: '' },
  maxDailyDrawdown: { enabled: false, value: '' },
}
const RISK_LIMITS_FIELDS = [
  { key: 'maxRiskPerTrade', label: 'Maximum risk per trade', unit: 'money' },
  { key: 'maxDailyLoss', label: 'Maximum daily loss', unit: 'money' },
  { key: 'maxOpenTrades', label: 'Maximum simultaneous open trades', unit: 'count' },
  { key: 'maxDailyTrades', label: 'Maximum daily trades', unit: 'count' },
  { key: 'maxDailyDrawdown', label: 'Maximum daily drawdown', unit: 'money' },
]
const DEFAULT_ACCOUNT_SETTINGS = {
  startingBalance: '10000',
  currency: 'USD',
  riskPercent: '1',
  defaultRiskAmount: '100',
  riskBasis: 'percentage',
  instrumentSpec: { tickSize: '', tickValue: '', contractUnits: '' },
}
const DEFAULT_EXECUTION_COSTS = { spread: '0', commissionPerLot: '0', slippage: '0' }
const DEFAULT_ANALYTICS_FILTERS = {
  symbol: 'all',
  strategy: 'all',
  side: 'all',
  session: 'all',
  status: 'all',
  dateFrom: '',
  dateTo: '',
}
const DEFAULT_CUSTOM_SESSION = { start: '22:00', end: '02:00' }
const WORKSPACE_PANELS = [
  { id: 'backtest-panel-chart', label: 'Chart' },
  { id: 'backtest-panel-trade-setup', label: 'Trade setup' },
  { id: 'backtest-panel-open-trades', label: 'Open positions' },
  { id: 'backtest-panel-trade-history', label: 'Trade history' },
  { id: 'backtest-panel-account', label: 'Account & risk' },
  { id: 'backtest-panel-analytics', label: 'Analytics' },
  { id: 'backtest-panel-executions', label: 'Execution history' },
]

function parsePrice(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}

function getMedianInterval(candles) {
  const intervals = candles.slice(1)
    .map((candle, index) => candle.time - candles[index].time)
    .filter((seconds) => seconds > 0)
    .sort((a, b) => a - b)
  if (!intervals.length) return null
  const middle = Math.floor(intervals.length / 2)
  return intervals.length % 2
    ? intervals[middle]
    : (intervals[middle - 1] + intervals[middle]) / 2
}

function aggregateCandles(candles, timeframe) {
  const buckets = new Map()
  candles.forEach((candle) => {
    const bucketTime = Math.floor(candle.time / timeframe.seconds) * timeframe.seconds
    const current = buckets.get(bucketTime)
    if (!current) {
      buckets.set(bucketTime, { ...candle, time: bucketTime })
      return
    }
    current.high = Math.max(current.high, candle.high)
    current.low = Math.min(current.low, candle.low)
    current.close = candle.close
  })
  return [...buckets.values()]
}

function prepareTimeframe(candles, timeframe) {
  if (candles.length < 2) return { candles, notice: '', resampled: false }

  const sourceInterval = getMedianInterval(candles)
  if (!sourceInterval) return { candles, notice: '', resampled: false }

  if (timeframe.seconds < sourceInterval * 0.9) {
    return {
      candles,
      notice: `Uploaded candles are coarser than ${timeframe.label}. Showing the uploaded data unchanged; no finer data is available.`,
      resampled: false,
    }
  }

  if (timeframe.seconds <= sourceInterval * 1.1) {
    return { candles, notice: '', resampled: false }
  }

  return {
    candles: aggregateCandles(candles, timeframe),
    notice: `Resampled from uploaded candles to ${timeframe.label}.`,
    resampled: true,
  }
}

function formatLocalDateTime(timestamp) {
  const date = new Date(timestamp * 1000)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function findCandleIndexAtOrBefore(candles, dateTime) {
  if (!candles.length) return -1
  const requestedTime = new Date(dateTime).getTime()
  if (!Number.isFinite(requestedTime)) return 0
  const requestedSeconds = Math.floor(requestedTime / 1000)
  let low = 0
  let high = candles.length - 1
  let result = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (candles[middle].time <= requestedSeconds) {
      result = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return result
}

function setReplayViewport(chart, cursor) {
  const timeScale = chart.timeScale()
  timeScale.applyOptions({ barSpacing: REPLAY_BAR_SPACING, rightOffset: 0 })
  const visibleBars = Math.max(24, Math.floor((timeScale.width() || 600) / REPLAY_BAR_SPACING))
  const rightPadding = Math.min(REPLAY_RIGHT_PADDING, Math.max(3, Math.floor(visibleBars * 0.12)))
  timeScale.setVisibleLogicalRange({
    from: cursor - visibleBars + rightPadding,
    to: cursor + rightPadding,
  })
}

function formatCsvErrors(errors) {
  return errors.slice(0, 3).map((error) => {
    const row = Number.isInteger(error.row) ? `Row ${error.row + 2}: ` : ''
    return `${row}${error.message}`
  }).join(' ') + (errors.length > 3 ? ` And ${errors.length - 3} more CSV parsing error(s).` : '')
}

function readCandles(file) {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (header) => header.replace(/^\uFEFF/, '').trim().toLowerCase(),
      complete: (result) => {
        if (result.errors.length) {
          reject(new Error(formatCsvErrors(result.errors)))
          return
        }

        const fields = result.meta.fields || []
        const timeField = ['datetime', 'timestamp', 'date', 'time'].find((field) => fields.includes(field)) || null
        const missing = [
          ...(!timeField ? ['datetime, timestamp, date, or time'] : []),
          ...['open', 'high', 'low', 'close'].filter((field) => !fields.includes(field)),
        ]
        if (missing.length) {
          reject(new Error(`Missing required CSV column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`))
          return
        }

        const validation = validateHistoricalCandleRows(result.data, timeField)
        if (!validation.valid) {
          reject(new Error(validation.error))
          return
        }

        resolve(validation.candles)
      },
      error: (error) => reject(new Error(`Could not read this CSV file: ${error.message}`)),
    })
  })
}

function chartColors(element) {
  const styles = getComputedStyle(element)
  const color = (name, fallback) => styles.getPropertyValue(name).trim() || fallback
  return {
    background: color('--card', '#ffffff'),
    text: color('--text-2', '#4b5563'),
    grid: color('--line', '#d9dde7'),
    up: color('--profit', '#16a34a'),
    down: color('--loss', '#dc2626'),
    entry: color('--purple', '#8b5cf6'),
    stop: color('--loss', '#dc2626'),
    target: color('--profit', '#16a34a'),
  }
}

function parseTradePrice(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const price = Number(text)
  return Number.isFinite(price) ? price : null
}

function getTradeSetup(side, entryValue, stopValue, targetValue) {
  const entry = parseTradePrice(entryValue)
  const stop = parseTradePrice(stopValue)
  const target = parseTradePrice(targetValue)
  if (entry === null || stop === null || target === null) {
    return { valid: false, error: 'Enter Entry, Stop Loss, and Take Profit prices.', risk: null, reward: null, rr: null }
  }
  if ([entry, stop, target].some((price) => price <= 0)) {
    return { valid: false, error: 'Entry, Stop Loss, and Take Profit prices must be greater than zero.', risk: null, reward: null, rr: null }
  }

  const risk = Math.abs(entry - stop)
  const reward = Math.abs(target - entry)
  if (!Number.isFinite(risk) || !Number.isFinite(reward)) {
    return { valid: false, error: 'These prices produce an invalid risk or reward amount.', risk: null, reward: null, rr: null }
  }
  if (risk === 0) {
    return { valid: false, error: 'Stop Loss must differ from Entry.', risk, reward, rr: null }
  }
  if (reward === 0) {
    return { valid: false, error: 'Take Profit must differ from Entry.', risk, reward, rr: null }
  }

  const validDirection = side === 'buy'
    ? stop < entry && target > entry
    : stop > entry && target < entry
  if (!validDirection) {
    return {
      valid: false,
      error: side === 'buy'
        ? 'For a Buy, Stop Loss must be below Entry and Take Profit above it.'
        : 'For a Sell, Stop Loss must be above Entry and Take Profit below it.',
      risk,
      reward,
      rr: null,
    }
  }

  const rr = reward / risk
  if (!Number.isFinite(rr)) {
    return { valid: false, error: 'These prices produce an invalid risk-to-reward ratio.', risk, reward, rr: null }
  }
  return { valid: true, error: '', risk, reward, rr }
}

function validateTakeProfitTargets(side, entryValue, targets) {
  const entry = parseTradePrice(entryValue)
  if (entry === null || !targets.length) return { valid: false, error: 'Add at least one valid Take Profit target.', targets: [] }
  const parsedTargets = targets.map((target, index) => ({
    price: parseTradePrice(target.price),
    closePercent: Number(target.closePercent),
    index,
  }))
  if (parsedTargets.some((target) => target.price === null
    || !Number.isFinite(target.closePercent) || target.closePercent <= 0 || target.closePercent > 100)) {
    return { valid: false, error: 'Every target needs a valid price and a close percentage greater than 0 and no more than 100.', targets: [] }
  }
  if (parsedTargets.some((target) => (side === 'buy' ? target.price <= entry : target.price >= entry))) {
    return {
      valid: false,
      error: side === 'buy' ? 'Buy targets must be above Entry.' : 'Sell targets must be below Entry.',
      targets: [],
    }
  }
  if (new Set(parsedTargets.map((target) => target.price)).size !== parsedTargets.length) {
    return { valid: false, error: 'Take Profit target prices must be unique.', targets: [] }
  }
  const targetsInOrder = parsedTargets.every((target, index) => {
    if (index === 0) return true
    return side === 'buy'
      ? parsedTargets[index - 1].price < target.price
      : parsedTargets[index - 1].price > target.price
  })
  if (!targetsInOrder) {
    return { valid: false, error: 'Order targets from nearest to farthest from Entry.', targets: [] }
  }
  if (parsedTargets.reduce((total, target) => total + target.closePercent, 0) > 100 + 1e-8) {
    return { valid: false, error: 'Target close percentages cannot exceed 100% of the original position.', targets: [] }
  }
  parsedTargets.sort((first, second) => side === 'buy'
    ? first.price - second.price
    : second.price - first.price)
  return { valid: true, error: '', targets: parsedTargets }
}

function validateExecutionCosts(costSettings) {
  return Object.values(costSettings).every((value) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0
  })
}

function validateProtectionSettings(settings) {
  const offset = Number(settings.breakEvenOffset)
  if (!Number.isFinite(offset)) return 'Break-even offset must be finite.'
  if (settings.breakEvenEnabled) {
    const trigger = Number(settings.breakEvenTriggerValue)
    if (!Number.isFinite(trigger) || trigger <= 0) {
      return 'Break-even trigger must be positive.'
    }
  }
  if (settings.trailingEnabled) {
    const activation = Number(settings.trailingActivationDistance)
    const distance = Number(settings.trailingDistance)
    if (!Number.isFinite(activation) || activation < 0 || !Number.isFinite(distance) || distance <= 0) {
      return 'Trailing activation must be non-negative and trailing distance must be positive.'
    }
  }
  return ''
}

function priceLineOptions(price, title, color, lineStyle) {
  return {
    price,
    title,
    color,
    lineWidth: 2,
    lineStyle,
    axisLabelVisible: true,
  }
}

function syncPriceLine(series, lines, key, price, title, color, lineStyle) {
  const currentLine = lines[key]
  if (!Number.isFinite(price)) {
    if (currentLine) series.removePriceLine(currentLine)
    lines[key] = null
    return
  }

  if (currentLine) {
    currentLine.applyOptions({ price })
  } else {
    lines[key] = series.createPriceLine(priceLineOptions(price, title, color, lineStyle))
  }
}

function removePriceLineSet(series, lines) {
  if (lines.targets) {
    lines.targets.forEach((line) => line && series.removePriceLine(line))
    lines.targets = []
    lines.target = null
  }
  const lineKeys = ['entry', 'stop', 'target']
  lineKeys.forEach((key) => {
    if (key !== 'target' && lines[key]) series.removePriceLine(lines[key])
    lines[key] = null
  })
}

function getStopLossLabel(trade) {
  if (trade.trailingActive) return 'Trailing SL'
  if (trade.breakEvenActivated) return 'Break-even SL'
  return 'Stop Loss'
}

function clearAllPriceLines(series, draftLines, tradeLines) {
  if (series) {
    removePriceLineSet(series, draftLines)
    tradeLines.forEach((lines) => removePriceLineSet(series, lines))
  }
  tradeLines.clear()
}

function createTradePriceLines(series, trade, colors) {
  const lines = {
    entry: series.createPriceLine(priceLineOptions(trade.entry, 'Entry', colors.entry, LineStyle.Solid)),
    stop: series.createPriceLine(priceLineOptions(trade.activeStopLoss ?? trade.stopLoss, getStopLossLabel(trade), colors.stop, LineStyle.Dashed)),
    target: null,
    targets: [],
  }
  syncTradeTargetLines(series, lines, trade.takeProfitTargets || [{ price: trade.takeProfit }], colors)
  return lines
}

function syncTradeTargetLines(series, lines, targets, colors) {
  const safeTargets = targets.length ? targets : []
  while (lines.targets.length > safeTargets.length) {
    series.removePriceLine(lines.targets.pop())
  }
  safeTargets.forEach((target, index) => {
    const price = Number(target.price)
    const title = `TP${index + 1}`
    if (lines.targets[index]) {
      lines.targets[index].applyOptions({ price, title, color: colors.target, lineVisible: true, axisLabelVisible: true })
    } else {
      lines.targets[index] = series.createPriceLine(priceLineOptions(price, title, colors.target, LineStyle.Dashed))
    }
  })
  lines.target = lines.targets[0] || null
}

function formatTradePrice(price) {
  return Number(price).toLocaleString(undefined, { maximumFractionDigits: 8 })
}

function formatCandleInspector(candle) {
  if (!candle) return 'Hover a candle for OHLC details.'
  return `${new Date(Number(candle.time) * 1000).toLocaleString()} · O ${formatTradePrice(candle.open)} · H ${formatTradePrice(candle.high)} · L ${formatTradePrice(candle.low)} · C ${formatTradePrice(candle.close)}`
}

function formatCurrency(value, currency) {
  if (!isSupportedCurrency(currency)) {
    return `${currency || 'Currency'} ${Number(value).toFixed(2)}`
  }
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    maximumFractionDigits: 2,
  }).format(value)
}

function isSupportedCurrency(currency) {
  if (!/^[A-Z]{3}$/.test(currency)) return false
  try {
    new Intl.NumberFormat(undefined, { style: 'currency', currency })
    return true
  } catch (error) {
    if (error instanceof RangeError) return false
    throw error
  }
}

function formatAccountAmount(value, currency) {
  if (value === null || value === undefined || value === '') return '—'
  return Number.isFinite(Number(value)) ? formatCurrency(Number(value), currency) : '—'
}

function formatSignedPnl(pnl, currency) {
  if (pnl === null || pnl === undefined || pnl === '' || !Number.isFinite(Number(pnl))) return '—'
  const value = Number(pnl)
  if (value > 0) return `+${formatCurrency(value, currency)}`
  if (value < 0) return `-${formatCurrency(Math.abs(value), currency)}`
  return formatCurrency(0, currency)
}

function formatAnalyticsRatio(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return value === Infinity ? '∞' : '—'
  }
  return Number(value).toFixed(2)
}

function formatAnalyticsPercent(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : `${Number(value).toFixed(1)}%`
}

function formatAnalyticsDuration(seconds) {
  if (!Number.isFinite(Number(seconds))) return '—'
  const minutes = Math.round(Number(seconds) / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = minutes / 60
  if (hours < 24) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`
  const days = hours / 24
  return `${days.toFixed(days < 10 ? 1 : 0)}d`
}

function formatAnalyticsDateTime(timestamp, timeZone) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(timestamp * 1000))
}

function downsampleCurve(points, field, limit = 500) {
  if (points.length <= limit) return points
  const indexes = new Set([0, points.length - 1])
  const bucketCount = Math.max(1, Math.floor((limit - 2) / 2))
  const bucketSize = (points.length - 2) / bucketCount
  for (let bucket = 0; bucket < bucketCount; bucket += 1) {
    const start = 1 + Math.floor(bucket * bucketSize)
    const end = Math.min(points.length - 1, 1 + Math.floor((bucket + 1) * bucketSize))
    let minimumIndex = start
    let maximumIndex = start
    for (let index = start + 1; index < end; index += 1) {
      if (points[index][field] < points[minimumIndex][field]) minimumIndex = index
      if (points[index][field] > points[maximumIndex][field]) maximumIndex = index
    }
    indexes.add(minimumIndex)
    indexes.add(maximumIndex)
  }
  return [...indexes]
    .sort((first, second) => first - second)
    .map((index) => points[index])
}

function AnalyticsTooltip({ active, payload, currency, timeZone }) {
  if (!active || !payload?.length) return null
  const point = payload[0].payload
  return <div className="backtest-analytics-tooltip">
    <strong>{formatAnalyticsDateTime(point.time, timeZone)}</strong>
    {payload.map((item) => <span key={item.dataKey}>
      <i style={{ backgroundColor: item.color }} />
      {item.name}: {item.dataKey === 'drawdownPercent'
        ? formatAnalyticsPercent(item.value)
        : formatCurrency(item.value, currency)}
    </span>)}
  </div>
}

function AnalyticsCurveCard({ title, description, points, field, currency, timeZone, color }) {
  const chartPoints = downsampleCurve(points, field).map((point) => ({
    ...point,
    displayTime: formatAnalyticsDateTime(point.time, timeZone),
  }))
  return <article className="backtest-analytics-chart-card">
    <div className="backtest-analytics-card-heading">
      <h5>{title}</h5>
      <span>{description}</span>
    </div>
    {chartPoints.length ? <div className="backtest-analytics-chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartPoints} margin={{ top: 8, right: 12, left: 3, bottom: 0 }}>
          <CartesianGrid stroke="var(--line)" strokeDasharray="3 5" vertical={false} />
          <XAxis dataKey="displayTime" tick={{ fill: 'var(--muted)', fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={32} />
          <YAxis
            tickFormatter={(value) => field === 'drawdownPercent' ? `${Number(value).toFixed(0)}%` : formatCurrency(value, currency)}
            tick={{ fill: 'var(--muted)', fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={75}
          />
          <Tooltip content={<AnalyticsTooltip currency={currency} timeZone={timeZone} />} />
          <Line
            type="linear"
            dataKey={field}
            name={title}
            stroke={color}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 3 }}
          />
          {chartPoints.length > 12 && <Brush dataKey="displayTime" height={16} travellerWidth={8} stroke="var(--purple)" />}
        </LineChart>
      </ResponsiveContainer>
    </div> : <div className="backtest-analytics-empty">Start replay to build this curve from revealed candles.</div>}
  </article>
}

function AnalyticsTable({ title, description, rows = [], columns, emptyMessage = 'No matching results.' }) {
  return <section className="backtest-analytics-table-card">
    <div className="backtest-analytics-card-heading">
      <h5>{title}</h5>
      {description && <span>{description}</span>}
    </div>
    {rows.length ? <div className="backtest-analytics-table-scroll">
      <table>
        <thead><tr>{columns.map((column) => <th key={column.label}>{column.label}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={row.key || row.label || row.name || index}>
          {columns.map((column) => <td key={column.label} className={column.className?.(row) || ''}>
            {column.render ? column.render(row) : row[column.field]}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div> : <div className="backtest-analytics-empty">{emptyMessage}</div>}
  </section>
}

function sortTradeRecords(trades, { search = '', status = 'all', side = 'all', sort = 'newest' } = {}) {
  const query = search.trim().toLowerCase()
  const filtered = trades.filter((trade) => {
    if (status !== 'all' && trade.status !== status) return false
    if (side !== 'all' && trade.side !== side) return false
    if (!query) return true
    return [
      trade.symbol,
      trade.strategy,
      trade.side,
      trade.status,
      trade.entry,
      trade.exitPrice,
    ].some((value) => String(value ?? '').toLowerCase().includes(query))
  })
  return filtered.sort((first, second) => {
    if (sort === 'oldest') return first.entryTime - second.entryTime
    if (sort === 'pnl-high') return (second.netPnl || 0) - (first.netPnl || 0)
    if (sort === 'pnl-low') return (first.netPnl || 0) - (second.netPnl || 0)
    if (sort === 'symbol') return String(first.symbol || '').localeCompare(String(second.symbol || ''))
    return second.entryTime - first.entryTime
  })
}

function getHistoryLabel(type) {
  return {
    ENTRY: 'Entry',
    EDIT: 'Levels edited',
    STOP_LOSS: 'Stop Loss reached',
    TAKE_PROFIT: 'Take Profit reached',
    MANUAL_CLOSE: 'Manually closed',
    CANCEL: 'Trade cancelled',
    PARTIAL_TAKE_PROFIT: 'Take Profit partial fill',
    BREAK_EVEN_AUTO: 'Automatic break-even',
    BREAK_EVEN_MANUAL: 'Manual break-even',
    TRAILING_STOP: 'Trailing Stop Loss adjusted',
  }[type] || type
}

export default function BacktestChart() {
  const workspaceRef = useRef(null)
  const chartContainerRef = useRef(null)
  const chartRef = useRef(null)
  const seriesRef = useRef(null)
  const replayMarkerRef = useRef(null)
  const crosshairInfoRef = useRef(null)
  const fileInputRef = useRef(null)
  const playbackTimerRef = useRef(null)
  const replayCursorRef = useRef(-1)
  const draftPriceLinesRef = useRef({ entry: null, stop: null, target: null })
  const simulatedTradeLinesRef = useRef(new Map())
  const visibleTradeOutcomesRef = useRef([])
  const replayContextRef = useRef(null)
  const editContextRef = useRef(null)
  const tradeEditCommitRef = useRef(null)
  const priceLineDragRef = useRef(null)
  const keyboardActionsRef = useRef(null)
  const [candles, setCandles] = useState([])
  const [timeframe, setTimeframe] = useState(TIMEFRAMES[0])
  const [filename, setFilename] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [replayStartTime, setReplayStartTime] = useState('')
  const [replayActive, setReplayActive] = useState(false)
  const [replaySessionId, setReplaySessionId] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [replayCursor, setReplayCursor] = useState(-1)
  const [playbackSpeed, setPlaybackSpeed] = useState(1)
  const [tradeSide, setTradeSide] = useState('buy')
  const [tradeSymbol, setTradeSymbol] = useState('')
  const [tradeStrategy, setTradeStrategy] = useState('')
  const [entryPrice, setEntryPrice] = useState('')
  const [stopLoss, setStopLoss] = useState('')
  const [takeProfit, setTakeProfit] = useState('')
  const [takeProfitClosePercent, setTakeProfitClosePercent] = useState('100')
  const [additionalTargets, setAdditionalTargets] = useState([])
  const [entryPriceEdited, setEntryPriceEdited] = useState(false)
  const [simulatedTrades, setSimulatedTrades] = useState([])
  const [editingTradeId, setEditingTradeId] = useState(null)
  const [editTradeValues, setEditTradeValues] = useState(null)
  const [accountSettings, setAccountSettings] = useState(DEFAULT_ACCOUNT_SETTINGS)
  const [riskLimits, setRiskLimits] = useState(RISK_LIMITS_DEFAULTS)
  const [positionSizingMode, setPositionSizingMode] = useState('auto')
  const [manualPositionSize, setManualPositionSize] = useState('1')
  const [executionCosts, setExecutionCosts] = useState(DEFAULT_EXECUTION_COSTS)
  const [breakEvenEnabled, setBreakEvenEnabled] = useState(false)
  const [breakEvenTriggerType, setBreakEvenTriggerType] = useState('r')
  const [breakEvenTriggerValue, setBreakEvenTriggerValue] = useState('1')
  const [breakEvenOffset, setBreakEvenOffset] = useState('0')
  const [trailingEnabled, setTrailingEnabled] = useState(false)
  const [trailingActivationDistance, setTrailingActivationDistance] = useState('0')
  const [trailingDistance, setTrailingDistance] = useState('')
  const [analyticsFilters, setAnalyticsFilters] = useState(DEFAULT_ANALYTICS_FILTERS)
  const [analyticsTimeZone, setAnalyticsTimeZone] = useState('UTC')
  const [customSession, setCustomSession] = useState(DEFAULT_CUSTOM_SESSION)
  const [activeWorkspacePanel, setActiveWorkspacePanel] = useState('backtest-panel-chart')
  const [openTradeSearch, setOpenTradeSearch] = useState('')
  const [openTradeSort, setOpenTradeSort] = useState('newest')
  const [historySearch, setHistorySearch] = useState('')
  const [historyStatus, setHistoryStatus] = useState('all')
  const [historySide, setHistorySide] = useState('all')
  const [historySort, setHistorySort] = useState('newest')
  const [executionSearch, setExecutionSearch] = useState('')
  const [executionType, setExecutionType] = useState('all')
  const [tradeFeedback, setTradeFeedback] = useState('')
  const latestVisibleCandleRef = useRef(null)

  const displayed = useMemo(() => prepareTimeframe(candles, timeframe), [candles, timeframe])
  const visibleCandles = useMemo(() => {
    if (!replayActive) return displayed.candles
    return displayed.candles.slice(0, Math.max(0, replayCursor + 1))
  }, [displayed.candles, replayActive, replayCursor])
  const latestVisibleCandle = replayActive && visibleCandles.length
    ? visibleCandles[visibleCandles.length - 1]
    : null
  latestVisibleCandleRef.current = latestVisibleCandle
  const visibleTradeOutcomes = useMemo(() => {
    if (!replayActive || !visibleCandles.length) return []
    return simulatedTrades.flatMap((trade) => {
      const entryIndex = findTradeEntryIndex(trade, visibleCandles, timeframe)
      return entryIndex < 0 ? [] : [deriveTradeOutcome(trade, visibleCandles, entryIndex, timeframe)]
    })
  }, [replayActive, simulatedTrades, timeframe, visibleCandles])
  const openTrades = useMemo(() => sortTradeRecords(
    visibleTradeOutcomes.filter((trade) => trade.status === 'OPEN'),
    { search: openTradeSearch, sort: openTradeSort },
  ), [openTradeSearch, openTradeSort, visibleTradeOutcomes])
  const tradeHistory = useMemo(() => sortTradeRecords(
    visibleTradeOutcomes.filter((trade) => trade.status !== 'OPEN'),
    { search: historySearch, status: historyStatus, side: historySide, sort: historySort },
  ), [historySearch, historySide, historySort, historyStatus, visibleTradeOutcomes])
  const executionHistory = useMemo(() => visibleTradeOutcomes
    .flatMap((trade) => (trade.history || []).map((event) => ({
      ...event,
      tradeId: trade.id,
      symbol: trade.symbol || 'Unspecified',
      strategy: trade.strategy || 'Unspecified',
      side: trade.side,
    })))
    .filter((event) => {
      if (executionType !== 'all' && event.type !== executionType) return false
      const query = executionSearch.trim().toLowerCase()
      return !query || [event.symbol, event.strategy, event.side, event.type, event.price]
        .some((value) => String(value ?? '').toLowerCase().includes(query))
    })
    .sort((first, second) => first.time - second.time),
  [executionSearch, executionType, visibleTradeOutcomes])
  const tradeStatistics = useMemo(
    () => calculateTradeStatistics(visibleTradeOutcomes),
    [visibleTradeOutcomes],
  )
  const accountCandles = replayActive ? visibleCandles : EMPTY_CANDLES
  const accountSnapshot = useMemo(
    () => calculateAccountSnapshot(accountCandles, visibleTradeOutcomes, accountSettings.startingBalance, { includeEquityCurve: true }),
    [accountCandles, accountSettings.startingBalance, visibleTradeOutcomes],
  )
  const performanceAnalytics = useMemo(() => calculatePerformanceAnalytics({
    trades: visibleTradeOutcomes,
    visibleCandles: accountCandles,
    startingBalance: accountSettings.startingBalance,
    filters: analyticsFilters,
    timeZone: analyticsTimeZone,
    customSession,
    accountSnapshot,
  }), [
    accountSnapshot,
    accountCandles,
    accountSettings.startingBalance,
    analyticsFilters,
    analyticsTimeZone,
    customSession,
    visibleTradeOutcomes,
  ])
  useEffect(() => {
    if (!replayActive) {
      clearBacktestingContext()
      return undefined
    }
    publishBacktestingContext({
      replayActive: true,
      visibleCandleCount: visibleCandles.length,
      latestCandleTime: latestVisibleCandle?.time ?? null,
      simulatedTradeCount: visibleTradeOutcomes.length,
      openTrades: tradeStatistics.open,
      closedTrades: tradeStatistics.closed,
      wins: tradeStatistics.wins,
      losses: tradeStatistics.losses,
      winRate: tradeStatistics.winRate,
      realizedPnl: tradeStatistics.realizedPnl,
      profitFactor: tradeStatistics.profitFactor,
      account: {
        startingBalance: accountSnapshot.startingBalance,
        currentBalance: accountSnapshot.currentBalance,
        currentEquity: accountSnapshot.currentEquity,
        realizedPnl: accountSnapshot.realizedPnl,
        floatingPnl: accountSnapshot.floatingPnl,
        openRisk: accountSnapshot.totalOpenRisk,
        drawdown: accountSnapshot.currentDrawdown,
        maxDrawdown: accountSnapshot.maxDrawdown,
      },
      performanceSummary: performanceAnalytics.summary,
    })
    return undefined
  }, [
    replayActive,
    replaySessionId,
    visibleCandles.length,
    latestVisibleCandle?.time,
    visibleTradeOutcomes.length,
    tradeStatistics,
    accountSnapshot,
    performanceAnalytics.summary,
  ])
  useEffect(() => () => clearBacktestingContext(), [])
  const riskBudget = calculateRiskBudget({
    balance: accountSnapshot.currentBalance,
    riskPercent: accountSettings.riskPercent,
    defaultRiskAmount: accountSettings.defaultRiskAmount,
    basis: accountSettings.riskBasis,
  })
  const tradeSetup = getTradeSetup(tradeSide, entryPrice, stopLoss, takeProfit)
  const targetRows = [
    { id: 'target-1', price: takeProfit, closePercent: takeProfitClosePercent },
    ...additionalTargets,
  ]
  const targetSetup = validateTakeProfitTargets(tradeSide, entryPrice, targetRows)
  const protectionSettings = {
    breakEvenEnabled,
    breakEvenTriggerType,
    breakEvenTriggerValue,
    breakEvenOffset,
    trailingEnabled,
    trailingActivationDistance,
    trailingDistance,
  }
  const protectionError = validateProtectionSettings(protectionSettings)
  const executionCostsValid = validateExecutionCosts(executionCosts)
  const positionSizing = calculatePositionSizing({
    side: tradeSide,
    entry: entryPrice,
    stopLoss,
    riskBudget: riskBudget.amount,
    mode: positionSizingMode,
    manualSize: manualPositionSize,
    instrumentSpec: accountSettings.instrumentSpec,
  })
  const currentDayKey = latestVisibleCandle ? formatLocalDateTime(latestVisibleCandle.time).slice(0, 10) : null
  const dailyTradeCount = currentDayKey
    ? visibleTradeOutcomes.filter((trade) => formatLocalDateTime(trade.entryTime).slice(0, 10) === currentDayKey).length
    : 0
  const riskLimitViolations = evaluateRiskLimits({
    limits: riskLimits,
    riskAmount: positionSizing.valid ? positionSizing.riskAmount : 0,
    account: accountSnapshot,
    openTrades: accountSnapshot.openTrades,
    dailyTrades: dailyTradeCount,
  })
  const configuredRiskLimits = RISK_LIMITS_FIELDS.flatMap(({ key, label, unit }) => {
    const limit = riskLimits[key]
    const maximum = Number(limit.value)
    if (!limit.enabled || !Number.isFinite(maximum) || maximum <= 0) return []
    const current = {
      maxRiskPerTrade: positionSizing.valid ? positionSizing.riskAmount : 0,
      maxDailyLoss: Math.max(0, -accountSnapshot.dailyPnl) + accountSnapshot.totalOpenRisk,
      maxOpenTrades: accountSnapshot.openTrades,
      maxDailyTrades: dailyTradeCount,
      maxDailyDrawdown: accountSnapshot.currentDailyDrawdown,
    }[key]
    const utilization = current / maximum
    return [{ key, label, unit, current, maximum, utilization }]
  })
  const accountCurrencyValid = isSupportedCurrency(accountSettings.currency)
  const canPlaceTrade = Boolean(
    replayActive
    && !isPlaying
    && latestVisibleCandle
    && tradeSetup.valid
    && targetSetup.valid
    && executionCostsValid
    && !protectionError
    && accountSnapshot.valid
    && (positionSizingMode === 'manual' || riskBudget.valid)
    && positionSizing.valid
    && accountCurrencyValid
    && riskLimitViolations.length === 0,
  )
  visibleTradeOutcomesRef.current = visibleTradeOutcomes
  replayContextRef.current = { replayActive, isPlaying, replayCursor, timeframe, latestVisibleCandle }
  editContextRef.current = { editingTradeId, editTradeValues }

  const updateReplayCursor = useCallback((nextCursor) => {
    replayCursorRef.current = nextCursor
    setReplayCursor(nextCursor)
    setEditingTradeId(null)
    setEditTradeValues(null)
  }, [])

  const clearPlaybackTimer = useCallback(() => {
    if (playbackTimerRef.current !== null) {
      window.clearInterval(playbackTimerRef.current)
      playbackTimerRef.current = null
    }
  }, [])

  function clearTradeLines() {
    clearAllPriceLines(seriesRef.current, draftPriceLinesRef.current, simulatedTradeLinesRef.current)
  }

  function updateAccountSetting(field, value) {
    setAccountSettings((current) => ({ ...current, [field]: value }))
  }

  function updateInstrumentSetting(field, value) {
    setAccountSettings((current) => ({
      ...current,
      instrumentSpec: { ...current.instrumentSpec, [field]: value },
    }))
  }

  function updateExecutionCost(field, value) {
    setExecutionCosts((current) => ({ ...current, [field]: value }))
  }

  function addTakeProfitTarget() {
    const targetCount = additionalTargets.length + 2
    const closePercent = String(100 / targetCount)
    setTakeProfitClosePercent(closePercent)
    setAdditionalTargets((current) => [
      ...current.map((target) => ({ ...target, closePercent })),
      { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, price: '', closePercent },
    ])
  }

  function updateAdditionalTarget(id, field, value) {
    setAdditionalTargets((current) => current.map((target) => target.id === id
      ? { ...target, [field]: value }
      : target))
  }

  function removeTakeProfitTarget(id) {
    const nextTargets = additionalTargets.filter((target) => target.id !== id)
    const closePercent = String(100 / (nextTargets.length + 1))
    setTakeProfitClosePercent(closePercent)
    setAdditionalTargets(nextTargets.map((target) => ({ ...target, closePercent })))
  }

  function resetTargetSetup() {
    setTakeProfitClosePercent('100')
    setAdditionalTargets([])
  }

  function updateRiskLimit(key, field, value) {
    setRiskLimits((current) => ({
      ...current,
      [key]: { ...current[key], [field]: value },
    }))
  }

  function createReplayAction(type, values = {}) {
    if (!replayActive || isPlaying || !latestVisibleCandle || replayCursor < 0) return null
    return {
      type,
      time: latestVisibleCandle.time,
      cursorIndex: replayCursor,
      timeframe: timeframe.label,
      ...values,
    }
  }

  function commitTradeEdit(tradeId, values) {
    const trade = visibleTradeOutcomes.find((item) => item.id === tradeId)
    if (!trade || trade.status !== 'OPEN' || isPlaying) return false
    const setup = getTradeSetup(trade.side, values.entry, values.stopLoss, values.takeProfit)
    if (!setup.valid) return false
    const entry = parseTradePrice(values.entry)
    const stop = parseTradePrice(values.stopLoss)
    const target = parseTradePrice(values.takeProfit)
    const editedTargets = (trade.takeProfitTargets || [{ price: trade.takeProfit, closePercent: 100 }])
      .map((item, index) => ({
        price: index === 0 ? target : item.price,
        closePercent: item.closePercent,
      }))
    const targetValidation = validateTakeProfitTargets(trade.side, entry, editedTargets)
    if (!targetValidation.valid) return false
    const sizing = calculatePositionSizing({
      side: trade.side,
      entry,
      stopLoss: stop,
      riskBudget: trade.riskBudget,
      mode: trade.positionSizingMode || 'manual',
      manualSize: trade.manualPositionSize ?? trade.positionSize,
      instrumentSpec: trade.instrumentSpec,
    })
    if (!sizing.valid) return false
    const action = createReplayAction('EDIT', {
      entry,
      stopLoss: stop,
      takeProfit: target,
      takeProfitTargets: targetValidation.targets,
      risk: setup.risk,
      reward: setup.reward,
      rr: setup.rr,
      positionSize: sizing.positionSize,
      contractUnits: sizing.contractUnits,
      riskAmount: sizing.riskAmount,
    })
    if (!action) return false

    setSimulatedTrades((current) => current.map((item) => item.id === tradeId
      ? { ...item, actions: [...(item.actions || []), action] }
      : item))
    setEditingTradeId(null)
    setEditTradeValues(null)
    setTradeFeedback('Trade levels updated at the current replay position.')
    return true
  }
  tradeEditCommitRef.current = commitTradeEdit

  function beginTradeEdit(trade) {
    if (trade.status !== 'OPEN' || isPlaying) return
    if (editingTradeId && editingTradeId !== trade.id) {
      const previousTrade = visibleTradeOutcomes.find((item) => item.id === editingTradeId)
      const previousLines = simulatedTradeLinesRef.current.get(editingTradeId)
      if (previousTrade && previousLines) {
        previousLines.entry?.applyOptions({ price: previousTrade.entry })
        previousLines.stop?.applyOptions({ price: previousTrade.stopLoss })
        previousLines.target?.applyOptions({ price: previousTrade.takeProfit })
      }
    }
    setEditingTradeId(trade.id)
    setEditTradeValues({
      entry: String(trade.entry),
      stopLoss: String(trade.stopLoss),
      takeProfit: String(trade.takeProfit),
    })
  }

  function cancelTradeEdit() {
    const trade = visibleTradeOutcomes.find((item) => item.id === editingTradeId)
    const lines = simulatedTradeLinesRef.current.get(editingTradeId)
    if (trade && lines) {
      lines.entry?.applyOptions({ price: trade.entry })
      lines.stop?.applyOptions({ price: trade.stopLoss })
      lines.target?.applyOptions({ price: trade.takeProfit })
    }
    setEditingTradeId(null)
    setEditTradeValues(null)
  }

  function cancelTrade(tradeId) {
    const trade = visibleTradeOutcomes.find((item) => item.id === tradeId)
    if (!trade || trade.status !== 'OPEN' || trade.closedQuantity > 0 || isPlaying) return
    if (!window.confirm('Cancel this simulated trade at the current replay position?')) return
    const action = createReplayAction('CANCEL')
    if (!action) return
    setSimulatedTrades((current) => current.map((item) => item.id === tradeId
      ? { ...item, actions: [...(item.actions || []), action] }
      : item))
    cancelTradeEdit()
    setTradeFeedback('Simulated trade cancelled at the current replay position.')
  }

  function closeTradeManually(tradeId) {
    const trade = visibleTradeOutcomes.find((item) => item.id === tradeId)
    if (!trade || trade.status !== 'OPEN' || isPlaying || !latestVisibleCandle) return
    if (!window.confirm('Close this simulated position at the current candle close?')) return
    const action = createReplayAction('MANUAL_CLOSE', { price: latestVisibleCandle.close })
    if (!action) return
    setSimulatedTrades((current) => current.map((item) => item.id === tradeId
      ? { ...item, actions: [...(item.actions || []), action] }
      : item))
    cancelTradeEdit()
    setTradeFeedback('Simulated position closed at the visible candle close.')
  }

  function moveTradeToBreakEven(tradeId) {
    const trade = visibleTradeOutcomes.find((item) => item.id === tradeId)
    if (!trade || trade.status !== 'OPEN' || trade.breakEvenActivated || isPlaying) return
    if ((trade.actions || []).some((action) => action.type === 'MOVE_TO_BREAK_EVEN'
      && action.cursorIndex === replayCursor && action.timeframe === timeframe.label)) return
    const action = createReplayAction('MOVE_TO_BREAK_EVEN', {
      offset: trade.breakEvenSettings?.offset ?? 0,
    })
    if (!action) return
    setSimulatedTrades((current) => current.map((item) => item.id === tradeId
      ? { ...item, actions: [...(item.actions || []), action] }
      : item))
    setTradeFeedback('Stop Loss moved to break-even at the current replay position.')
  }

  function clearSimulatedTrades() {
    if (!simulatedTrades.length) return
    if (!window.confirm('Clear all simulated trades and their local execution history?')) return
    clearTradeLines()
    setSimulatedTrades([])
    cancelTradeEdit()
    setTradeFeedback('All simulated trades cleared.')
  }

  function navigateWorkspacePanel(panelId) {
    const panel = document.getElementById(panelId)
    if (!panel) return
    if (panel.tagName === 'DETAILS') panel.setAttribute('open', '')
    setActiveWorkspacePanel(panelId)
    panel.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  }

  useEffect(() => {
    const container = chartContainerRef.current
    if (!container) return undefined

    const colors = chartColors(container)
    const chart = createChart(container, {
      autoSize: true,
      height: 480,
      layout: {
        background: { type: ColorType.Solid, color: colors.background },
        textColor: colors.text,
        fontFamily: 'Inter, "DM Sans", sans-serif',
      },
      grid: {
        vertLines: { color: colors.grid },
        horzLines: { color: colors.grid },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false, barSpacing: REPLAY_BAR_SPACING },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
      localization: { timeFormatter: (time) => new Date(Number(time) * 1000).toLocaleString() },
    })
    const series = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
    })
    const replayMarker = createSeriesMarkers(series, [])
    chartRef.current = chart
    seriesRef.current = series
    replayMarkerRef.current = replayMarker
    const handleCrosshairMove = (param) => {
      const inspector = crosshairInfoRef.current
      if (!inspector) return
      const bar = param.seriesData.get(series)
      if (param.point && bar && 'open' in bar) {
        inspector.dataset.hovering = 'true'
        inspector.textContent = formatCandleInspector(bar)
      } else {
        inspector.dataset.hovering = 'false'
        inspector.textContent = formatCandleInspector(latestVisibleCandleRef.current)
      }
    }
    chart.subscribeCrosshairMove(handleCrosshairMove)

    const updateColors = () => {
      const next = chartColors(container)
      const updateTradeLineColors = (lines) => {
        lines.entry?.applyOptions({ color: next.entry })
        lines.stop?.applyOptions({ color: next.stop })
        if (lines.targets?.length) lines.targets.forEach((line) => line?.applyOptions({ color: next.target }))
        else lines.target?.applyOptions({ color: next.target })
      }
      chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: next.background },
          textColor: next.text,
        },
        grid: {
          vertLines: { color: next.grid },
          horzLines: { color: next.grid },
        },
        rightPriceScale: { borderColor: next.grid },
        timeScale: { borderColor: next.grid },
      })
      series.applyOptions({
        upColor: next.up,
        downColor: next.down,
        borderUpColor: next.up,
        borderDownColor: next.down,
        wickUpColor: next.up,
        wickDownColor: next.down,
      })
      if (latestVisibleCandleRef.current) {
        replayMarker.setMarkers([{
          time: latestVisibleCandleRef.current.time,
          position: 'aboveBar',
          shape: 'circle',
          color: next.entry,
          text: 'NOW',
          size: 1,
        }])
      }
      updateTradeLineColors(draftPriceLinesRef.current)
      simulatedTradeLinesRef.current.forEach(updateTradeLineColors)
    }
    const themeObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(updateColors)
    themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    const appShell = container.closest('.app-shell')
    if (appShell) themeObserver?.observe(appShell, { attributes: true, attributeFilter: ['class'] })

    function findNearestPriceLine(event) {
      const pane = chart.panes()[0]?.getHTMLElement()
      if (!pane || !pane.contains(event.target)) return null
      const paneBounds = pane.getBoundingClientRect()
      const pointerY = event.clientY - paneBounds.top
      let nearest = null
      visibleTradeOutcomesRef.current.forEach((trade) => {
        if (trade.status !== 'OPEN') return
        const lines = simulatedTradeLinesRef.current.get(trade.id)
        if (!lines) return
        const levels = [
          { key: 'entry', field: 'entry', fallback: trade.entry },
          { key: 'stop', field: 'stopLoss', fallback: trade.stopLoss },
          { key: 'target', field: 'takeProfit', fallback: trade.takeProfit },
        ]
        levels.forEach(({ key, field, fallback }) => {
          const price = lines[key]?.options().price ?? fallback
          const coordinate = series.priceToCoordinate(price)
          if (coordinate === null) return
          const distance = Math.abs(coordinate - pointerY)
          if (distance <= 12 && (!nearest || distance < nearest.distance)) {
            nearest = { trade, lines, key, field, distance }
          }
        })
      })
      return nearest
    }

    function restoreDraggedLevel(drag) {
      const line = drag.lines[drag.key]
      if (line) line.applyOptions({ price: drag.initialValues[drag.field] })
      setEditTradeValues({
        entry: String(drag.initialValues.entry),
        stopLoss: String(drag.initialValues.stopLoss),
        takeProfit: String(drag.initialValues.takeProfit),
      })
    }

    function releaseDrag(event, commit) {
      const drag = priceLineDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      priceLineDragRef.current = null
      container.classList.remove('is-dragging-level')
      if (container.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId)
      if (commit && drag.changed) {
        const saved = {
          entry: String(drag.values.entry),
          stopLoss: String(drag.values.stopLoss),
          takeProfit: String(drag.values.takeProfit),
        }
        if (!tradeEditCommitRef.current?.(drag.tradeId, saved)) restoreDraggedLevel(drag)
      } else {
        restoreDraggedLevel(drag)
      }
    }

    function handlePointerDown(event) {
      if (event.button !== 0 || event.isPrimary === false || priceLineDragRef.current) return
      const context = replayContextRef.current
      if (!context?.replayActive || context.isPlaying) return
      const nearest = findNearestPriceLine(event)
      if (!nearest) return

      const currentEditContext = editContextRef.current
      if (currentEditContext?.editingTradeId && currentEditContext.editingTradeId !== nearest.trade.id) {
        const previousTrade = visibleTradeOutcomesRef.current.find((item) => item.id === currentEditContext.editingTradeId)
        const previousLines = simulatedTradeLinesRef.current.get(currentEditContext.editingTradeId)
        if (previousTrade && previousLines) {
          previousLines.entry?.applyOptions({ price: previousTrade.entry })
          previousLines.stop?.applyOptions({ price: previousTrade.stopLoss })
          previousLines.target?.applyOptions({ price: previousTrade.takeProfit })
        }
      }
      const linePrice = (key, fallback) => nearest.lines[key]?.options().price ?? fallback
      const initialValues = {
        entry: linePrice('entry', nearest.trade.entry),
        stopLoss: linePrice('stop', nearest.trade.stopLoss),
        takeProfit: linePrice('target', nearest.trade.takeProfit),
      }
      priceLineDragRef.current = {
        pointerId: event.pointerId,
        tradeId: nearest.trade.id,
        side: nearest.trade.side,
        key: nearest.key,
        field: nearest.field,
        lines: nearest.lines,
        initialValues,
        values: { ...initialValues },
        changed: false,
      }
      setEditingTradeId(nearest.trade.id)
      setEditTradeValues({
        entry: String(initialValues.entry),
        stopLoss: String(initialValues.stopLoss),
        takeProfit: String(initialValues.takeProfit),
      })
      container.classList.add('is-dragging-level')
      container.setPointerCapture(event.pointerId)
      event.preventDefault()
      event.stopPropagation()
    }

    function handlePointerMove(event) {
      const drag = priceLineDragRef.current
      if (!drag) {
        container.style.cursor = findNearestPriceLine(event) ? 'ns-resize' : ''
        return
      }
      if (drag.pointerId !== event.pointerId) return
      event.preventDefault()
      event.stopPropagation()
      const pane = chart.panes()[0]?.getHTMLElement()
      if (!pane) return
      const paneBounds = pane.getBoundingClientRect()
      const price = series.coordinateToPrice(event.clientY - paneBounds.top)
      if (price === null || !Number.isFinite(price)) return
      const nextValues = { ...drag.values, [drag.field]: price }
      if (!getTradeSetup(drag.side, nextValues.entry, nextValues.stopLoss, nextValues.takeProfit).valid) return
      drag.values = nextValues
      drag.changed = true
      drag.lines[drag.key]?.applyOptions({ price })
      setEditTradeValues({
        entry: String(nextValues.entry),
        stopLoss: String(nextValues.stopLoss),
        takeProfit: String(nextValues.takeProfit),
      })
    }

    function handlePointerUp(event) {
      releaseDrag(event, true)
    }

    function handlePointerCancel(event) {
      releaseDrag(event, false)
    }

    container.addEventListener('pointerdown', handlePointerDown, true)
    container.addEventListener('pointermove', handlePointerMove, true)
    container.addEventListener('pointerup', handlePointerUp, true)
    container.addEventListener('pointercancel', handlePointerCancel, true)

    return () => {
      container.removeEventListener('pointerdown', handlePointerDown, true)
      container.removeEventListener('pointermove', handlePointerMove, true)
      container.removeEventListener('pointerup', handlePointerUp, true)
      container.removeEventListener('pointercancel', handlePointerCancel, true)
      chart.unsubscribeCrosshairMove(handleCrosshairMove)
      const activeDrag = priceLineDragRef.current
      if (activeDrag) {
        const line = activeDrag.lines[activeDrag.key]
        if (line) line.applyOptions({ price: activeDrag.initialValues[activeDrag.field] })
        if (container.hasPointerCapture(activeDrag.pointerId)) container.releasePointerCapture(activeDrag.pointerId)
        priceLineDragRef.current = null
      }
      container.classList.remove('is-dragging-level')
      container.style.cursor = ''
      themeObserver?.disconnect()
      clearAllPriceLines(seriesRef.current, draftPriceLinesRef.current, simulatedTradeLinesRef.current)
      replayMarker.detach()
      chart.remove()
      chartRef.current = null
      seriesRef.current = null
      replayMarkerRef.current = null
      if (crosshairInfoRef.current) crosshairInfoRef.current.dataset.hovering = 'false'
    }
  }, [])

  useEffect(() => {
    const handleWorkspaceKeyDown = (event) => {
      if (!workspaceRef.current?.contains(event.target)
        || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return
      if (event.target instanceof HTMLElement
        && event.target.closest('input, textarea, select, button, a, summary, [contenteditable="true"], [role="button"]')) return
      const actions = keyboardActionsRef.current
      if (!actions?.replayActive) return
      if (event.code === 'Space') {
        event.preventDefault()
        actions?.togglePlayback()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        actions?.stepReplay(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        actions?.stepReplay(1)
      } else if (event.key === 'Home') {
        event.preventDefault()
        actions?.resetReplay()
      }
    }
    window.addEventListener('keydown', handleWorkspaceKeyDown)
    return () => window.removeEventListener('keydown', handleWorkspaceKeyDown)
  }, [])

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined
    const panels = WORKSPACE_PANELS
      .map(({ id }) => document.getElementById(id))
      .filter(Boolean)
    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((first, second) => first.boundingClientRect.top - second.boundingClientRect.top)
      if (visible[0]) setActiveWorkspacePanel(visible[0].target.id)
    }, { rootMargin: '-15% 0px -70% 0px', threshold: 0 })
    panels.forEach((panel) => observer.observe(panel))
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!seriesRef.current) return
    seriesRef.current.setData(visibleCandles)
    if (replayActive && replayCursor >= 0 && visibleCandles.length) {
      setReplayViewport(chartRef.current, replayCursor)
    } else if (!replayActive) {
      chartRef.current?.timeScale().fitContent()
    }
  }, [visibleCandles, replayActive, replayCursor])

  useLayoutEffect(() => {
    const marker = replayMarkerRef.current
    if (marker) {
      const colors = chartContainerRef.current ? chartColors(chartContainerRef.current) : null
      marker.setMarkers(latestVisibleCandle && colors ? [{
        time: latestVisibleCandle.time,
        position: 'aboveBar',
        shape: 'circle',
        color: colors.entry,
        text: 'NOW',
        size: 1,
      }] : [])
    }
    if (crosshairInfoRef.current?.dataset.hovering !== 'true') {
      crosshairInfoRef.current.textContent = formatCandleInspector(latestVisibleCandle)
    }
  }, [latestVisibleCandle])

  useLayoutEffect(() => {
    if (!replayActive || !latestVisibleCandle) {
      if (entryPrice !== '') setEntryPrice('')
      setEntryPriceEdited(false)
      return
    }
    if (!entryPriceEdited) {
      const defaultEntry = String(latestVisibleCandle.close)
      setEntryPrice((current) => current === defaultEntry ? current : defaultEntry)
    }
  }, [entryPrice, entryPriceEdited, latestVisibleCandle?.close, latestVisibleCandle?.time, replayActive])

  useLayoutEffect(() => {
    const series = seriesRef.current
    const container = chartContainerRef.current
    if (!series || !container) return
    if (!replayActive || !tradeSetup.valid) {
      removePriceLineSet(series, draftPriceLinesRef.current)
      return
    }

    const colors = chartColors(container)
    syncPriceLine(series, draftPriceLinesRef.current, 'entry', parseTradePrice(entryPrice), 'Entry', colors.entry, LineStyle.Solid)
    syncPriceLine(series, draftPriceLinesRef.current, 'stop', parseTradePrice(stopLoss), 'Stop Loss', colors.stop, LineStyle.Dashed)
    syncPriceLine(series, draftPriceLinesRef.current, 'target', parseTradePrice(takeProfit), 'Take Profit', colors.target, LineStyle.Dashed)
  }, [entryPrice, replayActive, stopLoss, takeProfit, tradeSetup.valid])

  useLayoutEffect(() => {
    simulatedTradeLinesRef.current.forEach((lines, tradeId) => {
      const trade = visibleTradeOutcomes.find((item) => item.id === tradeId)
      const show = Boolean(trade) && trade.status !== 'CANCELLED'
      if (!trade) {
        lines.entry?.applyOptions({ lineVisible: false, axisLabelVisible: false })
        lines.stop?.applyOptions({ lineVisible: false, axisLabelVisible: false })
        if (lines.targets?.length) {
          lines.targets.forEach((line) => line?.applyOptions({ lineVisible: false, axisLabelVisible: false }))
        } else {
          lines.target?.applyOptions({ lineVisible: false, axisLabelVisible: false })
        }
        return
      }
      lines.entry?.applyOptions({ price: trade.entry, lineVisible: show, axisLabelVisible: show })
      lines.stop?.applyOptions({
        price: trade.activeStopLoss ?? trade.stopLoss,
        title: getStopLossLabel(trade),
        lineVisible: show,
        axisLabelVisible: show,
      })
      syncTradeTargetLines(
        seriesRef.current,
        lines,
        trade.takeProfitTargets || [{ price: trade.takeProfit }],
        chartColors(chartContainerRef.current),
      )
      lines.targets.forEach((line) => line.applyOptions({ lineVisible: show, axisLabelVisible: show }))
    })
  }, [visibleTradeOutcomes])

  useLayoutEffect(() => {
    if (!editingTradeId || !editTradeValues) return
    const lines = simulatedTradeLinesRef.current.get(editingTradeId)
    if (!lines) return
    const entry = parseTradePrice(editTradeValues.entry)
    const stop = parseTradePrice(editTradeValues.stopLoss)
    const target = parseTradePrice(editTradeValues.takeProfit)
    if (entry !== null) lines.entry?.applyOptions({ price: entry })
    if (stop !== null) lines.stop?.applyOptions({ price: stop })
    if (target !== null) lines.target?.applyOptions({ price: target })
  }, [editingTradeId, editTradeValues])

  useEffect(() => {
    if (!replayActive || !isPlaying || !displayed.candles.length) return undefined

    const lastIndex = displayed.candles.length - 1
    const timer = window.setInterval(() => {
      const currentCursor = replayCursorRef.current
      if (currentCursor >= lastIndex) {
        window.clearInterval(timer)
        if (playbackTimerRef.current === timer) playbackTimerRef.current = null
        setIsPlaying(false)
        return
      }

      const nextCursor = currentCursor + 1
      updateReplayCursor(nextCursor)
      if (nextCursor >= lastIndex) {
        window.clearInterval(timer)
        if (playbackTimerRef.current === timer) playbackTimerRef.current = null
        setIsPlaying(false)
      }
    }, REPLAY_INTERVAL_MS / playbackSpeed)
    playbackTimerRef.current = timer

    return () => {
      window.clearInterval(timer)
      if (playbackTimerRef.current === timer) playbackTimerRef.current = null
    }
  }, [displayed.candles.length, isPlaying, playbackSpeed, replayActive, updateReplayCursor])

  function startReplay() {
    if (!displayed.candles.length) return
    clearBacktestingContext()
    setReplaySessionId((session) => session + 1)
    clearPlaybackTimer()
    cancelTradeEdit()
    setIsPlaying(false)
    const startIndex = findCandleIndexAtOrBefore(displayed.candles, replayStartTime)
    setTradeSide('buy')
    setStopLoss('')
    setTakeProfit('')
    resetTargetSetup()
    setEntryPriceEdited(false)
    setEntryPrice(displayed.candles[startIndex].close.toString())
    updateReplayCursor(startIndex)
    setReplayActive(true)
  }

  function resetReplay() {
    if (!displayed.candles.length) return
    clearPlaybackTimer()
    cancelTradeEdit()
    setIsPlaying(false)
    const startIndex = findCandleIndexAtOrBefore(displayed.candles, replayStartTime)
    updateReplayCursor(startIndex)
  }

  function stepReplay(direction) {
    clearPlaybackTimer()
    cancelTradeEdit()
    setIsPlaying(false)
    updateReplayCursor(Math.max(0, Math.min(displayed.candles.length - 1, replayCursor + direction)))
  }

  function togglePlayback() {
    if (!replayActive) return
    if (isPlaying) {
      clearPlaybackTimer()
      setIsPlaying(false)
      return
    }
    if (replayCursor < displayed.candles.length - 1) {
      cancelTradeEdit()
      setIsPlaying(true)
    }
  }

  function changeTimeframe(nextTimeframe) {
    clearPlaybackTimer()
    cancelTradeEdit()
    setIsPlaying(false)
    const nextDisplayed = prepareTimeframe(candles, nextTimeframe)
    const nextStartIndex = findCandleIndexAtOrBefore(nextDisplayed.candles, replayStartTime)
    if (nextStartIndex >= 0) {
      setReplayStartTime(formatLocalDateTime(nextDisplayed.candles[nextStartIndex].time))
      if (replayActive) updateReplayCursor(nextStartIndex)
    } else if (replayActive) {
      updateReplayCursor(-1)
    }
    setTradeSide('buy')
    setStopLoss('')
    setTakeProfit('')
    resetTargetSetup()
    setEntryPrice('')
    setEntryPriceEdited(false)
    setTimeframe(nextTimeframe)
  }

  function changePlaybackSpeed(event) {
    clearPlaybackTimer()
    setPlaybackSpeed(Number(event.target.value))
  }

  async function handleFileChange(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (simulatedTrades.length && !window.confirm('Replace the candle data and clear all simulated trades?')) return

    const wasReplayActive = replayActive
    clearPlaybackTimer()
    setIsPlaying(false)
    setLoading(true)
    setError('')
    try {
      const parsedCandles = await readCandles(file)
      const nextDisplayed = prepareTimeframe(parsedCandles, timeframe)
      clearBacktestingContext()
      clearTradeLines()
      setSimulatedTrades([])
      cancelTradeEdit()
      setTradeSide('buy')
      setStopLoss('')
      setTakeProfit('')
      resetTargetSetup()
      setEntryPrice('')
      setEntryPriceEdited(false)
      setCandles(parsedCandles)
      setFilename(file.name)
      setReplayStartTime(nextDisplayed.candles.length ? formatLocalDateTime(nextDisplayed.candles[0].time) : '')
      if (wasReplayActive) setReplaySessionId((session) => session + 1)
      setReplayActive(wasReplayActive)
      updateReplayCursor(wasReplayActive ? 0 : -1)
    } catch (parseError) {
      setError(parseError instanceof Error ? parseError.message : 'Could not parse this CSV file.')
    } finally {
      setLoading(false)
    }
  }

  function updateTradeSide(nextSide) {
    setTradeSide(nextSide)
  }

  function cancelTradeSetup() {
    setTradeSide('buy')
    setStopLoss('')
    setTakeProfit('')
    resetTargetSetup()
    setEntryPriceEdited(false)
    setEntryPrice(latestVisibleCandle ? String(latestVisibleCandle.close) : '')
    setTradeFeedback('Trade setup cleared.')
  }

  function placeTrade() {
    if (!canPlaceTrade || !latestVisibleCandle || !seriesRef.current) return
    const tradeId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const trade = {
      id: tradeId,
      side: tradeSide,
      entry: parseTradePrice(entryPrice),
      stopLoss: parseTradePrice(stopLoss),
      takeProfit: parseTradePrice(takeProfit),
      takeProfitTargets: targetSetup.targets,
      risk: tradeSetup.risk,
      reward: tradeSetup.reward,
      rr: tradeSetup.rr,
      symbol: tradeSymbol.trim() || 'Unspecified',
      strategy: tradeStrategy.trim() || 'Unspecified',
      riskAmount: positionSizing.riskAmount,
      positionSize: positionSizing.positionSize,
      positionSizingMode,
      manualPositionSize: positionSizingMode === 'manual' ? Number(manualPositionSize) : null,
      riskBudget: riskBudget.amount,
      contractUnits: positionSizing.contractUnits,
      instrumentSpec: {
        tickSize: Number(accountSettings.instrumentSpec.tickSize),
        tickValue: Number(accountSettings.instrumentSpec.tickValue),
        contractUnits: Number(accountSettings.instrumentSpec.contractUnits),
      },
      accountCurrency: accountSettings.currency,
      executionCosts: {
        spread: Number(executionCosts.spread),
        commissionPerLot: Number(executionCosts.commissionPerLot),
        slippage: Number(executionCosts.slippage),
      },
      breakEvenSettings: {
        enabled: breakEvenEnabled,
        triggerType: breakEvenTriggerType,
        triggerValue: Number(breakEvenTriggerValue),
        offset: Number(breakEvenOffset),
      },
      trailingStopSettings: {
        enabled: trailingEnabled,
        activationDistance: Number(trailingActivationDistance),
        distance: Number(trailingDistance),
      },
      entryTime: latestVisibleCandle.time,
      entryCursorIndex: replayCursor,
      entryTimeframe: timeframe.label,
      actions: [],
    }
    const colors = chartColors(chartContainerRef.current)
    simulatedTradeLinesRef.current.set(tradeId, createTradePriceLines(seriesRef.current, trade, colors))
    setSimulatedTrades((current) => [trade, ...current])
    setTradeFeedback(`${trade.side === 'buy' ? 'BUY' : 'SELL'} simulated trade placed at ${formatTradePrice(trade.entry)}.`)
    setStopLoss('')
    setTakeProfit('')
    resetTargetSetup()
    setEntryPrice(String(latestVisibleCandle.close))
    setEntryPriceEdited(false)
  }

  const totalCandles = displayed.candles.length
  const visibleCandleCount = replayActive ? visibleCandles.length : totalCandles
  const replayStartMin = displayed.candles.length ? formatLocalDateTime(displayed.candles[0].time) : undefined
  const replayStartMax = displayed.candles.length ? formatLocalDateTime(displayed.candles[displayed.candles.length - 1].time) : undefined
  const accountStatisticsItems = [
    { label: 'Starting balance', value: formatAccountAmount(accountSnapshot.startingBalance, accountSettings.currency) },
    { label: 'Current balance', value: formatAccountAmount(accountSnapshot.currentBalance, accountSettings.currency) },
    { label: 'Current equity', value: formatAccountAmount(accountSnapshot.currentEquity, accountSettings.currency) },
    {
      label: 'Realized P&L',
      value: formatSignedPnl(accountSnapshot.realizedPnl, accountSettings.currency),
      className: accountSnapshot.realizedPnl > 0 ? 'profit' : accountSnapshot.realizedPnl < 0 ? 'loss' : '',
    },
    {
      label: 'Floating P&L',
      value: formatSignedPnl(accountSnapshot.floatingPnl, accountSettings.currency),
      className: accountSnapshot.floatingPnl > 0 ? 'profit' : accountSnapshot.floatingPnl < 0 ? 'loss' : '',
    },
    { label: 'Total open risk', value: formatAccountAmount(accountSnapshot.totalOpenRisk, accountSettings.currency) },
    {
      label: 'Daily P&L · local day',
      value: formatSignedPnl(accountSnapshot.dailyPnl, accountSettings.currency),
      className: accountSnapshot.dailyPnl > 0 ? 'profit' : accountSnapshot.dailyPnl < 0 ? 'loss' : '',
    },
    { label: 'Maximum drawdown', value: formatAccountAmount(accountSnapshot.maxDrawdown, accountSettings.currency), className: 'loss' },
    { label: 'Current drawdown', value: formatAccountAmount(accountSnapshot.currentDrawdown, accountSettings.currency), className: 'loss' },
    { label: 'Current daily drawdown', value: formatAccountAmount(accountSnapshot.currentDailyDrawdown, accountSettings.currency), className: 'loss' },
  ]
  const statisticsItems = [
    { label: 'Total simulated trades', value: tradeStatistics.total },
    { label: 'Open trades', value: tradeStatistics.open },
    { label: 'Closed trades', value: tradeStatistics.closed },
    { label: 'Wins', value: tradeStatistics.wins, className: 'profit' },
    { label: 'Losses', value: tradeStatistics.losses, className: 'loss' },
    { label: 'Break-even', value: tradeStatistics.breakEvens },
    { label: 'Cancelled', value: tradeStatistics.cancelled },
    { label: 'Win rate', value: tradeStatistics.winRate === null ? '—' : `${tradeStatistics.winRate.toFixed(1)}%` },
    {
      label: 'Realized P&L',
      value: formatSignedPnl(tradeStatistics.realizedPnl, accountSettings.currency),
      className: tradeStatistics.realizedPnl > 0 ? 'profit' : tradeStatistics.realizedPnl < 0 ? 'loss' : '',
    },
    { label: 'Average win', value: tradeStatistics.averageWin === null ? '—' : formatSignedPnl(tradeStatistics.averageWin, accountSettings.currency), className: 'profit' },
    { label: 'Average loss', value: tradeStatistics.averageLoss === null ? '—' : formatSignedPnl(tradeStatistics.averageLoss, accountSettings.currency), className: 'loss' },
    {
      label: 'Profit factor',
      value: tradeStatistics.profitFactor === null
        ? '—'
        : Number.isFinite(tradeStatistics.profitFactor) ? tradeStatistics.profitFactor.toFixed(2) : '∞',
    },
  ]
  const analyticsSummary = performanceAnalytics.summary
  const analyticsSymbols = [...new Set(visibleTradeOutcomes.map((trade) => trade.symbol?.trim() || 'Unspecified'))].sort()
  const analyticsStrategies = [...new Set(visibleTradeOutcomes.map((trade) => trade.strategy?.trim() || 'Unspecified'))].sort()
  const analyticsCurve = performanceAnalytics.valid
    ? performanceAnalytics.equityCurve
    : EMPTY_CANDLES
  const analyticsMetricItems = analyticsSummary ? [
    { label: 'Total trades', value: analyticsSummary.totalTrades },
    { label: 'Open trades', value: analyticsSummary.openTrades },
    { label: 'Closed trades', value: analyticsSummary.closedTrades },
    { label: 'Cancelled', value: analyticsSummary.cancelledTrades },
    { label: 'Winning trades', value: analyticsSummary.winningTrades, className: 'profit' },
    { label: 'Losing trades', value: analyticsSummary.losingTrades, className: 'loss' },
    { label: 'Breakeven trades', value: analyticsSummary.breakevenTrades },
    { label: 'Win rate', value: formatAnalyticsPercent(analyticsSummary.winRate) },
    { label: 'Gross profit', value: formatCurrency(analyticsSummary.grossProfit, accountSettings.currency), className: 'profit' },
    { label: 'Gross loss', value: formatCurrency(analyticsSummary.grossLoss, accountSettings.currency), className: 'loss' },
    {
      label: 'Net realized P&L',
      value: formatSignedPnl(analyticsSummary.netProfitLoss, accountSettings.currency),
      className: analyticsSummary.netProfitLoss > 0 ? 'profit' : analyticsSummary.netProfitLoss < 0 ? 'loss' : '',
    },
    { label: 'Average winner', value: formatAccountAmount(analyticsSummary.averageWinningTrade, accountSettings.currency), className: 'profit' },
    { label: 'Average loser', value: formatSignedPnl(analyticsSummary.averageLosingTrade, accountSettings.currency), className: 'loss' },
    { label: 'Largest winner', value: formatAccountAmount(analyticsSummary.largestWinningTrade, accountSettings.currency), className: 'profit' },
    { label: 'Largest loser', value: formatSignedPnl(analyticsSummary.largestLosingTrade, accountSettings.currency), className: 'loss' },
    { label: 'Average risk/reward', value: analyticsSummary.averageRiskReward === null ? '—' : `${analyticsSummary.averageRiskReward.toFixed(2)}R` },
    { label: 'Profit factor', value: formatAnalyticsRatio(analyticsSummary.profitFactor) },
    { label: 'Expected value / trade', value: formatAccountAmount(analyticsSummary.expectedValuePerTrade, accountSettings.currency) },
    { label: 'Recovery factor', value: formatAnalyticsRatio(analyticsSummary.recoveryFactor) },
    {
      label: 'Maximum drawdown',
      value: `${formatCurrency(analyticsSummary.maximumDrawdown, accountSettings.currency)} · ${formatAnalyticsPercent(analyticsSummary.maximumDrawdownPercent)}`,
      className: 'loss',
    },
    { label: 'Average drawdown', value: formatCurrency(analyticsSummary.averageDrawdown, accountSettings.currency), className: 'loss' },
    { label: 'Average drawdown %', value: formatAnalyticsPercent(analyticsSummary.averageDrawdownPercent), className: 'loss' },
    { label: 'Max consecutive wins', value: analyticsSummary.maxConsecutiveWins, className: 'profit' },
    { label: 'Max consecutive losses', value: analyticsSummary.maxConsecutiveLosses, className: 'loss' },
    { label: 'Average holding time', value: formatAnalyticsDuration(analyticsSummary.averageHoldingTimeSeconds) },
    { label: 'Total trading costs', value: formatCurrency(analyticsSummary.totalTradingCosts, accountSettings.currency) },
    { label: 'Return on starting balance', value: formatAnalyticsPercent(analyticsSummary.returnOnStartingBalancePercent) },
    { label: 'Best trading day', value: analyticsSummary.bestTradingDay?.key || '—' },
    { label: 'Worst trading day', value: analyticsSummary.worstTradingDay?.key || '—' },
    { label: 'Best trading month', value: analyticsSummary.bestTradingMonth?.key || '—' },
    { label: 'Worst trading month', value: analyticsSummary.worstTradingMonth?.key || '—' },
  ] : []
  const periodColumns = [
    { label: 'Period', field: 'key' },
    { label: 'Net P&L', render: (row) => formatSignedPnl(row.netPnl, accountSettings.currency), className: (row) => row.netPnl > 0 ? 'profit' : row.netPnl < 0 ? 'loss' : '' },
    { label: 'Closed trades', field: 'tradeCount' },
    { label: 'Win rate', render: (row) => formatAnalyticsPercent(row.winRate) },
  ]
  const strategyColumns = [
    { label: 'Strategy', field: 'label' },
    { label: 'Trades', field: 'tradeCount' },
    { label: 'Net P&L', render: (row) => formatSignedPnl(row.netPnl, accountSettings.currency), className: (row) => row.netPnl > 0 ? 'profit' : row.netPnl < 0 ? 'loss' : '' },
    { label: 'Win rate', render: (row) => formatAnalyticsPercent(row.winRate) },
    { label: 'Profit factor', render: (row) => formatAnalyticsRatio(row.profitFactor) },
    { label: 'Avg R:R', render: (row) => row.averageRiskReward === null ? '—' : `${row.averageRiskReward.toFixed(2)}R` },
  ]
  const symbolColumns = [
    { label: 'Symbol', field: 'label' },
    { label: 'Trades', field: 'tradeCount' },
    { label: 'Net P&L', render: (row) => formatSignedPnl(row.netPnl, accountSettings.currency), className: (row) => row.netPnl > 0 ? 'profit' : row.netPnl < 0 ? 'loss' : '' },
    { label: 'Avg result', render: (row) => formatSignedPnl(row.averageResultPerTrade, accountSettings.currency) },
    { label: 'Win rate', render: (row) => formatAnalyticsPercent(row.winRate) },
    { label: 'Profit factor', render: (row) => formatAnalyticsRatio(row.profitFactor) },
  ]
  const sessionColumns = [
    { label: 'Session', field: 'label' },
    { label: 'Trades', field: 'tradeCount' },
    { label: 'Net P&L', render: (row) => formatSignedPnl(row.netPnl, accountSettings.currency), className: (row) => row.netPnl > 0 ? 'profit' : row.netPnl < 0 ? 'loss' : '' },
    { label: 'Avg result', render: (row) => formatSignedPnl(row.averageResultPerTrade, accountSettings.currency) },
    { label: 'Win rate', render: (row) => formatAnalyticsPercent(row.winRate) },
    { label: 'Profit factor', render: (row) => formatAnalyticsRatio(row.profitFactor) },
  ]
  const behaviorColumns = [
    { label: 'Group', field: 'label' },
    { label: 'Trades', field: 'tradeCount' },
    { label: 'Net P&L', render: (row) => formatSignedPnl(row.netPnl, accountSettings.currency), className: (row) => row.netPnl > 0 ? 'profit' : row.netPnl < 0 ? 'loss' : '' },
    { label: 'Win rate', render: (row) => formatAnalyticsPercent(row.winRate) },
  ]
  keyboardActionsRef.current = { togglePlayback, stepReplay, resetReplay, replayActive }

  return <section ref={workspaceRef} className="backtest-chart panel" aria-label="Historical backtesting workspace">
    <div className="backtest-chart-heading">
      <div>
        <span className="eyebrow">HISTORICAL MARKET DATA</span>
        <h3>Candlestick chart</h3>
        <p>Upload historical candles to view them. No live prices or market data are fetched.</p>
      </div>
      <div className="backtest-chart-actions">
        <input
          ref={fileInputRef}
          className="backtest-chart-file-input"
          type="file"
          accept=".csv,text/csv"
          aria-label="Choose a historical candle CSV file"
          onChange={(event) => void handleFileChange(event)}
        />
        <button
          className="button-secondary backtest-chart-upload"
          type="button"
          aria-label="Upload historical candle CSV"
          disabled={loading}
          onClick={() => fileInputRef.current?.click()}
        >
          <FileUp size={15} />{loading ? 'Loading CSV...' : 'Upload CSV'}
        </button>
      </div>
    </div>

    <nav className="backtest-workspace-navigation" aria-label="Backtesting workspace panels">
      {WORKSPACE_PANELS.map((panel) => <a
        key={panel.id}
        href={`#${panel.id}`}
        className={activeWorkspacePanel === panel.id ? 'active' : ''}
        aria-current={activeWorkspacePanel === panel.id ? 'location' : undefined}
        onClick={(event) => {
          event.preventDefault()
          navigateWorkspacePanel(panel.id)
        }}
      >{panel.label}</a>)}
    </nav>

    <section id="backtest-panel-chart" className="backtest-chart-main-panel" aria-label="Chart workspace">
    <div className="backtest-chart-toolbar">
      <div className="backtest-chart-timeframes" role="group" aria-label="Chart timeframe">
        {TIMEFRAMES.map((item) => <button
          key={item.label}
          type="button"
          className={timeframe.label === item.label ? 'active' : ''}
          aria-pressed={timeframe.label === item.label}
          disabled={loading}
          onClick={() => changeTimeframe(item)}
        >{item.label}</button>)}
      </div>
      {filename && <span className="backtest-chart-filename" title={filename}>{filename} · {candles.length.toLocaleString()} candles</span>}
      <button
        type="button"
        className="backtest-chart-fit-button"
        aria-label="Fit visible candles in chart"
        title="Fit visible candles"
        disabled={!visibleCandles.length}
        onClick={() => chartRef.current?.timeScale().fitContent()}
      ><Maximize2 size={15} /><span>Fit view</span></button>
    </div>

    {error && <p className="backtest-chart-error" role="alert">{error}</p>}
    {loading && <p className="backtest-chart-status" role="status">Reading and validating historical candles…</p>}
    {!loading && displayed.notice && <p className="backtest-chart-status" role="status">{displayed.notice}</p>}

    <div
      className={`backtest-chart-canvas${candles.length ? '' : ' is-empty'}`}
      ref={chartContainerRef}
      tabIndex={0}
      aria-label="Candlestick plot. Use mouse wheel or touch gestures to zoom; drag to navigate. Keyboard replay shortcuts are enabled when the chart is focused."
    >
      {!candles.length && !loading && <div className="backtest-chart-empty">
        <strong>No historical candles loaded</strong>
        <span>Upload a CSV with datetime, timestamp, date, or time, plus open, high, low, and close columns.</span>
      </div>}
      {loading && <div className="backtest-chart-loading" role="status"><span />Loading candles…</div>}
    </div>
    <div className="backtest-chart-inspector" role="status" aria-live="polite" ref={crosshairInfoRef}>
      {formatCandleInspector(latestVisibleCandle)}
    </div>
    <div className="backtest-replay-panel" aria-label="Historical candle replay controls">
      <div className="backtest-replay-panel-heading">
        <div>
          <strong>Historical replay</strong>
          <span className={`backtest-replay-state${isPlaying ? ' is-playing' : ''}`}>{isPlaying ? 'Playing' : replayActive ? 'Paused' : 'Not started'}</span>
        </div>
        <label className="backtest-chart-replay-start">
          <span>Start at</span>
          <input
            type="datetime-local"
            step="1"
            value={replayStartTime}
            min={replayStartMin}
            max={replayStartMax}
            disabled={!totalCandles || loading}
            onChange={(event) => setReplayStartTime(event.target.value)}
          />
        </label>
      </div>
      <div className="backtest-chart-replay-bar" role="group" aria-label="Replay toolbar">
        <button
          className="backtest-chart-replay-start-button"
          type="button"
          disabled={!totalCandles || loading}
          onClick={startReplay}
        ><Play size={14} /><span>{replayActive ? 'Restart' : 'Start replay'}</span></button>
        <button
          className="backtest-chart-replay-icon-button"
          type="button"
          aria-label="Previous candle"
          title="Previous candle"
          disabled={!replayActive || replayCursor <= 0 || loading}
          onClick={() => stepReplay(-1)}
        ><SkipBack size={15} /></button>
        <button
          className="backtest-chart-replay-play-button"
          type="button"
          aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
          disabled={!replayActive || replayCursor >= totalCandles - 1 || loading}
          onClick={togglePlayback}
        >{isPlaying ? <Pause size={14} /> : <Play size={14} />}<span>{isPlaying ? 'Pause' : 'Play'}</span></button>
        <button
          className="backtest-chart-replay-icon-button"
          type="button"
          aria-label="Next candle"
          title="Next candle"
          disabled={!replayActive || replayCursor >= totalCandles - 1 || loading}
          onClick={() => stepReplay(1)}
        ><SkipForward size={15} /></button>
        <button
          className="backtest-chart-replay-reset-button"
          type="button"
          aria-label="Reset replay to selected start"
          title="Reset replay"
          disabled={!replayActive || loading}
          onClick={resetReplay}
        ><RotateCcw size={14} /><span>Reset</span></button>
        <label className="backtest-chart-replay-speed">
          <span className="sr-only">Playback speed</span>
          <select
            aria-label="Playback speed"
            value={playbackSpeed}
            disabled={!totalCandles || loading}
            onChange={changePlaybackSpeed}
          >
            {[1, 2, 5, 10].map((speed) => <option key={speed} value={speed}>{speed}x</option>)}
          </select>
        </label>
        <span
          className="backtest-chart-replay-progress"
          role="status"
          aria-live="polite"
          aria-label={`${visibleCandleCount} of ${totalCandles} candles visible`}
        >{visibleCandleCount.toLocaleString()} / {totalCandles.toLocaleString()}</span>
      </div>
      <progress
        className="backtest-replay-progress-bar"
        value={visibleCandleCount}
        max={Math.max(totalCandles, 1)}
        aria-label="Replay progress"
      />
      <p className="backtest-replay-candle-info">
        {latestVisibleCandle
          ? <>Current candle: <time dateTime={new Date(latestVisibleCandle.time * 1000).toISOString()}>{new Date(latestVisibleCandle.time * 1000).toLocaleString()}</time> · O {formatTradePrice(latestVisibleCandle.open)} · H {formatTradePrice(latestVisibleCandle.high)} · L {formatTradePrice(latestVisibleCandle.low)} · C {formatTradePrice(latestVisibleCandle.close)}</>
          : 'Start replay to reveal historical candles in sequence.'}
      </p>
      <p className="backtest-replay-shortcuts">Focus the chart to use Space (play/pause), ←/→ (step), and Home (reset). Keyboard shortcuts are ignored while editing controls.</p>
    </div>
    </section>

    <section id="backtest-panel-trade-setup" className="backtest-trade-simulator" aria-labelledby="backtest-trade-simulator-title">
      <div className="backtest-trade-simulator-heading">
        <div>
          <span className="eyebrow">SIMULATED TRADING</span>
          <h4 id="backtest-trade-simulator-title">Trade setup</h4>
          <p>Place a practice trade at the current replay position. No journal records are created.</p>
        </div>
        <div className="backtest-trade-simulator-heading-actions">
          <span className={`backtest-trade-replay-status${canPlaceTrade ? ' is-ready' : ''}`}>
            {isPlaying ? 'Pause replay to manage trades' : replayActive ? 'Replay paused' : 'Start replay first'}
          </span>
          {simulatedTrades.length > 0 && <button
            type="button"
            className="backtest-trade-clear"
            onClick={clearSimulatedTrades}
          >Clear simulated trades</button>}
        </div>
      </div>
      {tradeFeedback && <p className="backtest-trade-feedback" role="status">{tradeFeedback}</p>}

      <details id="backtest-panel-account" className="backtest-account-panel">
        <summary className="backtest-account-heading">
          <div>
            <h5 id="backtest-account-title">Account &amp; risk</h5>
            <p>Equity {formatAccountAmount(accountSnapshot.currentEquity, accountSettings.currency)} · Balance {formatAccountAmount(accountSnapshot.currentBalance, accountSettings.currency)} · Open risk {formatAccountAmount(accountSnapshot.totalOpenRisk, accountSettings.currency)}</p>
          </div>
        </summary>
        <div className="backtest-account-settings-grid">
          <label className="backtest-trade-field">
            <span>Starting balance</span>
            <input
              type="number"
              min="0.01"
              step="any"
              value={accountSettings.startingBalance}
              onChange={(event) => updateAccountSetting('startingBalance', event.target.value)}
            />
          </label>
          <label className="backtest-trade-field">
            <span>Account currency (ISO code)</span>
            <input
              type="text"
              maxLength={3}
              autoCapitalize="characters"
              value={accountSettings.currency}
              disabled={simulatedTrades.length > 0}
              onChange={(event) => updateAccountSetting('currency', event.target.value.trim().toUpperCase())}
            />
            {simulatedTrades.length > 0 && <small>Clear simulated trades before changing currency.</small>}
            {!accountCurrencyValid && simulatedTrades.length === 0 && <small>Enter a supported three-letter currency code.</small>}
          </label>
          <label className="backtest-trade-field">
            <span>Risk per trade (%)</span>
            <input
              type="number"
              min="0.01"
              max="100"
              step="any"
              value={accountSettings.riskPercent}
              onChange={(event) => updateAccountSetting('riskPercent', event.target.value)}
            />
          </label>
          <label className="backtest-trade-field">
            <span>Default risk amount ({accountSettings.currency})</span>
            <input
              type="number"
              min="0.01"
              step="any"
              value={accountSettings.defaultRiskAmount}
              onChange={(event) => updateAccountSetting('defaultRiskAmount', event.target.value)}
            />
          </label>
          <label className="backtest-trade-field">
            <span>Risk budget basis</span>
            <select
              value={accountSettings.riskBasis}
              onChange={(event) => updateAccountSetting('riskBasis', event.target.value)}
            >
              <option value="percentage">Balance × risk percentage</option>
              <option value="fixed">Default risk amount</option>
            </select>
          </label>
        </div>

        <details className="backtest-advanced-account">
        <summary>Instrument specifications and execution assumptions</summary>
        <fieldset className="backtest-instrument-settings">
          <legend>CSV instrument specifications</legend>
          <p>Enter the instrument’s actual values. Tick value is per lot in {accountSettings.currency}; changes apply to new trades.</p>
          <div className="backtest-instrument-settings-grid">
            <label className="backtest-trade-field">
              <span>Tick size</span>
              <input
                type="number"
                min="0.00000001"
                step="any"
                value={accountSettings.instrumentSpec.tickSize}
                onChange={(event) => updateInstrumentSetting('tickSize', event.target.value)}
              />
            </label>
            <label className="backtest-trade-field">
              <span>Tick value per lot ({accountSettings.currency})</span>
              <input
                type="number"
                min="0.00000001"
                step="any"
                value={accountSettings.instrumentSpec.tickValue}
                onChange={(event) => updateInstrumentSetting('tickValue', event.target.value)}
              />
            </label>
            <label className="backtest-trade-field">
              <span>Contract units per lot</span>
              <input
                type="number"
                min="0.00000001"
                step="any"
                value={accountSettings.instrumentSpec.contractUnits}
                onChange={(event) => updateInstrumentSetting('contractUnits', event.target.value)}
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="backtest-instrument-settings">
          <legend>Execution costs · applied to new trades</legend>
          <div className="backtest-instrument-settings-grid">
            <label className="backtest-trade-field">
              <span>Spread (price units)</span>
              <input
                type="number"
                min="0"
                step="any"
                value={executionCosts.spread}
                onChange={(event) => updateExecutionCost('spread', event.target.value)}
              />
            </label>
            <label className="backtest-trade-field">
              <span>Commission / lot / side ({accountSettings.currency})</span>
              <input
                type="number"
                min="0"
                step="any"
                value={executionCosts.commissionPerLot}
                onChange={(event) => updateExecutionCost('commissionPerLot', event.target.value)}
              />
            </label>
            <label className="backtest-trade-field">
              <span>Slippage / side (price units)</span>
              <input
                type="number"
                min="0"
                step="any"
                value={executionCosts.slippage}
                onChange={(event) => updateExecutionCost('slippage', event.target.value)}
              />
            </label>
          </div>
          <p>Spread is split across entry and exit; commission and slippage apply on each side. Costs are booked as incurred: open positions include entry-side costs, and estimated future exit costs are not included. Fills remain at the modeled level.</p>
          <p>Each candle checks the active Stop Loss before targets; targets fill nearest-first. Break-even and trailing changes take effect on the next candle because OHLC data cannot establish intrabar event order.</p>
        </fieldset>
        </details>

        <div className="backtest-account-metrics" aria-label="Simulated account metrics">
          {accountStatisticsItems.map((item) => <div className="backtest-trade-stat" key={item.label}>
            <span>{item.label}</span>
            <strong className={item.className || ''}>{item.value}</strong>
          </div>)}
        </div>
        {configuredRiskLimits.length > 0 && <div className="backtest-active-risk-limits" aria-label="Active risk limit usage">
          <strong>Active risk limits</strong>
          <div>{configuredRiskLimits.map((item) => <span
            key={item.key}
            className={item.utilization >= 1 ? 'is-limit' : item.utilization >= .8 ? 'is-warning' : ''}
          >
            {item.label}: {item.unit === 'count'
              ? `${item.current} / ${item.maximum}`
              : `${formatCurrency(item.current, accountSettings.currency)} / ${formatCurrency(item.maximum, accountSettings.currency)}`}
            {item.utilization >= 1 ? ' · reached' : item.utilization >= .8 ? ' · near limit' : ''}
          </span>)}</div>
          <small>Daily loss usage includes open risk; warnings begin at 80% of a configured limit.</small>
        </div>}

        <details className="backtest-risk-limits">
          <summary>Optional risk limits</summary>
          <p>Daily loss includes realized and floating P&amp;L for the browser’s local calendar day.</p>
          <div className="backtest-risk-limits-grid">
            {RISK_LIMITS_FIELDS.map(({ key, label, unit }) => {
              const limit = riskLimits[key]
              return <div className="backtest-risk-limit" key={key}>
                <label>
                  <input
                    type="checkbox"
                    checked={limit.enabled}
                    onChange={(event) => updateRiskLimit(key, 'enabled', event.target.checked)}
                  />
                  <span>{label}</span>
                </label>
                <input
                  type="number"
                  min={unit === 'count' ? '1' : '0.01'}
                  step={unit === 'count' ? '1' : 'any'}
                  value={limit.value}
                  disabled={!limit.enabled}
                  aria-label={`${label} value`}
                  onChange={(event) => updateRiskLimit(key, 'value', event.target.value)}
                />
                <span>{unit === 'money' ? accountSettings.currency : 'trades'}</span>
              </div>
            })}
          </div>
        </details>
      </details>

      <div className="backtest-trade-setup-grid">
        <div className="backtest-trade-field backtest-trade-side-field">
          <span className="backtest-trade-field-label">Direction</span>
          <div className="backtest-trade-side" role="group" aria-label="Simulated trade direction">
            {['buy', 'sell'].map((side) => <button
              key={side}
              type="button"
              className={`${tradeSide === side ? 'active ' : ''}${side}`}
              aria-pressed={tradeSide === side}
              disabled={!replayActive || isPlaying || loading}
              onClick={() => updateTradeSide(side)}
            >{side.toUpperCase()}</button>)}
          </div>
        </div>
        <label className="backtest-trade-field">
          <span>Entry price</span>
          <input
            type="number"
            step="any"
            value={entryPrice}
            disabled={!replayActive || isPlaying || loading}
            onChange={(event) => {
              setEntryPrice(event.target.value)
              setEntryPriceEdited(true)
            }}
          />
        </label>
        <label className="backtest-trade-field">
          <span>Stop Loss</span>
          <input
            type="number"
            step="any"
            value={stopLoss}
            disabled={!replayActive || isPlaying || loading}
            onChange={(event) => setStopLoss(event.target.value)}
          />
        </label>
        <label className="backtest-trade-field">
          <span>Target 1 price</span>
          <input
            type="number"
            step="any"
            value={takeProfit}
            disabled={!replayActive || isPlaying || loading}
            onChange={(event) => setTakeProfit(event.target.value)}
          />
        </label>
        <label className="backtest-trade-field">
          <span>Target 1 closes (%)</span>
          <input
            type="number"
            min="0.000001"
            max="100"
            step="any"
            value={takeProfitClosePercent}
            disabled={!replayActive || isPlaying || loading}
            onChange={(event) => setTakeProfitClosePercent(event.target.value)}
          />
        </label>
        <div className="backtest-trade-risk-reward" aria-live="polite">
          <span>Risk-to-reward</span>
          <strong>{tradeSetup.valid ? `${tradeSetup.rr.toFixed(2)}R` : '—'}</strong>
          <small>{tradeSetup.valid
            ? `Risk ${formatTradePrice(tradeSetup.risk)} · Reward ${formatTradePrice(tradeSetup.reward)}`
            : tradeSetup.error}</small>
        </div>
        <div className="backtest-trade-actions">
          <button
            className="backtest-trade-place"
            type="button"
            disabled={!canPlaceTrade || loading}
            onClick={placeTrade}
          >Place Trade</button>
          <button
            className="backtest-trade-cancel"
            type="button"
            disabled={!replayActive || isPlaying || loading}
            onClick={cancelTradeSetup}
          >Cancel</button>
        </div>
      </div>

      <div className="backtest-trade-metadata">
        <label className="backtest-trade-field">
          <span>Symbol / instrument label</span>
          <input
            type="text"
            maxLength={40}
            value={tradeSymbol}
            placeholder="Optional · e.g. EURUSD"
            disabled={!replayActive || isPlaying || loading}
            onChange={(event) => setTradeSymbol(event.target.value)}
          />
        </label>
        <label className="backtest-trade-field">
          <span>Strategy</span>
          <input
            type="text"
            maxLength={60}
            value={tradeStrategy}
            placeholder="Optional strategy tag"
            disabled={!replayActive || isPlaying || loading}
            onChange={(event) => setTradeStrategy(event.target.value)}
          />
        </label>
        <p>These local labels support simulated analytics only; they do not alter instrument specifications or journal trades.</p>
      </div>

      <details className="backtest-trade-advanced">
      <summary>Partial targets, break-even, and trailing stop</summary>
      <div className="backtest-target-editor">
        {additionalTargets.map((target, index) => <div className="backtest-target-row" key={target.id}>
          <label className="backtest-trade-field">
            <span>Target {index + 2} price</span>
            <input
              type="number"
              step="any"
              value={target.price}
              disabled={!replayActive || isPlaying || loading}
              onChange={(event) => updateAdditionalTarget(target.id, 'price', event.target.value)}
            />
          </label>
          <label className="backtest-trade-field">
            <span>Closes (%)</span>
            <input
              type="number"
              min="0.000001"
              max="100"
              step="any"
              value={target.closePercent}
              disabled={!replayActive || isPlaying || loading}
              onChange={(event) => updateAdditionalTarget(target.id, 'closePercent', event.target.value)}
            />
          </label>
          <button type="button" disabled={!replayActive || isPlaying || loading} onClick={() => removeTakeProfitTarget(target.id)}>
            Remove target
          </button>
        </div>)}
        <div className="backtest-target-editor-footer">
          <button type="button" disabled={!replayActive || isPlaying || loading} onClick={addTakeProfitTarget}>
            Add Take Profit target
          </button>
          <span>{targetSetup.valid
            ? `Configured targets close ${targetSetup.targets.reduce((total, target) => total + target.closePercent, 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}% total.`
            : targetSetup.error}</span>
        </div>
      </div>

      <div className="backtest-protection-settings">
        <fieldset className="backtest-protection-card">
          <legend>Break-even protection</legend>
          <label className="backtest-protection-toggle">
            <input type="checkbox" checked={breakEvenEnabled} onChange={(event) => setBreakEvenEnabled(event.target.checked)} />
            <span>Automatically move Stop Loss to break-even</span>
          </label>
          <div className="backtest-protection-fields">
            <label className="backtest-trade-field">
              <span>Trigger</span>
              <select value={breakEvenTriggerType} disabled={!breakEvenEnabled} onChange={(event) => setBreakEvenTriggerType(event.target.value)}>
                <option value="r">Risk multiple (R)</option>
                <option value="price">Favorable price movement</option>
              </select>
            </label>
            <label className="backtest-trade-field">
              <span>{breakEvenTriggerType === 'r' ? 'Trigger (R)' : 'Trigger distance'}</span>
              <input
                type="number"
                min="0.000001"
                step="any"
                value={breakEvenTriggerValue}
                disabled={!breakEvenEnabled}
                onChange={(event) => setBreakEvenTriggerValue(event.target.value)}
              />
            </label>
            <label className="backtest-trade-field">
              <span>BE offset (+ locks profit; − leaves risk)</span>
              <input
                type="number"
                step="any"
                value={breakEvenOffset}
                onChange={(event) => setBreakEvenOffset(event.target.value)}
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="backtest-protection-card">
          <legend>Trailing Stop Loss</legend>
          <label className="backtest-protection-toggle">
            <input type="checkbox" checked={trailingEnabled} onChange={(event) => setTrailingEnabled(event.target.checked)} />
            <span>Enable trailing Stop Loss</span>
          </label>
          <div className="backtest-protection-fields">
            <label className="backtest-trade-field">
              <span>Activation distance</span>
              <input
                type="number"
                min="0"
                step="any"
                value={trailingActivationDistance}
                disabled={!trailingEnabled}
                onChange={(event) => setTrailingActivationDistance(event.target.value)}
              />
            </label>
            <label className="backtest-trade-field">
              <span>Trailing distance</span>
              <input
                type="number"
                min="0.000001"
                step="any"
                value={trailingDistance}
                disabled={!trailingEnabled}
                onChange={(event) => setTrailingDistance(event.target.value)}
              />
            </label>
          </div>
        </fieldset>
      </div>
      </details>

      <div className="backtest-position-sizing">
        <label className="backtest-trade-field">
          <span>Position sizing</span>
          <select value={positionSizingMode} onChange={(event) => setPositionSizingMode(event.target.value)}>
            <option value="auto">Automatic from risk</option>
            <option value="manual">Manual size</option>
          </select>
        </label>
        {positionSizingMode === 'manual' && <label className="backtest-trade-field">
          <span>Manual size (lots)</span>
          <input
            type="number"
            min="0.000001"
            step="any"
            value={manualPositionSize}
            onChange={(event) => setManualPositionSize(event.target.value)}
          />
        </label>}
        <div className="backtest-position-summary">
          <span>Risk budget</span>
          <strong>{riskBudget.valid ? formatCurrency(riskBudget.amount, accountSettings.currency) : '—'}</strong>
          <small>{accountSettings.riskBasis === 'percentage'
            ? `${accountSettings.riskPercent}% of current balance`
            : 'Configured default risk amount'}</small>
        </div>
        <div className="backtest-position-summary">
          <span>{positionSizingMode === 'auto' ? 'Calculated position size' : 'Manual position size'}</span>
          <strong>{positionSizing.valid ? `${Number(positionSizing.positionSize).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots` : '—'}</strong>
          <small>{positionSizing.valid
            ? `${Number(positionSizing.contractUnits).toLocaleString(undefined, { maximumFractionDigits: 6 })} contract units · risk ${formatCurrency(positionSizing.riskAmount, accountSettings.currency)}`
            : replayActive ? positionSizing.error : 'Start replay and configure instrument specifications.'}</small>
        </div>
        <div className="backtest-position-summary">
          <span>Risk per lot</span>
          <strong>{positionSizing.valid ? formatCurrency(positionSizing.riskPerLot, accountSettings.currency) : '—'}</strong>
          <small>Entry-to-Stop Loss distance using configured tick values.</small>
        </div>
      </div>

      {!riskBudget.valid && replayActive && positionSizingMode === 'auto' && <p className="backtest-account-warning" role="alert">{riskBudget.error}</p>}
      {tradeSetup.valid && positionSizing.valid && riskLimitViolations.length > 0 && <ul className="backtest-account-warning" role="alert">
        {riskLimitViolations.map((violation) => <li key={violation}>{violation}</li>)}
      </ul>}
      {!executionCostsValid && <p className="backtest-account-warning" role="alert">Execution costs must be finite values greater than or equal to zero.</p>}
      {protectionError && <p className="backtest-account-warning" role="alert">{protectionError}</p>}

      {latestVisibleCandle && <p className="backtest-trade-current-candle">
        Current visible candle: {new Date(latestVisibleCandle.time * 1000).toLocaleString()} · Entry defaults to its close.
      </p>}

      <div className="backtest-trade-statistics" aria-label="Simulated trade statistics">
        {statisticsItems.map((item) => <div className="backtest-trade-stat" key={item.label}>
          <span>{item.label}</span>
          <strong className={item.className || ''}>{item.value}</strong>
        </div>)}
      </div>

      <details id="backtest-panel-open-trades" className="backtest-workspace-details backtest-open-position-panel" open>
      <summary>Open positions <span>{openTrades.length}</span></summary>
      <div className="backtest-trade-list">
        <div className="backtest-trade-list-heading">
          <h5>Open simulated positions</h5>
          <span>Visible replay candles only</span>
        </div>
        <div className="backtest-record-filters">
          <label className="backtest-record-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" aria-label="Search open positions" placeholder="Search symbol or strategy" value={openTradeSearch} onChange={(event) => setOpenTradeSearch(event.target.value)} />
          </label>
          <label className="backtest-record-sort">
            <span>Sort</span>
            <select aria-label="Sort open positions" value={openTradeSort} onChange={(event) => setOpenTradeSort(event.target.value)}>
              <option value="newest">Newest entry</option>
              <option value="oldest">Oldest entry</option>
              <option value="symbol">Symbol</option>
            </select>
          </label>
        </div>
        {openTrades.length ? <ul>
          {openTrades.map((trade) => {
            const isEditing = editingTradeId === trade.id && editTradeValues !== null
            const floatingPnl = calculateFloatingPnl(trade, latestVisibleCandle?.close ?? trade.entry)
            const editSetup = isEditing
              ? getTradeSetup(trade.side, editTradeValues.entry, editTradeValues.stopLoss, editTradeValues.takeProfit)
              : null
            const editSizing = isEditing && editSetup?.valid
              ? calculatePositionSizing({
                side: trade.side,
                entry: editTradeValues.entry,
                stopLoss: editTradeValues.stopLoss,
                riskBudget: trade.riskBudget,
                mode: trade.positionSizingMode || 'manual',
                manualSize: trade.manualPositionSize ?? trade.positionSize,
                instrumentSpec: trade.instrumentSpec,
              })
              : null
            const statusLabel = trade.exitType === 'MANUAL' && trade.status === 'CLOSED'
              ? 'BREAK EVEN'
              : trade.status
            const targetSummary = trade.takeProfitTargets
              .map((target, index) => `TP${index + 1} ${formatTradePrice(target.price)} (${target.closePercent}%)`)
              .join(' · ')
            return <li key={trade.id} className="backtest-trade-row">
              <div className="backtest-trade-row-main">
                <span className={`backtest-trade-status ${trade.status.toLowerCase()}`}>{statusLabel}</span>
                <strong className={trade.side === 'buy' ? 'buy' : 'sell'}>{trade.side.toUpperCase()}</strong>
                <span>Symbol {trade.symbol || 'Unspecified'}</span>
                <span>Strategy {trade.strategy || 'Unspecified'}</span>
                <span>Entry {formatTradePrice(trade.entry)}</span>
                <span>Current {formatTradePrice(latestVisibleCandle?.close ?? trade.entry)}</span>
                <span>Active SL {formatTradePrice(trade.activeStopLoss)}</span>
                <span>{trade.rr.toFixed(2)}R</span>
                <span>Original {Number(trade.positionSize).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</span>
                <span>Remaining {Number(trade.remainingQuantity).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</span>
                <span>Closed {Number(trade.closedQuantity).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</span>
                {trade.cancelledQuantity > 0 && <span>Cancelled {Number(trade.cancelledQuantity).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</span>}
                <span>Risk {formatCurrency(trade.riskAmount, trade.accountCurrency || accountSettings.currency)}</span>
                <span className={`backtest-trade-pnl${floatingPnl > 0 ? ' profit' : floatingPnl < 0 ? ' loss' : ''}`}>
                  Floating {floatingPnl === null ? '—' : formatSignedPnl(floatingPnl, trade.accountCurrency || accountSettings.currency)}
                </span>
                <span className="backtest-trade-target-summary">{targetSummary}</span>
                <span>Break-even {trade.breakEvenActivated ? 'active' : trade.breakEvenSettings?.enabled ? 'armed' : 'off'}</span>
                <span>Trailing SL {trade.trailingActive ? 'active' : trade.trailingStopSettings?.enabled ? 'armed' : 'off'}</span>
                <span className={`backtest-trade-pnl${trade.grossPnl > 0 ? ' profit' : trade.grossPnl < 0 ? ' loss' : ''}`}>
                  Gross {formatSignedPnl(trade.grossPnl, accountSettings.currency)}
                </span>
                <span>Costs {formatCurrency(trade.totalCosts, accountSettings.currency)}</span>
                <small className="backtest-trade-cost-breakdown">
                  Spread {formatCurrency(trade.costs.spread, trade.accountCurrency || accountSettings.currency)}
                  {' · '}Commission {formatCurrency(trade.costs.commission, trade.accountCurrency || accountSettings.currency)}
                  {' · '}Slippage {formatCurrency(trade.costs.slippage, trade.accountCurrency || accountSettings.currency)}
                </small>
                <span className={`backtest-trade-pnl${trade.netPnl > 0 ? ' profit' : trade.netPnl < 0 ? ' loss' : ''}`}>
                  Net {formatSignedPnl(trade.netPnl, accountSettings.currency)}
                </span>
                <time dateTime={new Date(trade.entryTime * 1000).toISOString()}>
                  Entry {new Date(trade.entryTime * 1000).toLocaleString()}
                </time>
                {trade.exitPrice !== null && <span>Exit {formatTradePrice(trade.exitPrice)}</span>}
                {trade.exitTime !== null && <time dateTime={new Date(trade.exitTime * 1000).toISOString()}>
                  Exit {new Date(trade.exitTime * 1000).toLocaleString()}
                </time>}
              </div>
              {trade.status === 'OPEN' && <div className="backtest-trade-row-actions">
                <button
                  type="button"
                  disabled={trade.breakEvenActivated || isPlaying || loading}
                  title={trade.breakEvenActivated ? 'Break-even is already active for this trade.' : undefined}
                  onClick={() => moveTradeToBreakEven(trade.id)}
                >Move SL to break-even</button>
                <button
                  type="button"
                  disabled={isPlaying || loading}
                  onClick={() => isEditing ? cancelTradeEdit() : beginTradeEdit(trade)}
                >{isEditing ? 'Cancel edit' : 'Edit levels'}</button>
                <button
                  type="button"
                  disabled={isPlaying || loading}
                  onClick={() => closeTradeManually(trade.id)}
                >Close at candle close</button>
                <button
                  type="button"
                  className="backtest-trade-cancel-row"
                  disabled={trade.closedQuantity > 0 || isPlaying || loading}
                  title={trade.closedQuantity > 0 ? 'A partially executed position cannot be cancelled; close the remaining size instead.' : undefined}
                  onClick={() => cancelTrade(trade.id)}
                >{trade.closedQuantity > 0 ? 'Cancel unavailable after partial fill' : 'Cancel trade'}</button>
              </div>}
              {isEditing && <form
                className="backtest-trade-edit-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  commitTradeEdit(trade.id, editTradeValues)
                }}
              >
                <div className="backtest-trade-edit-fields">
                  {[
                    ['entry', 'Entry'],
                    ['stopLoss', 'Stop Loss'],
                    ['takeProfit', 'Take Profit'],
                  ].map(([field, label]) => <label className="backtest-trade-field" key={field}>
                    <span>{label}</span>
                    <input
                      type="number"
                      step="any"
                      value={editTradeValues[field]}
                      disabled={isPlaying || loading}
                      onChange={(event) => setEditTradeValues((current) => ({ ...current, [field]: event.target.value }))}
                    />
                  </label>)}
                  <div className="backtest-trade-risk-reward">
                    <span>Updated risk-to-reward</span>
                    <strong>{editSetup?.valid ? `${editSetup.rr.toFixed(2)}R` : '—'}</strong>
                    <small>{editSetup?.valid && editSizing?.valid
                      ? `${formatCurrency(editSizing.riskAmount, trade.accountCurrency || accountSettings.currency)} risk · ${Number(editSizing.positionSize).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots; revealed candles will be re-evaluated.`
                      : editSetup?.error || editSizing?.error}</small>
                  </div>
                </div>
                <div className="backtest-trade-edit-actions">
                  <button type="submit" className="backtest-trade-place" disabled={!editSetup?.valid || isPlaying || loading}>
                    Save changes
                  </button>
                  <button type="button" onClick={cancelTradeEdit}>Discard</button>
                  <span>Drag a visible price line to adjust its level.</span>
                </div>
              </form>}
              {trade.history.length > 0 && <details className="backtest-trade-history">
                <summary>Execution history ({trade.history.length})</summary>
                <ol>
                  {trade.history.map((event, index) => <li key={`${event.type}-${event.time}-${index}`}>
                    <time dateTime={new Date(event.time * 1000).toISOString()}>
                      {new Date(event.time * 1000).toLocaleString()}
                    </time>
                    <strong>{getHistoryLabel(event.type)}</strong>
                    {event.price !== undefined && <span>{formatTradePrice(event.price)}</span>}
                    {event.quantity !== undefined && <span>{Number(event.quantity).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</span>}
                    {event.closePercent !== undefined && <span>{event.closePercent}% of original size</span>}
                    {event.oldStopLoss !== undefined && event.changed && <small>SL {formatTradePrice(event.oldStopLoss)} → {formatTradePrice(event.stopLoss)}</small>}
                    {event.grossPnl !== undefined && <small>
                      Gross {formatSignedPnl(event.grossPnl, trade.accountCurrency || accountSettings.currency)}
                      {' · '}Spread {formatCurrency(event.costs.spread, trade.accountCurrency || accountSettings.currency)}
                      {' · '}Commission {formatCurrency(event.costs.commission, trade.accountCurrency || accountSettings.currency)}
                      {' · '}Slippage {formatCurrency(event.costs.slippage, trade.accountCurrency || accountSettings.currency)}
                      {' · '}Net {formatSignedPnl(event.netPnl, trade.accountCurrency || accountSettings.currency)}
                    </small>}
                    {event.type.startsWith('BREAK_EVEN') && !event.changed && <small>Stop Loss was already at a more protective level.</small>}
                    {event.type === 'EDIT' && <small>
                      Entry {formatTradePrice(event.entry)} · SL {formatTradePrice(event.stopLoss)} · TP {formatTradePrice(event.takeProfit)} · {event.rr.toFixed(2)}R
                    </small>}
                  </li>)}
                </ol>
              </details>}
            </li>
          })}
        </ul> : <div className="backtest-panel-empty">
          {replayActive ? 'No open simulated positions at this replay point.' : 'Start replay and place a simulated trade to track an open position.'}
        </div>}
      </div>
      </details>

      <details id="backtest-panel-trade-history" className="backtest-workspace-details">
        <summary>Trade history <span>{tradeHistory.length}</span></summary>
        <div className="backtest-trade-history-panel">
          <p>Closed trades appear after their exit, and cancellations appear after the cancellation action becomes visible in replay.</p>
          <div className="backtest-record-filters">
            <label className="backtest-record-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" aria-label="Search trade history" placeholder="Search symbol or strategy" value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} />
            </label>
            <label className="backtest-record-sort"><span>Status</span><select aria-label="Filter trade history by status" value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)}>
              <option value="all">All statuses</option>
              <option value="WIN">Wins</option>
              <option value="LOSS">Losses</option>
              <option value="CLOSED">Breakeven / manual close</option>
              <option value="CANCELLED">Cancelled</option>
            </select></label>
            <label className="backtest-record-sort"><span>Side</span><select aria-label="Filter trade history by side" value={historySide} onChange={(event) => setHistorySide(event.target.value)}>
              <option value="all">BUY and SELL</option>
              <option value="buy">BUY</option>
              <option value="sell">SELL</option>
            </select></label>
            <label className="backtest-record-sort"><span>Sort</span><select aria-label="Sort trade history" value={historySort} onChange={(event) => setHistorySort(event.target.value)}>
              <option value="newest">Newest entry</option>
              <option value="oldest">Oldest entry</option>
              <option value="pnl-high">Highest net P&amp;L</option>
              <option value="pnl-low">Lowest net P&amp;L</option>
              <option value="symbol">Symbol</option>
            </select></label>
          </div>
          {tradeHistory.length ? <div className="backtest-history-table-scroll"><table className="backtest-history-table">
            <thead><tr><th>Market</th><th>Direction</th><th>Entry</th><th>Exit</th><th>Position</th><th>Gross P&amp;L</th><th>Costs</th><th>Net P&amp;L</th><th>Duration</th><th>Result</th></tr></thead>
            <tbody>{tradeHistory.map((trade) => {
              const duration = trade.exitTime === null ? null : Math.max(0, trade.exitTime - trade.entryTime)
              return <tr key={trade.id}>
                <td>{trade.symbol || 'Unspecified'}<small>{trade.strategy || 'Unspecified'}</small></td>
                <td><span className={`backtest-trade-side-badge ${trade.side}`}>{trade.side.toUpperCase()}</span></td>
                <td><time dateTime={new Date(trade.entryTime * 1000).toISOString()}>{new Date(trade.entryTime * 1000).toLocaleString()}</time><small>{formatTradePrice(trade.entry)}</small></td>
                <td>{trade.exitTime !== null ? <><time dateTime={new Date(trade.exitTime * 1000).toISOString()}>{new Date(trade.exitTime * 1000).toLocaleString()}</time><small>{formatTradePrice(trade.exitPrice)}</small></> : '—'}</td>
                <td>{Number(trade.positionSize).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots</td>
                <td>{formatSignedPnl(trade.grossPnl, trade.accountCurrency || accountSettings.currency)}</td>
                <td>{formatCurrency(trade.totalCosts, trade.accountCurrency || accountSettings.currency)}</td>
                <td className={trade.netPnl > 0 ? 'profit' : trade.netPnl < 0 ? 'loss' : ''}>{formatSignedPnl(trade.netPnl, trade.accountCurrency || accountSettings.currency)}</td>
                <td>{duration === null ? '—' : formatAnalyticsDuration(duration)}</td>
                <td><span className={`backtest-trade-status ${trade.status.toLowerCase()}`}>{trade.status === 'CLOSED' ? 'BREAKEVEN' : trade.status}</span></td>
              </tr>
            })}</tbody>
          </table></div> : <div className="backtest-panel-empty">{replayActive ? 'No closed or cancelled positions match these filters.' : 'Start replay to reveal trade history.'}</div>}
        </div>
      </details>

      <details id="backtest-panel-analytics" className="backtest-workspace-details">
      <summary>Performance analytics</summary>
      <section className="backtest-analytics" aria-labelledby="backtest-analytics-title">
        <div className="backtest-analytics-heading">
          <div>
            <span className="eyebrow">REPLAY-ONLY REPORTING</span>
            <h4 id="backtest-analytics-title">Simulated performance analytics</h4>
            <p>Every metric below uses simulated trades and executions visible at the current replay position.</p>
          </div>
          <button type="button" onClick={() => setAnalyticsFilters(DEFAULT_ANALYTICS_FILTERS)}>Reset filters</button>
        </div>

        <div className="backtest-analytics-filters" aria-label="Performance analytics filters">
          <label className="backtest-trade-field">
            <span>Symbol</span>
            <select value={analyticsFilters.symbol} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, symbol: event.target.value }))}>
              <option value="all">All symbols</option>
              {analyticsSymbols.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
            </select>
          </label>
          <label className="backtest-trade-field">
            <span>Strategy</span>
            <select value={analyticsFilters.strategy} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, strategy: event.target.value }))}>
              <option value="all">All strategies</option>
              {analyticsStrategies.map((strategy) => <option key={strategy} value={strategy}>{strategy}</option>)}
            </select>
          </label>
          <label className="backtest-trade-field">
            <span>Direction</span>
            <select value={analyticsFilters.side} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, side: event.target.value }))}>
              <option value="all">BUY and SELL</option>
              <option value="buy">BUY</option>
              <option value="sell">SELL</option>
            </select>
          </label>
          <label className="backtest-trade-field">
            <span>Session</span>
            <select value={analyticsFilters.session} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, session: event.target.value }))}>
              <option value="all">All sessions</option>
              {['Asia', 'London', 'New York', 'Custom', 'Outside sessions'].map((session) => <option key={session} value={session}>{session}</option>)}
            </select>
          </label>
          <label className="backtest-trade-field">
            <span>Trade status</span>
            <select value={analyticsFilters.status} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, status: event.target.value }))}>
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
              <option value="WIN">Wins</option>
              <option value="LOSS">Losses</option>
              <option value="CLOSED">Breakeven / manual close</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </label>
          <label className="backtest-trade-field">
            <span>Entry date from</span>
            <input type="date" value={analyticsFilters.dateFrom} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, dateFrom: event.target.value }))} />
          </label>
          <label className="backtest-trade-field">
            <span>Entry date to</span>
            <input type="date" value={analyticsFilters.dateTo} onChange={(event) => setAnalyticsFilters((current) => ({ ...current, dateTo: event.target.value }))} />
          </label>
          <label className="backtest-trade-field">
            <span>Timezone (IANA)</span>
            <input type="text" value={analyticsTimeZone} placeholder="UTC" onChange={(event) => setAnalyticsTimeZone(event.target.value)} />
          </label>
          <label className="backtest-trade-field">
            <span>Custom session start</span>
            <input type="time" value={customSession.start} onChange={(event) => setCustomSession((current) => ({ ...current, start: event.target.value }))} />
          </label>
          <label className="backtest-trade-field">
            <span>Custom session end</span>
            <input type="time" value={customSession.end} onChange={(event) => setCustomSession((current) => ({ ...current, end: event.target.value }))} />
          </label>
        </div>
        <p className="backtest-analytics-policy">
          Date filters use entry dates. Daily and monthly P&amp;L assign each completed position's aggregated net result to its final exit date; partial fills on still-open trades remain in realized/account curves but not period totals until closure.
          Completed-trade win rates use final exit time.
          All calendar and session boundaries use {analyticsTimeZone || 'the selected timezone'}. Session overlap priority is Custom, New York, London, then Asia.
          Sessions use Asia 00:00–09:00, London 08:00–17:00, New York 13:00–22:00, plus the custom interval; other times are outside sessions.
          Positions are counted once after all partial exits; profit factor uses positive versus absolute negative completed net P&amp;L. When no losses exist, it displays ∞.
          Recovery factor is total realized net P&amp;L divided by maximum equity drawdown.
        </p>
        {!performanceAnalytics.valid && <p className="backtest-analytics-error" role="alert">{performanceAnalytics.error}</p>}

        {performanceAnalytics.valid && <>
          <section className="backtest-analytics-section" aria-labelledby="backtest-analytics-overview">
            <div className="backtest-analytics-section-heading">
              <h5 id="backtest-analytics-overview">Performance overview</h5>
              <span>Partial exits aggregate into one completed position. Net results include costs.</span>
            </div>
            <div className="backtest-analytics-metrics">
              {analyticsMetricItems.map((item) => <div className="backtest-analytics-metric" key={item.label}>
                <span>{item.label}</span>
                <strong className={item.className || ''}>{item.value}</strong>
              </div>)}
            </div>
          </section>

          <section className="backtest-analytics-section" aria-labelledby="backtest-analytics-curves">
            <div className="backtest-analytics-section-heading">
              <h5 id="backtest-analytics-curves">Equity, balance and drawdown</h5>
              <span>Drawdown is peak-to-current replay equity (balance plus floating P&amp;L); average drawdown is the mean of nonzero visible-candle readings.</span>
            </div>
            <div className="backtest-analytics-chart-grid">
              <AnalyticsCurveCard title="Account equity" description="Balance plus floating P&L" points={analyticsCurve} field="equity" currency={accountSettings.currency} timeZone={analyticsTimeZone} color="var(--purple)" />
              <AnalyticsCurveCard title="Account balance" description="Realized balance after costs" points={analyticsCurve} field="balance" currency={accountSettings.currency} timeZone={analyticsTimeZone} color="var(--profit)" />
              <AnalyticsCurveCard title="Drawdown" description="Peak equity less current equity" points={analyticsCurve} field="drawdown" currency={accountSettings.currency} timeZone={analyticsTimeZone} color="var(--loss)" />
              <AnalyticsCurveCard title="Cumulative net P&L" description="Realized balance change from start" points={analyticsCurve} field="cumulativeNetPnl" currency={accountSettings.currency} timeZone={analyticsTimeZone} color="var(--purple)" />
            </div>
          </section>

          <section className="backtest-analytics-section" aria-labelledby="backtest-analytics-periods">
            <div className="backtest-analytics-section-heading">
              <h5 id="backtest-analytics-periods">Monthly and daily results</h5>
              <span>Execution P&amp;L includes partial fills; a completed position is counted once in its final exit period.</span>
            </div>
            <div className="backtest-analytics-table-grid">
              <AnalyticsTable title="Monthly performance" rows={performanceAnalytics.monthlyPerformance} columns={periodColumns} />
              <AnalyticsTable title="Daily performance" rows={performanceAnalytics.dailyPerformance} columns={periodColumns} />
            </div>
          </section>

          <section className="backtest-analytics-section" aria-labelledby="backtest-analytics-groups">
            <div className="backtest-analytics-section-heading">
              <h5 id="backtest-analytics-groups">Strategy and symbol analysis</h5>
              <span>Net P&amp;L includes realized partial fills; win rates, profit factor and average result use completed positions. Restore All to compare groups.</span>
            </div>
            <div className="backtest-analytics-table-grid">
              <AnalyticsTable title="Performance by strategy" rows={performanceAnalytics.byStrategy} columns={strategyColumns} />
              <AnalyticsTable title="Performance by symbol" rows={performanceAnalytics.bySymbol} columns={symbolColumns} />
            </div>
          </section>

          <section className="backtest-analytics-section" aria-labelledby="backtest-analytics-sessions">
            <div className="backtest-analytics-section-heading">
              <h5 id="backtest-analytics-sessions">Trading sessions</h5>
              <span>Each position is assigned to one session using its entry time in the selected timezone.</span>
            </div>
            <AnalyticsTable title="Performance by session" rows={performanceAnalytics.bySession} columns={sessionColumns} />
          </section>

          <section className="backtest-analytics-section" aria-labelledby="backtest-analytics-behavior">
            <div className="backtest-analytics-section-heading">
              <h5 id="backtest-analytics-behavior">Trade behavior</h5>
              <span>Hourly and weekday results are grouped by final exit timestamp. Candle excursions use only revealed OHLC ranges, not inferred intrabar paths.</span>
            </div>
            <div className="backtest-analytics-table-grid">
              <AnalyticsTable title="Long versus short" rows={performanceAnalytics.longShort} columns={behaviorColumns} />
              <AnalyticsTable title="Risk/reward distribution" rows={performanceAnalytics.riskRewardDistribution} columns={[
                { label: 'R:R range', field: 'label' },
                { label: 'Completed trades', field: 'tradeCount' },
              ]} />
              <AnalyticsTable title="Trade duration distribution" rows={performanceAnalytics.durationDistribution} columns={[
                { label: 'Duration', field: 'label' },
                { label: 'Completed trades', field: 'tradeCount' },
              ]} />
              <AnalyticsTable title="Hour of day" rows={performanceAnalytics.hourOfDayPerformance} columns={behaviorColumns} />
              <AnalyticsTable title="Day of week" rows={performanceAnalytics.dayOfWeekPerformance} columns={behaviorColumns} />
            </div>
            <div className="backtest-analytics-excursions">
              <div><span>Average max adverse excursion</span><strong>{performanceAnalytics.excursions.averageAdverseExcursion === null ? '—' : formatTradePrice(performanceAnalytics.excursions.averageAdverseExcursion)}</strong></div>
              <div><span>Largest max adverse excursion</span><strong>{performanceAnalytics.excursions.largestAdverseExcursion === null ? '—' : formatTradePrice(performanceAnalytics.excursions.largestAdverseExcursion)}</strong></div>
              <div><span>Average max favorable excursion</span><strong>{performanceAnalytics.excursions.averageFavorableExcursion === null ? '—' : formatTradePrice(performanceAnalytics.excursions.averageFavorableExcursion)}</strong></div>
              <div><span>Largest max favorable excursion</span><strong>{performanceAnalytics.excursions.largestFavorableExcursion === null ? '—' : formatTradePrice(performanceAnalytics.excursions.largestFavorableExcursion)}</strong></div>
            </div>
          </section>
        </>}
      </section>
      </details>

      <details id="backtest-panel-executions" className="backtest-workspace-details">
        <summary>Execution history <span>{executionHistory.length}</span></summary>
        <div className="backtest-execution-history-panel">
          <p>Every listed fill and adjustment was derived from candles visible at the current replay position.</p>
          <div className="backtest-record-filters">
            <label className="backtest-record-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" aria-label="Search execution history" placeholder="Search symbol or strategy" value={executionSearch} onChange={(event) => setExecutionSearch(event.target.value)} />
            </label>
            <label className="backtest-record-sort"><span>Execution</span><select aria-label="Filter execution history" value={executionType} onChange={(event) => setExecutionType(event.target.value)}>
              <option value="all">All executions</option>
              {['ENTRY', 'EDIT', 'STOP_LOSS', 'TAKE_PROFIT', 'PARTIAL_TAKE_PROFIT', 'BREAK_EVEN_AUTO', 'BREAK_EVEN_MANUAL', 'TRAILING_STOP', 'MANUAL_CLOSE', 'CANCEL'].map((type) => <option key={type} value={type}>{getHistoryLabel(type)}</option>)}
            </select></label>
          </div>
          {executionHistory.length ? <div className="backtest-history-table-scroll"><table className="backtest-history-table">
            <thead><tr><th>Time</th><th>Market</th><th>Side</th><th>Execution</th><th>Price</th><th>Quantity</th><th>Net P&amp;L</th></tr></thead>
            <tbody>{executionHistory.map((event, index) => <tr key={`${event.tradeId}-${event.type}-${event.time}-${index}`}>
              <td><time dateTime={new Date(event.time * 1000).toISOString()}>{new Date(event.time * 1000).toLocaleString()}</time></td>
              <td>{event.symbol}<small>{event.strategy}</small></td>
              <td><span className={`backtest-trade-side-badge ${event.side}`}>{event.side.toUpperCase()}</span></td>
              <td>{getHistoryLabel(event.type)}</td>
              <td>{event.price === undefined ? '—' : formatTradePrice(event.price)}</td>
              <td>{event.quantity === undefined ? '—' : `${Number(event.quantity).toLocaleString(undefined, { maximumFractionDigits: 6 })} lots`}</td>
              <td>{event.netPnl === undefined ? '—' : formatSignedPnl(event.netPnl, accountSettings.currency)}</td>
            </tr>)}</tbody>
          </table></div> : <div className="backtest-panel-empty">{replayActive ? 'No executions match these filters yet.' : 'Start replay to reveal execution history.'}</div>}
        </div>
      </details>
    </section>
  </section>
}
