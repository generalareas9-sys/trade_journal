import { format, isValid, parseISO } from 'date-fns'
import { calculateStats } from './trading.js'

export const tradingWeekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']

export function getTradeWeekday(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const parsedDate = parseISO(date)
  return isValid(parsedDate) && format(parsedDate, 'yyyy-MM-dd') === date
    ? format(parsedDate, 'EEEE')
    : null
}

export function calculateWeekdayPerformance(trades) {
  const validTrades = Array.isArray(trades) ? trades : []
  const weekdayTrades = new Map(tradingWeekdays.map((weekday) => [weekday, []]))

  validTrades.forEach((trade) => {
    const weekday = getTradeWeekday(trade?.date)
    if (weekdayTrades.has(weekday)) weekdayTrades.get(weekday).push(trade)
  })

  return tradingWeekdays.map((weekday) => {
    const items = weekdayTrades.get(weekday)
    if (!items.length) {
      return {
        weekday,
        trades: 0,
        winRate: null,
        netPnl: null,
        profitFactor: null,
        averagePnl: null,
      }
    }

    const stats = calculateStats(items)
    return {
      weekday,
      trades: items.length,
      winRate: stats.winRate,
      netPnl: stats.netPnl,
      profitFactor: stats.profitFactor,
      averagePnl: stats.netPnl / items.length,
    }
  })
}
