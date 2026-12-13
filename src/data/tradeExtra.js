import { tradeWeekdaySelections, tradingMonths } from '../utils/tradingWeekdays.js'

const tradeExtraFields = [
  'date',
  'tradingWeekday',
  'tradingMonth',
  'mistakes',
  'setupUsed',
  'confluencesObserved',
  'mostImportantConfluence',
  'outcome',
  'pointValue',
  'pnlOverride',
  'resultOverride',
  'status',
  'rMultiple',
  'tag',
  'quantity',
  'contractExpiry',
  'contractMultiplier',
  'tickSize',
  'tickValue',
  'plannedStopLoss',
  'plannedTakeProfit',
  'setupGrade',
  'confidence',
  'emotionBefore',
  'emotionAfter',
  'marketCondition',
  'timeframe',
  'lessonLearned',
  'takeAgain',
  'bestPriceReached',
  'worstPriceReached',
]

const arrayFields = new Set(['mistakes', 'confluencesObserved'])
const selectionFields = {
  tradingWeekday: new Set(tradeWeekdaySelections),
  tradingMonth: new Set(tradingMonths),
}
const numericFields = new Set([
  'pointValue',
  'pnlOverride',
  'rMultiple',
  'quantity',
  'contractMultiplier',
  'tickSize',
  'tickValue',
  'plannedStopLoss',
  'plannedTakeProfit',
  'confidence',
  'bestPriceReached',
  'worstPriceReached',
])

export function tradeExtraFromRow(extra, legacyMetadata = {}) {
  const result = {}
  const stored = extra && typeof extra === 'object' && !Array.isArray(extra) ? extra : {}
  for (const field of tradeExtraFields) {
    let value
    if (Object.prototype.hasOwnProperty.call(stored, field)) value = stored[field]
    else if (Object.prototype.hasOwnProperty.call(legacyMetadata, field)) value = legacyMetadata[field]
    else continue

    if (numericFields.has(field) && value !== null && value !== '') {
      const numeric = Number(value)
      if (!Number.isNaN(numeric)) value = numeric
    } else if (selectionFields[field]) {
      value = selectionFields[field].has(value) ? value : ''
    } else if (arrayFields.has(field)) {
      value = Array.isArray(value)
        ? field === 'confluencesObserved' ? value.filter((item) => typeof item === 'string') : value
        : []
    }
    result[field] = value
  }
  return result
}

export function tradeExtraToRow(trade) {
  const extra = {}
  if (!trade || typeof trade !== 'object') return extra

  for (const field of tradeExtraFields) {
    if (trade[field] === undefined) continue
    let value = trade[field]
    if (numericFields.has(field)) {
      if (value === '') value = null
      else if (value !== null) {
        const numeric = Number(value)
        value = Number.isFinite(numeric) ? numeric : null
      }
    } else if (selectionFields[field]) {
      value = selectionFields[field].has(value) ? value : ''
    } else if (arrayFields.has(field)) {
      value = Array.isArray(value)
        ? field === 'confluencesObserved' ? value.filter((item) => typeof item === 'string') : value
        : []
    }
    extra[field] = value
  }
  return extra
}
