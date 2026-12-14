import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowUpRight, Bot, RotateCcw, Send, Sparkles } from 'lucide-react'
import { format } from 'date-fns'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useJournal } from '../hooks/useJournal'
import { calculateStats, filterTrades } from '../utils/trading'
import { summarizePayoutsByCurrency } from '../utils/payouts'
import {
  getLatestBacktestingContext,
  subscribeToBacktestingContext,
} from './backtesting/backtesting-context'
import './ai-assistant.css'

/* Pages the assistant is allowed to send the user to (buttons in replies). */
const ROUTES = ['/home', '/', '/journal', '/trades', '/reports', '/payouts', '/weekly-review', '/progress-tracker', '/notebook', '/playbooks', '/backtesting', '/risk-calculator', '/settings', '/import', '/help', '/changelog']

const DEFAULT_SUGGESTIONS = [
  'Summarize my performance',
  'What should I focus on today?',
  'Where am I losing money?',
  'How do I import my trades?',
]

const PAGE_INTELLIGENCE = {
  '/': {
    name: 'Dashboard',
    suggestions: ['Summarize my overall performance', 'What is driving my drawdown?', 'How has my win rate changed?'],
  },
  '/home': {
    name: 'Home',
    suggestions: ['What should I focus on today?', 'Summarize my current trading edge', 'Which page should I review next?'],
  },
  '/journal': {
    name: 'Daily Journal',
    suggestions: ['Review today’s journal', 'What discipline patterns do you notice?', 'What lesson should I apply next?'],
  },
  '/trades': {
    name: 'Trade Log',
    suggestions: ['Analyze my recent trades', 'What is my best-performing symbol?', 'Where are my execution mistakes?'],
  },
  '/reports': {
    name: 'Reports',
    suggestions: ['Summarize this report period', 'Compare my best and worst sessions', 'Explain my profit factor'],
  },
  '/payouts': {
    name: 'Payouts',
    suggestions: ['How can I review my payout consistency?', 'What milestones should I document?', 'Take me to my reports'],
  },
  '/weekly-review': {
    name: 'Weekly Review',
    suggestions: ['Summarize this week', 'What consistency issues should I improve?', 'Create next-week priorities'],
  },
  '/progress-tracker': {
    name: 'Progress Tracker',
    suggestions: ['How consistent are my habits?', 'Am I on track toward my goals?', 'What milestone should I improve next?'],
  },
  '/notebook': {
    name: 'Notebook',
    suggestions: ['Summarize my recent notes', 'What trading ideas recur?', 'Connect my notes to repeated mistakes'],
  },
  '/playbooks': {
    name: 'Playbooks',
    suggestions: ['Compare my setups to my playbooks', 'Which playbook rule is most often missed?', 'Evaluate confluence in recent trades'],
  },
  '/backtesting': {
    name: 'Backtesting',
    suggestions: ['Summarize my backtest performance', 'Analyze drawdown and execution', 'Compare strategies in my saved snapshots'],
  },
  '/risk-calculator': {
    name: 'Risk Calculator',
    suggestions: ['Explain my recent position sizing', 'Compare my risk settings to actual trades', 'Review my configured risk limits'],
  },
}

const num = (value, digits = 2) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(Number(value).toFixed(digits)))

function summarize(list) {
  const stats = calculateStats(list)
  return {
    trades: list.length,
    netPnl: num(stats.netPnl),
    winRatePct: num(stats.winRate),
    profitFactor: num(stats.profitFactor),
    expectancyPerTrade: num(stats.expectancy),
    avgWin: num(stats.avgWin),
    avgLoss: num(stats.avgLoss),
    maxDrawdown: num(stats.maxDrawdown),
    bestDay: stats.bestDay ? { date: stats.bestDay[0], pnl: num(stats.bestDay[1]) } : null,
  }
}

function groupBy(list, field) {
  const map = new Map()

  list.forEach((trade) => {
    const raw = trade?.[field]
    const keys = Array.isArray(raw)
      ? raw
      : typeof raw === 'string' && field === 'tags'
        ? raw.split(',').map((s) => s.trim())
        : [raw]

    keys
      .filter((key) => key !== null && key !== undefined && String(key).trim() !== '')
      .forEach((key) => {
        const name = String(key)
        const row = map.get(name) ?? {
          name,
          trades: 0,
          pnl: 0,
          wins: 0,
          losses: 0,
        }

        const pnl = Number(trade.pnl) || 0

        row.trades += 1
        row.pnl += pnl

        if (pnl > 0) row.wins += 1
        if (pnl < 0) row.losses += 1

        map.set(name, row)
      })
  })

  const rows = [...map.values()].sort((a, b) => b.pnl - a.pnl)
  const summarizeGroup = (row) => ({
    name: row.name,
    trades: row.trades,
    pnl: num(row.pnl),
    winRatePct: row.trades ? num((row.wins / row.trades) * 100) : 0,
  })

  return {
    best: rows.slice(0, 3).map(summarizeGroup),
    worst: rows.slice(-3).reverse().map(summarizeGroup),
  }
}


/* ---------- Safe renderer for the assistant's replies ---------- */
const ACTION_RE = /\[\[go:(\/[^\]|]*)\|([^\]]+)\]\]/g
const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g

function Inline({ text }) {
  return text.split(INLINE_RE).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>
    if (part.startsWith('*') && part.endsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>
    return <span key={index}>{part}</span>
  })
}

function RichText({ content, onGo }) {
  const actions = []
  const clean = content.replace(ACTION_RE, (_, route, label) => {
    if (ROUTES.includes(route)) actions.push({ route, label: label.trim() })
    return ''
  })
  const blocks = []
  clean.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim()
    const heading = trimmed.match(/^#{1,6}\s+(.+)$/)
    const bullet = trimmed.match(/^[-*]\s+(.*)$/)
    const ordered = trimmed.match(/^\d+[.)]\s+(.*)$/)
    const last = blocks[blocks.length - 1]
    if (/^---+$/.test(trimmed)) {
      if (last?.type === 'p') last.type = 'paragraph-end'
      return
    }
    if (heading) {
      blocks.push({ type: 'heading', text: heading[1] })
    } else if (bullet) {
      if (last?.type === 'ul') last.items.push(bullet[1])
      else blocks.push({ type: 'ul', items: [bullet[1]] })
    } else if (ordered) {
      if (last?.type === 'ol') last.items.push(ordered[1])
      else blocks.push({ type: 'ol', items: [ordered[1]] })
    } else if (!trimmed) {
      if (last?.type === 'p') last.type = 'paragraph-end'
    } else if (last?.type === 'p') {
      last.text += ` ${trimmed}`
    } else if (last?.type === 'paragraph-end') {
      blocks.push({ type: 'p', text: trimmed })
    } else {
      blocks.push({ type: 'p', text: trimmed })
    }
  })
  return (
    <>
      {blocks.map((block, i) => {
        if (block.type === 'ul' || block.type === 'ol') {
          const List = block.type
          return <List key={i}>{block.items.map((item, j) => <li key={j}><Inline text={item} /></li>)}</List>
        }
        if (block.type === 'paragraph-end') return null
        if (block.type === 'heading') return <p key={i}><strong><Inline text={block.text} /></strong></p>
        return <p key={i}><Inline text={block.text} /></p>
      })}
      {actions.length > 0 && (
        <div className="ai-actions">
          {actions.map(({ route, label }, index) => <button type="button" key={`${route}-${label}-${index}`} onClick={() => onGo(route)}>{label}<ArrowUpRight size={13} /></button>)}
        </div>
      )}
    </>
  )
}

async function readError(err) {
  try {
    if (err?.context?.json) {
      const body = await err.context.json()
      if (body?.error) return body.error
    }
  } catch { /* ignore */ }
  const text = String(err?.message ?? '')
  if (/Failed to send|Function not found|NetworkError|fetch/i.test(text)) {
    return 'The AI service is not connected yet. Please try again after it has been set up.'
  }
  return text || 'Something went wrong. Please try again.'
}

export default function AiAssistant({ variant = 'card' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, profile } = useAuth()
  const {
    trades = [],
    journal = {},
    accounts = [],
    settings = {},
    aiHistory = [],
    aiHistoryInitialized = false,
    featureLoadErrors = {},
    saveAiHistory,
    notes = [],
    playbooks = [],
    backtestSnapshots = [],
    riskCalculations = [],
    payouts = [],
    playbookChecklists = {},
  } = useJournal()
  const storageKey = `tj-ai-chat:${user?.id ?? 'guest'}`
  const [messages, setMessages] = useState([])
  const [loadedStorageKey, setLoadedStorageKey] = useState(null)
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const chatReady = loadedStorageKey === storageKey
  const visibleMessages = chatReady ? messages : []
  const listRef = useRef(null)
  const storageKeyRef = useRef(storageKey)
  const requestIdRef = useRef(0)
  const backtestingContext = useSyncExternalStore(
    subscribeToBacktestingContext,
    getLatestBacktestingContext,
    () => null,
  )
  storageKeyRef.current = storageKey

  const firstName = String(profile?.display_name || profile?.displayName || profile?.name || user?.user_metadata?.full_name || '').trim().split(/\s+/)[0]

  /* Bounded, evidence-oriented workspace context. No screenshots or unlimited histories are sent. */
  const context = useMemo(() => {
    const today = format(new Date(), 'yyyy-MM-dd')
    const todayJournal = journal[today]
    const journalWrittenToday = Boolean(todayJournal && Object.entries(todayJournal).some(([key, value]) => key !== 'date' && (Array.isArray(value) ? value.length > 0 : Boolean(value))))
    const recent = [...trades]
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .slice(0, 20)
      .map((trade) => ({
        date: trade.date,
        symbol: trade.symbol,
        side: trade.side,
        pnl: num(trade.pnl),
        result: trade.result,
        rMultiple: num(trade.rMultiple),
        session: trade.session || null,
        strategy: trade.strategy || trade.tags || null,
        tags: Array.isArray(trade.tags) ? trade.tags : trade.tags || null,
        preAnalysis: trade.preAnalysis || trade.pre_analysis || null,
        psychBefore: trade.psychBefore || trade.psych_before || null,
        psychAfter: trade.psychAfter || trade.psych_after || null,
        followedRules: trade.followedRules || trade.followed_rules || null,
      }))
    const journalEntries = Object.entries(journal)
      .sort(([first], [second]) => second.localeCompare(first))
      .slice(0, 14)
      .map(([date, entry]) => ({ date, ...entry }))
    const page = PAGE_INTELLIGENCE[location.pathname] || { name: 'TradeJournal Workspace', suggestions: DEFAULT_SUGGESTIONS }
    const weeklyTrades = [...trades]
      .filter((trade) => trade.date >= format(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), 'yyyy-MM-dd'))
      .slice(0, 50)
    const progressChecks = Object.entries(journal)
      .sort(([first], [second]) => second.localeCompare(first))
      .slice(0, 30)
      .map(([date, entry]) => ({ date, progressChecks: entry?.progressChecks || null }))

    return {
      pageContext: {
        route: location.pathname,
        section: page.name,
        period: 'Client-filtered workspace data; each answer must state the period used.',
        readOnlyMode: true,
      },
      today,
      userName: firstName || null,
      usingDemoData: trades.length > 0 && trades.every((trade) => trade.isDemo),
      accountsCount: accounts.length,
      monthlyGoalConfigured: Boolean(settings.monthlyGoalConfigured),
      journalWrittenToday,
      allTime: summarize(trades),
      last30Days: summarize(filterTrades(trades, '30D')),
      last7Days: summarize(weeklyTrades),
      bySymbol: groupBy(trades, 'symbol'),
      bySession: groupBy(trades, 'session'),
      byTag: groupBy(trades, 'tags'),
      recentTrades: recent,
      journalEntries,
      progressTracker: {
        rules: Array.isArray(settings.progressTrackerRules) ? settings.progressTrackerRules.slice(0, 20) : [],
        progressChecks,
      },
      notebook: notes.slice(0, 20).map((note) => ({
        title: String(note.title || '').slice(0, 120),
        body: String(note.body || '').slice(0, 1200),
        folder: note.folder || null,
        updatedAt: note.updatedAt || note.updated_at || null,
      })),
      playbooks: playbooks.slice(0, 20).map((book) => ({
        name: String(book.name || '').slice(0, 120),
        description: String(book.description || '').slice(0, 600),
        entryRules: Array.isArray(book.entry) ? book.entry.slice(0, 20) : [],
        exitRules: Array.isArray(book.exit) ? book.exit.slice(0, 20) : [],
        checklist: playbookChecklists?.[book.id] || book.checklist || null,
      })),
      backtestSnapshots: backtestSnapshots.slice(0, 20).map((snapshot) => ({
        strategy: snapshot.strategy,
        symbol: snapshot.symbol,
        createdAt: snapshot.createdAt || snapshot.created_at || null,
        snapshot: snapshot.snapshot,
      })),
      backtestingLocalReplay: backtestingContext,
      riskCalculations: riskCalculations.slice(0, 20).map((calculation) => ({
        title: calculation.title,
        createdAt: calculation.createdAt || calculation.created_at || null,
        inputs: calculation.inputs,
        results: calculation.results,
      })),
      ...(settings.sharePayoutTotalsWithAi === true ? {
        payoutTotalsSummary: (() => {
          const summary = summarizePayoutsByCurrency(payouts)
          return {
            count: summary.totalCount,
            totalsByCurrency: summary.currencies.map((group) => ({
              currency: group.currency,
              count: group.count,
              total: group.allTimeTotal,
            })),
          }
        })(),
      } : {}),
    }
  }, [
    trades,
    journal,
    accounts.length,
    settings.monthlyGoalConfigured,
    settings.progressTrackerRules,
    settings.sharePayoutTotalsWithAi,
    firstName,
    location.pathname,
    notes,
    playbooks,
    backtestSnapshots,
    riskCalculations,
    payouts,
    playbookChecklists,
    backtestingContext,
  ])

  useEffect(() => {
    let restored = []
    if (aiHistoryInitialized) {
      restored = aiHistory
      try {
        sessionStorage.removeItem(storageKey)
      } catch (error) {
        console.warn('Could not clear the migrated AI chat from this session:', error)
      }
    } else {
      try {
        const parsed = JSON.parse(sessionStorage.getItem(storageKey) || '[]')
        if (Array.isArray(parsed)) {
          restored = parsed.filter((message) =>
            (message?.role === 'user' || message?.role === 'assistant') &&
            typeof message.content === 'string'
          ).slice(-30)
        }
      } catch (error) {
        console.warn('Could not restore the AI chat from this session:', error)
      }
    }
    setMessages(restored)
    setLoadedStorageKey(storageKey)
    setLoading(false)
    if (!aiHistoryInitialized && restored.length) {
      void saveAiHistory(restored).then((result) => {
        if (result?.error) return
        try {
          sessionStorage.removeItem(storageKey)
        } catch (error) {
          console.warn('Could not clear the migrated AI chat from this session:', error)
        }
      })
    }
  }, [storageKey, aiHistory, aiHistoryInitialized, saveAiHistory])

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, loading])

  const go = useCallback((route) => navigate(route), [navigate])

  const send = useCallback(async (raw) => {
    if (loadedStorageKey !== storageKey) return
    const text = String(raw ?? input).trim()
    if (!text || loading) return
    setInput('')
    const requestStorageKey = storageKey
    const requestId = ++requestIdRef.current
    const next = [...messages, { role: 'user', content: text }].slice(-30)
    setMessages(next)
    void saveAiHistory(next)
    setLoading(true)
    try {
      const apiMessages = next
        .filter((message) => !message.error)
        .slice(-12)
      while (apiMessages.length && apiMessages[0].role !== 'user') apiMessages.shift()
      const { data, error } = await supabase.functions.invoke('ai-assistant', {
        body: { messages: apiMessages.map(({ role, content }) => ({ role, content })), context },
      })
      if (error) throw error
      if (data?.error) throw new Error(data.error)
      const reply = String(data?.reply ?? '').trim()
      if (storageKeyRef.current === requestStorageKey && requestIdRef.current === requestId) {
        const completed = [...next, { role: 'assistant', content: reply || 'Sorry, I could not come up with an answer. Please try again.' }].slice(-30)
        setMessages(completed)
        void saveAiHistory(completed)
      }
    } catch (err) {
      const message = await readError(err)
      if (storageKeyRef.current === requestStorageKey && requestIdRef.current === requestId) {
        const completed = [...next, { role: 'assistant', content: message, error: true }].slice(-30)
        setMessages(completed)
        void saveAiHistory(completed)
      }
    } finally {
      if (storageKeyRef.current === requestStorageKey && requestIdRef.current === requestId) setLoading(false)
    }
  }, [input, loading, messages, context, loadedStorageKey, storageKey, saveAiHistory])

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const pageIntelligence = PAGE_INTELLIGENCE[location.pathname] || { name: 'TradeJournal Workspace', suggestions: DEFAULT_SUGGESTIONS }
  const suggestions = visibleMessages.length === 0
    ? pageIntelligence.suggestions
    : []

  return (
    <section id="ai-assistant" className="ai-assistant" aria-labelledby="ai-assistant-title">
      <header className="ai-head">
        <span className="ai-badge"><Bot size={18} /></span>
        <div className="ai-head-copy">
          <h3 id="ai-assistant-title">TradeJournal AI <span className="ai-live"><i />Online</span></h3>
          <p><span className="ai-page-context">{pageIntelligence.name}</span> · Ask about this page or connect insights across your workspace.</p>
        </div>
          <button type="button" className="ai-reset" onClick={() => { requestIdRef.current += 1; setLoading(false); setMessages([]); setInput(''); void saveAiHistory([]) }} aria-label="Start a new chat" title="New chat"><RotateCcw size={15} /></button>
      </header>

      {featureLoadErrors.aiHistory && <div className="ai-msg ai-msg-error" role="alert">Chat history could not be loaded from your account: {featureLoadErrors.aiHistory}</div>}
      <div className="ai-log" ref={listRef} role="log" aria-live="polite">
        <div className="ai-msg ai-msg-bot">
          <p>{firstName ? `Hi ${firstName}! ` : 'Hi! '}I’m your TradeJournal assistant. I can read your journal numbers, explain your stats, suggest what to work on, and take you to the right page.</p>
        </div>
        {visibleMessages.map((m, i) => (
          <div key={i} className={`ai-msg ${m.role === 'user' ? 'ai-msg-user' : 'ai-msg-bot'}${m.error ? ' ai-msg-error' : ''}`}>
            {m.role === 'user' ? <p>{m.content}</p> : <RichText content={m.content} onGo={go} />}
          </div>
        ))}
        {loading && <div className="ai-msg ai-msg-bot ai-typing" aria-label="Assistant is typing"><i /><i /><i /></div>}
      </div>

      {visibleMessages.length === 0 && (
        <div className="ai-chips">
          {suggestions.map((suggestion) => <button type="button" key={suggestion} onClick={() => send(suggestion)} disabled={loading}><Sparkles size={13} />{suggestion}</button>)}
        </div>
      )}

      <form className="ai-input" onSubmit={(event) => { event.preventDefault(); send() }}>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Ask me anything about your trading or this app…"
          rows={1}
          maxLength={800}
          aria-label="Message the assistant"
        />
        <button type="submit" disabled={loading || !input.trim()} aria-label="Send message"><Send size={16} /></button>
      </form>
      <p className="ai-note">AI can make mistakes. This is not financial advice.</p>
    </section>
  )
}
