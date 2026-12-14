import { supabase } from '../lib/supabase'

/**
 * Verifies administrator privileges using the existing server-side Edge Function
 * authorization check (`auth.user.id === ADMIN_USER_ID`).
 * Fail-closed: returns false on any error or non-admin response.
 */
export async function verifyServerAdminAccess() {
  try {
    const { data, error } = await supabase.functions.invoke('admin-notifications', {
      body: { action: 'list' },
    })
    if (error) return false
    return Boolean(data && Array.isArray(data.announcements))
  } catch {
    return false
  }
}
