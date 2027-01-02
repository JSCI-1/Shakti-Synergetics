import React, { useState, useEffect } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import './FloorIncharge.css'

const WORKSPACE_ID = 'floor_incharge'

export default function FloorInchargeRecords() {
  const [activeTable, setActiveTable] = useState('daily_repacking')
  const [dailyRepackingRecords, setDailyRepackingRecords] = useState([])
  const [screeningRecords, setScreeningRecords] = useState([])
  const [dispatchRecords, setDispatchRecords] = useState([])
  const [loading, setLoading] = useState(true)

  // ── Load all finalized records on mount ──
  useEffect(() => {
    if (!supabaseReady) return
    loadRecords()
  }, [])

  // ── Realtime subscription for new/updated records ──
  useEffect(() => {
    if (!supabaseReady) return

    const channel = supabase
      .channel('floor_incharge_records_view')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'floor_incharge' },
        (payload) => {
          const { eventType, new: newRow } = payload
          if ((eventType === 'UPDATE' || eventType === 'INSERT') &&
              newRow?.workspace_id === WORKSPACE_ID &&
              newRow?.status === 'finalized') {
            loadRecords()
          }
        }
      )
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [])

  const loadRecords = async () => {
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('floor_incharge')
        .select('*')
        .eq('workspace_id', WORKSPACE_ID)
        .eq('status', 'finalized')
        .eq('is_permanent', true)
        .order('finalized_at', { ascending: false })

      if (error) {
        console.error('[FloorInchargeRecords] Load error:', error)
        setLoading(false)
        return
      }

      const records = data || []
      const daily = records.filter(r => r.table_type === 'daily_repacking')
      const screening = records.filter(r => r.table_type === 'screening')
      const dispatch = records.filter(r => r.table_type === 'dispatch')

      setDailyRepackingRecords(daily)
      setScreeningRecords(screening)
      setDispatchRecords(dispatch)
    } catch (err) {
      console.error('[FloorInchargeRecords] Load exception:', err)
    }
    setLoading(false)
  }

  const tableButtons = [
    { key: 'daily_repacking', label: 'Daily Repacking', labelHi: 'दैनिक रीपैकिंग' },
    { key: 'screening',       label: 'Re-screening',     labelHi: 'पुन: स्क्रीनिंग'   },
    { key: 'dispatch',        label: 'Dispatch',        labelHi: 'डिस्पैच'        },
  ]

  if (loading) {
    return (
      <div className="fi-wrapper">
        <div style={{ padding: '2rem', textAlign: 'center', color: '#888' }}>
          Loading records…
        </div>
      </div>
    )
  }

  return (
    <div className="fi-wrapper">
      {/* Header */}
      <div className="fi-header-bar">
        <div className="fi-title-main">
          Floor Incharge Records (Saved Data)
          <span className="fi-title-sep">/</span>
          <span className="fi-title-hi">फ्लोर इनचार्ज रिकॉर्ड्स</span>
        </div>
      </div>

      {/* Tabs */}
      <div className="fi-tab-bar">
        {tableButtons.map(btn => (
          <button
            key={btn.key}
            className={`fi-tab-btn ${activeTable === btn.key ? 'fi-tab-active' : ''}`}
            onClick={() => setActiveTable(btn.key)}
          >
            {btn.label}
            <span className="fi-tab-sep">/</span>
            <span className="fi-tab-hi">{btn.labelHi}</span>
          </button>
        ))}
      </div>

      {/* Daily Repacking Records */}
      {activeTable === 'daily_repacking' && (
        <div className="fi-content">
          <div className="fi-mat-title">
            Daily Repacking Records
            <span className={`fi-status-badge fi-status-finalized`}>
              {dailyRepackingRecords.length} Records
            </span>
          </div>
          <div className="fi-table-wrap">
            <table className="fi-table">
              <thead>
                <tr>
                  <th>Date</th><th>Material Grade</th><th>Batch No.</th>
                  <th>Old Brand</th><th>Old Packing</th>
                  <th>New Brand</th><th>New Packing</th>
                  <th>Input</th><th>Output</th><th>Loss</th>
                  <th>Saved By</th><th>Saved At</th>
                </tr>
              </thead>
              <tbody>
                {dailyRepackingRecords.length === 0 ? (
                  <tr>
                    <td colSpan="12" style={{ textAlign: 'center', color: '#aaa', padding: '2rem' }}>
                      No saved records
                    </td>
                  </tr>
                ) : (
                  dailyRepackingRecords.map((row) => (
                    <tr key={row.id}>
                      <td>{row.date || '—'}</td>
                      <td>{row.material_grade || '—'}</td>
                      <td>{row.batch_no || '—'}</td>
                      <td>{row.old_brand || '—'}</td>
                      <td>{row.old_packing || '—'}</td>
                      <td>{row.new_brand || '—'}</td>
                      <td>{row.new_packing || '—'}</td>
                      <td>{row.input || '—'}</td>
                      <td>{row.output || '—'}</td>
                      <td>{row.loss || '—'}</td>
                      <td>{row.user_name || '—'}</td>
                      <td style={{ fontSize: '11px', color: '#666' }}>
                        {row.finalized_at ? new Date(row.finalized_at).toLocaleDateString('en-IN') : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Re-screening Records */}
      {activeTable === 'screening' && (
        <div className="fi-content">
          <div className="fi-mat-title">
            Re-screening Records
            <span className={`fi-status-badge fi-status-finalized`}>
              {screeningRecords.length} Records
            </span>
          </div>
          <div className="fi-table-wrap">
            <table className="fi-table">
              <thead>
                <tr>
                  <th>Date</th><th>Material Grade</th><th>Batch No.</th>
                  <th>Input Quantity</th><th>Granules</th>
                  <th>Fines</th><th>Process Loss</th>
                  <th>Saved By</th><th>Saved At</th>
                </tr>
              </thead>
              <tbody>
                {screeningRecords.length === 0 ? (
                  <tr>
                    <td colSpan="9" style={{ textAlign: 'center', color: '#aaa', padding: '2rem' }}>
                      No saved records
                    </td>
                  </tr>
                ) : (
                  screeningRecords.map((row) => (
                    <tr key={row.id}>
                      <td>{row.date || '—'}</td>
                      <td>{row.material_grade || '—'}</td>
                      <td>{row.batch_no || '—'}</td>
                      <td>{row.input_quantity || '—'}</td>
                      <td>{row.granules || '—'}</td>
                      <td>{row.fines || '—'}</td>
                      <td>{row.process_loss || '—'}</td>
                      <td>{row.user_name || '—'}</td>
                      <td style={{ fontSize: '11px', color: '#666' }}>
                        {row.finalized_at ? new Date(row.finalized_at).toLocaleDateString('en-IN') : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Dispatch Records */}
      {activeTable === 'dispatch' && (
        <div className="fi-content">
          <div className="fi-mat-title">
            Dispatch Records
            <span className={`fi-status-badge fi-status-finalized`}>
              {dispatchRecords.length} Records
            </span>
          </div>
          <div className="fi-table-wrap">
            <table className="fi-table">
              <thead>
                <tr>
                  <th>Vehicle No.</th><th>Customer Name</th>
                  <th>Material Grade</th><th>Batch No.</th>
                  <th>Packing Size</th><th>No. of Bags</th><th>Quantity</th><th>Total Quantity</th>
                  <th>Saved By</th><th>Saved At</th>
                </tr>
              </thead>
              <tbody>
                {dispatchRecords.length === 0 ? (
                  <tr>
                    <td colSpan="10" style={{ textAlign: 'center', color: '#aaa', padding: '2rem' }}>
                      No saved records
                    </td>
                  </tr>
                ) : (
                  dispatchRecords.map((row) => {
                    // Parse batch data from JSON strings
                    let batches = []
                    let packingSizes = []
                    let noOfBags = []
                    let totalQty = row.total_quantity || ''

                    try {
                      batches = row.batch_no ? row.batch_no.split(',').map(b => b.trim()).filter(b => b) : []
                      packingSizes = row.packing_size ? JSON.parse(row.packing_size) : []
                      noOfBags = row.no_of_bags ? JSON.parse(row.no_of_bags) : []
                    } catch (e) {
                      console.error('Error parsing dispatch record:', e)
                    }

                    // Calculate quantities
                    const quantities = packingSizes.map((size, idx) => {
                      const pSize = parseFloat(size) || 0
                      const nBags = parseFloat(noOfBags[idx]) || 0
                      return pSize * nBags
                    })

                    return (
                      <tr key={row.id}>
                        <td style={{ fontWeight: 600 }}>{row.vehicle_no || '—'}</td>
                        <td style={{ fontWeight: 600 }}>{row.customer_name || '—'}</td>
                        <td style={{ fontWeight: 600 }}>{row.material_grade || '—'}</td>
                        
                        {/* Batch No. Column - Stacked */}
                        <td className="fi-batch-cell">
                          <div className="fi-batch-container">
                            {batches.map((batch, idx) => (
                              <div key={idx} className="fi-batch-item-record">
                                <span className="fi-batch-text">{batch}</span>
                              </div>
                            ))}
                            {batches.length === 0 && <div style={{ color: '#aaa' }}>—</div>}
                          </div>
                        </td>
                        
                        {/* Packing Size Column - Stacked */}
                        <td className="fi-packing-cell">
                          <div className="fi-packing-container">
                            {packingSizes.map((size, idx) => (
                              <div key={idx} className="fi-packing-display">
                                {size || '—'}
                              </div>
                            ))}
                            {packingSizes.length === 0 && <div style={{ color: '#aaa' }}>—</div>}
                          </div>
                        </td>
                        
                        {/* No. of Bags Column - Stacked */}
                        <td className="fi-packing-cell">
                          <div className="fi-packing-container">
                            {noOfBags.map((bags, idx) => (
                              <div key={idx} className="fi-packing-display">
                                {bags || '—'}
                              </div>
                            ))}
                            {noOfBags.length === 0 && <div style={{ color: '#aaa' }}>—</div>}
                          </div>
                        </td>
                        
                        {/* Quantity Column - Stacked (Auto-calculated) */}
                        <td className="fi-packing-cell">
                          <div className="fi-packing-container">
                            {quantities.map((qty, idx) => (
                              <div key={idx} className="fi-quantity-display-record">
                                {qty > 0 ? qty : '—'}
                              </div>
                            ))}
                            {quantities.length === 0 && <div style={{ color: '#aaa' }}>—</div>}
                          </div>
                        </td>
                        
                        {/* Total Quantity - Single value */}
                        <td style={{ fontWeight: 700, color: '#b85c2c', textAlign: 'center', verticalAlign: 'middle' }}>
                          {totalQty || '—'}
                        </td>
                        
                        <td style={{ fontSize: '11px', color: '#666' }}>{row.user_name || '—'}</td>
                        <td style={{ fontSize: '11px', color: '#666' }}>
                          {row.finalized_at ? new Date(row.finalized_at).toLocaleDateString('en-IN') : '—'}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
