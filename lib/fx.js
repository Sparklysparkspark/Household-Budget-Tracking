'use strict';
// Exchange rates for purchases made in another currency. One list of daily rates (against the US dollar) from
// open.er-api.com: free, no key, covers about 160 currencies. Only the list is fetched: nothing about the budget
// is sent. The list is kept in settings and refreshed at most once a day; when the internet is out the last list
// is used, and with no list at all the person types the rate themselves.
const URL_LATEST = 'https://open.er-api.com/v6/latest/USD';
const DAY = 864e5;

const isCode = (c) => typeof c === 'string' && /^[A-Z]{3}$/.test(c);

async function fetchList(fetchImpl = fetch) {
  const r = await fetchImpl(URL_LATEST, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`rates: HTTP ${r.status}`);
  const j = await r.json();
  if (j.result !== 'success' || !j.rates || typeof j.rates.USD !== 'number') throw new Error('rates: unexpected answer');
  const day = new Date((j.time_last_update_unix || Date.now() / 1000) * 1000).toISOString().slice(0, 10);
  return { day, fetched: Date.now(), rates: j.rates };
}

/**
 * The rate that turns 1 `from` into `to`, e.g. rate('EGP', 'CAD') ≈ 0.028.
 * get/set read and write the cached list (settings). Throws an Error with .status 400/503 and a plain message.
 */
async function rate({ from, to, get, set, fetchImpl, now = Date.now() }) {
  const err = (status, msg) => Object.assign(new Error(msg), { status });
  if (!isCode(from) || !isCode(to)) throw err(400, 'Currencies are three-letter codes, like CAD or EGP');
  if (from === to) return { rate: 1, day: new Date(now).toISOString().slice(0, 10), stale: false };
  let list = get();
  if (!list || now - (list.fetched || 0) > DAY) {
    try { list = await fetchList(fetchImpl); set(list); } catch { /* offline: keep the last list */ }
  }
  if (!list) throw err(503, "Couldn't get exchange rates (no internet?). Type the rate yourself.");
  const a = list.rates[from], b = list.rates[to];
  if (!a || !b) throw err(400, `No exchange rate for ${!a ? from : to}. Type the rate yourself.`);
  return { rate: Math.round((b / a) * 1e8) / 1e8, day: list.day, stale: now - (list.fetched || 0) > DAY };
}

module.exports = { rate, isCode, fetchList };
