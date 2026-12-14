export function isSubscriptionActive(subscription, now = Date.now()) {
  if (!subscription || subscription.status !== 'active') return false
  const expiresAtMs = Date.parse(subscription.current_period_end)
  return Number.isFinite(expiresAtMs) && expiresAtMs > now
}

export function evaluateSubscriptionGuard({
  user = null,
  hasActiveSubscription = false,
  isAdmin = false,
  loading = false,
  adminLoading = false,
} = {}) {
  if (!user) {
    return { status: 'redirect', redirectTo: '/welcome' }
  }
  if (loading || (!hasActiveSubscription && adminLoading)) {
    return { status: 'loading' }
  }
  if (isAdmin || hasActiveSubscription) {
    return { status: 'allow', isAdmin: Boolean(isAdmin) }
  }
  return { status: 'redirect', redirectTo: '/plans' }
}

export function evaluateAdminGuard({
  user = null,
  isAdmin = false,
  authLoading = false,
  adminLoading = false,
} = {}) {
  if (authLoading && !user) {
    return { status: 'loading' }
  }
  if (!user) {
    return { status: 'redirect', redirectTo: '/welcome' }
  }
  if (adminLoading) {
    return { status: 'loading' }
  }
  if (!isAdmin) {
    return { status: 'redirect', redirectTo: '/' }
  }
  return { status: 'allow' }
}

export function shouldRunPaymentRecovery({
  user = null,
  authLoading = false,
  isAdmin = false,
  adminLoading = false,
  pathname = '/',
  search = '',
  checkedUserId = null,
} = {}) {
  if (authLoading || !user || adminLoading || isAdmin) return false
  const isPaymentStatusPage = pathname === '/payment/success'
  const isAdminRoute = pathname.startsWith('/admin')
  const isExplicitCheckoutRetry = new URLSearchParams(search).get('retry') === 'true'
  if (isPaymentStatusPage || isAdminRoute || isExplicitCheckoutRetry) return false
  return checkedUserId !== user.id
}

export function shouldRedirectPaymentRecovery(result) {
  if (!result?.hasRequest) return false
  return (
    result.status === 'pending' ||
    result.status === 'rejected' ||
    (result.status === 'approved' && !result.subscriptionActive)
  )
}

export function shouldBypassOnboardingGate({
  isAdmin = false,
  adminLoading = false,
  onboardingCompleted = false,
} = {}) {
  if (onboardingCompleted) return { status: 'allow' }
  if (adminLoading) return { status: 'loading' }
  if (isAdmin) return { status: 'allow' }
  return { status: 'check_activity' }
}
