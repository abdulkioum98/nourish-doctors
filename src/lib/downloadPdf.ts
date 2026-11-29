// Shared PDF download for the calculator pages.
//
// window.print() does nothing inside the Android app (Capacitor WebView has
// no print dialog), so "Download PDF" / "Print / PDF" silently did nothing.
// This builds a real PDF file from the report text, then:
//  - in the app: saves it FIRST to the phone's Documents folder (Files
//    app > Documents — real local storage, so the file stays on the phone
//    and can be found later), and only after the save succeeds opens it
//    with the phone's PDF viewer ("Open with" app chooser — Drive PDF
//    Viewer, Chrome, etc.). No share sheet: the file is saved, then the
//    viewer opens it directly.
//  - in the browser: downloads it as a normal file.
//
// jsPDF's built-in fonts only cover Latin-1, so characters like ৳ or
// Bengali script are normalised to plain ASCII first (৳ -> "Tk ").
import { jsPDF } from 'jspdf';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { FileOpener } from '@capacitor-community/file-opener';
import { Capacitor } from '@capacitor/core';

function toPdfSafe(text: string): string {
  const map: Record<string, string> = {
    '৳': 'Tk ',
    '•': '-',
    '—': '-',
    '–': '-',
    '±': '+/-',
    '²': '2',
    '³': '3',
    '°': 'deg',
    '×': 'x',
    '÷': '/',
    '≈': '~',
    '’': "'",
    '‘': "'",
    '“': '"',
    '”': '"',
    '…': '...',
    '✓': 'v',
    '✔': 'v',
  };
  let out = '';
  for (const ch of text) {
    if (map[ch] !== undefined) out += map[ch];
    else if (ch.charCodeAt(0) < 128) out += ch;
    // anything else (e.g. Bengali script) cannot render in the PDF font
  }
  return out;
}

// Some report lines pack several "• item" entries on one line
// ("--- NUTRIENT REQUIREMENTS• DM ... • CP ..."). Split those into
// one line per item so the PDF stays readable.
function splitBullets(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const parts = raw
      .split('•')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      lines.push('');
      continue;
    }
    if (raw.trimStart().startsWith('•')) {
      parts.forEach((p) => lines.push(`- ${p}`));
    } else {
      lines.push(parts[0]);
      parts.slice(1).forEach((p) => lines.push(`- ${p}`));
    }
  }
  return lines;
}

function buildPdf(text: string, title: string): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const margin = 15;
  const width = 210 - margin * 2;
  const lineHeight = 6;
  let y = 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(toPdfSafe(title), margin, y);
  y += 4;
  doc.setDrawColor(16, 122, 87);
  doc.setLineWidth(0.6);
  doc.line(margin, y, 210 - margin, y);
  y += 8;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  for (const rawLine of splitBullets(text)) {
    const line = toPdfSafe(rawLine);
    const wrapped = doc.splitTextToSize(line || ' ', width);
    for (const w of wrapped) {
      if (y > 280) {
        doc.addPage();
        y = 18;
      }
      doc.text(w, margin, y);
      y += lineHeight;
    }
  }
  return doc;
}

/** Returns true when the PDF was created (and opened / downloaded). */
export async function downloadTextAsPdf(
  fileName: string,
  title: string,
  text: string,
): Promise<boolean> {
  try {
    const doc = buildPdf(text, title);
    return await saveAndOpenPdf(doc, fileName);
  } catch (e) {
    console.error('PDF download failed', e);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Short table PDFs (ration report): a title, a small info table, then one
// or more real tables with a header row, alternating row shading and a
// bold total row — instead of long plain-text lines.
// ---------------------------------------------------------------------------

export interface PdfTable {
  title?: string;
  headers: string[];
  rows: string[][];
  /** A bold closing row (e.g. totals), drawn with a top border. */
  totalRow?: string[];
  /** Row indexes (into rows) drawn bold with a section-header fill,
      e.g. the Concentrate / Fodder group rows in a ration table. */
  boldRows?: number[];
}

const PAGE_MARGIN = 15;
const PAGE_WIDTH = 210;
const PAGE_BOTTOM = 280;
const TABLE_FONT = 10;

function pdfTableColumnWidths(
  doc: jsPDF,
  headers: string[],
  rows: string[][],
  totalRow?: string[],
): number[] {
  const usable = PAGE_WIDTH - PAGE_MARGIN * 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(TABLE_FONT);
  const widths = headers.map((h) => doc.getTextWidth(toPdfSafe(h)) + 4);
  doc.setFont('helvetica', 'normal');
  const allRows = totalRow ? [...rows, totalRow] : rows;
  for (const row of allRows) {
    row.forEach((cell, i) => {
      if (i >= widths.length) return;
      widths[i] = Math.max(widths[i], doc.getTextWidth(toPdfSafe(cell)) + 4);
    });
  }
  const total = widths.reduce((a, b) => a + b, 0);
  if (total > usable) {
    // Shrink proportionally, but never below 18 mm a column.
    const min = 18;
    const excess = total - usable;
    const shrinkable = widths.reduce((a, w) => a + Math.max(0, w - min), 0);
    if (shrinkable > 0) {
      const scale = Math.max(0, (shrinkable - excess) / shrinkable);
      for (let i = 0; i < widths.length; i++) {
        widths[i] = min + Math.max(0, widths[i] - min) * scale;
      }
    }
  }
  return widths;
}

function buildTablePdf(
  title: string,
  info: Array<[string, string]>,
  tables: PdfTable[],
): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const usable = PAGE_WIDTH - PAGE_MARGIN * 2;
  const rowH = 7;
  let y = 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(toPdfSafe(title), PAGE_MARGIN, y);
  y += 4;
  doc.setDrawColor(16, 122, 87);
  doc.setLineWidth(0.6);
  doc.line(PAGE_MARGIN, y, PAGE_WIDTH - PAGE_MARGIN, y);
  y += 7;

  // Small info table: label (bold) | value, alternating row shading.
  if (info.length > 0) {
    const labelW = 48;
    const valueW = usable - labelW;
    doc.setFontSize(TABLE_FONT);
    info.forEach(([label, value], idx) => {
      const lines = doc.splitTextToSize(toPdfSafe(value) || ' ', valueW - 4);
      const h = Math.max(rowH, lines.length * 5 + 2);
      if (y + h > PAGE_BOTTOM) {
        doc.addPage();
        y = 18;
      }
      if (idx % 2 === 1) {
        doc.setFillColor(243, 244, 246);
        doc.rect(PAGE_MARGIN, y, usable, h, 'F');
      }
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.2);
      doc.rect(PAGE_MARGIN, y, usable, h);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(31, 41, 55);
      doc.text(toPdfSafe(label), PAGE_MARGIN + 2, y + 5);
      doc.setFont('helvetica', 'normal');
      doc.text(lines, PAGE_MARGIN + labelW + 2, y + 5);
      y += h;
    });
    y += 4;
  }

  const drawHeader = (headers: string[], widths: number[]): void => {
    doc.setFillColor(16, 122, 87);
    doc.rect(PAGE_MARGIN, y, usable, rowH, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(TABLE_FONT);
    doc.setTextColor(255, 255, 255);
    let x = PAGE_MARGIN;
    headers.forEach((h, i) => {
      doc.text(toPdfSafe(h), x + 2, y + 5);
      x += widths[i];
    });
    doc.setTextColor(31, 41, 55);
    y += rowH;
  };

  for (const table of tables) {
    if (table.title) {
      if (y + rowH + 4 > PAGE_BOTTOM) {
        doc.addPage();
        y = 18;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.setTextColor(6, 95, 70);
      doc.text(toPdfSafe(table.title), PAGE_MARGIN, y + 4);
      doc.setTextColor(31, 41, 55);
      y += 9;
    }
    const widths = pdfTableColumnWidths(doc, table.headers, table.rows, table.totalRow);
    const allRows: Array<{ cells: string[]; total: boolean; bold: boolean }> = [
      ...table.rows.map((cells, i) => ({
        cells,
        total: false,
        bold: (table.boldRows || []).includes(i),
      })),
      ...(table.totalRow ? [{ cells: table.totalRow, total: true, bold: true }] : []),
    ];
    drawHeader(table.headers, widths);
    allRows.forEach(({ cells, total, bold }, rowIdx) => {
      // Wrap long cells; the row is as tall as its tallest cell.
      doc.setFont('helvetica', total || bold ? 'bold' : 'normal');
      doc.setFontSize(TABLE_FONT);
      const wrapped = cells.map((cell, i) =>
        doc.splitTextToSize(toPdfSafe(cell) || ' ', Math.max(10, widths[i] - 4)),
      );
      const lines = Math.max(...wrapped.map((w) => w.length), 1);
      const h = Math.max(rowH, lines * 5 + 2);
      if (y + h > PAGE_BOTTOM) {
        doc.addPage();
        y = 18;
        drawHeader(table.headers, widths);
      }
      if (total) {
        doc.setFillColor(236, 253, 245);
        doc.rect(PAGE_MARGIN, y, usable, h, 'F');
        doc.setDrawColor(16, 122, 87);
        doc.setLineWidth(0.5);
        doc.line(PAGE_MARGIN, y, PAGE_WIDTH - PAGE_MARGIN, y);
      } else if (bold) {
        doc.setFillColor(254, 243, 199);
        doc.rect(PAGE_MARGIN, y, usable, h, 'F');
      } else if (rowIdx % 2 === 1) {
        doc.setFillColor(249, 250, 251);
        doc.rect(PAGE_MARGIN, y, usable, h, 'F');
      }
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.2);
      doc.rect(PAGE_MARGIN, y, usable, h);
      let x = PAGE_MARGIN;
      wrapped.forEach((cellLines, i) => {
        // Numbers right-aligned, text left-aligned.
        const isNumber = /^-?[\d,]+(\.\d+)?$/.test((cells[i] || '').trim());
        const textX = isNumber ? x + widths[i] - 2 : x + 2;
        doc.text(cellLines, textX, y + 5, { align: isNumber ? 'right' : 'left' });
        x += widths[i];
      });
      y += h;
    });
    y += 5;
  }
  return doc;
}

/** Save the PDF (Documents first, then open it) — shared by both PDF kinds. */
async function saveAndOpenPdf(doc: jsPDF, fileName: string): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    const base64 = doc.output('datauristring').split(',')[1];
    // Save FIRST to the phone's Documents folder, so the PDF is really
    // in local storage before anything opens. Only after the save
    // succeeds does the viewer ("Open with") open.
    let saved: { uri: string };
    try {
      saved = await Filesystem.writeFile({
        path: fileName,
        data: base64,
        directory: Directory.Documents,
      });
    } catch (documentsError) {
      // Some devices block the public Documents folder — fall back to
      // the app cache so the PDF still opens, and say so plainly.
      console.warn('Could not save PDF to Documents, using cache', documentsError);
      alert('Could not save the PDF to Documents. Opening a temporary copy instead.');
      saved = await Filesystem.writeFile({
        path: fileName,
        data: base64,
        directory: Directory.Cache,
      });
    }
    // Save is done; confirm it visibly, then open the PDF in a viewer
    // app (shows the "Open with" chooser with the phone's PDF apps).
    // If no PDF viewer is installed this throws and the caller shows
    // the "no viewer" message.
    alert(`PDF saved successfully to Documents: ${fileName}`);
    await FileOpener.open({
      filePath: saved.uri,
      contentType: 'application/pdf',
    });
    return true;
  }
  doc.save(fileName);
  alert(`PDF downloaded successfully: ${fileName}`);
  return true;
}

/** Short table PDF: title + info table + one or more real tables. */
export async function downloadTablePdf(
  fileName: string,
  title: string,
  info: Array<[string, string]>,
  tables: PdfTable[],
): Promise<boolean> {
  try {
    const doc = buildTablePdf(title, info, tables);
    return await saveAndOpenPdf(doc, fileName);
  } catch (e) {
    console.error('PDF download failed', e);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Full feed-card PDFs: every feed as a card (photo, name, price, key
// figures, full spec, extras) in 2 columns, mirroring the feed pages —
// instead of the short table PDF that only kept a few columns.
// ---------------------------------------------------------------------------

export interface FeedCardPdfItem {
  name: string;
  /** e.g. "Tk 71.23 /kg" — omit to hide the price block entirely. */
  priceText?: string;
  /** e.g. "Bag size: 50 kg : Tk 3,561.50" — shown under the price. */
  bagPriceText?: string;
  /** The 3 key-figure boxes (label + value). */
  keyFigures: Array<{ label: string; value: string }>;
  /** Full spec rows (label + value), in page order. */
  specs: Array<[string, string]>;
  /** Extra detail lines (e.g. "Use: 0-11 days"), one per line. */
  extras?: string[];
  /** Bag / sample photo: a data URL, or a path/URL to fetch. */
  bagImage?: string;
  sampleImage?: string;
}

export type FeedCardsPdfTheme = 'amber' | 'cyan';

interface LoadedImage {
  dataUrl: string;
  format: 'JPEG' | 'PNG';
  width: number;
  height: number;
}

const FEED_CARD_MARGIN = 10;
const FEED_CARD_GAP = 6;
const FEED_CARD_COL_W = (PAGE_WIDTH - FEED_CARD_MARGIN * 2 - FEED_CARD_GAP) / 2;
const FEED_CARD_PHOTO_H = 30;
const FEED_CARD_NO_PHOTO_H = 12;
const FEED_CARD_KEY_H = 12;
const FEED_CARD_SPEC_H = 5.2;

/** Load a photo for the PDF: a data URL is used as-is, a path/URL is
    fetched (the PWA service worker serves the precached copy offline)
    and read as a data URL. Any failure just drops that photo. */
async function loadImageForPdf(src: string): Promise<LoadedImage | null> {
  try {
    let dataUrl: string;
    if (src.startsWith('data:image/')) {
      dataUrl = src;
    } else {
      const res = await fetch(src);
      if (!res.ok) return null;
      const blob = await res.blob();
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('read failed'));
        reader.readAsDataURL(blob);
      });
    }
    const format: 'JPEG' | 'PNG' = dataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG';
    const dims = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error('image load failed'));
      img.src = dataUrl;
    });
    if (!dims.width || !dims.height) return null;
    return { dataUrl, format, width: dims.width, height: dims.height };
  } catch {
    return null;
  }
}

interface FeedCardLayout {
  height: number;
  photoH: number;
  nameLines: string[];
  extraLines: string[];
  bag: LoadedImage | null;
  sample: LoadedImage | null;
}

function themeColors(theme: FeedCardsPdfTheme): {
  tint: [number, number, number];
  name: [number, number, number];
  border: [number, number, number];
} {
  if (theme === 'cyan') {
    return { tint: [236, 254, 255], name: [21, 94, 117], border: [165, 243, 252] };
  }
  return { tint: [255, 251, 235], name: [146, 64, 14], border: [253, 230, 138] };
}

/** Measure one card (wrap the name + extras, load the photos) and
    return its layout + total height. The draw step reuses this layout,
    so measure and draw can never drift apart. */
async function layoutFeedCard(
  doc: jsPDF,
  item: FeedCardPdfItem,
  width: number,
): Promise<FeedCardLayout> {
  const pad = 3;
  const innerW = width - pad * 2;
  const [bag, sample] = await Promise.all([
    item.bagImage ? loadImageForPdf(item.bagImage) : Promise.resolve(null),
    item.sampleImage ? loadImageForPdf(item.sampleImage) : Promise.resolve(null),
  ]);
  const photoH = bag || sample ? FEED_CARD_PHOTO_H : FEED_CARD_NO_PHOTO_H;

  // Name (bold, left) shares the header row with the price (bold,
  // right): the name wraps into the width left after the price. The
  // header height must match the draw step exactly: the name/price row,
  // then the bag-price line underneath when there is one.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const priceW = item.priceText ? doc.getTextWidth(toPdfSafe(item.priceText)) + 3 : 0;
  const nameLines = doc.splitTextToSize(toPdfSafe(item.name) || ' ', Math.max(30, innerW - priceW));
  const headerH =
    Math.max(nameLines.length * 5.5, item.priceText ? 5 : 0) +
    (item.bagPriceText ? 4.5 : 0);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const extraLines: string[] = [];
  for (const extra of item.extras || []) {
    extraLines.push(...doc.splitTextToSize(toPdfSafe(extra) || ' ', innerW));
  }
  const extrasH = extraLines.length > 0 ? extraLines.length * 4.5 + 2 : 0;

  const height =
    pad +
    photoH +
    2 +
    headerH +
    2 +
    FEED_CARD_KEY_H +
    2 +
    item.specs.length * FEED_CARD_SPEC_H +
    extrasH +
    pad;
  return { height, photoH, nameLines, extraLines, bag, sample };
}

/** Draw one card at (x, y) using its pre-measured layout. */
function drawFeedCard(
  doc: jsPDF,
  item: FeedCardPdfItem,
  layout: FeedCardLayout,
  x: number,
  y: number,
  width: number,
  theme: FeedCardsPdfTheme,
): void {
  const colors = themeColors(theme);
  const pad = 3;
  const innerX = x + pad;
  const innerW = width - pad * 2;
  let cy = y + pad;

  // Card border.
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.rect(x, y, width, layout.height);

  // Photo area: bag + sample side by side (or one full width), each
  // fitted inside its half without distortion; no photo at all shows
  // a small "No photo" placeholder.
  doc.setFillColor(colors.tint[0], colors.tint[1], colors.tint[2]);
  doc.rect(innerX, cy, innerW, layout.photoH, 'F');
  const photos = [layout.bag, layout.sample].filter((p): p is LoadedImage => p !== null);
  if (photos.length === 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text('No photo', innerX + innerW / 2, cy + layout.photoH / 2 + 1.5, { align: 'center' });
    doc.setTextColor(31, 41, 55);
  } else {
    const slotW = innerW / photos.length;
    photos.forEach((photo, i) => {
      const slotX = innerX + i * slotW;
      const scale = Math.min(slotW / photo.width, layout.photoH / photo.height);
      const w = photo.width * scale;
      const h = photo.height * scale;
      doc.addImage(photo.dataUrl, photo.format, slotX + (slotW - w) / 2, cy + (layout.photoH - h) / 2, w, h);
      if (i === 0 && photos.length > 1) {
        doc.setDrawColor(colors.border[0], colors.border[1], colors.border[2]);
        doc.setLineWidth(0.3);
        doc.line(slotX + slotW, cy, slotX + slotW, cy + layout.photoH);
      }
    });
  }
  cy += layout.photoH + 2;

  // Name (left) + price (right) on the header row.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(colors.name[0], colors.name[1], colors.name[2]);
  doc.text(layout.nameLines, innerX, cy + 4);
  if (item.priceText) {
    doc.setFontSize(10);
    doc.setTextColor(4, 120, 87);
    doc.text(toPdfSafe(item.priceText), x + width - pad, cy + 4, { align: 'right' });
  }
  doc.setTextColor(31, 41, 55);
  cy += Math.max(layout.nameLines.length * 5.5, item.priceText ? 5 : 0);
  if (item.bagPriceText) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(toPdfSafe(item.bagPriceText), x + width - pad, cy + 3.5, { align: 'right' });
    doc.setTextColor(31, 41, 55);
    cy += 4.5;
  }
  cy += 2;

  // Key figures: 3 tinted boxes in a row (label small caps + value bold).
  const boxW = (innerW - 4) / 3;
  item.keyFigures.slice(0, 3).forEach((fig, i) => {
    const bx = innerX + i * (boxW + 2);
    doc.setFillColor(colors.tint[0], colors.tint[1], colors.tint[2]);
    doc.rect(bx, cy, boxW, FEED_CARD_KEY_H, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(toPdfSafe(fig.label).toUpperCase(), bx + boxW / 2, cy + 4, { align: 'center' });
    doc.setFontSize(9);
    doc.setTextColor(31, 41, 55);
    doc.text(toPdfSafe(fig.value), bx + boxW / 2, cy + 9, { align: 'center' });
  });
  cy += FEED_CARD_KEY_H + 2;

  // Full spec rows: label left, value right, alternating tint / white.
  doc.setFontSize(8.5);
  item.specs.forEach(([label, value], idx) => {
    if (idx % 2 === 0) {
      doc.setFillColor(colors.tint[0], colors.tint[1], colors.tint[2]);
      doc.rect(innerX, cy, innerW, FEED_CARD_SPEC_H, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text(toPdfSafe(label), innerX + 1, cy + 3.8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(51, 65, 85);
    doc.text(toPdfSafe(value), innerX + innerW - 1, cy + 3.8, { align: 'right' });
    doc.setTextColor(31, 41, 55);
    cy += FEED_CARD_SPEC_H;
  });

  // Extra detail lines (e.g. "Use: ...", "Change-over: ...").
  if (layout.extraLines.length > 0) {
    cy += 2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(layout.extraLines, innerX + 1, cy + 3.5);
    doc.setTextColor(31, 41, 55);
  }
}

function buildFeedCardsPdf(
  title: string,
  items: FeedCardPdfItem[],
  layouts: FeedCardLayout[],
  theme: FeedCardsPdfTheme,
): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  let y = 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(toPdfSafe(title), FEED_CARD_MARGIN, y);
  y += 4;
  doc.setDrawColor(16, 122, 87);
  doc.setLineWidth(0.6);
  doc.line(FEED_CARD_MARGIN, y, PAGE_WIDTH - FEED_CARD_MARGIN, y);
  y += 3;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`${items.length} feeds`, FEED_CARD_MARGIN, y);
  doc.setTextColor(31, 41, 55);
  y += 6;

  // Two cards per row; a row is as tall as its taller card. A row that
  // does not fit starts a new page.
  for (let i = 0; i < items.length; i += 2) {
    const left = layouts[i];
    const right = i + 1 < items.length ? layouts[i + 1] : null;
    const rowH = Math.max(left.height, right ? right.height : 0);
    if (y + rowH > PAGE_BOTTOM) {
      doc.addPage();
      y = 18;
    }
    drawFeedCard(doc, items[i], left, FEED_CARD_MARGIN, y, FEED_CARD_COL_W, theme);
    if (right) {
      drawFeedCard(doc, items[i + 1], right, FEED_CARD_MARGIN + FEED_CARD_COL_W + FEED_CARD_GAP, y, FEED_CARD_COL_W, theme);
    }
    y += rowH + 4;
  }
  return doc;
}

/** Full feed-card PDF: every feed as a card in 2 columns, with photos.
    Returns false when there is nothing to save or the PDF fails. */
export async function downloadFeedCardsPdf(
  fileName: string,
  title: string,
  items: FeedCardPdfItem[],
  theme: FeedCardsPdfTheme,
): Promise<boolean> {
  if (items.length === 0) {
    alert('No data to download.');
    return false;
  }
  try {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const layouts: FeedCardLayout[] = [];
    for (const item of items) {
      layouts.push(await layoutFeedCard(doc, item, FEED_CARD_COL_W));
    }
    const pdf = buildFeedCardsPdf(title, items, layouts, theme);
    return await saveAndOpenPdf(pdf, fileName);
  } catch (e) {
    console.error('PDF download failed', e);
    return false;
  }
}
