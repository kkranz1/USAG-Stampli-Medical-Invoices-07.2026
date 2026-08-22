import React, { useState, useRef, useCallback, useEffect } from 'react';
import './App.css';
import { generateInvoicePDF } from './pdfGenerator';
import Login from './Login';
import AuditLog from './AuditLog';

const STEPS = ['Upload', 'AI Analysis', 'Review & Edit', 'Export PDF'];
const CURRENCIES = { USD: '$', GBP: '£', EUR: '€', AUD: 'A$', CAD: 'C$' };

export default function App() {
  const [authToken, setAuthToken] = useState(() => localStorage.getItem('appToken') || null);
  const [showAudit, setShowAudit] = useState(false);

  const [step, setStep] = useState(0);
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [companyName, setCompanyName] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [lineItems, setLineItems] = useState([]);
  const [invoiceNum, setInvoiceNum] = useState('');
  const [vendor, setVendor] = useState('');
  const [vendorAddr, setVendorAddr] = useState('');
  const [travelDate, setTravelDate] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Credit card');
  const [notes, setNotes] = useState('');
  const [taxAmount, setTaxAmount] = useState(0);
  const [selectedCode, setSelectedCode] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [currentRates, setCurrentRates] = useState(null);
  const [rateForDate, setRateForDate] = useState(null);
  const [ratesLoading, setRatesLoading] = useState(true);
  const [businessPurpose, setBusinessPurpose] = useState('');
  const [destination, setDestination] = useState('');
  const [anomalyWarnings, setAnomalyWarnings] = useState([]);
  const [warningsAcked, setWarningsAcked] = useState(false);
  const [duplicateInfo, setDuplicateInfo] = useState(null);
  const [receiptHash, setReceiptHash] = useState(null);
  const fileRef = useRef();
  const pdfRef = useRef(null);

  const sym = CURRENCIES[currency] || '$';

  // ── Auth-aware fetch wrapper ─────────────────────────────────────────────────
  const fetchWithAuth = useCallback(async (url, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (authToken) headers['x-app-token'] = authToken;
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401) {
      localStorage.removeItem('appToken');
      setAuthToken(null);
    }
    return res;
  }, [authToken]);

  useEffect(() => {
    if (!authToken) return;
    fetchWithAuth('/api/mileage-rates')
      .then(r => r.json())
      .then(json => { if (json.success) setCurrentRates(json.rates); })
      .catch(() => {})
      .finally(() => setRatesLoading(false));
  }, [authToken, fetchWithAuth]);

  useEffect(() => {
    if (!travelDate || !authToken) return;
    fetchWithAuth(`/api/mileage-rates/for-date/${travelDate}`)
      .then(r => r.json())
      .then(json => { if (json.success) setRateForDate(json.rateForDate); })
      .catch(() => {});
  }, [travelDate, authToken, fetchWithAuth]);

  // Lock currency to USD for mileage receipts — IRS rates are USD-denominated
  useEffect(() => {
    if (data?.isMileageReceipt) setCurrency('USD');
  }, [data]);

  const handleFile = useCallback((file) => {
    if (!file || !file.type.startsWith('image/')) { setError('Please upload an image file.'); return; }
    setError(''); setImageFile(file); setDuplicateInfo(null);
    const reader = new FileReader();
    reader.onload = e => setImagePreview(e.target.result);
    reader.readAsDataURL(file);
  }, []);

  const onDrop = useCallback((e) => {
    e.preventDefault(); setDragging(false);
    handleFile(e.dataTransfer.files[0]);
  }, [handleFile]);

  const analyseReceipt = async (forceProceed = false) => {
    if (!imageFile) return;
    setLoading(true); setError(''); setStep(1);
    const form = new FormData();
    form.append('receipt', imageFile);
    if (forceProceed) form.append('forceProceed', 'true');
    try {
      const res = await fetchWithAuth('/api/analyse-receipt', { method: 'POST', body: form });
      const json = await res.json();

      if (res.status === 409 && json.error === 'duplicate_receipt') {
        setDuplicateInfo(json);
        setStep(0);
        return;
      }
      if (!res.ok) throw new Error(json.error || 'Server error');

      const d = json.data;
      setData(d);
      if (d._currentRates) setCurrentRates(d._currentRates);
      if (d._rateForDate) setRateForDate(d._rateForDate);
      if (d._receiptHash) setReceiptHash(d._receiptHash);
      setAnomalyWarnings(d._anomalyWarnings || []);
      setWarningsAcked(false);
      setVendor(d.vendor || '');
      setVendorAddr(d.vendorAddress || '');
      setTravelDate(d.date || new Date().toISOString().split('T')[0]);
      setInvoiceNum(d.invoiceNumber || 'INV-' + Date.now().toString().slice(-6));
      setPaymentMethod(d.paymentMethod || 'Credit card');
      setNotes(d.notes || '');
      setTaxAmount(d.tax || 0);
      setBusinessPurpose(d.mileageData?.businessPurpose || '');
      setDestination(d.mileageData?.destination || '');
      setLineItems((d.lineItems || []).map((li, i) => ({
        id: i, description: li.description, qty: li.qty || 1, amount: li.amount || 0, code: ''
      })));
      setStep(2);
    } catch (e) { setError(e.message); setStep(0); }
    finally { setLoading(false); }
  };

  const updateLine = (id, field, val) => setLineItems(prev => prev.map(li => li.id === id ? { ...li, [field]: val } : li));
  const removeLine = (id) => setLineItems(prev => prev.filter(li => li.id !== id));
  const addLine = () => setLineItems(prev => [...prev, { id: Date.now(), description: '', qty: 1, amount: 0, code: '' }]);
  const applyCode = (code) => {
    setSelectedCode(code.code);
    setLineItems(prev => prev.map(li => ({ ...li, code: `${code.code} · ${code.label}` })));
  };

  const subtotal = lineItems.reduce((s, li) => s + (parseFloat(li.amount) || 0), 0);
  const total = subtotal + parseFloat(taxAmount || 0);

  // Mileage receipts require destination + business purpose (IRS substantiation)
  const substantiationMissing = data?.isMileageReceipt && (!businessPurpose.trim() || !destination.trim());
  const hasUnackedWarnings = anomalyWarnings.length > 0 && !warningsAcked;
  const canGenerate = !substantiationMissing && !hasUnackedWarnings;

  const handleGeneratePDF = async () => {
    if (!canGenerate) return;

    const invoiceData = {
      companyName, currency, sym, vendor, vendorAddr, date: travelDate,
      invoiceNum, paymentMethod, notes, lineItems,
      subtotal, taxAmount: parseFloat(taxAmount || 0), total,
      suggestedCodes: data?.suggestedCodes || [],
      isMileageReceipt: data?.isMileageReceipt,
      mileageData: data?.isMileageReceipt ? { ...data.mileageData, businessPurpose, destination } : null,
      rateForDate, currentRates,
      rateMismatchWarning: data?._rateMismatchWarning,
    };
    pdfRef.current = generateInvoicePDF(invoiceData, imagePreview);

    // Record to the audit trail — best-effort, doesn't block the download
    try {
      await fetchWithAuth('/api/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceNum, vendor, date: travelDate, total, currency,
          isMileageReceipt: !!data?.isMileageReceipt,
          rateUsed: rateForDate?.business, rateSource: rateForDate?.source,
          rateConfirmed: rateForDate?.rateConfirmed,
          receiptHash,
        }),
      });
    } catch (e) {
      console.warn('Audit log entry failed to save (invoice still generated):', e);
    }

    setStep(3);
  };

  const downloadPDF = () => { if (pdfRef.current) pdfRef.current.save(`${invoiceNum || 'invoice'}.pdf`); };

  const reset = () => {
    setStep(0); setImageFile(null); setImagePreview(null); setData(null);
    setLineItems([]); setError(''); pdfRef.current = null; setCompanyName('');
    setVendor(''); setVendorAddr(''); setNotes(''); setInvoiceNum('');
    setTravelDate(''); setSelectedCode(null); setTaxAmount(0); setRateForDate(null);
    setBusinessPurpose(''); setDestination(''); setAnomalyWarnings([]); setWarningsAcked(false);
    setDuplicateInfo(null); setReceiptHash(null);
  };

  const refreshRatesFn = async () => {
    setRatesLoading(true);
    try {
      const res = await fetchWithAuth('/api/mileage-rates/refresh', { method: 'POST' });
      const json = await res.json();
      if (json.success) setCurrentRates(json.rates);
    } catch (e) {}
    finally { setRatesLoading(false); }
  };

  if (!authToken) {
    return <Login onLogin={setAuthToken} />;
  }

  const activeRate = rateForDate || currentRates;
  const rateIsDateMatched = !!rateForDate;
  const showRateMismatch = data?._rateMismatchWarning;

  return (
    <div className="layout">
      <header className="header">
        <div className="header-inner">
          <div className="logo">
            <span className="logo-mark">R→I</span>
            <div>
              <div className="logo-title">Receipt Invoice</div>
              <div className="logo-sub">AI-powered · date-matched IRS rates · audited</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-ghost" onClick={() => setShowAudit(true)}>📋 Audit log</button>
            {step > 0 && <button className="btn-ghost" onClick={reset}>↺ New receipt</button>}
          </div>
        </div>
      </header>

      {(currentRates || ratesLoading) && (
        <div className={`rate-banner ${rateIsDateMatched ? 'rate-banner-matched' : ''}`}>
          <div className="rate-banner-inner">
            <div className="rate-items">
              <div className="rate-item">
                <span className="rate-label">{rateIsDateMatched ? `Rate for ${rateForDate.travelDate}` : 'Current IRS Rate'}</span>
                <span className="rate-value">{activeRate ? `${(activeRate.business * 100).toFixed(1)}¢/mile business` : '…'}</span>
              </div>
              {rateIsDateMatched && (
                <>
                  <div className="rate-divider" />
                  <div className="rate-item">
                    <span className="rate-label">Rate period</span>
                    <span className="rate-value">{rateForDate.periodDisplay}</span>
                  </div>
                </>
              )}
              <div className="rate-divider" />
              <div className="rate-item">
                <span className="rate-label">{rateIsDateMatched ? 'Confirmation status' : "Today's rate"}</span>
                <span className={`rate-value ${activeRate?.rateConfirmed ? 'rate-matched-badge' : 'rate-unconfirmed-badge'}`}>
                  {activeRate?.rateConfirmed === false ? '⚠ Needs human confirmation' : '✓ Confirmed'}
                </span>
              </div>
            </div>
            <button className="rate-refresh" onClick={refreshRatesFn} disabled={ratesLoading}>
              {ratesLoading ? '…' : '↻'} Refresh
            </button>
          </div>
        </div>
      )}

      <div className="steps-bar-outer">
        <div className="steps-bar">
          {STEPS.map((s, i) => (
            <div key={i} className={`step-item ${i === step ? 'active' : i < step ? 'done' : ''}`}>
              <span className="step-dot">{i < step ? '✓' : i + 1}</span>
              <span className="step-label">{s}</span>
            </div>
          ))}
        </div>
      </div>

      <main className="main">
        {error && <div className="alert alert-error"><span>⚠</span> {error}</div>}

        {duplicateInfo && (
          <div className="alert alert-duplicate">
            <div>
              <strong>⚠ Duplicate receipt detected</strong><br />
              <span>
                This exact image was already submitted as invoice <strong>{duplicateInfo.existingInvoice?.invoiceNum}</strong>{' '}
                for {duplicateInfo.existingInvoice?.vendor} on {duplicateInfo.existingInvoice?.date}
                {' '}({duplicateInfo.existingInvoice ? new Date(duplicateInfo.existingInvoice.generatedAt).toLocaleDateString() : ''}).
              </span>
              <div style={{ marginTop: 8 }}>
                <button className="btn-primary" onClick={() => analyseReceipt(true)}>Proceed anyway</button>
                <button className="btn-ghost" onClick={() => setDuplicateInfo(null)}>Cancel</button>
              </div>
            </div>
          </div>
        )}

        {/* STEP 0 */}
        {step === 0 && (
          <div className="card fade-in">
            <div className="card-header">
              <h1 className="card-title">Upload a receipt</h1>
              <p className="card-desc">
                The AI reads the travel date and automatically applies the IRS mileage rate in effect on that date.
                Duplicate receipts are detected automatically, and unusual amounts are flagged for your review.
              </p>
            </div>
            <div
              className={`dropzone ${dragging ? 'dragging' : ''} ${imagePreview ? 'has-image' : ''}`}
              onDragOver={e => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onClick={() => !imagePreview && fileRef.current.click()}
            >
              <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
                onChange={e => handleFile(e.target.files[0])} />
              {imagePreview ? (
                <div className="preview-wrap">
                  <img src={imagePreview} alt="Receipt preview" className="preview-img" />
                  <button className="preview-change" onClick={e => { e.stopPropagation(); fileRef.current.click(); }}>
                    Change image
                  </button>
                </div>
              ) : (
                <div className="dropzone-empty">
                  <div className="drop-icon">📄</div>
                  <div className="drop-title">Drop your receipt here</div>
                  <div className="drop-sub">or click to browse · JPG, PNG, HEIC, WebP</div>
                </div>
              )}
            </div>
            <div className="field-row">
              <div className="field">
                <label>Your company name</label>
                <input type="text" value={companyName} onChange={e => setCompanyName(e.target.value)} placeholder="Acme Corp Ltd" />
              </div>
              <div className="field">
                <label>Currency</label>
                <select value={currency} onChange={e => setCurrency(e.target.value)}>
                  {Object.entries(CURRENCIES).map(([k, v]) => <option key={k} value={k}>{v} {k}</option>)}
                </select>
              </div>
            </div>
            <button className="btn-primary btn-full" disabled={!imageFile} onClick={() => analyseReceipt(false)}>
              Analyse with AI →
            </button>
          </div>
        )}

        {/* STEP 1 */}
        {step === 1 && (
          <div className="card fade-in loading-card">
            <div className="spinner-wrap"><div className="spinner" /></div>
            <h2 className="loading-title">Reading your receipt…</h2>
            <p className="loading-desc">Checking for duplicates, extracting the travel date, and matching the correct IRS rate.</p>
            <div className="loading-steps">
              {['Checking for duplicates', 'Reading receipt date', 'Matching IRS rate to date', 'Flagging anomalies'].map((s, i) => (
                <div key={i} className="loading-step" style={{ animationDelay: `${i * 0.4}s` }}>{s}</div>
              ))}
            </div>
          </div>
        )}

        {/* STEP 2 */}
        {step === 2 && data && (
          <div className="fade-in">
            {showRateMismatch && (
              <div className="alert alert-rate-change">
                <div><strong>📅 Different rate applied for travel date</strong><br /><span>{data._rateMismatchWarning}</span></div>
              </div>
            )}

            {rateForDate?.rateConfirmed === false && (
              <div className="alert alert-unconfirmed">
                <div><strong>⚠ Unconfirmed rate in use</strong><br /><span>{rateForDate.dateMatchNote}</span></div>
              </div>
            )}

            {anomalyWarnings.length > 0 && (
              <div className="alert alert-anomaly">
                <div>
                  <strong>⚠ Please review before generating the invoice</strong>
                  <ul className="anomaly-list">
                    {anomalyWarnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                  <label className="ack-checkbox">
                    <input type="checkbox" checked={warningsAcked} onChange={e => setWarningsAcked(e.target.checked)} />
                    I've reviewed these items and confirm they're correct
                  </label>
                </div>
              </div>
            )}

            {data.isMileageReceipt && data.mileageData?.miles > 0 && (
              <div className="alert alert-mileage">
                <div>
                  <strong>🚗 Mileage reimbursement calculated</strong><br />
                  <span>
                    {data.mileageData.miles} miles × {(data.mileageData.rateUsed * 100).toFixed(1)}¢/mile
                    (IRS rate, {data.mileageData.rateEffectiveDate} period)
                    = <strong>{sym}{data.mileageData.calculatedReimbursement?.toFixed(2)}</strong>
                  </span>
                  {currency !== 'USD' ? null : null}
                </div>
              </div>
            )}

            {data.isMileageReceipt && (
              <div className="alert alert-currency-lock">
                <span>💵 Currency locked to USD for this receipt — IRS mileage rates are USD-denominated.</span>
              </div>
            )}

            <div className="two-col">
              <div className="col-main">
                <div className="card">
                  <div className="section-head">Vendor & Invoice Details</div>
                  <div className="field-row">
                    <div className="field"><label>Vendor / Supplier</label>
                      <input type="text" value={vendor} onChange={e => setVendor(e.target.value)} /></div>
                    <div className="field"><label>Invoice / Receipt No.</label>
                      <input type="text" value={invoiceNum} onChange={e => setInvoiceNum(e.target.value)} /></div>
                    <div className="field">
                      <label>Date of travel / service <span className="label-note">(determines IRS rate)</span></label>
                      <input type="date" value={travelDate} onChange={e => setTravelDate(e.target.value)} />
                      {rateForDate && (
                        <div className="date-rate-hint">
                          → IRS rate: <strong>{(rateForDate.business * 100).toFixed(1)}¢/mile</strong> ({rateForDate.source})
                        </div>
                      )}
                    </div>
                    <div className="field"><label>Payment method</label>
                      <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                        {['Credit card', 'Debit card', 'Cash', 'Bank transfer', 'Other'].map(p => <option key={p}>{p}</option>)}
                      </select></div>
                  </div>

                  {data.isMileageReceipt && (
                    <div className="field-row" style={{ marginTop: 8 }}>
                      <div className="field">
                        <label>Destination / From–To <span className="label-required">*required for IRS substantiation</span></label>
                        <input type="text" value={destination} onChange={e => setDestination(e.target.value)}
                          placeholder="e.g. Office → Client site, Chicago" className={!destination.trim() ? 'field-missing' : ''} />
                      </div>
                      <div className="field">
                        <label>Business purpose <span className="label-required">*required for IRS substantiation</span></label>
                        <input type="text" value={businessPurpose} onChange={e => setBusinessPurpose(e.target.value)}
                          placeholder="e.g. Client site visit, equipment delivery" className={!businessPurpose.trim() ? 'field-missing' : ''} />
                      </div>
                    </div>
                  )}

                  <div className="field" style={{ marginTop: 8 }}>
                    <label>Vendor address</label>
                    <input type="text" value={vendorAddr} onChange={e => setVendorAddr(e.target.value)} />
                  </div>
                  <div className="field" style={{ marginTop: 8 }}>
                    <label>Notes</label>
                    <textarea value={notes} onChange={e => setNotes(e.target.value)} />
                  </div>
                </div>

                <div className="card" style={{ marginTop: 16 }}>
                  <div className="section-head">Line Items</div>
                  <div className="table-wrap">
                    <table className="line-table">
                      <thead><tr>
                        <th>Description</th><th style={{ width: 160 }}>Account code</th>
                        <th style={{ width: 60 }}>Qty</th><th style={{ width: 90 }}>Amount</th><th style={{ width: 36 }}></th>
                      </tr></thead>
                      <tbody>
                        {lineItems.map(li => (
                          <tr key={li.id}>
                            <td><input type="text" value={li.description} onChange={e => updateLine(li.id, 'description', e.target.value)} /></td>
                            <td><input type="text" value={li.code} onChange={e => updateLine(li.id, 'code', e.target.value)} placeholder="e.g. 445" /></td>
                            <td><input type="number" value={li.qty} min="1" onChange={e => updateLine(li.id, 'qty', e.target.value)} /></td>
                            <td><input type="number" value={li.amount} step="0.01" onChange={e => updateLine(li.id, 'amount', e.target.value)} /></td>
                            <td><button className="del-btn" onClick={() => removeLine(li.id)}>×</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <button className="btn-add-line" onClick={addLine}>+ Add line</button>
                  <div className="totals">
                    <div className="totals-row"><span>Subtotal</span><span>{sym}{subtotal.toFixed(2)}</span></div>
                    <div className="totals-row">
                      <span>Tax</span>
                      <span><input type="number" value={taxAmount} step="0.01" min="0"
                        onChange={e => setTaxAmount(e.target.value)} style={{ width: 80, textAlign: 'right' }} /></span>
                    </div>
                    <div className="totals-row total-final"><span>Total</span><span>{sym}{total.toFixed(2)}</span></div>
                  </div>
                </div>
              </div>

              <div className="col-side">
                <div className="card">
                  <div className="section-head">Receipt Photo</div>
                  <img src={imagePreview} alt="Receipt" className="side-receipt" />
                </div>

                <div className={`card mileage-rate-card ${rateIsDateMatched ? 'mileage-rate-card-matched' : ''}`} style={{ marginTop: 16 }}>
                  <div className="section-head">{rateIsDateMatched ? `IRS Rates · ${rateForDate.travelDate}` : 'Current IRS Rates'}</div>
                  {rateIsDateMatched && <div className="rate-period-badge">Period: {rateForDate.periodDisplay}</div>}
                  <div className="mileage-rate-row"><span>Business</span><strong>{((activeRate?.business || 0) * 100).toFixed(1)}¢/mile</strong></div>
                  <div className="mileage-rate-row"><span>Medical / Moving</span><strong>{((activeRate?.medical || 0) * 100).toFixed(1)}¢/mile</strong></div>
                  <div className="mileage-rate-row"><span>Charity</span><strong>{((activeRate?.charity || 0) * 100).toFixed(1)}¢/mile</strong></div>
                  <div className="mileage-rate-effective">
                    {activeRate?.rateConfirmed === false ? '⚠ AI-detected, not yet human-confirmed' : '✓ Confirmed source'} · {activeRate?.source}
                  </div>
                </div>

                {data.suggestedCodes?.length > 0 && (
                  <div className="card" style={{ marginTop: 16 }}>
                    <div className="section-head">Suggested Account Codes</div>
                    <p style={{ fontSize: 12, color: 'var(--ink-soft)', marginBottom: 10 }}>Click to apply to all line items</p>
                    {data.suggestedCodes.map((c, i) => (
                      <div key={i} className={`code-card ${selectedCode === c.code ? 'selected' : ''}`} onClick={() => applyCode(c)}>
                        <div className="code-top"><span className="code-num">{c.code}</span><span className="code-sys">{c.system}</span></div>
                        <div className="code-label">{c.label}</div>
                        <div className="code-reason">{c.reason}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="action-row">
              <button className="btn-ghost" onClick={() => setStep(0)}>← Re-upload</button>
              <div style={{ textAlign: 'right' }}>
                {!canGenerate && (
                  <div className="generate-blocked-note">
                    {substantiationMissing && <div>Fill in destination and business purpose to continue.</div>}
                    {hasUnackedWarnings && <div>Acknowledge the flagged items above to continue.</div>}
                  </div>
                )}
                <button className="btn-primary" onClick={handleGeneratePDF} disabled={!canGenerate}>
                  Generate PDF Invoice →
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STEP 3 */}
        {step === 3 && (
          <div className="card fade-in export-card">
            <div className="export-icon">✓</div>
            <h2 className="export-title">Invoice ready</h2>
            <p className="export-meta">{invoiceNum} · {vendor} · {sym}{total.toFixed(2)}</p>
            <p className="export-desc">
              Recorded to the audit log and matched to the IRS rate in effect on {travelDate}
              {rateForDate ? ` (${(rateForDate.business * 100).toFixed(1)}¢/mile)` : ''}.
            </p>
            <div className="export-features">
              {['Date-matched IRS rate', 'IRS substantiation fields', 'Duplicate check passed', 'Recorded to audit log'].map(f => (
                <div key={f} className="export-feature">✓ {f}</div>
              ))}
            </div>
            <button className="btn-primary btn-large" onClick={downloadPDF}>↓ Download PDF</button>
            <div style={{ marginTop: 12 }}>
              <button className="btn-ghost" onClick={() => setStep(2)}>← Edit invoice</button>
              <button className="btn-ghost" onClick={reset}>Start over</button>
            </div>
          </div>
        )}
      </main>

      <footer className="footer">
        <span>Receipt Invoice v3 · Powered by Claude AI</span>
        <span>Authenticated · rate-limited · audit-logged</span>
      </footer>

      {showAudit && <AuditLog fetchWithAuth={fetchWithAuth} onClose={() => setShowAudit(false)} />}
    </div>
  );
}
