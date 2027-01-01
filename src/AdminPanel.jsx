import React, { useState, useEffect, lazy, Suspense } from 'react'
import { supabase, supabaseReady } from './supabaseClient.js'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import './AdminPanel.css'

// Same section components the main app uses. Nothing here modifies them.
const ThermpackJobCard   = lazy(() => import('./components/ThermpackJobCard.jsx'))
const SlurryWrapper      = lazy(() => import('./components/SlurryWrapper.jsx'))
const DryerSection       = lazy(() => import('./components/DryerSection.jsx'))
const SlurryOperator     = lazy(() => import('./components/SlurryOperator.jsx'))
const QualityCheck       = lazy(() => import('./components/QualityCheck/QualityCheck.jsx'))
const ProductionActivity = lazy(() => import('./components/ProductionActivity.jsx'))
const BatchOperatorRecords = lazy(() => import('./components/BatchOperatorRecords.jsx'))
const DryerRecords         = lazy(() => import('./components/DryerRecords.jsx'))
const QualityRecords       = lazy(() => import('./components/QualityCheck/MyRecords.jsx'))
const SlurryOperatorRecords = lazy(() => import('./components/SlurryOperatorRecords.jsx'))
const FloorIncharge = lazy(() => import('./components/FloorIncharge.jsx'))
const FloorInchargeRecords = lazy(() => import('./components/FloorInchargeRecords.jsx'))

// Dryer fan icon (admin panel only)
const FanIcon = (
  <svg viewBox="0 0 100 100" width="30" height="30" fill="none" stroke="currentColor"
    strokeWidth="4.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <circle cx="50" cy="50" r="45" />
    {Array.from({ length: 7 }, (_, i) => (
      <path key={i} transform={'rotate(' + (i * 360 / 7) + ' 50 50)'}
        d="M45 39 C38 30 40 17 51 11 C58 12 63 15 66 19 C57 21 52 29 55 39" />
    ))}
    <circle cx="50" cy="50" r="12" />
    <circle cx="50" cy="50" r="5" />
  </svg>
)
const SECTIONS = [
  { key: 'production', label: 'Production',          icon: '📊', tone: 'purple', render: () => <ProductionActivity /> },
  { key: 'quality',    label: 'Quality Control',     icon: '✔️', tone: 'green',  render: u => <QualityCheck user={u} /> },
  { key: 'qualityrec', label: 'Quality Control Records', icon: '📋', tone: 'green',  render: u => <QualityRecords user={u} /> },
  { key: 'batch',      label: 'Batch Operator',      icon: '👥', tone: 'orange', render: u => <SlurryWrapper user={u} /> },
  { key: 'batchrec',   label: 'Batch Operator Records', icon: '📋', tone: 'orange', render: () => <BatchOperatorRecords /> },
  { key: 'slurry',     label: 'Slurry Operator',     icon: '💧', tone: 'blue',   render: u => <SlurryOperator user={u} /> },
  { key: 'slurryrec',  label: 'Slurry Operator Records', icon: '📋', tone: 'blue',   render: () => <SlurryOperatorRecords /> },
  { key: 'thermopack', label: 'Thermopack Operator', icon: '🔥', tone: 'red',    render: u => <ThermpackJobCard user={u} /> },
  { key: 'dryer',      label: 'Dryer Operator',      icon: FanIcon, tone: 'cyan',   render: u => <DryerSection user={u} /> },
  { key: 'dryerrec',   label: 'Dryer Operator Records', icon: '📋', tone: 'cyan',   render: () => <DryerRecords /> },
  { key: 'store',      label: 'Store',               icon: '🏪', tone: 'teal',   render: () => <p className="adm-empty">The Store section has no page yet.</p> },
  { key: 'floorincharge', label: 'Floor Incharge', icon: '👷', tone: 'indigo', render: u => <FloorIncharge user={u} /> },
  { key: 'floorinchargerec', label: 'Floor Incharge Records', icon: '📋', tone: 'indigo', render: () => <FloorInchargeRecords /> },
]
// "919876543210" / "+919876543210" -> "+91 98765 43210"
function formatPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) return '+91 ' + d.slice(2, 7) + ' ' + d.slice(7)
  return d ? '+' + d : ''
}

export default function AdminPanel({ user, onSignOut }) {
  const [openKey, setOpenKey] = useState(null)
  const current = SECTIONS.find(s => s.key === openKey)

  // Name from app_users; if it is not saved, show the login phone number instead.
  const [phone, setPhone] = useState('')
  useEffect(() => {
    if (!supabaseReady || !supabase) return
    supabase.auth.getSession().then(({ data }) => setPhone(formatPhone(data?.session?.user?.phone)))
  }, [])
  const displayName = (user?.name || '').trim() || phone || 'Admin'

  return (
    <div className="adm">
      <header className="adm-header">
        <div className="adm-brand">
          <img src="/logo.png" alt="" className="adm-brand-logo" />
          <div className="adm-brand-name">Shakti <b>Synergetics</b></div>
        </div>
        <div className="adm-header-right">
          <span className="adm-user">👤 {displayName}</span>
          <button className="adm-btn" onClick={onSignOut}>⇥ Sign out</button>
        </div>
      </header>

      {current ? (
        <main className="adm-view">
          <button className="adm-back" onClick={() => setOpenKey(null)}>← Back to all sections</button>
          <h2 className="adm-view-title">{current.label}</h2>
          <div className="adm-view-body">
            <ErrorBoundary label={current.label}>
              <Suspense fallback={<p className="adm-empty">Loading…</p>}>
                {current.render(user)}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      ) : (
        <main className="adm-main">
          <div className="adm-title-wrap">
            <div className="adm-gear">⚙</div>
            <h2 className="adm-title"><span className="adm-line" />Admin Panel<span className="adm-line" /></h2>
            <p className="adm-sub">Select a section to continue</p>
          </div>
          <div className="adm-grid">
            {SECTIONS.map(s => (
              <button key={s.key} className={'adm-card adm-' + s.tone} onClick={() => setOpenKey(s.key)}>
                <span className="adm-icon">{s.icon}</span>
                <span className="adm-label">{s.label}</span>
                <span className="adm-arrow">→</span>
              </button>
            ))}
          </div>
          <div className="adm-mobile-foot">
            <span>👤 {displayName}</span>
            <button className="adm-btn adm-btn-dark" onClick={onSignOut}>⇥ Sign out</button>
          </div>
        </main>
      )}
    </div>
  )
}
