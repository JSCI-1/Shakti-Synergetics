import { createClient } from '@supabase/supabase-js'
import { authStorage } from './sessionGuard.js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

// Guard: only create the client when real credentials are present.
// Without this, createClient throws on an invalid URL and crashes the whole app.
const isConfigured =
  supabaseUrl &&
  supabaseAnonKey &&
  supabaseUrl !== 'your_supabase_project_url' &&
  supabaseAnonKey !== 'your_supabase_anon_key'

// Login is kept per tab (see sessionGuard.js for the rules).
export const supabase = isConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { storage: authStorage, persistSession: true, autoRefreshToken: true },
    })
  : null

export const supabaseReady = isConfigured
