import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { format } from 'date-fns'
import { BookOpen, Brain, CalendarDays, CalendarRange, Camera, Check, ClipboardCheck, Crosshair, Target, TrendingUp, X } from 'lucide-react'
import { STRATEGIES } from '../data/mockData'
import { calculateTradePnl } from '../utils/trading'
import { tradeWeekdaySelections, tradingMonths } from '../utils/tradingWeekdays'
import { useJournal } from '../hooks/useJournal'
import { useDraft } from '../hooks/useDraft'
import { useAuth } from '../context/AuthContext'
import { useLocation } from 'react-router-dom'
import { deleteScreenshot, uploadScreenshot } from '../data/storage'
import TradeDetailsFields from './TradeDetailsFields'
import './trade-confluences.css'

const symbolOptions = ['NQ', 'EURUSD', 'XAUUSD', 'AAPL', 'BTCUSD']
const confluenceCategories = [
  {
    name: 'Market Structure',
    options: ['4H Trend', 'BOS (Break of Structure)', 'MSS (Market Structure Shift)', 'Liquidity Sweep'],
  },
  {
    name: 'Point of Interest (POI)',
    options: ['Fair Value Gap (FVG)', 'Order Block (OB)', 'Supply and Demand', 'Fibonacci', 'Premium / Discount'],
  },
  {
    name: 'Entry Confirmation',
    options: ['RSI', 'Candle Confirmation', 'Rejection', 'Volume Confirmation'],
  },
  {
    name: 'Trading Session',
    options: ['London', 'New York', 'London–New York Overlap'],
  },
]
const predefinedConfluences = new Set(confluenceCategories.flatMap((category) => category.options))

const createInitialForm = () => ({
  symbol: 'NQ',
  side: 'Long',
  date: format(new Date(), 'yyyy-MM-dd'),
  tradingWeekday: '',
  tradingMonth: '',
  time: '09:30',
  exitTime: '10:30',
  entry: '',
  exit: '',
  quantity: '1',
  contractExpiry: '',
  contractMultiplier: '',
  tickSize: '',
  tickValue: '',
  fees: '4.5',
  risk: '100',
  strategy: 'Opening Range',
  setupUsed: '',
  confluencesObserved: [],
  mostImportantConfluence: '',
  customConfluence: '',
  tag: '',
  mistakes: [],
  notes: '',
  session: 'New York',
  preAnalysis: 'No',
  followedRules: 'No',
  entryConditionMet: 'No',
  management: 'Set and forget',
  screenshotBefore: '',
  screenshotAfter: '',
  psychBefore: '',
  psychAfter: '',
  riskManagement: '',
  stopLossSystem: '',
  takeProfitSystem: '',
  exitCondition: 'Closed early',
  rrr: '',
  resultOverride: null,
  plannedStopLoss: '',
  plannedTakeProfit: '',
  setupGrade: '',
  confidence: '',
  emotionBefore: '',
  emotionAfter: '',
  marketCondition: '',
  timeframe: '',
  lessonLearned: '',
  takeAgain: '',
  bestPriceReached: '',
  worstPriceReached: '',
})

function normalizeTradeForm(value) {
  const form = { ...createInitialForm(), ...(value && typeof value === 'object' ? value : {}) }
  const confluencesObserved = [...new Set(Array.isArray(form.confluencesObserved)
    ? form.confluencesObserved.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
    : [])]
  return {
    ...form,
    tradingWeekday: tradeWeekdaySelections.includes(form.tradingWeekday) ? form.tradingWeekday : '',
    tradingMonth: tradingMonths.includes(form.tradingMonth) ? form.tradingMonth : '',
    setupUsed: typeof form.setupUsed === 'string' ? form.setupUsed : '',
    confluencesObserved,
    mostImportantConfluence: confluencesObserved.includes(form.mostImportantConfluence)
      ? form.mostImportantConfluence
      : '',
    customConfluence: typeof form.customConfluence === 'string' ? form.customConfluence : '',
  }
}

function formFromTrade(trade) {
  if (!trade) return createInitialForm()
  const localTime = (date) => {
    const value = new Date(date)
    return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`
  }
  return normalizeTradeForm({
    ...createInitialForm(),
    ...trade,
    date: trade.date,
    time: localTime(trade.openedAt),
    exitTime: localTime(trade.closedAt),
    quantity: String(trade.size ?? trade.quantity ?? ''),
    contractExpiry: trade.contractExpiry || '',
    contractMultiplier: trade.contractMultiplier ?? trade.pointValue ?? '',
    tickSize: trade.tickSize ?? '',
    tickValue: trade.tickValue ?? '',
    risk: String(trade.riskAmount ?? 0),
    fees: String(trade.fees ?? 0),
    resultOverride: trade.resultOverride ?? null,
    rrr: trade.rrr ?? '',
  })
}

export default function AddTradeModal() {
  const { addTradeOpen, setAddTradeOpen, addTrade, updateTrade, editingTrade, setEditingTrade, trades = [] } = useJournal()
  const { user } = useAuth()
  const location = useLocation()
  const draft = useDraft(`add-trade-${editingTrade?.id || 'new'}`, { form: formFromTrade(editingTrade), section: 'trade-basics' })
  const [form, setFormState] = useState(createInitialForm)
  const [error, setError] = useState('')
  const [validation, setValidation] = useState({})
  const [screenshotFiles, setScreenshotFiles] = useState({ before: null, after: null })
  const [uploadingScreenshots, setUploadingScreenshots] = useState({ before: false, after: false })
  const [screenshotErrors, setScreenshotErrors] = useState({ before: '', after: '' })
  const [persistedTradeId, setPersistedTradeId] = useState('')
  const [savingTrade, setSavingTrade] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [activeSection, setActiveSection] = useState('trade-basics')
  const modalRef = useRef(null)
  const requestCloseRef = useRef(null)
  const modalCloseRequestedRef = useRef(false)
  const modalStorageKey = `tradejournal:add-trade:${user?.id || 'anonymous'}:${location.pathname}`
  const setupOptions = useMemo(() => [...new Set(trades
    .map((trade) => trade.setupUsed)
    .filter((setup) => typeof setup === 'string' && setup.trim()))].sort((a, b) => a.localeCompare(b)).slice(0, 50), [trades])
  const confluenceOptions = useMemo(() => [...new Set(trades
    .flatMap((trade) => Array.isArray(trade.confluencesObserved) ? trade.confluencesObserved : [])
    .filter((value) => typeof value === 'string' && value.trim()))].sort((a, b) => a.localeCompare(b)).slice(0, 50), [trades])
  const setForm = useCallback((nextValue) => {
    setFormState(nextValue)
    draft.setValue((current) => ({
      ...current,
      form: typeof nextValue === 'function' ? nextValue(current.form) : nextValue,
    }))
  }, [draft.setValue])

  useEffect(() => {
    if (modalCloseRequestedRef.current) return
    let shouldOpen = false
    try {
      shouldOpen = window.sessionStorage.getItem(`${modalStorageKey}:open`) === 'true'
    } catch (storageError) {
      console.warn('Could not restore the Add Trade modal state:', storageError)
    }
    if (shouldOpen) setAddTradeOpen(true)
  }, [modalStorageKey, setAddTradeOpen, user?.id])

  useEffect(() => {
    if (!addTradeOpen) return
    if (addTradeOpen) {
      if (draft.hasDraft) {
        setFormState(normalizeTradeForm(draft.value.form))
      } else {
        setFormState(formFromTrade(editingTrade))
      }
      setError('')
      setValidation({})
      setScreenshotFiles({ before: null, after: null })
      setUploadingScreenshots({ before: false, after: false })
      setScreenshotErrors({ before: '', after: '' })
      setPersistedTradeId('')
      setSavingTrade(false)
    }
    try {
      window.sessionStorage.setItem(`${modalStorageKey}:open`, 'true')
    } catch (storageError) {
      console.warn('Could not save the Add Trade modal state:', storageError)
    }
  }, [addTradeOpen, editingTrade, draft.hasDraft, modalStorageKey])

  useEffect(() => {
    const modal = modalRef.current
    if (!addTradeOpen || !modal) return undefined
    try {
      const savedScroll = Number(window.sessionStorage.getItem(`${modalStorageKey}:scroll`) || 0)
      if (Number.isFinite(savedScroll)) modal.scrollTop = savedScroll
      const savedSection = window.sessionStorage.getItem(`${modalStorageKey}:section`)
      if (savedSection) setActiveSection(savedSection)
    } catch (storageError) {
      console.warn('Could not restore Add Trade scroll position:', storageError)
    }
    const saveScroll = () => {
      try {
        window.sessionStorage.setItem(`${modalStorageKey}:scroll`, String(modal.scrollTop))
      } catch (storageError) {
        console.warn('Could not save Add Trade scroll position:', storageError)
      }
    }
    modal.addEventListener('scroll', saveScroll, { passive: true })
    return () => modal.removeEventListener('scroll', saveScroll)
  }, [addTradeOpen, modalStorageKey])

  useEffect(() => {
    if (!addTradeOpen) return undefined
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (confirmClose) {
        setConfirmClose(false)
      } else {
        requestCloseRef.current?.()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [addTradeOpen, confirmClose])

  useEffect(() => {
    if (draft.hasDraft) {
      setFormState(normalizeTradeForm(draft.value.form))
      setActiveSection(draft.value.section || 'trade-basics')
    }
  }, [draft.hasDraft])

  if (!addTradeOpen) return null

  const setField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    setValidation((current) => ({ ...current, [key]: '' }))
    setError('')
  }

  const toggleConfluence = (value) => {
    setForm((current) => {
      const selected = Array.isArray(current.confluencesObserved) ? current.confluencesObserved : []
      const confluencesObserved = selected.includes(value)
        ? selected.filter((item) => item !== value)
        : [...selected, value]
      return {
        ...current,
        confluencesObserved,
        mostImportantConfluence: confluencesObserved.includes(current.mostImportantConfluence)
          ? current.mostImportantConfluence
          : '',
      }
    })
    setError('')
  }

  const addCustomConfluence = () => {
    const entered = form.customConfluence.trim().slice(0, 80)
    if (!entered) return
    const value = [...predefinedConfluences].find((item) => item.toLowerCase() === entered.toLowerCase()) || entered
    setForm((current) => {
      const selected = Array.isArray(current.confluencesObserved) ? current.confluencesObserved : []
      const duplicate = selected.some((item) => item.toLowerCase() === value.toLowerCase())
      return {
        ...current,
        confluencesObserved: duplicate ? selected : [...selected, value],
        customConfluence: '',
      }
    })
    setError('')
  }

  const changePriceInput = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    setValidation((current) => ({ ...current, [key]: '' }))
    setError('')
  }

  const closeModal = () => {
    modalCloseRequestedRef.current = true
    try {
      window.sessionStorage.setItem(`${modalStorageKey}:open`, 'false')
    } catch (storageError) {
      console.warn('Could not save the Add Trade modal state:', storageError)
    }
    setAddTradeOpen(false)
    setConfirmClose(false)
  }
  const formHasContent = Object.entries(form).some(([key, value]) => {
    if (/screenshot/i.test(key)) return false
    return JSON.stringify(value) !== JSON.stringify(createInitialForm()[key])
  }) || Object.values(screenshotFiles).some(Boolean)
  const requestClose = () => {
    if (formHasContent) {
      setConfirmClose(true)
      return
    }
    draft.clearDraft()
    closeModal()
  }
  requestCloseRef.current = requestClose
  const keepDraftAndClose = () => {
    closeModal()
  }
  const discardDraftAndClose = () => {
    draft.clearDraft({ form: createInitialForm(), section: 'trade-basics' })
    setFormState(createInitialForm())
    setActiveSection('trade-basics')
    closeModal()
  }
  const discardDraftAndContinue = () => {
    draft.clearDraft({ form: createInitialForm(), section: 'trade-basics' })
    setFormState(createInitialForm())
    setActiveSection('trade-basics')
    setConfirmClose(false)
    try {
      window.sessionStorage.setItem(`${modalStorageKey}:section`, 'trade-basics')
    } catch (storageError) {
      console.warn('Could not reset the Add Trade section:', storageError)
    }
  }

  const entry = Number(form.entry)
  const exit = Number(form.exit)
  const quantity = Number(form.quantity)
  const fees = Number(form.fees || 0)
  const contractMultiplier = form.contractMultiplier === '' ? undefined : Number(form.contractMultiplier)
  const hasPnlPreview = form.entry !== '' && form.exit !== '' && Number.isFinite(entry) && Number.isFinite(exit) && Number.isFinite(quantity) && quantity > 0 && Number.isFinite(fees) && fees >= 0
  const pnlPreview = hasPnlPreview ? calculateTradePnl({ symbol: form.symbol, side: form.side, entry, exit, size: quantity, fees, pointValue: contractMultiplier }) : 0
  const automaticResult = hasPnlPreview ? (pnlPreview > 0 ? 'Win' : pnlPreview < 0 ? 'Loss' : 'Breakeven') : ''
  const finalResult = form.resultOverride !== null ? form.resultOverride : automaticResult

  const setScreenshotFile = (kind, file) => {
    setScreenshotFiles((current) => ({ ...current, [kind]: file }))
    draft.setValue((current) => ({ ...current, hadScreenshots: Boolean(file) }))
    setScreenshotErrors((current) => ({ ...current, [kind]: '' }))
    if (!file) setField(kind === 'before' ? 'screenshotBefore' : 'screenshotAfter', '')
  }

  const uploadTradeScreenshot = async (kind, tradeId) => {
    const file = screenshotFiles[kind]
    if (!file) return true
    if (!user?.id) {
      setScreenshotErrors((current) => ({ ...current, [kind]: 'Sign in before uploading screenshots.' }))
      return false
    }
    setUploadingScreenshots((current) => ({ ...current, [kind]: true }))
    setScreenshotErrors((current) => ({ ...current, [kind]: '' }))
    const uploaded = await uploadScreenshot(user.id, tradeId, kind, file)
    if (uploaded.error) {
      setScreenshotErrors((current) => ({ ...current, [kind]: uploaded.error.message || 'Screenshot upload failed.' }))
      setUploadingScreenshots((current) => ({ ...current, [kind]: false }))
      return false
    }
    const field = kind === 'before' ? 'screenshotBefore' : 'screenshotAfter'
    const updated = await updateTrade(tradeId, { [field]: uploaded.path })
    if (updated?.error) {
      setScreenshotErrors((current) => ({ ...current, [kind]: updated.error.message || 'Could not save screenshot path.' }))
      setUploadingScreenshots((current) => ({ ...current, [kind]: false }))
      return false
    }
    setField(field, uploaded.path)
    setScreenshotFiles((current) => ({ ...current, [kind]: null }))
    setUploadingScreenshots((current) => ({ ...current, [kind]: false }))
    return true
  }

  const submit = async (event) => {
    event.preventDefault()
    if (savingTrade) return
    const symbol = form.symbol.trim()
    const date = form.date
    const parsedEntry = Number(form.entry)
    const parsedExit = Number(form.exit)
    const parsedQuantity = Number(form.quantity)
    const parsedMultiplier = form.contractMultiplier === '' ? null : Number(form.contractMultiplier)
    const parsedTickSize = form.tickSize === '' ? null : Number(form.tickSize)
    const parsedTickValue = form.tickValue === '' ? null : Number(form.tickValue)
    const parsedFees = Number(form.fees || 0)
    const risk = Number(form.risk || 0)
    const rrr = form.rrr === '' ? null : Number(form.rrr)

    const requiredErrors = {
      symbol: symbol ? '' : 'Choose a symbol.',
      date: date ? '' : 'Choose a date.',
      entry: Number.isFinite(parsedEntry) && parsedEntry > 0 ? '' : 'Enter an entry price greater than zero.',
      exit: Number.isFinite(parsedExit) && parsedExit > 0 ? '' : 'Enter an exit price greater than zero.',
      quantity: Number.isFinite(parsedQuantity) && parsedQuantity > 0 ? '' : 'Enter a position size greater than zero.',
      contractMultiplier: parsedMultiplier === null || (Number.isFinite(parsedMultiplier) && parsedMultiplier > 0) ? '' : 'Enter a contract multiplier greater than zero.',
      tickSize: parsedTickSize === null || (Number.isFinite(parsedTickSize) && parsedTickSize > 0) ? '' : 'Enter a tick size greater than zero.',
      tickValue: parsedTickValue === null || (Number.isFinite(parsedTickValue) && parsedTickValue > 0) ? '' : 'Enter a tick value greater than zero.',
    }
    setValidation(requiredErrors)
    if (Object.values(requiredErrors).some(Boolean)) {
      setError('Complete the required fields highlighted below.')
      return
    }
    if (!Number.isFinite(parsedEntry) || parsedEntry <= 0 || !Number.isFinite(parsedExit) || parsedExit <= 0) {
      setError('Entry and exit prices must be greater than zero.')
      return
    }
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0) {
      setError('Position size must be greater than zero.')
      return
    }
    if (!Number.isFinite(parsedFees) || parsedFees < 0 || !Number.isFinite(risk) || risk < 0) {
      setError('Fees and risk amount must be zero or greater.')
      return
    }
    if (rrr !== null && (!Number.isFinite(rrr) || rrr < 0)) {
      setError('RRR must be a number greater than or equal to zero.')
      return
    }
    if (form.resultOverride !== null && !form.resultOverride) {
      setError('Choose a manual result or reset to auto.')
      return
    }

    const openedAt = new Date(`${date}T${form.time || '09:30'}:00`)
    const closedAt = new Date(`${date}T${form.exitTime || form.time || '11:30'}:00`)
    if (Number.isNaN(openedAt.getTime()) || Number.isNaN(closedAt.getTime())) {
      setError('Enter a valid entry and exit time.')
      return
    }
    if (closedAt < openedAt) closedAt.setDate(closedAt.getDate() + 1)

    const normalizedPnl = calculateTradePnl({
      symbol,
      side: form.side,
      entry: parsedEntry,
      exit: parsedExit,
      size: parsedQuantity,
      fees: parsedFees,
      pointValue: parsedMultiplier === null ? undefined : parsedMultiplier,
    })
    const outcome = form.resultOverride !== null ? form.resultOverride : normalizedPnl > 0 ? 'Win' : normalizedPnl < 0 ? 'Loss' : 'Breakeven'
    const rMultiple = risk > 0 ? Number((normalizedPnl / risk).toFixed(2)) : 0

    const savedTrade = {
      date,
      tradingWeekday: form.tradingWeekday,
      tradingMonth: form.tradingMonth,
      openedAt: openedAt.toISOString(),
      closedAt: closedAt.toISOString(),
      symbol,
      side: form.side,
      entry: parsedEntry,
      exit: parsedExit,
      quantity: parsedQuantity,
      contractExpiry: form.contractExpiry,
      contractMultiplier: parsedMultiplier === null ? undefined : parsedMultiplier,
      pointValue: parsedMultiplier === null ? undefined : parsedMultiplier,
      tickSize: parsedTickSize === null ? undefined : parsedTickSize,
      tickValue: parsedTickValue === null ? undefined : parsedTickValue,
      pnl: normalizedPnl,
      fees: parsedFees,
      riskAmount: risk,
      rMultiple,
      rrr: rrr === null ? null : Number(rrr.toFixed(2)),
      resultOverride: form.resultOverride,
      strategy: form.strategy || 'Uncategorized',
      setupUsed: form.setupUsed.trim(),
      confluencesObserved: Array.isArray(form.confluencesObserved)
        ? form.confluencesObserved.filter((value) => typeof value === 'string')
        : [],
      mostImportantConfluence: Array.isArray(form.confluencesObserved)
        && form.confluencesObserved.includes(form.mostImportantConfluence)
        ? form.mostImportantConfluence
        : '',
      tag: form.tag || 'Manual entry',
      outcome,
      result: outcome,
      notes: form.notes || 'No notes added.',
      session: form.session,
      preAnalysis: form.preAnalysis,
      followedRules: form.followedRules,
      entryConditionMet: form.entryConditionMet,
      management: form.management,
      screenshotBefore: form.screenshotBefore,
      screenshotAfter: form.screenshotAfter,
      psychBefore: form.psychBefore,
      psychAfter: form.psychAfter,
      riskManagement: form.riskManagement,
      stopLossSystem: form.stopLossSystem,
      takeProfitSystem: form.takeProfitSystem,
      exitCondition: form.exitCondition,
      mistakes: form.mistakes,
      plannedStopLoss: form.plannedStopLoss,
      plannedTakeProfit: form.plannedTakeProfit,
      setupGrade: form.setupGrade,
      confidence: form.confidence,
      emotionBefore: form.emotionBefore,
      emotionAfter: form.emotionAfter,
      marketCondition: form.marketCondition,
      timeframe: form.timeframe,
      lessonLearned: form.lessonLearned,
      takeAgain: form.takeAgain,
      bestPriceReached: form.bestPriceReached,
      worstPriceReached: form.worstPriceReached,
    }
    setSavingTrade(true)
    try {
      let tradeId = persistedTradeId
      if (!tradeId) {
        const saved = editingTrade
          ? await updateTrade(editingTrade.id, savedTrade)
          : await addTrade(savedTrade)
        if (saved?.error) {
          setError(saved.error.message || 'Could not save the trade.')
          return
        }
        tradeId = saved?.data?.id || editingTrade?.id
        if (!tradeId) {
          setError('The trade was saved but its id could not be read. Please reload before retrying.')
          return
        }
        setPersistedTradeId(tradeId)
      } else if (editingTrade) {
        const updated = await updateTrade(tradeId, savedTrade)
        if (updated?.error) {
          setError(updated.error.message || 'Could not save the trade.')
          return
        }
      }
      if (editingTrade) {
        for (const kind of ['before', 'after']) {
          const field = kind === 'before' ? 'screenshotBefore' : 'screenshotAfter'
          const previousPath = editingTrade[field]
          if (previousPath && !previousPath.startsWith('data:') && !savedTrade[field] && !screenshotFiles[kind]) {
            const removed = await deleteScreenshot(previousPath)
            if (removed.error) console.warn('Could not delete removed trade screenshot from storage.', removed.error)
          }
        }
      }
      for (const kind of ['before', 'after']) {
        const success = await uploadTradeScreenshot(kind, tradeId)
        if (!success) return
      }
      draft.clearDraft()
      closeModal()
      if (editingTrade) setEditingTrade(null)
    } finally {
      setSavingTrade(false)
    }
  }

  const jumpToSection = (id) => {
    const target = document.getElementById(id)
    if (!target) return
    if (target instanceof HTMLDetailsElement) target.open = true
    target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  }
  const customSelectedConfluences = (Array.isArray(form.confluencesObserved) ? form.confluencesObserved : [])
    .filter((value) => !predefinedConfluences.has(value))

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) {
        if (confirmClose) setConfirmClose(false)
        else requestClose()
      }
    }}>
      <section className="trade-modal" role="dialog" aria-modal="true" aria-labelledby="add-trade-title" ref={modalRef}>
        <div className="modal-heading">
          <div>
            <span className="eyebrow">TRADE JOURNAL</span>
            <h2 id="add-trade-title">{editingTrade ? 'Edit trade' : 'Add a trade'}</h2>
            <p>Capture the details and keep your journal up to date.</p>
          </div>
          <div className="modal-heading-actions">
            {draft.savedAt && <small className="draft-saved-indicator"><Check size={13} />Draft saved {draft.formatDraftTime(draft.savedAt)}</small>}
            <button type="button" className="icon-button" onClick={requestClose} aria-label="Close"><X size={19} /></button>
          </div>
        </div>

        <form onSubmit={submit}>
          <nav className="trade-form-steps" aria-label="Trade form sections">
            {[
              ['trade-basics', 'Basics', BookOpen],
              ['trade-execution', 'Execution', TrendingUp],
              ['trade-setup-confluences', 'Setup & confluences', Crosshair],
              ['trade-discipline', 'Discipline', ClipboardCheck],
              ['trade-outcome', 'Outcome', Target],
              ['trade-screenshots', 'Screenshots', Camera],
              ['trade-psychology', 'Psychology & risk', Brain],
              ['trade-plan-review', 'Plan and review', Target],
            ].map(([id, label, Icon]) => <button key={id} type="button" aria-current={activeSection === id ? 'step' : undefined} onClick={() => {
              setActiveSection(id)
              draft.setValue((current) => ({ ...current, section: id }))
              try {
                window.sessionStorage.setItem(`${modalStorageKey}:section`, id)
              } catch (storageError) {
                console.warn('Could not save the Add Trade section:', storageError)
              }
              jumpToSection(id)
            }}><Icon size={15} aria-hidden="true" />{label}</button>)}
          </nav>
          {draft.wasRestored && <div className="draft-restored-banner" role="status"><span>Draft restored from {draft.formatDraftTime(draft.savedAt)}</span><button type="button" onClick={discardDraftAndContinue}>Discard draft</button></div>}
          {draft.hadScreenshots && <small>Screenshots are not included in drafts and must be added again.</small>}
          <h3 id="trade-basics" className="section-title"><BookOpen size={15} />Basics</h3>
          <div className="form-grid">
            <label>Symbol<select name="symbol" value={form.symbol} aria-invalid={Boolean(validation.symbol)} onChange={(event) => setField('symbol', event.target.value)}><option value="">Select a symbol</option>{symbolOptions.map((item) => <option key={item}>{item}</option>)}</select>{validation.symbol && <small className="field-error">{validation.symbol}</small>}</label>
            <label>Side<select name="side" className={`trade-side-select trade-side-${form.side.toLowerCase()}`} value={form.side} onChange={(event) => setField('side', event.target.value)}><option>Long</option><option>Short</option></select></label>
            <div className="trade-date-selections form-span">
              <label>Date<input name="date" type="date" value={form.date} aria-invalid={Boolean(validation.date)} onChange={(event) => setField('date', event.target.value)} />{validation.date && <small className="field-error">{validation.date}</small>}</label>
              <label><span className="trade-calendar-label"><CalendarDays size={15} aria-hidden="true" />Weekday</span><select name="tradingWeekday" value={form.tradingWeekday} onChange={(event) => setField('tradingWeekday', event.target.value)}>
                <option value="">Select weekday</option>
                {tradeWeekdaySelections.map((weekday) => <option key={weekday} value={weekday}>{weekday}</option>)}
              </select></label>
              <label><span className="trade-calendar-label"><CalendarRange size={15} aria-hidden="true" />Month</span><select name="tradingMonth" value={form.tradingMonth} onChange={(event) => setField('tradingMonth', event.target.value)}>
                <option value="">Select month</option>
                {tradingMonths.map((month) => <option key={month} value={month}>{month}</option>)}
              </select></label>
            </div>
            <label>Entry time<input name="time" type="time" value={form.time} onChange={(event) => setField('time', event.target.value)} /></label>
            <label>Entry price<input name="entry" type="number" step="any" placeholder="0.00" value={form.entry} aria-invalid={Boolean(validation.entry)} onChange={(event) => changePriceInput('entry', event.target.value)} />{validation.entry && <small className="field-error">{validation.entry}</small>}</label>
            <label>Exit price<input name="exit" type="number" step="any" placeholder="0.00" value={form.exit} aria-invalid={Boolean(validation.exit)} onChange={(event) => changePriceInput('exit', event.target.value)} />{validation.exit && <small className="field-error">{validation.exit}</small>}</label>
            <label>Position size<input name="quantity" type="number" min="0.01" step="any" value={form.quantity} aria-invalid={Boolean(validation.quantity)} onChange={(event) => changePriceInput('quantity', event.target.value)} />{validation.quantity && <small className="field-error">{validation.quantity}</small>}</label>
            <label>Exit time<input name="exitTime" type="time" value={form.exitTime} onChange={(event) => setField('exitTime', event.target.value)} /></label>
            <label>Contract expiry<input name="contractExpiry" type="date" value={form.contractExpiry} onChange={(event) => setField('contractExpiry', event.target.value)} /></label>
            <label>Contract multiplier ($ per point)<input name="contractMultiplier" type="number" min="0" step="any" value={form.contractMultiplier} aria-invalid={Boolean(validation.contractMultiplier)} onChange={(event) => changePriceInput('contractMultiplier', event.target.value)} />{validation.contractMultiplier && <small className="field-error">{validation.contractMultiplier}</small>}</label>
            <label>Tick size<input name="tickSize" type="number" min="0" step="any" value={form.tickSize} aria-invalid={Boolean(validation.tickSize)} onChange={(event) => changePriceInput('tickSize', event.target.value)} />{validation.tickSize && <small className="field-error">{validation.tickSize}</small>}</label>
            <label>Tick value ($)<input name="tickValue" type="number" min="0" step="any" value={form.tickValue} aria-invalid={Boolean(validation.tickValue)} onChange={(event) => changePriceInput('tickValue', event.target.value)} />{validation.tickValue && <small className="field-error">{validation.tickValue}</small>}</label>
            <label>Fees ($)<input name="fees" type="number" min="0" step="0.01" value={form.fees} onChange={(event) => changePriceInput('fees', event.target.value)} /></label>
            <label>Risk amount ($)<input name="risk" type="number" min="0" step="0.01" value={form.risk} onChange={(event) => setField('risk', event.target.value)} /></label>
            <h3 id="trade-execution" className="section-title form-span"><TrendingUp size={15} />Execution</h3>
            <label>Strategy<select name="strategy" value={form.strategy} onChange={(event) => setField('strategy', event.target.value)}>{STRATEGIES.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
            <h3 id="trade-setup-confluences" className="section-title form-span"><Crosshair size={15} />Setup and confluences</h3>
            <label className="form-span">Setup Used<input name="setupUsed" list="trade-setup-suggestions" maxLength={100} value={form.setupUsed} onChange={(event) => setField('setupUsed', event.target.value)} placeholder="Choose a previous setup or enter a new one" /><datalist id="trade-setup-suggestions">{setupOptions.map((setup) => <option key={setup} value={setup} />)}</datalist><small>Type a custom setup or select one used in a previous trade.</small></label>
            <div className="trade-confluence-field form-span" role="group" aria-labelledby="trade-confluences-label">
              <span className="trade-confluence-title" id="trade-confluences-label">Confluences Observed</span>
              <div className="trade-confluence-categories">
                {confluenceCategories.map((category) => <fieldset className="trade-confluence-group" key={category.name}>
                  <legend>{category.name}</legend>
                  <div className="trade-confluence-options">
                    {category.options.map((confluence) => <label className="trade-confluence-option" key={confluence}>
                      <input
                        type="checkbox"
                        checked={form.confluencesObserved.includes(confluence)}
                        onChange={() => toggleConfluence(confluence)}
                      />
                      <span>{confluence}</span>
                    </label>)}
                  </div>
                </fieldset>)}
              </div>
              {customSelectedConfluences.length > 0 && <fieldset className="trade-confluence-group">
                <legend>Custom Confluences</legend>
                <div className="trade-confluence-options">
                  {customSelectedConfluences.map((confluence) => <label className="trade-confluence-option" key={confluence}>
                    <input type="checkbox" checked onChange={() => toggleConfluence(confluence)} />
                    <span>{confluence}</span>
                  </label>)}
                </div>
              </fieldset>}
            </div>
            <div className="trade-custom-confluence form-span">
              <label>Custom confluence<input
                name="customConfluence"
                list="trade-confluence-suggestions"
                maxLength={80}
                value={form.customConfluence}
                onChange={(event) => setField('customConfluence', event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addCustomConfluence()
                  }
                }}
                placeholder="Enter or reuse a confluence"
              /></label>
              <datalist id="trade-confluence-suggestions">{confluenceOptions.map((confluence) => <option key={confluence} value={confluence} />)}</datalist>
              <button type="button" disabled={!form.customConfluence.trim()} onClick={addCustomConfluence}>Add confluence</button>
            </div>
            <label className="form-span">Most Important Confluence<select
              name="mostImportantConfluence"
              value={form.mostImportantConfluence}
              onChange={(event) => setField('mostImportantConfluence', event.target.value)}
            >
              <option value="">Select one (optional)</option>
              {form.confluencesObserved.map((confluence) => <option key={confluence} value={confluence}>{confluence}</option>)}
            </select><small>Choose one of the confluences selected above.</small></label>
            <label className="form-span">Tag<input name="tag" placeholder="Add a tag" value={form.tag} onChange={(event) => setField('tag', event.target.value)} /></label>
            <fieldset className="mistake-picker form-span"><legend>Mistakes (optional)</legend>{['FOMO', 'revenge trade', 'moved stop', 'oversized'].map((mistake) => <button type="button" key={mistake} className={form.mistakes.includes(mistake) ? 'selected' : ''} onClick={() => setField('mistakes', form.mistakes.includes(mistake) ? form.mistakes.filter((item) => item !== mistake) : [...form.mistakes, mistake])}>{mistake}</button>)}</fieldset>
            <label className="form-span">Notes<textarea name="notes" rows="3" placeholder="What did you see? How did you execute?" value={form.notes} onChange={(event) => setField('notes', event.target.value)} /></label>
          </div>

          <TradeDetailsFields
            form={{ ...form, result: finalResult, pnlPreview, hasPnlPreview }}
            set={setField}
            onError={setError}
            uploadingScreenshots={uploadingScreenshots}
            screenshotErrors={screenshotErrors}
            onScreenshotFile={setScreenshotFile}
            onRetryScreenshot={(kind) => { if (persistedTradeId) void uploadTradeScreenshot(kind, persistedTradeId); else setError('Save the trade first to retry its screenshot upload.') }}
          />

          {error && <p className="form-error" role="alert">{error}</p>}

          <div className="modal-actions">
            <button type="button" className="button-secondary" onClick={requestClose}>Cancel</button>
            <button type="submit" className="button-primary" disabled={savingTrade}>{savingTrade ? 'Saving…' : editingTrade ? 'Save changes' : 'Save trade'}</button>
          </div>
        </form>
      </section>
      {confirmClose && <div className="draft-confirm-backdrop" role="presentation" onMouseDown={() => setConfirmClose(false)}>
        <div className="draft-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="keep-trade-draft-title" onMouseDown={(event) => event.stopPropagation()}>
          <h2 id="keep-trade-draft-title">Keep draft?</h2>
          <p>Your changes are saved as a draft.</p>
          <div className="draft-confirm-actions">
            <button type="button" className="button-primary" onClick={keepDraftAndClose}>Keep draft</button>
            <button type="button" className="button-secondary" onClick={discardDraftAndClose}>Discard</button>
            <button type="button" className="button-secondary" onClick={() => setConfirmClose(false)}>Continue editing</button>
          </div>
        </div>
      </div>}
    </div>
  )
}
