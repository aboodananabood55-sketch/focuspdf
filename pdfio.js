// pdfio.js — reading/writing FocusPDF annotations inside the PDF itself.
// Annotations are stored as real PDF annotations (visible in any viewer) and each one
// carries its editable data in a private /FBData key so FocusPDF can load them back.
// Uses global PDFLib (pdf-lib) and pako.

const L = () => globalThis.PDFLib;

const MARK = [47, 70, 66, 68, 97, 116, 97]; // "/FBData"
export function hasMarker(bytes) {
  let i = bytes.indexOf(47);
  while (i !== -1 && i <= bytes.length - 7) {
    let ok = true;
    for (let j = 1; j < 7; j++) if (bytes[i + j] !== MARK[j]) { ok = false; break; }
    if (ok) return true;
    i = bytes.indexOf(47, i + 1);
  }
  return false;
}

function N(n) { return L().PDFName.of(n); }

function refsOfAppearance(ctx, d) {
  const { PDFRef } = L();
  const refs = [];
  const ap = d.lookup(N('AP'));
  if (!ap || !ap.get) return refs;
  const nRaw = ap.get(N('N'));
  if (nRaw instanceof PDFRef) refs.push(nRaw);
  const n = ctx.lookup(nRaw);
  const res = n && n.dict ? n.dict.lookup(N('Resources')) : null;
  const xo = res && res.lookup ? res.lookup(N('XObject')) : null;
  if (xo && xo.entries) {
    for (const [, v] of xo.entries()) {
      if (v instanceof PDFRef) {
        refs.push(v);
        const im = ctx.lookup(v);
        const sm = im && im.dict ? im.dict.get(N('SMask')) : null;
        if (sm instanceof PDFRef) refs.push(sm);
      }
    }
  }
  return refs;
}

function extractImage(ctx, d) {
  try {
    const n = ctx.lookup(d.lookup(N('AP')).get(N('N')));
    const im = n.dict.lookup(N('Resources')).lookup(N('XObject')).lookup(N('Im0'));
    const filter = String(im.dict.get(N('Filter')));
    const w = im.dict.get(N('Width')).asNumber();
    const h = im.dict.get(N('Height')).asNumber();
    if (filter === '/DCTDecode') return { w, h, kind: 'jpeg', data: im.contents, alpha: null };
    if (filter === '/FlateDecode') {
      const sm = im.dict.lookup(N('SMask'));
      return { w, h, kind: 'flate', data: im.contents, alpha: sm ? sm.contents : null };
    }
  } catch (e) { console.warn('image extract failed', e); }
  return null;
}

// Load a PDF, pull out FocusPDF annotations (returned as editable data) and strip them
// from the document so the in-memory doc is the clean "base".
export async function openDoc(bytes) {
  const { PDFDocument, PDFRef } = L();
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const pages = doc.getPages();
  const annots = pages.map(() => []);
  const images = new Map();
  let found = false;
  pages.forEach((p, pi) => {
    const arr = p.node.Annots();
    if (!arr) return;
    const keep = [];
    let changed = false;
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i);
      const d = ctx.lookup(raw);
      const fb = d && d.get ? d.get(N('FBData')) : null;
      if (!fb) { keep.push(raw); continue; }
      changed = true; found = true;
      let data = null;
      try { data = JSON.parse(fb.decodeText()); } catch (e) { console.warn('bad FBData', e); }
      if (data && data.type === 'img') {
        const im = extractImage(ctx, d);
        if (im) images.set(data.key, im); else data = null;
      }
      if (data) annots[pi].push(data);
      for (const r of refsOfAppearance(ctx, d)) ctx.delete(r);
      if (raw instanceof PDFRef) ctx.delete(raw);
    }
    if (changed) {
      if (keep.length) p.node.set(N('Annots'), ctx.obj(keep));
      else p.node.delete(N('Annots'));
    }
  });
  return { doc, annots, images, found, encrypted: !!doc.isEncrypted };
}

export function saveOpts() {
  return { useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 800 };
}

// ---------- writing ----------
const f = (v) => { const s = (Math.round(v * 100) / 100).toString(); return s === '-0' ? '0' : s; };

function inv(T, x, y) {
  const [a, b, c, d, e, g] = T;
  const det = a * d - b * c;
  return [(d * (x - e) - c * (y - g)) / det, (-b * (x - e) + a * (y - g)) / det];
}

// Highlight band for a text rect: hf < 1 = thinner marker along the bottom of the line, hf > 1 = taller than the line.
export function hlBand([x0, y0, x1, y1], hf) {
  hf = hf || 1; const h = y1 - y0;
  if (hf < 1) return [x0, y1 - h * hf, x1, y1];
  const ex = h * (hf - 1) / 2; return [x0, y0 - ex, x1, y1 + ex];
}
// Underline position and thickness (lw = chosen thickness in points; old underlines keep the automatic one).
export function ulLine(y0, y1, lw) { const h = y1 - y0; return [y1 - h * 0.1, lw || Math.max(0.8, h * 0.075)]; }
export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.substr(i, 2), 16) / 255);
}

function bboxOf(pts, pad = 0) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

function str(s) { return L().PDFHexString.fromText(s); }

// Shapes (arrow / rect / ellipse) as polylines in page coordinates (shared with app.js).
export function shapeGeom(a) {
  const [[x0, y0], [x1, y1]] = a.points;
  if (a.kind === 'rect') return [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
  if (a.kind === 'ellipse') {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    const pts = [];
    for (let i = 0; i <= 64; i++) { const t = (i / 64) * Math.PI * 2; pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); }
    return [pts];
  }
  // arrow
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const hl = Math.min(len * 0.6, Math.max(9, a.width * 4.5));
  const ang = Math.atan2(y1 - y0, x1 - x0), sp = 0.45;
  const l = [x1 - hl * Math.cos(ang - sp), y1 - hl * Math.sin(ang - sp)];
  const r = [x1 - hl * Math.cos(ang + sp), y1 - hl * Math.sin(ang + sp)];
  return [[[x0, y0], [x1, y1]], [l, [x1, y1], r]];
}

function imageXObject(ctx, img, created) {
  let smaskRef = null;
  if (img.kind === 'flate' && img.alpha) {
    smaskRef = ctx.register(ctx.stream(img.alpha, {
      Type: 'XObject', Subtype: 'Image', Width: img.w, Height: img.h,
      ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode',
    }));
    created.push(smaskRef);
  }
  const dict = {
    Type: 'XObject', Subtype: 'Image', Width: img.w, Height: img.h,
    ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    Filter: img.kind === 'jpeg' ? 'DCTDecode' : 'FlateDecode',
  };
  if (smaskRef) dict.SMask = smaskRef;
  const ref = ctx.register(ctx.stream(img.data, dict));
  created.push(ref);
  return ref;
}

function makeAnnot(ctx, a, T, images, created) {
  const P = (x, y) => inv(T, x, y);
  const common = {
    Type: 'Annot', F: 4, NM: str('fb-' + a.id), T: str('FocusPDF'),
    FBData: str(JSON.stringify(a)),
  };
  let dict, content, bbox, resources = {};

  if (a.type === 'ink' || a.type === 'hl') {
    if (!a.points || !a.points.length) return null;
    const pts = a.points.map(([x, y]) => P(x, y));
    if (pts.length === 1) pts.push([pts[0][0] + 0.05, pts[0][1]]);
    const w = a.width;
    bbox = bboxOf(pts, w / 2 + 1);
    const [r, g, b] = hexToRgb(a.color);
    const op = a.type === 'hl' ? (a.opacity || 0.55) : 1;
    let s = `q /GS0 gs ${f(r)} ${f(g)} ${f(b)} RG ${f(w)} w 1 J 1 j ${f(pts[0][0])} ${f(pts[0][1])} m`;
    for (let i = 1; i < pts.length; i++) s += ` ${f(pts[i][0])} ${f(pts[i][1])} l`;
    content = s + ' S Q';
    resources = { ExtGState: { GS0: { Type: 'ExtGState', CA: op, ca: op, BM: a.type === 'hl' ? 'Multiply' : 'Normal' } } };
    const ink = [];
    for (const [x, y] of pts) ink.push(+f(x), +f(y));
    dict = { ...common, Subtype: 'Ink', InkList: [ink], C: [r, g, b], CA: op, BS: { W: w } };
  } else if (a.type === 'shape') {
    if (!a.points || a.points.length < 2) return null;
    const w = a.width;
    const [r, g, b] = hexToRgb(a.color);
    const [[sx0, sy0], [sx1, sy1]] = a.points;
    let s = `q ${f(r)} ${f(g)} ${f(b)} RG ${f(w)} w ${a.kind === 'rect' ? '0 j 2 J' : '1 J 1 j'}`;
    const all = [];
    if (a.kind === 'ellipse') {
      // 4 cubic Bezier segments (affine transform keeps them exact)
      const cx = (sx0 + sx1) / 2, cy = (sy0 + sy1) / 2, rx = Math.abs(sx1 - sx0) / 2, ry = Math.abs(sy1 - sy0) / 2, k = 0.5523;
      const Q = (x, y) => { const p = P(x, y); all.push(p); return `${f(p[0])} ${f(p[1])}`; };
      s += ` ${Q(cx + rx, cy)} m` +
        ` ${Q(cx + rx, cy + ry * k)} ${Q(cx + rx * k, cy + ry)} ${Q(cx, cy + ry)} c` +
        ` ${Q(cx - rx * k, cy + ry)} ${Q(cx - rx, cy + ry * k)} ${Q(cx - rx, cy)} c` +
        ` ${Q(cx - rx, cy - ry * k)} ${Q(cx - rx * k, cy - ry)} ${Q(cx, cy - ry)} c` +
        ` ${Q(cx + rx * k, cy - ry)} ${Q(cx + rx, cy - ry * k)} ${Q(cx + rx, cy)} c h S`;
    } else {
      for (const poly of shapeGeom(a)) {
        const pts = poly.map(([x, y]) => P(x, y)); all.push(...pts);
        s += ` ${f(pts[0][0])} ${f(pts[0][1])} m`;
        for (let i = 1; i < pts.length; i++) s += ` ${f(pts[i][0])} ${f(pts[i][1])} l`;
        s += a.kind === 'rect' ? ' h S' : ' S';
      }
    }
    content = s + ' Q';
    bbox = bboxOf(all, w / 2 + 1);
    const common2 = { ...common, C: [r, g, b], BS: { W: w } };
    if (a.kind === 'arrow') {
      const p0 = P(sx0, sy0), p1 = P(sx1, sy1);
      dict = { ...common2, Subtype: 'Line', L: [p0[0], p0[1], p1[0], p1[1]].map((v) => +f(v)), LE: ['None', 'OpenArrow'] };
    } else dict = { ...common2, Subtype: a.kind === 'ellipse' ? 'Circle' : 'Square' };
  } else if (a.type === 'hlr') {
    if (!a.rects || !a.rects.length) return null;
    const [r, g, b] = hexToRgb(a.color);
    const op = a.opacity || 0.55;
    const quads = [], all = [];
    let s = `q /GS0 gs ${f(r)} ${f(g)} ${f(b)} rg`;
    for (const rr of a.rects) {
      const [x0, y0, x1, y1] = hlBand(rr, a.hf);
      const tl = P(x0, y0), tr = P(x1, y0), bl = P(x0, y1), br = P(x1, y1);
      all.push(tl, tr, bl, br);
      quads.push(...tl, ...tr, ...bl, ...br);
      s += ` ${f(tl[0])} ${f(tl[1])} m ${f(tr[0])} ${f(tr[1])} l ${f(br[0])} ${f(br[1])} l ${f(bl[0])} ${f(bl[1])} l h f`;
    }
    content = s + ' Q';
    bbox = bboxOf(all, 1);
    resources = { ExtGState: { GS0: { Type: 'ExtGState', CA: op, ca: op, BM: 'Multiply' } } };
    dict = { ...common, Subtype: 'Highlight', QuadPoints: quads.map((v) => +f(v)), C: [r, g, b], CA: op };
  } else if (a.type === 'ul') {
    if (!a.rects || !a.rects.length) return null;
    const [r, g, b] = hexToRgb(a.color);
    const quads = [], all = [];
    let s = `q ${f(r)} ${f(g)} ${f(b)} rg`;
    for (const [x0, y0, x1, y1] of a.rects) {
      const [ly, t] = ulLine(y0, y1, a.lw);
      const tl = P(x0, ly - t / 2), tr = P(x1, ly - t / 2), bl = P(x0, ly + t / 2), br = P(x1, ly + t / 2);
      const q = [P(x0, y0), P(x1, y0), P(x0, y1), P(x1, y1)];
      all.push(...q); quads.push(...q[0], ...q[1], ...q[2], ...q[3]);
      s += ` ${f(tl[0])} ${f(tl[1])} m ${f(tr[0])} ${f(tr[1])} l ${f(br[0])} ${f(br[1])} l ${f(bl[0])} ${f(bl[1])} l h f`;
    }
    content = s + ' Q';
    bbox = bboxOf(all, 1);
    dict = { ...common, Subtype: 'Underline', QuadPoints: quads.map((v) => +f(v)), C: [r, g, b] };
  } else if (a.type === 'img' || a.type === 'text') {
    const img = images.get(a.type === 'img' ? a.key : 't:' + a.id);
    if (!img) return null;
    const BL = P(a.x, a.y + a.h), BR = P(a.x + a.w, a.y + a.h), TL = P(a.x, a.y), TR = P(a.x + a.w, a.y);
    bbox = bboxOf([BL, BR, TL, TR]);
    const m = [BR[0] - BL[0], BR[1] - BL[1], TL[0] - BL[0], TL[1] - BL[1], BL[0], BL[1]];
    content = `q ${m.map(f).join(' ')} cm /Im0 Do Q`;
    resources = { XObject: { Im0: imageXObject(ctx, img, created) } };
    dict = { ...common, Subtype: a.type === 'text' ? 'FreeText' : 'Stamp' };
    if (a.type === 'text') {
      dict.Contents = str(a.text || '');
      dict.DA = L().PDFString.of('/Helv 12 Tf 0 g');
    } else dict.Name = 'FocusImage';
  } else if (a.type === 'revisit') {
    // "Revisit later" marker: a dashed amber (green when understood) frame — also visible in other PDF viewers
    if (!a.rects || !a.rects.length) return null;
    const [r, g, b] = a.done ? [0.13, 0.6, 0.33] : [0.96, 0.62, 0.04];
    const all = [];
    let s = `q ${f(r)} ${f(g)} ${f(b)} RG 1.2 w [4 3] 0 d`;
    for (const [x0, y0, x1, y1] of a.rects) {
      const pts = [P(x0 - 2, y0 - 2), P(x1 + 2, y0 - 2), P(x1 + 2, y1 + 2), P(x0 - 2, y1 + 2)];
      all.push(...pts);
      s += ` ${f(pts[0][0])} ${f(pts[0][1])} m ${f(pts[1][0])} ${f(pts[1][1])} l ${f(pts[2][0])} ${f(pts[2][1])} l ${f(pts[3][0])} ${f(pts[3][1])} l h S`;
    }
    content = s + ' Q';
    bbox = bboxOf(all, 1);
    dict = { ...common, Subtype: 'Square', C: [r, g, b], BS: { W: 1.2, S: 'D', D: [4, 3] }, Contents: str('Revisit later' + (a.note ? ': ' + a.note : '')) };
  } else if (a.type === 'note') {
    const S = a.s || 22;
    const c = [P(a.x, a.y), P(a.x + S, a.y), P(a.x, a.y + S), P(a.x + S, a.y + S)];
    bbox = bboxOf(c);
    const [x0, y0, x1, y1] = bbox;
    const w = x1 - x0, h = y1 - y0;
    content = `q 1 0.82 0.2 rg 0.55 0.42 0 RG 1 w ${f(x0 + 0.5)} ${f(y0 + 0.5)} ${f(w - 1)} ${f(h - 1)} re B ` +
      `0.4 0.3 0 RG 1.2 w ${f(x0 + w * 0.22)} ${f(y0 + h * 0.68)} m ${f(x0 + w * 0.78)} ${f(y0 + h * 0.68)} l ` +
      `${f(x0 + w * 0.22)} ${f(y0 + h * 0.5)} m ${f(x0 + w * 0.78)} ${f(y0 + h * 0.5)} l ` +
      `${f(x0 + w * 0.22)} ${f(y0 + h * 0.32)} m ${f(x0 + w * 0.6)} ${f(y0 + h * 0.32)} l S Q`;
    dict = { ...common, Subtype: 'Text', Contents: str(a.text || ''), Name: 'Comment', Open: false, C: [1, 0.82, 0.2] };
  } else return null;

  const ap = ctx.register(ctx.flateStream(content, {
    Type: 'XObject', Subtype: 'Form', BBox: bbox.map((v) => +f(v)), Resources: resources,
  }));
  created.push(ap);
  dict.Rect = bbox.map((v) => +f(v));
  dict.AP = { N: ap };
  return ctx.register(ctx.obj(dict));
}

// Temporarily add annotations to the base doc, serialize, then remove them again so the
// in-memory doc stays clean for the next save (no orphan objects, no growth).
export async function buildBytes(doc, annotsPerPage, images, transforms) {
  const ctx = doc.context;
  const pages = doc.getPages();
  const created = [], restore = [];
  try {
    for (let pi = 0; pi < pages.length; pi++) {
      const list = annotsPerPage[pi];
      if (!list || !list.length) continue;
      const node = pages[pi].node;
      const orig = node.get(N('Annots'));
      restore.push([node, orig]);
      const arr = ctx.obj([]);
      const origArr = node.Annots();
      if (origArr) for (let i = 0; i < origArr.size(); i++) arr.push(origArr.get(i));
      for (const a of list) {
        const ref = makeAnnot(ctx, a, transforms[pi], images, created);
        if (ref) { arr.push(ref); created.push(ref); }
      }
      node.set(N('Annots'), arr);
    }
    return await doc.save(saveOpts());
  } finally {
    for (const [node, orig] of restore) {
      if (orig) node.set(N('Annots'), orig); else node.delete(N('Annots'));
    }
    for (const r of created) ctx.delete(r);
  }
}
