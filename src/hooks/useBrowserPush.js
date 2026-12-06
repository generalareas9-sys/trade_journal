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

export default function useBrowserPush() {
  const { user } = useAuth()
  const [supported, setSupported] = useState(false)
  const [permission, setPermission] = useState('default')
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const available =
      typeof window !== 'undefined' &&
      window.isSecureContext &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window

    setSupported(available)

    if (available) {
      setPermission(Notification.permission)

      navigator.serviceWorker
        .register('/sw.js')
        .then((registration) => registration.pushManager.getSubscription())
        .then((subscription) => setEnabled(Boolean(subscription)))
        .catch((err) => {
          console.error('Service worker registration failed:', err)
          setError('Browser notifications could not be initialized.')
        })
    }
  }, [])

  const enable = useCallback(async () => {
    if (!user) {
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

      const result = await Notification.requestPermission()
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
          },
        },
      )

      if (saveError) throw saveError

      setEnabled(true)
      return true
    } catch (err) {
      console.error('Enabling browser notifications failed:', err)
      setError(err.message || 'Could not enable browser notifications.')
      return false
    } finally {
      setBusy(false)
    }
  }, [user, supported])

  const disable = useCallback(async () => {
    setBusy(true)
    setError('')

    try {
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()

      if (!subscription) {
        setEnabled(false)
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

      if (!removed) {
        throw new Error('The browser could not remove this subscription.')
      }

      setEnabled(false)
      return true
    } catch (err) {
      console.error('Disabling browser notifications failed:', err)
      setError(err.message || 'Could not disable browser notifications.')
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  return {
    supported,
    permission,
    enabled,
    busy,
    error,
    enable,
    disable,
  }
}