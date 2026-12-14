import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Building2, Check, Download, FileUp, LoaderCircle, Plus, RefreshCw, Search, Shield, SlidersHorizontal, Database, Trash2, UserRound, X } from 'lucide-react'
import { useJournal } from '../hooks/useJournal'
import { clearUserDrafts, useDraft } from '../hooks/useDraft'
import { useAuth } from '../context/AuthContext'
import { migrateBackup } from '../context/DataContext'
import { supabase } from '../lib/supabase'
import { deleteAllUserRows, getUserDataCounts } from '../data/repo'
import { deleteScreenshot, deleteUserScreenshots, uploadAvatar } from '../data/storage'
import ProfileAvatar from '../components/ProfileAvatar'
import { brokerOptions } from './Onboarding/onboardingSteps'
import { currency } from '../utils/trading'
import './SettingsPage.css'
import '../settings-extra.css'

const TABS = [
  ['Profile', UserRound],
  ['Security', Shield],
  ['Accounts', Building2],
  ['Preferences', SlidersHorizontal],
  ['Data', Database],
  ['Danger zone', Trash2],
]
const ACCOUNT_TYPES = ['Broker', 'Prop firm', 'Trading platform']
const PROP_FIRMS = new Set(['Topstep', 'Apex'])
const TRADING_PLATFORMS = new Set(['MetaTrader 5 (MT5)', 'MetaTrader 4 (MT4)', 'NinjaTrader', 'Rithmic', 'TradingView', 'cTrader'])
const ACCOUNT_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD']

function providersForType(type) {
  return brokerOptions.filter((provider) => {
    if (provider === 'Other (type your own)') return true
    if (type === 'Prop firm') return PROP_FIRMS.has(provider)
    if (type === 'Trading platform') return TRADING_PLATFORMS.has(provider)
    return !PROP_FIRMS.has(provider) && !TRADING_PLATFORMS.has(provider)
  })
}

function initials(name, email) {
  const words = (name || email || '?').trim().split(/[\s@._-]+/).filter(Boolean)
  return words.slice(0, 2).map((word) => word[0]?.toUpperCase()).join('') || '?'
}

function passwordLevel(value) {
  if (!value) return 'empty'
  if (value.length >= 12 && /[A-Z]/.test(value) && /\d/.test(value) && /[^A-Za-z0-9]/.test(value)) return 'strong'
  if (value.length >= 10 && /[A-Za-z]/.test(value) && /\d/.test(value)) return 'good'
  if (value.length >= 8) return 'fair'
  return 'weak'
}

function downloadFile(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

export function SettingsPage() {
  const {
    accounts = [], account, setAccount, addAccount, updateAccount, deleteAccount, dark, setThemeChoice, profile = {}, setProfile,
    settings = {}, setSettings, trades = [],
    journal = {}, notes = [], playbooks = [], clearAllTrades, replaceData, exportBackup, flushPendingSaves,
  } = useJournal()
  const { user, profile: authProfile, refreshProfile, signOut } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState(() => TABS.some(([label]) => label === searchParams.get('tab')) ? searchParams.get('tab') : 'Profile')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [backup, setBackup] = useState(null)
  const [backupConfirmationText, setBackupConfirmationText] = useState('')
  const [deleteTradesText, setDeleteTradesText] = useState('')
  const [deleteAccountText, setDeleteAccountText] = useState('')
  const [draftName, setDraftName] = useState('')
  const [draftCountry, setDraftCountry] = useState('')
  const fileRef = useRef(null)
  const avatarFileRef = useRef(null)
  const avatarPreviewRef = useRef('')
  const [avatarPreview, setAvatarPreview] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [connectionCounts, setConnectionCounts] = useState(null)
  const [connectionLoading, setConnectionLoading] = useState(false)
  const [connectionError, setConnectionError] = useState('')
  const [accountWizardStep, setAccountWizardStep] = useState('')
  const [accountType, setAccountType] = useState('Broker')
  const [accountSearch, setAccountSearch] = useState('')
  const [selectedProvider, setSelectedProvider] = useState('')
  const [customProvider, setCustomProvider] = useState('')
  const [accountDraft, setAccountDraft] = useState({ name: '', currency: 'USD' })
  const [editingAccountId, setEditingAccountId] = useState('')
  const displayName = profile.name || authProfile?.display_name || user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || ''
  const nameDraft = useDraft('settings-profile-name', displayName)
  const avatarPath = authProfile?.settings?.avatarPath || authProfile?.settings?.appSettings?.avatarPath || ''
  const avatarInitials = initials(displayName, user?.email)
  const themePreference = settings.themeChosen === true && ['light', 'dark', 'system'].includes(settings.themePreference)
    ? settings.themePreference
    : 'dark'
  const projectHost = (() => {
    try {
      return new URL(import.meta.env.VITE_SUPABASE_URL).host
    } catch (error) {
      console.error('Could not read the Supabase project host:', error)
      return 'Unavailable'
    }
  })()

  const refreshConnectionCounts = useCallback(async () => {
    if (!user?.id) return
    setConnectionLoading(true)
    setConnectionError('')
    const result = await getUserDataCounts(user.id)
    if (result.error) {
      setConnectionError(result.error.message || 'Could not load row counts.')
      setConnectionCounts(null)
    } else {
      setConnectionCounts(result.data)
    }
    setConnectionLoading(false)
  }, [user?.id])

  useEffect(() => { void refreshConnectionCounts() }, [refreshConnectionCounts])

  useEffect(() => {
    if (nameDraft.hasDraft) setDraftName(nameDraft.value)
    else setDraftName(profile.name || displayName)
    setDraftCountry(profile.country || '')
  }, [profile.name, profile.country, displayName, nameDraft.hasDraft])

  useEffect(() => () => {
    if (avatarPreviewRef.current) URL.revokeObjectURL(avatarPreviewRef.current)
  }, [])

  const notifyError = (value) => { setMessage(''); setError(value) }
  const notifySuccess = (value) => { setError(''); setMessage(value) }
  const changeThemePreference = (preference) => {
    setThemeChoice(preference)
  }
  const openAccountWizard = () => {
    setAccountType('Broker')
    setAccountSearch('')
    setSelectedProvider('')
    setCustomProvider('')
    setAccountDraft({ name: '', currency: 'USD' })
    setEditingAccountId('')
    setAccountWizardStep('provider')
    setError('')
    setMessage('')
  }
  const closeAccountWizard = () => setAccountWizardStep('')
  const chooseProvider = (provider) => {
    setSelectedProvider(provider)
    setCustomProvider('')
    setAccountSearch('')
    setAccountWizardStep('method')
  }
  const saveManagedAccount = (event) => {
    event.preventDefault()
    const provider = selectedProvider === 'Other (type your own)' ? customProvider.trim() : selectedProvider
    const name = accountDraft.name.trim()
    if (!provider) {
      notifyError('Choose or enter a broker, prop firm, or trading platform.')
      return
    }
    if (!name) {
      notifyError('Enter a name for this account.')
      return
    }
    const patch = { name, broker: provider, currency: accountDraft.currency }
    if (editingAccountId) updateAccount(editingAccountId, patch)
    else addAccount(patch)
    closeAccountWizard()
    notifySuccess(editingAccountId ? 'Account details updated.' : 'Account added.')
  }
  const startAccountEdit = (item) => {
    setSelectedProvider(item.broker || 'Other (type your own)')
    setCustomProvider(item.broker || '')
    setAccountDraft({ name: item.name || '', currency: ACCOUNT_CURRENCIES.includes(item.currency) ? item.currency : 'USD' })
    setEditingAccountId(item.id)
    setAccountWizardStep('manual')
    setError('')
    setMessage('')
  }
  const continueToFileImport = () => {
    const provider = selectedProvider === 'Other (type your own)' ? customProvider.trim() : selectedProvider
    if (!provider) {
      notifyError('Choose or enter a broker, prop firm, or trading platform first.')
      return
    }
    addAccount({
      name: accountDraft.name.trim() || `${provider} account`,
      broker: provider,
      currency: accountDraft.currency,
    })
    closeAccountWizard()
    navigate('/import')
  }
  const removeManagedAccount = (item) => {
    if (!window.confirm(`Delete “${item.name}”? Trades assigned to this account will remain in your journal.`)) return
    deleteAccount(item.id)
    notifySuccess(`“${item.name}” was deleted.`)
  }
  const authErrorMessage = (authError, action) => {
    const rawMessage = authError?.message || ''
    if (/fetch|network|failed to reach/i.test(rawMessage)) return 'A network error occurred. Check your connection and try again.'
    if (action === 'password' && /password|weak|length|characters/i.test(rawMessage)) return 'Choose a password that meets the account security requirements.'
    return rawMessage || `Could not ${action === 'email' ? 'update your email' : 'update your password'}. Please try again.`
  }

  const saveProfile = async (avatarChanges = {}) => {
    setBusy(true)
    const nextProfile = { ...profile, name: draftName.trim(), country: draftCountry.trim() }
    setProfile(nextProfile)
    const hasAvatarChange = Object.prototype.hasOwnProperty.call(avatarChanges, 'avatarPath')
    const nextAvatarPath = hasAvatarChange
      ? avatarChanges.avatarPath
      : authProfile?.settings?.avatarPath || authProfile?.settings?.appSettings?.avatarPath || null
    setSettings({ ...settings, avatarPath: nextAvatarPath })
    const saved = await flushPendingSaves()
    setBusy(false)
    if (saved?.error) {
      notifyError(`Could not save profile: ${saved.error.message}`)
      return false
    }
    await refreshProfile()
    nameDraft.clearDraft(draftName.trim())
    notifySuccess('Profile saved.')
    return true
  }

  const signOutAndClearDrafts = async () => {
    const flushed = await flushPendingSaves()
    if (flushed?.error) return flushed
    const result = await signOut()
    if (!result?.error) clearUserDrafts(user?.id)
    return result
  }

  const clearAvatarPreview = () => {
    if (avatarPreviewRef.current) URL.revokeObjectURL(avatarPreviewRef.current)
    avatarPreviewRef.current = ''
    setAvatarPreview('')
  }

  const uploadProfilePhoto = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setMessage('')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      notifyError('Choose a PNG, JPG, or WebP image.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      notifyError('Choose an image that is 5 MB or smaller.')
      return
    }

    clearAvatarPreview()
    const previewUrl = URL.createObjectURL(file)
    avatarPreviewRef.current = previewUrl
    setAvatarPreview(previewUrl)
    setAvatarBusy(true)
    setMessage('Uploading your photo…')

    const uploaded = await uploadAvatar(user.id, file)
    if (uploaded.error) {
      console.error('Profile photo upload failed:', uploaded.error)
      clearAvatarPreview()
      setAvatarBusy(false)
      notifyError(uploaded.error.message === 'Unable to load this image. Try another file.'
        ? uploaded.error.message
        : 'Could not upload your photo. Please try again.')
      return
    }

    const saved = await saveProfile({ avatarPath: uploaded.path })
    if (!saved) {
      if (avatarPath !== uploaded.path) {
        const cleanup = await deleteScreenshot(uploaded.path)
        if (cleanup.error) console.error('Could not clean up an unsaved profile photo:', cleanup.error)
      }
      clearAvatarPreview()
      setAvatarBusy(false)
      return
    }
    setSettings((current) => ({ ...current, avatarPath: uploaded.path }))
    clearAvatarPreview()
    setAvatarBusy(false)
    notifySuccess('Profile photo uploaded.')
  }

  const removeProfilePhoto = async () => {
    if (!avatarPath) return
    setError('')
    setMessage('')
    setAvatarBusy(true)
    const saved = await saveProfile({ avatarPath: null })
    if (!saved) {
      setAvatarBusy(false)
      return
    }
    setSettings((current) => ({ ...current, avatarPath: null }))
    const removed = await deleteScreenshot(avatarPath)
    setAvatarBusy(false)
    if (removed.error) {
      console.error('Could not remove profile photo from storage:', removed.error)
      notifyError('Your profile photo was removed, but the stored image could not be deleted. Please try again later.')
      return
    }
    notifySuccess('Profile photo removed.')
  }

  const changeEmail = async (event) => {
    event.preventDefault()
    setBusy(true)
    const { error: updateError } = await supabase.auth.updateUser({ email: newEmail.trim() })
    setBusy(false)
    if (updateError) notifyError(authErrorMessage(updateError, 'email'))
    else {
      setNewEmail('')
      notifySuccess('Check your new email address for a confirmation link.')
    }
  }

  const changePassword = async (event) => {
    event.preventDefault()
    if (newPassword.length < 8) return notifyError('Password must be at least 8 characters.')
    if (newPassword !== confirmPassword) return notifyError('Passwords do not match.')
    setBusy(true)
    const { error: updateError } = await supabase.auth.updateUser({ password: newPassword })
    setBusy(false)
    if (updateError) notifyError(authErrorMessage(updateError, 'password'))
    else {
      setNewPassword('')
      setConfirmPassword('')
      notifySuccess('Password updated.')
    }
  }

  const downloadJson = () => {
    const data = exportBackup()
    downloadFile('tradejournal-backup.json', JSON.stringify({
      ...data,
      profile: { ...data.profile, displayName },
    }, null, 2), 'application/json')
    notifySuccess('Your data backup was downloaded.')
  }

  const downloadCsv = () => {
    const columns = ['date', 'symbol', 'side', 'entry', 'exit', 'size', 'pnl', 'fees', 'strategy', 'tags']
    const quote = (value) => `"${String(Array.isArray(value) ? value.join('; ') : value ?? '').replaceAll('"', '""')}"`
    const csv = [columns.join(','), ...trades.map((trade) => columns.map((key) => quote(trade[key])).join(','))].join('\r\n')
    downloadFile('tradejournal-trades.csv', `\uFEFF${csv}`, 'text/csv;charset=utf-8')
    notifySuccess('Trades CSV was downloaded.')
  }

  const inspectBackup = async (file) => {
    setError('')
    setMessage('')
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text())
      const validated = migrateBackup(parsed)
      setBackup({ data: parsed, validated, counts: {
        accounts: validated.accounts?.length || 0, trades: validated.trades.length,
        payouts: validated.payouts?.length || 0,
        journal: Object.keys(validated.journal || {}).length, notes: validated.notes?.length || 0,
        playbooks: validated.playbooks?.length || 0,
      } })
    } catch (parseError) {
      notifyError(`Backup is not valid: ${parseError.message}`)
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  const importBackup = async () => {
    if (!backup) return
    if (backupConfirmationText !== 'DELETE') return
    if (!window.confirm('Importing this backup replaces your current cloud data. Continue?')) return
    setBusy(true)
    let result
    try {
      result = await replaceData(backup.data)
    } finally {
      setBusy(false)
    }
    if (result?.error) return notifyError(`Backup import was incomplete: ${result.error.message || 'Unknown error'}`)
    setBackup(null)
    setBackupConfirmationText('')
    notifySuccess('Backup imported.')
  }

  const removeTrades = async () => {
    if (deleteTradesText !== 'DELETE') return
    if (!window.confirm(`Permanently delete all ${trades.length} trades and their screenshot files?`)) return
    setBusy(true)
    const result = await clearAllTrades()
    if (result.error) {
      setBusy(false)
      return notifyError(`Could not delete trades: ${result.error.message || 'Unknown error'}`)
    }
    setBusy(false)
    setDeleteTradesText('')
    notifySuccess(`Deleted ${result.data?.count || 0} trades.`)
  }

  const removeAccount = async () => {
    if (deleteAccountText !== 'DELETE') return
    if (!window.confirm('Permanently delete all account data and remove your authentication account? This cannot be undone.')) return
    setBusy(true)
    setError('')
    const rows = await deleteAllUserRows(user.id)
    if (rows.error) {
      setBusy(false)
      return notifyError(`Account cleanup was incomplete. Database: ${rows.error.message || 'Unknown error'}`)
    }
    const files = await deleteUserScreenshots(user.id)
    if (files.error) {
      setBusy(false)
      return notifyError(`Account cleanup was incomplete. Files: ${files.error.message || 'Unknown error'}`)
    }
    let functionUnavailable = false
    try {
      const { error: functionError } = await supabase.functions.invoke('delete-account')
      functionUnavailable = Boolean(functionError)
    } catch {
      functionUnavailable = true
    }
    if (functionUnavailable) window.alert('Your data was deleted. Account removal needs the delete-account function to be deployed.')
    await signOutAndClearDrafts()
    setBusy(false)
    navigate('/welcome', { replace: true })
  }

  const tabContent = () => {
    if (tab === 'Profile') return <div className="settings-tab-content">
      <div className="settings-avatar-row">
        <button className="settings-avatar-trigger" type="button" aria-label="Choose a profile photo" onClick={() => avatarFileRef.current?.click()} disabled={avatarBusy || busy}>
          <ProfileAvatar className="settings-avatar-preview" path={avatarPath} initials={avatarInitials} previewUrl={avatarPreview} refreshKey={authProfile} />
        </button>
        <div className="settings-avatar-actions">
          <input ref={avatarFileRef} className="settings-avatar-file" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Choose profile photo file" onChange={uploadProfilePhoto} />
          <button className="button-secondary" type="button" onClick={() => avatarFileRef.current?.click()} disabled={avatarBusy || busy}>
            {avatarBusy ? <><LoaderCircle className="settings-avatar-spinner" size={16} />Uploading...</> : 'Upload photo'}
          </button>
          <button className="button-secondary" type="button" onClick={removeProfilePhoto} disabled={!avatarPath || avatarBusy || busy}>Remove photo</button>
        </div>
      </div>
      <p className="set-profile-email">Current email <strong>{user?.email || '—'}</strong></p>
      {nameDraft.wasRestored && <div role="status"><span>Draft restored from {nameDraft.formatDraftTime(nameDraft.savedAt)}</span> <button type="button" onClick={() => { nameDraft.clearDraft(displayName); setDraftName(displayName) }}>Discard draft</button></div>}
      {nameDraft.savedAt && <small role="status">✓ Draft saved {nameDraft.formatDraftTime(nameDraft.savedAt)}</small>}
      <label className="settings-field"><span>Display name</span><input autoComplete="name" value={draftName} onChange={(event) => { setDraftName(event.target.value); nameDraft.setValue(event.target.value) }} /></label>
      <label className="settings-field"><span>Country <small>(optional)</small></span><input autoComplete="country-name" value={draftCountry} onChange={(event) => setDraftCountry(event.target.value)} /></label>
      <button className="button-primary" disabled={busy} onClick={saveProfile}>{busy ? 'Saving...' : 'Save profile'}</button>
      <section className="settings-connection-check" aria-labelledby="settings-connection-title">
        <div className="settings-connection-heading"><div><h3 id="settings-connection-title">Connection check</h3><p>Confirm this device is connected to the expected project and account.</p></div><button type="button" className="button-secondary" disabled={connectionLoading} onClick={() => void refreshConnectionCounts()}><RefreshCw size={14} />{connectionLoading ? 'Checking...' : 'Refresh'}</button></div>
        <dl>
          <div><dt>Supabase project host</dt><dd>{projectHost}</dd></div>
          <div><dt>Signed-in email</dt><dd>{user?.email || '—'}</dd></div>
          <div><dt>User ID</dt><dd>{user?.id ? `${user.id.slice(0, 8)}…` : '—'}</dd></div>
          <div><dt>Login provider</dt><dd>{user?.app_metadata?.provider || user?.identities?.[0]?.provider || 'unknown'}</dd></div>
        </dl>
        <h4>Rows visible to this account</h4>
        {connectionLoading && !connectionCounts ? <p role="status">Loading row counts...</p> : connectionCounts ? <ul>
          <li>Trades: {connectionCounts.trades}</li>
          <li>Payouts: {connectionCounts.payouts}</li>
          <li>Journal entries: {connectionCounts.journal_entries}</li>
          <li>Notes: {connectionCounts.notes}</li>
          <li>Playbooks: {connectionCounts.playbooks}</li>
          <li>Accounts: {connectionCounts.accounts}</li>
        </ul> : <p>{connectionError || 'Row counts are not available.'}</p>}
        {connectionError && connectionCounts && <p role="alert">{connectionError}</p>}
      </section>
    </div>
    if (tab === 'Security') return <div className="settings-tab-content">
      <p className="settings-current-email">Signed in as <strong>{user?.email || '—'}</strong></p>
      <form onSubmit={changeEmail} className="settings-security-form"><h3>Change email</h3><label className="settings-field"><span>New email address</span><input type="email" required autoComplete="email" value={newEmail} onChange={(event) => setNewEmail(event.target.value)} /></label><button className="button-secondary" disabled={busy || !newEmail.trim()}>{busy ? 'Updating...' : 'Update email'}</button><small>Supabase will send a confirmation link to the new address.</small></form>
      <form onSubmit={changePassword} className="settings-security-form"><h3>Change password</h3><label className="settings-field"><span>New password</span><input type="password" required autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} aria-invalid={Boolean(newPassword) && newPassword.length < 8} aria-describedby="settings-password-hint" /></label><span className={`auth-password-strength strength-${passwordLevel(newPassword)}`}><span className="auth-strength-meter">{[1, 2, 3, 4].map((part) => <i key={part} />)}</span><span>{newPassword ? passwordLevel(newPassword) : ' '}</span></span><small id="settings-password-hint">{newPassword.length < 8 ? 'At least 8 characters' : 'Use a mix of characters for more strength.'}</small><label className="settings-field"><span>Confirm password</span><input type="password" required autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} aria-invalid={Boolean(confirmPassword) && confirmPassword !== newPassword} /></label><button className="button-secondary" disabled={busy || newPassword.length < 8 || newPassword !== confirmPassword}>{busy ? 'Updating...' : 'Update password'}</button></form>
      <button className="settings-signout" disabled={busy} onClick={async () => { setBusy(true); const result = await signOutAndClearDrafts(); setBusy(false); if (result?.error) notifyError(`Could not sign out: ${result.error.message}`); else navigate('/welcome', { replace: true }) }}>Sign out of this device</button>
    </div>
    if (tab === 'Accounts') return <div className="settings-account-content">
      <div className="settings-account-heading"><p>You can create and manage your trading accounts here. Broker connections are not available yet.</p><button className="button-primary" type="button" onClick={openAccountWizard}><Plus size={16} />Add account</button></div>
      {accounts.length ? <div className="settings-accounts-table-wrap"><table className="settings-accounts-table"><thead><tr><th>Account name</th><th>Broker / firm</th><th>Currency</th><th>Trades</th><th>Realized P&amp;L</th><th>Actions</th></tr></thead><tbody>{accounts.map((item) => {
        const accountTrades = trades.filter((trade) => trade.account === item.id)
        const realizedPnl = accountTrades.reduce((total, trade) => total + (Number.isFinite(Number(trade.pnl)) ? Number(trade.pnl) : 0), 0)
        return <tr key={item.id}><td><strong>{item.name || 'Untitled account'}</strong></td><td>{item.broker || '—'}</td><td>{item.currency || 'USD'}</td><td>{accountTrades.length}</td><td className={realizedPnl > 0 ? 'profit' : realizedPnl < 0 ? 'loss' : ''}>{currency(realizedPnl)}</td><td><div className="settings-account-actions"><button type="button" className="button-secondary" onClick={() => startAccountEdit(item)}>Edit</button><button type="button" className="settings-account-delete" onClick={() => removeManagedAccount(item)} aria-label={`Delete ${item.name || 'account'}`}><Trash2 size={15} /></button></div></td></tr>
      })}</tbody></table></div> : <div className="settings-accounts-empty"><Building2 size={25} /><strong>No trading accounts yet</strong><span>Add a broker, prop firm, or trading platform to organize your trades.</span><button type="button" className="button-primary" onClick={openAccountWizard}><Plus size={15} />Add your first account</button></div>}
      {accountWizardStep && <div className="settings-account-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) closeAccountWizard() }}>
        <section className="settings-account-wizard" role="dialog" aria-modal="true" aria-labelledby="settings-account-title">
          <button type="button" className="settings-account-close" aria-label="Close account setup" onClick={closeAccountWizard}><X size={19} /></button>
          {accountWizardStep === 'provider' && <>
            <span className="eyebrow">ADD ACCOUNT · STEP 1</span><h2 id="settings-account-title">Choose a broker, prop firm or trading platform</h2><p>Select the provider you use. You can search the list or enter a custom name.</p>
            <div className="settings-account-types" role="group" aria-label="Provider type">{ACCOUNT_TYPES.map((type) => <button type="button" key={type} className={accountType === type ? 'active' : ''} aria-pressed={accountType === type} onClick={() => { setAccountType(type); setAccountSearch('') }}>{type}</button>)}</div>
            <label className="settings-account-search"><Search size={16} /><input aria-label="Search providers" autoFocus value={accountSearch} onChange={(event) => setAccountSearch(event.target.value)} placeholder={`Search ${accountType.toLowerCase()}s…`} /></label>
            <div className="settings-provider-grid">{providersForType(accountType).filter((provider) => provider.toLowerCase().includes(accountSearch.toLowerCase())).map((provider) => <button type="button" key={provider} onClick={() => provider === 'Other (type your own)' ? setSelectedProvider(provider) : chooseProvider(provider)}><span className="settings-provider-mark">{provider === 'Other (type your own)' ? '+' : provider.slice(0, 1)}</span><span>{provider === 'Other (type your own)' ? 'Other' : provider}</span><ArrowRight size={14} /></button>)}</div>
            {selectedProvider === 'Other (type your own)' && <label className="settings-account-custom"><span>Provider name</span><input value={customProvider} onChange={(event) => setCustomProvider(event.target.value)} placeholder="Enter provider name" /><button type="button" className="button-primary" disabled={!customProvider.trim()} onClick={() => { setSelectedProvider(customProvider.trim()); setAccountWizardStep('method') }}>Continue</button></label>}
          </>}
          {accountWizardStep === 'method' && <>
            <button type="button" className="settings-account-back" onClick={() => setAccountWizardStep('provider')}><ArrowLeft size={15} />Change provider</button>
            <span className="eyebrow">ADD ACCOUNT · STEP 2</span><h2 id="settings-account-title">Choose how to add trades</h2><p className="settings-account-selected"><span className="settings-provider-mark">{selectedProvider.slice(0, 1)}</span>You’re adding <strong>{selectedProvider}</strong></p>
            <div className="settings-account-methods">
              <button type="button" className="settings-account-method is-disabled" disabled aria-describedby="sync-coming-soon"><span><RefreshCw size={21} /></span><strong>Auto-sync</strong><small>Connect your provider automatically</small><em id="sync-coming-soon">Coming soon</em></button>
              <button type="button" className="settings-account-method" onClick={continueToFileImport}><span><FileUp size={21} /></span><strong>File upload</strong><small>Import a CSV or text file from your provider</small></button>
              <button type="button" className="settings-account-method" onClick={() => { setAccountDraft({ name: `${selectedProvider} account`, currency: 'USD' }); setAccountWizardStep('manual') }}><span><Building2 size={21} /></span><strong>Add manually</strong><small>Create the account and log trades yourself</small></button>
            </div>
          </>}
          {accountWizardStep === 'manual' && <>
            <button type="button" className="settings-account-back" onClick={() => editingAccountId ? closeAccountWizard() : setAccountWizardStep('method')}><ArrowLeft size={15} />{editingAccountId ? 'Cancel edit' : 'Back'}</button>
            <span className="eyebrow">{editingAccountId ? 'EDIT ACCOUNT' : 'ADD ACCOUNT · STEP 3'}</span><h2 id="settings-account-title">{editingAccountId ? 'Update account details' : 'Add account manually'}</h2><p>Give this account a name you’ll recognize in your journal.</p>
            <form className="settings-account-form" onSubmit={saveManagedAccount}>
              <label><span>Account name</span><input autoFocus required maxLength={80} value={accountDraft.name} onChange={(event) => setAccountDraft((current) => ({ ...current, name: event.target.value }))} placeholder="e.g. Personal futures account" /></label>
              {selectedProvider === 'Other (type your own)' && <label><span>Broker, firm or platform</span><input required value={customProvider} onChange={(event) => setCustomProvider(event.target.value)} placeholder="Provider name" /></label>}
              <label><span>Currency</span><select value={accountDraft.currency} onChange={(event) => setAccountDraft((current) => ({ ...current, currency: event.target.value }))}>{ACCOUNT_CURRENCIES.map((currencyCode) => <option key={currencyCode}>{currencyCode}</option>)}</select></label>
              <div className="settings-account-form-actions"><button type="button" className="button-secondary" onClick={closeAccountWizard}>Cancel</button><button type="submit" className="button-primary"><Check size={15} />{editingAccountId ? 'Save changes' : 'Add account'}</button></div>
            </form>
          </>}
        </section>
      </div>}
    </div>
    if (tab === 'Preferences') return <div className="settings-tab-content">
      <label className="settings-preference-row"><span><strong>Theme</strong><small>Choose your workspace appearance.</small></span><select value={themePreference} onChange={(event) => changeThemePreference(event.target.value)}><option value="light">Light</option><option value="dark">Dark</option><option value="system">Match my device</option></select></label>
      <label className="settings-preference-row"><span><strong>Default account</strong><small>Choose the account shown when you open your journal.</small></span><select value={settings.defaultAccount || 'all'} onChange={(event) => { setSettings((current) => ({ ...current, defaultAccount: event.target.value })); setAccount(event.target.value) }}><option value="all">All accounts</option>{accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="settings-preference-row"><span><strong>Currency display</strong><small>Changes the displayed currency symbol; it does not convert trade values.</small></span><select value={settings.currencyDisplay || 'USD'} onChange={(event) => setSettings((current) => ({ ...current, currencyDisplay: event.target.value }))}><option value="USD">USD ($)</option><option value="EUR">EUR (€)</option><option value="GBP">GBP (£)</option><option value="JPY">JPY (¥)</option><option value="CAD">CAD ($)</option><option value="AUD">AUD ($)</option></select></label>
      {[
        ['monthlyPnlGoal', 'Monthly P&L goal', 'Set a monthly net P&L target for your dashboard.'],
        ['dailyLossLimit', 'Daily loss limit', 'Show a warning when daily loss reaches this amount.'],
        ['maxTradesPerDay', 'Maximum trades per day', 'Show a warning if you exceed this count.'],
        ['riskWarningThreshold', 'Risk per trade warning threshold (%)', 'Warn when planned trade risk exceeds this percentage.'],
      ].map(([key, label, description]) => <label className="settings-preference-row" key={key}><span><strong>{label}</strong><small>{description}</small></span><input type="number" min="0" step="any" value={settings[key] ?? (key === 'riskWarningThreshold' ? 2 : '')} onChange={(event) => {
        setSettings((current) => ({ ...current, [key]: event.target.value === '' ? '' : Number(event.target.value), ...(key === 'monthlyPnlGoal' ? { monthlyGoalConfigured: true } : {}) }))
      }} /></label>)}
      <label className="settings-preference-row">
        <span>
          <strong>Let the AI assistant see my payout totals</strong>
          <small>Off by default. Shares only totals per currency and payout count — never individual payouts, notes, firm names, or images.</small>
        </span>
        <input
          type="checkbox"
          className="settings-preference-checkbox"
          checked={settings.sharePayoutTotalsWithAi === true}
          onChange={(event) => setSettings((current) => ({ ...current, sharePayoutTotalsWithAi: event.target.checked }))}
        />
      </label>
      <p className="settings-autosaved">Preferences save automatically to your account.</p>
    </div>
    if (tab === 'Data') return <div className="settings-tab-content">
      <p>Download a portable copy of your account data, or import a validated TradeJournal backup.</p>
      <div className="settings-data-actions"><button className="button-secondary" onClick={downloadJson}><Download size={15} />Download all my data</button><button className="button-secondary" onClick={downloadCsv}>Export trades as CSV</button><button className="button-secondary" onClick={() => fileRef.current?.click()}>Import backup</button><input ref={fileRef} hidden type="file" accept="application/json,.json" onChange={(event) => inspectBackup(event.target.files?.[0])} /></div>
      <small>JSON export includes a schema version and export date. Backup imports replace the current cloud data.</small>
      {backup && <div className="settings-backup-preview"><h3>Backup preview</h3><p>This validated backup contains:</p><ul>{Object.entries(backup.counts).map(([label, count]) => <li key={label}>{label}: {count}</li>)}</ul><label className="settings-field set-import-confirm"><span>Type DELETE to confirm replacing your current data</span><input autoComplete="off" value={backupConfirmationText} onChange={(event) => setBackupConfirmationText(event.target.value)} /></label><div className="settings-inline-actions"><button className="button-secondary" onClick={() => { setBackup(null); setBackupConfirmationText('') }}>Cancel</button><button className="button-primary" disabled={backupConfirmationText !== 'DELETE'} onClick={importBackup}>Import backup</button></div></div>}
    </div>
    return <div className="settings-tab-content settings-danger-content">
      <section><h3>Delete all my trades</h3><p>Deletes every trade from your account and removes trade screenshot files. Your journal, notes, playbooks, and account remain.</p><p className="set-danger-count">Trades to be removed: <strong>{trades.length}</strong></p><label className="settings-field"><span>Type DELETE to confirm</span><input autoComplete="off" value={deleteTradesText} onChange={(event) => setDeleteTradesText(event.target.value)} /></label><button className="settings-danger-button" disabled={busy || deleteTradesText !== 'DELETE'} onClick={removeTrades}>{busy ? 'Deleting...' : 'Delete all my trades'}</button></section>
      <section><h3>Delete my account and data</h3><p>Permanently deletes your profile, trades, payouts, journal entries, notes, playbooks, accounts, and all files in your screenshots folder, then removes your authentication account.</p><label className="settings-field"><span>Type DELETE to confirm</span><input autoComplete="off" value={deleteAccountText} onChange={(event) => setDeleteAccountText(event.target.value)} /></label><button className="settings-danger-button" disabled={busy || deleteAccountText !== 'DELETE'} onClick={removeAccount}>{busy ? 'Deleting account...' : 'Delete my account and data'}</button></section>
    </div>
  }

  return <div className="page-content settings-page">
    <div className="page-intro-row"><div><span className="eyebrow">YOUR ACCOUNT</span><h2>Settings</h2><p>Manage your profile, security, preferences, and data.</p></div></div>
    <section className="panel settings-management">
      <nav className="settings-tab-nav" aria-label="Settings sections">{TABS.map(([label, Icon]) => <button key={label} type="button" className={tab === label ? 'active' : ''} aria-current={tab === label ? 'page' : undefined} onClick={() => { setTab(label); setError(''); setMessage('') }}><Icon size={16} />{label}</button>)}</nav>
      <div className="settings-tab-panel"><header><h3>{tab}</h3><p>{tab === 'Profile' ? 'Your display name and profile details.' : tab === 'Security' ? 'Manage your sign-in credentials.' : tab === 'Accounts' ? 'Manage your brokers, prop firms, and trading accounts.' : tab === 'Preferences' ? 'Set defaults for your trading workspace.' : tab === 'Data' ? 'Export or restore your journal data.' : 'These actions cannot be undone.'}</p></header>{tabContent()}{error && <p className="settings-feedback error" role="alert">{error}</p>}{message && <p className="settings-feedback success" role="status">{message}</p>}</div>
    </section>
    {backup && tab !== 'Data' && null}
  </div>
}
