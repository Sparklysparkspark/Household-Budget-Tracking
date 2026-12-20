'use strict';
// A small PDF writer for text reports (no outside library): headings, paragraphs and tables in
// Helvetica on Letter pages, with page numbers. Text is Windows-1252 (WinAnsi), so accented
// letters, curly quotes and $ amounts print; anything else becomes "?".

// Helvetica and Helvetica-Bold widths (1/1000 of the font size) for characters 32 to 126
const W = {
  regular: [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
  bold: [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584],
};
// Windows-1252 characters above 127 that aren't the same as Latin-1
const CP1252 = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99, '−': 0x2d, '\u00a0': 0x20, '\u202f': 0x20 };
const enc = (ch) => { const c = ch.codePointAt(0); if (c >= 32 && c < 127) return c; if (CP1252[ch] != null) return CP1252[ch]; if (c >= 160 && c <= 255) return c; return 63; };
const charW = (code, bold) => (code >= 32 && code <= 126 ? W[bold ? 'bold' : 'regular'][code - 32] : 556);

function textWidth(s, size, bold = false) {
  let w = 0;
  for (const ch of String(s)) w += charW(enc(ch), bold);
  return (w * size) / 1000;
}
// a PDF string literal in WinAnsi
function lit(s) {
  let out = '(';
  for (const ch of String(s)) {
    const c = enc(ch);
    if (c === 40 || c === 41 || c === 92) out += '\\' + String.fromCharCode(c);
    else if (c < 32 || c > 126) out += '\\' + c.toString(8).padStart(3, '0');
    else out += String.fromCharCode(c);
  }
  return out + ')';
}
// breaks text into lines that fit `width`
function wrap(s, width, size, bold = false) {
  const lines = [];
  for (const para of String(s ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width || !line) line = next;
      else { lines.push(line); line = word; }
      while (textWidth(line, size, bold) > width && line.length > 1) { // one very long word
        let cut = line.length - 1;
        while (cut > 1 && textWidth(line.slice(0, cut), size, bold) > width) cut--;
        lines.push(line.slice(0, cut)); line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

class Pdf {
  constructor({ title = 'Report', footer = '' } = {}) {
    this.title = title; this.footer = footer;
    this.pageW = 612; this.pageH = 792; this.margin = 54;
    this.width = this.pageW - this.margin * 2;
    this.pages = []; this.newPage();
  }
  newPage() { this.ops = []; this.pages.push(this.ops); this.y = this.pageH - this.margin; }
  need(h) { if (this.y - h < this.margin + 18) this.newPage(); }
  text(x, y, s, size, bold = false, gray = 0) {
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${gray ? `${gray} g ` : ''}${x.toFixed(2)} ${y.toFixed(2)} Td ${lit(s)} Tj ET${gray ? ' 0 g' : ''}`);
  }
  rule(y, gray = 0.75, x1 = this.margin, x2 = this.pageW - this.margin) { this.ops.push(`${gray} G 0.5 w ${x1.toFixed(2)} ${y.toFixed(2)} m ${x2.toFixed(2)} ${y.toFixed(2)} l S 0 G`); }
  title1(s) { this.need(40); this.y -= 22; this.text(this.margin, this.y, s, 20, true); this.y -= 10; }
  h1(s) { this.need(60); this.y -= 22; this.text(this.margin, this.y, s, 14, true); this.y -= 5; this.rule(this.y); this.y -= 6; }
  h2(s) { this.need(40); this.y -= 15; this.text(this.margin, this.y, s, 11, true); this.y -= 4; }
  p(s, { size = 9.5, gray = 0, bold = false } = {}) {
    for (const line of wrap(s, this.width, size, bold)) { this.need(size + 4); this.y -= size + 3; this.text(this.margin, this.y, line, size, bold, gray); }
    this.y -= 3;
  }
  note(s) { this.p(s, { size: 8.5, gray: 0.35 }); }
  /**
   * cols: [{ label, width (share of the page), align: 'left' | 'right' }]
   * rows: arrays of cell text; a row with `bold: true` (set on the array) prints bold with a line above.
   */
  table(cols, rows, { size = 8.5 } = {}) {
    const total = cols.reduce((a, c) => a + (c.width || 1), 0);
    const xs = []; let x = this.margin;
    for (const c of cols) { const w = (this.width * (c.width || 1)) / total; xs.push({ x, w, align: c.align || 'left' }); x += w; }
    const lh = size + 2.5, pad = 3;
    const drawRow = (cells, bold, header) => {
      const wrapped = cells.map((c, i) => wrap(c ?? '', xs[i].w - pad * 2, size, bold || header));
      const h = Math.max(...wrapped.map((l) => l.length)) * lh + 3;
      if (this.y - h < this.margin + 18) { this.newPage(); if (!header) drawRow(cols.map((c) => c.label), false, true); }
      if (bold) this.rule(this.y - 1, 0.4);
      wrapped.forEach((lines, i) => lines.forEach((line, k) => {
        const col = xs[i], tw = textWidth(line, size, bold || header);
        const tx = col.align === 'right' ? col.x + col.w - pad - tw : col.x + pad;
        this.text(tx, this.y - lh * (k + 1) + 1, line, size, bold || header, header ? 0.3 : 0);
      }));
      this.y -= h;
      if (header) this.rule(this.y + 1, 0.6);
    };
    this.need(lh * 3);
    drawRow(cols.map((c) => c.label), false, true);
    for (const r of rows) drawRow(r.map((c) => (c == null ? '' : String(c))), !!r.bold, false);
    this.y -= 6;
  }
  /** two columns: a label (with an optional grey hint under it) and a right-aligned value */
  pairs(rows) {
    const size = 9, lh = size + 3, pad = 3, labelW = (this.width * 3) / 4 - pad * 2;
    for (const [label, value, hint, bold] of rows.filter(Boolean)) {
      const lines = wrap(label, labelW, size, !!bold), hints = hint ? wrap(hint, labelW, 7.5) : [];
      const h = lines.length * lh + hints.length * 9.5 + 3;
      this.need(h);
      if (bold) this.rule(this.y - 1, 0.4);
      lines.forEach((l, k) => this.text(this.margin + pad, this.y - lh * (k + 1) + 2, l, size, !!bold));
      hints.forEach((l, k) => this.text(this.margin + pad, this.y - lines.length * lh - 9.5 * (k + 1) + 2, l, 7.5, false, 0.4));
      const v = String(value ?? ''), tw = textWidth(v, size, !!bold);
      this.text(this.margin + this.width - pad - tw, this.y - lh + 2, v, size, !!bold);
      this.y -= h;
    }
    this.y -= 6;
  }
  /** the finished file's bytes */
  toBuffer() {
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    const catalog = add(null), pagesId = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    this.pages.forEach((ops, i) => {
      const foot = [];
      const label = `Page ${i + 1} of ${this.pages.length}`;
      foot.push(`BT /F1 7.5 Tf 0.45 g ${(this.pageW - this.margin - textWidth(label, 7.5)).toFixed(2)} ${(this.margin - 24).toFixed(2)} Td ${lit(label)} Tj ET 0 g`);
      if (this.footer) foot.push(`BT /F1 7.5 Tf 0.45 g ${this.margin} ${(this.margin - 24).toFixed(2)} Td ${lit(this.footer)} Tj ET 0 g`);
      const body = Buffer.from([...ops, ...foot].join('\n'), 'latin1');
      const content = add(`<< /Length ${body.length} >>\nstream\n${body.toString('latin1')}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.pageW} ${this.pageH}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
    });
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title ${lit(this.title)} /Producer (Household Budget) >>`);
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets = [];
    objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

module.exports = { Pdf, textWidth, wrap };
