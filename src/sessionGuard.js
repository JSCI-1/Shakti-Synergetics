// ═══════════════════════════════════════════════════════════════
// Session rules (login handling only)
//
//  1. Each tab has its OWN login. The Supabase session is kept in
//     sessionStorage, so a new tab — or a duplicated tab — starts logged out.
//  2. Closing the browser always ends the login, even if Chrome/Edge restores
//     the tabs ("Continue where you left off"). Only a real page reload (F5)
//     of an open tab keeps it.
//  3. (Sign out on every device is handled in App.jsx.)
//
//  Exception: the test account below, on localhost only, keeps the normal
//  shared login (stays logged in after closing the browser and in new tabs).
// ═══════════════════════════════════════════════════════════════

export const DEV_KEEP_LOGIN_PHONE = '+919076424559'
export const IS_LOCALHOST = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(window.location.hostname)

const TAB_ID_KEY   = 'jsci_tab_id'
const BEAT_KEY     = 'jsci_tab_beat'
const DEV_PREFIX   = 'jsci_dev_keep:'   // localStorage copy for the exempt account
const BEAT_MS      = 5 * 1000
const MAX_GAP_MS   = 30 * 1000          // a reload never takes this long
const isAuthKey    = k => /^sb-.+-auth-token/.test(k)

function safe(fn, fallback) { try { return fn() } catch { return fallback } }

function phoneOf(value) {
  const s = safe(() => JSON.parse(value), null)
  const raw = s?.user?.phone || s?.currentSession?.user?.phone || ''
  return raw && !raw.startsWith('+') ? '+' + raw : raw
}
const isExempt = value => IS_LOCALHOST && phoneOf(value) === DEV_KEEP_LOGIN_PHONE

function clearTabLogin() {
  safe(() => Object.keys(sessionStorage).filter(isAuthKey).forEach(k => sessionStorage.removeItem(k)))
}

/** Storage used by the Supabase client (see supabaseClient.js). */
export const authStorage = {
  getItem(key) {
    const dev = IS_LOCALHOST ? safe(() => localStorage.getItem(DEV_PREFIX + key), null) : null
    if (dev && isExempt(dev)) return dev
    return safe(() => sessionStorage.getItem(key), null)
  },
  setItem(key, value) {
    if (isExempt(value)) {
      safe(() => localStorage.setItem(DEV_PREFIX + key, value))
      safe(() => sessionStorage.removeItem(key))
    } else {
      safe(() => sessionStorage.setItem(key, value))
      safe(() => localStorage.removeItem(DEV_PREFIX + key))
    }
  },
  removeItem(key) {
    safe(() => sessionStorage.removeItem(key))
    safe(() => localStorage.removeItem(DEV_PREFIX + key))
  },
}

/**
 * Runs once, BEFORE the Supabase client is created (see main.jsx).
 * Clears this tab's login when it is not a reload of a still-open tab.
 */
export async function initSessionGuard() {
  // Old builds kept the login in localStorage (shared by all tabs, survives
  // closing the browser). Remove it so those rules no longer apply.
  safe(() => Object.keys(localStorage).filter(isAuthKey).forEach(k => localStorage.removeItem(k)))
  if (!IS_LOCALHOST) {
    safe(() => Object.keys(localStorage).filter(k => k.startsWith(DEV_PREFIX)).forEach(k => localStorage.removeItem(k)))
  }

  const nav = safe(() => performance.getEntriesByType('navigation')[0]?.type, '')
  const lastBeat = Number(safe(() => sessionStorage.getItem(BEAT_KEY), 0)) || 0
  const isReload = nav === 'reload' && Date.now() - lastBeat < MAX_GAP_MS
  if (!isReload) clearTabLogin()   // new tab, restored tab, or browser reopened

  // Duplicated tab: it copies the original tab's sessionStorage (and id).
  // Ask the other open tabs whether one of them already has this id.
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('jsci_tabs') : null
  let tabId = safe(() => sessionStorage.getItem(TAB_ID_KEY), null)
  if (channel && tabId) {
    const taken = await new Promise(resolve => {
      const t = setTimeout(() => { channel.onmessage = null; resolve(false) }, 300)
      channel.onmessage = e => {
        if (e.data?.type === 'id-taken' && e.data.id === tabId) { clearTimeout(t); channel.onmessage = null; resolve(true) }
      }
      channel.postMessage({ type: 'who-has', id: tabId })
    })
    if (taken) { clearTabLogin(); tabId = null }
  }
  if (!tabId) {
    tabId = safe(() => crypto.randomUUID(), String(Date.now() + Math.random()))
    safe(() => sessionStorage.setItem(TAB_ID_KEY, tabId))
  }
  if (channel) {
    channel.onmessage = e => {
      if (e.data?.type === 'who-has' && e.data.id === tabId) channel.postMessage({ type: 'id-taken', id: tabId })
    }
  }

  // Heartbeat: proves this tab was open moments before a reload.
  const beat = () => safe(() => sessionStorage.setItem(BEAT_KEY, String(Date.now())))
  beat()
  setInterval(beat, BEAT_MS)
  window.addEventListener('pagehide', beat)
}
