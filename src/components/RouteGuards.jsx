import { useEffect, useRef } from 'react'
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useSubscription } from '../context/SubscriptionContext'
import { checkManualPaymentStatus } from '../data/manualPaymentStatus'
import {
  evaluateAdminGuard,
  evaluateSubscriptionGuard,
  shouldRedirectPaymentRecovery,
  shouldRunPaymentRecovery,
} from '../utils/accessControl'

function FullScreenLoader({ message = 'Loading...' }) {
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: 'var(--text-2)', background: 'var(--bg)' }}>
      <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
        <div style={{
          width: '32px',
          height: '32px',
          border: '3px solid var(--line)',
          borderTopColor: 'var(--purple)',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite',
        }} />
        <p style={{ margin: 0, fontSize: '14px', fontWeight: 500 }}>{message}</p>
      </div>
      <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
    </div>
  )
}

export function ProtectedRoute() {
  const { user, loading } = useAuth()
  const { isAdmin, adminLoading } = useSubscription()
  const location = useLocation()
  const navigate = useNavigate()
  const checkedPaymentRecovery = useRef(null)

  useEffect(() => {
    if (!user) {
      checkedPaymentRecovery.current = null
      return undefined
    }
    if (!shouldRunPaymentRecovery({
      user,
      authLoading: loading,
      isAdmin,
      adminLoading,
      pathname: location.pathname,
      search: location.search,
      checkedUserId: checkedPaymentRecovery.current,
    })) {
      return undefined
    }

    checkedPaymentRecovery.current = user.id
    let active = true
    checkManualPaymentStatus()
      .then((result) => {
        if (!active) return
        if (shouldRedirectPaymentRecovery(result)) {
          navigate('/payment/success?pending=true', { replace: true })
        }
      })
      .catch((error) => {
        if (active) checkedPaymentRecovery.current = null
        console.warn('Could not recover the latest payment status:', error)
      })

    return () => {
      active = false
    }
  }, [loading, user, isAdmin, adminLoading, location.pathname, location.search, navigate])

  if (loading && !user) return <FullScreenLoader />
  if (!user) return <Navigate to="/welcome" replace state={{ from: location }} />

  return <Outlet />
}

export function PublicOnlyRoute() {
  const { user, loading } = useAuth()
  const location = useLocation()

  if (loading && !user) return <FullScreenLoader />
  if (user) return <Navigate to={location.state?.from || '/'} replace />

  return <Outlet />
}

/**
 * Route guard requiring an active subscription (administrators are exempt).
 * Unsubscribed non-admin users are redirected to /plans.
 */
export function RequireSubscription() {
  const { user } = useAuth()
  const { hasActiveSubscription, isAdmin, loading, adminLoading } = useSubscription()
  const location = useLocation()

  const decision = evaluateSubscriptionGuard({
    user,
    hasActiveSubscription,
    isAdmin,
    loading,
    adminLoading,
  })

  if (decision.status === 'loading') {
    return <FullScreenLoader message="Checking subscription..." />
  }

  if (decision.status === 'redirect') {
    return <Navigate to={decision.redirectTo} replace state={{ from: location }} />
  }

  return <Outlet />
}

/**
 * Route guard requiring server-verified administrator access.
 * Non-admin users are redirected away from administrative pages.
 */
export function RequireAdmin() {
  const { user, loading: authLoading } = useAuth()
  const { isAdmin, adminLoading } = useSubscription()
  const location = useLocation()

  const decision = evaluateAdminGuard({
    user,
    isAdmin,
    authLoading,
    adminLoading,
  })

  if (decision.status === 'loading') {
    return <FullScreenLoader message="Checking permissions..." />
  }

  if (decision.status === 'redirect') {
    return <Navigate to={decision.redirectTo} replace state={{ from: location }} />
  }

  return <Outlet />
}
