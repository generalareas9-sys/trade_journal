import { useMemo, useState } from 'react'
import { format } from 'date-fns'
import {
  AlertCircle,
  BadgeDollarSign,
  Calendar,
  Download,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Trophy,
  Wallet,
  X,
} from 'lucide-react'
import { useJournal } from '../hooks/useJournal'
import { EmptyState, SkeletonCard, SkeletonRows } from '../components/UiElements'
import SignedScreenshot from '../components/payouts/SignedScreenshot'
import PayoutFormModal from '../components/payouts/PayoutFormModal'
import PayoutDetailDrawer from '../components/payouts/PayoutDetailDrawer'
import {
  filterAndSortPayouts,
  formatPayoutMoney,
  normalizePayoutCurrency,
  PAYOUT_CURRENCIES,
  PAYOUT_STATUSES,
  PAYOUT_TYPES,
  payoutsToCsv,
  resolveAccountLabel,
  summarizePayoutsByCurrency,
} from '../utils/payouts'
import './payouts.css'

const EMPTY_FILTERS = {
  query: '',
  startDate: '',
  endDate: '',
  accountOrFirm: 'all',
  type: 'all',
  status: 'all',
  currency: 'all',
  sort: 'date-desc',
}

function typeTone(type) {
  if (type === 'Payout withdrawn') return 'withdrawn'
  if (type === 'Challenge passed') return 'challenge'
  if (type === 'Milestone / achievement') return 'milestone'
  return 'other'
}

function CurrencyMetricList({ currencies, field, emptyLabel = '—' }) {
  if (!currencies.length) {
    return <strong className="payout-stat-empty">{emptyLabel}</strong>
  }
  return (
    <div className="payout-currency-list">
      {currencies.map((group) => (
        <div className="payout-currency-row" key={group.currency}>
          <span className="payout-currency-code">{group.currency}</span>
          <strong>{formatPayoutMoney(group[field], group.currency)}</strong>
        </div>
      ))}
    </div>
  )
}

export default function Payouts() {
  const {
    payouts = [],
    accounts = [],
    dataLoading,
    featureLoadErrors = {},
    retryLoad,
    deletePayout,
    notify,
  } = useJournal()

  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [viewMode, setViewMode] = useState('cards')
  const [modalOpen, setModalOpen] = useState(false)
  const [editingPayout, setEditingPayout] = useState(null)
  const [selectedPayoutId, setSelectedPayoutId] = useState('')

  const accountsById = useMemo(
    () => new Map(accounts.map((acc) => [acc.id, acc])),
    [accounts],
  )

  const firmOptions = useMemo(() => {
    const unique = new Map()
    for (const item of payouts) {
      const firm = String(item?.firm || '').trim()
      if (firm) unique.set(firm.toLowerCase(), firm)
    }
    return [...unique.values()].sort((a, b) => a.localeCompare(b))
  }, [payouts])

  const currencyOptions = useMemo(() => {
    const set = new Set(PAYOUT_CURRENCIES)
    for (const item of payouts) {
      if (item?.currency) set.add(normalizePayoutCurrency(item.currency))
    }
    return [...set]
  }, [payouts])

  const visiblePayouts = useMemo(
    () => filterAndSortPayouts(payouts, filters, accounts),
    [payouts, filters, accounts],
  )

  const summary = useMemo(
    () => summarizePayoutsByCurrency(visiblePayouts),
    [visiblePayouts],
  )

  const selectedPayout = useMemo(
    () => payouts.find((item) => item.id === selectedPayoutId) || null,
    [payouts, selectedPayoutId],
  )

  const hasActiveFilters = Boolean(
    filters.query
    || filters.startDate
    || filters.endDate
    || filters.accountOrFirm !== 'all'
    || filters.type !== 'all'
    || filters.status !== 'all'
    || filters.currency !== 'all',
  )

  const updateFilter = (key, value) => {
    setFilters((current) => ({ ...current, [key]: value }))
  }

  const clearFilters = () => setFilters(EMPTY_FILTERS)

  const openAddModal = () => {
    setEditingPayout(null)
    setModalOpen(true)
  }

  const openEditModal = (payout) => {
    setSelectedPayoutId('')
    setEditingPayout(payout)
    setModalOpen(true)
  }

  const exportCsv = () => {
    if (!visiblePayouts.length) {
      notify('No payouts to export.')
      return
    }
    const csv = payoutsToCsv(visiblePayouts, accounts)
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `tradejournal-payouts-${format(new Date(), 'yyyy-MM-dd')}.csv`
    anchor.click()
    URL.revokeObjectURL(url)
    notify(`Exported ${visiblePayouts.length} payout${visiblePayouts.length === 1 ? '' : 's'} to CSV.`)
  }

  if (dataLoading) {
    return (
      <div className="page-content payouts-page" aria-label="Loading payouts">
        <div className="payouts-summary-grid">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
        <div className="panel">
          <SkeletonRows rows={5} />
        </div>
      </div>
    )
  }

  return (
    <div className="page-content payouts-page">
      {featureLoadErrors.payouts && (
        <section className="panel payouts-error-banner" role="alert">
          <div className="payouts-error-copy">
            <AlertCircle size={18} aria-hidden="true" />
            <div>
              <strong>Could not load payouts</strong>
              <p>{featureLoadErrors.payouts}</p>
            </div>
          </div>
          <button type="button" className="button-secondary" onClick={retryLoad}>
            <RefreshCw size={14} /> Retry
          </button>
        </section>
      )}

      <section className="payouts-toolbar">
        <div className="payouts-toolbar-copy">
          <span className="eyebrow">MILESTONES &amp; WITHDRAWALS</span>
          <h2>Payout proof &amp; achievement log</h2>
        </div>
        <div className="payouts-toolbar-actions">
          <div className="payouts-view-toggle" role="group" aria-label="Layout view">
            <button
              type="button"
              className={viewMode === 'cards' ? 'active' : ''}
              aria-pressed={viewMode === 'cards'}
              onClick={() => setViewMode('cards')}
            >
              <LayoutGrid size={15} /> Cards
            </button>
            <button
              type="button"
              className={viewMode === 'table' ? 'active' : ''}
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
            >
              <List size={15} /> Table
            </button>
          </div>
          <button
            type="button"
            className="button-secondary"
            disabled={!visiblePayouts.length}
            onClick={exportCsv}
          >
            <Download size={15} /> Export CSV
          </button>
          <button type="button" className="button-primary" onClick={openAddModal}>
            <Plus size={16} /> Add payout
          </button>
        </div>
      </section>

      <section className="payouts-summary-grid" aria-label="Payout summary">
        <article className="stat-card payout-stat-card">
          <div className="stat-card-top">
            <span>Withdrawn this month</span>
            <Calendar size={16} aria-hidden="true" />
          </div>
          <CurrencyMetricList currencies={summary.currencies} field="monthTotal" />
          <div className="stat-card-bottom">
            <span>{format(new Date(), 'MMMM yyyy')} · grouped by currency</span>
          </div>
        </article>

        <article className="stat-card payout-stat-card">
          <div className="stat-card-top">
            <span>Total all time</span>
            <Wallet size={16} aria-hidden="true" />
          </div>
          <CurrencyMetricList currencies={summary.currencies} field="allTimeTotal" />
          <div className="stat-card-bottom">
            <span>{hasActiveFilters ? 'Matching filters' : 'All recorded entries'}</span>
          </div>
        </article>

        <article className="stat-card payout-stat-card">
          <div className="stat-card-top">
            <span>Number of payouts</span>
            <BadgeDollarSign size={16} aria-hidden="true" />
          </div>
          <div className="stat-value-row">
            <strong>{summary.totalCount}</strong>
          </div>
          <div className="stat-card-bottom">
            <span>{summary.receivedCount} received · {summary.requestedCount} requested</span>
          </div>
        </article>

        <article className="stat-card payout-stat-card">
          <div className="stat-card-top">
            <span>Largest payout</span>
            <Trophy size={16} aria-hidden="true" />
          </div>
          <CurrencyMetricList currencies={summary.currencies} field="largest" />
          <div className="stat-card-bottom">
            <span>Highest single entry per currency</span>
          </div>
        </article>

        <article className="stat-card payout-stat-card">
          <div className="stat-card-top">
            <span>Average payout</span>
            <BadgeDollarSign size={16} aria-hidden="true" />
          </div>
          <CurrencyMetricList currencies={summary.currencies} field="average" />
          <div className="stat-card-bottom">
            <span>Average size per currency</span>
          </div>
        </article>
      </section>

      <section className="panel payouts-filters-panel" aria-label="Filter payouts">
        <div className="payouts-filters-grid">
          <label className="payouts-search-field">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search notes, tags, firm, or period…"
              aria-label="Search in notes and tags"
              value={filters.query}
              onChange={(event) => updateFilter('query', event.target.value)}
            />
          </label>

          <label className="payouts-filter-control">
            <span>From</span>
            <input
              type="date"
              aria-label="Filter from date"
              value={filters.startDate}
              onChange={(event) => updateFilter('startDate', event.target.value)}
            />
          </label>

          <label className="payouts-filter-control">
            <span>To</span>
            <input
              type="date"
              aria-label="Filter to date"
              value={filters.endDate}
              onChange={(event) => updateFilter('endDate', event.target.value)}
            />
          </label>

          <label className="payouts-filter-control">
            <span>Account / firm</span>
            <select
              aria-label="Filter by account or firm"
              value={filters.accountOrFirm}
              onChange={(event) => updateFilter('accountOrFirm', event.target.value)}
            >
              <option value="all">All accounts &amp; firms</option>
              {accounts.length > 0 && (
                <optgroup label="Trading accounts">
                  {accounts.map((acc) => (
                    <option key={acc.id} value={`account:${acc.id}`}>
                      {acc.name}{acc.broker ? ` (${acc.broker})` : ''}
                    </option>
                  ))}
                </optgroup>
              )}
              {firmOptions.length > 0 && (
                <optgroup label="Firms / platforms">
                  {firmOptions.map((firm) => (
                    <option key={firm} value={`firm:${firm}`}>
                      {firm}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>

          <label className="payouts-filter-control">
            <span>Type</span>
            <select
              aria-label="Filter by type"
              value={filters.type}
              onChange={(event) => updateFilter('type', event.target.value)}
            >
              <option value="all">All types</option>
              {PAYOUT_TYPES.map((type) => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </label>

          <label className="payouts-filter-control">
            <span>Status</span>
            <select
              aria-label="Filter by status"
              value={filters.status}
              onChange={(event) => updateFilter('status', event.target.value)}
            >
              <option value="all">All statuses</option>
              {PAYOUT_STATUSES.map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </label>

          <label className="payouts-filter-control">
            <span>Currency</span>
            <select
              aria-label="Filter by currency"
              value={filters.currency}
              onChange={(event) => updateFilter('currency', event.target.value)}
            >
              <option value="all">All currencies</option>
              {currencyOptions.map((code) => (
                <option key={code} value={code}>{code}</option>
              ))}
            </select>
          </label>

          <label className="payouts-filter-control">
            <span>Sort</span>
            <select
              aria-label="Sort payouts"
              value={filters.sort}
              onChange={(event) => updateFilter('sort', event.target.value)}
            >
              <option value="date-desc">Date (newest)</option>
              <option value="date-asc">Date (oldest)</option>
              <option value="amount-desc">Amount (highest)</option>
              <option value="amount-asc">Amount (lowest)</option>
            </select>
          </label>

          {hasActiveFilters && (
            <button type="button" className="button-secondary payouts-clear-btn" onClick={clearFilters}>
              <X size={14} /> Clear
            </button>
          )}
        </div>
      </section>

      {payouts.length === 0 ? (
        <section className="panel payouts-empty-panel">
          <EmptyState
            icon={Wallet}
            title="Log your first payout"
            description="Record withdrawals, passed challenges, and milestones with screenshots as proof."
            action={(
              <button type="button" className="button-primary" onClick={openAddModal}>
                <Plus size={16} /> Add payout
              </button>
            )}
          />
        </section>
      ) : visiblePayouts.length === 0 ? (
        <section className="panel payouts-empty-panel">
          <EmptyState
            icon={Search}
            title="No payouts match your filters"
            description="Try adjusting your date range, currency, or search keywords."
            action={(
              <button type="button" className="button-secondary" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          />
        </section>
      ) : viewMode === 'cards' ? (
        <section className="payouts-cards-grid" aria-label="Payout entries">
          {visiblePayouts.map((item) => {
            const firstShot = Array.isArray(item.screenshots) ? item.screenshots[0] : ''
            const shotCount = Array.isArray(item.screenshots) ? item.screenshots.length : 0
            const accountLabel = resolveAccountLabel(item, accountsById)
            return (
              <article className="panel payout-card" key={item.id}>
                <button
                  type="button"
                  className="payout-card-btn"
                  onClick={() => setSelectedPayoutId(item.id)}
                  aria-label={`View ${item.type} of ${formatPayoutMoney(item.amount, item.currency)} on ${item.date}`}
                >
                  <div className="payout-card-thumb">
                    {firstShot ? (
                      <SignedScreenshot
                        path={firstShot}
                        alt={`${item.type} proof from ${item.date}`}
                      />
                    ) : (
                      <div className="payout-shot-placeholder payout-shot-empty">
                        <ImageIcon size={20} aria-hidden="true" />
                        <span>No screenshot</span>
                      </div>
                    )}
                    {shotCount > 1 && (
                      <span className="payout-shot-count">+{shotCount - 1}</span>
                    )}
                    <span className={`payout-status-badge status-${item.status === 'Requested' ? 'requested' : 'received'}`}>
                      {item.status}
                    </span>
                  </div>

                  <div className="payout-card-body">
                    <div className="payout-card-top">
                      <span className={`payout-type-badge type-${typeTone(item.type)}`}>{item.type}</span>
                      <time dateTime={item.date}>
                        {item.date ? format(new Date(`${item.date}T12:00:00`), 'MMM d, yyyy') : '—'}
                      </time>
                    </div>

                    <div className="payout-card-amount-row">
                      <strong className="payout-card-amount">{formatPayoutMoney(item.amount, item.currency)}</strong>
                      <span className="payout-currency-pill">{normalizePayoutCurrency(item.currency)}</span>
                    </div>

                    {(item.periodLabel || accountLabel) && (
                      <div className="payout-card-meta">
                        {item.periodLabel && <span className="payout-period-pill">{item.periodLabel}</span>}
                        {accountLabel && <span className="payout-firm-label">{accountLabel}</span>}
                      </div>
                    )}

                    {item.description && (
                      <p className="payout-card-desc">{item.description}</p>
                    )}

                    {Array.isArray(item.tags) && item.tags.length > 0 && (
                      <div className="payout-card-tags">
                        {item.tags.slice(0, 3).map((tag) => (
                          <span className="tag-chip" key={tag}>#{tag}</span>
                        ))}
                        {item.tags.length > 3 && <span className="payout-more-tags">+{item.tags.length - 3}</span>}
                      </div>
                    )}
                  </div>
                </button>
              </article>
            )
          })}
        </section>
      ) : (
        <section className="panel payouts-table-panel">
          <div className="payouts-table-wrap">
            <table className="payouts-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Amount</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Period</th>
                  <th>Account / Firm</th>
                  <th>Notes &amp; Tags</th>
                  <th>Proof</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visiblePayouts.map((item) => {
                  const accountLabel = resolveAccountLabel(item, accountsById)
                  const shotCount = Array.isArray(item.screenshots) ? item.screenshots.length : 0
                  return (
                    <tr key={item.id} onClick={() => setSelectedPayoutId(item.id)}>
                      <td>{item.date || '—'}</td>
                      <td className="payout-table-amount">
                        <strong>{formatPayoutMoney(item.amount, item.currency)}</strong>
                        <span>{normalizePayoutCurrency(item.currency)}</span>
                      </td>
                      <td>
                        <span className={`payout-type-badge type-${typeTone(item.type)}`}>{item.type}</span>
                      </td>
                      <td>
                        <span className={`payout-status-badge status-${item.status === 'Requested' ? 'requested' : 'received'}`}>
                          {item.status}
                        </span>
                      </td>
                      <td>{item.periodLabel || '—'}</td>
                      <td>{accountLabel || '—'}</td>
                      <td className="payout-table-notes">
                        <span>{item.description || '—'}</span>
                        {Array.isArray(item.tags) && item.tags.length > 0 && (
                          <small>{item.tags.map((tag) => `#${tag}`).join(' ')}</small>
                        )}
                      </td>
                      <td>{shotCount ? `${shotCount} image${shotCount === 1 ? '' : 's'}` : 'None'}</td>
                      <td>
                        <button
                          type="button"
                          className="button-secondary payout-table-btn"
                          onClick={(event) => {
                            event.stopPropagation()
                            setSelectedPayoutId(item.id)
                          }}
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <PayoutFormModal
        open={modalOpen}
        editingPayout={editingPayout}
        onClose={() => {
          setModalOpen(false)
          setEditingPayout(null)
        }}
      />

      <PayoutDetailDrawer
        payout={selectedPayout}
        accountLabel={resolveAccountLabel(selectedPayout, accountsById)}
        onClose={() => setSelectedPayoutId('')}
        onEdit={openEditModal}
        onDelete={async (entry) => deletePayout(entry.id)}
      />
    </div>
  )
}
