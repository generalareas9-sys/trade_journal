import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { ProtectedRoute, PublicOnlyRoute, RequireAdmin, RequireSubscription } from './components/RouteGuards'
import Sidebar from './components/Sidebar'
import Topbar from './components/Topbar'
import AddTradeModal from './components/AddTradeModal'
import LegacyMigrationDialog from './components/LegacyMigrationDialog'
import { SkeletonCard, SkeletonRows } from './components/UiElements'
import Skeleton from './components/Skeleton'
import { useJournal } from './hooks/useJournal'
import useShortcuts from './hooks/useShortcuts'
import { cleanExpiredDrafts } from './hooks/useDraft'
import WelcomeTour from './components/WelcomeTour'
import OnboardingGate from './components/OnboardingGate'
import AiAssistant from './components/AiAssistant'
import './onboarding-flow.css'

const LIVE_ORIGIN = 'https://trade-journal-livid-five.vercel.app'
const LANDING_DESCRIPTION = 'TradeJournal is a trading journal to record trades, review your decisions, track win rate and profit, and build your edge. Created by Osman Seid Ebrahim.'
const ROUTE_SEO = {
  '/': { title: 'TradeJournal | Trading Journal for Traders', description: LANDING_DESCRIPTION },
  '/home': { title: 'Home | TradeJournal', description: 'Your trading workspace, recommended actions, and helpful resources.' },
  '/welcome': { title: 'TradeJournal | Trading Journal for Traders', description: LANDING_DESCRIPTION },
  '/login': { title: 'Sign In | TradeJournal', description: 'Sign in to TradeJournal to access your private trading journal, review your trades, and track your performance.' },
  '/signup': { title: 'Create Your Account | TradeJournal', description: 'Create a TradeJournal account to record trades, review decisions, and track your trading performance.' },
  '/onboarding': { title: 'Welcome | TradeJournal', description: 'Set up your TradeJournal workspace.' },
  '/progress-tracker': { title: 'Progress Tracker | TradeJournal', description: 'Track your trading habits, daily consistency, and progress over time.' },
  '/payouts': { title: 'Payouts | TradeJournal', description: 'Track the money you have withdrawn and the milestones you reached.' },
  '/help': { title: 'Help Center | TradeJournal', description: 'Find answers and guidance for recording trades, managing your journal, and understanding TradeJournal features.' },
  '/changelog': { title: 'Changelog | TradeJournal', description: 'See product updates and improvements to the TradeJournal trading journal.' },
  '/contact': { title: 'Contact | TradeJournal', description: 'Contact the TradeJournal team with questions, feedback, or support requests.' },
  '/terms': { title: 'Terms of Service | TradeJournal', description: 'Read the terms that apply when using the TradeJournal trading journal and analytics service.' },
  '/privacy': { title: 'Privacy Policy | TradeJournal', description: 'Learn what information TradeJournal collects, how it is used, and how your journal data is handled.' },
  '/disclaimer': { title: 'Disclaimer | TradeJournal', description: 'Read important information about the limitations of TradeJournal and the risks of trading.' },
  '/refund-policy': { title: 'Refund Policy | TradeJournal', description: 'Read the TradeJournal refund and cancellation policy.' },
  '/plans': { title: 'Subscription Plans | TradeJournal', description: 'Choose the subscription plan that fits your trading goals.' },
  '/checkout': { title: 'Checkout | TradeJournal', description: 'Complete your TradeJournal subscription order.' },
  '/payment/success': { title: 'Payment Success | TradeJournal', description: 'Your TradeJournal subscription has been activated.' },
  '/admin/payments': { title: 'Admin Payments | TradeJournal', description: 'Review and approve TradeJournal manual payment requests.' },
}
const PRIVATE_ROUTES = new Set([
  '/home', '/settings', '/trades', '/journal', '/reports', '/payouts', '/import', '/risk-calculator',
  '/weekly-review', '/notebook', '/playbooks', '/backtesting', '/progress-tracker', '/onboarding', '/forgot-password',
  '/reset-password', '/plans', '/checkout', '/payment/success', '/admin/payments',
])

function useRouteSeo(pathname) {
  useEffect(() => {
    const route = ROUTE_SEO[pathname]
    const title = route?.title || 'Page Not Found | TradeJournal'
    const description = route?.description || 'The requested TradeJournal page could not be found.'
    const robots = route && !PRIVATE_ROUTES.has(pathname) ? 'index, follow' : 'noindex, follow'
    const canonicalUrl = `${LIVE_ORIGIN}${pathname === '/' ? '/' : pathname}`
    document.title = title

    const setMeta = (selector, attribute, value, create) => {
      let element = document.head.querySelector(selector)
      if (!element) {
        element = document.createElement('meta')
        Object.entries(create).forEach(([key, item]) => element.setAttribute(key, item))
        document.head.append(element)
      }
      element.setAttribute(attribute, value)
    }
    const setLink = (rel, href) => {
      let element = document.head.querySelector(`link[rel="${rel}"]`)
      if (!element) {
        element = document.createElement('link')
        element.setAttribute('rel', rel)
        document.head.append(element)
      }
      element.setAttribute('href', href)
    }

    setMeta('meta[name="description"]', 'content', description, { name: 'description' })
    setMeta('meta[name="robots"]', 'content', robots, { name: 'robots' })
    setMeta('meta[property="og:title"]', 'content', title, { property: 'og:title' })
    setMeta('meta[property="og:description"]', 'content', description, { property: 'og:description' })
    setMeta('meta[property="og:url"]', 'content', canonicalUrl, { property: 'og:url' })
    setMeta('meta[name="twitter:title"]', 'content', title, { name: 'twitter:title' })
    setMeta('meta[name="twitter:description"]', 'content', description, { name: 'twitter:description' })
    setLink('canonical', canonicalUrl)
  }, [pathname])
}

const LandingPage = lazy(() => import('./pages/LandingPage'))
const AuthPage = lazy(() => import('./pages/AuthPage'))
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'))
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'))
const TermsPage = lazy(() => import('./pages/legal/TermsPage'))
const PrivacyPage = lazy(() => import('./pages/legal/PrivacyPage'))
const DisclaimerPage = lazy(() => import('./pages/legal/DisclaimerPage'))
const HelpCenterPage = lazy(() => import('./pages/ResourcePages').then((module) => ({ default: module.HelpCenterPage })))
const ChangelogPage = lazy(() => import('./pages/ResourcePages').then((module) => ({ default: module.ChangelogPage })))
const ContactPage = lazy(() => import('./pages/ResourcePages').then((module) => ({ default: module.ContactPage })))
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Home = lazy(() => import('./pages/Home'))
const DailyJournal = lazy(() => import('./pages/DailyJournal'))
const TradeLog = lazy(() => import('./pages/TradeLog'))
const Reports = lazy(() => import('./pages/Reports'))
const Payouts = lazy(() => import('./pages/Payouts'))
const WeeklyReview = lazy(() => import('./pages/WeeklyReview'))
const ProgressTracker = lazy(() => import('./pages/ProgressTracker'))
const RiskCalculator = lazy(() => import('./pages/RiskCalculator'))
const Notebook = lazy(() => import('./pages/Notebook'))
const Playbooks = lazy(() => import('./pages/Playbooks'))
const Backtesting = lazy(() => import('./pages/WorkspacePages').then((module) => ({ default: module.Backtesting })))
const SettingsPage = lazy(() => import('./pages/WorkspacePages').then((module) => ({ default: module.SettingsPage })))
const TradeImport = lazy(() => import('./pages/TradeImport'))
const OnboardingPage = lazy(() => import('./pages/Onboarding/OnboardingPage'))
const PlansPage = lazy(() => import('./pages/subscription/PlansPage'))
const CheckoutPage = lazy(() => import('./pages/subscription/CheckoutPage'))
const PaymentSuccessPage = lazy(() => import('./pages/subscription/PaymentSuccessPage'))
const AdminPaymentsPage = lazy(() => import('./pages/subscription/AdminPaymentsPage'))
const RefundPage = lazy(() => import('./pages/legal/RefundPage'))

class PageErrorBoundary extends Component {
  state = { hasError: false }

  componentDidCatch(error, info) {
    console.error('Page failed to load:', {
      message: error?.message || String(error),
      stack: error?.stack || '',
      componentStack: info?.componentStack || '',
    })

    const message = error?.message || String(error)
    if (/failed to fetch dynamically imported module|importing a module script failed|chunkloaderror|loading chunk \d+ failed/i.test(message)) {
      const retryKey = `tradejournal:chunk-retry:${window.location.pathname}`
      try {
        if (window.sessionStorage.getItem(retryKey) !== '1') {
          window.sessionStorage.setItem(retryKey, '1')
          window.location.reload()
        }
      } catch (storageError) {
        console.error('Could not check the lazy-chunk retry marker:', storageError)
      }
    }
  }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  render() {
    if (this.state.hasError) {
      return <section className="page-error-state" role="alert"><h2>We couldn’t load this page</h2><p>Your local journal data has not been changed. Try the page again.</p><button type="button" className="button-primary" onClick={() => window.location.reload()}>Try again</button></section>
    }
    return this.props.children
  }
}

function UndoDeleteToast() {
  const { setTrades, notify } = useJournal()
  const [deletedTrade, setDeletedTrade] = useState(null)

  useEffect(() => {
    const handleDelete = (event) => setDeletedTrade(event.detail?.trade || null)
    window.addEventListener('tradejournal:trade-deleted', handleDelete)
    return () => window.removeEventListener('tradejournal:trade-deleted', handleDelete)
  }, [])

  useEffect(() => {
    if (!deletedTrade) return undefined
    const timer = window.setTimeout(() => setDeletedTrade(null), 8000)
    return () => window.clearTimeout(timer)
  }, [deletedTrade])

  if (!deletedTrade) return null
  return <div className="undo-toast" role="status" aria-live="polite"><span>Trade deleted.</span><button type="button" onClick={() => {
    setTrades((current) => [deletedTrade, ...current])
    setDeletedTrade(null)
    notify('Trade restored.')
  }}>Undo</button></div>
}

function PageSkeleton() {
  return <div className="page-content page-loading" aria-label="Loading page">
    <div className="page-loading-stats"><SkeletonCard /><SkeletonCard /><SkeletonCard /></div>
    <div className="page-loading-chart"><SkeletonCard /><SkeletonRows rows={6} /></div>
  </div>
}

function ProtectedLayout() {
  const [collapsed, setCollapsed] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const aiLauncherRef = useRef(null)
  const navigate = useNavigate()
  const location = useLocation()
  const { dark, settings = {}, setSettings, setAddTradeOpen, setEditingTrade, toast, demoTradeCount, removeDemoTrades } = useJournal()
  const showDemoBanner = demoTradeCount > 0 && location.pathname === '/'
  const onAddTrade = useCallback(() => {
    setEditingTrade(null)
    setAddTradeOpen(true)
  }, [setAddTradeOpen, setEditingTrade])
  const { helpOpen: shortcutsOpen, closeHelp: closeShortcuts } = useShortcuts({ navigate, onAddTrade, enabled: !tourOpen })
  const finishTour = useCallback(() => {
    setSettings((current) => ({ ...current, welcomeTourCompleted: true }))
    setTourOpen(false)
  }, [setSettings])

  useEffect(() => {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  }, [dark])

  useEffect(() => {
    if (settings.welcomeTourCompleted !== true) setTourOpen(true)
  }, [settings.welcomeTourCompleted])

  useEffect(() => {
    if (!location.state?.showWelcomeTour) return
    setTourOpen(true)
    navigate(location.pathname, { replace: true, state: null })
  }, [location.pathname, location.state, navigate])

  useEffect(() => {
    if (!aiOpen) return undefined
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return
      setAiOpen(false)
      aiLauncherRef.current?.focus()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [aiOpen])

  return (
    <div className={`app-shell ${dark ? 'dark-theme' : ''}`}>
      <Sidebar collapsed={collapsed} onCollapse={() => setCollapsed((value) => !value)} />
      <a className="skip-to-content" href="#main-content">Skip to content</a>
      <main id="main-content" tabIndex="-1" className={`main-shell ${collapsed ? 'main-collapsed' : ''}`}>
        <Topbar />
        {showDemoBanner && (
          <div className="demo-data-banner" role="status">
            <span><strong>You are viewing demo data.</strong> Import your trades to replace the sample history.</span>
            <div>
              <Link to="/import" className="demo-import-link">Import your trades</Link>
              <button type="button" onClick={removeDemoTrades}>Remove demo data</button>
            </div>
          </div>
        )}
        <Suspense fallback={<PageSkeleton />}>
          <Outlet />
        </Suspense>
      </main>
      {location.pathname !== '/home' && (
        <>
          <button
            type="button"
            className="ai-global-launcher"
            aria-label="Open TradeJournal AI"
            aria-expanded={aiOpen}
            ref={aiLauncherRef}
            onClick={() => setAiOpen((open) => !open)}
          >
            <span>Ask AI</span>
          </button>
          {aiOpen && (
            <aside className="ai-global-drawer" role="dialog" aria-modal="false" aria-label="TradeJournal AI">
              <button type="button" className="ai-global-close" aria-label="Close TradeJournal AI" onClick={() => { setAiOpen(false); aiLauncherRef.current?.focus() }}>×</button>
              <AiAssistant variant="drawer" />
            </aside>
          )}
        </>
      )}
      <AddTradeModal />
      <LegacyMigrationDialog />
      {toast && <div className="toast-message" role="status" aria-live="polite">{toast}</div>}
      <UndoDeleteToast />
      {shortcutsOpen && <div className="shortcuts-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeShortcuts() }}>
        <section className="shortcuts-dialog" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
          <div><h2 id="shortcuts-title">Keyboard shortcuts</h2><button type="button" className="icon-button" aria-label="Close shortcuts" onClick={closeShortcuts}>×</button></div>
          <p><kbd>N</kbd><span>Add a trade</span></p><p><kbd>G</kbd> then <kbd>D</kbd><span>Go to Dashboard</span></p><p><kbd>G</kbd> then <kbd>J</kbd><span>Go to Daily Journal</span></p><p><kbd>G</kbd> then <kbd>T</kbd><span>Go to Trade Log</span></p><p><kbd>G</kbd> then <kbd>R</kbd><span>Go to Reports</span></p><p><kbd>Ctrl</kbd> + <kbd>K</kbd><span>Open global search</span></p><p><kbd>?</kbd><span>Show this help</span></p>
        </section>
      </div>}
      {tourOpen && <WelcomeTour onFinish={finishTour} />}
    </div>
  )
}

export default function App() {
  const location = useLocation()
  const { settings = {}, dark, setDark } = useJournal()
  useRouteSeo(location.pathname)
  const setDarkRef = useRef(setDark)
  setDarkRef.current = setDark

  useEffect(() => {
    cleanExpiredDrafts()
  }, [])

  useEffect(() => {
    const key = `tradejournal:scroll:${location.pathname}`
    try {
      const savedPosition = Number(window.sessionStorage.getItem(key) || 0)
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => window.scrollTo(0, savedPosition)))
    } catch (error) {
      console.warn('Could not restore the page scroll position:', error)
    }
    const savePosition = () => {
      try {
        window.sessionStorage.setItem(key, String(window.scrollY))
      } catch (error) {
        console.warn('Could not save the page scroll position:', error)
      }
    }
    window.addEventListener('scroll', savePosition, { passive: true })
    window.addEventListener('pagehide', savePosition)
    return () => {
      savePosition()
      window.removeEventListener('scroll', savePosition)
      window.removeEventListener('pagehide', savePosition)
    }
  }, [location.pathname])

  useLayoutEffect(() => {
    const workspacePaths = ['/', '/home', '/journal', '/trades', '/import', '/reports', '/payouts', '/weekly-review', '/progress-tracker', '/notebook', '/playbooks', '/backtesting', '/risk-calculator', '/settings', '/help', '/contact', '/changelog']
    const workspacePage = workspacePaths.includes(location.pathname)
    document.documentElement.classList.toggle('dark-theme', workspacePage && dark)
    document.documentElement.style.colorScheme = workspacePage && dark ? 'dark' : 'light'
  }, [location.pathname, dark])

  useEffect(() => {
    if (settings.themeChosen !== true) {
      setDarkRef.current(true)
      return undefined
    }
    if (settings.themePreference === 'light' || settings.themePreference === 'dark') {
      setDarkRef.current(settings.themePreference === 'dark')
      return undefined
    }
    if (settings.themePreference !== 'system') return undefined
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
    const applySystemTheme = () => setDarkRef.current(colorScheme.matches)
    applySystemTheme()
    colorScheme.addEventListener('change', applySystemTheme)
    return () => colorScheme.removeEventListener('change', applySystemTheme)
  }, [settings.themeChosen, settings.themePreference])

  return (
    <PageErrorBoundary key={location.pathname}><Suspense fallback={<PageSkeleton />}><Routes>
      <Route path="/welcome" element={<LandingPage />} />
      <Route path="/landing" element={<LandingPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/disclaimer" element={<DisclaimerPage />} />
      <Route path="/refund-policy" element={<RefundPage />} />
      <Route path="/refund" element={<Navigate to="/refund-policy" replace />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/help" element={<HelpCenterPage />} />
      <Route path="/changelog" element={<ChangelogPage />} />
      <Route path="/contact" element={<ContactPage />} />

      <Route element={<PublicOnlyRoute />}>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      </Route>

      <Route element={<ProtectedRoute />}>
        <Route element={<OnboardingGate />}>
          <Route path="/onboarding" element={<Suspense fallback={<main className="obf-gate-message" role="status">Preparing onboarding…</main>}><OnboardingPage /></Suspense>} />
          <Route path="/plans" element={<PlansPage />} />
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/payment/success" element={<PaymentSuccessPage />} />
          <Route element={<RequireAdmin />}>
            <Route path="/admin/payments" element={<AdminPaymentsPage />} />
          </Route>

          <Route element={<RequireSubscription />}>
            <Route element={<ProtectedLayout />}>
              <Route path="/home" element={<Home />} />
              <Route path="/" element={<Suspense fallback={<Skeleton variant="dashboard" />}><Dashboard /></Suspense>} />
              <Route path="/journal" element={<Suspense fallback={<Skeleton variant="journal" />}><DailyJournal /></Suspense>} />
              <Route path="/trades" element={<Suspense fallback={<Skeleton variant="trade-log" />}><TradeLog /></Suspense>} />
              <Route path="/import" element={<TradeImport />} />
              <Route path="/reports" element={<Suspense fallback={<Skeleton variant="reports" />}><Reports /></Suspense>} />
              <Route path="/payouts" element={<Payouts />} />
              <Route path="/weekly-review" element={<WeeklyReview />} />
              <Route path="/progress-tracker" element={<ProgressTracker />} />
              <Route path="/notebook" element={<Suspense fallback={<Skeleton variant="notebook" />}><Notebook /></Suspense>} />
              <Route path="/playbooks" element={<Suspense fallback={<Skeleton variant="playbooks" />}><Playbooks /></Suspense>} />
              <Route path="/backtesting" element={<Backtesting />} />
              <Route path="/risk-calculator" element={<RiskCalculator />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes></Suspense></PageErrorBoundary>
  )
}
