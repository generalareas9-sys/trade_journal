import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'

const ANNOUNCEMENT_FIELDS = 'id,title,message,category,destination_path,audience,target_plan,status,scheduled_at,published_at,expires_at,created_at'

export default function useAnnouncementNotifications() {
  const { user } = useAuth()
  const userId = user?.id || null
  const [announcements, setAnnouncements] = useState([])
  const [loading, setLoading] = useState(Boolean(userId))
  const [error, setError] = useState('')
  const [realtimeIssue, setRealtimeIssue] = useState('')
  const requestId = useRef(0)
  const hasLoaded = useRef(false)
  const refreshTimer = useRef(null)

  const refresh = useCallback(async () => {
    if (!userId) {
      setAnnouncements([])
      setLoading(false)
      return
    }

    const request = ++requestId.current
    if (!hasLoaded.current) setLoading(true)
    try {
      const [announcementResult, readResult] = await Promise.all([
        supabase
          .from('announcements')
          .select(ANNOUNCEMENT_FIELDS)
          .order('scheduled_at', { ascending: false }),
        supabase
          .from('announcement_reads')
          .select('announcement_id,read_at,archived_at')
          .eq('user_id', userId),
      ])

      if (announcementResult.error) throw announcementResult.error
      if (readResult.error) throw readResult.error
      if (request !== requestId.current) return

      const readStates = new Map((readResult.data || []).map((item) => [item.announcement_id, item]))
      setAnnouncements((announcementResult.data || []).map((item) => {
        const readState = readStates.get(item.id)
        return {
          ...item,
          read_at: readState?.read_at || null,
          archived_at: readState?.archived_at || null,
        }
      }))
      setError('')
      hasLoaded.current = true
    } catch (fetchError) {
      if (request !== requestId.current) return
      console.error('Could not load in-app announcements:', fetchError)
      setError(fetchError instanceof Error ? fetchError.message : 'Could not load announcements.')
    } finally {
      if (request === requestId.current) setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    requestId.current += 1
    hasLoaded.current = false
    setAnnouncements([])
    setError('')
    setRealtimeIssue('')
    setLoading(Boolean(userId))
    if (!userId) return undefined

    void refresh()
    const queueRefresh = () => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
      refreshTimer.current = window.setTimeout(() => {
        refreshTimer.current = null
        void refresh()
      }, 120)
    }
    const channel = supabase
      .channel(`announcement-center:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'announcements' }, queueRefresh)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'announcement_reads', filter: `user_id=eq.${userId}` },
        queueRefresh,
      )
      .subscribe((status, subscriptionError) => {
        if (status === 'SUBSCRIBED') {
          setRealtimeIssue('')
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          const message = subscriptionError?.message || 'Live notifications are unavailable; refresh to check for updates.'
          console.error('In-app notification realtime subscription failed:', subscriptionError || status)
          setRealtimeIssue(message)
        }
      })

    const refreshWhenVisible = () => {
      if (!document.hidden) void refresh()
    }
    const refreshInterval = window.setInterval(refreshWhenVisible, 60_000)
    document.addEventListener('visibilitychange', refreshWhenVisible)

    return () => {
      requestId.current += 1
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current)
      refreshTimer.current = null
      window.clearInterval(refreshInterval)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      void supabase.removeChannel(channel)
    }
  }, [userId, refresh])

  const markRead = useCallback(async (announcementId) => {
    if (!userId) return false
    const readAt = new Date().toISOString()
    const { error: writeError } = await supabase
      .from('announcement_reads')
      .upsert({
        user_id: userId,
        announcement_id: announcementId,
        read_at: readAt,
        archived_at: null,
      }, { onConflict: 'announcement_id,user_id' })

    if (writeError) {
      console.error('Could not mark announcement as read:', writeError)
      setError(writeError.message || 'Could not save notification read status.')
      return false
    }

    setAnnouncements((current) => current.map((item) => item.id === announcementId
      ? { ...item, read_at: readAt, archived_at: null }
      : item))
    setError('')
    return true
  }, [userId])

  const markAllRead = useCallback(async () => {
    if (!userId) return false
    const unread = announcements.filter((item) => !item.read_at && !item.archived_at)
    if (!unread.length) return true
    const readAt = new Date().toISOString()
    const { error: writeError } = await supabase
      .from('announcement_reads')
      .upsert(unread.map((item) => ({
        user_id: userId,
        announcement_id: item.id,
        read_at: readAt,
        archived_at: null,
      })), { onConflict: 'announcement_id,user_id' })

    if (writeError) {
      console.error('Could not mark all announcements as read:', writeError)
      setError(writeError.message || 'Could not save notification read status.')
      return false
    }

    setAnnouncements((current) => current.map((item) => item.archived_at
      ? item
      : { ...item, read_at: item.read_at || readAt }))
    setError('')
    return true
  }, [announcements, userId])

  const archiveRead = useCallback(async () => {
    if (!userId) return false
    const readIds = announcements
      .filter((item) => item.read_at && !item.archived_at)
      .map((item) => item.id)
    if (!readIds.length) return true

    const archivedAt = new Date().toISOString()
    const { error: writeError } = await supabase
      .from('announcement_reads')
      .update({ archived_at: archivedAt })
      .eq('user_id', userId)
      .in('announcement_id', readIds)

    if (writeError) {
      console.error('Could not archive read announcements:', writeError)
      setError(writeError.message || 'Could not archive read notifications.')
      return false
    }

    setAnnouncements((current) => current.map((item) => item.read_at && !item.archived_at
      ? { ...item, archived_at: archivedAt }
      : item))
    setError('')
    return true
  }, [announcements, userId])

  return {
    announcements,
    loading,
    error,
    realtimeIssue,
    refresh,
    markRead,
    markAllRead,
    archiveRead,
  }
}
