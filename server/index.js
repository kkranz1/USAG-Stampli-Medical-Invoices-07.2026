require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const Anthropic = require('@anthropic-ai/sdk');
const { requireAuth, isAuthConfigured } = require('./auth');
const db = require('./db');
const {
  getRateForDate, getCurrentRates, refreshLiveData, scheduleDailyRefresh,
  getAllRatePeriods, getRefreshStatus,
} = require('./mileageRates');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.ANTHROPIC_API_KEY;

app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:3000' }));
app.use(express.json());

const client = new Anthropic({ apiKey: API_KEY });

if (!isAuthConfigured) {
  console.warn('[Server] Starting WITHOUT an access token configured (see auth.js warning below on first request).');
}

// ── STARTUP ───────────────────────────────────────────────────────────────────
(async () => {
  try {
    const rates = await refreshLiveData(API_KEY);
    console.log(`[Server] Current IRS rate: ${rates.business * 100}¢/mile (confirmed: ${rates.rateConfirmed})`);
    scheduleDailyRefresh(API_KEY);
  } catch (e) {
    console.error('[Server] Startup rate fetch failed:', e.message);
  }
})();

// ── RATE LIMITING ─────────────────────────────────────────────────────────────
// The AI analysis endpoint costs real money per call — protect it specifically.
const analyseLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 20,
  message: { error: 'Too many receipt analyses from this client in the last 15 minutes. Please wait and try again.' },
  standardHeaders: true, legacyHeaders: false,
});
const refreshLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 10,
  message: { error: 'Too many manual rate refresh requests. Please wait and try again.' },
  standardHeaders: true, legacyHeaders: false,
});

// ── AUTH ──────────────────────────────────────────────────────────────────────
app.post('/api/auth/login', requireAuth, (req, res) => res.json({ ok: true }));

// Everything below requires auth (health check excluded so uptime monitors work)
app.get('/api/health', async (req, res) => {
  const rates = getCurrentRates();
  res.json({ ok: true, mileageRates: rates, authConfigured: isAuthConfigured });
});

app.use('/api', requireAuth);

// ── MILEAGE RATE ROUTES ────────────────────────────────────────────────────────

app.get('/api/mileage-rates', (req, res) => {
  res.json({ success: true, rates: getCurrentRates(), refreshStatus: getRefreshStatus() });
});

app.get('/api/mileage-rates/for-date/:date', (req, res) => {
  const rateForDate = getRateForDate(req.params.date);
  res.json({ success: true, rateForDate });
});

app.get('/api/mileage-rates/history', (req, res) => {
  res.json({ success: true, periods: getAllRatePeriods() });
});

app.post('/api/mileage-rates/refresh', refreshLimiter, async (req, res) => {
  try {
    const rates = await refreshLiveData(API_KEY);
    res.json({ success: true, rates, refreshStatus: getRefreshStatus() });
  } catch (e) {
    console.error('[Refresh] Error:', e);
    res.status(500).json({ error: 'Rate refresh failed. Please try again shortly.' });
  }
});

/** List AI-detected rates awaiting human confirmation. */
app.get('/api/mileage-rates/pending', (req, res) => {
  res.json({ success: true, pending: db.getPendingRates() });
});

/** Human confirms a pending rate — promotes it to the confirmed table. */
app.post('/api/mileage-rates/confirm/:id', (req, res) => {
  const confirmedBy = req.body?.confirmedBy || req.headers['x-app-token']?.slice(0, 8) || 'unknown';
  const confirmed = db.confirmPendingRate(req.params.id, confirmedBy);
  if (!confirmed) return res.status(404).json({ error: 'Pending rate not found.' });
  res.json({ success: true, confirmed });
});

// ── DUPLICATE RECEIPT CHECK ───────────────────────────────────────────────────
app.post('/api/receipts/check-duplicate', upload.single('receipt'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
  const hash = db.hashBuffer(req.file.buffer);
  const existing = db.findInvoiceByReceiptHash(hash);
  res.json({ success: true, isDuplicate: !!existing, existingInvoice: existing, receiptHash: hash });
});

// ── ANALYSE RECEIPT ────────────────────────────────────────────────────────────
app.post('/api/analyse-receipt', analyseLimiter, upload.single('receipt'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });

  const forceProceed = req.body?.forceProceed === 'true';
  const receiptHash = db.hashBuffer(req.file.buffer);

  // Check for duplicates BEFORE spending money on the AI call
  const existingInvoice = db.findInvoiceByReceiptHash(receiptHash);
  if (existingInvoice && !forceProceed) {
    return res.status(409).json({
      error: 'duplicate_receipt',
      message: 'This exact receipt image has already been submitted.',
      existingInvoice,
      receiptHash,
    });
  }

  const mediaType = req.file.mimetype || 'image/jpeg';
  const base64Image = req.file.buffer.toString('base64');

  const prompt = `You are a senior financial assistant. Carefully analyse this receipt image.

Extract ALL visible information. Return ONLY valid JSON (no markdown, no code fences):

{
  "vendor": "Store or restaurant name",
  "vendorAddress": "Full address if visible, empty string if not",
  "date": "YYYY-MM-DD — the date on the receipt (date of travel/service/purchase)",
  "invoiceNumber": "Receipt or invoice number if visible, empty string if not",
  "paymentMethod": "Cash | Credit card | Debit card | Bank transfer | Other",
  "isMileageReceipt": false,
  "mileageData": {
    "miles": 0,
    "destination": "From/To or destination shown on the log, empty string if not visible",
    "businessPurpose": "Stated business purpose if visible on the receipt/log, empty string if not visible"
  },
  "lineItems": [
    { "description": "Item name", "qty": 1, "amount": 9.99 }
  ],
  "subtotal": 0.00,
  "tax": 0.00,
  "taxRate": "describe if visible e.g. 8.5% sales tax",
  "total": 0.00,
  "currency": "USD",
  "category": "meals | travel | mileage | office | utilities | equipment | professional | fuel | other",
  "suggestedCodes": [
    { "code": "7400", "label": "Travel & subsistence", "system": "Xero", "reason": "One sentence why" }
  ],
  "confidence": "high | medium | low",
  "notes": "Any other relevant financial notes"
}

Rules:
- date: use the receipt date (date of service/travel/purchase), not today. Format YYYY-MM-DD.
- isMileageReceipt: true if this is a mileage log, odometer record, or reimbursement for miles driven.
- mileageData.destination and businessPurpose: the IRS requires these for mileage substantiation — extract if shown, otherwise leave as empty string (the user will be asked to fill them in).
- Do NOT calculate reimbursement amounts — the server applies the correct IRS rate for the travel date.
- suggestedCodes: 2–4 codes from Xero and/or Sage 50.
  Xero: 420 Entertainment, 441 Meals, 445 Motor Expenses, 469 Subscriptions, 477 Travel, 429 General Expenses
  Sage: 7100 Rent, 7200 Electricity, 7300 Fuel/Motor, 7400 Travel, 7500 Printing, 7600 Advertising`;

  try {
    const message = await client.messages.create({
      model: 'claude-opus-4-5', max_tokens: 1500,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Image } },
        { type: 'text', text: prompt }
      ]}]
    });

    const rawText = message.content.map(b => b.text || '').join('');
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('AI response was not valid JSON');
    const data = JSON.parse(jsonMatch[0]);

    // Apply the historically-correct rate for the receipt's date
    const travelDate = data.date || null;
    const matchedRate = getRateForDate(travelDate);

    if (data.isMileageReceipt && data.mileageData?.miles > 0) {
      const miles = parseFloat(data.mileageData.miles) || 0;
      data.mileageData.rateUsed = matchedRate.business;
      data.mileageData.calculatedReimbursement = parseFloat((miles * matchedRate.business).toFixed(2));
      data.mileageData.rateEffectiveDate = matchedRate.effectiveDate;
      data.mileageData.rateSource = matchedRate.source;
      data.mileageData.rateConfirmed = matchedRate.rateConfirmed;
      data.mileageData.dateMatchNote = matchedRate.dateMatchNote;

      if (!data.lineItems || data.lineItems.length === 0) {
        data.lineItems = [{
          description: `Mileage reimbursement — ${miles} miles @ ${(matchedRate.business * 100).toFixed(1)}¢/mile (IRS rate, ${matchedRate.effectiveDate} period)`,
          qty: 1, amount: data.mileageData.calculatedReimbursement,
        }];
        data.subtotal = data.mileageData.calculatedReimbursement;
        data.total = data.mileageData.calculatedReimbursement;
      }
    }

    data._rateForDate = matchedRate;
    data._currentRates = getCurrentRates();
    data._receiptHash = receiptHash;

    if (travelDate && matchedRate.business !== data._currentRates.business) {
      data._rateMismatchWarning = `Travel date (${travelDate}) rate of ${(matchedRate.business * 100).toFixed(1)}¢/mile differs from today's rate of ${(data._currentRates.business * 100).toFixed(1)}¢/mile. Using the travel-date rate — the legally correct one for this expense.`;
    }

    // Sanity checks — flag anomalies for human review, never silently accept them
    data._anomalyWarnings = computeAnomalyWarnings(data);

    res.json({ success: true, data });
  } catch (err) {
    console.error('[Analyse] Full error:', err);
    res.status(500).json({ error: 'Receipt analysis failed. Please try again, or check the image quality.' });
  }
});

function computeAnomalyWarnings(data) {
  const warnings = [];
  if (data.isMileageReceipt && data.mileageData) {
    const miles = parseFloat(data.mileageData.miles) || 0;
    if (miles > 500) warnings.push(`Unusually high mileage for a single trip: ${miles} miles. Please verify against the source log.`);
    if (miles < 0) warnings.push(`Negative mileage value — please correct before submitting.`);
  }
  (data.lineItems || []).forEach(li => {
    const amt = parseFloat(li.amount) || 0;
    if (amt > 5000) warnings.push(`"${li.description}" has an unusually large amount (${amt.toFixed(2)}). Please verify.`);
    if (amt < 0) warnings.push(`"${li.description}" has a negative amount — please correct.`);
  });
  const computedSubtotal = (data.lineItems || []).reduce((s, li) => s + (parseFloat(li.amount) || 0), 0);
  if (data.subtotal && Math.abs(computedSubtotal - data.subtotal) > 1) {
    warnings.push(`Line items sum to ${computedSubtotal.toFixed(2)} but the AI-reported subtotal is ${parseFloat(data.subtotal).toFixed(2)} — please verify.`);
  }
  return warnings;
}

// ── INVOICE AUDIT TRAIL ────────────────────────────────────────────────────────
app.post('/api/invoices', (req, res) => {
  try {
    const record = db.recordInvoice(req.body);
    res.json({ success: true, record });
  } catch (e) {
    console.error('[Invoices] Record error:', e);
    res.status(500).json({ error: 'Could not save invoice record.' });
  }
});

app.get('/api/invoices', (req, res) => {
  res.json({ success: true, invoices: db.listInvoices() });
});

app.listen(PORT, () => console.log(`[Server] Running on http://localhost:${PORT}`));
