import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/')

  const rawData = window.atob(base64)
  return Uint8Array.from(rawData, (char) => char.charCodeAt(0))
}

function getPushSupport() {
  const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isStandalone = navigator.standalone === true
    || window.matchMedia('(display-mode: standalone)').matches
  const iosInstallRequired = isAppleMobile && !isStandalone
  const supported = window.isSecureContext
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window
    && !iosInstallRequired
  return { supported, iosInstallRequired }
}

function getDeviceLabel() {
  const agent = navigator.userAgent
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /CriOS|Chrome\//.test(agent)
      ? 'Chrome'
      : /FxiOS|Firefox\//.test(agent)
        ? 'Firefox'
        : /Safari\//.test(agent)
          ? 'Safari'
          : 'Browser'
  const platform = /iPhone|iPad|iPod/i.test(agent)
    ? 'iPhone / iPad'
    : /Android/i.test(agent)
      ? 'Android'
      : /Windows/i.test(agent)
        ? 'Windows'
        : /Macintosh|Mac OS/i.test(agent)
          ? 'Mac'
          : /Linux/i.test(agent)
            ? 'Linux'
            : 'device'
  return `${browser} on ${platform}`
}

export default function useBrowserPush() {
  const { user } = useAuth()
  const userId = user?.id || null
  const [supported, setSupported] = useState(false)
  const [iosInstallRequired, setIosInstallRequired] = useState(false)
  const [permission, setPermission] = useState('default')
  const [enabled, setEnabled] = useState(false)
  const [devices, setDevices] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const refreshDevices = useCallback(async (endpoint = '') => {
    if (!userId) {
      setDevices([])
      setEnabled(false)
      return []
    }

    const { data, error: listError } = await supabase.functions.invoke(
      'push-subscriptions',
      { body: { action: 'list', endpoint } },
    )
    if (listError) throw listError
    if (data?.error) throw new Error(data.error)

    const registeredDevices = Array.isArray(data?.devices) ? data.devices : []
    setDevices(registeredDevices)
    setEnabled(permission === 'granted' && registeredDevices.some((device) => device.is_current))
    return registeredDevices
  }, [permission, userId])

  useEffect(() => {
    let active = true
    const { supported: available, iosInstallRequired: needsInstall } = getPushSupport()
    setSupported(available)
    setIosInstallRequired(needsInstall)
    if ('Notification' in window) setPermission(Notification.permission)
    if (!available) {
      setEnabled(false)
      if (!userId) setDevices([])
      else void refreshDevices().catch((listError) => {
        console.error('Registered push devices could not be loaded:', listError)
        if (active) setError('Registered devices could not be loaded.')
      })
      return () => { active = false }
    }

    const initialize = async () => {
      try {
        const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
        const subscription = await registration.pushManager.getSubscription()
        await refreshDevices(subscription?.endpoint || '')
        if (active) setError('')
      } catch (initializeError) {
        if (!active) return
        console.error('Service worker or registered device initialization failed:', initializeError)
        setError('Browser notifications could not be initialized.')
      }
    }
    void initialize()

    const updatePermission = () => setPermission(Notification.permission)
    window.addEventListener('focus', updatePermission)
    document.addEventListener('visibilitychange', updatePermission)
    return () => {
      active = false
      window.removeEventListener('focus', updatePermission)
      document.removeEventListener('visibilitychange', updatePermission)
    }
  }, [refreshDevices, userId])

  const enable = useCallback(async () => {
    if (!userId) {
      setError('Please sign in first.')
      return false
    }

    if (!supported) {
      setError('Your browser does not support push notifications.')
      return false
    }

    setBusy(true)
    setError('')

    try {
      const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY

      if (!vapidPublicKey) {
        throw new Error('Browser notification configuration is missing.')
      }
      if (Notification.permission === 'denied') {
        throw new Error('Notifications are blocked. Change this site’s permission in browser settings before enabling them.')
      }

      const result = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission()
      setPermission(result)

      if (result !== 'granted') {
        throw new Error('Notification permission was not granted.')
      }

      const registration = await navigator.serviceWorker.ready
      let subscription = await registration.pushManager.getSubscription()

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        })
      }

      const { error: saveError } = await supabase.functions.invoke(
        'push-subscriptions',
        {
          body: {
            action: 'subscribe',
            subscription: subscription.toJSON(),
            deviceLabel: getDeviceLabel(),
          },
        },
      )

      if (saveError) throw saveError

      await refreshDevices(subscription.endpoint)
      return true
    } catch (err) {
      console.error('Enabling browser notifications failed:', err)
      setError(err.message || 'Could not enable browser notifications.')
      return false
    } finally {
      setBusy(false)
    }
  }, [userId, supported, refreshDevices])

  const disable = useCallback(async () => {
    if (!userId) {
      setError('Please sign in first.')
      return false
    }
    setBusy(true)
    setError('')

    try {
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()

      if (!subscription) {
        await refreshDevices()
        return true
      }

      const { error: removeError } = await supabase.functions.invoke(
        'push-subscriptions',
        {
          body: {
            action: 'unsubscribe',
            endpoint: subscription.endpoint,
          },
        },
      )

      if (removeError) throw removeError

      const removed = await subscription.unsubscribe()
      await refreshDevices(subscription.endpoint)
      if (!removed) throw new Error('The browser could not remove this subscription.')
      return true
    } catch (err) {
      console.error('Disabling browser notifications failed:', err)
      setError(err.message || 'Could not disable browser notifications.')
      return false
    } finally {
      setBusy(false)
    }
  }, [userId, refreshDevices])

  const removeDevice = useCallback(async (device) => {
    if (!userId || !device?.id) {
      setError('Sign in to manage registered devices.')
      return false
    }

    setBusy(true)
    setError('')
    try {
      let localSubscription = null
      if (supported && device.is_current) {
        const registration = await navigator.serviceWorker.ready
        localSubscription = await registration.pushManager.getSubscription()
      }
      const { error: removeError } = await supabase.functions.invoke(
        'push-subscriptions',
        { body: { action: 'unsubscribe', subscriptionId: device.id } },
      )
      if (removeError) throw removeError

      const localRemoved = localSubscription?.endpoint && device.is_current
        ? await localSubscription.unsubscribe()
        : true
      await refreshDevices(localSubscription?.endpoint || '')
      if (!localRemoved) throw new Error('This browser could not remove its local subscription.')
      return true
    } catch (removeError) {
      console.error('Removing a registered push device failed:', removeError)
      setError(removeError.message || 'Could not remove this device.')
      return false
    } finally {
      setBusy(false)
    }
  }, [supported, userId, refreshDevices])

  return {
    supported,
    iosInstallRequired,
    permission,
    enabled,
    devices,
    busy,
    error,
    enable,
    disable,
    removeDevice,
    refreshDevices,
  }
}