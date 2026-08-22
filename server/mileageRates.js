/**
 * IRS Mileage Rate Service — v3
 *
 * Design principles after review:
 *
 * 1. VERIFIED SOURCES FIRST. Official IRS feeds (Revenue Bulletin RSS, IRS
 *    newsroom) are tried before asking an LLM. A tax rate is a legally
 *    consequential number — an LLM should never be the primary source of
 *    truth for it.
 *
 * 2. AI-DETECTED RATES ARE QUARANTINED. If Claude AI is the only method that
 *    finds a new rate, it is stored as "pending" — usable for real-time
 *    calculation (better than a stale number), but every invoice generated
 *    with it is flagged rateConfirmed: false until a human confirms it via
 *    /api/mileage-rates/confirm/:id.
 *
 * 3. EVERYTHING PERSISTS. New rate periods (confirmed or pending) are written
 *    to disk via db.js, so a server restart doesn't lose them and doesn't
 *    silently fall back to a stale hardcoded rate.
 *
 * 4. DATE-MATCHING IS THE CORE OPERATION. getRateForDate(travelDate) is what
 *    every invoice actually uses — never "today's rate" applied blindly to a
 *    past expense.
 */

const fetch = require('node-fetch');
const xml2js = require('xml2js');
const Anthropic = require('@anthropic-ai/sdk');
const db = require('./db');

// ─── BASE HISTORICAL TABLE (hardcoded, confirmed at time of writing) ────────
// Immutable — never mutated at runtime. New periods go through db.js instead.
const HISTORICAL_RATES = Object.freeze([
  { effectiveDate: '2010-01-01', endDate: '2010-12-31', business: 0.50,  medical: 0.165, moving: 0.165, charity: 0.14, source: 'IRS Notice 2009-89' },
  { effectiveDate: '2011-01-01', endDate: '2011-06-30', business: 0.51,  medical: 0.19,  moving: 0.19,  charity: 0.14, source: 'IRS Notice 2010-88' },
  { effectiveDate: '2011-07-01', endDate: '2011-12-31', business: 0.555, medical: 0.235, moving: 0.235, charity: 0.14, source: 'IRS Announcement 2011-40 (mid-year)' },
  { effectiveDate: '2012-01-01', endDate: '2012-12-31', business: 0.555, medical: 0.23,  moving: 0.23,  charity: 0.14, source: 'IRS Notice 2012-1' },
  { effectiveDate: '2013-01-01', endDate: '2013-12-31', business: 0.565, medical: 0.24,  moving: 0.24,  charity: 0.14, source: 'IRS Notice 2012-72' },
  { effectiveDate: '2014-01-01', endDate: '2014-12-31', business: 0.56,  medical: 0.235, moving: 0.235, charity: 0.14, source: 'IRS Notice 2013-80' },
  { effectiveDate: '2015-01-01', endDate: '2015-12-31', business: 0.575, medical: 0.23,  moving: 0.23,  charity: 0.14, source: 'IRS Notice 2014-79' },
  { effectiveDate: '2016-01-01', endDate: '2016-12-31', business: 0.54,  medical: 0.19,  moving: 0.19,  charity: 0.14, source: 'IRS Notice 2015-87' },
  { effectiveDate: '2017-01-01', endDate: '2017-12-31', business: 0.535, medical: 0.17,  moving: 0.17,  charity: 0.14, source: 'IRS Notice 2016-79' },
  { effectiveDate: '2018-01-01', endDate: '2018-12-31', business: 0.545, medical: 0.18,  moving: 0.18,  charity: 0.14, source: 'IRS Notice 2018-3' },
  { effectiveDate: '2019-01-01', endDate: '2019-12-31', business: 0.58,  medical: 0.20,  moving: 0.20,  charity: 0.14, source: 'IRS Notice 2019-2' },
  { effectiveDate: '2020-01-01', endDate: '2020-12-31', business: 0.575, medical: 0.17,  moving: 0.17,  charity: 0.14, source: 'IRS Notice 2020-5' },
  { effectiveDate: '2021-01-01', endDate: '2021-12-31', business: 0.56,  medical: 0.16,  moving: 0.16,  charity: 0.14, source: 'IRS Notice 2021-2' },
  { effectiveDate: '2022-01-01', endDate: '2022-06-30', business: 0.585, medical: 0.18,  moving: 0.18,  charity: 0.14, source: 'IRS Notice 2022-3' },
  { effectiveDate: '2022-07-01', endDate: '2022-12-31', business: 0.625, medical: 0.22,  moving: 0.22,  charity: 0.14, source: 'IRS Announcement 2022-13 (mid-year)' },
  { effectiveDate: '2023-01-01', endDate: '2023-12-31', business: 0.655, medical: 0.22,  moving: 0.22,  charity: 0.14, source: 'IRS Notice 2023-3' },
  { effectiveDate: '2024-01-01', endDate: '2024-12-31', business: 0.67,  medical: 0.21,  moving: 0.21,  charity: 0.14, source: 'IRS Notice 2024-8' },
  { effectiveDate: '2025-01-01', endDate: '2025-12-31', business: 0.70,  medical: 0.21,  moving: 0.21,  charity: 0.14, source: 'IRS Notice 2025-5' },
  { effectiveDate: '2026-01-01', endDate: '2026-06-30', business: 0.725, medical: 0.205, moving: 0.205, charity: 0.14, source: 'IRS Notice 2026-10' },
  { effectiveDate: '2026-07-01', endDate: null,          business: 0.76,  medical: 0.235, moving: 0.235, charity: 0.14, source: 'IRS Announcement 2026-11 (mid-year)' },
]);

const todayStr = () => new Date().toISOString().split('T')[0];

// ─── EFFECTIVE TABLE (base + persisted confirmed additions, gaps closed) ────
function buildEffectiveTable() {
  const additions = db.getConfirmedAdditions();
  const combined = [...HISTORICAL_RATES.map(r => ({ ...r })), ...additions.map(r => ({ ...r }))];
  combined.sort((a, b) => new Date(a.effectiveDate) - new Date(b.effectiveDate));
  for (let i = 0; i < combined.length - 1; i++) {
    if (!combined[i].endDate) {
      const d = new Date(combined[i + 1].effectiveDate + 'T00:00:00');
      d.setDate(d.getDate() - 1);
      combined[i].endDate = d.toISOString().split('T')[0];
    }
  }
  return combined;
}

// ─── CORE: DATE-MATCHED RATE LOOKUP (pending-aware) ──────────────────────────

/**
 * Returns the rate that applies to a given travel date, considering both
 * confirmed periods and any unconfirmed AI-detected pending rate that is
 * chronologically more recent (better information, clearly flagged).
 */
function getRateForDate(travelDate) {
  const dateStr = travelDate || todayStr();
  const travel = new Date(dateStr + 'T00:00:00');
  const table = buildEffectiveTable();
  const pending = db.getPendingRates();

  if (isNaN(travel)) {
    const latest = table[table.length - 1];
    return finalize(latest, dateStr, true, 'Invalid date supplied — using latest confirmed rate.');
  }

  let confirmedMatch = null;
  for (let i = table.length - 1; i >= 0; i--) {
    const p = table[i];
    const start = new Date(p.effectiveDate + 'T00:00:00');
    const end = p.endDate ? new Date(p.endDate + 'T23:59:59') : null;
    if (travel >= start && (!end || travel <= end)) { confirmedMatch = p; break; }
  }

  let pendingMatch = null;
  for (const p of pending) {
    const start = new Date(p.effectiveDate + 'T00:00:00');
    if (travel >= start) {
      if (!pendingMatch || new Date(p.effectiveDate) > new Date(pendingMatch.effectiveDate)) pendingMatch = p;
    }
  }

  const pendingIsNewer = pendingMatch && (!confirmedMatch || new Date(pendingMatch.effectiveDate) > new Date(confirmedMatch.effectiveDate));

  if (pendingIsNewer) {
    return finalize(pendingMatch, dateStr, false,
      `⚠ Using an AI-detected rate (effective ${pendingMatch.effectiveDate}) that has NOT been human-confirmed yet. ` +
      `Verify at irs.gov and confirm via /api/mileage-rates/pending before relying on this for official filings.`);
  }

  if (confirmedMatch) {
    return finalize(confirmedMatch, dateStr, true,
      `Rate matched to travel date ${dateStr}: ${confirmedMatch.effectiveDate}${confirmedMatch.endDate ? '–' + confirmedMatch.endDate : '–present'} (confirmed · ${confirmedMatch.source})`);
  }

  // Predates our table entirely
  const oldest = table[0];
  return finalize(oldest, dateStr, false,
    `⚠ Travel date ${dateStr} predates our rate table (earliest known: ${oldest.effectiveDate}). Using oldest known rate as an approximation — please verify manually.`);
}

function finalize(period, dateStr, confirmed, note) {
  return {
    business: period.business, medical: period.medical, moving: period.moving, charity: period.charity,
    effectiveDate: period.effectiveDate, endDate: period.endDate || null, source: period.source,
    travelDate: dateStr, rateConfirmed: confirmed, dateMatched: true, dateMatchNote: note,
    periodDisplay: period.effectiveDate + (period.endDate ? ' – ' + period.endDate : ' – present'),
  };
}

/** "Current" rate = rate for today, via the same date-matching logic. */
function getCurrentRates() {
  return getRateForDate(todayStr());
}

// ─── LIVE FETCHING (verified sources first, AI last) ─────────────────────────

function parseMileageRate(str) {
  if (!str) return null;
  const m = str.match(/(\d+\.?\d*)\s*(cent|¢|\$0\.)/i);
  if (m) { const v = parseFloat(m[1]); return v > 1 ? v / 100 : v; }
  const d = str.match(/\$?(\d+\.\d{2,})/);
  return d ? parseFloat(d[1]) : null;
}

async function fetchRatesViaRSS() {
  try {
    const res = await fetch('https://www.irs.gov/rss/irb', { timeout: 8000 });
    const xml = await res.text();
    const parsed = await xml2js.parseStringPromise(xml);
    const items = parsed?.rss?.channel?.[0]?.item || [];
    for (const item of items) {
      const combined = (item.title?.[0] || '') + ' ' + (item.description?.[0] || '');
      if (combined.toLowerCase().includes('mileage')) {
        const rate = parseMileageRate(combined);
        if (rate && rate > 0.3 && rate < 1.5) {
          const latest = HISTORICAL_RATES[HISTORICAL_RATES.length - 1];
          return { business: rate, medical: latest.medical, moving: latest.moving, charity: latest.charity,
            effectiveDate: latest.effectiveDate, source: 'IRS Revenue Bulletin RSS: ' + (item.title?.[0] || ''),
            verified: true };
        }
      }
    }
  } catch (e) { console.warn('[Mileage] RSS fetch failed:', e.message); }
  return null;
}

async function fetchRatesViaIRSFeed() {
  try {
    const res = await fetch('https://www.irs.gov/newsroom/news-releases-for-current-month', {
      timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ReceiptInvoiceApp/3.0)' }
    });
    const html = await res.text();
    const m = html.match(/(\d{2,3}(?:\.\d)?)\s*cents?\s*per\s*mile.*?business/i);
    if (m) {
      const rate = parseFloat(m[1]) / 100;
      if (rate > 0.3 && rate < 1.5) {
        const dateMatch = html.match(/effective\s+(\w+ \d+,?\s*\d{4})/i);
        const latest = HISTORICAL_RATES[HISTORICAL_RATES.length - 1];
        return { business: rate, medical: latest.medical, moving: latest.moving, charity: latest.charity,
          effectiveDate: dateMatch ? dateMatch[1] : latest.effectiveDate,
          source: 'IRS newsroom page', verified: true };
      }
    }
  } catch (e) { console.warn('[Mileage] IRS newsroom fetch failed:', e.message); }
  return null;
}

async function fetchRatesViaClaude(apiKey) {
  try {
    const client = new Anthropic({ apiKey });
    const msg = await client.messages.create({
      model: 'claude-opus-4-5', max_tokens: 400,
      messages: [{ role: 'user', content:
        `What is the current IRS standard mileage rate for business use as of today? Return ONLY JSON:
{"business": 0.76, "medical": 0.235, "moving": 0.235, "charity": 0.14, "effectiveDate": "2026-07-01", "source": "IRS Announcement XXXX"}
Decimal form (0.76 not 76).` }]
    });
    const text = msg.content.map(b => b.text || '').join('');
    const json = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
    if (json.business > 0) return { ...json, verified: false };
  } catch (e) { console.warn('[Mileage] Claude fetch failed:', e.message); }
  return null;
}

/**
 * Refresh live data: try verified IRS sources first. If one succeeds and
 * reveals a genuinely new period, add it as CONFIRMED automatically (it came
 * from an official source). Only if verified sources fail do we ask Claude —
 * and any new rate it finds is stored as PENDING, requiring human sign-off.
 */
let lastRefreshAt = null;
let lastRefreshOutcome = 'never-run';

async function refreshLiveData(apiKey) {
  console.log('[Mileage] Refreshing live rate data (verified sources first)...');
  let result = await fetchRatesViaRSS();
  if (!result) result = await fetchRatesViaIRSFeed();

  if (result) {
    const added = maybeAddConfirmed(result);
    lastRefreshOutcome = added ? 'new-confirmed-rate' : 'verified-source-ok-no-change';
  } else if (apiKey) {
    const aiResult = await fetchRatesViaClaude(apiKey);
    if (aiResult) {
      const added = maybeAddPending(aiResult);
      lastRefreshOutcome = added ? 'new-pending-rate-needs-confirmation' : 'ai-source-ok-no-change';
    } else {
      lastRefreshOutcome = 'all-sources-failed';
    }
  } else {
    lastRefreshOutcome = 'verified-failed-no-api-key-fallback';
  }

  lastRefreshAt = new Date().toISOString();
  console.log(`[Mileage] Refresh outcome: ${lastRefreshOutcome}`);
  return getCurrentRates();
}

function maybeAddConfirmed(result) {
  const table = buildEffectiveTable();
  if (table.some(p => p.effectiveDate === result.effectiveDate)) return false;
  db.addConfirmedAddition({
    effectiveDate: result.effectiveDate, endDate: null,
    business: result.business, medical: result.medical, moving: result.moving, charity: result.charity,
    source: result.source, confirmedFrom: 'irs-verified-auto',
  });
  console.log(`[Mileage] ✓ New CONFIRMED period from verified IRS source: ${result.effectiveDate} @ ${result.business * 100}¢`);
  return true;
}

function maybeAddPending(result) {
  const table = buildEffectiveTable();
  const pending = db.getPendingRates();
  const alreadyKnown = table.some(p => p.effectiveDate === result.effectiveDate) ||
                        pending.some(p => p.effectiveDate === result.effectiveDate);
  if (alreadyKnown) return false;
  db.addPendingRate({
    effectiveDate: result.effectiveDate, business: result.business, medical: result.medical,
    moving: result.moving, charity: result.charity, source: result.source,
  });
  console.warn(`[Mileage] ⚠ New UNCONFIRMED rate detected via AI — needs human review: ${result.effectiveDate} @ ${result.business * 100}¢`);
  return true;
}

function scheduleDailyRefresh(apiKey) {
  const scheduleNext = () => {
    const now = new Date();
    const next = new Date(now);
    next.setDate(next.getDate() + 1);
    next.setHours(6, 0, 0, 0);
    setTimeout(async () => { await refreshLiveData(apiKey); scheduleNext(); }, next - now);
    console.log(`[Mileage] Next refresh in ${Math.round((next - now) / 3600000)}h`);
  };
  scheduleNext();
}

function getRefreshStatus() {
  return { lastRefreshAt, lastRefreshOutcome };
}

function getAllRatePeriods() {
  return buildEffectiveTable();
}

module.exports = {
  getRateForDate, getCurrentRates, refreshLiveData, scheduleDailyRefresh,
  getAllRatePeriods, getRefreshStatus,
};
