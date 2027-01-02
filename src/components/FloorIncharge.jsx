import React, { useState, useEffect, useRef } from 'react'
import { useUserId } from '../utils/useDraft.js'
import { supabase, supabaseReady } from '../supabaseClient'
import './FloorIncharge.css'

// ── Shared workspace key — same for all floor incharge operators ──
const WORKSPACE_ID = 'floor_incharge'

// ── Map frontend row fields → database column names ──
function rowToDb(tableType, row, userId, userName) {
  const base = {
    workspace_id: WORKSPACE_ID,
    user_id: userId,
    user_name: userName,
    created_by: userId,
    last_edited_by: userId,
    last_edited_at: new Date().toISOString(),
    table_type: tableType,
    status: 'draft',
    is_permanent: false,
    date: row.date || null,
    material_grade: row.materialGrade || null,
    batch_no: row.batchNo || null,
  }
  if (tableType === 'daily_repacking') {
    return { ...base,
      old_brand: row.oldBrand || null, old_packing: row.oldPacking || null,
      new_brand: row.newBrand || null, new_packing: row.newPacking || null,
      input: row.input || null, output: row.output || null, loss: row.loss || null,
    }
  }
  if (tableType === 'screening') {
    return { ...base,
      input_quantity: row.inputQuantity || null, granules: row.granules || null,
      fines: row.fines || null, process_loss: row.processLoss || null,
    }
  }
  if (tableType === 'dispatch') {
    return { ...base,
      vehicle_no: row.vehicleNo || null, customer_name: row.customerName || null,
      packing_size: JSON.stringify(row.packingSizeArray || []),
      no_of_bags: JSON.stringify(row.noOfBagsArray || []),
      total_quantity: row.totalQuantity || null,
    }
  }
  return base
}

// ── Map database row → frontend field names ──
function dbToRow(tableType, dbRow) {
  const base = {
    _id: dbRow.id,
    _lastEditedBy: dbRow.last_edited_by,
    date: dbRow.date || '',
    materialGrade: dbRow.material_grade || '',
    batchNo: dbRow.batch_no || '',
  }
  if (tableType === 'daily_repacking') {
    return { ...base,
      oldBrand: dbRow.old_brand || '', oldPacking: dbRow.old_packing || '',
      newBrand: dbRow.new_brand || '', newPacking: dbRow.new_packing || '',
      input: dbRow.input || '', output: dbRow.output || '', loss: dbRow.loss || '',
    }
  }
  if (tableType === 'screening') {
    return { ...base,
      inputQuantity: dbRow.input_quantity || '', granules: dbRow.granules || '',
      fines: dbRow.fines || '', processLoss: dbRow.process_loss || '',
    }
  }
  if (tableType === 'dispatch') {
    const packingSizeArray = dbRow.packing_size ? JSON.parse(dbRow.packing_size) : []
    const noOfBagsArray = dbRow.no_of_bags ? JSON.parse(dbRow.no_of_bags) : []
    return { ...base,
      vehicleNo: dbRow.vehicle_no || '', customerName: dbRow.customer_name || '',
      packingSizeArray: Array.isArray(packingSizeArray) ? packingSizeArray : [],
      noOfBagsArray: Array.isArray(noOfBagsArray) ? noOfBagsArray : [],
      quantityArray: [],
      totalQuantity: dbRow.total_quantity || '',
    }
  }
  return base
}

function emptyDailyRow()    { return { _id: null, date: '', materialGrade: '', batchNo: '', oldBrand: '', oldPacking: '', newBrand: '', newPacking: '', input: '', output: '', loss: '' } }
function emptyScreeningRow(){ return { _id: null, date: '', materialGrade: '', batchNo: '', inputQuantity: '', granules: '', fines: '', processLoss: '' } }
function emptyDispatchRow() { return { _id: null, date: '', vehicleNo: '', customerName: '', materialGrade: '', batchNo: '', packingSizeArray: [], noOfBagsArray: [], quantityArray: [], totalQuantity: '' } }

  // ── Helper: apply tab date to all rows before saving ──
  const applyDateToRows = (rows, date) => {
    return rows.map(row => ({ ...row, date: date || '' }))
  }

  // ── Helper: parse batch numbers from comma-separated string ──
  const parseBatchNumbers = (batchNoStr) => {
    if (!batchNoStr) return []
    return batchNoStr.split(',').map(b => b.trim()).filter(b => b !== '')
  }

  // ── Helper: join batch numbers into comma-separated string ──
  const joinBatchNumbers = (batchArray) => {
    return batchArray.filter(b => b.trim() !== '').join(', ')
  }

  // ── Helper: add batch number to row ──
  const addBatchNumber = (tableType, setter, data, index, newBatchNo) => {
    const updated = [...data]
    const currentBatches = parseBatchNumbers(updated[index].batchNo)
    if (!currentBatches.includes(newBatchNo)) {
      currentBatches.push(newBatchNo)
      
      // Add empty packing data for dispatch
      if (tableType === 'dispatch') {
        updated[index].packingSizeArray = [...(updated[index].packingSizeArray || []), '']
        updated[index].noOfBagsArray = [...(updated[index].noOfBagsArray || []), '']
        updated[index].quantityArray = [...(updated[index].quantityArray || []), '']
      }
    }
    updated[index] = { ...updated[index], batchNo: joinBatchNumbers(currentBatches) }
    setter(updated)
    scheduleSave(tableType, updated[index], index)
  }

  // ── Helper: remove batch number from row ──
  const removeBatchNumber = (tableType, setter, data, index, batchToRemove) => {
    const updated = [...data]
    const currentBatches = parseBatchNumbers(updated[index].batchNo)
    const batchIdx = currentBatches.indexOf(batchToRemove)
    
    if (batchIdx >= 0) {
      currentBatches.splice(batchIdx, 1)
      
      // Also remove corresponding packing data for dispatch
      if (tableType === 'dispatch') {
        if (updated[index].packingSizeArray) {
          updated[index].packingSizeArray = updated[index].packingSizeArray.filter((_, i) => i !== batchIdx)
        }
        if (updated[index].noOfBagsArray) {
          updated[index].noOfBagsArray = updated[index].noOfBagsArray.filter((_, i) => i !== batchIdx)
        }
        if (updated[index].quantityArray) {
          updated[index].quantityArray = updated[index].quantityArray.filter((_, i) => i !== batchIdx)
        }
      }
    }
    
    updated[index] = { ...updated[index], batchNo: joinBatchNumbers(currentBatches) }
    setter(updated)
    scheduleSave(tableType, updated[index], index)
  }

  // ── Helper: update packing data for dispatch and auto-calculate quantity ──
  const updatePackingDataAndCalculate = (setter, data, rowIndex, batchIndex, field, value) => {
    const updated = [...data]
    const row = { ...updated[rowIndex] }
    
    if (field === 'packingSize') {
      row.packingSizeArray = [...(row.packingSizeArray || [])]
      row.packingSizeArray[batchIndex] = value
    } else if (field === 'noOfBags') {
      row.noOfBagsArray = [...(row.noOfBagsArray || [])]
      row.noOfBagsArray[batchIndex] = value
    }
    
    // Auto-calculate quantity for this batch: packing size * no. of bags
    const packingSize = parseFloat(row.packingSizeArray?.[batchIndex]) || 0
    const noOfBags = parseFloat(row.noOfBagsArray?.[batchIndex]) || 0
    const calculatedQuantity = packingSize * noOfBags
    
    row.quantityArray = [...(row.quantityArray || [])]
    row.quantityArray[batchIndex] = calculatedQuantity > 0 ? calculatedQuantity.toString() : ''
    
    // Calculate total quantity: sum of all quantities
    const totalQty = row.quantityArray.reduce((sum, qty) => {
      const qtyNum = parseFloat(qty) || 0
      return sum + qtyNum
    }, 0)
    row.totalQuantity = totalQty > 0 ? totalQty.toString() : ''
    
    updated[rowIndex] = row
    setter(updated)
    scheduleSave('dispatch', row, rowIndex)
  }

export default function FloorIncharge({ user }) {
  const userId = useUserId()

  const [activeTable, setActiveTable]         = useState('daily_repacking')
  const [showConfirmation, setShowConfirmation] = useState(false)
  const [isSaving, setIsSaving]               = useState(false)
  const [message, setMessage]                 = useState('')

  const [dailyRepackingData, setDailyRepackingData] = useState([emptyDailyRow()])
  const [screeningData,      setScreeningData]      = useState([emptyScreeningRow()])
  const [dispatchData,       setDispatchData]       = useState([emptyDispatchRow()])

  const [dailyFinalized,     setDailyFinalized]     = useState(false)
  const [screeningFinalized, setScreeningFinalized] = useState(false)
  const [dispatchFinalized,  setDispatchFinalized]  = useState(false)

  // ── Date pickers for each tab (remembered separately) ──
  const [dailyRepackingDate, setDailyRepackingDate] = useState('')
  const [screeningDate,      setScreeningDate]      = useState('')
  const [dispatchDate,       setDispatchDate]       = useState('')

  // ── Batch number input state for dispatch tab ──
  const [dispatchBatchInputs, setDispatchBatchInputs] = useState({})

  // Keep a stable ref to userId so debounced callbacks always see the latest value
  const userIdRef = useRef(userId)
  useEffect(() => { userIdRef.current = userId }, [userId])

  // Debounce timers keyed by `${tableType}_${rowIndex}`
  const debounceTimers = useRef({})

  // ── Helper: get setter + current data for a table type ───────────────────
  const tableState = {
    daily_repacking: { setter: setDailyRepackingData, getData: () => dailyRepackingData },
    screening:       { setter: setScreeningData,      getData: () => screeningData      },
    dispatch:        { setter: setDispatchData,       getData: () => dispatchData       },
  }

  // ── Load all shared draft rows from database on mount ─────────────────────
  useEffect(() => {
    if (!userId || !supabaseReady) return
    loadAllDrafts()
  }, [userId]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadAllDrafts = async () => {
    console.log('[FloorIncharge] Loading all shared drafts from database...')
    try {
      const { data, error } = await supabase
        .from('floor_incharge')
        .select('*')
        .eq('workspace_id', WORKSPACE_ID)
        .eq('status', 'draft')
        .order('created_at', { ascending: true })

      if (error) { console.error('[FloorIncharge] Load error:', error); return }
      console.log(`[FloorIncharge] Loaded ${data?.length ?? 0} rows from database:`, data)
      if (!data || data.length === 0) return

      const daily     = data.filter(r => r.table_type === 'daily_repacking').map(r => dbToRow('daily_repacking', r))
      const screening = data.filter(r => r.table_type === 'screening').map(r => dbToRow('screening', r))
      const dispatch  = data.filter(r => r.table_type === 'dispatch').map(r => dbToRow('dispatch', r))

      console.log(`[FloorIncharge] daily_repacking rows: ${daily.length}, screening: ${screening.length}, dispatch: ${dispatch.length}`)

      if (daily.length     > 0) setDailyRepackingData(daily)
      if (screening.length > 0) setScreeningData(screening)
      if (dispatch.length  > 0) setDispatchData(dispatch)
    } catch (err) {
      console.error('[FloorIncharge] Load exception:', err)
    }
  }

  // ── Supabase Realtime — live updates from other users ────────────────────
  // NOTE: No filter here — we filter in the handler instead.
  //       Supabase Realtime column filters require REPLICA IDENTITY FULL
  //       which may not be set. Filtering in JS is safe for all setups.
  useEffect(() => {
    if (!supabaseReady || !userId) return

    const channel = supabase
      .channel('floor_incharge_shared')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'floor_incharge' },
        (payload) => {
          const { eventType, new: newRow, old: oldRow } = payload
          console.log(`[FloorIncharge] Realtime event received — type: ${eventType}`, payload)

          if (eventType === 'INSERT' || eventType === 'UPDATE') {
            if (!newRow) return
            if (newRow.workspace_id !== WORKSPACE_ID) {
              console.log('[FloorIncharge] Realtime ignored — different workspace:', newRow.workspace_id)
              return
            }
            if (newRow.status !== 'draft') {
              console.log('[FloorIncharge] Realtime ignored — not a draft row, status:', newRow.status)
              return
            }
            if (newRow.last_edited_by === userIdRef.current) {
              console.log('[FloorIncharge] Realtime ignored — own edit, skipping UI update')
              return
            }

            console.log(`[FloorIncharge] Realtime applying ${eventType} from another user — table: ${newRow.table_type}, id: ${newRow.id}`)
            const tableType  = newRow.table_type
            const mappedRow  = dbToRow(tableType, newRow)
            const { setter } = tableState[tableType] || {}
            if (!setter) return

            setter(prev => {
              const idx = prev.findIndex(r => r._id === newRow.id)
              if (idx >= 0) {
                console.log(`[FloorIncharge] Realtime updated existing row at index ${idx}`)
                const updated = [...prev]
                updated[idx] = mappedRow
                return updated
              }
              console.log('[FloorIncharge] Realtime added new row from another user')
              return [...prev, mappedRow]
            })
          }

          if (eventType === 'DELETE') {
            const tableType = oldRow?.table_type
            if (!tableType) return
            console.log(`[FloorIncharge] Realtime DELETE — table: ${tableType}, id: ${oldRow.id}`)
            const { setter } = tableState[tableType] || {}
            if (!setter) return
            setter(prev => prev.filter(r => r._id !== oldRow.id))
          }
        }
      )
      .subscribe((status) => {
        console.log('[FloorIncharge] Realtime subscription status:', status)
      })

    return () => { supabase.removeChannel(channel) }
  }, [userId]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Debounced upsert to database (last-write-wins) ────────────────────────
  // FIX: use userIdRef.current inside timeout so it's never stale.
  // FIX: pass rowIndex so new rows get their _id written back correctly.
  const scheduleSave = (tableType, row, rowIndex) => {
    const key = `${tableType}_${rowIndex}`
    if (debounceTimers.current[key]) clearTimeout(debounceTimers.current[key])

    debounceTimers.current[key] = setTimeout(async () => {
      const uid = userIdRef.current
      if (!supabaseReady || !uid) {
        console.warn('[FloorIncharge] scheduleSave skipped — supabaseReady:', supabaseReady, 'userId:', uid)
        return
      }

      try {
        const userName = user?.name || 'Unknown'
        const dbRow = rowToDb(tableType, row, uid, userName)

        if (row._id) {
          console.log(`[FloorIncharge] UPDATE row — table: ${tableType}, id: ${row._id}`, dbRow)
          const { error } = await supabase
            .from('floor_incharge')
            .update(dbRow)
            .eq('id', row._id)
          if (error) {
            console.error('[FloorIncharge] UPDATE error:', error)
          } else {
            console.log(`[FloorIncharge] UPDATE success — table: ${tableType}, id: ${row._id}`)
          }
        } else {
          console.log(`[FloorIncharge] INSERT new row — table: ${tableType}`, dbRow)
          const { data, error } = await supabase
            .from('floor_incharge')
            .insert(dbRow)
            .select('id')
            .single()
          if (error) {
            console.error('[FloorIncharge] INSERT error:', error)
            return
          }
          console.log(`[FloorIncharge] INSERT success — new id: ${data?.id}`)
          if (data?.id) {
            const { setter } = tableState[tableType]
            setter(prev => {
              const updated = [...prev]
              if (updated[rowIndex] && updated[rowIndex]._id === null) {
                updated[rowIndex] = { ...updated[rowIndex], _id: data.id }
              }
              return updated
            })
          }
        }
      } catch (err) {
        console.error('[FloorIncharge] scheduleSave exception:', err)
      }
    }, 600)
  }

  // ── Row change handler ────────────────────────────────────────────────────
  const handleChange = (tableType, setter, data, index, field, value) => {
    const updated = [...data]
    updated[index] = { ...updated[index], [field]: value }
    setter(updated)
    scheduleSave(tableType, updated[index], index)
  }

  // ── Add row ───────────────────────────────────────────────────────────────
  const handleAddRow = (setter, data, emptyFn) => {
    setter([...data, emptyFn()])
  }

  // ── Delete row ────────────────────────────────────────────────────────────
  const handleDeleteRow = async (tableType, setter, data, index) => {
    const row = data[index]
    if (row._id && supabaseReady) {
      const { error } = await supabase.from('floor_incharge').delete().eq('id', row._id)
      if (error) console.error('Delete error:', error)
    }
    setter(data.filter((_, i) => i !== index))
  }

  // ── Permanent save (finalize) ─────────────────────────────────────────────
  const handlePermanentSave = async (tableType, rows, tabDate) => {
    if (!supabaseReady || !userId) return
    setIsSaving(true)
    try {
      const userName = user?.name || 'Unknown'
      // Apply tab date to all rows before saving
      const rowsWithDate = applyDateToRows(rows, tabDate)
      
      for (const row of rowsWithDate) {
        const hasData = Object.entries(row)
          .filter(([k]) => !k.startsWith('_'))
          .some(([, v]) => v !== '')
        if (!hasData) continue

        const dbRow = {
          ...rowToDb(tableType, row, userId, userName),
          status: 'finalized',
          is_permanent: true,
          finalized_at: new Date().toISOString(),
        }

        if (row._id) {
          await supabase.from('floor_incharge').update(dbRow).eq('id', row._id)
        } else {
          await supabase.from('floor_incharge').insert(dbRow)
        }
      }

      // Remove all rows from the screen and reset to empty state
      if (tableType === 'daily_repacking') {
        setDailyRepackingData([emptyDailyRow()])
        setDailyFinalized(false)
        setDailyRepackingDate('')
      }
      if (tableType === 'screening') {
        setScreeningData([emptyScreeningRow()])
        setScreeningFinalized(false)
        setScreeningDate('')
      }
      if (tableType === 'dispatch') {
        setDispatchData([emptyDispatchRow()])
        setDispatchFinalized(false)
        setDispatchDate('')
      }

      setMessage('Data saved permanently!')
      setTimeout(() => setMessage(''), 3000)
    } catch (err) {
      setMessage('Error saving: ' + err.message)
      setTimeout(() => setMessage(''), 3000)
    }
    setIsSaving(false)
    setShowConfirmation(false)
  }

  const getCurrentSaveFunction = () => {
    if (activeTable === 'daily_repacking') return () => handlePermanentSave('daily_repacking', dailyRepackingData, dailyRepackingDate)
    if (activeTable === 'screening')       return () => handlePermanentSave('screening', screeningData, screeningDate)
    if (activeTable === 'dispatch')        return () => handlePermanentSave('dispatch', dispatchData, dispatchDate)
  }

  // ── Status helpers ────────────────────────────────────────────────────────
  const hasData = (rows) => rows.some(row =>
    Object.entries(row).filter(([k]) => !k.startsWith('_')).some(([, v]) => v !== '')
  )
  const getStatus = (rows, finalized) => {
    if (!hasData(rows)) return 'empty'
    return finalized ? 'finalized' : 'draft'
  }

  const tableButtons = [
    { key: 'daily_repacking', label: 'Daily Repacking', labelHi: 'दैनिक रीपैकिंग' },
    { key: 'screening',       label: 'Re-screening',     labelHi: 'पुन: स्क्रीनिंग'   },
    { key: 'dispatch',        label: 'Dispatch',        labelHi: 'डिस्पैच'        },
  ]

  return (
    <div className="fi-wrapper">
      {/* Header */}
      <div className="fi-header-bar">
        <div className="fi-title-main">
          Floor Incharge Report
          <span className="fi-title-sep">/</span>
          <span className="fi-title-hi">फ्लोर इनचार्ज रिपोर्ट</span>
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

      {/* Daily Repacking */}
      {activeTable === 'daily_repacking' && (
        <div className="fi-content">
          <div className="fi-mat-title">
            Daily Repacking
            {getStatus(dailyRepackingData, dailyFinalized) !== 'empty' && (
              <span className={`fi-status-badge fi-status-${getStatus(dailyRepackingData, dailyFinalized)}`}>
                {getStatus(dailyRepackingData, dailyFinalized) === 'finalized' ? 'Finalized' : 'Draft'}
              </span>
            )}
          </div>
          <div className="fi-date-picker-bar">
            <label className="fi-date-picker-label">Select Date / तारीख चुनें</label>
            <input type="date" value={dailyRepackingDate} onChange={e => setDailyRepackingDate(e.target.value)} className="fi-date-picker" />
          </div>
          <div className="fi-table-wrap">
            <table className="fi-table">
              <thead>
                <tr>
                  <th>Material Grade</th><th>Batch No.</th>
                  <th>Old Brand</th><th>Old Packing</th>
                  <th>New Brand</th><th>New Packing</th>
                  <th>Input</th><th>Output</th><th>Loss</th>
                  <th style={{ width: '40px', textAlign: 'center' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {dailyRepackingData.map((row, idx) => (
                  <tr key={row._id || `dr_${idx}`}>
                    <td><input type="text"  value={row.materialGrade} onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'materialGrade', e.target.value)} className="fi-input" /></td>
                    <td><input type="text"  value={row.batchNo}       onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'batchNo', e.target.value)}       className="fi-input" /></td>
                    <td><input type="text"  value={row.oldBrand}      onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'oldBrand', e.target.value)}      className="fi-input" /></td>
                    <td><input type="text"  value={row.oldPacking}    onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'oldPacking', e.target.value)}    className="fi-input" /></td>
                    <td><input type="text"  value={row.newBrand}      onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'newBrand', e.target.value)}      className="fi-input" /></td>
                    <td><input type="text"  value={row.newPacking}    onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'newPacking', e.target.value)}    className="fi-input" /></td>
                    <td><input type="text"  value={row.input}         onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'input', e.target.value)}         className="fi-input" /></td>
                    <td><input type="text"  value={row.output}        onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'output', e.target.value)}        className="fi-input" /></td>
                    <td><input type="text"  value={row.loss}          onChange={e => handleChange('daily_repacking', setDailyRepackingData, dailyRepackingData, idx, 'loss', e.target.value)}          className="fi-input" /></td>
                    <td className="fi-action-cell"><button onClick={() => handleDeleteRow('daily_repacking', setDailyRepackingData, dailyRepackingData, idx)} className="fi-btn-delete">✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="fi-controls">
            <button onClick={() => handleAddRow(setDailyRepackingData, dailyRepackingData, emptyDailyRow)} className="fi-btn-add">+ Add Row</button>
            <button onClick={() => setShowConfirmation(true)} className="fi-btn-save" disabled={isSaving}>💾 Save</button>
          </div>
        </div>
      )}

      {/* Re-screening */}
      {activeTable === 'screening' && (
        <div className="fi-content">
          <div className="fi-mat-title">
            Re-screening
            {getStatus(screeningData, screeningFinalized) !== 'empty' && (
              <span className={`fi-status-badge fi-status-${getStatus(screeningData, screeningFinalized)}`}>
                {getStatus(screeningData, screeningFinalized) === 'finalized' ? 'Finalized' : 'Draft'}
              </span>
            )}
          </div>
          <div className="fi-date-picker-bar">
            <label className="fi-date-picker-label">Select Date / तारीख चुनें</label>
            <input type="date" value={screeningDate} onChange={e => setScreeningDate(e.target.value)} className="fi-date-picker" />
          </div>
          <div className="fi-table-wrap">
            <table className="fi-table">
              <thead>
                <tr>
                  <th>Material Grade</th><th>Batch No.</th>
                  <th>Input Quantity</th><th>Granules</th><th>Fines</th><th>Process Loss</th>
                  <th style={{ width: '40px', textAlign: 'center' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {screeningData.map((row, idx) => (
                  <tr key={row._id || `sc_${idx}`}>
                    <td><input type="text" value={row.materialGrade} onChange={e => handleChange('screening', setScreeningData, screeningData, idx, 'materialGrade', e.target.value)} className="fi-input" /></td>
                    <td><input type="text" value={row.batchNo}       onChange={e => handleChange('screening', setScreeningData, screeningData, idx, 'batchNo', e.target.value)}       className="fi-input" /></td>
                    <td><input type="text" value={row.inputQuantity} onChange={e => handleChange('screening', setScreeningData, screeningData, idx, 'inputQuantity', e.target.value)} className="fi-input" /></td>
                    <td><input type="text" value={row.granules}      onChange={e => handleChange('screening', setScreeningData, screeningData, idx, 'granules', e.target.value)}      className="fi-input" /></td>
                    <td><input type="text" value={row.fines}         onChange={e => handleChange('screening', setScreeningData, screeningData, idx, 'fines', e.target.value)}         className="fi-input" /></td>
                    <td><input type="text" value={row.processLoss}   onChange={e => handleChange('screening', setScreeningData, screeningData, idx, 'processLoss', e.target.value)}   className="fi-input" /></td>
                    <td className="fi-action-cell"><button onClick={() => handleDeleteRow('screening', setScreeningData, screeningData, idx)} className="fi-btn-delete">✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="fi-controls">
            <button onClick={() => handleAddRow(setScreeningData, screeningData, emptyScreeningRow)} className="fi-btn-add">+ Add Row</button>
            <button onClick={() => setShowConfirmation(true)} className="fi-btn-save" disabled={isSaving}>💾 Save</button>
          </div>
        </div>
      )}

      {/* Dispatch */}
      {activeTable === 'dispatch' && (
        <div className="fi-content">
          <div className="fi-mat-title">
            Dispatch
            {getStatus(dispatchData, dispatchFinalized) !== 'empty' && (
              <span className={`fi-status-badge fi-status-${getStatus(dispatchData, dispatchFinalized)}`}>
                {getStatus(dispatchData, dispatchFinalized) === 'finalized' ? 'Finalized' : 'Draft'}
              </span>
            )}
          </div>
          <div className="fi-date-picker-bar">
            <label className="fi-date-picker-label">Select Date / तारीख चुनें</label>
            <input type="date" value={dispatchDate} onChange={e => setDispatchDate(e.target.value)} className="fi-date-picker" />
          </div>
          <div className="fi-table-wrap">
            <table className="fi-table">
              <thead>
                <tr>
                  <th>Vehicle No.</th><th>Customer Name</th>
                  <th>Material Grade</th><th>Batch No.</th>
                  <th>Packing Size</th><th>No. of Bags</th><th>Quantity</th><th>Total Quantity</th>
                  <th style={{ width: '40px', textAlign: 'center' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {dispatchData.map((row, idx) => {
                  const batches = parseBatchNumbers(row.batchNo)
                  return (
                    <tr key={row._id || `di_${idx}`}>
                      <td><input type="text" value={row.vehicleNo}     onChange={e => handleChange('dispatch', setDispatchData, dispatchData, idx, 'vehicleNo', e.target.value)}     className="fi-input" /></td>
                      <td><input type="text" value={row.customerName}  onChange={e => handleChange('dispatch', setDispatchData, dispatchData, idx, 'customerName', e.target.value)}  className="fi-input" /></td>
                      <td><input type="text" value={row.materialGrade} onChange={e => handleChange('dispatch', setDispatchData, dispatchData, idx, 'materialGrade', e.target.value)} className="fi-input" /></td>
                      
                      {/* Combined Batch + Packing Row Structure */}
                      <td className="fi-batch-cell">
                        <div className="fi-batch-container">
                          {batches.map((batchNo, bIdx) => (
                            <div key={bIdx} className="fi-batch-item">
                              <span className="fi-batch-text">{batchNo}</span>
                              <button 
                                onClick={() => removeBatchNumber('dispatch', setDispatchData, dispatchData, idx, batchNo)}
                                className="fi-batch-remove"
                                title="Remove batch"
                              >×</button>
                            </div>
                          ))}
                          <div className="fi-batch-input-row">
                            <input
                              type="text"
                              value={dispatchBatchInputs[idx] || ''}
                              onChange={e => setDispatchBatchInputs(prev => ({ ...prev, [idx]: e.target.value }))}
                              onKeyPress={e => {
                                if (e.key === 'Enter' && dispatchBatchInputs[idx]?.trim()) {
                                  e.preventDefault()
                                  const inputValue = dispatchBatchInputs[idx].trim()
                                  setDispatchBatchInputs(prevInputs => {
                                    const newInputs = { ...prevInputs }
                                    delete newInputs[idx]
                                    return newInputs
                                  })
                                  addBatchNumber('dispatch', setDispatchData, dispatchData, idx, inputValue)
                                }
                              }}
                              placeholder="Enter batch no."
                              className="fi-batch-input"
                              autoFocus={false}
                            />
                            <button
                              type="button"
                              onClick={e => {
                                e.preventDefault()
                                const currentInput = dispatchBatchInputs[idx]?.trim() || ''
                                if (currentInput) {
                                  setDispatchBatchInputs(prevInputs => {
                                    const newInputs = { ...prevInputs }
                                    delete newInputs[idx]
                                    return newInputs
                                  })
                                  addBatchNumber('dispatch', setDispatchData, dispatchData, idx, currentInput)
                                }
                              }}
                              className="fi-batch-add-btn"
                              title="Add batch number"
                            >+</button>
                          </div>
                        </div>
                      </td>
                      
                      {/* Packing Size Column - Aligned with Batch Items */}
                      <td className="fi-packing-cell">
                        <div className="fi-packing-container">
                          {batches.map((_, bIdx) => (
                            <input
                              key={`ps-${idx}-${bIdx}`}
                              type="text"
                              value={row.packingSizeArray?.[bIdx] || ''}
                              onChange={e => updatePackingDataAndCalculate(setDispatchData, dispatchData, idx, bIdx, 'packingSize', e.target.value)}
                              placeholder="Size"
                              className="fi-packing-input"
                            />
                          ))}
                          {batches.length === 0 && (
                            <input
                              type="text"
                              value={row.packingSizeArray?.[0] || ''}
                              onChange={e => updatePackingDataAndCalculate(setDispatchData, dispatchData, idx, 0, 'packingSize', e.target.value)}
                              placeholder="Size"
                              className="fi-packing-input"
                            />
                          )}
                          {/* Empty space for input row */}
                          {batches.length > 0 && <div style={{ height: '32px' }}></div>}
                        </div>
                      </td>
                      
                      {/* No. of Bags Column - Aligned with Batch Items */}
                      <td className="fi-packing-cell">
                        <div className="fi-packing-container">
                          {batches.map((_, bIdx) => (
                            <input
                              key={`nb-${idx}-${bIdx}`}
                              type="text"
                              value={row.noOfBagsArray?.[bIdx] || ''}
                              onChange={e => updatePackingDataAndCalculate(setDispatchData, dispatchData, idx, bIdx, 'noOfBags', e.target.value)}
                              placeholder="Bags"
                              className="fi-packing-input"
                            />
                          ))}
                          {batches.length === 0 && (
                            <input
                              type="text"
                              value={row.noOfBagsArray?.[0] || ''}
                              onChange={e => updatePackingDataAndCalculate(setDispatchData, dispatchData, idx, 0, 'noOfBags', e.target.value)}
                              placeholder="Bags"
                              className="fi-packing-input"
                            />
                          )}
                          {/* Empty space for input row */}
                          {batches.length > 0 && <div style={{ height: '32px' }}></div>}
                        </div>
                      </td>
                      
                      {/* Quantity Column - Auto-calculated (Packing Size * No. of Bags) */}
                      <td className="fi-packing-cell">
                        <div className="fi-packing-container">
                          {batches.map((_, bIdx) => {
                            const packingSize = parseFloat(row.packingSizeArray?.[bIdx]) || 0
                            const noOfBags = parseFloat(row.noOfBagsArray?.[bIdx]) || 0
                            const calculatedQty = packingSize * noOfBags
                            return (
                              <div key={`qty-${idx}-${bIdx}`} className="fi-quantity-display">
                                {calculatedQty > 0 ? calculatedQty : '-'}
                              </div>
                            )
                          })}
                          {batches.length === 0 && <div className="fi-quantity-display">-</div>}
                          {/* Empty space for input row */}
                          {batches.length > 0 && <div style={{ height: '32px' }}></div>}
                        </div>
                      </td>
                      
                      {/* Total Quantity Column - Sum of all Quantities */}
                      <td className="fi-total-qty-cell">
                        <div className="fi-total-qty-display">
                          {row.quantityArray && row.quantityArray.length > 0
                            ? row.quantityArray.reduce((sum, qty) => sum + (parseFloat(qty) || 0), 0)
                            : '-'
                          }
                        </div>
                      </td>
                      
                      <td className="fi-action-cell"><button onClick={() => handleDeleteRow('dispatch', setDispatchData, dispatchData, idx)} className="fi-btn-delete">✕</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="fi-controls">
            <button onClick={() => handleAddRow(setDispatchData, dispatchData, emptyDispatchRow)} className="fi-btn-add">+ Add Row</button>
            <button onClick={() => setShowConfirmation(true)} className="fi-btn-save" disabled={isSaving}>💾 Save</button>
          </div>
        </div>
      )}

      {/* Message */}
      {message && <div className="fi-message">{message}</div>}

      {/* Confirmation Dialog */}
      {showConfirmation && (
        <div className="fi-confirmation-overlay">
          <div className="fi-confirmation-dialog">
            <h3>Confirm Permanent Save</h3>
            <p>Mark this data as permanent? Status will change from Draft to Finalized.</p>
            <div className="fi-confirmation-buttons">
              <button onClick={() => getCurrentSaveFunction()()} className="fi-btn-confirm-yes" disabled={isSaving}>
                {isSaving ? 'Saving...' : 'Yes'}
              </button>
              <button onClick={() => setShowConfirmation(false)} className="fi-btn-confirm-no" disabled={isSaving}>
                No
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
