import { jsPDF } from 'jspdf';

export function generateInvoicePDF(data, imageDataUrl) {
  const {
    companyName, sym, vendor, vendorAddr, date,
    invoiceNum, paymentMethod, notes, lineItems,
    subtotal, taxAmount, total, suggestedCodes, currency,
    isMileageReceipt, mileageData, rateForDate, currentRates, rateMismatchWarning,
  } = data;

  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 16;
  const ink = [15,14,13], inkMid = [80,75,70], inkFaint = [160,155,148];
  const blue = [26,95,168], blueBg = [232,240,251];
  const green = [45,106,79], greenBg = [232,245,237];
  const paperWarm = [243,241,237], paperBorder = [220,215,208];
  const amberBg = [254,243,226], amberFg = [146,88,10];

  let y = 0;

  doc.setFillColor(...ink); doc.rect(0, 0, W, 38, 'F');
  doc.setFont('helvetica','bold'); doc.setFontSize(22); doc.setTextColor(255,255,255);
  doc.text('INVOICE', M, 16);
  doc.setFont('helvetica','normal'); doc.setFontSize(10); doc.setTextColor(200,195,190);
  doc.text(companyName || 'My Company', M, 24);
  doc.text('AI-Powered · Date-Matched IRS Rates · Audit-Logged', M, 30);
  doc.setTextColor(255,255,255); doc.setFont('helvetica','bold'); doc.setFontSize(10);
  doc.text(invoiceNum || 'INV-001', W-M, 14, { align: 'right' });
  doc.setFont('helvetica','normal'); doc.setTextColor(200,195,190);
  doc.text('Travel date: ' + (date || '—'), W-M, 21, { align: 'right' });
  doc.text('Payment: ' + (paymentMethod || '—'), W-M, 28, { align: 'right' });
  doc.text('Currency: ' + (currency || 'USD'), W-M, 35, { align: 'right' });

  y = 50;

  doc.setFillColor(...paperWarm); doc.rect(M, y, (W-M*2)/2-4, 26, 'F');
  doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...inkFaint);
  doc.text('VENDOR / SUPPLIER', M+4, y+7);
  doc.setFont('helvetica','bold'); doc.setFontSize(11); doc.setTextColor(...ink);
  doc.text(vendor || '—', M+4, y+15);
  if (vendorAddr) {
    doc.setFont('helvetica','normal'); doc.setFontSize(9); doc.setTextColor(...inkMid);
    doc.text(doc.splitTextToSize(vendorAddr, 75)[0], M+4, y+21);
  }
  y += 36;

  if (rateMismatchWarning) {
    doc.setFillColor(...amberBg); doc.rect(M, y, W-M*2, 14, 'F');
    doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...amberFg);
    doc.text('RATE NOTE', M+4, y+6);
    doc.setFont('helvetica','normal'); doc.setFontSize(8);
    doc.text(doc.splitTextToSize(rateMismatchWarning, W-M*2-8)[0], M+4, y+11);
    y += 20;
  }

  const appliedRate = rateForDate || currentRates;
  if (appliedRate) {
    const unconfirmed = appliedRate.rateConfirmed === false;
    doc.setFillColor(...(unconfirmed ? amberBg : greenBg));
    doc.rect(M, y, W-M*2, 22, 'F');
    doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...inkFaint);
    doc.text('IRS MILEAGE RATE APPLIED' + (unconfirmed ? ' — ⚠ UNCONFIRMED, VERIFY BEFORE FILING' : ' — CONFIRMED'), M+4, y+7);
    doc.setFont('helvetica','bold'); doc.setFontSize(10); doc.setTextColor(...(unconfirmed ? amberFg : green));
    doc.text(`Business: ${(appliedRate.business*100).toFixed(1)}¢/mile`, M+4, y+14);
    doc.text(`Medical/Moving: ${(appliedRate.medical*100).toFixed(1)}¢/mile`, M+70, y+14);
    doc.text(`Charity: ${(appliedRate.charity*100).toFixed(1)}¢/mile`, M+145, y+14);
    doc.setFont('helvetica','normal'); doc.setFontSize(8); doc.setTextColor(...inkFaint);
    const rateLine = rateForDate
      ? `Matched to travel date ${date || '—'} · Period: ${rateForDate.periodDisplay} · ${rateForDate.source}`
      : `Current rate · ${appliedRate.source}`;
    doc.text(rateLine, M+4, y+19);
    y += 28;
  }

  doc.setDrawColor(...paperBorder); doc.setLineWidth(0.3); doc.line(M, y, W-M, y); y += 8;

  if (isMileageReceipt && mileageData?.miles > 0) {
    const boxH = (mileageData.destination || mileageData.businessPurpose) ? 26 : 14;
    doc.setFillColor(...blueBg); doc.rect(M, y, W-M*2, boxH, 'F');
    doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...blue);
    doc.text('MILEAGE REIMBURSEMENT — IRS SUBSTANTIATION', M+4, y+6);
    doc.setFont('helvetica','normal'); doc.setFontSize(9); doc.setTextColor(...inkMid);
    doc.text(`${mileageData.miles} miles × ${(mileageData.rateUsed*100).toFixed(1)}¢/mile = ${sym}${(mileageData.calculatedReimbursement||0).toFixed(2)}`, M+4, y+11);
    if (mileageData.destination || mileageData.businessPurpose) {
      doc.text(`Destination: ${mileageData.destination || '—'}`, M+4, y+17);
      doc.text(`Business purpose: ${mileageData.businessPurpose || '—'}`, M+4, y+23);
    }
    y += boxH + 6;
  }

  doc.setFillColor(...blueBg); doc.rect(M, y, W-M*2, 9, 'F');
  doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...blue);
  doc.text('DESCRIPTION', M+3, y+6); doc.text('ACCOUNT CODE', M+90, y+6);
  doc.text('QTY', M+140, y+6); doc.text('AMOUNT', W-M-3, y+6, { align: 'right' });
  y += 12;

  lineItems.forEach((li, i) => {
    if (y > 245) { doc.addPage(); y = 20; }
    if (i % 2 === 0) { doc.setFillColor(249,248,246); doc.rect(M, y-3, W-M*2, 9, 'F'); }
    doc.setFont('helvetica','normal'); doc.setFontSize(10); doc.setTextColor(...ink);
    doc.text((li.description || '—').substring(0,42), M+3, y+3);
    doc.setTextColor(...inkMid); doc.setFontSize(9);
    doc.text((li.code || '—').substring(0,24), M+90, y+3);
    doc.text(String(li.qty || 1), M+143, y+3);
    doc.setTextColor(...ink); doc.setFont('helvetica','bold'); doc.setFontSize(10);
    doc.text(sym + parseFloat(li.amount||0).toFixed(2), W-M-3, y+3, { align: 'right' });
    doc.setFont('helvetica','normal');
    y += 9;
  });

  y += 4; doc.setDrawColor(...paperBorder); doc.line(M, y, W-M, y); y += 8;

  const tx = W-M;
  doc.setFontSize(10); doc.setTextColor(...inkMid); doc.setFont('helvetica','normal');
  doc.text('Subtotal', tx-48, y); doc.text(sym+subtotal.toFixed(2), tx, y, { align: 'right' }); y += 7;
  doc.text('Tax / VAT', tx-48, y); doc.text(sym+parseFloat(taxAmount||0).toFixed(2), tx, y, { align: 'right' }); y += 8;
  doc.setFillColor(...ink); doc.rect(tx-60, y-3, 62, 10, 'F');
  doc.setFont('helvetica','bold'); doc.setFontSize(12); doc.setTextColor(255,255,255);
  doc.text('Total', tx-57, y+4); doc.text(sym+total.toFixed(2), tx-3, y+4, { align: 'right' });
  y += 16;

  if (notes) {
    doc.setFont('helvetica','italic'); doc.setFontSize(9); doc.setTextColor(...inkFaint);
    doc.text(doc.splitTextToSize('Notes: ' + notes, W-M*2), M, y); y += 10;
  }

  if (suggestedCodes?.length) {
    y += 4;
    doc.setFillColor(...paperWarm); doc.rect(M, y, W-M*2, 10+suggestedCodes.length*12, 'F');
    doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...inkFaint);
    doc.text('SUGGESTED ACCOUNT CODES', M+4, y+7); y += 12;
    suggestedCodes.forEach(c => {
      doc.setFont('helvetica','bold'); doc.setFontSize(10); doc.setTextColor(...blue);
      doc.text(c.code, M+4, y);
      doc.setFont('helvetica','normal'); doc.setTextColor(...ink);
      doc.text(c.label, M+20, y);
      doc.setFontSize(8); doc.setTextColor(...inkMid);
      doc.text('['+(c.system||'')+']', M+110, y);
      if (c.reason) {
        doc.setFontSize(8); doc.setTextColor(...inkFaint);
        doc.text(doc.splitTextToSize(c.reason, W-M*2-8)[0], M+4, y+5);
      }
      y += 12;
    });
    y += 4;
  }

  if (imageDataUrl) {
    if (y > 195) { doc.addPage(); y = 20; }
    doc.setDrawColor(...paperBorder); doc.line(M, y, W-M, y); y += 8;
    doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...inkFaint);
    doc.text('RECEIPT PHOTO EVIDENCE', M, y); y += 6;
    try {
      const ext = imageDataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      doc.addImage(imageDataUrl, ext, M, y, W-M*2, 88); y += 94;
      doc.setFont('helvetica','italic'); doc.setFontSize(8); doc.setTextColor(...inkFaint);
      doc.text('Original receipt photograph — financial evidence.', M, y);
    } catch (e) {
      doc.text('[Receipt image could not be embedded]', M, y+10);
    }
  }

  doc.setFillColor(...ink); doc.rect(0, 287, W, 10, 'F');
  doc.setFont('helvetica','normal'); doc.setFontSize(8); doc.setTextColor(150,145,140);
  doc.text('Receipt Invoice v3 · Recorded to audit log · Claude AI', M, 293);
  doc.text(invoiceNum + ' · ' + new Date().toLocaleString('en-US'), W-M, 293, { align: 'right' });

  return doc;
}
