// server.js - Supabase wallet for Quantum Core (see supabase/SETUP.md)
// Fill in your project URL and anon key from Supabase: Project Settings > API.
// Leave them empty to keep the old offline wallet (browser localStorage).
(function () {
  'use strict';
  const SUPABASE_URL = '';        // e.g. 'https://abcdefgh.supabase.co'
  const SUPABASE_ANON_KEY = '';   // the "anon public" key (safe to put in the browser)

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !window.supabase) {
    if (SUPABASE_URL && !window.supabase) console.warn('Supabase library did not load; using the offline wallet.');
    window.Server = { enabled: false };
    return;
  }
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true } });

  // Every device signs in once, anonymously; the session is remembered by the browser.
  const ready = (async () => {
    const { data } = await sb.auth.getSession();
    if (!data.session) {
      const r = await sb.auth.signInAnonymously();
      if (r.error) throw r.error;
    }
  })();
  ready.catch((e) => console.warn('Supabase sign-in failed:', e.message));

  async function rpc(fn, args) {
    await ready;
    const { data, error } = await sb.rpc(fn, args || {});
    if (error) throw new Error(error.message);
    return Array.isArray(data) ? data[0] : data;
  }

  window.Server = {
    enabled: true,
    ready,
    wallet: (name) => rpc('my_wallet', { p_name: name || null }),
    earn: (amount) => rpc('earn', { p_amount: amount }),
    buy: (cat, id) => rpc('buy_item', { p_cat: cat, p_id: id }),
    equip: (cat, id) => rpc('equip_item', { p_cat: cat, p_id: id }),
    joinRanked: (match, size, name) => rpc('join_ranked', { p_match: match, p_size: size, p_name: name }),
    report: (match, winner) => rpc('report_result', { p_match: match, p_winner: winner })
  };
})();
