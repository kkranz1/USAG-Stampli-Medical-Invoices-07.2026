/**
 * Lightweight JSON-file persistence.
 *
 * No external database dependency — appropriate for a small internal tool.
 * Stores three things:
 *   - invoices: audit trail of every generated invoice (for compliance/reconciliation)
 *   - pendingRates: AI-detected rate changes awaiting human confirmation
 *   - confirmedAdditions: rate periods that have been verified (auto via official
 *     IRS feed, or manually via the /confirm endpoint) and are safe to use as
 *     the authoritative rate for real invoices
 *
 * Writes are atomic (write to temp file, then rename) to avoid corruption if
 * the process is killed mid-write.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

const EMPTY_DB = { invoices: [], pendingRates: [], confirmedAdditions: [] };

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) fs.writeFileSync(DB_PATH, JSON.stringify(EMPTY_DB, null, 2));
}

function readDb() {
  ensureDb();
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
  } catch (e) {
    console.error('[DB] Corrupt db.json, reinitialising:', e.message);
    writeDb(EMPTY_DB);
    return { ...EMPTY_DB };
  }
}

function writeDb(data) {
  ensureDb();
  const tmpPath = DB_PATH + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  fs.renameSync(tmpPath, DB_PATH);
}

// ── HASHING (for duplicate receipt detection) ────────────────────────────────
function hashBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// ── INVOICES (audit trail) ────────────────────────────────────────────────────
function recordInvoice(entry) {
  const db = readDb();
  const record = {
    id: crypto.randomUUID(),
    generatedAt: new Date().toISOString(),
    ...entry,
  };
  db.invoices.push(record);
  writeDb(db);
  return record;
}

function listInvoices() {
  return readDb().invoices;
}

function findInvoiceByReceiptHash(hash) {
  if (!hash) return null;
  const db = readDb();
  return db.invoices.find(inv => inv.receiptHash === hash) || null;
}

// ── PENDING RATES (AI-detected, unconfirmed) ──────────────────────────────────
function addPendingRate(rate) {
  const db = readDb();
  const record = { id: crypto.randomUUID(), detectedAt: new Date().toISOString(), ...rate };
  db.pendingRates.push(record);
  writeDb(db);
  return record;
}

function getPendingRates() {
  return readDb().pendingRates;
}

function removePendingRate(id) {
  const db = readDb();
  const idx = db.pendingRates.findIndex(p => p.id === id);
  if (idx === -1) return null;
  const [removed] = db.pendingRates.splice(idx, 1);
  writeDb(db);
  return removed;
}

// ── CONFIRMED RATE ADDITIONS (verified periods, persisted) ───────────────────
function addConfirmedAddition(rate) {
  const db = readDb();
  const exists = db.confirmedAdditions.some(r => r.effectiveDate === rate.effectiveDate);
  if (exists) return null;
  const record = { ...rate, confirmedAt: rate.confirmedAt || new Date().toISOString() };
  db.confirmedAdditions.push(record);
  writeDb(db);
  return record;
}

function getConfirmedAdditions() {
  return readDb().confirmedAdditions;
}

/** Promote a pending (AI-detected, unconfirmed) rate to confirmed. */
function confirmPendingRate(id, confirmedBy) {
  const removed = removePendingRate(id);
  if (!removed) return null;
  return addConfirmedAddition({
    effectiveDate: removed.effectiveDate,
    endDate: null,
    business: removed.business,
    medical: removed.medical,
    moving: removed.moving,
    charity: removed.charity,
    source: removed.source,
    confirmedFrom: 'human-confirmed-pending',
    confirmedBy: confirmedBy || 'unknown',
    confirmedAt: new Date().toISOString(),
  });
}

module.exports = {
  readDb, writeDb, hashBuffer,
  recordInvoice, listInvoices, findInvoiceByReceiptHash,
  addPendingRate, getPendingRates, removePendingRate,
  addConfirmedAddition, getConfirmedAdditions, confirmPendingRate,
};
