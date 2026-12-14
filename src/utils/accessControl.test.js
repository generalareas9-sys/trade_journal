import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluateAdminGuard,
  evaluateSubscriptionGuard,
  isSubscriptionActive,
  shouldBypassOnboardingGate,
  shouldRedirectPaymentRecovery,
  shouldRunPaymentRecovery,
} from './accessControl.js'

const FUTURE = '2099-01-01T00:00:00.000Z'
const PAST = '2020-01-01T00:00:00.000Z'

test('1. Authenticated administrator without a subscription can access protected workspace routes', () => {
  const adminUser = { id: 'admin-uuid', email: 'admin@example.com' }
  const subActive = isSubscriptionActive(null)
  assert.equal(subActive, false)

  const guard = evaluateSubscriptionGuard({
    user: adminUser,
    hasActiveSubscription: subActive,
    isAdmin: true,
    loading: false,
    adminLoading: false,
  })
  assert.deepEqual(guard, { status: 'allow', isAdmin: true })

  const onboarding = shouldBypassOnboardingGate({
    isAdmin: true,
    adminLoading: false,
    onboardingCompleted: false,
  })
  assert.deepEqual(onboarding, { status: 'allow' })
})

test('2. Authenticated administrator without a subscription can access admin routes', () => {
  const adminUser = { id: 'admin-uuid', email: 'admin@example.com' }
  const adminGuard = evaluateAdminGuard({
    user: adminUser,
    isAdmin: true,
    authLoading: false,
    adminLoading: false,
  })
  assert.deepEqual(adminGuard, { status: 'allow' })

  const loadingGuard = evaluateAdminGuard({
    user: adminUser,
    isAdmin: false,
    authLoading: false,
    adminLoading: true,
  })
  assert.deepEqual(loadingGuard, { status: 'loading' })
})

test('3. Ordinary customer without a subscription is redirected to /plans', () => {
  const customer = { id: 'customer-uuid', email: 'trader@example.com' }
  const guard = evaluateSubscriptionGuard({
    user: customer,
    hasActiveSubscription: false,
    isAdmin: false,
    loading: false,
    adminLoading: false,
  })
  assert.deepEqual(guard, { status: 'redirect', redirectTo: '/plans' })
})

test('4. Ordinary customer with an active subscription can access the workspace', () => {
  const customer = { id: 'customer-uuid', email: 'trader@example.com' }
  const subActive = isSubscriptionActive(
    { status: 'active', current_period_end: FUTURE },
    Date.parse('2026-12-14T12:00:00.000Z'),
  )
  assert.equal(subActive, true)

  // Even while adminLoading is true, an active subscriber enters immediately.
  const guard = evaluateSubscriptionGuard({
    user: customer,
    hasActiveSubscription: subActive,
    isAdmin: false,
    loading: false,
    adminLoading: true,
  })
  assert.deepEqual(guard, { status: 'allow', isAdmin: false })
})

test('5. Ordinary customer with an expired or inactive subscription is blocked', () => {
  const customer = { id: 'customer-uuid', email: 'trader@example.com' }
  const now = Date.parse('2026-12-14T12:00:00.000Z')

  assert.equal(isSubscriptionActive({ status: 'active', current_period_end: PAST }, now), false)
  assert.equal(isSubscriptionActive({ status: 'inactive', current_period_end: FUTURE }, now), false)
  assert.equal(isSubscriptionActive({ status: 'canceled', current_period_end: FUTURE }, now), false)

  const guard = evaluateSubscriptionGuard({
    user: customer,
    hasActiveSubscription: false,
    isAdmin: false,
    loading: false,
    adminLoading: false,
  })
  assert.deepEqual(guard, { status: 'redirect', redirectTo: '/plans' })
})

test('6. Pending and rejected payment recovery continues working for customers and does not hijack admins', () => {
  const customer = { id: 'customer-uuid' }
  const admin = { id: 'admin-uuid' }

  assert.equal(
    shouldRunPaymentRecovery({
      user: customer,
      authLoading: false,
      isAdmin: false,
      adminLoading: false,
      pathname: '/',
      search: '',
      checkedUserId: null,
    }),
    true,
  )

  assert.equal(
    shouldRunPaymentRecovery({
      user: admin,
      authLoading: false,
      isAdmin: true,
      adminLoading: false,
      pathname: '/',
      search: '',
      checkedUserId: null,
    }),
    false,
  )

  assert.equal(
    shouldRunPaymentRecovery({
      user: customer,
      authLoading: false,
      isAdmin: false,
      adminLoading: true,
      pathname: '/',
      search: '',
      checkedUserId: null,
    }),
    false,
  )

  assert.equal(shouldRedirectPaymentRecovery({ hasRequest: true, status: 'pending', subscriptionActive: false }), true)
  assert.equal(shouldRedirectPaymentRecovery({ hasRequest: true, status: 'rejected', subscriptionActive: false }), true)
  assert.equal(shouldRedirectPaymentRecovery({ hasRequest: true, status: 'approved', subscriptionActive: false }), true)
  assert.equal(shouldRedirectPaymentRecovery({ hasRequest: true, status: 'approved', subscriptionActive: true }), false)
  assert.equal(shouldRedirectPaymentRecovery({ hasRequest: false }), false)
})

test('7. Unauthenticated user cannot access protected workspace or admin routes', () => {
  const subGuard = evaluateSubscriptionGuard({
    user: null,
    hasActiveSubscription: false,
    isAdmin: true,
    loading: false,
    adminLoading: false,
  })
  assert.deepEqual(subGuard, { status: 'redirect', redirectTo: '/welcome' })

  const adminGuard = evaluateAdminGuard({
    user: null,
    isAdmin: false,
    authLoading: false,
    adminLoading: false,
  })
  assert.deepEqual(adminGuard, { status: 'redirect', redirectTo: '/welcome' })
})

test('8. Ordinary customers (even with active subscription) cannot access administrative routes', () => {
  const customer = { id: 'customer-uuid', email: 'trader@example.com' }
  const adminGuard = evaluateAdminGuard({
    user: customer,
    isAdmin: false,
    authLoading: false,
    adminLoading: false,
  })
  assert.deepEqual(adminGuard, { status: 'redirect', redirectTo: '/' })
})
