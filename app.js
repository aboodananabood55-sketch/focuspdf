import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs';
import { CONFIG } from './config.js?v=31';
import { hasMarker, openDoc, buildBytes, saveOpts, shapeGeom, hlBand, ulLine } from './pdfio.js?v=31';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs';
const DEMO = location.hash.startsWith('#demo');
const $ = (s) => document.querySelector(s);
const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';
const rid = () => Math.random().toString(36).slice(2, 10);

/* ============================== UI helpers ============================== */
function show(id) { document.body.classList.toggle('has-tabs', id !== 'login'); for (const s of ['login', 'browser', 'viewer']) $('#' + s).classList.toggle('hidden', s !== id); document.body.dataset.screen = id; if (typeof rvPlace === 'function') rvPlace(); }
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms); }
function modal(text, buttons) {
  return new Promise((res) => {
    $('#modal-text').textContent = text;
    const box = $('#modal-actions'); box.innerHTML = '';
    for (const [label, val, cls] of buttons) {
      const b = document.createElement('button'); b.className = 'btn ' + (cls || ''); b.textContent = label;
      b.onclick = () => { $('#modal').classList.add('hidden'); res(val); }; box.appendChild(b);
    }
    $('#modal').classList.remove('hidden');
  });
}
function fmtSize(n) { n = +n || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(0) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }
function fmtDate(s) { if (!s) return ''; const d = new Date(s); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); }
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* ============================== Auth ============================== */
const auth = { token: null, exp: 0, client: null, pending: null };
try { const t = JSON.parse(localStorage.getItem('fp_tok') || 'null'); if (t && t.exp > Date.now() + 60000) Object.assign(auth, t); } catch {}

function gisReady() {
  return new Promise((res) => { const chk = () => (window.google && google.accounts && google.accounts.oauth2) ? res() : setTimeout(chk, 50); chk(); });
}
// When FocusPDF is opened through its Google Apps Script link, the token comes from the user's own
// script (always signed in, no consent screens, refreshed silently in the background).
const HOSTED = window.FOCUSPDF_HOST === 'appsscript';
function hostRun() { return (window.google && window.google.script && window.google.script.run) || null; }
function hostToken() {
  return new Promise((res, rej) => {
    const run = hostRun(); if (!run) return rej(new Error('host not ready'));
    run.withSuccessHandler(res).withFailureHandler((e) => rej(new Error((e && e.message) || 'host'))).getToken();
  });
}
/* ============================== Cross-device sync (Apps Script link only) ==============================
   Open tabs, active tab, reading position per file, bookmarks and display settings are mirrored to the
   user's own Apps Script UserProperties, so the laptop, phone and tablet continue where the last one stopped. */
const SYNC_RE = /^fp_(tabs|activeTab|pos_[\w-]+|bm_[\w-]+|rv_[\w-]+|theme|warm|tr_src|tr_tl|style|web_tab|colors)$/;
const SY = { ts: {}, dirty: {}, timer: 0, applying: false, lastPull: 0, pulling: null, lastUser: Date.now(), dev: '' };
const LS_SET = Storage.prototype.setItem, LS_REM = Storage.prototype.removeItem;
if (HOSTED) {
  try { SY.ts = JSON.parse(localStorage.getItem('fp_sync_ts') || '{}') || {}; } catch {}
  SY.dev = localStorage.getItem('fp_dev') || (Math.random().toString(36).slice(2) + Date.now().toString(36));
  LS_SET.call(localStorage, 'fp_dev', SY.dev);
  const first = !localStorage.getItem('fp_sync_ts');
  Storage.prototype.setItem = function (k, v) { LS_SET.call(this, k, v); if (this === localStorage && !SY.applying && SYNC_RE.test(k)) syncMark(k, String(v)); };
  Storage.prototype.removeItem = function (k) { LS_REM.call(this, k); if (this === localStorage && !SY.applying && SYNC_RE.test(k)) syncMark(k, null); };
  if (first) { const t = Date.now() - 60000; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (SYNC_RE.test(k)) { SY.ts[k] = t; SY.dirty[k] = { v: localStorage.getItem(k), t, d: SY.dev }; } } saveSyncTs(); setTimeout(syncPush, 4000); }
  addEventListener('pagehide', () => syncPush());
  document.addEventListener('visibilitychange', () => { if (document.hidden) syncPush(); else syncFromOtherDevice('visible'); });
  addEventListener('focus', () => syncFromOtherDevice('focus'));
  for (const ev of ['pointerdown', 'keydown', 'wheel']) addEventListener(ev, () => { const idle = Date.now() - SY.lastUser; SY.lastUser = Date.now(); if (idle > 20000) syncFromOtherDevice('back'); }, { capture: true, passive: true });
  setInterval(() => { if (!document.hidden && Date.now() - SY.lastUser > 20000) syncFromOtherDevice('idle'); }, 45000);
}
function saveSyncTs() { LS_SET.call(localStorage, 'fp_sync_ts', JSON.stringify(SY.ts)); }
function syncMark(k, v) {
  const t = Math.max(Date.now(), (SY.ts[k] || 0) + 1);
  SY.ts[k] = t; SY.dirty[k] = { v, t, d: SY.dev }; saveSyncTs();
  clearTimeout(SY.timer); SY.timer = setTimeout(syncPush, 2500);
}
function syncPush() {
  clearTimeout(SY.timer);
  const ch = SY.dirty; if (!Object.keys(ch).length) return;
  const run = hostRun(); if (!run) { SY.timer = setTimeout(syncPush, 3000); return; }
  SY.dirty = {};
  const back = () => { for (const k in ch) if (!SY.dirty[k] || SY.dirty[k].t < ch[k].t) SY.dirty[k] = ch[k]; SY.timer = setTimeout(syncPush, 15000); };
  try { run.withSuccessHandler(() => {}).withFailureHandler(back).setSync(JSON.stringify(ch)); } catch { back(); }
}
// Fetch the shared state; newer values (by timestamp) replace local ones. Resolves to the changed items.
function syncPull(timeout = 6000) {
  if (!HOSTED) return Promise.resolve({});
  if (SY.pulling) return SY.pulling;
  SY.pulling = new Promise((res) => {
    const run = hostRun(); let done = false;
    const fin = (out) => { if (done) return; done = true; SY.pulling = null; res(out); };
    if (!run) return fin({});
    setTimeout(() => fin({}), timeout);
    try { run.withSuccessHandler((json) => {
      const changed = {};
      let all = {}; try { all = JSON.parse(json || '{}'); } catch {}
      SY.applying = true;
      try {
        for (const k in all) {
          if (!SYNC_RE.test(k)) continue;
          let it; try { it = JSON.parse(all[k]); } catch { continue; }
          if (!it || !(it.t > (SY.ts[k] || 0)) || (SY.dirty[k] && SY.dirty[k].t >= it.t)) continue;
          if (it.v == null) localStorage.removeItem(k); else localStorage.setItem(k, it.v);
          SY.ts[k] = it.t; changed[k] = it;
        }
      } finally { SY.applying = false; }
      saveSyncTs(); SY.lastPull = Date.now(); fin(changed);
    }).withFailureHandler(() => fin({})).getSync(); } catch { fin({}); }
  });
  return SY.pulling;
}
// Coming back to this device: take over what was opened / scrolled / edited on the other one.
async function syncFromOtherDevice(why) {
  if (!HOSTED || DEMO || !route.synced || Date.now() - SY.lastPull < 4000) return;
  syncPush();
  const ch = await syncPull();
  const other = Object.values(ch).some((it) => it.d !== SY.dev);
  if (Object.keys(ch).some((k) => k.startsWith('fp_rv_'))) rvRefresh();
  // display settings
  if (ch.fp_theme || ch.fp_warm) { PREF.theme = localStorage.getItem('fp_theme') || 'system'; PREF.warm = +(localStorage.getItem('fp_warm') || 0); applyTheme(); }
  // tabs
  if (ch.fp_tabs) {
    let list = []; try { list = JSON.parse(localStorage.getItem('fp_tabs') || '[]'); } catch {}
    const ids = list.map((t) => t.id);
    for (const t of list) if (t.id && !DOCS.find((d) => d.fileId === t.id)) DOCS.push(newDoc(t.id, t.name));
    for (const D of [...DOCS]) if (!ids.includes(D.fileId) && D !== S && !D.dirty && !D.saving && !D.loading) { if (SPLIT && SPLIT.includes(D)) continue; destroyDoc(D); D.closed = true; D.el.remove(); DOCS.splice(DOCS.indexOf(D), 1); }
    DOCS.sort((a, b) => { const ia = ids.indexOf(a.fileId), ib = ids.indexOf(b.fileId); return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib); });
    renderTabs();
  }
  // jump to the tab / page the other device was on; reload files it changed (only if nothing unsaved here)
  const act = ch.fp_activeTab && localStorage.getItem('fp_activeTab');
  const jump = act && other && DOCS.find((d) => d.fileId === act) && (S === EMPTY || S.fileId !== act || $('#viewer').classList.contains('hidden')) && !(S && S.editing);
  if (jump) { await refreshChangedDocs(true); location.hash = '#/f/' + act; return; }
  await refreshChangedDocs(false);
  if (S && S !== EMPTY && S.pages && S.pages.length && ch['fp_pos_' + S.fileId] && ch['fp_pos_' + S.fileId].d !== SY.dev && !S.editing) {
    let p = null; try { p = JSON.parse(localStorage.getItem('fp_pos_' + S.fileId)); } catch {}
    if (p) { if (p.scale && Math.abs(p.scale - S.scale) > 0.01) setScale(p.scale); scrollToPage(p.page || 0, p.frac || 0); $('#pageinput').value = currentPage() + 1; }
  }
}
async function refreshChangedDocs(leaving) {
  for (const D of DOCS) {
    if (!D.loaded || D.loading || D.dirty || D.saving || !D.rev || D.closed) continue;
    try {
      const m = await (await gfetch(`${API}/files/${D.fileId}?fields=headRevisionId&supportsAllDrives=true`)).json();
      if (!m.headRevisionId || m.headRevisionId === D.rev || D.dirty || D.saving) continue;
      const visible = !leaving && D === S && !$('#viewer').classList.contains('hidden');
      if (D === S && !visible) { D.stale = true; continue; } // reloaded when this tab is shown again
      resetDoc(D);
      if (visible) { toast('Updated from your other device'); loadDoc(D); }
    } catch {}
  }
}
async function requestToken(prompt) {
  if (HOSTED) {
    if (auth.pending) return auth.pending;
    auth.pending = (async () => {
      let lastErr;
      for (let i = 0; i < 40 && !hostRun(); i++) await new Promise((r) => setTimeout(r, 100));
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const t = await hostToken();
          auth.token = t; auth.exp = Date.now() + 50 * 60000;
          return t;
        } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1500)); }
      }
      throw lastErr;
    })().finally(() => { auth.pending = null; });
    return auth.pending;
  }
  await gisReady();
  if (!auth.client) {
    // drive.install lets FocusPDF show up in Google Drive's right-click "Open with" menu.
    const scope = CONFIG.SCOPES.includes('drive.install') ? CONFIG.SCOPES : CONFIG.SCOPES + ' https://www.googleapis.com/auth/drive.install';
    auth.client = google.accounts.oauth2.initTokenClient({ client_id: CONFIG.CLIENT_ID, scope, include_granted_scopes: true, callback: () => {} });
  }
  if (auth.pending) return auth.pending;
  auth.pending = new Promise((res, rej) => {
    auth.client.callback = (r) => {
      auth.pending = null;
      if (r.error) return rej(new Error(r.error));
      auth.token = r.access_token; auth.exp = Date.now() + (r.expires_in - 30) * 1000;
      localStorage.setItem('fp_tok', JSON.stringify({ token: auth.token, exp: auth.exp }));
      res(auth.token);
    };
    auth.client.error_callback = (e) => { auth.pending = null; rej(new Error(e && e.type || 'popup')); };
    const opts = { prompt };
    const hint = localStorage.getItem('fp_hint'); if (hint) opts.login_hint = hint;
    auth.client.requestAccessToken(opts);
  });
  return auth.pending;
}
function tokenValid() { return auth.token && Date.now() < auth.exp; }
class AuthError extends Error {}
async function getToken() {
  if (tokenValid()) return auth.token;
  if (HOSTED) { try { return await requestToken(); } catch { throw new AuthError('expired'); } }
  throw new AuthError('expired');
}
if (HOSTED) {
  // keep a fresh token at all times — no clicks, no popups
  setInterval(() => { if (auth.exp - Date.now() < 12 * 60000 && !auth.pending) requestToken().then(() => { for (const d of DOCS) if (d.saveState === 'auth') scheduleSave(0, d); }).catch(() => {}); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && auth.exp - Date.now() < 12 * 60000) requestToken().catch(() => {}); });
}
// Refresh in a user gesture shortly before expiry, so popups are not blocked.
document.addEventListener('pointerdown', () => {
  if (DEMO || HOSTED || !auth.token) return;
  if (auth.exp - Date.now() < 8 * 60000 && !auth.pending) requestToken('').then(() => { for (const d of DOCS) if (d.saveState === 'auth') scheduleSave(0, d); }).catch(() => {});
}, true);

async function gfetch(url, opts = {}) {
  const t = await getToken();
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t } });
  if (r.status === 401) {
    auth.token = null; localStorage.removeItem('fp_tok');
    if (HOSTED && !opts._retried) return gfetch(url, { ...opts, _retried: true });
    throw new AuthError('401');
  }
  if (!r.ok) { let m = r.status + ''; try { m = (await r.json()).error.message; } catch {} throw new Error(m); }
  return r;
}

/* ============================== Router ============================== */
const B = { tab: 'recent', folderStack: [{ id: 'root', name: 'My Drive' }], next: null, q: '' };
// Google Drive "Open with" sends ?state={"ids":[...],"action":"open"}: open each file as a tab.
function takeDriveState() {
  const raw = new URLSearchParams(location.search).get('state');
  if (!raw) return null;
  let st = null; try { st = JSON.parse(raw); } catch {}
  history.replaceState(null, '', location.pathname + location.hash);
  if (!st || st.action !== 'open' || !Array.isArray(st.ids)) return null;
  const ids = st.ids.filter((id) => typeof id === 'string' && /^[\w-]+$/.test(id));
  return ids.length ? ids : null;
}
async function route() {
  let h = location.hash;
  if (DEMO) { if (!route.demo) { route.demo = true; return openDemo(); } }
  else {
    if (!tokenValid() && HOSTED) { try { await requestToken(); } catch (e) { showLogin(); $('#login-msg').textContent = 'Could not connect to Google Drive (' + e.message + '). Reload the page.'; return; } }
    if (!tokenValid()) { showLogin(); return; }
    if (!localStorage.getItem('fp_email')) loadAbout();
    else $('#acct-email').textContent = localStorage.getItem('fp_email');
    if (HOSTED && !route.synced) {
      loading('Syncing with your other devices…');
      const ch = await syncPull(4000); route.synced = true; loading(false);
      rvRefresh();
      if (ch.fp_theme || ch.fp_warm) { PREF.theme = localStorage.getItem('fp_theme') || 'system'; PREF.warm = +(localStorage.getItem('fp_warm') || 0); applyTheme(); }
    }
    restoreTabs();
    const ids = takeDriveState();
    if (ids) {
      for (const id of ids) if (!DOCS.find((d) => d.fileId === id)) {
        const D = newDoc(id); DOCS.push(D);
        if (id !== ids[0]) gfetch(`${API}/files/${id}?fields=name&supportsAllDrives=true`).then((r) => r.json()).then((m) => { D.name = m.name; renderTabs(); saveTabs(); }).catch(() => {});
      }
      route.first = true;
      history.replaceState(null, '', location.pathname + '#/f/' + ids[0]);
      h = location.hash;
      renderTabs();
    }
  }
  const m = h.match(/^#\/f\/([\w-]+)/);
  if (m) { openFile(m[1]); return; }
  if (!h || h === '#' || h === '#/') {
    if (!route.first) { route.first = true; const act = localStorage.getItem('fp_activeTab'); if (act && DOCS.find((d) => d.fileId === act)) { location.hash = '#/f/' + act; return; } }
  }
  leaveViewer();
  show('browser'); renderTabs();
  if (!DEMO) loadList();
}
window.addEventListener('hashchange', route);

function showLogin() {
  show('login');
  const email = localStorage.getItem('fp_email');
  $('#btn-login').textContent = email ? 'Continue as ' + email : 'Sign in with Google';
  $('#login-msg').textContent = '';
}
$('#btn-login').onclick = async () => {
  try {
    await requestToken(localStorage.getItem('fp_email') ? '' : 'consent');
    await loadAbout();
    route();
  } catch (e) { $('#login-msg').textContent = 'Sign-in failed (' + e.message + '). Please try again.'; }
};
$('#btn-logout').onclick = () => {
  if (auth.token && window.google) google.accounts.oauth2.revoke(auth.token, () => {});
  auth.token = null; localStorage.removeItem('fp_tok'); localStorage.removeItem('fp_email'); localStorage.removeItem('fp_hint');
  showLogin();
};
async function loadAbout() {
  try {
    const r = await (await gfetch(API + '/about?fields=user(emailAddress,displayName)')).json();
    localStorage.setItem('fp_email', r.user.emailAddress); localStorage.setItem('fp_hint', r.user.emailAddress);
    $('#acct-email').textContent = r.user.emailAddress;
  } catch {}
}

/* ============================== File browser ============================== */
const FOLDER = 'application/vnd.google-apps.folder';
const TYPES = `(mimeType='application/pdf' or mimeType='${FOLDER}')`;
document.querySelectorAll('.tab').forEach((t) => t.onclick = () => { B.tab = t.dataset.tab; B.q = ''; $('#search').value = ''; if (B.tab === 'drive') B.folderStack = B.folderStack.slice(0, 1); loadList(); });
let searchT;
$('#search').oninput = () => { clearTimeout(searchT); searchT = setTimeout(() => { B.q = $('#search').value.trim(); loadList(); }, 350); };
$('#btn-more').onclick = () => loadList(true);

async function loadList(more = false) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', !B.q && t.dataset.tab === B.tab));
  const list = $('#list');
  if (!more) { list.innerHTML = '<div class="empty">Loading…</div>'; B.next = null; }
  let q, orderBy;
  if (B.q) { q = `name contains '${B.q.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and trashed=false and ${TYPES}`; orderBy = 'modifiedTime desc'; }
  else if (B.tab === 'recent') { q = "mimeType='application/pdf' and trashed=false"; orderBy = 'viewedByMeTime desc'; }
  else if (B.tab === 'shared') { q = `sharedWithMe and trashed=false and ${TYPES}`; orderBy = 'folder,name_natural'; }
  else { const f = B.folderStack[B.folderStack.length - 1]; q = `'${f.id}' in parents and trashed=false and ${TYPES}`; orderBy = 'folder,name_natural'; }
  renderCrumbs();
  const p = new URLSearchParams({ q, orderBy, pageSize: '100', fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,viewedByMeTime)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  if (more && B.next) p.set('pageToken', B.next);
  try {
    const r = await (await gfetch(API + '/files?' + p)).json();
    if (!more) list.innerHTML = '';
    B.next = r.nextPageToken || null;
    $('#list-more').classList.toggle('hidden', !B.next);
    if (!r.files.length && !more) list.innerHTML = '<div class="empty">No PDF files here</div>';
    for (const f of r.files) list.appendChild(itemEl(f));
  } catch (e) {
    if (e instanceof AuthError) return showLogin();
    list.innerHTML = `<div class="empty">Error: ${esc(e.message)}</div>`;
  }
}
function renderCrumbs() {
  const c = $('#crumbs');
  if (B.q) { c.textContent = 'Search results for: ' + B.q; return; }
  if (B.tab !== 'drive') { c.textContent = ''; return; }
  c.innerHTML = '';
  B.folderStack.forEach((f, i) => {
    if (i) c.appendChild(document.createTextNode(' › '));
    const a = document.createElement('a'); a.textContent = f.name;
    a.onclick = () => { B.folderStack = B.folderStack.slice(0, i + 1); loadList(); };
    c.appendChild(a);
  });
}
function itemEl(f) {
  const el = document.createElement('div'); el.className = 'item';
  const isF = f.mimeType === FOLDER;
  el.innerHTML = `<div class="ic ${isF ? 'folder' : 'pdf'}">${isF ? '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>' : 'PDF'}</div>
    <div class="meta"><div class="nm" title="${esc(f.name)}">${esc(f.name)}</div><div class="sub">${isF ? 'Folder' : fmtSize(f.size) + ' · ' + fmtDate(f.modifiedTime)}</div></div>`;
  el.onclick = () => {
    if (isF) { if (B.tab !== 'drive' || B.q) { B.tab = 'drive'; B.q = ''; $('#search').value = ''; B.folderStack = B.folderStack.slice(0, 1); } B.folderStack.push({ id: f.id, name: f.name }); loadList(); }
    else location.hash = '#/f/' + f.id;
  };
  return el;
}

/* ============================== Theme & eye comfort ============================== */
let NIGHT = false;
const PREF = { theme: localStorage.getItem('fp_theme') || 'system', warm: +(localStorage.getItem('fp_warm') || 0) };
const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
// Sunrise/sunset (NOAA "sunrise equation", accurate to ~1 min). Location defaults to Amman.
const SUNLOC = (() => { try { const j = JSON.parse(localStorage.getItem('fp_sunloc') || 'null'); if (j && isFinite(j.lat)) return j; } catch {} return { lat: 31.95, lng: 35.93, name: 'Amman' }; })();
function sunTimes(day, lat, lng) {
  const rad = Math.PI / 180, J2000 = 2451545;
  const toJ = (d) => d.valueOf() / 86400000 - 0.5 + 2440588, fromJ = (j) => new Date((j + 0.5 - 2440588) * 86400000);
  const noonLocal = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12);
  const n = Math.round(toJ(noonLocal) - J2000 - 0.0009 + lng / 360);
  const Js = J2000 + 0.0009 - lng / 360 + n;
  const M = (357.5291 + 0.98560028 * (Js - J2000)) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 180 + 102.9372) % 360;
  const Jt = Js + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.44 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  if (cosH > 1) return { rise: null, set: null, polar: 'night' };
  if (cosH < -1) return { rise: null, set: null, polar: 'day' };
  const H = Math.acos(cosH) / rad / 360;
  return { rise: fromJ(Jt - H), set: fromJ(Jt + H) };
}
function sunIsUp(now = new Date()) {
  const t = sunTimes(now, SUNLOC.lat, SUNLOC.lng);
  if (t.polar) return t.polar === 'day';
  return now >= t.rise && now < t.set;
}
function hm(d) { return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'; }
function updateSunNote() {
  const el = $('#sun-note'); if (!el) return;
  const t = sunTimes(new Date(), SUNLOC.lat, SUNLOC.lng);
  el.textContent = 'Today in ' + SUNLOC.name + ': Light from sunrise ' + hm(t.rise) + ', Dark from sunset ' + hm(t.set) + '.';
  el.classList.toggle('hidden', PREF.theme !== 'sun');
}
setInterval(() => { if (PREF.theme === 'sun') applyTheme(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && PREF.theme === 'sun') applyTheme(); });
function applyTheme() {
  const night = PREF.theme === 'dark' || (PREF.theme === 'system' && darkMQ.matches) || (PREF.theme === 'sun' && !sunIsUp());
  updateSunNote();
  document.documentElement.dataset.theme = night ? 'dark' : 'light';
  $('#warm').style.opacity = [0, 0.16, 0.28, 0.4][PREF.warm] || 0;
  document.querySelectorAll('#settings [data-theme]').forEach((b) => b.classList.toggle('on', b.dataset.theme === PREF.theme));
  document.querySelectorAll('#settings [data-warm]').forEach((b) => b.classList.toggle('on', +b.dataset.warm === PREF.warm));
  if (night !== NIGHT) {
    NIGHT = night;
    if (typeof S !== 'undefined' && S.pages) for (const P of S.pages) { if (P.visible) renderPage(P); }
  }
}
darkMQ.addEventListener('change', applyTheme);
$('#btn-settings').onclick = (e) => { e.stopPropagation(); $('#settings').classList.toggle('hidden'); };
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#settings') && !e.target.closest('#btn-settings')) $('#settings').classList.add('hidden'); });
$('#settings').addEventListener('click', (e) => {
  const t = e.target.closest('[data-theme]'); const w = e.target.closest('[data-warm]');
  if (t) { PREF.theme = t.dataset.theme; localStorage.setItem('fp_theme', PREF.theme); }
  if (w) { PREF.warm = +w.dataset.warm; localStorage.setItem('fp_warm', PREF.warm); }
  applyTheme();
});

/* ============================== Viewer state / tabs ============================== */
function newDoc(id, name) {
  const el = document.createElement('div'); el.className = 'pages'; el.style.display = 'none'; el._D = null;
  $('#pages').appendChild(el);
  return {
    fileId: id, name: name || '', el, scrollTop: 0, loaded: false, loading: false, closed: false,
    pdf: null, pages: [], scale: 1, fit: true, tool: 'pointer', stylus: false, lastPos: null,
    annots: [], images: new Map(), textImgCache: new Map(),
    doc: null, docReady: null, readOnly: false, rev: null, banner: null,
    undo: [], redo: [], sel: null, dirty: false, saving: false, saveState: 'saved', saveTimer: null,
    lastSaveMs: 1500, observer: null, loadToken: 0, flushWaiters: [],
    texts: [], outline: undefined, thumbsEl: null, outlineEl: null,
  };
}
const DOCS = [];
const EMPTY = newDoc(null);
let SPLIT = null; let PENDING_SPLIT = null;
let S = EMPTY;
window.__S = S;
const TOOLSTYLE = JSON.parse(localStorage.getItem('fp_style') || 'null') || {
  pen: { color: '#1f2328', width: 2 },
  hl: { color: '#ffe24a', width: 14 },
  text: { color: '#1f2328', width: 14 },
};
if (!TOOLSTYLE.ul) TOOLSTYLE.ul = { color: '#e53935', width: 1.2 };
if (TOOLSTYLE.ul.width === 1) TOOLSTYLE.ul.width = 1.2;
if (!TOOLSTYLE.hl.hf) TOOLSTYLE.hl.hf = 1;
if (!TOOLSTYLE.shape) TOOLSTYLE.shape = { kind: 'arrow' };
if (!TOOLSTYLE.shared) { TOOLSTYLE.shared = 1; TOOLSTYLE.hl.color = '#ffd23f'; TOOLSTYLE.ul.color = '#ffd23f'; }
const PALETTE = {
  pen: ['#1f2328', '#e53935', '#1e63d6', '#16a34a', '#8e24aa'],
  text: ['#1f2328', '#e53935', '#1e63d6', '#16a34a'],
};
// Highlight and underline share one set of colours (and the current colour), so a phrase can be
// highlighted and underlined in the same colour. Colours readable both as a highlight and as a line.
PALETTE.hl = PALETTE.ul = ['#ffd23f', '#4cc764', '#ff6fae', '#3f9bff', '#ff8a3d', '#e53935'];
// Custom colours picked with "+" (any colour), remembered and shown after the main ones.
let CUSTOM = []; try { CUSTOM = JSON.parse(localStorage.getItem('fp_colors') || '[]') || []; } catch {}
function paletteFor(k) { const base = PALETTE[k] || []; return [...base, ...CUSTOM.filter((c) => !base.includes(c))]; }
function rememberColor(c) { c = c.toLowerCase(); CUSTOM = [c, ...CUSTOM.filter((x) => x !== c)].slice(0, 5); localStorage.setItem('fp_colors', JSON.stringify(CUSTOM)); }
function setToolColor(k, c) { TOOLSTYLE[k].color = c; if (k === 'hl' || k === 'ul') { TOOLSTYLE.hl.color = c; TOOLSTYLE.ul.color = c; } persistStyle(); }
// "+" button: opens the browser's full colour picker (spectrum, hex code, brightness) next to the button.
const COLORIN = Object.assign(document.createElement('input'), { type: 'color' });
COLORIN.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0';
document.body.appendChild(COLORIN);
function plusSwatch(cur, onPick) {
  const b = document.createElement('button'); b.className = 'sw sw-plus'; b.title = 'Any colour…'; b.textContent = '+';
  const open = (e) => {
    e.preventDefault(); e.stopPropagation();
    const r = b.getBoundingClientRect(); COLORIN.style.left = r.left + 'px'; COLORIN.style.top = r.bottom + 'px';
    COLORIN.value = /^#[0-9a-f]{6}$/i.test(cur || '') ? cur : '#ffd23f';
    COLORIN.onchange = () => { const c = COLORIN.value.toLowerCase(); rememberColor(c); onPick(c); };
    COLORIN.click();
  };
  b.onpointerdown = open; b.onclick = (e) => e.preventDefault();
  return b;
}
const WIDTHS = { pen: [1.2, 2, 3.5], hl: [9, 14, 22], text: [11, 14, 20] };

/* ---------- open / close ---------- */
async function downloadWithProgress(url, size, onp) {
  const t = await getToken();
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + t } });
  if (r.status === 401) throw new AuthError('401');
  if (!r.ok) throw new Error('download ' + r.status);
  const total = +size || +r.headers.get('content-length') || 0;
  if (!r.body || !total) return new Uint8Array(await r.arrayBuffer());
  const out = new Uint8Array(total); let got = 0; const rd = r.body.getReader();
  let chunks = null;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    if (!chunks && got + value.length <= total) out.set(value, got);
    else { if (!chunks) chunks = [out.slice(0, got)]; chunks.push(value); }
    got += value.length; onp(Math.min(1, got / total));
  }
  if (chunks) { const all = new Uint8Array(got); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; } return all; }
  return got === total ? out : out.slice(0, got);
}
function loading(text, frac) {
  const el = $('#loading');
  if (text === false) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden'); $('#loading-text').textContent = text;
  $('#loading-bar').parentElement.style.visibility = frac == null ? 'hidden' : 'visible';
  $('#loading-bar').style.width = ((frac || 0) * 100) + '%';
}

function saveTabs() {
  if (DEMO) return;
  localStorage.setItem('fp_tabs', JSON.stringify(DOCS.map((d) => ({ id: d.fileId, name: d.name }))));
  localStorage.setItem('fp_activeTab', S !== EMPTY ? S.fileId : '');
}
function restoreTabs() {
  if (restoreTabs.done) return; restoreTabs.done = true;
  try { for (const t of JSON.parse(localStorage.getItem('fp_tabs') || '[]')) if (t.id && !DOCS.find((d) => d.fileId === t.id)) DOCS.push(newDoc(t.id, t.name)); } catch {}
  renderTabs();
}
function renderTabs() {
  const bar = $('#tabbar-tabs'); bar.innerHTML = '';
  const inViewer = !$('#viewer').classList.contains('hidden');
  $('#tab-home').classList.toggle('active', !inViewer);
  for (const D of DOCS) {
    const inSplit = inViewer && SPLIT && SPLIT.includes(D);
    const t = document.createElement('div'); t.className = 'ftab' + (inViewer && (D === S || inSplit) ? ' active' : '') + (inSplit ? ' insplit' : '');
    t.title = D.name || 'Loading…';
    const dot = D.saving ? '<span class="tdot saving"></span>' : D.dirty ? '<span class="tdot"></span>' : '';
    t.innerHTML = `<svg viewBox="0 0 24 24" class="ticon"><path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z"/><path d="M14 3v6h6"/></svg><span class="tname">${esc(D.name || 'Loading…')}</span>${dot}<button class="tclose" title="Close tab">×</button>`;
    t.onclick = (e) => { if (e.target.closest('.tclose')) return; location.hash = '#/f/' + D.fileId; };
    t.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); closeTab(D); } };
    t.querySelector('.tclose').onclick = (e) => { e.stopPropagation(); closeTab(D); };
    bar.appendChild(t);
  }
}
$('#tab-home').onclick = () => { location.hash = '#/'; };
$('#tab-new').onclick = () => { location.hash = '#/'; setTimeout(() => $('#search').focus(), 50); };

function stashActive() {
  if (S === EMPTY) return;
  if (S.editing) S.editing.commit();
  closeNote(); hideSelMenu(); clearSel();
  if (S.pages.length && S.el.style.display !== 'none') savePos();
}
function showDocs(list) {
  for (const d of DOCS) if (!list.includes(d) && d.el.style.display !== 'none') { d.scrollTop = d.el.scrollTop; d.el.style.display = 'none'; }
  for (const d of list) if (d.el.style.display === 'none') { d.el.style.display = ''; d.el.scrollTop = d.scrollTop; }
  $('#pages').classList.toggle('split', !!SPLIT && list.length > 1);
  for (const d of DOCS) d.el.classList.toggle('focus', !!SPLIT && d === S);
}
function leaveViewer() {
  if ($('#viewer').classList.contains('hidden')) return;
  setReading(false);
  stashActive();
  showDocs([]);
  S = EMPTY; window.__S = S; document.title = 'FocusPDF';
  saveTabs();
}
function activate(D) {
  if (S === D && !$('#viewer').classList.contains('hidden')) return true;
  if (S.loading && S !== D && !(SPLIT && SPLIT.includes(D) && SPLIT.includes(S))) { toast('Wait until this file finishes opening'); return false; }
  if (SPLIT && !SPLIT.includes(D)) SPLIT = null;
  const tool = S.tool, stylus = S.stylus;
  stashActive();
  S = D; window.__S = S;
  if (tool) D.tool = tool; D.stylus = D.stylus || stylus;
  show('viewer');
  showDocs(SPLIT ? SPLIT : [D]);
  $('#fname').textContent = D.name; document.title = (D.name || 'FocusPDF') + ' — FocusPDF';
  renderBanner(); updateUndo(); updateZoomLabel();
  $('#pagecount').textContent = D.pages.length ? '/ ' + D.pages.length : '';
  setStatus(D.saveState, null, D);
  setTool(D.tool || 'pointer');
  $('#pageinput').value = D.pages.length ? currentPage() + 1 : '';
  loading(D.loading ? D.loadMsg || 'Opening file…' : false);
  refitVisible();
  saveTabs(); renderTabs(); renderSidebar(); onDocSwitchFind(); updateBookmarkBtn();
  return true;
}
// Re-fit "fit width" docs whose pane width changed (split on/off, window resize, sidebar).
function refitVisible() {
  const prev = S;
  for (const d of (SPLIT && SPLIT.includes(S) ? SPLIT : [S])) {
    if (d === EMPTY || !d.fit || !d.pages.length || d.lastWidth === d.el.clientWidth || !d.el.clientWidth) continue;
    S = d; try { setScale(d.fit === 'w' ? fitWidthScale() : Math.min(1.5, fitScale(d.pages[currentPage()].w)), true); } finally { S = prev; }
  }
  updateZoomLabel();
}
async function openFile(id) {
  let D = DOCS.find((d) => d.fileId === id);
  if (!D) { D = newDoc(id); DOCS.push(D); }
  if (PENDING_SPLIT && !PENDING_SPLIT.closed && PENDING_SPLIT !== D) { SPLIT = [PENDING_SPLIT, D]; }
  PENDING_SPLIT = null; $('#split-hint').classList.add('hidden');
  if (!activate(D)) { location.hash = S !== EMPTY ? '#/f/' + S.fileId : '#/'; return; }
  if (D.stale && !D.dirty && !D.saving && !D.loading) { D.stale = false; resetDoc(D); toast('Updated from your other device'); }
  if (!D.loaded && !D.loading) await loadDoc(D);
}
async function closeTab(D) {
  if (D.loading) { toast('Wait until this file finishes opening'); return; }
  if (D === S && S.editing) S.editing.commit();
  if (D.dirty || D.saving) {
    if (D === S) loading('Saving before closing…');
    await flushSave(D);
    if (D === S) loading(false);
    if (D.dirty) { const v = await modal('Changes in "' + D.name + '" could not be saved. Close anyway?', [['Keep open', 0, 'primary'], ['Close and discard', 1, 'danger']]); if (!v) return; }
  }
  const i = DOCS.indexOf(D);
  const wasActive = D === S && !$('#viewer').classList.contains('hidden');
  let other = null;
  if (SPLIT && SPLIT.includes(D)) { other = SPLIT.find((d) => d !== D); SPLIT = null; }
  if (D === S) { if (D.pages.length) savePos(); S = EMPTY; window.__S = S; }
  destroyDoc(D); D.closed = true; D.el.remove();
  DOCS.splice(i, 1);
  saveTabs();
  if (wasActive) {
    const next = other || DOCS[i] || DOCS[i - 1];
    location.hash = next ? '#/f/' + next.fileId : '#/';
  } else if (other && other === S) { showDocs([S]); refitVisible(); }
  renderTabs();
}
function destroyDoc(D) {
  if (D.pdf) { try { D.pdf.destroy(); } catch {} }
  if (D.observer) D.observer.disconnect();
  clearTimeout(D.saveTimer);
}
function resetDoc(D) {
  destroyDoc(D);
  Object.assign(D, { pdf: null, pages: [], annots: [], images: new Map(), textImgCache: new Map(), doc: null, docReady: null, readOnly: false, banner: null, undo: [], redo: [], sel: null, dirty: false, saving: false, rev: null, loaded: false });
  D.el.innerHTML = ''; D.texts = []; D.outline = undefined; D.thumbsEl = null; D.outlineEl = null;
  if (D === S) { renderBanner(); updateUndo(); closeNote(); }
}

async function loadDoc(D) {
  D.loading = true;
  const tok = ++D.loadToken;
  loading('Opening file…');
  try {
    if (DEMO) {
      D.name = D.fileId + '.pdf'; $('#fname').textContent = D.name;
      const bytes = new Uint8Array(await (await fetch('demo.pdf')).arrayBuffer());
      await loadBytes(bytes, tok);
    } else {
      const meta = await (await gfetch(`${API}/files/${D.fileId}?fields=id,name,size,mimeType,headRevisionId,capabilities(canEdit)&supportsAllDrives=true`)).json();
      if (tok !== D.loadToken) return;
      D.name = meta.name; D.rev = meta.headRevisionId; $('#fname').textContent = meta.name; document.title = meta.name + ' — FocusPDF';
      D.readOnly = !(meta.capabilities && meta.capabilities.canEdit);
      saveTabs(); renderTabs();
      const bytes = await downloadWithProgress(`${API}/files/${D.fileId}?alt=media&supportsAllDrives=true`, meta.size, (p) => loading('Downloading… ' + Math.round(p * 100) + '%', p));
      if (tok !== D.loadToken) return;
      gfetch(`${API}/files/${D.fileId}?supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ viewedByMeTime: new Date().toISOString() }) }).catch(() => {});
      await loadBytes(bytes, tok);
    }
    D.loaded = true;
    Promise.resolve(D.docReady).then(() => { if (!D.closed && tok === D.loadToken) { rvSyncDoc(D); rvAfterLoad(D); } }).catch(() => {});
  } catch (e) {
    if (tok !== D.loadToken) return;
    D.loading = false; loading(false);
    if (e instanceof AuthError) { showLogin(); return; }
    await modal('Could not open the file: ' + e.message, [['Close tab', 1, 'primary']]);
    closeTab(D);
    return;
  } finally { D.loading = false; }
  renderTabs();
}

async function loadBytes(bytes, tok) {
  const D = S;
  const marked = hasMarker(bytes);
  if (!marked) {
    loading('Rendering…');
    await initPdfJs(bytes.slice());
    loading(false);
    D.docReady = openDoc(bytes).then(async (r) => {
      if (tok !== D.loadToken || D.closed) return;
      D.doc = r.doc;
      if (r.encrypted) setReadOnly('This file is encrypted, so editing is not available.', false, D);
      if (r.found) { // annotations hidden in compressed objects — rebuild display from clean base
        D.annots = r.annots.map((l) => l || []);
        for (const [k, im] of r.images) { D.images.set(k, im); bitmapFor(im).then((bmp) => { im.bmp = bmp; if (D === S) redrawAll(); }).catch(() => {}); }
        const base = await r.doc.save(saveOpts());
        if (tok === D.loadToken && D === S) await initPdfJs(base, true);
      }
    }).catch((e) => { console.error(e); setReadOnly('Could not prepare this file for editing (' + e.message + '). Read-only mode.', false, D); });
  } else {
    loading('Loading annotations…');
    const r = await openDoc(bytes);
    if (tok !== D.loadToken) return;
    D.doc = r.doc; D.docReady = Promise.resolve();
    await applyLoaded(r);
    const base = await r.doc.save(saveOpts());
    if (tok !== D.loadToken) return;
    await initPdfJs(base);
    loading(false);
    if (r.encrypted) setReadOnly('This file is encrypted, so editing is not available.', false, D);
  }
  if (D.readOnly && !DEMO) setReadOnly('You have view-only access to this file, so changes cannot be saved.', true, D);
  setStatus(D.readOnly ? 'ro' : 'saved', null, D);
}

async function applyLoaded(r) {
  const D = S;
  D.annots = r.annots.map((l) => l || []);
  for (const [k, im] of r.images) {
    D.images.set(k, im);
    bitmapFor(im).then((bmp) => { im.bmp = bmp; if (D === S) redrawAll(); }).catch(() => {});
  }
}
async function bitmapFor(im) {
  if (im.kind === 'jpeg') return createImageBitmap(new Blob([im.data], { type: 'image/jpeg' }));
  const rgb = pako.inflate(im.data); const a = im.alpha ? pako.inflate(im.alpha) : null;
  const px = new Uint8ClampedArray(im.w * im.h * 4);
  for (let i = 0, j = 0, k = 0; i < px.length; i += 4, j += 3, k++) { px[i] = rgb[j]; px[i + 1] = rgb[j + 1]; px[i + 2] = rgb[j + 2]; px[i + 3] = a ? a[k] : 255; }
  return createImageBitmap(new ImageData(px, im.w, im.h));
}

function setReadOnly(msg, offerCopy, D = S) {
  D.readOnly = true; D.banner = { msg, offerCopy };
  if (D === S) renderBanner();
  setStatus('ro', null, D);
}
function renderBanner() {
  const b = $('#banner'); const info = S.banner;
  if (!info) { b.classList.add('hidden'); b.innerHTML = ''; return; }
  b.classList.remove('hidden'); b.innerHTML = '';
  const span = document.createElement('span'); span.textContent = info.msg; b.appendChild(span);
  if (info.offerCopy) {
    const D = S;
    const btn = document.createElement('button'); btn.className = 'btn small primary'; btn.textContent = 'Make a copy in My Drive and edit it';
    btn.onclick = async () => {
      try {
        const r = await (await gfetch(`${API}/files/${D.fileId}/copy?supportsAllDrives=true&fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: D.name, parents: ['root'] }) })).json();
        toast('Copy created in My Drive'); location.hash = '#/f/' + r.id;
      } catch (e) { toast('Copy failed: ' + e.message); }
    };
    b.appendChild(btn);
  }
}

$('#btn-back').onclick = () => { location.hash = '#/'; };
window.addEventListener('beforeunload', (e) => {
  if (S !== EMPTY && S.pages.length && !$('#viewer').classList.contains('hidden')) savePos();
  if (DOCS.some((d) => d.dirty || d.saving)) { for (const d of DOCS) if (d.dirty) flushSave(d); e.preventDefault(); e.returnValue = ''; }
});

let posT;
document.addEventListener('scroll', (e) => { if (S && S.el && e.target === S.el) { clearTimeout(posT); posT = setTimeout(savePos, 400); } }, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => { if (document.hidden && S && S.pages && S.pages.length && !$('#viewer').classList.contains('hidden')) savePos(); });
function savePos() {
  if (!S.fileId || !S.pages.length) return;
  localStorage.setItem('fp_pos_' + S.fileId, JSON.stringify({ page: currentPage(), scale: S.fit ? 0 : S.scale, frac: pageFrac(), ...(S.fit === 'w' ? { fw: 1 } : {}) }));
}

/* ---------- pdf.js pages ---------- */
async function initPdfJs(data, keepPos) {
  const D = S;
  const prevPage = keepPos ? currentPage() : null;
  if (S.pdf) { try { S.pdf.destroy(); } catch {} }
  if (S.observer) S.observer.disconnect();
  S.el.innerHTML = ''; S.texts = []; S.outline = undefined; S.thumbsEl = null; S.outlineEl = null;
  S.pages = [];
  S.pdf = await pdfjsLib.getDocument({ data, cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/cmaps/', cMapPacked: true, standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/standard_fonts/', isEvalSupported: false }).promise;
  const n = S.pdf.numPages;
  while (S.annots.length < n) S.annots.push([]);
  const first = await S.pdf.getPage(1);
  const vp1 = first.getViewport({ scale: 1 });
  const saved = !keepPos && JSON.parse(localStorage.getItem('fp_pos_' + S.fileId) || 'null');
  if (saved && saved.scale) { S.fit = false; S.scale = saved.scale; }
  else if (saved && saved.fw) { S.fit = 'w'; S.scale = Math.max(0.3, Math.min(6, (S.el.clientWidth - 2) / vp1.width)); }
  else if (!keepPos) { S.fit = true; S.scale = Math.min(1.5, fitScale(vp1.width)); }
  S.observer = new IntersectionObserver(onIntersect, { root: S.el, rootMargin: '150% 0px' });
  for (let i = 0; i < n; i++) {
    const P = { i, D, pdf: S.pdf, page: null, vp: i === 0 ? vp1 : null, w: vp1.width, h: vp1.height, rendered: false, rendering: null, visible: false };
    P.el = document.createElement('div'); P.el.className = 'page'; P.el.dataset.i = i; P.el._P = P;
    P.canvas = document.createElement('canvas'); P.canvas.className = 'pdf';
    P.hlc = document.createElement('canvas'); P.hlc.className = 'hlc';
    P.text = document.createElement('div'); P.text.className = 'textLayer';
    P.ink = document.createElement('canvas'); P.ink.className = 'ink';
    P.notes = document.createElement('div'); P.notes.className = 'notes';
    P.find = document.createElement('div'); P.find.className = 'findlayer';
    P.el.append(P.canvas, P.hlc, P.find, P.text, P.ink, P.notes);
    if (i === 0) P.page = first;
    S.pages.push(P); sizePage(P); D.el.appendChild(P.el);
    S.observer.observe(P.el);
  }
  D.lastWidth = D.el.clientWidth;
  if (D === S) renderSidebar();
  $('#pagecount').textContent = '/ ' + n; $('#pageinput').value = 1;
  updateZoomLabel(); if (D === S) updateBookmarkBtn();
  // fetch the true size of every page in the background
  (async () => {
    const pdf = D.pdf;
    for (let i = 1; i < n; i++) {
      if (D.pdf !== pdf || D.closed) return;
      const pg = await pdf.getPage(i + 1); const P = D.pages[i]; if (!P) return;
      P.page = pg; P.vp = pg.getViewport({ scale: 1 });
      if (P.vp.width !== P.w || P.vp.height !== P.h) { P.w = P.vp.width; P.h = P.vp.height; sizePage(P, D.scale); }
    }
  })();
  const target = keepPos ? prevPage : (saved ? saved.page : 0);
  if (target) requestAnimationFrame(() => scrollToPage(target, saved ? saved.frac : 0));
}
function fitScale(w) { const avail = S.el.clientWidth - 32; return Math.max(0.3, Math.min(2.2, avail / w)); }
// "Fit width" button: widest page touches both edges of the pane — biggest zoom with no sideways scrolling.
function fitWidthScale() {
  const w = Math.max(...S.pages.map((p) => p.w || 0)) || 600;
  return Math.max(0.3, Math.min(6, (S.el.clientWidth - 2) / w));
}
function fitWidth() { if (!S.pages || !S.pages.length) return; S.fit = 'w'; setScale(fitWidthScale(), true); S.lastWidth = S.el.clientWidth; updateZoomLabel(); savePos && savePos(); }
function sizePage(P, sc = S.scale) { P.el.style.width = Math.round(P.w * sc) + 'px'; P.el.style.height = Math.round(P.h * sc) + 'px'; }
function onIntersect(entries) {
  for (const e of entries) {
    const P = e.target._P; if (!P) continue;
    P.visible = e.isIntersecting;
    if (e.isIntersecting) renderPage(P); else unrenderPage(P);
  }
}
async function ensurePage(P) { if (!P.page) { P.page = await P.pdf.getPage(P.i + 1); P.vp = P.page.getViewport({ scale: 1 }); } return P.page; }

async function renderPage(P) {
  const D = P.D;
  if (P.rendered && P.renderedScale === D.scale && P.night === NIGHT) return;
  if (P.rendering) { P.rerender = true; return; }
  const pdf = D.pdf;
  P.rendering = true;
  try {
    const page = await ensurePage(P);
    if (D.pdf !== pdf) return;
    const scale = D.scale;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const area = P.w * P.h * scale * scale;
    if (area * dpr * dpr > 14e6) dpr = Math.max(0.5, Math.sqrt(14e6 / area));
    const vp = page.getViewport({ scale: scale * dpr });
    const c = document.createElement('canvas'); c.className = 'pdf';
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const task = page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp });
    P.task = task;
    await task.promise;
    const night = NIGHT;
    let out = c;
    if (night) { out = await nightify(c, P, scale * dpr); out.className = 'pdf'; }
    if (D.pdf !== pdf || !P.visible) { out.width = 0; return; }
    P.el.replaceChild(out, P.canvas); P.canvas.width = 0; P.canvas = out;
    P.dpr = dpr; P.rendered = true; P.renderedScale = scale; P.night = night;
    for (const cv of [P.hlc, P.ink]) { cv.width = out.width; cv.height = out.height; }
    drawPage(P);
    renderNotes(P); drawFind(P);
    // text layer
    TEXTLAYERS.delete(P.text); P.text.innerHTML = ''; P.text.style.setProperty('--scale-factor', scale);
    const tl = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: P.text, viewport: page.getViewport({ scale }) });
    tl.render().then(() => { if (!P.rendered) return; const end = document.createElement('div'); end.className = 'endOfContent'; P.text.append(end); TEXTLAYERS.set(P.text, end); }).catch(() => {});
  } catch (e) {
    if (e && e.name !== 'RenderingCancelledException') console.warn('render', e);
  } finally {
    P.rendering = false;
    if (P.rerender) { P.rerender = false; if (P.visible) renderPage(P); }
  }
}
/* ---------- smooth text selection (same technique as Firefox's PDF viewer) ---------- */
const TEXTLAYERS = new Map();
let prevSelRange = null;
function resetEnd(end, layer) { layer.append(end); end.style.width = ''; end.style.height = ''; end.classList.remove('active'); }
let LASTPT = 'mouse';
document.addEventListener('pointerdown', (e) => {
  LASTPT = e.pointerType || 'mouse';
  if (e.pointerType === 'touch') return; // phones/tablets: the browser's own long-press selection handles text
  const layer = e.target.closest && e.target.closest('.textLayer');
  if (layer && !e.shiftKey && e.button === 0) { const sel = getSelection(); if (sel && !sel.isCollapsed) sel.removeAllRanges(); }
  if (layer && TEXTLAYERS.has(layer)) TEXTLAYERS.get(layer).classList.add('active');
}, true);
document.addEventListener('pointerup', () => { TEXTLAYERS.forEach(resetEnd); });
document.addEventListener('pointercancel', () => { TEXTLAYERS.forEach(resetEnd); });
// Touch: after a long-press selects a word (or the handles are dragged), show FocusPDF's menu under it.
let touchSelT = 0;
document.addEventListener('selectionchange', () => {
  if (LASTPT !== 'touch') return;
  clearTimeout(touchSelT);
  touchSelT = setTimeout(() => {
    if (S.tool !== 'pointer' && S.tool !== 'ul' && S.tool !== 'hl') return;
    const sel = getSelection();
    if (!sel || sel.isCollapsed) { hideSelMenu(); return; }
    if (S.tool === 'ul' && !S.readOnly) { annotateSelection('ul'); return; }
    showSelMenu();
  }, 450);
});
document.addEventListener('selectionchange', () => {
  const sel = document.getSelection();
  if (!sel || sel.rangeCount === 0) { TEXTLAYERS.forEach(resetEnd); prevSelRange = null; return; }
  const range = sel.getRangeAt(0);
  for (const [layer, end] of TEXTLAYERS) { if (range.intersectsNode(layer)) end.classList.add('active'); else resetEnd(end, layer); }
  const modifyStart = prevSelRange && (range.compareBoundaryPoints(Range.END_TO_END, prevSelRange) === 0 || range.compareBoundaryPoints(Range.START_TO_END, prevSelRange) === 0);
  let anchor = modifyStart ? range.startContainer : range.endContainer;
  if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
  const layer = anchor && anchor.parentElement && anchor.parentElement.closest('.textLayer');
  const end = layer && TEXTLAYERS.get(layer);
  if (end && anchor !== end) {
    end.style.width = layer.style.width; end.style.height = layer.style.height;
    anchor.parentElement.insertBefore(end, modifyStart ? anchor : anchor.nextSibling);
  }
  prevSelRange = range.cloneRange();
});
// Double-click selects the whole word, even when the PDF splits a word across several text pieces.
const WORDCH = /[\p{L}\p{N}_'’\-]/u;
document.addEventListener('dblclick', (e) => {
  if (S.editing) return; // double-click opened a text box for editing: don't select the page's word underneath
  const span = e.target.closest && e.target.closest('.textLayer span');
  if (!span) return;
  const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(e.clientX, e.clientY) : null;
  const cr = pos ? null : (document.caretRangeFromPoint && document.caretRangeFromPoint(e.clientX, e.clientY));
  let node = pos ? pos.offsetNode : cr && cr.startContainer, off = pos ? pos.offset : cr && cr.startOffset;
  if (!node || node.nodeType !== Node.TEXT_NODE || !node.parentElement.closest('.textLayer')) { node = span.firstChild; off = 0; if (!node) return; }
  const layer = node.parentElement.closest('.textLayer');
  const nodes = [...layer.querySelectorAll('span')].map((sp) => sp.firstChild).filter((n) => n && n.nodeType === Node.TEXT_NODE);
  let ni = nodes.indexOf(node); if (ni < 0) return;
  const txt = (n) => n.nodeValue;
  if (off >= txt(node).length) off = txt(node).length - 1;
  if (off < 0 || !WORDCH.test(txt(node)[off] || '')) { if (off > 0 && WORDCH.test(txt(node)[off - 1] || '')) off--; else return; }
  const sameLine = (a, b) => {
    const ra = a.parentElement.getBoundingClientRect(), rb = b.parentElement.getBoundingClientRect();
    const h = Math.min(ra.height, rb.height) || 1;
    return Math.abs(ra.top - rb.top) < h * 0.5 && Math.abs(rb.left - ra.right) < h * 0.35;
  };
  // walk backwards
  let sNode = node, sOff = off, si = ni;
  for (;;) {
    while (sOff > 0 && WORDCH.test(txt(sNode)[sOff - 1])) sOff--;
    if (sOff > 0 || si === 0) break;
    const prev = nodes[si - 1]; const pt = txt(prev);
    if (!pt || !WORDCH.test(pt[pt.length - 1]) || !sameLine(prev, sNode)) break;
    si--; sNode = prev; sOff = pt.length;
  }
  // walk forwards
  let eNode = node, eOff = off, ei = ni;
  for (;;) {
    while (eOff < txt(eNode).length && WORDCH.test(txt(eNode)[eOff])) eOff++;
    if (eOff < txt(eNode).length || ei === nodes.length - 1) break;
    const next = nodes[ei + 1]; const nt = txt(next);
    if (!nt || !WORDCH.test(nt[0]) || !sameLine(eNode, next)) break;
    ei++; eNode = next; eOff = 0;
  }
  const r = document.createRange(); r.setStart(sNode, sOff); r.setEnd(eNode, eOff);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  if (S.tool === 'pointer') setTimeout(showSelMenu, 0);
});

/* ---------- night mode: invert the page, keep pictures in their real colors ---------- */
function mmul(m, n) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
function unitRect(m) {
  const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
// Rectangles (page coords at scale 1) where the page paints a picture.
async function imageRects(P) {
  if (P.imgRects) return P.imgRects;
  const page = await ensurePage(P);
  const OPS = pdfjsLib.OPS;
  const ops = await page.getOperatorList();
  const rects = [];
  let ctm = P.vp.transform.slice(); const stack = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mmul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (args[0]) ctm = mmul(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintJpegXObject) rects.push(unitRect(ctm));
    else if (fn === OPS.paintImageXObjectRepeat) {
      const [, sx, sy, pos] = args;
      for (let j = 0; j < pos.length; j += 2) rects.push(unitRect(mmul(ctm, [sx, 0, 0, sy, pos[j], pos[j + 1]])));
    } else if (fn === OPS.paintInlineImageXObjectGroup) {
      for (const it of args[1] || []) if (it.transform) rects.push(unitRect(mmul(ctm, it.transform)));
    }
  }
  P.imgRects = rects.filter((r) => r[2] - r[0] > 2 && r[3] - r[1] > 2);
  return P.imgRects;
}
// Is this region a scanned/white document page rather than a real picture?
function looksLikePaper(ctx, x, y, w, h) {
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 6000)));
  const d = ctx.getImageData(x, y, w, h).data;
  let n = 0, bright = 0, colorful = 0;
  for (let yy = 0; yy < h; yy += step) for (let xx = 0; xx < w; xx += step) {
    const i = (yy * w + xx) * 4; const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    n++; if (mn > 200) bright++; if (mx - mn > 60) colorful++;
  }
  return n && bright / n > 0.55 && colorful / n < 0.12;
}
async function nightify(c, P, k) {
  let rects = [];
  try { rects = await imageRects(P); } catch (e) { console.warn('image scan', e); }
  const n = document.createElement('canvas'); n.width = c.width; n.height = c.height;
  const x = n.getContext('2d', { alpha: false });
  x.filter = 'invert(0.9) hue-rotate(180deg)'; x.drawImage(c, 0, 0); x.filter = 'none';
  const src = c.getContext('2d', { willReadFrequently: true });
  const pageArea = P.w * P.h;
  for (const r of rects) {
    const sx = Math.max(0, Math.floor(r[0] * k)), sy = Math.max(0, Math.floor(r[1] * k));
    const sw = Math.min(c.width, Math.ceil(r[2] * k)) - sx, sh = Math.min(c.height, Math.ceil(r[3] * k)) - sy;
    if (sw <= 0 || sh <= 0) continue;
    const big = ((r[2] - r[0]) * (r[3] - r[1])) / pageArea > 0.6;
    if (big && looksLikePaper(src, sx, sy, sw, sh)) continue; // scanned page: keep it dark so it's readable
    x.drawImage(c, sx, sy, sw, sh, sx, sy, sw, sh);
  }
  c.width = 0;
  return n;
}
function inkColor(hex) {
  if (!NIGHT) return hex;
  const h = hex.replace('#', ''); const r = parseInt(h.substr(0, 2), 16), g = parseInt(h.substr(2, 2), 16), b = parseInt(h.substr(4, 2), 16);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx - mn > 60) return hex;            // real colors stay as they are
  const v = 255 - Math.round((r + g + b) / 3); // black <-> white
  return `rgb(${v},${v},${v})`;
}

function unrenderPage(P) {
  if (!P.rendered) return;
  P.rendered = false; P.canvas.width = 0; P.hlc.width = 0; P.ink.width = 0; TEXTLAYERS.delete(P.text); P.text.innerHTML = ''; P.notes.innerHTML = '';
}

function setScale(s, keepFit) {
  s = Math.max(0.3, Math.min(5, s));
  if (!keepFit) S.fit = false;
  const page = currentPage(), frac = pageFrac();
  S.scale = s;
  for (const P of S.pages) { sizePage(P); P.renderedScale = 0; }
  scrollToPage(page, frac);
  for (const P of S.pages) { if (P.visible) { P.rendered = false; renderPage(P); } renderNotes(P); drawFind(P); }
  if (S.sel) showSel();
  updateZoomLabel(); $('#pageinput').value = currentPage() + 1; S.lastWidth = S.el.clientWidth;
}
function updateZoomLabel() { $('#zoomval').textContent = Math.round(S.scale * 100) + '%'; }
$('#btn-zin').onclick = () => setScale(S.scale * 1.15);
$('#btn-zout').onclick = () => setScale(S.scale / 1.15);
$('#btn-fitw').onclick = fitWidth;
$('#zoomval').onclick = () => { if (S.pages.length) { S.fit = true; setScale(fitScale(S.pages[currentPage()].w), true); } };
window.addEventListener('resize', () => { if (!$('#viewer').classList.contains('hidden')) refitVisible(); });
$('#pages').addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return; e.preventDefault();
  setScale(S.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
}, { passive: false });

function currentPage() {
  const el = S.el; const mid = el.scrollTop + 40;
  let lo = 0, hi = S.pages.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S.pages[m].el.offsetTop <= mid) lo = m; else hi = m - 1; }
  return lo;
}
function pageFrac() { const P = S.pages[currentPage()]; if (!P) return 0; return (S.el.scrollTop - P.el.offsetTop) / P.el.offsetHeight; }
function scrollToPage(i, frac = 0) { const P = S.pages[i]; if (P) S.el.scrollTop = P.el.offsetTop + frac * P.el.offsetHeight - (frac ? 0 : 8); }
let bmRaf = 0;
$('#pages').addEventListener('scroll', (e) => { if (e.target !== S.el) return; if (document.activeElement !== $('#pageinput')) $('#pageinput').value = currentPage() + 1; markThumb(); if (!bmRaf) bmRaf = requestAnimationFrame(() => { bmRaf = 0; updateBookmarkBtn(); }); }, { passive: true, capture: true });
$('#pageinput').onchange = () => { const n = parseInt($('#pageinput').value, 10); if (n >= 1 && n <= S.pages.length) scrollToPage(n - 1); $('#pageinput').blur(); };

/* ============================== Drawing annotations ============================== */
function drawPage(P) {
  if (!P.rendered) return;
  const D = P.D;
  const k = D.scale * P.dpr;
  const h = P.hlc.getContext('2d'), c = P.ink.getContext('2d');
  for (const ctx of [h, c]) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, P.ink.width, P.ink.height); ctx.setTransform(k, 0, 0, k, 0, 0); }
  for (const a of D.annots[P.i] || []) {
    if (D === S && S.editing && S.editing.a === a) continue;
    drawAnnot(a.type === 'hl' || a.type === 'hlr' ? h : c, a, D);
  }
  if (D === S && S.live && S.live.pi === P.i) drawAnnot(S.live.a.type === 'hl' ? h : c, S.live.a, D);
}
function drawAnnot(ctx, a, D = S) {
  ctx.save();
  if (a.type === 'ink' || a.type === 'hl') {
    ctx.strokeStyle = a.type === 'ink' ? inkColor(a.color) : a.color; ctx.lineWidth = a.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.globalAlpha = a.type === 'hl' ? (a.opacity || 0.55) * 1.15 : 1;
    const p = a.points; ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]);
    if (p.length === 1) ctx.lineTo(p[0][0] + 0.05, p[0][1]);
    for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
    ctx.stroke();
  } else if (a.type === 'hlr') {
    ctx.fillStyle = a.color; ctx.globalAlpha = (a.opacity || 0.55) * 1.15;
    for (const rr of a.rects) { const [x0, y0, x1, y1] = hlBand(rr, a.hf); ctx.fillRect(x0, y0, x1 - x0, y1 - y0); }
  } else if (a.type === 'ul') {
    ctx.fillStyle = inkColor(a.color);
    for (const [x0, y0, x1, y1] of a.rects) { const [ly, t] = ulLine(y0, y1, a.lw); ctx.fillRect(x0, ly - t / 2, x1 - x0, t); }
  } else if (a.type === 'img') {
    const im = D.images.get(a.key);
    if (im && im.bmp) ctx.drawImage(im.bmp, a.x, a.y, a.w, a.h);
    else { ctx.fillStyle = '#eee'; ctx.fillRect(a.x, a.y, a.w, a.h); }
  } else if (a.type === 'text') {
    drawTextBox(ctx, NIGHT ? { ...a, color: inkColor(a.color) } : a);
  } else if (a.type === 'shape') {
    ctx.strokeStyle = inkColor(a.color); ctx.lineWidth = a.width;
    ctx.lineCap = a.kind === 'rect' ? 'square' : 'round'; ctx.lineJoin = a.kind === 'rect' ? 'miter' : 'round';
    ctx.beginPath();
    for (const p of shapeGeom(a)) { ctx.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]); if (a.kind !== 'arrow') ctx.closePath(); }
    ctx.stroke();
  }
  ctx.restore();
}
const FONT = '"Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif';
const PAD = 3;
function layoutText(ctx, a) {
  ctx.font = `${a.size}px ${FONT}`;
  const maxW = a.w - PAD * 2; const lines = [];
  for (const para of (a.text || '').split('\n')) {
    const words = para.split(/(\s+)/); let line = '';
    for (const w of words) {
      const test = line + w;
      if (ctx.measureText(test).width > maxW && line.trim()) { lines.push(line.trimEnd()); line = w.trimStart(); }
      else line = test;
    }
    lines.push(line);
  }
  return lines;
}
// New text boxes (a.aw) are exactly as wide as their text: they grow with every letter and only
// wrap at the page edge. Resizing a box by hand turns this off (a.aw = 0) and keeps that width.
function fitTextWidth(a, text, P) {
  const c = fitTextWidth.c || (fitTextWidth.c = document.createElement('canvas').getContext('2d'));
  c.font = `${a.size}px ${FONT}`;
  const widest = Math.max(0, ...String(text || '').split('\n').map((l) => c.measureText(l).width));
  const max = Math.max(a.size * 2, (P ? P.w : 600) - a.x - 2);
  return Math.round(Math.min(max, Math.max(a.size * 1.2, widest + PAD * 2 + a.size * 0.45)) * 100) / 100;
}
function textHeight(a) { const c = document.createElement('canvas').getContext('2d'); return layoutText(c, a).length * a.size * 1.3 + PAD * 2; }
function drawTextBox(ctx, a) {
  const lines = layoutText(ctx, a);
  ctx.fillStyle = a.color; ctx.textBaseline = 'top';
  lines.forEach((ln, i) => {
    const rtl = /[\u0590-\u08FF]/.test(ln) && !/^[\x00-\x7F]/.test(ln.trim()[0] || '');
    ctx.direction = rtl ? 'rtl' : 'ltr'; ctx.textAlign = rtl ? 'right' : 'left';
    ctx.fillText(ln, rtl ? a.x + a.w - PAD : a.x + PAD, a.y + PAD + i * a.size * 1.3 + a.size * 0.1);
  });
}
function redrawAll() { for (const P of S.pages) if (P.rendered) { drawPage(P); renderNotes(P); } if (S.sel) showSel(); }
function redraw(pi) { const P = S.pages[pi]; if (P) { drawPage(P); renderNotes(P); } }

/* ---------- notes (DOM) ---------- */
const NOTE = 22;          // size of notes made before per-note sizes existed
const NOTE_DEF = 11;      // new notes: about the height of a line of text
const NOTE_MIN = 6, NOTE_MAX = 48;
function noteSize(a) { return a.s || NOTE; }
function renderNotes(P) {
  P.notes.innerHTML = '';
  if (!P.rendered && !P.visible) return;
  const D = P.D; const sc = D.scale;
  for (const a of D.annots[P.i] || []) {
    if (a.type === 'revisit') { rvRender(P, a, sc); continue; }
    if (a.type !== 'note') continue;
    const d = document.createElement('div'); d.className = 'note'; d.dataset.id = a.id;
    const sz = Math.max(5, noteSize(a) * sc);   // scales with zoom, like the text
    Object.assign(d.style, { left: a.x * sc + 'px', top: a.y * sc + 'px', width: sz + 'px', height: sz + 'px', fontSize: sz + 'px' });
    d.title = a.text || '';
    d.addEventListener('pointerdown', (e) => noteDown(e, P, a));
    P.notes.appendChild(d);
  }
}
function noteDown(e, P, a) {
  if (e.button !== 0) return;
  if (S.tool === 'eraser') { e.stopPropagation(); pushUndo(); removeAnnot(P.i, a); return; }
  e.stopPropagation(); e.preventDefault();
  const sx = e.clientX, sy = e.clientY, ox = a.x, oy = a.y; let moved = false; let pushed = false;
  const mv = (ev) => {
    const dx = (ev.clientX - sx) / S.scale, dy = (ev.clientY - sy) / S.scale;
    if (!moved && Math.hypot(dx, dy) * S.scale < 4) return;
    if (S.readOnly) return;
    if (!pushed) { pushUndo(); pushed = true; } moved = true;
    a.x = ox + dx; a.y = oy + dy; renderNotes(P);
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) markDirty(); else openNote(P, a); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
let noteCur = null;
function openNote(P, a) {
  noteCur = { P, a, before: JSON.stringify(S.annots), orig: a.text || '' };
  const pop = $('#note-pop'); pop.classList.remove('hidden');
  const r = P.el.getBoundingClientRect();
  let x = r.left + (a.x + noteSize(a)) * S.scale + 8, y = r.top + a.y * S.scale;
  x = Math.max(8, Math.min(x, innerWidth - Math.min(300, innerWidth - 16) - 8)); y = Math.max(8, Math.min(Math.max(60, y), innerHeight - 220));
  Object.assign(pop.style, { left: x + 'px', top: y + 'px' });
  const ta = $('#note-text'); ta.value = a.text || ''; ta.readOnly = S.readOnly; setTimeout(() => ta.focus({ preventScroll: true }), 0);
  $('#note-size').textContent = Math.round(noteSize(a));
}
function setNoteSize(P, a, v) {
  a.s = Math.max(NOTE_MIN, Math.min(NOTE_MAX, Math.round(v)));
  renderNotes(P); if (S.sel && S.sel.a === a) showSel();
  const el = document.getElementById('note-size'); if (el) el.textContent = a.s;
}
function noteStep(v, dir) { return v + dir * (v < 12 ? 1 : v < 24 ? 2 : 4); }
$('#note-smaller').addEventListener('pointerdown', (e) => e.preventDefault());
$('#note-bigger').addEventListener('pointerdown', (e) => e.preventDefault());
$('#note-smaller').onclick = () => { if (noteCur && !S.readOnly) setNoteSize(noteCur.P, noteCur.a, noteStep(noteSize(noteCur.a), -1)); };
$('#note-bigger').onclick = () => { if (noteCur && !S.readOnly) setNoteSize(noteCur.P, noteCur.a, noteStep(noteSize(noteCur.a), 1)); };
function closeNote() {
  if (!noteCur) { $('#note-pop').classList.add('hidden'); return; }
  const { P, a, before, orig } = noteCur; noteCur = null;
  $('#note-pop').classList.add('hidden');
  if (document.activeElement === $('#note-text')) $('#note-text').blur();
  const v = $('#note-text').value;
  if (S.readOnly) return;
  if (v !== orig) a.text = v;
  if (JSON.stringify(S.annots) !== before) { S.undo.push(before); S.redo = []; updateUndo(); markDirty(); renderNotes(P); }
}
$('#note-ok').onclick = closeNote;
$('#note-del').onclick = () => { if (!noteCur || S.readOnly) return; const { P, a } = noteCur; noteCur = null; $('#note-pop').classList.add('hidden'); pushUndo(); removeAnnot(P.i, a); };
document.addEventListener('pointerdown', (e) => { if (noteCur && !e.target.closest('#note-pop') && !e.target.closest('.note')) closeNote(); });

/* ============================== Tools ============================== */
document.querySelectorAll('.tool').forEach((b) => b.onclick = () => setTool(b.dataset.tool));
function setTool(t) {
  if (S.editing) S.editing.commit();
  if (t === 'snip' && S.tool !== 'snip') S.prevTool = S.tool;
  S.tool = t; clearSel();
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  const pane = $('#pages');
  pane.className = 'panes tool-' + t + (pane.classList.contains('split') ? ' split' : '');
  updateTouch();
  renderStyle();
}
function styleKey() { return S.tool === 'ul' ? 'ul' : S.tool === 'hl' ? 'hl' : S.tool === 'text' ? 'text' : (S.tool === 'pen' || S.tool === 'shape') ? 'pen' : null; }
function renderStyle() {
  const k = styleKey(); const sw = $('#swatches'), wd = $('#widths');
  $('#style-group').classList.toggle('hidden', !k);
  $('#shapekinds').classList.toggle('hidden', S.tool !== 'shape');
  document.querySelectorAll('#shapekinds [data-kind]').forEach((b) => b.classList.toggle('active', b.dataset.kind === TOOLSTYLE.shape.kind));
  if (!k) return;
  sw.innerHTML = ''; wd.innerHTML = '';
  for (const c of paletteFor(k)) {
    const b = document.createElement('button'); b.className = 'sw' + (TOOLSTYLE[k].color === c ? ' active' : ''); b.style.background = c;
    b.onclick = () => { setToolColor(k, c); renderStyle(); applyStyleToSel(); }; sw.appendChild(b);
  }
  sw.appendChild(plusSwatch(TOOLSTYLE[k].color, (c) => { setToolColor(k, c); renderStyle(); applyStyleToSel(); }));
  wd.classList.toggle('hidden', !WIDTHS[k]);
  if (k === 'text') { wd.appendChild(fontSizeControl(() => curFontSize(), (v) => setFontSize(v))); return; }
  if (k === 'ul') { wd.classList.remove('hidden'); wd.appendChild(ulCtl(() => TOOLSTYLE.ul.width, (v) => setStyleVal('ul', 'width', v))); return; }
  if (k === 'hl') {
    wd.appendChild(hfCtl(() => TOOLSTYLE.hl.hf || 1, (v) => { setStyleVal('hl', 'hf', v); setStyleVal('hl', 'width', Math.round(14 * v * 10) / 10); }));
    return;
  }
  (WIDTHS[k] || []).forEach((w, i) => {
    const b = document.createElement('button'); b.className = 'wd' + (TOOLSTYLE[k].width === w ? ' active' : '');
    const s = document.createElement('span'); s.style.height = (k === 'text' ? [3, 5, 8] : [2, 4, 7])[i] + 'px'; b.appendChild(s);
    b.title = k === 'text' ? 'Font size ' + w : 'Thickness';
    b.onclick = () => { TOOLSTYLE[k].width = w; persistStyle(); renderStyle(); applyStyleToSel(); }; wd.appendChild(b);
  });
}
document.querySelectorAll('#shapekinds [data-kind]').forEach((b) => b.onclick = () => { TOOLSTYLE.shape.kind = b.dataset.kind; persistStyle(); renderStyle(); });
/* ---------- font size for text boxes ---------- */
const FONT_MIN = 6, FONT_MAX = 96;
function fontStep(v, dir) { const st = v < 12 ? 1 : v < 24 ? 2 : v < 48 ? 4 : 8; return Math.max(FONT_MIN, Math.min(FONT_MAX, v + dir * st)); }
function curFontSize() {
  if (S.editing && S.editing.a.type === 'text') return S.editing.a.size;
  if (S.sel && S.sel.a.type === 'text') return S.sel.a.size;
  return TOOLSTYLE.text.width;
}
function setFontSize(v) {
  v = Math.round(Math.max(FONT_MIN, Math.min(FONT_MAX, +v || 14)));
  TOOLSTYLE.text.width = v; persistStyle();
  if (S.editing && S.editing.a.type === 'text') S.editing.setSize(v);
  else if (S.sel && S.sel.a.type === 'text' && !S.readOnly) {
    const { pi, a } = S.sel; if (a.size !== v) { pushUndo(); a.size = v; a.h = round(textHeight(a)); drawPage(S.pages[pi]); markDirty(); showSel(); }
  }
  if (S.tool === 'text') renderStyle();
}
function bumpFont(dir) { setFontSize(fontStep(curFontSize(), dir)); }
// Generic  [−] [value] [+]  control.
function stepper({ get, set, step, fmt = (v) => v, parse = (t) => parseFloat(t), title = '', dec = '−', inc = '+' }) {
  const wrap = document.createElement('div'); wrap.className = 'fsize'; wrap.title = title;
  const d = document.createElement('button'); d.className = 'fbtn'; d.innerHTML = dec;
  const inp = document.createElement('input'); inp.className = 'finp'; inp.value = fmt(get()); inp.inputMode = 'decimal';
  const i = document.createElement('button'); i.className = 'fbtn'; i.innerHTML = inc;
  for (const b of [d, i]) b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  const upd = () => { inp.value = fmt(get()); };
  d.onclick = (e) => { e.stopPropagation(); set(step(get(), -1)); upd(); };
  i.onclick = (e) => { e.stopPropagation(); set(step(get(), 1)); upd(); };
  inp.addEventListener('pointerdown', (e) => e.stopPropagation());
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { const v = parse(inp.value); if (!isNaN(v)) set(v); upd(); inp.blur(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); set(step(get(), e.key === 'ArrowUp' ? 1 : -1)); upd(); }
  };
  inp.onchange = () => { const v = parse(inp.value); if (!isNaN(v)) set(v); upd(); };
  wrap.append(d, inp, i);
  return wrap;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// Underline thickness (points)
const ulStep = (v, dir) => clamp(Math.round((v + dir * (v < 2 ? 0.2 : 0.5)) * 10) / 10, 0.4, 8);
const ulCtl = (get, set) => stepper({ get, set, step: ulStep, fmt: (v) => (+v).toFixed(1), title: 'Underline thickness', dec: '<span class="thk" style="height:1px"></span>', inc: '<span class="thk" style="height:4px"></span>' });
// Highlight height (% of the line)
const hfStep = (v, dir) => clamp(Math.round((v + dir * 0.1) * 10) / 10, 0.2, 1.6);
const hfCtl = (get, set) => stepper({ get, set, step: hfStep, fmt: (v) => Math.round(v * 100) + '%', parse: (t) => parseFloat(t) / 100, title: 'Highlight height (thin marker ↔ taller than the line)', dec: '<span class="thk hlth" style="height:4px"></span>', inc: '<span class="thk hlth" style="height:11px"></span>' });
// Pen / freehand highlighter / shape stroke width (points)
const wStep = (v, dir) => clamp(Math.round((v + dir * (v < 2 ? 0.25 : v < 6 ? 0.5 : v < 16 ? 1 : 2)) * 100) / 100, 0.5, 40);
const wCtl = (get, set) => stepper({ get, set, step: wStep, fmt: (v) => +(+v).toFixed(2), title: 'Thickness', dec: '<span class="thk" style="height:1px"></span>', inc: '<span class="thk" style="height:4px"></span>' });
function setStyleVal(k, prop, v) {
  TOOLSTYLE[k][prop] = v; persistStyle();
}
// [A−] [ 14 ] [A+]
function fontSizeControl(get, set) {
  const wrap = document.createElement('div'); wrap.className = 'fsize'; wrap.title = 'Font size (Ctrl+[ / Ctrl+])';
  const dec = document.createElement('button'); dec.className = 'fbtn'; dec.innerHTML = '<span style="font-size:11px">A</span>−';
  const inp = document.createElement('input'); inp.className = 'finp'; inp.value = get(); inp.inputMode = 'numeric';
  const inc = document.createElement('button'); inc.className = 'fbtn'; inc.innerHTML = '<span style="font-size:15px">A</span>+';
  for (const b of [dec, inc]) b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  dec.onclick = (e) => { e.stopPropagation(); set(fontStep(get(), -1)); inp.value = get(); };
  inc.onclick = (e) => { e.stopPropagation(); set(fontStep(get(), 1)); inp.value = get(); };
  inp.addEventListener('pointerdown', (e) => e.stopPropagation());
  inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { set(inp.value); inp.value = get(); inp.blur(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); set(fontStep(get(), e.key === 'ArrowUp' ? 1 : -1)); inp.value = get(); } };
  inp.onchange = () => { set(inp.value); inp.value = get(); };
  wrap.append(dec, inp, inc);
  return wrap;
}
function persistStyle() { localStorage.setItem('fp_style', JSON.stringify(TOOLSTYLE)); }
function applyStyleToSel() {
  if (S.editing && S.editing.a.type === 'text') { S.editing.setColor(TOOLSTYLE.text.color); return; }
}
const DRAWTOOLS = ['pen', 'hl', 'eraser', 'shape', 'snip'];
function updateTouch() {
  const drawing = DRAWTOOLS.includes(S.tool);
  for (const d of DOCS) d.el.style.touchAction = drawing ? 'none' : 'pan-x pan-y';
}

$('#toolbar').addEventListener('pointerdown', (e) => { if (e.target.closest('.sw, .wd')) e.preventDefault(); });

/* ---------- geometry ---------- */
function bbox(a) {
  if (a.type === 'ink' || a.type === 'hl') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of a.points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const p = a.width / 2; return [x0 - p, y0 - p, x1 + p, y1 + p];
  }
  if (a.rects) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const r of a.rects) { x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[2]); y1 = Math.max(y1, r[3]); } return [x0, y0, x1, y1]; }
  if (a.type === 'note') return [a.x, a.y, a.x + noteSize(a), a.y + noteSize(a)];
  if (a.type === 'shape') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const poly of shapeGeom(a)) for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const p = a.width / 2; return [x0 - p, y0 - p, x1 + p, y1 + p];
  }
  return [a.x, a.y, a.x + a.w, a.y + a.h];
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay; const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function hit(a, x, y, tol) {
  if (a.type === 'ink' || a.type === 'hl') {
    const p = a.points; const r = a.width / 2 + tol;
    if (p.length === 1) return Math.hypot(x - p[0][0], y - p[0][1]) <= r;
    for (let i = 1; i < p.length; i++) if (segDist(x, y, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]) <= r) return true;
    return false;
  }
  if (a.type === 'shape') {
    const r = a.width / 2 + tol;
    for (const p of shapeGeom(a)) for (let i = 1; i < p.length; i++) if (segDist(x, y, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]) <= r) return true;
    return false;
  }
  if (a.type === 'hlr' || a.type === 'ul') return a.rects.some((r) => x >= r[0] - tol && x <= r[2] + tol && y >= r[1] - tol && y <= r[3] + tol);
  const [x0, y0, x1, y1] = bbox(a); return x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol;
}
function hitTest(pi, x, y, tol, types) {
  const list = S.annots[pi] || [];
  for (let i = list.length - 1; i >= 0; i--) { const a = list[i]; if (a.type === 'note' || a.type === 'revisit') continue; if (types && !types.includes(a.type)) continue; if (hit(a, x, y, tol)) return a; }
  return null;
}
function translate(a, dx, dy) {
  if (a.points) a.points = a.points.map(([x, y]) => [x + dx, y + dy]);
  else if (a.rects) a.rects = a.rects.map(([x0, y0, x1, y1]) => [x0 + dx, y0 + dy, x1 + dx, y1 + dy]);
  else { a.x += dx; a.y += dy; }
}
function round(v) { return Math.round(v * 100) / 100; }

/* ---------- history ---------- */
function pushUndo() { S.undo.push(JSON.stringify(S.annots)); if (S.undo.length > 150) S.undo.shift(); S.redo = []; updateUndo(); }
function undo() { if (!S.undo.length || S.readOnly) return; if (S.editing) S.editing.commit(); S.redo.push(JSON.stringify(S.annots)); S.annots = JSON.parse(S.undo.pop()); clearSel(); redrawAll(); updateUndo(); markDirty(); }
function redo() { if (!S.redo.length || S.readOnly) return; S.undo.push(JSON.stringify(S.annots)); S.annots = JSON.parse(S.redo.pop()); clearSel(); redrawAll(); updateUndo(); markDirty(); }
function updateUndo() { $('#btn-undo').disabled = !S.undo.length; $('#btn-redo').disabled = !S.redo.length; }
$('#btn-undo').onclick = undo; $('#btn-redo').onclick = redo;
function addAnnot(pi, a) { S.annots[pi].push(a); redraw(pi); markDirty(); }
function removeAnnot(pi, a) { const l = S.annots[pi]; const i = l.indexOf(a); if (i >= 0) l.splice(i, 1); if (S.sel && S.sel.a === a) clearSel(); redraw(pi); markDirty(); }

/* ---------- selection ---------- */
function clearSel() { S.sel = null; document.querySelectorAll('.selbox').forEach((e) => e.remove()); }
function select(pi, a) { S.sel = { pi, a }; showSel(); }
function showSel() {
  document.querySelectorAll('.selbox').forEach((e) => e.remove());
  if (!S.sel) return;
  const { pi, a } = S.sel; const P = S.pages[pi];
  const [x0, y0, x1, y1] = bbox(a); const k = S.scale;
  const box = document.createElement('div'); box.className = 'selbox' + (S.sel.nobar ? ' nobar' : '');
  Object.assign(box.style, { left: (x0 * k - 3) + 'px', top: (y0 * k - 3) + 'px', width: ((x1 - x0) * k + 6) + 'px', height: ((y1 - y0) * k + 6) + 'px' });
  if (!S.readOnly) {
    const bar = document.createElement('div'); bar.className = 'seltools';
    if (y0 * k < 44) bar.classList.add('below');
    const btn = (cls, title, html, fn) => { const b = document.createElement('button'); b.className = cls; b.title = title; b.innerHTML = html; b.onpointerdown = (e) => { e.stopPropagation(); e.preventDefault(); fn(); }; bar.appendChild(b); return b; };
    const pal = a.type === 'hl' || a.type === 'hlr' || a.type === 'ul' ? paletteFor('hl') : (a.type === 'ink' || a.type === 'text' || a.type === 'shape') ? paletteFor('pen') : null;
    const recolor = (c) => { if (a.color === c) return; pushUndo(); a.color = c; if (a.type === 'hlr' || a.type === 'ul' || a.type === 'hl') setToolColor(a.type === 'ul' ? 'ul' : 'hl', c); drawPage(P); markDirty(); showSel(); };
    if (pal) {
      for (const c of pal) { const b = btn('sw' + (a.color === c ? ' active' : ''), 'Color', '', () => recolor(c)); b.style.background = c; }
      bar.appendChild(plusSwatch(a.color, recolor));
    }
    if (a.type === 'hlr' || a.type === 'ul') {
      btn('tb', a.type === 'hlr' ? 'Change to underline' : 'Change to highlight', a.type === 'hlr' ? '<u>U</u>' : '<span class="hlchip">H</span>', () => {
        pushUndo();
        if (a.type === 'hlr') { a.type = 'ul'; delete a.opacity; delete a.hf; a.lw = TOOLSTYLE.ul.width; } else { a.type = 'hlr'; a.opacity = 0.55; delete a.lw; if (TOOLSTYLE.hl.hf !== 1) a.hf = TOOLSTYLE.hl.hf; }
        drawPage(P); markDirty(); showSel();
      });
    }
    const sizeCtl = (ctl) => { ctl.classList.add('in-sel'); bar.appendChild(ctl); };
    const commitSize = (fn) => (v) => { pushUndo(); fn(v); drawPage(P); markDirty(); showSel(); };
    if (a.type === 'ul') sizeCtl(ulCtl(() => a.lw || ulLine(a.rects[0][1], a.rects[0][3])[1], commitSize((v) => { a.lw = clamp(v, 0.4, 8); TOOLSTYLE.ul.width = a.lw; persistStyle(); })));
    if (a.type === 'hlr') sizeCtl(hfCtl(() => a.hf || 1, commitSize((v) => { a.hf = clamp(v, 0.2, 1.6); TOOLSTYLE.hl.hf = a.hf; persistStyle(); })));
    if (a.type === 'hl' || a.type === 'ink' || a.type === 'shape') sizeCtl(wCtl(() => a.width, commitSize((v) => { a.width = clamp(v, 0.5, 40); })));
    if (a.type === 'text') {
      const fc = fontSizeControl(() => a.size, (v) => { S.sel = { pi, a }; setFontSize(v); });
      fc.classList.add('in-sel'); bar.appendChild(fc);
      btn('tb', 'Edit text (double-click)', '<svg viewBox="0 0 24 24"><path d="M16.5 3.5a2.1 2.1 0 013 3L7.5 18.5 3 20l1.5-4.5z"/></svg>', () => editText(P, a));
    }
    btn('tb del', 'Delete (Del)', '<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>', () => { pushUndo(); removeAnnot(pi, a); });
    box.appendChild(bar);
    if (a.type === 'img' || a.type === 'text') {
      const h = document.createElement('div'); h.className = 'handle';
      h.onpointerdown = (e) => resizeStart(e, P, a);
      box.appendChild(h);
    }
  }
  P.el.appendChild(box);
  fitSelBar();
}
// Keep the selected item's toolbar (colours, size, delete) inside the visible part of the pane:
// never under the pane's edge, the side panels or off the screen.
function fitSelBar() {
  const bar = document.querySelector('.selbox .seltools'); if (!bar) return;
  const D = S; if (!D || !D.el) return;
  bar.style.transform = '';
  const pr = D.el.getBoundingClientRect();
  const L = Math.max(pr.left, 0) + 6, R = Math.min(pr.right - (D.el.offsetWidth - D.el.clientWidth), innerWidth) - 6;
  const T = Math.max(pr.top, 0) + 4, B = Math.min(pr.bottom - (D.el.offsetHeight - D.el.clientHeight), innerHeight) - 4;
  bar.style.maxWidth = Math.max(160, R - L) + 'px';
  let br = bar.getBoundingClientRect(), dx = 0, dy = 0;
  if (br.right > R) dx = R - br.right;
  if (br.left + dx < L) dx = L - br.left;
  // flip above/below if it would be cut off at the top or bottom of the pane
  if (br.top < T && !bar.classList.contains('below')) { bar.classList.add('below'); br = bar.getBoundingClientRect(); }
  else if (br.bottom > B && bar.classList.contains('below')) { bar.classList.remove('below'); br = bar.getBoundingClientRect(); }
  if (br.top < T) dy = T - br.top; else if (br.bottom > B) dy = B - br.bottom;
  if (dx || dy) bar.style.transform = `translate(${Math.round(dx)}px,${Math.round(dy)}px)`;
}
addEventListener('resize', () => { if (S && S.sel) fitSelBar(); });
document.addEventListener('scroll', (e) => { if (S && S.sel && e.target === S.el) fitSelBar(); }, true);
function resizeStart(e, P, a) {
  e.stopPropagation(); e.preventDefault();
  pushUndo();
  const sx = e.clientX, ow = a.w, oh = a.h, ratio = a.h / a.w;
  const mv = (ev) => {
    const dx = (ev.clientX - sx) / S.scale;
    a.w = Math.max(24, ow + dx); if (a.type === 'text') a.aw = 0;
    if (a.type === 'img') a.h = a.w * ratio; else a.h = textHeight(a);
    drawPage(P); showSel();
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); a.w = round(a.w); a.h = round(a.h); markDirty(); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}

/* ---------- pointer handling on pages ---------- */
function pagePoint(P, e) { const r = P.el.getBoundingClientRect(); return [(e.clientX - r.left) / S.scale, (e.clientY - r.top) / S.scale]; }
function pageFromEvent(e) { const el = e.target.closest && e.target.closest('.page'); return el && el._P && S.pages[el._P.i] === el._P ? el._P : null; }

const pagesEl = $('#pages');
pagesEl.addEventListener('pointermove', (e) => { const P = pageFromEvent(e); if (P && !S.el.contains(P.el)) return; if (P) { const [x, y] = pagePoint(P, e); S.lastPos = { pi: P.i, x, y, t: Date.now() }; } }, { passive: true });

pagesEl.addEventListener('pointerdown', (e) => {
  const paneEl = e.target.closest && e.target.closest('.pages');
  if (paneEl && SPLIT && paneEl !== S.el) {
    const D = SPLIT.find((d) => d.el === paneEl);
    if (D) { activate(D); history.replaceState(null, '', '#/f/' + D.fileId); }
  }
}, true);
pagesEl.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'pen' && !S.stylus) S.stylus = true;
  if (e.target.closest('.selbox') || e.target.closest('.note') || e.target.closest('.text-editor')) return;
  const P = pageFromEvent(e);
  if (S.editing) { S.editing.commit(); if (S.tool === 'text') return; }
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  // finger scroll while drawing with a stylus
  if (e.pointerType === 'touch' && S.stylus && DRAWTOOLS.includes(S.tool)) return fingerScroll(e);
  if (!P) { clearSel(); return; }
  const [x, y] = pagePoint(P, e);
  const tol = 6 / S.scale;
  const t = S.tool;
  if (t === 'pointer') {
    const a = hitTest(P.i, x, y, tol);
    if (!a) { clearSel(); return; }
    // Text highlights/underlines belong to the text: dragging over them selects the text (to copy/search),
    // a plain click (no drag) opens their colour/size bar. They are never moved by dragging.
    if (a.type === 'hlr' || a.type === 'ul') {
      clearSel();
      const sx = e.clientX, sy = e.clientY;
      const up = (ev) => {
        removeEventListener('pointerup', up, true);
        const sel = getSelection();
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5 && (!sel || sel.isCollapsed || !sel.toString().trim())) { if (sel) sel.removeAllRanges(); hideSelMenu(); select(P.i, a); }
      };
      addEventListener('pointerup', up, true);
      return;
    }
    e.preventDefault();
    // While the item is held / dragged only its outline shows (so its edges stay visible);
    // the colour / size bar appears only after a click (press and release without moving).
    S.sel = { pi: P.i, a, nobar: true }; showSel();
    const showBar = () => { if (S.sel && S.sel.a === a) { S.sel.nobar = false; showSel(); } };
    if (S.readOnly) { showBar(); return; }
    dragMove(e, P, a, x, y, (moved) => { if (!moved) showBar(); });
    return;
  }
  if (t === 'snip') return startSnip(e, P, x, y);
  if (S.readOnly) { toast('This file is read-only'); return; }
  if (t === 'pen' || (t === 'hl' && !(e.target.closest('.textLayer span') && e.pointerType === 'mouse'))) return startStroke(e, P, x, y);
  if (t === 'hl' || t === 'ul') { S.hlSelecting = t === 'hl' ? 'hlr' : 'ul'; P.text.classList.add('selecting'); return; }
  if (t === 'eraser') return startErase(e, P, x, y);
  if (t === 'shape') return startShape(e, P, x, y);
  if (t === 'text') {
    e.preventDefault();
    const a = hitTest(P.i, x, y, tol, ['text']);
    if (a) return editText(P, a);
    createTextAt(P, x, y);
    return;
  }
  if (t === 'note') {
    e.preventDefault();
    createNoteAt(P, x, y);
    setTool('pointer');
  }
});
function createTextAt(P, x, y) {
  const st = TOOLSTYLE.text;
  const na = { id: rid(), type: 'text', aw: 1, x: round(x), y: round(y - st.width * 0.7), w: st.width * 1.2, h: st.width * 1.3 + PAD * 2, text: '', size: st.width, color: st.color };
  pushUndo(); S.annots[P.i].push(na); editText(P, na, true);
}
function createNoteAt(P, x, y) {
  const a = { id: rid(), type: 'note', x: round(x - NOTE_DEF / 2), y: round(y - NOTE_DEF / 2), s: NOTE_DEF, text: '' };
  pushUndo(); addAnnot(P.i, a);
  setTimeout(() => openNote(P, a), 0);
}

/* ---------- right-click menu ---------- */
const ICON = {
  text: '<svg viewBox="0 0 24 24"><path d="M5 7V4h14v3"/><path d="M9 20h6"/><path d="M12 4v16"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M15.5 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V8.5z"/><path d="M15 3v6h6"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-3.1-3.1a2 2 0 00-2.8 0L6 21"/></svg>',
  paste: '<svg viewBox="0 0 24 24"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 012-2h10"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M16.5 3.5a2.1 2.1 0 013 3L7.5 18.5 3 20l1.5-4.5z"/></svg>',
  bm: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
  snip: '<svg viewBox="0 0 24 24"><path d="M6 2v14a2 2 0 002 2h14"/><path d="M18 22V8a2 2 0 00-2-2H2"/></svg>',
  hl: '<span class="hlchip">H</span>', ul: '<u style="font-weight:700">U</u>',
  translate: '<svg viewBox="0 0 24 24"><path d="M4 5h9"/><path d="M8.5 3v2"/><path d="M11 5c-1 4-4 7-7 8"/><path d="M6 9c1.5 2 3.5 3.5 6 4"/><path d="M13 21l4-9 4 9"/><path d="M14.5 18h5"/></svg>',
  speak: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 010 7"/><path d="M18.5 5.5a9 9 0 010 13"/></svg>',
};
function hideCtx() { const m = document.getElementById('ctxmenu'); if (m) m.remove(); }
function showCtx(cx, cy, items) {
  hideCtx();
  const m = document.createElement('div'); m.id = 'ctxmenu'; m.className = 'ctxmenu';
  for (const it of items) {
    if (it === '-') { const hr = document.createElement('div'); hr.className = 'cm-sep'; m.appendChild(hr); continue; }
    const b = document.createElement('button'); b.className = 'cm-item' + (it.danger ? ' danger' : '');
    b.innerHTML = `<span class="cm-ic">${it.icon || ''}</span><span class="cm-l">${it.label}</span>${it.key ? `<span class="cm-k">${it.key}</span>` : ''}`;
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
    b.onclick = (e) => { e.stopPropagation(); hideCtx(); it.run(); };
    m.appendChild(b);
  }
  document.body.appendChild(m);
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.min(cx, innerWidth - w - 6) + 'px';
  m.style.top = (cy + h > innerHeight - 6 ? Math.max(6, cy - h) : cy) + 'px';
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#ctxmenu')) hideCtx(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCtx(); }, true);
document.addEventListener('scroll', hideCtx, { passive: true, capture: true });
window.addEventListener('blur', hideCtx);
async function pasteFromClipboard(P, x, y) {
  S.lastPos = { pi: P.i, x, y, t: Date.now() };
  try {
    if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('no api');
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith('image/'));
      if (type) { addImage(await it.getType(type)); return; }
    }
    for (const it of items) if (it.types.includes('text/plain')) {
      const txt = (await (await it.getType('text/plain')).text()).trim();
      if (txt) {
        const st = TOOLSTYLE.text;
        const a = { id: rid(), type: 'text', x: round(x), y: round(y), w: Math.min(360, P.w * 0.6), h: 0, text: txt, size: st.width, color: st.color };
        a.h = round(textHeight(a)); pushUndo(); addAnnot(P.i, a); setTool('pointer'); select(P.i, a); return;
      }
    }
    toast('Clipboard is empty');
  } catch (e) { toast('Press Ctrl+V to paste here'); }
}
pagesEl.addEventListener('contextmenu', (e) => {
  if (e.shiftKey) return;
  if (LASTPT === 'touch' && e.target.closest && e.target.closest('.textLayer span') && S.tool === 'pointer') return;
  const nEl = e.target.closest && e.target.closest('.note');
  if (nEl) {
    e.preventDefault();
    const P = pageFromEvent(e); if (!P) return;
    const a = (S.annots[P.i] || []).find((x) => x.id === nEl.dataset.id); if (!a) return;
    const it = [{ icon: ICON.note, label: 'Open note', run: () => openNote(P, a) }];
    if (!S.readOnly) {
      it.push({ icon: '<b style="font-size:15px">+</b>', label: 'Bigger icon', run: () => { pushUndo(); setNoteSize(P, a, noteStep(noteSize(a), 1)); markDirty(); } });
      it.push({ icon: '<b style="font-size:15px">−</b>', label: 'Smaller icon', run: () => { pushUndo(); setNoteSize(P, a, noteStep(noteSize(a), -1)); markDirty(); } });
      it.push('-');
      it.push({ icon: ICON.trash, label: 'Delete note', danger: true, run: () => { pushUndo(); removeAnnot(P.i, a); } });
    }
    showCtx(e.clientX, e.clientY, it);
    return;
  }                      // Shift + right-click = the browser's own menu
  const P = pageFromEvent(e);
  if (!P) return;
  e.preventDefault();
  hideSelMenu();
  if (S.editing) S.editing.commit();
  const [x, y] = pagePoint(P, e);
  S.lastPos = { pi: P.i, x, y, t: Date.now() };
  const items = [];
  const ro = S.readOnly;
  // text selected → act on the selection
  const rects = selectionRects();
  if (rects && rects.length) {
    if (!ro) {
      items.push({ icon: ICON.hl, label: 'Highlight', key: 'H', run: () => annotateSelection('hlr') });
      items.push({ icon: ICON.ul, label: 'Underline', key: 'U', run: () => annotateSelection('ul') });
    }
    items.push({ icon: ICON.copy, label: 'Copy', key: 'Ctrl+C', run: () => { const t = getSelection().toString(); try { document.execCommand('copy'); } catch {} if (navigator.clipboard) navigator.clipboard.writeText(t).catch(() => {}); getSelection().removeAllRanges(); toast('Copied'); } });
    items.push({ icon: ICON.translate, label: 'Translate & define', run: () => { const an = selectionAnchor(); if (an) openTranslate(an); } });
    items.push({ icon: ICON.speak, label: 'Read aloud', run: () => { const t = getSelection().toString().replace(/\s+/g, ' ').trim(); if (t) speak(t); } });
    items.push({ icon: ICON.search, label: 'Search', run: () => { const t = getSelection().toString().replace(/\s+/g, ' ').trim(); if (t) openWeb(t); } });
    if (!ro) items.push({ icon: RV_FLAG, label: 'Revisit later', run: () => rvFromSelection() });
    items.push('-');
  }
  // an annotation under the cursor
  const hitA = hitTest(P.i, x, y, 6 / S.scale);
  if (hitA && !ro) {
    select(P.i, hitA);
    if (hitA.type === 'text') items.push({ icon: ICON.edit, label: 'Edit text', run: () => editText(P, hitA) });
    items.push({ icon: ICON.trash, label: 'Delete', key: 'Del', danger: true, run: () => { pushUndo(); removeAnnot(P.i, hitA); } });
    items.push('-');
  }
  if (!ro) {
    items.push({ icon: ICON.text, label: 'Add text here', key: 'T', run: () => { setTool('pointer'); createTextAt(P, x, y); } });
    items.push({ icon: ICON.note, label: 'Add note here', key: 'N', run: () => createNoteAt(P, x, y) });
    items.push({ icon: ICON.paste, label: 'Paste here', key: 'Ctrl+V', run: () => pasteFromClipboard(P, x, y) });
    items.push({ icon: ICON.image, label: 'Insert image from file…', run: () => { S.lastPos = { pi: P.i, x, y, t: Date.now() }; $('#file-input').click(); } });
    items.push('-');
  }
  if (typeof setTool === 'function' && document.querySelector('.tool[data-tool="snip"]')) items.push({ icon: ICON.snip, label: 'Snip area as image', key: 'S', run: () => setTool('snip') });
  items.push({ icon: ICON.image, label: 'Copy page as image', run: () => copyPageImage(P.i) });
  if (!ro) items.push({ icon: RV_FLAG, label: 'Revisit this page later', run: () => rvAddPage(P.i) });
  items.push({ icon: ICON.bm, label: getBookmarks().includes(P.i) ? 'Remove bookmark' : 'Bookmark this page', key: 'B', run: () => { scrollToPage(P.i, Math.max(0, (S.el.scrollTop - P.el.offsetTop) / P.el.offsetHeight)); toggleBookmark(); } });
  showCtx(e.clientX, e.clientY, items);
});
pagesEl.addEventListener('dblclick', (e) => {
  const P = pageFromEvent(e); if (!P || S.tool !== 'pointer' || S.readOnly) return;
  const [x, y] = pagePoint(P, e); const a = hitTest(P.i, x, y, 6 / S.scale, ['text']); if (a) editText(P, a);
});

function fingerScroll(e) {
  let ly = e.clientY, lx = e.clientX;
  const sc = S.el;
  const mv = (ev) => { if (ev.pointerId !== e.pointerId) return; sc.scrollTop -= ev.clientY - ly; sc.scrollLeft -= ev.clientX - lx; ly = ev.clientY; lx = ev.clientX; };
  const up = (ev) => { if (ev.pointerId !== e.pointerId) return; removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}

function dragMove(e, P, a, x, y, done) {
  let lx = x, ly = y, moved = false;
  const mv = (ev) => {
    const [nx, ny] = pagePoint(P, ev);
    if (!moved && Math.hypot(nx - x, ny - y) * S.scale < 3) return;
    if (!moved) { pushUndo(); moved = true; }
    translate(a, nx - lx, ny - ly); lx = nx; ly = ny; drawPage(P); showSel();
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) { roundAnnot(a); markDirty(); } if (done) done(moved); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function roundAnnot(a) { if (a.points) a.points = a.points.map(([x, y]) => [round(x), round(y)]); else if (a.rects) a.rects = a.rects.map((r) => r.map(round)); else { a.x = round(a.x); a.y = round(a.y); } }

function startStroke(e, P, x, y) {
  e.preventDefault();
  const st = TOOLSTYLE[S.tool === 'hl' ? 'hl' : 'pen'];
  const a = { id: rid(), type: S.tool === 'hl' ? 'hl' : 'ink', color: st.color, width: st.width, points: [[round(x), round(y)]] };
  if (a.type === 'hl') a.opacity = 0.55;
  S.live = { pi: P.i, a };
  try { pagesEl.setPointerCapture(e.pointerId); } catch {}
  let raf = 0;
  const minD = 0.8 / S.scale;
  const mv = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
    for (const ce of (evs.length ? evs : [ev])) {
      const [nx, ny] = pagePoint(P, ce); const l = a.points[a.points.length - 1];
      if (Math.hypot(nx - l[0], ny - l[1]) >= minD) a.points.push([round(nx), round(ny)]);
    }
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawPage(P); });
  };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    pagesEl.removeEventListener('pointermove', mv); pagesEl.removeEventListener('pointerup', up); pagesEl.removeEventListener('pointercancel', up);
    S.live = null;
    if (a.type === 'hl' && a.points.length > 2) straighten(a);
    pushUndo(); addAnnot(P.i, a);
  };
  pagesEl.addEventListener('pointermove', mv); pagesEl.addEventListener('pointerup', up); pagesEl.addEventListener('pointercancel', up);
}
// A highlighter stroke that is almost straight gets snapped to a clean straight line.
function straighten(a) {
  const p = a.points, s = p[0], t = p[p.length - 1]; const len = Math.hypot(t[0] - s[0], t[1] - s[1]);
  if (len < 20) return;
  let maxDev = 0; for (const q of p) maxDev = Math.max(maxDev, segDist(q[0], q[1], s[0], s[1], t[0], t[1]));
  if (maxDev < Math.max(4, len * 0.06)) a.points = [s, t];
}

/* ---------- shapes: arrow / rectangle / ellipse ---------- */
function startShape(e, P, x, y) {
  e.preventDefault();
  const st = TOOLSTYLE.pen;
  const a = { id: rid(), type: 'shape', kind: TOOLSTYLE.shape.kind, color: st.color, width: st.width, points: [[round(x), round(y)], [round(x), round(y)]] };
  S.live = { pi: P.i, a };
  try { pagesEl.setPointerCapture(e.pointerId); } catch {}
  let raf = 0;
  const mv = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    let [nx, ny] = pagePoint(P, ev);
    if (ev.shiftKey) { // constrain: square / circle / 45° arrow
      const dx = nx - x, dy = ny - y;
      if (a.kind === 'arrow') { const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4); const l = Math.hypot(dx, dy); nx = x + l * Math.cos(ang); ny = y + l * Math.sin(ang); }
      else { const m = Math.max(Math.abs(dx), Math.abs(dy)); nx = x + Math.sign(dx || 1) * m; ny = y + Math.sign(dy || 1) * m; }
    }
    a.points[1] = [round(nx), round(ny)];
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawPage(P); });
  };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    pagesEl.removeEventListener('pointermove', mv); pagesEl.removeEventListener('pointerup', up); pagesEl.removeEventListener('pointercancel', up);
    S.live = null;
    const [[x0, y0], [x1, y1]] = a.points;
    const small = a.kind === 'arrow' ? Math.hypot(x1 - x0, y1 - y0) * S.scale < 6 : (Math.abs(x1 - x0) * S.scale < 4 || Math.abs(y1 - y0) * S.scale < 4);
    if (small) { drawPage(P); return; }
    pushUndo(); addAnnot(P.i, a);
  };
  pagesEl.addEventListener('pointermove', mv); pagesEl.addEventListener('pointerup', up); pagesEl.addEventListener('pointercancel', up);
}

/* ---------- snip: copy a page region to the clipboard as a PNG ---------- */
function startSnip(e, P, x, y) {
  e.preventDefault();
  const box = document.createElement('div'); box.className = 'snipbox'; P.el.appendChild(box);
  const prevTool = S.prevTool || 'pointer';
  let x1 = x, y1 = y;
  const place = () => { const k = S.scale; Object.assign(box.style, { left: Math.min(x, x1) * k + 'px', top: Math.min(y, y1) * k + 'px', width: Math.abs(x1 - x) * k + 'px', height: Math.abs(y1 - y) * k + 'px' }); };
  place();
  try { pagesEl.setPointerCapture(e.pointerId); } catch {}
  const mv = (ev) => { if (ev.pointerId !== e.pointerId) return; [x1, y1] = pagePoint(P, ev); x1 = Math.max(0, Math.min(P.w, x1)); y1 = Math.max(0, Math.min(P.h, y1)); place(); };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    pagesEl.removeEventListener('pointermove', mv); pagesEl.removeEventListener('pointerup', up); pagesEl.removeEventListener('pointercancel', up);
    box.remove();
    const r = [Math.min(x, x1), Math.min(y, y1), Math.max(x, x1), Math.max(y, y1)];
    if ((r[2] - r[0]) * S.scale < 6 || (r[3] - r[1]) * S.scale < 6) return;
    copyRegion(P, r);
    setTool(prevTool);
    if (!S.readOnly) setTimeout(() => showCtx(ev.clientX + 6, ev.clientY + 6, [{ icon: RV_FLAG, label: 'Revisit this area later', run: () => rvAddArea(P, r) }]), 0);
  };
  pagesEl.addEventListener('pointermove', mv); pagesEl.addEventListener('pointerup', up); pagesEl.addEventListener('pointercancel', up);
}
async function renderRegion(P, r) {
  const D = P.D; const page = await ensurePage(P);
  const w = r[2] - r[0], h = r[3] - r[1];
  const k = Math.max(1, Math.min(4, Math.sqrt(16e6 / (w * h)))); // ~288 dpi, capped at 16 MP
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: k }), transform: [1, 0, 0, 1, -r[0] * k, -r[1] * k] }).promise;
  // annotations on top (in their normal, non-dark colours)
  const night = NIGHT; NIGHT = false;
  try {
    ctx.setTransform(k, 0, 0, k, -r[0] * k, -r[1] * k);
    for (const a of D.annots[P.i] || []) {
      if (a.type === 'note') { ctx.save(); ctx.fillStyle = '#ffd133'; ctx.strokeStyle = '#b08a00'; ctx.fillRect(a.x, a.y, noteSize(a), noteSize(a)); ctx.strokeRect(a.x, a.y, noteSize(a), noteSize(a)); ctx.restore(); continue; }
      ctx.save(); if (a.type === 'hl' || a.type === 'hlr') ctx.globalCompositeOperation = 'multiply';
      drawAnnot(ctx, a, D); ctx.restore();
    }
  } finally { NIGHT = night; }
  return new Promise((res, rej) => c.toBlob((b) => { c.width = 0; b ? res(b) : rej(new Error('PNG failed')); }, 'image/png'));
}
function copyRegion(P, r) {
  const blobP = renderRegion(P, r);
  window.__lastSnip = blobP;
  let p;
  try {
    if (!navigator.clipboard || !window.ClipboardItem) throw new Error('Clipboard not supported in this browser');
    p = navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
  } catch (err) { p = Promise.reject(err); }
  p.then(() => toast('Copied image')).catch((err) => { console.warn('snip', err); toast('Could not copy the image (' + (err && err.message || 'clipboard blocked') + ')'); });
}

function startErase(e, P, x, y) {
  e.preventDefault();
  let pushed = false;
  const tol = 7 / S.scale;
  const erase = (pp, ex, ey) => {
    const a = hitTest(pp.i, ex, ey, tol);
    if (a) { if (!pushed) { pushUndo(); pushed = true; } removeAnnot(pp.i, a); }
  };
  erase(P, x, y);
  try { pagesEl.setPointerCapture(e.pointerId); } catch {}
  const mv = (ev) => { if (ev.pointerId !== e.pointerId) return; const [nx, ny] = pagePoint(P, ev); erase(P, nx, ny); };
  const up = (ev) => { if (ev.pointerId !== e.pointerId) return; pagesEl.removeEventListener('pointermove', mv); pagesEl.removeEventListener('pointerup', up); pagesEl.removeEventListener('pointercancel', up); };
  pagesEl.addEventListener('pointermove', mv); pagesEl.addEventListener('pointerup', up); pagesEl.addEventListener('pointercancel', up);
}

// Text-selection highlight
document.addEventListener('pointerup', (e) => {
  if (S.hlSelecting) {
    const type = S.hlSelecting; S.hlSelecting = false;
    document.querySelectorAll('.textLayer.selecting').forEach((t) => t.classList.remove('selecting'));
    setTimeout(() => annotateSelection(type), 0);
    return;
  }
  if (e.button === 0 && S.tool === 'pointer' && e.target.closest && e.target.closest('#pages')) setTimeout(showSelMenu, 10);
});
function selectionRects() {
  const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
  if (!node || !node.closest('.textLayer')) return null;
  const rects = [...sel.getRangeAt(0).getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
  if (!rects.length) return null;
  const hs = rects.map((r) => r.height).sort((a, b) => a - b); const med = hs[hs.length >> 1];
  return rects.filter((r) => r.height <= med * 2.5);
}
function showSelMenu() {
  const m = $('#selmenu');
  const rects = selectionRects();
  if (!rects) { m.classList.add('hidden'); return; }
  m.querySelectorAll('[data-act]').forEach((b) => b.classList.toggle('hidden', S.readOnly && !['copy', 'search', 'translate', 'speak'].includes(b.dataset.act)));
  m.classList.remove('hidden');
  const last = rects[rects.length - 1], first = rects[0];
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let x = Math.min(Math.max(8, last.right - mw / 2), innerWidth - mw - 8);
  const gap = LASTPT === 'touch' ? 30 : 8; // leave room for the phone's selection handles
  let y = last.bottom + gap;
  if (y + mh > innerHeight - 8) y = first.top - mh - gap;
  if (y < 8) y = Math.min(innerHeight - mh - 8, last.bottom + gap);
  Object.assign(m.style, { left: x + 'px', top: y + 'px' });
}
function hideSelMenu() { $('#selmenu').classList.add('hidden'); }
$('#selmenu').addEventListener('pointerdown', (e) => e.preventDefault());
$('#selmenu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'copy') {
    const txt = getSelection().toString();
    try { document.execCommand('copy'); } catch {}
    if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
    getSelection().removeAllRanges(); hideSelMenu(); toast('Copied'); return;
  }
  if (act === 'search') {
    const q = getSelection().toString().replace(/\s+/g, ' ').trim();
    getSelection().removeAllRanges(); hideSelMenu();
    if (q) openWeb(q.slice(0, 200));
    return;
  }
  if (act === 'translate') { const an = selectionAnchor(); hideSelMenu(); if (an) openTranslate(an); return; }
  if (act === 'speak') { const t = getSelection().toString().replace(/\s+/g, ' ').trim(); hideSelMenu(); if (t) speak(t); return; }
  if (act === 'revisit') { rvFromSelection(); return; }
  if (act === 'hl') annotateSelection('hlr');
  else if (act === 'ul') annotateSelection('ul');
  else if (act === 'note') {
    const an = selectionAnchor();
    getSelection().removeAllRanges(); hideSelMenu();
    if (!an) return;
    const P = an.P;
    const a = { id: rid(), type: 'note', x: an.nx, y: an.ny, s: an.ns || NOTE_DEF, text: '' };
    pushUndo(); addAnnot(P.i, a); setTimeout(() => openNote(P, a), 0);
  }
});
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#selmenu')) hideSelMenu(); }, true);
$('#pages').addEventListener('scroll', hideSelMenu, { passive: true, capture: true });
function annotateSelection(type) {
  hideSelMenu();
  const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
  if (!rects.length) return;
  const hs = rects.map((r) => r.height).sort((a, b) => a - b); const med = hs[hs.length >> 1];
  const byPage = new Map();
  for (const r of rects) {
    if (r.height > med * 2.5) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const P = S.pages.find((p) => { if (!p.rendered) return false; const b = p.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!P) continue;
    const b = P.el.getBoundingClientRect();
    const k = S.scale;
    const rr = [(r.left - b.left) / k, (r.top - b.top) / k, (r.right - b.left) / k, (r.bottom - b.top) / k];
    if (!byPage.has(P.i)) byPage.set(P.i, []);
    byPage.get(P.i).push(rr);
  }
  sel.removeAllRanges();
  if (!byPage.size) return;
  pushUndo();
  for (const [pi, list] of byPage) {
    const a = { id: rid(), type, color: TOOLSTYLE[type === 'ul' ? 'ul' : 'hl'].color, rects: mergeRects(list).map((r) => r.map(round)) };
    if (type === 'hlr') { a.opacity = 0.55; if (TOOLSTYLE.hl.hf !== 1) a.hf = TOOLSTYLE.hl.hf; } else a.lw = TOOLSTYLE.ul.width;
    addAnnot(pi, a);
  }
}
function mergeRects(list) {
  list.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out = [];
  for (const r of list) {
    const last = out[out.length - 1];
    if (last) {
      const h = Math.min(last[3] - last[1], r[3] - r[1]);
      const ov = Math.min(last[3], r[3]) - Math.max(last[1], r[1]);
      const gap = Math.max(r[0] - last[2], last[0] - r[2]);
      if (ov > h * 0.5 && gap < h * 1.2) { last[0] = Math.min(last[0], r[0]); last[1] = Math.min(last[1], r[1]); last[2] = Math.max(last[2], r[2]); last[3] = Math.max(last[3], r[3]); continue; }
    }
    out.push([...r]);
  }
  return out;
}

/* ---------- text boxes ---------- */
function editText(P, a, isNew) {
  if (S.editing) S.editing.commit();
  clearSel();
  const ta = document.createElement('textarea'); ta.className = 'text-editor'; ta.value = a.text || ''; ta.dir = 'auto';
  const before = isNew ? null : JSON.stringify(S.annots);
  const place = () => {
    const k = S.scale;
    if (a.aw) a.w = fitTextWidth(a, ta.value, P);
    Object.assign(ta.style, { left: a.x * k + 'px', top: a.y * k + 'px', width: a.w * k + 'px', fontSize: a.size * k + 'px', color: inkColor(a.color), caretColor: inkColor(a.color), padding: PAD * k + 'px' }); // same colour as on the page (black text shows white in Dark mode)
    ta.style.height = 'auto'; ta.style.height = Math.max(a.size * 1.3 * k + PAD * 2 * k, ta.scrollHeight) + 'px';
  };
  const ed = {
    a, pi: P.i,
    restyle() { a.color = TOOLSTYLE.text.color; a.size = TOOLSTYLE.text.width; place(); },
    setSize(v) { a.size = v; place(); },
    setColor(c) { a.color = c; place(); },
    commit() {
      if (S.editing !== ed) return; S.editing = null;
      a.text = ta.value.replace(/\s+$/, ''); ta.remove();
      if (!a.text) { const l = S.annots[P.i]; const i = l.indexOf(a); if (i >= 0) l.splice(i, 1); if (isNew) S.undo.pop(); updateUndo(); redraw(P.i); return; }
      a.h = round(textHeight(a));
      if (before && before !== JSON.stringify(S.annots)) { S.undo.push(before); S.redo = []; updateUndo(); }
      redraw(P.i); markDirty();
    },
  };
  S.editing = ed;
  ta.oninput = place;
  ta.onkeydown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); ed.commit(); }
    else if ((e.ctrlKey || e.metaKey) && (e.code === 'BracketRight' || e.code === 'BracketLeft')) { e.preventDefault(); bumpFont(e.code === 'BracketRight' ? 1 : -1); }
    else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); ed.commit(); scheduleSave(0); }
    e.stopPropagation();
  };
  ta.onblur = (ev) => {
    const toBar = ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('#toolbar');
    setTimeout(() => { ed.commit(); if (toBar && a.text && S.annots[P.i].includes(a)) select(P.i, a); }, 0);
  };
  P.el.appendChild(ta); place(); drawPage(P);
  const foc = () => { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); };
  foc(); setTimeout(foc, 0);
}

/* ---------- images: paste, pick, drop ---------- */
$('#btn-image').onclick = () => { if (S.readOnly) return toast('This file is read-only'); $('#file-input').click(); };
$('#file-input').onchange = (e) => { const f = e.target.files[0]; if (f) addImage(f); e.target.value = ''; };
document.addEventListener('paste', (e) => {
  if ($('#viewer').classList.contains('hidden') || !S.pages.length) return;
  if (e.target.closest && e.target.closest('textarea, input')) return;
  const items = [...(e.clipboardData ? e.clipboardData.items : [])];
  const img = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'));
  if (img) { e.preventDefault(); if (S.readOnly) return toast('This file is read-only'); addImage(img.getAsFile()); return; }
  const txt = e.clipboardData && e.clipboardData.getData('text/plain');
  if (txt && txt.trim() && !S.readOnly) {
    e.preventDefault();
    const { pi, x, y } = dropPoint(); const st = TOOLSTYLE.text;
    const a = { id: rid(), type: 'text', x, y, w: Math.min(360, S.pages[pi].w * 0.6), h: 0, text: txt.trim(), size: st.width, color: st.color };
    a.h = round(textHeight(a)); a.x = round(a.x - a.w / 2); a.y = round(a.y - a.h / 2);
    pushUndo(); addAnnot(pi, a); setTool('pointer'); select(pi, a);
  }
});
pagesEl.addEventListener('dragover', (e) => { if ([...e.dataTransfer.items].some((i) => i.type.startsWith('image/') || i.type === 'application/x-fp-img')) e.preventDefault(); });
pagesEl.addEventListener('drop', (e) => {
  const webUrl = e.dataTransfer.getData('application/x-fp-img');
  if (webUrl) {
    e.preventDefault(); if (S.readOnly) return toast('This file is read-only');
    const P = pageFromEvent(e); if (P) { const [x, y] = pagePoint(P, e); S.lastPos = { pi: P.i, x, y, t: Date.now() }; }
    insertWebImage(webUrl); return;
  }
  const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/')); if (!f) return;
  e.preventDefault(); const P = pageFromEvent(e); if (S.readOnly) return;
  if (P) { const [x, y] = pagePoint(P, e); S.lastPos = { pi: P.i, x, y, t: Date.now() }; }
  addImage(f);
});
function dropPoint() {
  const lp = S.lastPos;
  if (lp && Date.now() - lp.t < 20000 && S.pages[lp.pi] && S.pages[lp.pi].visible) return lp;
  const pi = currentPage(); const P = S.pages[pi];
  const top = (S.el.scrollTop - P.el.offsetTop) / S.scale;
  const vis = S.el.clientHeight / S.scale;
  return { pi, x: P.w / 2, y: Math.min(P.h * 0.8, Math.max(P.h * 0.2, top + vis / 2)) };
}
async function addImage(blob) {
  try {
    let bmp = await createImageBitmap(blob);
    let w = bmp.width, h = bmp.height; const MAX = 2400;
    if (Math.max(w, h) > MAX) { const k = MAX / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
    const c = document.createElement('canvas'); c.width = w; c.height = h; const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    let alpha = false; for (let i = 3; i < px.length; i += 4) if (px[i] < 250) { alpha = true; break; }
    let im;
    if (!alpha) {
      const jb = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.93));
      im = { w, h, kind: 'jpeg', data: new Uint8Array(await jb.arrayBuffer()), alpha: null };
    } else im = encodeRGBA(px, w, h);
    if (w !== bmp.width) bmp = await createImageBitmap(c);
    im.bmp = bmp;
    const key = rid(); S.images.set(key, im);
    const { pi, x, y } = dropPoint(); const P = S.pages[pi];
    let dw = Math.min(P.w * 0.6, w * 0.6), dh = dw * h / w;
    if (dh > P.h * 0.6) { dh = P.h * 0.6; dw = dh * w / h; }
    const a = { id: rid(), type: 'img', key, x: round(Math.max(0, Math.min(P.w - dw, x - dw / 2))), y: round(Math.max(0, Math.min(P.h - dh, y - dh / 2))), w: round(dw), h: round(dh) };
    pushUndo(); addAnnot(pi, a);
    setTool('pointer'); select(pi, a);
  } catch (e) { toast('Could not add the image: ' + e.message); }
}
function encodeRGBA(px, w, h) {
  const rgb = new Uint8Array(w * h * 3), al = new Uint8Array(w * h);
  for (let i = 0, j = 0, k = 0; i < px.length; i += 4, j += 3, k++) { rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2]; al[k] = px[i + 3]; }
  return { w, h, kind: 'flate', data: pako.deflate(rgb), alpha: pako.deflate(al) };
}
function textImage(a, D = S) {
  const key = [a.text, a.size, a.color, a.w].join('|');
  let im = D.textImgCache.get(key);
  if (!im) {
    const R = 3; const W = Math.ceil(a.w * R), H = Math.ceil(a.h * R);
    const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d');
    ctx.scale(R, R); drawTextBox(ctx, { ...a, x: 0, y: 0 });
    im = encodeRGBA(ctx.getImageData(0, 0, W, H).data, W, H);
    D.textImgCache.set(key, im);
  }
  return im;
}


/* ============================== Find in file (Ctrl+F) ============================== */
const F = { q: '', matches: [], byPage: new Map(), idx: -1, token: 0, doc: null };
async function pageText(D, pi) {
  if (D.texts[pi]) return D.texts[pi];
  const P = D.pages[pi]; await ensurePage(P);
  const tc = await P.page.getTextContent();
  let str = ''; const items = [];
  for (const it of tc.items) {
    if (typeof it.str !== 'string') continue;
    items.push({ start: str.length, end: str.length + it.str.length, it });
    str += it.str;
    if (it.hasEOL) str += ' '; else if (it.str && !/\s$/.test(it.str)) { /* glue */ }
  }
  D.texts[pi] = { low: str.toLowerCase(), items };
  return D.texts[pi];
}
const mctx = document.createElement('canvas').getContext('2d'); mctx.font = '100px Arial, Helvetica, sans-serif';
function measureW(t) { return mctx.measureText(t).width; }
function matchRects(D, m) {
  if (m.rects) return m.rects;
  const t = D.texts[m.pi]; const P = D.pages[m.pi]; const rects = [];
  for (const seg of t.items) {
    if (seg.end <= m.s || seg.start >= m.e) continue;
    const it = seg.it, len = Math.max(1, it.str.length);
    const i0 = Math.max(m.s, seg.start) - seg.start, i1 = Math.min(m.e, seg.end) - seg.start;
    const tx = it.transform; const n = Math.hypot(tx[0], tx[1]) || 1; const fh = Math.hypot(tx[2], tx[3]) || it.height || 10;
    const dx = tx[0] / n, dy = tx[1] / n, ux = -dy, uy = dx;
    const full = measureW(it.str) || len;
    const a0 = it.width * (i0 ? measureW(it.str.slice(0, i0)) : 0) / full, a1 = it.width * (i1 >= len ? full : measureW(it.str.slice(0, i1))) / full;
    const pts = [];
    for (const along of [a0, a1]) for (const up of [-0.22 * fh, 0.92 * fh]) pts.push(P.vp.convertToViewportPoint(tx[4] + dx * along + ux * up, tx[5] + dy * along + uy * up));
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  }
  m.rects = rects; return rects;
}
function drawFind(P) {
  if (!P.find) return;
  P.find.innerHTML = '';
  if (!F.q || F.doc !== P.D || !P.rendered) return;
  const list = F.byPage.get(P.i); if (!list) return;
  const k = P.D.scale;
  for (const mi of list) {
    const m = F.matches[mi];
    for (const r of matchRects(P.D, m)) {
      const d = document.createElement('div'); d.className = 'fhl' + (mi === F.idx ? ' cur' : '');
      Object.assign(d.style, { left: r[0] * k - 1 + 'px', top: r[1] * k - 1 + 'px', width: (r[2] - r[0]) * k + 2 + 'px', height: (r[3] - r[1]) * k + 2 + 'px' });
      P.find.appendChild(d);
    }
  }
}
function updateFindCount(done) {
  const el = $('#find-count');
  if (!F.q) { el.textContent = ''; return; }
  el.textContent = F.matches.length ? `${F.idx + 1} / ${F.matches.length}${done ? '' : '…'}` : (done ? 'No results' : 'Searching…');
  $('#findbar').classList.toggle('nores', done && !F.matches.length);
}
async function runFind(q) {
  const tok = ++F.token; const D = S; const prevDoc = F.doc;
  F.q = q; F.matches = []; F.byPage = new Map(); F.idx = -1; F.doc = D;
  for (const P of (prevDoc || D).pages) if (P.find) P.find.innerHTML = '';
  updateFindCount(false);
  if (!q || !D.pages.length) { updateFindCount(true); return; }
  const ql = q.toLowerCase(); const start = currentPage();
  for (let pi = 0; pi < D.pages.length; pi++) {
    const t = await pageText(D, pi).catch(() => null);
    if (tok !== F.token) return;
    if (!t) continue;
    let from = 0, at, found = false;
    while ((at = t.low.indexOf(ql, from)) !== -1) {
      F.matches.push({ pi, s: at, e: at + ql.length });
      if (!F.byPage.has(pi)) F.byPage.set(pi, []);
      F.byPage.get(pi).push(F.matches.length - 1);
      from = at + ql.length; found = true;
    }
    if (found) { if (F.idx === -1 && pi >= start) { F.idx = F.byPage.get(pi)[0]; gotoMatch(F.idx); } else drawFind(D.pages[pi]); }
    if (pi % 20 === 0) updateFindCount(false);
  }
  if (F.idx === -1 && F.matches.length) gotoMatch(0);
  updateFindCount(true);
}
function gotoMatch(i) {
  if (!F.matches.length || F.doc !== S) return;
  const old = F.idx; F.idx = (i + F.matches.length) % F.matches.length;
  const m = F.matches[F.idx]; const P = S.pages[m.pi];
  const r = matchRects(S, m)[0] || [0, 0, 0, 0];
  const y = P.el.offsetTop + r[1] * S.scale, x = P.el.offsetLeft + r[0] * S.scale;
  if (y < S.el.scrollTop + 40 || y > S.el.scrollTop + S.el.clientHeight - 60) S.el.scrollTop = y - S.el.clientHeight / 3;
  if (x < S.el.scrollLeft || x > S.el.scrollLeft + S.el.clientWidth - 40) S.el.scrollLeft = x - 60;
  if (old >= 0 && F.matches[old]) drawFind(S.pages[F.matches[old].pi]);
  drawFind(P);
  updateFindCount(true);
}
function openFind() {
  const bar = $('#findbar'); bar.classList.remove('hidden');
  const inp = $('#find-input');
  const sel = getSelection().toString().trim();
  if (sel && sel.length < 80 && !sel.includes('\n')) inp.value = sel;
  inp.focus(); inp.select();
  if (inp.value && (inp.value !== F.q || F.doc !== S)) runFind(inp.value);
}
function closeFind() {
  $('#findbar').classList.add('hidden'); F.token++;
  const D = F.doc; F.q = ''; F.matches = []; F.byPage = new Map(); F.idx = -1; F.doc = null;
  if (D) for (const P of D.pages) if (P.find) P.find.innerHTML = '';
  updateFindCount(true);
}
function onDocSwitchFind() {
  if ($('#findbar').classList.contains('hidden')) return;
  const q = $('#find-input').value;
  if (F.doc !== S) runFind(q);
}
let findT;
$('#find-input').addEventListener('input', () => { clearTimeout(findT); findT = setTimeout(() => runFind($('#find-input').value), 220); });
$('#find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); if (F.q !== $('#find-input').value || F.doc !== S) { runFind($('#find-input').value); return; } gotoMatch(F.idx + (e.shiftKey ? -1 : 1)); }
  else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
$('#find-next').onclick = () => gotoMatch(F.idx + 1);
$('#find-prev').onclick = () => gotoMatch(F.idx - 1);
$('#find-close').onclick = closeFind;
$('#btn-find').onclick = () => { if ($('#findbar').classList.contains('hidden')) openFind(); else closeFind(); };

/* ============================== Sidebar (outline + page thumbnails) ============================== */
const SB = { open: localStorage.getItem('fp_sb') === '1', tab: localStorage.getItem('fp_sbtab') || 'outline' };
function renderSidebar() {
  const sb = $('#sidebar');
  sb.classList.toggle('hidden', !SB.open);
  $('#btn-sidebar').classList.toggle('active', SB.open);
  document.querySelectorAll('#sidebar [data-sbtab]').forEach((b) => b.classList.toggle('on', b.dataset.sbtab === SB.tab));
  const body = $('#sb-body');
  if (!SB.open) return;
  const D = S;
  if (!D.pdf || !D.pages.length) { body.innerHTML = '<div class="sb-empty">Loading…</div>'; return; }
  if (SB.tab === 'notes') { renderNotesPanel(); return; }
  if (SB.tab === 'bookmarks') { renderBookmarksPanel(); return; }
  if (SB.tab === 'outline') {
    if (D.outlineEl) { body.replaceChildren(D.outlineEl); return; }
    body.innerHTML = '<div class="sb-empty">Loading…</div>';
    D.pdf.getOutline().then((ol) => {
      const wrap = document.createElement('div'); wrap.className = 'outline';
      if (!ol || !ol.length) {
        wrap.innerHTML = '<div class="sb-empty">This PDF has no outline.<br><button class="btn small" id="sb-topages">Show pages</button></div>';
        wrap.querySelector('#sb-topages').onclick = () => { SB.tab = 'pages'; persistSB(); renderSidebar(); };
      } else wrap.appendChild(outlineList(D, ol, 0));
      D.outlineEl = wrap;
      if (S === D && SB.open && SB.tab === 'outline') body.replaceChildren(wrap);
    }).catch(() => { body.innerHTML = '<div class="sb-empty">Could not read the outline.</div>'; });
  } else {
    if (!D.thumbsEl) D.thumbsEl = buildThumbs(D);
    body.replaceChildren(D.thumbsEl);
    markThumb(true);
  }
}
function outlineList(D, items, depth) {
  const ul = document.createElement('ul');
  for (const it of items) {
    const li = document.createElement('li');
    const row = document.createElement('div'); row.className = 'ol-row'; row.style.paddingLeft = (8 + depth * 14) + 'px';
    const tog = document.createElement('span'); tog.className = 'ol-tog'; tog.textContent = it.items && it.items.length ? '▸' : '';
    const t = document.createElement('span'); t.className = 'ol-t'; t.textContent = it.title; t.title = it.title;
    if (it.bold) t.style.fontWeight = '600';
    row.append(tog, t); li.appendChild(row);
    let child = null;
    if (it.items && it.items.length) {
      child = outlineList(D, it.items, depth + 1); child.hidden = depth >= 0; li.appendChild(child);
      tog.onclick = (e) => { e.stopPropagation(); child.hidden = !child.hidden; tog.textContent = child.hidden ? '▸' : '▾'; };
    }
    row.onclick = () => {
      if (it.url) { window.open(it.url, '_blank', 'noopener'); return; }
      if (it.dest) goToDest(D, it.dest);
      if (child && child.hidden) { child.hidden = false; tog.textContent = '▾'; }
      document.querySelectorAll('.ol-row.on').forEach((r) => r.classList.remove('on')); row.classList.add('on');
    };
    ul.appendChild(li);
  }
  return ul;
}
async function goToDest(D, dest) {
  if (D !== S) return;
  try {
    const d = typeof dest === 'string' ? await D.pdf.getDestination(dest) : dest;
    if (!d) return;
    const idx = typeof d[0] === 'object' && d[0] ? await D.pdf.getPageIndex(d[0]) : d[0];
    const P = D.pages[idx]; if (!P) return;
    let frac = 0;
    if (d[1] && d[1].name === 'XYZ' && d[3] != null) { await ensurePage(P); const [, y] = P.vp.convertToViewportPoint(d[2] || 0, d[3]); frac = Math.max(0, Math.min(0.95, y / P.h - 0.015)); }
    scrollToPage(idx, frac);
  } catch (e) { console.warn('dest', e); }
}
function buildThumbs(D) {
  const wrap = document.createElement('div'); wrap.className = 'thumbs';
  const TW = 118;
  const obs = new IntersectionObserver((ents) => {
    for (const en of ents) if (en.isIntersecting && !en.target._done) {
      en.target._done = true; const i = +en.target.dataset.i;
      (async () => {
        const P = D.pages[i]; const page = await ensurePage(P);
        const vp = page.getViewport({ scale: (TW * 2) / P.w });
        const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        await page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
        en.target.querySelector('.th-img').replaceChildren(c);
      })().catch(() => { en.target._done = false; });
    }
  }, { root: $('#sb-body'), rootMargin: '400px 0px' });
  D.pages.forEach((P, i) => {
    const t = document.createElement('div'); t.className = 'thumb'; t.dataset.i = i;
    t.innerHTML = `<div class="th-img" style="width:${TW}px;height:${Math.round(TW * P.h / P.w)}px"></div><div class="th-n">${i + 1}</div><button class="th-more" title="Page options">⋮</button>`;
    t.onclick = (e) => { if (e.target.closest('.th-more')) return; if (D === S) scrollToPage(i); };
    t.querySelector('.th-more').onclick = (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); pageMenu(i, r.left, r.bottom + 2); };
    t.oncontextmenu = (e) => { e.preventDefault(); pageMenu(i, e.clientX, e.clientY); };
    t.draggable = true;
    t.ondragstart = (e) => { e.dataTransfer.setData('application/x-fp-page', String(i)); e.dataTransfer.effectAllowed = 'move'; t.classList.add('dragging'); };
    t.ondragend = () => t.classList.remove('dragging');
    t.ondragover = (e) => { if (![...e.dataTransfer.types].includes('application/x-fp-page')) return; e.preventDefault(); const r = t.getBoundingClientRect(); t.classList.toggle('drop-before', e.clientY < r.top + r.height / 2); t.classList.toggle('drop-after', e.clientY >= r.top + r.height / 2); };
    t.ondragleave = () => t.classList.remove('drop-before', 'drop-after');
    t.ondrop = (e) => {
      const from = +e.dataTransfer.getData('application/x-fp-page'); if (isNaN(from)) return; e.preventDefault();
      const after = t.classList.contains('drop-after'); t.classList.remove('drop-before', 'drop-after');
      let to = i + (after ? 1 : 0); if (from < to) to--; if (to !== from) pageOp('move', from, { to });
    };
    wrap.appendChild(t); obs.observe(t);
  });
  wrap._obs = obs;
  return wrap;
}
let thumbT = 0;
function markThumb(force) {
  if (!SB.open || SB.tab !== 'pages' || !S.thumbsEl) return;
  const now = Date.now(); if (!force && now - thumbT < 120) return; thumbT = now;
  const cur = currentPage();
  const old = S.thumbsEl.querySelector('.thumb.cur'); if (old) old.classList.remove('cur');
  const t = S.thumbsEl.children[cur]; if (!t) return;
  t.classList.add('cur');
  const body = $('#sb-body'); const top = t.offsetTop - body.offsetTop;
  if (top < body.scrollTop || top + t.offsetHeight > body.scrollTop + body.clientHeight) body.scrollTop = top - body.clientHeight / 3;
}
function persistSB() { localStorage.setItem('fp_sb', SB.open ? '1' : '0'); localStorage.setItem('fp_sbtab', SB.tab); }
$('#btn-sidebar').onclick = () => { SB.open = !SB.open; persistSB(); renderSidebar(); requestAnimationFrame(refitVisible); };
$('#sb-close').onclick = () => { SB.open = false; persistSB(); renderSidebar(); requestAnimationFrame(refitVisible); };
document.querySelectorAll('#sidebar [data-sbtab]').forEach((b) => b.onclick = () => { SB.tab = b.dataset.sbtab; persistSB(); renderSidebar(); });

/* ---------- Notes panel: every annotation of the file, grouped by page ---------- */
const TYPE_LABEL = { hlr: 'Highlight', hl: 'Highlight (drawn)', ul: 'Underline', ink: 'Pen', text: 'Text', note: 'Note', img: 'Image', revisit: 'Revisit later' };
const SHAPE_LABEL = { arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse' };
function annotLabel(a) { return a.type === 'shape' ? SHAPE_LABEL[a.kind] || 'Shape' : TYPE_LABEL[a.type] || a.type; }
// Text under a highlight/underline, taken from the page's own text.
const ANN_TXT = new Map(); // key: page + rects -> text (kept off the annotation so it is never saved)
async function annotText(D, pi, a) {
  const ck = D.fileId + '|' + pi + '|' + JSON.stringify(a.rects);
  if (ANN_TXT.has(ck)) return ANN_TXT.get(ck);
  const t = await pageText(D, pi); const P = D.pages[pi]; await ensurePage(P);
  const parts = [];
  for (const r of a.rects) {
    const rh = r[3] - r[1]; let line = [];
    for (const seg of t.items) {
      const it = seg.it; if (!it.str) continue;
      const tx = it.transform; const n = Math.hypot(tx[0], tx[1]) || 1; const fh = Math.hypot(tx[2], tx[3]) || it.height || 10;
      if (Math.abs(tx[1]) / n > 0.2) continue; // skip rotated text
      const [ax, ay] = P.vp.convertToViewportPoint(tx[4], tx[5] + fh * 0.75);
      const [bx, by] = P.vp.convertToViewportPoint(tx[4] + it.width, tx[5] - fh * 0.2);
      const ix0 = Math.min(ax, bx), ix1 = Math.max(ax, bx), iy0 = Math.min(ay, by), iy1 = Math.max(ay, by);
      const ov = Math.min(iy1, r[3]) - Math.max(iy0, r[1]);
      if (ov < Math.min(rh, iy1 - iy0) * 0.5 || ix1 < r[0] || ix0 > r[2]) continue;
      const full = measureW(it.str) || 1; const s = it.str; let i0 = -1, i1 = -1;
      for (let i = 0; i < s.length; i++) {
        const cx = ix0 + (ix1 - ix0) * (measureW(s.slice(0, i)) + measureW(s[i]) / 2) / full;
        if (cx >= r[0] && cx <= r[2]) { if (i0 < 0) i0 = i; i1 = i; }
      }
      if (i0 >= 0) line.push({ x: ix0, s: s.slice(i0, i1 + 1) });
    }
    line.sort((p, q) => p.x - q.x);
    const txt = line.map((l) => l.s).join(' ').replace(/\s+/g, ' ').trim();
    if (txt) parts.push(txt);
  }
  const res = parts.join(' ').replace(/(\w)- (\w)/g, '$1$2');
  if (ANN_TXT.size > 3000) ANN_TXT.clear();
  ANN_TXT.set(ck, res);
  return res;
}
function sortedAnnots(D) {
  const out = [];
  D.annots.forEach((list, pi) => {
    const arr = (list || []).slice().sort((p, q) => { const bp = bbox(p), bq = bbox(q); return bp[1] - bq[1] || bp[0] - bq[0]; });
    for (const a of arr) out.push({ pi, a });
  });
  return out;
}
let notesT = 0;
function refreshNotesPanel() {
  if (!SB.open || SB.tab !== 'notes') return;
  clearTimeout(notesT); notesT = setTimeout(renderNotesPanel, 250);
}
async function renderNotesPanel() {
  const D = S; const body = $('#sb-body');
  if (!D.pdf || !D.pages.length) return;
  const all = sortedAnnots(D);
  const wrap = document.createElement('div'); wrap.className = 'annlist';
  const head = document.createElement('div'); head.className = 'ann-head';
  head.innerHTML = `<span>${all.length} annotation${all.length === 1 ? '' : 's'}</span>`;
  const cp = document.createElement('button'); cp.className = 'btn small'; cp.textContent = 'Copy all'; cp.disabled = !all.length;
  cp.onclick = () => copyAllNotes(D);
  head.appendChild(cp); wrap.appendChild(head);
  if (!all.length) { const e = document.createElement('div'); e.className = 'sb-empty'; e.innerHTML = 'No annotations yet.<br>Highlights, notes, drawings and images you add will be listed here.'; wrap.appendChild(e); }
  let lastPi = -1;
  for (const { pi, a } of all) {
    if (pi !== lastPi) { const h = document.createElement('div'); h.className = 'ann-page'; h.textContent = 'Page ' + (pi + 1); wrap.appendChild(h); lastPi = pi; }
    const row = document.createElement('div'); row.className = 'ann-row'; row.dataset.id = a.id;
    const chip = document.createElement('span'); chip.className = 'ann-chip';
    chip.style.background = a.type === 'revisit' ? (a.done ? '#22a05a' : '#f59e0b') : a.type === 'note' ? '#ffd133' : a.type === 'img' ? 'linear-gradient(135deg,#7cc6ff,#7ee081)' : (a.color || '#999');
    if (a.type === 'ul') chip.classList.add('ul');
    const main = document.createElement('div'); main.className = 'ann-main';
    const ty = document.createElement('div'); ty.className = 'ann-type'; ty.textContent = annotLabel(a);
    const tx = document.createElement('div'); tx.className = 'ann-text';
    if (a.type === 'note' || a.type === 'text') tx.textContent = a.text || (a.type === 'note' ? '(empty note)' : '');
    else if (a.type === 'revisit') tx.textContent = (a.done ? '✓ ' : '') + (a.note || (a.snip ? '“' + a.snip + '”' : ''));
    else if (a.type === 'hlr' || a.type === 'ul') { tx.textContent = '…'; annotText(D, pi, a).then((t) => { tx.textContent = t ? '“' + t + '”' : ''; }).catch(() => { tx.textContent = ''; }); }
    if (!tx.textContent && a.type !== 'hlr' && a.type !== 'ul') tx.remove();
    main.append(ty, tx); row.append(chip, main);
    row.onclick = () => goToAnnot(D, pi, a);
    wrap.appendChild(row);
  }
  if (S === D && SB.open && SB.tab === 'notes') { const st = body.scrollTop; body.replaceChildren(wrap); body.scrollTop = st; }
}
function goToAnnot(D, pi, a) {
  if (D !== S) return;
  if (!(S.annots[pi] || []).includes(a)) return refreshNotesPanel();
  const P = S.pages[pi]; const [x0, y0] = bbox(a);
  S.el.scrollTop = P.el.offsetTop + y0 * S.scale - S.el.clientHeight / 3;
  const x = P.el.offsetLeft + x0 * S.scale;
  if (x < S.el.scrollLeft || x > S.el.scrollLeft + S.el.clientWidth - 40) S.el.scrollLeft = Math.max(0, x - 60);
  if (S.tool !== 'pointer') setTool('pointer');
  if (a.type === 'note') { clearSel(); requestAnimationFrame(() => openNote(P, a)); return; }
  if (a.type === 'revisit') { clearSel(); rvPulse(a); return; }
  select(pi, a);
  document.querySelectorAll('.ann-row.on').forEach((r) => r.classList.remove('on'));
  const row = document.querySelector(`.ann-row[data-id="${a.id}"]`); if (row) row.classList.add('on');
}
async function copyAllNotes(D) {
  const lines = []; let lastPi = -1;
  for (const { pi, a } of sortedAnnots(D)) {
    let t = '';
    if (a.type === 'hlr' || a.type === 'ul') { t = await annotText(D, pi, a).catch(() => ''); if (!t) continue; t = (a.type === 'ul' ? 'Underline: ' : '') + '“' + t + '”'; }
    else if (a.type === 'note') { if (!a.text) continue; t = 'Note: ' + a.text.replace(/\n+/g, ' '); }
    else if (a.type === 'text') { if (!a.text) continue; t = 'Text: ' + a.text.replace(/\n+/g, ' '); }
    else continue;
    if (pi !== lastPi) { if (lines.length) lines.push(''); lines.push('Page ' + (pi + 1)); lastPi = pi; }
    lines.push('• ' + t);
  }
  if (!lines.length) { toast('Nothing to copy — no highlighted text or notes'); return; }
  const out = (D.name || 'Document') + '\n\n' + lines.join('\n') + '\n';
  window.__lastCopy = out;
  try { await navigator.clipboard.writeText(out); toast('Copied summary'); }
  catch { const ta = document.createElement('textarea'); ta.value = out; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('Copied summary'); } catch { toast('Could not copy'); } ta.remove(); }
}

/* ---------- Page bookmarks (per file, in this browser) ---------- */
function getBookmarks(D = S) { try { return JSON.parse(localStorage.getItem('fp_bm_' + D.fileId) || '[]'); } catch { return []; } }
function setBookmarks(list, D = S) { list = [...new Set(list)].sort((a, b) => a - b); if (list.length) localStorage.setItem('fp_bm_' + D.fileId, JSON.stringify(list)); else localStorage.removeItem('fp_bm_' + D.fileId); }
function toggleBookmark() {
  if (S === EMPTY || !S.pages.length) return;
  const pg = currentPage(); const list = getBookmarks();
  const i = list.indexOf(pg);
  if (i >= 0) { list.splice(i, 1); toast('Bookmark removed (page ' + (pg + 1) + ')'); } else { list.push(pg); toast('Page ' + (pg + 1) + ' bookmarked'); }
  setBookmarks(list); updateBookmarkBtn();
  if (SB.open && SB.tab === 'bookmarks') renderBookmarksPanel();
}
function updateBookmarkBtn() {
  const on = S !== EMPTY && S.pages.length && getBookmarks().includes(currentPage());
  $('#btn-bookmark').classList.toggle('active', !!on);
  $('#btn-bookmark').title = on ? 'Remove bookmark from this page (B)' : 'Bookmark this page (B)';
}
$('#btn-bookmark').onclick = toggleBookmark;
function renderBookmarksPanel() {
  const D = S; const body = $('#sb-body');
  if (!D.pdf || !D.pages.length) return;
  const list = getBookmarks(D).filter((p) => p < D.pages.length);
  const wrap = document.createElement('div'); wrap.className = 'annlist';
  if (!list.length) { wrap.innerHTML = '<div class="sb-empty">No bookmarks yet.<br>Press <b>B</b> or the bookmark button to mark the current page.</div>'; }
  for (const pg of list) {
    const row = document.createElement('div'); row.className = 'bm-row';
    row.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg>';
    const main = document.createElement('div'); main.className = 'ann-main';
    const t = document.createElement('div'); t.className = 'ann-type'; t.textContent = 'Page ' + (pg + 1);
    const sn = document.createElement('div'); sn.className = 'ann-text';
    pageText(D, pg).then((tx) => { const raw = tx.items.map((x) => x.it.str).join(' ').replace(/\s+/g, ' ').trim(); sn.textContent = raw.slice(0, 90); }).catch(() => {});
    main.append(t, sn);
    const x = document.createElement('button'); x.className = 'bm-x'; x.title = 'Remove bookmark'; x.textContent = '×';
    x.onclick = (e) => { e.stopPropagation(); setBookmarks(getBookmarks(D).filter((p) => p !== pg), D); updateBookmarkBtn(); renderBookmarksPanel(); };
    row.append(main, x);
    row.onclick = () => { if (D === S) { scrollToPage(pg); updateBookmarkBtn(); } };
    row.oncontextmenu = (e) => { e.preventDefault(); if (D === S) pageMenu(pg, e.clientX, e.clientY); };
    wrap.appendChild(row);
  }
  if (S === D && SB.open && SB.tab === 'bookmarks') body.replaceChildren(wrap);
}

/* ---------- Full-screen reading mode (F) ---------- */
let READING = false;
function setReading(on) {
  if (on === READING) return;
  READING = on;
  document.body.classList.toggle('reading', on);
  hideSelMenu(); $('#splitmenu').classList.add('hidden');
  try {
    if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  } catch {}
  requestAnimationFrame(refitVisible);
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && READING) setReading(false); });
$('#btn-full').onclick = () => setReading(true);
$('#full-exit').onclick = () => setReading(false);

/* ============================== Split view ============================== */
function renderSplitMenu() {
  const m = $('#splitmenu'); m.innerHTML = '';
  const add = (label, fn, cls) => { const b = document.createElement('button'); b.className = cls || ''; b.innerHTML = label; b.onclick = () => { m.classList.add('hidden'); fn(); }; m.appendChild(b); };
  if (SPLIT) { add('Exit split view', exitSplit, 'strong'); return; }
  const others = DOCS.filter((d) => d !== S);
  const h = document.createElement('div'); h.className = 'sm-h'; h.textContent = 'Open beside this file:'; m.appendChild(h);
  for (const d of others) add(`<span class="sm-ic">PDF</span>${esc(d.name || 'Untitled')}`, () => enterSplit(d));
  add('<span class="sm-ic folder">+</span>Choose another file from Drive…', () => {
    PENDING_SPLIT = S; $('#split-hint').classList.remove('hidden'); $('#split-hint-name').textContent = S.name;
    location.hash = '#/';
  }, 'strong');
}
function enterSplit(d) {
  if (d === S || S === EMPTY) return;
  SPLIT = [S, d];
  showDocs(SPLIT); renderTabs();
  if (!d.loaded && !d.loading) { activate(d); history.replaceState(null, '', '#/f/' + d.fileId); loadDoc(d); return; }
  requestAnimationFrame(() => { refitVisible(); for (const x of SPLIT) for (const P of x.pages) if (P.visible) renderPage(P); });
}
function exitSplit() {
  SPLIT = null; showDocs([S]); renderTabs();
  requestAnimationFrame(refitVisible);
}
$('#btn-split').onclick = (e) => { e.stopPropagation(); const m = $('#splitmenu'); if (m.classList.contains('hidden')) { renderSplitMenu(); m.classList.remove('hidden'); } else m.classList.add('hidden'); };
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#splitmenu') && !e.target.closest('#btn-split')) $('#splitmenu').classList.add('hidden'); });
$('#split-cancel').onclick = () => { PENDING_SPLIT = null; $('#split-hint').classList.add('hidden'); };


/* ============================== Translate, define & read aloud ============================== */
const LANGS = [['en', 'English'], ['ar', 'Arabic'], ['de', 'German'], ['fr', 'French'], ['es', 'Spanish'], ['tr', 'Turkish']];
const TR = { src: localStorage.getItem('fp_tr_src') || 'en', tl: localStorage.getItem('fp_tr_tl') || 'ar' };
const SPEECH_LANG = { en: 'en-US', ar: 'ar-SA', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', tr: 'tr-TR' };
const isArabic = (t) => /[\u0600-\u06FF]/.test(t);
function speak(text, lang) {
  lang = lang || (isArabic(text) ? 'ar' : TR.src === 'auto' ? 'en' : TR.src);
  try {
    const synth = window.speechSynthesis;
    if (!synth) throw new Error('no speech');
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text.slice(0, 2000));
    u.lang = SPEECH_LANG[lang] || lang; u.rate = 0.95;
    const voices = synth.getVoices();
    const v = voices.find((x) => x.lang === u.lang && /Google/.test(x.name)) || voices.find((x) => x.lang && x.lang.startsWith(lang));
    if (v) u.voice = v;
    synth.speak(u);
  } catch {
    const a = new Audio('https://translate.google.com/translate_tts?ie=UTF-8&client=gtx&tl=' + lang + '&q=' + encodeURIComponent(text.slice(0, 200)));
    a.play().catch(() => toast('Could not read aloud'));
  }
}
if (window.speechSynthesis) speechSynthesis.getVoices();
// Where the current selection is: page, a spot for a note, and screen position for the popup.
function selectionAnchor() {
  const rects = selectionRects(); if (!rects) return null;
  const text = getSelection().toString().replace(/\s+/g, ' ').trim(); if (!text) return null;
  const r = rects[rects.length - 1], f = rects[0];
  const P = S.pages.find((p) => { const bb = p.el.getBoundingClientRect(); return r.top >= bb.top - 2 && r.top <= bb.bottom; });
  if (!P) return null;
  const bb = P.el.getBoundingClientRect(), k = S.scale;
  const pu = (rc) => ({ x0: (rc.left - bb.left) / k, y0: (rc.top - bb.top) / k, x1: (rc.right - bb.left) / k, y1: (rc.bottom - bb.top) / k });
  const F = pu(f), L = pu(r);
  // note icon a bit smaller than the text line: big text -> not tiny, small text -> not huge
  const sz = Math.max(6, Math.min(18, round((F.y1 - F.y0) * 0.8)));
  // what is already on the page: text pieces and other notes
  const busy = [];
  const tl = P.el.querySelector('.textLayer');
  if (tl) for (const sp of tl.querySelectorAll('span')) { if (!sp.textContent.trim()) continue; const q = pu(sp.getBoundingClientRect()); if (q.x1 - q.x0 > 0.5) busy.push(q); }
  for (const a of (S.annots[P.i] || [])) if (a.type === 'note') { const ns = noteSize(a); busy.push({ x0: a.x, y0: a.y, x1: a.x + ns, y1: a.y + ns }); }
  const free = (x, y) => x >= 0 && y >= 0 && x + sz <= P.w && y + sz <= P.h && !busy.some((q) => x < q.x1 - 0.3 && x + sz > q.x0 + 0.3 && y < q.y1 - 0.3 && y + sz > q.y0 + 0.3);
  const midY = (L.y0 + L.y1) / 2 - sz / 2;
  const cands = [
    [F.x0, F.y0 - sz - 0.5],            // above the start of the selection (preferred)
    [(F.x0 + F.x1) / 2 - sz / 2, F.y0 - sz - 0.5],
    [L.x1 + 1.5, midY],                  // right after it
    [F.x0 - sz - 1.5, (F.y0 + F.y1) / 2 - sz / 2], // before it
    [F.x0, L.y1 + 0.5],                  // below
  ];
  let pos = cands.find(([x, y]) => free(x, y));
  if (!pos) pos = F.y0 - sz - 0.5 >= 0 ? cands[0] : cands[2];
  return {
    text: text.slice(0, 1000), P, D: S, ns: sz,
    nx: round(Math.max(0, Math.min(P.w - sz, pos[0]))), ny: round(Math.max(0, Math.min(P.h - sz, pos[1]))),
    left: f.left, top: f.top, bottom: r.bottom,
  };
}
function addNoteText(an, text) {
  if (S !== an.D || S.readOnly) { toast(S.readOnly ? 'This file is read-only' : 'Switch back to that file first'); return; }
  const a = { id: rid(), type: 'note', x: an.nx, y: an.ny, s: an.ns || NOTE_DEF, text };
  pushUndo(); addAnnot(an.P.i, a); toast('Added as a note');
}
function copyText(t) {
  const done = () => toast('Copied');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(() => fallbackCopy(t));
  else fallbackCopy(t);
  function fallbackCopy(x) { const ta = document.createElement('textarea'); ta.value = x; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); done(); } catch {} ta.remove(); }
}
function closeTranslate() { const p = document.getElementById('trpop'); if (p) p.remove(); }
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#trpop')) closeTranslate(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTranslate(); }, true);

async function fetchJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }
async function googleTranslate(text, sl, tl) {
  const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&hl=en&dt=t&dt=bd&dt=md&dt=rm&dj=1&q=` + encodeURIComponent(text);
  return fetchJSON(u);
}
// Last resort: a short AI definition (Gemini, through the user's own Apps Script — the key never reaches the browser).
function aiDefine(text) {
  return new Promise((res) => {
    const run = HOSTED && hostRun(); if (!run) return res('');
    const t = setTimeout(() => res(''), 15000);
    try { run.withSuccessHandler((r) => { clearTimeout(t); res(typeof r === 'string' ? r.trim() : ''); }).withFailureHandler(() => { clearTimeout(t); res(''); }).aiDefine(String(text).slice(0, 1500)); } catch { clearTimeout(t); res(''); }
  });
}
// Definition sources, shown together in this order: Dictionary → Wikipedia → Gemini AI (each only if it has something).
async function dictDefs(text, g) {
  const out = [], word = text.trim();
  if (/^[A-Za-z][A-Za-z'\-]*$/.test(word)) {
    try {
      const j = await fetchJSON('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word.toLowerCase()));
      for (const e of j) for (const m of e.meanings || []) for (const d of (m.definitions || []).slice(0, 2)) out.push({ pos: m.partOfSpeech, def: d.definition, ex: d.example, src: 'Dictionary' });
    } catch {}
  }
  if (!out.length && g && g.definitions) for (const d of g.definitions) for (const en of (d.entry || []).slice(0, 2)) out.push({ pos: d.pos, def: en.gloss, ex: en.example, src: 'Dictionary (Google)' });
  return out.slice(0, 4);
}
async function wikiDefs(text) {
  const word = text.trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z][A-Za-z0-9'\-, ()&]{1,80}$/.test(word) || word.split(' ').length > 6) return [];
  const sum = async (title) => {
    try {
      const j = await fetchJSON('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')));
      if (j.extract && j.type !== 'disambiguation') return [{ pos: '', def: j.extract.split(/(?<=\.)\s/).slice(0, 2).join(' '), src: 'Wikipedia', url: j.content_urls && j.content_urls.desktop && j.content_urls.desktop.page }];
    } catch {}
    return null;
  };
  // 1) the exact title, then "Sentence case" (Wikipedia titles are case-sensitive after the first letter)
  for (const t of [...new Set([word, word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()])]) { const r = await sum(t); if (r) return r; }
  // 2) search, but accept only a title that really matches the words (no unrelated articles)
  try {
    const sj = await fetchJSON('https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=5&srsearch=' + encodeURIComponent(word));
    const qw = word.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
    const hit = ((sj.query && sj.query.search) || []).find((r) => {
      const tw = r.title.toLowerCase().replace(/\(.*?\)/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      const inTitle = qw.filter((w) => tw.some((x) => x.startsWith(w.slice(0, 5)))).length;
      return qw.length && inTitle / qw.length >= 0.75 && tw.length <= qw.length + 2;
    });
    if (hit) { const r = await sum(hit.title); if (r) return r; }
  } catch {}
  return [];
}
async function aiDefs(text) { const ai = await aiDefine(text); return ai ? [{ pos: '', def: ai, src: 'Gemini AI' }] : []; }
function langSelect(cur, withAuto, onChange) {
  const s = document.createElement('select'); s.className = 'tr-lang';
  for (const [c, n] of (withAuto ? [['auto', 'Detect language']] : []).concat(LANGS)) { const o = document.createElement('option'); o.value = c; o.textContent = n; if (c === cur) o.selected = true; s.appendChild(o); }
  s.onchange = () => onChange(s.value);
  s.addEventListener('pointerdown', (e) => e.stopPropagation());
  return s;
}
function iconBtn(html, title, fn, cls = '') {
  const b = document.createElement('button'); b.className = 'tr-ib ' + cls; b.innerHTML = html; b.title = title;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  b.onclick = (e) => { e.stopPropagation(); fn(); };
  return b;
}
async function openTranslate(an) {
  closeTranslate();
  getSelection().removeAllRanges();
  const pop = document.createElement('div'); pop.id = 'trpop'; pop.className = 'trpop';
  document.body.appendChild(pop);
  const place = () => {
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let x = Math.max(8, Math.min(an.left, innerWidth - w - 8));
    let y = an.bottom + 10; if (y + h > innerHeight - 8) y = Math.max(8, an.top - h - 10);
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
  };
  const render = async () => {
    const sl = isArabic(an.text) ? 'ar' : TR.src;
    const tl = isArabic(an.text) && TR.tl === 'ar' ? 'en' : TR.tl;
    pop.innerHTML = '';
    const head = document.createElement('div'); head.className = 'tr-head';
    head.appendChild(langSelect(sl, true, (v) => { TR.src = v; localStorage.setItem('fp_tr_src', v); render(); }));
    head.appendChild(iconBtn('×', 'Close', closeTranslate, 'tr-x'));
    pop.appendChild(head);
    const src = document.createElement('div'); src.className = 'tr-src';
    src.appendChild(iconBtn(ICON.speak, 'Read aloud', () => speak(an.text, sl === 'auto' ? undefined : sl)));
    const st = document.createElement('div'); st.className = 'tr-word'; st.textContent = an.text.length > 140 ? an.text.slice(0, 140) + '…' : an.text; st.dir = 'auto';
    src.appendChild(st); pop.appendChild(src);
    const ph = document.createElement('div'); ph.className = 'tr-phon'; pop.appendChild(ph);
    const tlRow = document.createElement('div'); tlRow.className = 'tr-tlrow';
    tlRow.appendChild(langSelect(tl, false, (v) => { TR.tl = v; localStorage.setItem('fp_tr_tl', v); render(); }));
    pop.appendChild(tlRow);
    const body = document.createElement('div'); body.className = 'tr-body'; body.innerHTML = '<div class="tr-load">Translating…</div>';
    pop.appendChild(body);
    place();
    let g = null;
    try { g = await googleTranslate(an.text, sl, tl); } catch (e) { body.innerHTML = '<div class="tr-load">Could not reach Google Translate. Check your internet.</div>'; place(); }
    if (!document.body.contains(pop)) return;
    body.innerHTML = '';
    if (g) {
      const trans = (g.sentences || []).map((x) => x.trans || '').join('').trim();
      const translit = (g.sentences || []).map((x) => x.src_translit || '').join('').trim();
      if (translit) ph.textContent = translit;
      const tr = document.createElement('div'); tr.className = 'tr-main';
      tr.appendChild(iconBtn(ICON.speak, 'Read translation aloud', () => speak(trans, tl)));
      const tt = document.createElement('div'); tt.className = 'tr-trans'; tt.textContent = trans; tt.dir = 'auto'; tr.appendChild(tt);
      const acts = document.createElement('div'); acts.className = 'tr-acts';
      acts.appendChild(iconBtn(ICON.copy, 'Copy translation', () => copyText(trans)));
      acts.appendChild(iconBtn(ICON.note, 'Add translation as a note', () => addNoteText(an, an.text + ' — ' + trans)));
      tr.appendChild(acts); body.appendChild(tr);
      if (g.dict && g.dict.length) {
        const dl = document.createElement('div'); dl.className = 'tr-dict';
        for (const d of g.dict.slice(0, 4)) {
          const row = document.createElement('div'); row.className = 'tr-drow';
          const terms = (d.terms || []).slice(0, 6);
          const sep = isArabic(terms[0] || '') ? '، ' : ', ';
          row.innerHTML = `<span class="tr-pos">${esc(d.pos || '')}</span><span class="tr-terms" dir="auto">${esc(terms.join(sep))}</span>`;
          dl.appendChild(row);
        }
        body.appendChild(dl);
      }
    }
    place();
    // definitions (English)
    if (sl === 'en' || (sl === 'auto' && g && g.src === 'en') || (g && g.src === 'en') || /^[A-Za-z]/.test(an.text) && !isArabic(an.text)) {
      const dh = document.createElement('div'); dh.className = 'tr-sec'; dh.textContent = 'Definition'; body.appendChild(dh);
      const dbox = document.createElement('div'); dbox.className = 'tr-defs'; body.appendChild(dbox);
      const wait = document.createElement('div'); wait.className = 'tr-load'; wait.textContent = 'Looking up…'; dbox.appendChild(wait); place();
      const slots = [dictDefs(an.text, g), wikiDefs(an.text), aiDefs(an.text)].map((pr) => { const sl = document.createElement('div'); dbox.insertBefore(sl, wait); return { sl, pr }; });
      let found = 0, left = slots.length;
      await Promise.all(slots.map(async ({ sl, pr }) => {
        let defs = []; try { defs = await pr; } catch {}
        if (!document.body.contains(pop)) return;
        for (const d of defs) {
          found++;
          const row = document.createElement('div'); row.className = 'tr-def';
          const txt = document.createElement('div'); txt.className = 'tr-deftext';
          txt.innerHTML = (d.pos ? `<span class="tr-pos">${esc(d.pos)}</span> ` : '') + esc(d.def) + (d.ex ? `<div class="tr-ex">“${esc(d.ex)}”</div>` : '') + `<div class="tr-srcname">${esc(d.src)}${d.url ? ` · <a href="${esc(d.url)}" target="_blank" rel="noopener">read more</a>` : ''}</div>`;
          const acts = document.createElement('div'); acts.className = 'tr-acts';
          acts.appendChild(iconBtn(ICON.copy, 'Copy definition', () => copyText(d.def)));
          acts.appendChild(iconBtn(ICON.note, 'Add definition as a note', () => addNoteText(an, an.text + ': ' + d.def)));
          row.append(txt, acts); sl.appendChild(row);
        }
        if (--left === 0) { if (found) wait.remove(); else wait.textContent = 'No definition found.'; }
        place();
      }));
      if (!document.body.contains(pop)) return;
      place();
    }
    const foot = document.createElement('div'); foot.className = 'tr-foot';
    foot.innerHTML = `<span>GOOGLE TRANSLATE</span><a href="https://translate.google.com/?sl=${sl}&tl=${tl}&text=${encodeURIComponent(an.text)}&op=translate" target="_blank" rel="noopener">MORE »</a>`;
    pop.appendChild(foot); place();
  };
  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  pop.addEventListener('keydown', (e) => e.stopPropagation());
  await render();
}

/* ============================== Keyboard ============================== */
// Alt+1..9 = tab N, Alt+←/→ = previous/next tab (works everywhere, also while typing)
document.addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || !$('#login').classList.contains('hidden')) return;
  const inViewer = !$('#viewer').classList.contains('hidden');
  let target = null;
  const dm = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code);
  if (dm) { e.preventDefault(); const n = +dm[1]; target = n === 9 ? DOCS[DOCS.length - 1] : DOCS[n - 1]; if (!target) return; }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (!DOCS.length) return;
    const cur = inViewer ? DOCS.indexOf(S) : -1;
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const ni = cur < 0 ? (dir > 0 ? 0 : DOCS.length - 1) : (cur + dir + DOCS.length) % DOCS.length;
    target = DOCS[ni];
  } else return;
  if (target && !(inViewer && target === S)) location.hash = '#/f/' + target.fileId;
}, true);

document.addEventListener('keydown', (e) => {
  if ($('#viewer').classList.contains('hidden')) return;
  const typing = e.target.closest && e.target.closest('textarea, input');
  const mod = e.ctrlKey || e.metaKey;
  // Use the physical key (e.code) so shortcuts work with an Arabic keyboard layout too.
  const kc = /^Key([A-Z])$/.exec(e.code || '');
  const L = kc ? kc[1].toLowerCase() : (e.key || '').toLowerCase();
  const dg = /^(?:Digit|Numpad)([0-9])$/.exec(e.code || '');
  const D1 = dg ? dg[1] : e.key;
  if (mod && (e.code === 'BracketRight' || e.code === 'BracketLeft') && (S.editing && S.editing.a.type === 'text' || (S.sel && S.sel.a.type === 'text'))) { e.preventDefault(); bumpFont(e.code === 'BracketRight' ? 1 : -1); return; }
  if (mod && L === 'f') { e.preventDefault(); openFind(); return; }
  if (mod && L === 's') { e.preventDefault(); if (S.editing) S.editing.commit(); if (!S.dirty && !S.saving) toast(S.readOnly ? 'This file is read-only' : 'All changes saved ✓'); else scheduleSave(0); return; }
  if (typing) return;
  if (mod && !e.shiftKey && L === 'z') { e.preventDefault(); undo(); return; }
  if (mod && (L === 'y' || (e.shiftKey && L === 'z'))) { e.preventDefault(); redo(); return; }
  if (mod && (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')) { e.preventDefault(); setScale(S.scale * 1.15); return; }
  if (mod && (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract')) { e.preventDefault(); setScale(S.scale / 1.15); return; }
  if (mod && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) { e.preventDefault(); $('#zoomval').click(); return; }
  if (mod || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && !S.readOnly) { e.preventDefault(); pushUndo(); removeAnnot(S.sel.pi, S.sel.a); return; }
  if (e.key === 'Escape') { if (READING) { setReading(false); return; } clearSel(); if (S.tool !== 'pointer') setTool('pointer'); return; }
  const key = L;
  if (key === 'f') { e.preventDefault(); setReading(!READING); return; }
  if (key === 'b') { toggleBookmark(); return; }
  if (/^[1-5]$/.test(D1)) {
    const k = styleKey(); const c = k && PALETTE[k][+D1 - 1];
    if (c) { TOOLSTYLE[k].color = c; persistStyle(); renderStyle(); applyStyleToSel(); }
    return;
  }
  const map = { v: 'pointer', p: 'pen', h: 'hl', u: 'ul', e: 'eraser', t: 'text', n: 'note', s: 'snip', r: 'shape' };
  const t = map[key]; if (t) { setTool(t); return; }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const c = currentPage(); const P = S.pages[c]; const atTop = P && Math.abs(S.el.scrollTop - P.el.offsetTop) < 12; scrollToPage(e.key === 'ArrowRight' ? Math.min(S.pages.length - 1, c + 1) : (atTop ? Math.max(0, c - 1) : c)); return; }
});

/* ============================== Saving ============================== */
function setStatus(st, extra, D = S) {
  D.saveState = st;
  renderTabs();
  if (D !== S) return;
  const el = $('#status'); el.className = 'status';
  const map = {
    saved: ['✓ Saved to Drive', 'saved'], dirty: ['● Unsaved changes', ''], saving: ['⟳ Saving' + (extra ? ' ' + extra : '…'), 'saving'],
    error: ['⚠ Save failed — click to retry', 'error'], auth: ['⚠ Session expired — click to reconnect', 'error'],
    ro: ['Read-only', ''], conflict: ['⚠ File changed elsewhere', 'error'],
  };
  const [t, c] = map[st] || ['', '']; el.textContent = t; if (c) el.classList.add(c);
}
$('#status').onclick = async () => {
  const D = S;
  if (D.saveState === 'auth') { try { await requestToken(''); for (const d of DOCS) if (d.saveState === 'auth') scheduleSave(0, d); } catch {} }
  else if (D.saveState === 'error') scheduleSave(0, D);
  else if (D.saveState === 'conflict') resolveConflict(D);
};
function markDirty() {
  const D = S;
  if (D.readOnly || D === EMPTY) return;
  D.dirty = true; D.dirtyAt = Date.now();
  refreshNotesPanel(); rvSched(D);
  if (!D.saving) setStatus('dirty', null, D);
  scheduleSave(Math.min(20000, Math.max(1500, D.lastSaveMs * 1.2)), D);
}
function scheduleSave(ms, D = S) {
  if (D.readOnly || D.closed) return;
  clearTimeout(D.saveTimer);
  D.saveTimer = setTimeout(() => doSave(D), ms);
}
function flushSave(D = S) {
  if (!D.dirty && !D.saving) return Promise.resolve();
  return new Promise((res) => { D.flushWaiters.push(res); if (!D.saving) scheduleSave(0, D); });
}
function releaseWaiters(D) { const w = D.flushWaiters; D.flushWaiters = []; w.forEach((r) => r()); }
async function doSave(D) {
  if (D.saving || !D.dirty || D.readOnly || D.closed) { if (!D.dirty && !D.saving) releaseWaiters(D); return; }
  if (D === S && S.editing) { scheduleSave(1500, D); return; }
  D.saving = true; D.dirty = false;
  const fileId = D.fileId; const t0 = Date.now();
  setStatus('saving', null, D);
  try {
    await D.docReady;
    if (!D.doc) throw new Error('File not ready for editing');
    if (!DEMO) {
      if (!tokenValid()) throw new AuthError('expired');
      const m = await (await gfetch(`${API}/files/${fileId}?fields=headRevisionId&supportsAllDrives=true`)).json();
      if (D.rev && m.headRevisionId && m.headRevisionId !== D.rev && !D.forceOverwrite) { const err = new Error('conflict'); err.conflict = true; throw err; }
    }
    const images = new Map(D.images);
    for (const list of D.annots) for (const a of list) if (a.type === 'text' && a.text) images.set('t:' + a.id, textImage(a, D));
    const transforms = [];
    for (const P of D.pages) { await ensurePage(P); transforms.push(P.vp.transform); }
    const bytes = await buildBytes(D.doc, D.annots, images, transforms);
    if (D.closed) return;
    if (DEMO) { window.__lastSave = bytes; await new Promise((r) => setTimeout(r, 200)); }
    else {
      const res = await uploadBytes(fileId, bytes, (p) => setStatus('saving', Math.round(p * 100) + '%', D));
      D.rev = res.headRevisionId || D.rev; D.forceOverwrite = false;
    }
    D.lastSaveMs = Date.now() - t0;
    if (!D.dirty) setStatus('saved', null, D);
  } catch (e) {
    console.error('save failed', e);
    D.dirty = true; D.saving = false;
    if (e instanceof AuthError) setStatus('auth', null, D);
    else if (e.conflict) { setStatus('conflict', null, D); if (D === S) resolveConflict(D); }
    else { setStatus('error', null, D); clearTimeout(D.saveTimer); D.saveTimer = setTimeout(() => doSave(D), 15000); }
    releaseWaiters(D);
    return;
  }
  D.saving = false;
  if (D.dirty) scheduleSave(D.flushWaiters.length ? 0 : 1500, D);
  else releaseWaiters(D);
  renderTabs();
}
async function resolveConflict(D = S) {
  const v = await modal('"' + D.name + '" was modified somewhere else (another device or app) after you opened it here. Saving will overwrite those changes with your version.', [['Overwrite', 'over', 'danger'], ['Reload file (discard my unsaved changes)', 'reload', 'primary']]);
  if (v === 'over') { D.forceOverwrite = true; scheduleSave(0, D); }
  else { D.dirty = false; resetDoc(D); if (D === S) loadDoc(D); }
}
function uploadBytes(id, bytes, onp) {
  return new Promise(async (res, rej) => {
    try {
      const t = await getToken();
      const fields = 'id,headRevisionId,modifiedTime';
      const xhrPut = (url, headers) => {
        const x = new XMLHttpRequest(); x.open(url.method || 'PATCH', url.href);
        for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
        x.upload.onprogress = (e) => { if (e.lengthComputable) onp(e.loaded / e.total); };
        x.onload = () => { if (x.status === 401) return rej(new AuthError('401')); if (x.status >= 200 && x.status < 300) { try { res(JSON.parse(x.responseText)); } catch { res({}); } } else rej(new Error('upload ' + x.status)); };
        x.onerror = () => rej(new Error('network'));
        x.send(new Blob([bytes], { type: 'application/pdf' }));
      };
      if (bytes.length > 5 * 1048576) {
        const init = await fetch(`${UP}/files/${id}?uploadType=resumable&supportsAllDrives=true&fields=${fields}`, {
          method: 'PATCH', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/pdf' }, body: '{}',
        });
        const loc = init.ok && init.headers.get('Location');
        if (loc) return xhrPut({ href: loc, method: 'PUT' }, {});
        if (init.status === 401) return rej(new AuthError('401'));
      }
      xhrPut({ href: `${UP}/files/${id}?uploadType=media&supportsAllDrives=true&fields=${fields}`, method: 'PATCH' }, { Authorization: 'Bearer ' + t, 'Content-Type': 'application/pdf' });
    } catch (e) { rej(e); }
  });
}

/* ============================== Page tools (sidebar ▸ Pages: ⋮ / right-click / long-press) ============================== */
const PG_ICON = {
  rotR: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 11-2.3-5.6"/><path d="M20 4v5h-5"/></svg>',
  rotL: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 102.3-5.6"/><path d="M4 4v5h5"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  ins: '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M12 9v6M9 12h6"/></svg>',
  dup: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 00-2-2H6a2 2 0 00-2 2v11a2 2 0 002 2h2"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  dl: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>',
  img: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-3.1-3.1a2 2 0 00-2.8 0L6 21"/></svg>',
};
// whole page (with highlights, notes, drawings) as a sharp PNG on the clipboard — paste anywhere with Ctrl+V
async function copyPageImage(i) {
  const P = S.pages[i]; if (!P) return;
  hideCtx(); toast('Copying page ' + (i + 1) + '…');
  await ensurePage(P);
  copyRegion(P, [0, 0, P.vp.width, P.vp.height]);
}
function pageMenu(i, x, y) {
  const n = S.pages.length;
  showCtx(x, y, [
    { icon: PG_ICON.img, label: 'Copy page as image', run: () => copyPageImage(i) },
    ...(S.readOnly ? [] : [{ icon: RV_FLAG, label: 'Revisit this page later', run: () => rvAddPage(i) }]),
    '-',
    { icon: PG_ICON.rotR, label: 'Rotate right', run: () => pageOp('rotate', i, { by: 90 }) },
    { icon: PG_ICON.rotL, label: 'Rotate left', run: () => pageOp('rotate', i, { by: -90 }) },
    '-',
    ...(i > 0 ? [{ icon: PG_ICON.up, label: 'Move up', run: () => pageOp('move', i, { to: i - 1 }) }] : []),
    ...(i < n - 1 ? [{ icon: PG_ICON.down, label: 'Move down', run: () => pageOp('move', i, { to: i + 1 }) }] : []),
    '-',
    { icon: PG_ICON.ins, label: 'Insert blank page above', run: () => pageOp('insert', i, { at: i }) },
    { icon: PG_ICON.ins, label: 'Insert blank page below', run: () => pageOp('insert', i, { at: i + 1 }) },
    { icon: PG_ICON.ins, label: 'Insert page… (size / position)', run: () => insertPageDialog(i) },
    { icon: PG_ICON.dup, label: 'Duplicate page', run: () => pageOp('duplicate', i) },
    { icon: PG_ICON.dl, label: 'Save this page as PDF', run: () => pageOp('extract', i) },
    '-',
    { icon: PG_ICON.del, label: 'Delete page', danger: true, run: () => pageOp('delete', i) },
  ]);
}
// sizes in PDF points (1 mm = 2.8346 pt)
const PAGE_SIZES = { A4: [595.28, 841.89], A5: [419.53, 595.28], A3: [841.89, 1190.55], Letter: [612, 792], Legal: [612, 1008] };
function insertPageDialog(i) {
  document.querySelector('.pgdlg')?.remove();
  const P = S.pages[i];
  const d = document.createElement('div'); d.className = 'pgdlg';
  d.innerHTML = `<div class="pgdlg-box">
    <div class="pgdlg-h">Insert a blank page</div>
    <label>Size <select id="pg-size"><option value="same">Same as page ${i + 1}</option>${Object.keys(PAGE_SIZES).map((k) => `<option>${k}</option>`).join('')}<option value="custom">Custom (mm)…</option></select></label>
    <div class="pgdlg-row hidden" id="pg-custom"><input id="pg-w" type="number" min="20" max="2000" value="210"> × <input id="pg-h" type="number" min="20" max="2000" value="297"> mm</div>
    <label>Orientation <select id="pg-or"><option value="p">Portrait</option><option value="l">Landscape</option></select></label>
    <label>Position <select id="pg-pos"><option value="below">Below page ${i + 1}</option><option value="above">Above page ${i + 1}</option></select></label>
    <div class="pgdlg-btns"><button class="btn" id="pg-cancel">Cancel</button><button class="btn primary" id="pg-ok">Insert</button></div></div>`;
  document.body.appendChild(d);
  const sz = d.querySelector('#pg-size'), orr = d.querySelector('#pg-or');
  const syncOr = () => { d.querySelector('#pg-custom').classList.toggle('hidden', sz.value !== 'custom'); orr.disabled = sz.value === 'same'; };
  sz.onchange = syncOr; syncOr();
  d.querySelector('#pg-cancel').onclick = () => d.remove();
  d.onclick = (e) => { if (e.target === d) d.remove(); };
  d.querySelector('#pg-ok').onclick = () => {
    let size = null;
    if (sz.value === 'custom') size = [Math.max(20, +d.querySelector('#pg-w').value || 210) * 2.8346, Math.max(20, +d.querySelector('#pg-h').value || 297) * 2.8346];
    else if (sz.value !== 'same') size = PAGE_SIZES[sz.value].slice();
    if (size) { size.sort((a, b) => a - b); if (orr.value === 'l') size.reverse(); }
    const at = d.querySelector('#pg-pos').value === 'above' ? i : i + 1;
    d.remove(); pageOp('insert', i, { at, size });
  };
}
// rotate a point / box of an annotation together with the page (dir 90 = clockwise)
function rotateAnnot(a, W, H, dir) {
  const f = dir > 0 ? ([x, y]) => [H - y, x] : ([x, y]) => [y, W - x];
  if (a.points) a.points = a.points.map((p) => { const q = f(p); return [round(q[0]), round(q[1]), ...p.slice(2)]; });
  if (a.rects) a.rects = a.rects.map(([x0, y0, x1, y1]) => { const p = f([x0, y0]), q = f([x1, y1]); return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])].map(round); });
  if (a.x != null && a.y != null && !a.points) {
    const w = a.type === 'note' ? noteSize(a) : (a.w || 0), h = a.type === 'note' ? noteSize(a) : (a.h || 0);
    const c = f([a.x + w / 2, a.y + h / 2]); a.x = round(c[0] - w / 2); a.y = round(c[1] - h / 2);
  }
}
async function pageOp(kind, i, o = {}) {
  const D = S;
  if (!D || D === EMPTY || !D.pages.length) return;
  if (D.readOnly) return toast('This file is read-only');
  if (D.editing) D.editing.commit(); clearSel(); hideCtx();
  if (kind === 'delete') {
    if (D.pages.length === 1) return toast("A PDF needs at least one page");
    if (await modal(`Delete page ${i + 1}? Its notes and highlights go with it.`, [['Cancel', false], ['Delete', true, 'danger']]) !== true) return;
  }
  loading('Updating pages…');
  try {
    await D.docReady;
    if (!D.doc) throw new Error('File not ready for editing');
    const { degrees } = window.PDFLib; const doc = D.doc;
    if (kind === 'extract') {
      const P = D.pages[i]; await ensurePage(P);
      const out = await window.PDFLib.PDFDocument.create();
      const images = new Map(D.images); for (const a of D.annots[i]) if (a.type === 'text' && a.text) images.set('t:' + a.id, textImage(a, D));
      const full = await buildBytes(doc, D.annots.map((l, j) => (j === i ? l : [])), images, await Promise.all(D.pages.map(async (Q) => { await ensurePage(Q); return Q.vp.transform; })));
      const src = await window.PDFLib.PDFDocument.load(full, { ignoreEncryption: true });
      const [pg] = await out.copyPages(src, [i]); out.addPage(pg);
      downloadBytes(await out.save(), (D.name || 'file.pdf').replace(/\.pdf$/i, '') + ` - page ${i + 1}.pdf`);
      return;
    }
    let target = i;
    if (kind === 'rotate') {
      const P = D.pages[i]; await ensurePage(P); const W = P.vp.width, H = P.vp.height;
      const pg = doc.getPage(i); pg.setRotation(degrees(((pg.getRotation().angle + o.by) % 360 + 360) % 360));
      for (const a of D.annots[i]) rotateAnnot(a, W, H, o.by);
    } else if (kind === 'delete') {
      doc.removePage(i); D.annots.splice(i, 1); target = Math.min(i, D.pages.length - 2);
    } else if (kind === 'move') {
      const pg = doc.getPage(i); doc.removePage(i); doc.insertPage(o.to, pg);
      const [l] = D.annots.splice(i, 1); D.annots.splice(o.to, 0, l); target = o.to;
    } else if (kind === 'insert') {
      const ref = doc.getPage(i); const rot = ref.getRotation().angle;
      let size = o.size; if (!size) { const { width, height } = ref.getSize(); size = [width, height]; }
      const np = doc.insertPage(o.at, size); if (!o.size && rot) np.setRotation(degrees(rot));
      D.annots.splice(o.at, 0, []); target = o.at;
    } else if (kind === 'duplicate') {
      // copy from an independent copy of the file, so the new page shares nothing with the original
      const src = await window.PDFLib.PDFDocument.load(await doc.save(saveOpts()), { ignoreEncryption: true, updateMetadata: false });
      const [cp] = await doc.copyPages(src, [i]); doc.insertPage(i + 1, cp);
      D.annots.splice(i + 1, 0, JSON.parse(JSON.stringify(D.annots[i])).map((a) => ({ ...a, id: rid() }))); target = i + 1;
    }
    const base = await doc.save(saveOpts());
    // reload from the saved bytes: pdf-lib keeps a stale page list after removing a page, which
    // would put every page's notes one page off on the next save
    D.doc = await window.PDFLib.PDFDocument.load(base, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
    D.undo = []; D.redo = []; updateUndo(); // older undo steps point at the old page order
    await initPdfJs(base, true);
    if (SB.open) renderSidebar();
    setTimeout(() => { scrollToPage(Math.max(0, target)); $('#pageinput').value = Math.max(0, target) + 1; }, 60);
    markDirty(); scheduleSave(600, D);
    toast({ rotate: 'Page rotated', delete: 'Page deleted', move: 'Page moved', insert: 'Blank page added', duplicate: 'Page duplicated' }[kind]);
  } catch (e) { console.error(e); toast('Could not change pages: ' + e.message); }
  finally { loading(false); }
}

/* ---------- download / share / rename / upload ---------- */
function downloadBytes(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a'); a.href = url; a.download = name || 'file.pdf'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function currentBytes(D = S) {
  await D.docReady; if (!D.doc) throw new Error('File not ready');
  const images = new Map(D.images);
  for (const list of D.annots) for (const a of list) if (a.type === 'text' && a.text) images.set('t:' + a.id, textImage(a, D));
  const transforms = []; for (const P of D.pages) { await ensurePage(P); transforms.push(P.vp.transform); }
  return buildBytes(D.doc, D.annots, images, transforms);
}
$('#btn-download').onclick = async () => {
  if (S === EMPTY || !S.pages.length) return;
  if (S.editing) S.editing.commit();
  toast('Preparing download…');
  try { downloadBytes(await currentBytes(S), S.name || 'file.pdf'); } catch (e) { toast('Download failed: ' + e.message); }
};
async function copyLink(url) {
  try { await navigator.clipboard.writeText(url); return true; } catch {}
  try { const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch { return false; }
}
$('#btn-share').onclick = async () => {
  if (S === EMPTY || DEMO) return toast(DEMO ? 'Demo file — nothing to share' : 'Open a file first');
  const D = S; toast('Making a view-only link…');
  try {
    let open = false;
    try {
      const ps = await (await gfetch(`${API}/files/${D.fileId}/permissions?fields=permissions(type,role)&supportsAllDrives=true`)).json();
      open = (ps.permissions || []).some((p) => p.type === 'anyone');
    } catch {}
    if (!open) await gfetch(`${API}/files/${D.fileId}/permissions?supportsAllDrives=true`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false }) });
    const m = await (await gfetch(`${API}/files/${D.fileId}?fields=webViewLink&supportsAllDrives=true`)).json();
    const link = m.webViewLink || `https://drive.google.com/file/d/${D.fileId}/view?usp=sharing`;
    if (await copyLink(link)) toast('Link copied — anyone with the link can view (not edit)');
    else await modal('Copy this view-only link:\n' + link, [['OK', true]]);
  } catch (e) {
    const link = `https://drive.google.com/file/d/${D.fileId}/view?usp=sharing`;
    if (await copyLink(link)) toast("Couldn't change sharing (" + e.message + '). Copied the normal link.');
    else toast('Share failed: ' + e.message);
  }
};
// click the file name to rename it (also renames it in Google Drive)
$('#fname').onclick = () => {
  const D = S; if (D === EMPTY || D.readOnly || $('#fname').querySelector('input')) return;
  const el = $('#fname'); const old = D.name || '';
  const inp = document.createElement('input'); inp.className = 'fname-in'; inp.value = old.replace(/\.pdf$/i, ''); inp.spellcheck = false;
  el.replaceChildren(inp); inp.focus(); inp.select();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    let name = inp.value.trim(); el.textContent = old;
    if (!save || !name) return;
    if (/\.pdf$/i.test(old) && !/\.pdf$/i.test(name)) name += '.pdf';
    if (name === old) return;
    el.textContent = name; D.name = name; renderTabs(); saveTabs(); document.title = name + ' — FocusPDF';
    if (DEMO) return;
    try { await gfetch(`${API}/files/${D.fileId}?supportsAllDrives=true&fields=name`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); toast('Renamed in Google Drive'); }
    catch (e) { D.name = old; el.textContent = old; renderTabs(); saveTabs(); toast('Rename failed: ' + e.message); }
  };
  inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
  inp.onblur = () => finish(true);
};
// upload PDFs from this device into Google Drive (current folder in "My Drive", else My Drive) and open them
async function uploadNewFile(file, parent) {
  const t = await getToken();
  const init = await fetch(`${UP}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': file.type || 'application/pdf' },
    body: JSON.stringify({ name: file.name, ...(parent ? { parents: [parent] } : {}) }),
  });
  if (!init.ok) throw new Error('upload ' + init.status);
  const loc = init.headers.get('Location');
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest(); x.open('PUT', loc);
    x.upload.onprogress = (e) => { if (e.lengthComputable) toast(`Uploading ${file.name} — ${Math.round(e.loaded / e.total * 100)}%`); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? res(JSON.parse(x.responseText)) : rej(new Error('upload ' + x.status)));
    x.onerror = () => rej(new Error('network')); x.send(file);
  });
}
$('#btn-upload').onclick = () => $('#upload-input').click();
$('#upload-input').onchange = async (e) => {
  const files = [...e.target.files].filter((f) => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name)); e.target.value = '';
  if (!files.length) return toast('Pick a PDF file');
  const parent = B.tab === 'drive' ? B.folderStack[B.folderStack.length - 1].id : 'root';
  let last = null;
  for (const f of files) { try { last = await uploadNewFile(f, parent); toast(`Uploaded ${f.name}`); } catch (err) { toast(`Upload failed: ${f.name} (${err.message})`); } }
  if (last) location.hash = '#/f/' + last.id;
};

/* ============================== Revisit later ==============================
   Mark a passage, an area or a whole page you could not understand yet, with an optional note.
   Markers live in the PDF itself (type 'revisit', saved via /FBData like every annotation) and a
   small index per file (fp_rv_<fileId>) is kept in localStorage — mirrored to the other devices by
   the sync — so the ⚑ panel lists every marker of every file, even files that are not open. */
const RV_FLAG = '<svg viewBox="0 0 24 24"><path d="M5 21V4"/><path d="M5 4h12l-2.5 4.5L17 13H5"/></svg>';
const RV = { open: localStorage.getItem('fp_rvopen') === '1', tab: 'todo', timers: new Map(), pending: null, poll: 0 };
const rvKey = (id) => 'fp_rv_' + id;
function rvDate(t) { if (!t) return ''; const d = new Date(t); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); }

/* ---------- creating ---------- */
function rvSelByPage(sel) {
  const range = sel.getRangeAt(0);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
  const byPage = new Map(); if (!rects.length) return byPage;
  const hs = rects.map((r) => r.height).sort((a, b) => a - b); const med = hs[hs.length >> 1];
  for (const r of rects) {
    if (r.height > med * 2.5) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const P = S.pages.find((p) => { if (!p.rendered) return false; const b = p.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!P) continue;
    const b = P.el.getBoundingClientRect(), k = S.scale;
    if (!byPage.has(P.i)) byPage.set(P.i, []);
    byPage.get(P.i).push([(r.left - b.left) / k, (r.top - b.top) / k, (r.right - b.left) / k, (r.bottom - b.top) / k]);
  }
  return byPage;
}
function rvCanAdd() {
  if (!S || S === EMPTY || !S.pages.length) return false;
  if (S.readOnly) { toast('This file is read-only, so marks cannot be saved'); return false; }
  return true;
}
function rvNew(kind, rects, snip) { return { id: rid(), type: 'revisit', kind, rects: rects.map((r) => r.map(round)), snip: (snip || '').slice(0, 160), note: '', created: Date.now() }; }
function rvFromSelection() {
  hideSelMenu(); hideCtx();
  const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  if (!rvCanAdd()) return;
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  const byPage = rvSelByPage(sel);
  sel.removeAllRanges();
  if (!byPage.size) return;
  pushUndo();
  let first = null;
  for (const [pi, list] of byPage) { const a = rvNew('text', mergeRects(list), text); S.annots[pi].push(a); redraw(pi); if (!first) first = { pi, a }; }
  markDirty();
  rvEdit(first.pi, first.a, true);
}
function rvAddArea(P, r) {
  if (!rvCanAdd() || !S.pages.includes(P)) return;
  const a = rvNew('area', [r], '');
  pushUndo(); S.annots[P.i].push(a); redraw(P.i); markDirty();
  const D = S;
  annotText(D, P.i, { rects: [[0, r[1], P.w, r[3]]] }).then((t) => { if (t && !a.snip) { a.snip = t.slice(0, 160); rvSched(D); } }).catch(() => {});
  rvEdit(P.i, a, true);
}
async function rvAddPage(i) {
  if (!rvCanAdd()) return;
  hideCtx();
  const P = S.pages[i]; if (!P) return;
  const D = S;
  const a = rvNew('page', [[0, 0, P.w, P.h]], '');
  pushUndo(); S.annots[i].push(a); redraw(i); markDirty();
  pageText(D, i).then((tx) => { const raw = tx.items.map((x) => x.it.str).join(' ').replace(/\s+/g, ' ').trim(); if (raw && !a.snip) { a.snip = raw.slice(0, 160); rvSched(D); } }).catch(() => {});
  const pr = P.el.getBoundingClientRect(), vr = S.el.getBoundingClientRect();
  if (pr.bottom < vr.top + 40 || pr.top > vr.bottom - 40) scrollToPage(i);
  rvEdit(i, a, true);
}

/* ---------- on the page ---------- */
function rvRender(P, a, sc) {
  const page = a.kind === 'page';
  const box = document.createElement('div'); box.className = 'rv-box' + (a.done ? ' done' : '') + (page ? ' page' : ''); box.dataset.rv = a.id;
  if (page) Object.assign(box.style, { left: '3px', top: '3px', right: '3px', bottom: '3px' });
  else { const [x0, y0, x1, y1] = bbox(a); Object.assign(box.style, { left: (x0 * sc - 3) + 'px', top: (y0 * sc - 3) + 'px', width: ((x1 - x0) * sc + 6) + 'px', height: ((y1 - y0) * sc + 6) + 'px' }); }
  const flag = document.createElement('button'); flag.className = 'rv-flag'; flag.innerHTML = RV_FLAG;
  flag.title = a.note ? 'Revisit later: ' + a.note : 'Revisit later (click for options)';
  flag.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); });
  flag.addEventListener('click', (e) => { e.stopPropagation(); rvPop(P, a); });
  flag.addEventListener('contextmenu', (e) => { e.stopPropagation(); e.preventDefault(); rvPop(P, a); });
  box.appendChild(flag);
  P.notes.appendChild(box);
}
function rvFind(D, id) { for (let pi = 0; pi < D.annots.length; pi++) { const a = (D.annots[pi] || []).find((x) => x.id === id && x.type === 'revisit'); if (a) return { pi, a }; } return null; }
function rvPulse(a, tries = 0) {
  const el = document.querySelector(`.rv-box[data-rv="${a.id}"]`);
  if (!el) { if (tries < 20) setTimeout(() => rvPulse(a, tries + 1), 120); return; }
  el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse');
  setTimeout(() => el.classList.remove('pulse'), 2600);
}
function rvClosePop() { document.querySelectorAll('.rv-pop:not(.rv-edit)').forEach((p) => p.remove()); }
function rvPlacePop(pop, P, a) {
  document.body.appendChild(pop);
  const r = P.el.getBoundingClientRect(), sc = S.scale;
  const [x0, y0, x1, y1] = a.kind === 'page' ? [0, 0, P.w, 0] : bbox(a);
  const w = pop.offsetWidth, h = pop.offsetHeight;
  let x = r.left + x1 * sc - w + 12, y = r.top + y0 * sc + 14;
  if (a.kind !== 'page' && r.top + y1 * sc + h + 12 < innerHeight) y = r.top + y1 * sc + 8;
  if (a.kind === 'page') { x = r.right - w - 10; y = Math.max(r.top, 50) + 30; }
  x = Math.max(8, Math.min(x, innerWidth - w - 8)); y = Math.max(44, Math.min(y, innerHeight - h - 8));
  Object.assign(pop.style, { left: x + 'px', top: y + 'px' });
}
function rvPop(P, a) {
  rvClosePop(); closeNote(); hideCtx();
  const pi = P.i;
  const pop = document.createElement('div'); pop.className = 'rv-pop';
  const head = document.createElement('div'); head.className = 'rv-pop-h';
  head.innerHTML = `<span class="rv-ic${a.done ? ' done' : ''}">${RV_FLAG}</span><b>${a.done ? 'Understood' : 'Revisit later'}</b><span class="rv-meta">Page ${pi + 1}${a.created ? ' · ' + rvDate(a.created) : ''}</span>`;
  pop.appendChild(head);
  const note = document.createElement('div'); note.className = 'rv-pop-note' + (a.note ? '' : ' empty'); note.textContent = a.note || 'No note';
  pop.appendChild(note);
  if (a.snip) { const sn = document.createElement('div'); sn.className = 'rv-pop-snip'; sn.textContent = '“' + a.snip + (a.snip.length >= 160 ? '…' : '') + '”'; pop.appendChild(sn); }
  const acts = document.createElement('div'); acts.className = 'rv-pop-acts';
  const b = (label, cls, fn) => { const x = document.createElement('button'); x.className = 'btn small ' + cls; x.textContent = label; x.onclick = (e) => { e.stopPropagation(); rvClosePop(); fn(); }; acts.appendChild(x); return x; };
  if (!S.readOnly) {
    b('Delete', 'danger', () => rvDelete(pi, a));
    b(a.note ? 'Edit note' : 'Add note', '', () => rvEdit(pi, a, false));
    b(a.done ? 'Not yet' : '✓ Understood', 'primary', () => rvSetDone(pi, a, !a.done));
  } else b('Close', '', () => {});
  pop.appendChild(acts);
  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  rvPlacePop(pop, P, a);
}
function rvEdit(pi, a, isNew) {
  rvClosePop(); closeNote(); if (RV.editDone) RV.editDone(true);
  const P = S.pages[pi]; if (!P) return;
  const pop = document.createElement('div'); pop.className = 'rv-pop rv-edit';
  pop.innerHTML = `<div class="rv-pop-h"><span class="rv-ic">${RV_FLAG}</span><b>Revisit later</b><span class="rv-meta">Page ${pi + 1}</span></div>`;
  const ta = document.createElement('textarea'); ta.placeholder = "What don't you understand here? (optional)"; ta.value = a.note || ''; ta.dir = 'auto';
  pop.appendChild(ta);
  const acts = document.createElement('div'); acts.className = 'rv-pop-acts';
  const done = (save) => {
    if (RV.editDone !== done) return; RV.editDone = null;
    pop.remove(); document.removeEventListener('pointerdown', outside, true);
    const v = ta.value.trim();
    if (save && v !== (a.note || '')) { if (!isNew) pushUndo(); a.note = v; redraw(pi); markDirty(); }
    if (isNew) toast('Marked to revisit — find it in the ⚑ panel');
    rvRefresh();
  };
  const skip = document.createElement('button'); skip.className = 'btn small'; skip.textContent = isNew ? 'Skip' : 'Cancel'; skip.onclick = () => done(false);
  const ok = document.createElement('button'); ok.className = 'btn small primary'; ok.textContent = 'Save'; ok.onclick = () => done(true);
  acts.append(skip, ok); pop.appendChild(acts);
  RV.editDone = done;
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); done(true); }
    else if (e.key === 'Escape') { e.preventDefault(); done(false); }
  });
  const outside = (e) => { if (!pop.contains(e.target)) done(true); };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  rvPlacePop(pop, P, a);
  setTimeout(() => ta.focus({ preventScroll: true }), 0);
}
function rvSetDone(pi, a, v) { pushUndo(); if (v) a.done = true; else delete a.done; redraw(pi); markDirty(); toast(v ? 'Marked as understood ✓' : 'Back on your revisit list'); }
function rvDelete(pi, a) { pushUndo(); removeAnnot(pi, a); toast('Revisit mark removed'); }
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.rv-pop') && !e.target.closest('.rv-flag')) rvClosePop(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') rvClosePop(); }, true);
document.addEventListener('scroll', (e) => { if (e.target && e.target.classList && e.target.classList.contains('pages')) rvClosePop(); }, { passive: true, capture: true });

/* ---------- index (one small synced entry per file) ---------- */
function rvEntries(D) {
  const out = [];
  D.annots.forEach((l, pi) => { for (const a of l || []) if (a.type === 'revisit') out.push({ i: a.id, p: pi, k: a.kind || 'text', r: bbox(a).map((v) => Math.round(v)), s: (a.snip || '').slice(0, 120), n: (a.note || '').slice(0, 400), c: a.created || 0, d: a.done ? 1 : 0 }); });
  return out;
}
const RV_ENC = new TextEncoder();
// UserProperties allow ~9 KB per value: shorten texts (never the marks themselves) until it fits.
function rvFit(obj) {
  const size = (o) => { const js = JSON.stringify(o); return [js, RV_ENC.encode(JSON.stringify({ v: js, t: 1e13, d: 'x'.repeat(24) })).length]; };
  let [js, n] = size(obj);
  const steps = [['n', 150], ['s', 50], ['n', 60], ['s', 0], ['n', 20], ['n', 0]];
  for (const [f, len] of steps) {
    if (n <= 8400) break;
    obj = { ...obj, m: obj.m.map((e) => ({ ...e, [f]: e[f].slice(0, len) })) };
    [js, n] = size(obj);
  }
  while (n > 8400 && obj.m.length > 1) { // last resort: drop understood ones, then the oldest
    const m = obj.m.slice(); const di = m.findIndex((e) => e.d); m.splice(di >= 0 ? di : 0, 1);
    obj = { ...obj, m }; [js, n] = size(obj);
  }
  return js;
}
function rvSyncDoc(D) {
  if (!D || D === EMPTY || !D.fileId || D.closed || !D.annots || !D.pages.length) return;
  const m = rvEntries(D); const k = rvKey(D.fileId); const prev = localStorage.getItem(k);
  if (!m.length) { if (prev != null) localStorage.removeItem(k); rvRefresh(); return; }
  const js = rvFit({ f: D.name || '', m });
  if (js !== prev) localStorage.setItem(k, js);
  rvRefresh();
}
function rvSched(D) {
  if (!D || D === EMPTY) return;
  clearTimeout(RV.timers.get(D)); RV.timers.set(D, setTimeout(() => { RV.timers.delete(D); rvSyncDoc(D); }, 700));
}
function rvAll() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i); if (!k || !k.startsWith('fp_rv_')) continue;
    try { const o = JSON.parse(localStorage.getItem(k)); if (o && Array.isArray(o.m) && o.m.length) out.push({ fileId: k.slice(6), name: o.f || 'Untitled', m: o.m }); } catch {}
  }
  return out;
}

/* ---------- jumping there (opens the file if it is closed) ---------- */
function rvGo(fileId, id, act) {
  RV.pending = { fileId, id, act, t: Date.now() };
  if (innerWidth <= 700) rvToggle(false);
  const D = DOCS.find((d) => d.fileId === fileId);
  if (!(D && D === S && !$('#viewer').classList.contains('hidden'))) {
    if (location.hash === '#/f/' + fileId) openFile(fileId); else location.hash = '#/f/' + fileId;
  }
  clearInterval(RV.poll);
  RV.poll = setInterval(() => {
    if (!RV.pending || Date.now() - RV.pending.t > 90000) { clearInterval(RV.poll); RV.pending = null; return; }
    if (S && S.fileId === RV.pending.fileId && S.loaded && !S.loading && S.pages.length && S.doc) rvAfterLoad(S);
  }, 150);
}
function rvAfterLoad(D) {
  const pd = RV.pending;
  if (!pd || pd.fileId !== D.fileId || D !== S || !D.pages.length) return;
  RV.pending = null; clearInterval(RV.poll);
  const f = rvFind(D, pd.id);
  if (!f) { toast('That mark is no longer in this file'); rvSyncDoc(D); return; }
  const { pi, a } = f; const P = D.pages[pi];
  if (S.tool !== 'pointer') setTool('pointer');
  if (a.kind === 'page') scrollToPage(pi);
  else {
    const [x0, y0] = bbox(a);
    D.el.scrollTop = P.el.offsetTop + y0 * D.scale - D.el.clientHeight / 3;
    const x = P.el.offsetLeft + x0 * D.scale;
    if (x < D.el.scrollLeft || x > D.el.scrollLeft + D.el.clientWidth - 40) D.el.scrollLeft = Math.max(0, x - 60);
  }
  $('#pageinput').value = pi + 1;
  if (pd.act === 'done' || pd.act === 'undo') { if (!D.readOnly) rvSetDone(pi, a, pd.act === 'done'); }
  else if (pd.act === 'del') { if (!D.readOnly) rvDelete(pi, a); return; }
  setTimeout(() => rvPulse(a), 120);
}

/* ---------- the ⚑ panel ---------- */
function rvToggle(on) {
  RV.open = on == null ? !RV.open : !!on;
  localStorage.setItem('fp_rvopen', RV.open ? '1' : '0');
  if (RV.open && typeof closeWeb === 'function' && !$('#webpanel').classList.contains('hidden')) closeWeb();
  rvPlace(); rvRefresh(); refitSoon();
}
function rvPlace() {
  const p = document.getElementById('rvpanel'); if (!p) return;
  const scr = document.body.dataset.screen;
  const float = scr === 'browser';
  const host = float ? document.getElementById('browser') : document.querySelector('#viewer .viewbody');
  if (host && p.parentNode !== host) host.appendChild(p);
  p.classList.toggle('float', float);
  p.classList.toggle('hidden', !(RV.open && (scr === 'viewer' || scr === 'browser')));
  for (const id of ['btn-revisit', 'btn-revisit2']) { const b = document.getElementById(id); if (b) b.classList.toggle('active', RV.open); }
}
let rvT = 0;
function rvRefresh() { clearTimeout(rvT); rvT = setTimeout(rvRenderPanel, 60); }
function rvRenderPanel() {
  const all = rvAll();
  const todo = all.reduce((n, f) => n + f.m.filter((e) => !e.d).length, 0);
  for (const id of ['rv-badge', 'rv-badge2']) { const el = document.getElementById(id); if (el) { el.textContent = todo > 99 ? '99+' : todo; el.classList.toggle('hidden', !todo); } }
  document.querySelectorAll('#rvpanel [data-rvtab]').forEach((b) => b.classList.toggle('on', b.dataset.rvtab === RV.tab));
  const body = document.getElementById('rv-body'); if (!body || !RV.open) return;
  const done = RV.tab === 'done';
  const groups = all.map((f) => ({ ...f, items: f.m.filter((e) => !!e.d === done).sort((p, q) => p.p - q.p || p.r[1] - q.r[1]) })).filter((f) => f.items.length);
  groups.sort((g, h) => Math.max(...h.items.map((e) => e.c)) - Math.max(...g.items.map((e) => e.c)));
  const wrap = document.createElement('div'); wrap.className = 'rv-list';
  if (!groups.length) {
    wrap.innerHTML = done
      ? '<div class="sb-empty">Nothing here yet.<br>Marks you tick as <b>✓ Understood</b> move here.</div>'
      : '<div class="sb-empty">Nothing to revisit. 🎉<br><br>To mark something you don\'t understand yet: select text → <b>Revisit</b>, drag an area with the <b>Snip</b> tool, or right-click (long-press) a page → <b>Revisit this page later</b>.</div>';
  }
  for (const g of groups) {
    const gh = document.createElement('div'); gh.className = 'rv-file';
    const nm = document.createElement('span'); nm.className = 'rv-fname'; nm.textContent = g.name.replace(/\.pdf$/i, ''); nm.title = g.name;
    const cnt = document.createElement('span'); cnt.className = 'rv-count'; cnt.textContent = g.items.length;
    const more = document.createElement('button'); more.className = 'rv-more'; more.title = 'More'; more.textContent = '⋯';
    more.onclick = (e) => { e.stopPropagation(); const r = more.getBoundingClientRect(); showCtx(r.left, r.bottom + 2, [
      { icon: ICON.note, label: 'Open file', run: () => { location.hash = '#/f/' + g.fileId; if (innerWidth <= 700) rvToggle(false); } },
      { icon: ICON.trash, label: 'Remove this file from the list', danger: true, run: () => { localStorage.removeItem(rvKey(g.fileId)); rvRefresh(); toast('Removed from the list (the marks stay in the PDF and come back when you open it)', 4200); } },
    ]); };
    gh.append(nm, cnt, more); wrap.appendChild(gh);
    for (const e of g.items) {
      const row = document.createElement('div'); row.className = 'rv-row' + (e.d ? ' done' : '');
      const ic = document.createElement('span'); ic.className = 'rv-ic' + (e.d ? ' done' : ''); ic.innerHTML = RV_FLAG;
      const main = document.createElement('div'); main.className = 'rv-main';
      const t = document.createElement('div'); t.className = 'rv-t' + (e.n ? '' : ' snip');
      t.textContent = e.n || (e.s ? '“' + e.s + '”' : (e.k === 'page' ? 'Whole page' : 'Marked area')); t.dir = 'auto';
      main.appendChild(t);
      if (e.n && e.s) { const s2 = document.createElement('div'); s2.className = 'rv-s'; s2.textContent = '“' + e.s + '”'; s2.dir = 'auto'; main.appendChild(s2); }
      const meta = document.createElement('div'); meta.className = 'rv-m';
      meta.textContent = 'Page ' + (e.p + 1) + (e.k === 'page' ? ' (whole page)' : '') + (e.c ? ' · ' + rvDate(e.c) : '');
      main.appendChild(meta);
      const acts = document.createElement('div'); acts.className = 'rv-acts';
      const ab = (html, title, act, cls = '') => { const b = document.createElement('button'); b.className = 'rv-a ' + cls; b.innerHTML = html; b.title = title; b.onclick = (ev) => { ev.stopPropagation(); rvGo(g.fileId, e.i, act); }; acts.appendChild(b); };
      ab(e.d ? '↺' : '✓', e.d ? 'Not yet — back to the revisit list' : 'Mark as understood', e.d ? 'undo' : 'done', 'ok');
      ab('<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>', 'Delete this mark', 'del', 'del');
      row.append(ic, main, acts);
      row.onclick = () => rvGo(g.fileId, e.i, null);
      wrap.appendChild(row);
    }
  }
  const st = body.scrollTop; body.replaceChildren(wrap); body.scrollTop = st;
}
(function initRevisit() {
  const p = document.getElementById('rvpanel'); if (!p) return;
  for (const id of ['btn-revisit', 'btn-revisit2']) { const b = document.getElementById(id); if (b) b.onclick = () => rvToggle(); }
  $('#rv-close').onclick = () => rvToggle(false);
  p.querySelectorAll('[data-rvtab]').forEach((b) => b.onclick = () => { RV.tab = b.dataset.rvtab; rvRenderPanel(); });
  addEventListener('storage', (e) => { if (e.key && e.key.startsWith('fp_rv_')) rvRefresh(); });
  rvPlace(); rvRefresh();
  window.__RV = RV; window.__rvAll = rvAll; window.__rvGo = rvGo; window.__rvAddPage = rvAddPage; window.__rvAddArea = rvAddArea;
})();

/* ============================== Demo / boot ============================== */
async function openDemo() {
  if (location.hash.startsWith('#demo2')) { await openFile('demo'); await openFile('demo2'); return; }
  await openFile('demo');
}
window.__reopenSaved = async () => { const b = window.__lastSave; resetDoc(S); S.loading = true; try { await loadBytes(b, ++S.loadToken); } finally { S.loading = false; S.loaded = true; } };
window.__openFile = openFile; window.__closeTab = (i) => closeTab(DOCS[i]); window.__DOCS = DOCS;

if (HOSTED) { const lo = $('#btn-logout'); if (lo) lo.style.display = 'none'; }
applyTheme();
if (!DEMO && (!CONFIG.CLIENT_ID || CONFIG.CLIENT_ID.startsWith('PASTE'))) {
  show('login'); $('#btn-login').disabled = true; $('#login-msg').textContent = 'Client ID is missing in config.js';
} else route();


// ---------- In-app search panel (Article + Images, side by side with the PDF) ----------
const WEB = { q: '', tab: localStorage.getItem('fp_web_tab') || 'article', seq: 0 };
const WIKI = 'https://en.wikipedia.org';
function webEl() { return $('#webpanel'); }
function openWeb(q) {
  if (RV.open && innerWidth < 1400) rvToggle(false);
  const wp = webEl(); wp.classList.remove('hidden');
  try { const w = +localStorage.getItem('fp_web_w'); if (w >= 280) wp.style.width = w + 'px'; } catch {}
  $('#web-q').value = q; WEB.q = q; webTab(WEB.tab); refitSoon();
}
function closeWeb() { webEl().classList.add('hidden'); refitSoon(); }
function refitSoon() { requestAnimationFrame(() => { for (const d of DOCS) d.lastWidth = -1; refitVisible(); }); }
function webTab(t) {
  WEB.tab = t; try { localStorage.setItem('fp_web_tab', t); } catch {}
  webEl().querySelectorAll('[data-webtab]').forEach((b) => b.classList.toggle('on', b.dataset.webtab === t));
  runWeb();
}
async function runWeb() {
  const q = WEB.q.trim(); const body = $('#web-body'); const my = ++WEB.seq;
  if (!q) { body.innerHTML = '<div class="web-empty">Type something to search.</div>'; return; }
  body.innerHTML = '<div class="web-empty">Searching…</div>'; body.scrollTop = 0;
  try {
    if (WEB.tab === 'images') await webImages(q, body, my); else await webArticle(q, body, my);
  } catch (err) { if (my === WEB.seq) body.innerHTML = '<div class="web-empty">Could not load results. Check the connection, or use Google below.</div>'; }
}
// Article tab: a list of matching Wikipedia articles to choose from (best matches first), with a short
// Gemini explanation on top. Only an exact title match opens straight away (with "All results" to go back).
function wikiScore(q, r) {
  const qw = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  if (!qw.length) return 0;
  const tw = r.title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const sn = (r.snippet || '').toLowerCase();
  let sc = 0;
  for (const w of qw) { const st = w.slice(0, 5); if (tw.some((x) => x.startsWith(st))) sc += 3; else if (sn.includes(st)) sc += 1; }
  if (r.title.toLowerCase().replace(/\s*\(.*?\)/, '') === q.toLowerCase()) sc += 10;
  return sc / qw.length;
}
async function wikiExact(q) {
  const t = q.trim(); const v = [...new Set([t, t.charAt(0).toUpperCase() + t.slice(1).toLowerCase()])].join('|');
  try {
    const j = await fetchJSON(WIKI + '/w/api.php?action=query&format=json&origin=*&redirects=1&titles=' + encodeURIComponent(v));
    const pg = Object.values((j.query && j.query.pages) || {}).find((p) => !('missing' in p) && !('invalid' in p));
    return pg ? pg.title : '';
  } catch { return ''; }
}
function stripTags(h) { const d = document.createElement('div'); d.innerHTML = h || ''; return d.textContent; }
async function webArticle(q, body, my, title) {
  if (!title) {
    const [exact, sj] = await Promise.all([wikiExact(q), fetchJSON(WIKI + '/w/api.php?action=query&list=search&format=json&origin=*&srlimit=12&srprop=snippet&srsearch=' + encodeURIComponent(q)).catch(() => ({}))]);
    if (my !== WEB.seq) return;
    const list = ((sj.query && sj.query.search) || []).map((r) => ({ title: r.title, snippet: stripTags(r.snippet), score: wikiScore(q, r) }))
      .sort((a, b) => b.score - a.score);
    WEB.results = { q, list };
    if (exact) { title = exact; }
    else { renderWikiList(q, body, my); return; }
  }
  const j = await fetchJSON(WIKI + '/w/api.php?action=parse&format=json&origin=*&prop=text&redirects=1&disableeditsection=1&disabletoc=1&page=' + encodeURIComponent(title));
  if (my !== WEB.seq) return;
  const doc = new DOMParser().parseFromString((j.parse && j.parse.text && j.parse.text['*']) || '', 'text/html');
  doc.querySelectorAll('script,style,link,meta,iframe,object,embed,form,.mw-editsection,.navbox,.metadata,.mbox-small,.ambox,.reflist,.references,.mw-references-wrap,.sistersitebox,.noprint,.hatnote,sup.reference,.mw-empty-elt,.portalbox,.side-box').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((n) => { for (const at of [...n.attributes]) { const nm = at.name.toLowerCase(); if (nm.startsWith('on') || nm === 'style') n.removeAttribute(at.name); } });
  doc.querySelectorAll('img').forEach((im) => {
    let src = im.getAttribute('src') || ''; if (src.startsWith('//')) src = 'https:' + src;
    im.setAttribute('src', src); im.removeAttribute('srcset'); im.setAttribute('loading', 'lazy');
    const w = +im.getAttribute('width') || 0; if (w && w < 40) { im.classList.add('web-tiny'); return; }
    im.classList.add('web-img'); im.setAttribute('data-full', bigThumb(src));
    const a = im.closest('a'); if (a) a.replaceWith(im);
  });
  doc.querySelectorAll('a').forEach((a) => {
    const h = a.getAttribute('href') || '';
    const m = /^\/wiki\/([^#?]+)/.exec(h);
    if (m && !/^(File|Special|Help|Wikipedia|Category|Template|Portal|Talk):/i.test(decodeURIComponent(m[1]))) { a.setAttribute('data-wiki', decodeURIComponent(m[1]).replace(/_/g, ' ')); a.setAttribute('href', '#'); }
    else if (h.startsWith('#')) { a.removeAttribute('href'); }
    else { a.setAttribute('href', h.startsWith('/') ? WIKI + h : h); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
  });
  const shown = j.parse.title;
  body.innerHTML = '';
  const head = document.createElement('div'); head.className = 'web-ahead';
  const hasList = WEB.results && WEB.results.list.length;
  head.innerHTML = (hasList ? '<a href="#" class="web-back">‹ All results for “' + esc(WEB.results.q) + '”</a>' : '') + '<h2>' + esc(shown) + '</h2><div class="web-hint">Drag a picture onto the page, or hover it for Insert / Copy.</div>';
  const bk = head.querySelector('.web-back'); if (bk) bk.onclick = (e) => { e.preventDefault(); e.stopPropagation(); renderWikiList(WEB.results.q, body, ++WEB.seq); };
  body.appendChild(head);
  const art = document.createElement('div'); art.className = 'web-article';
  art.append(...doc.body.childNodes); body.appendChild(art);
  body.querySelectorAll('img.web-img').forEach(decorateImg);
  body.scrollTop = 0;
}
function renderWikiList(q, body, my) {
  if (my !== WEB.seq) return;
  body.innerHTML = ''; body.scrollTop = 0;
  // short AI explanation first (only on the Apps Script link, where Gemini is available)
  if (HOSTED) {
    const ai = document.createElement('div'); ai.className = 'web-ai'; ai.innerHTML = '<div class="web-ai-h">Gemini AI</div><div class="web-ai-t">Thinking…</div>'; body.appendChild(ai);
    aiDefine(q).then((t) => { if (!t) ai.remove(); else ai.querySelector('.web-ai-t').textContent = t; });
  }
  const h = document.createElement('div'); h.className = 'web-sec'; h.textContent = 'Wikipedia articles — pick one'; body.appendChild(h);
  const list = (WEB.results && WEB.results.list) || [];
  if (!list.length) { const e = document.createElement('div'); e.className = 'web-empty'; e.textContent = 'No Wikipedia article found for “' + q + '”. Try the Images tab or Google.'; body.appendChild(e); return; }
  for (const r of list) {
    const it = document.createElement('a'); it.href = '#'; it.className = 'web-res' + (r.score < 1 ? ' weak' : '');
    it.innerHTML = '<div class="web-res-t">' + esc(r.title) + '</div><div class="web-res-s">' + esc(r.snippet) + '…</div>';
    it.onclick = (e) => { e.preventDefault(); e.stopPropagation(); const m = ++WEB.seq; body.innerHTML = '<div class="web-empty">Loading…</div>'; webArticle(q, body, m, r.title).catch(() => { if (m === WEB.seq) body.innerHTML = '<div class="web-empty">Could not load that article.</div>'; }); };
    body.appendChild(it);
  }
}
function bigThumb(src) {
  // upload.wikimedia.org/.../thumb/x/xy/Name.png/220px-Name.png -> 1000px version
  const m = /^(https:\/\/upload\.wikimedia\.org\/.+\/thumb\/.+\/)(\d+)px-([^/]+)$/.exec(src);
  return m ? m[1] + '1000px-' + m[3] : src;
}
// Images tab: medical figures (Open-i, U.S. National Library of Medicine) + Wikimedia Commons + Openverse,
// mixed together. On the Apps Script link the server fetches all three at once (no browser blocking).
function commonsItems(j) {
  const pages = Object.values((j && j.query && j.query.pages) || {}).sort((a, b) => a.index - b.index);
  return pages.map((p) => p.imageinfo && p.imageinfo[0]).filter((ii) => ii && ii.thumburl && /image\/(jpeg|png|gif|webp|svg)/.test(ii.mime))
    .map((ii) => ({ thumb: ii.thumburl.replace(/\/1000px-/, '/330px-'), full: ii.thumburl, title: decodeURIComponent((ii.descriptionurl || '').split('File:')[1] || '').replace(/_/g, ' '), src: 'Wikimedia', page: ii.descriptionurl }));
}
async function imageResults(q) {
  if (HOSTED) {
    const r = await new Promise((res) => {
      const run = hostRun(); if (!run) return res(null);
      const t = setTimeout(() => res(null), 20000);
      try { run.withSuccessHandler((x) => { clearTimeout(t); try { res(JSON.parse(x)); } catch { res(null); } }).withFailureHandler(() => { clearTimeout(t); res(null); }).imgSearch(q); } catch { clearTimeout(t); res(null); }
    });
    if (r && r.length) return r;
  }
  const [c, o] = await Promise.all([
    fetchJSON('https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=30&prop=imageinfo&iiprop=url|mime&iiurlwidth=1000&gsrsearch=' + encodeURIComponent(q + ' filetype:bitmap|drawing')).then(commonsItems).catch(() => []),
    fetchJSON('https://api.openverse.org/v1/images/?page_size=20&q=' + encodeURIComponent(q)).then((j) => (j.results || []).map((x) => ({ thumb: x.thumbnail || x.url, full: x.url, title: x.title || '', src: 'Openverse · ' + (x.source || ''), page: x.foreign_landing_url }))).catch(() => [])
  ]);
  const out = []; for (let i = 0; i < Math.max(c.length, o.length); i++) { if (c[i]) out.push(c[i]); if (o[i]) out.push(o[i]); }
  return out;
}
async function webImages(q, body, my) {
  const items = await imageResults(q);
  if (my !== WEB.seq) return;
  body.innerHTML = '';
  if (!items.length) { body.innerHTML = '<div class="web-empty">No pictures found for “' + esc(q) + '”. Try fewer words, or Google ↗ above.</div>'; return; }
  const hint = document.createElement('div'); hint.className = 'web-hint'; hint.textContent = 'Drag a picture onto the page, or hover it for Insert / Copy. Sources: medical figures (Open-i), Wikimedia, Openverse.'; body.appendChild(hint);
  const grid = document.createElement('div'); grid.className = 'web-grid';
  for (const it of items) {
    const im = document.createElement('img'); im.loading = 'lazy'; im.className = 'web-img'; im.referrerPolicy = 'no-referrer';
    im.src = it.thumb; im.dataset.full = it.full; im.title = (it.title ? it.title + ' — ' : '') + it.src;
    im.onerror = () => { const w = im.closest('.web-iw'); (w || im).remove(); };
    grid.appendChild(im);
  }
  body.appendChild(grid);
  grid.querySelectorAll('img.web-img').forEach((im) => {
    decorateImg(im);
    const w = im.closest('.web-iw'); const it = items.find((x) => x.full === im.dataset.full);
    if (w && it) { const tag = document.createElement('span'); tag.className = 'web-src'; tag.textContent = it.src.split(' · ')[0]; w.appendChild(tag); }
  });
}
function decorateImg(im) {
  im.draggable = true;
  im.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-fp-img', im.dataset.full || im.src); e.dataTransfer.setData('text/uri-list', im.dataset.full || im.src); e.dataTransfer.effectAllowed = 'copy'; });
  const wrap = document.createElement('span'); wrap.className = 'web-iw';
  im.replaceWith(wrap); wrap.appendChild(im);
  const bar = document.createElement('span'); bar.className = 'web-ibar';
  bar.innerHTML = '<button data-a="ins">Insert</button><button data-a="copy">Copy</button>';
  bar.onclick = (e) => { const a = e.target.dataset.a; if (a === 'ins') insertWebImage(im.dataset.full || im.src); if (a === 'copy') copyWebImage(im.dataset.full || im.src); };
  wrap.appendChild(bar);
}
async function fetchImageBlob(url) {
  let b;
  try { const r = await fetch(url, { referrerPolicy: 'no-referrer' }); if (!r.ok) throw new Error(r.status); b = await r.blob(); }
  catch (err) { // site blocks direct download -> let the Apps Script fetch it
    if (!HOSTED) throw err;
    const x = await new Promise((res, rej) => { try { hostRun().withSuccessHandler(res).withFailureHandler(rej).imgBytes(url); } catch (e) { rej(e); } });
    const o = JSON.parse(x); if (!o || !o.b64) throw new Error('no image');
    const bin = atob(o.b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    b = new Blob([u8], { type: o.mime || 'image/png' });
  }
  if (b.type === 'image/svg+xml' || /\.svg$/i.test(url)) { // rasterise SVG
    const im = new Image(); const u = URL.createObjectURL(b); im.src = u; await im.decode();
    const c = document.createElement('canvas'); const k = 1200 / Math.max(im.naturalWidth || 600, im.naturalHeight || 600);
    c.width = Math.round((im.naturalWidth || 600) * k); c.height = Math.round((im.naturalHeight || 600) * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
    b = await new Promise((res) => c.toBlob(res, 'image/png'));
  }
  return b;
}
async function insertWebImage(url) {
  if (S === EMPTY || !S.pages || !S.pages.length) return toast('Open a PDF first');
  if (S.readOnly) return toast('This file is read-only');
  toast('Adding picture…');
  try { await addImage(await fetchImageBlob(url)); } catch { toast('Could not load that picture'); }
}
async function copyWebImage(url) {
  try {
    let b = await fetchImageBlob(url);
    if (b.type !== 'image/png') { const bm = await createImageBitmap(b); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; c.getContext('2d').drawImage(bm, 0, 0); b = await new Promise((r) => c.toBlob(r, 'image/png')); }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
    toast('Picture copied — press Ctrl+V on the page');
  } catch { toast('Copy blocked here — drag it or use Insert instead'); }
}
(function initWeb() {
  const wp = webEl(); if (!wp) return;
  $('#web-close').onclick = closeWeb;
  wp.querySelectorAll('[data-webtab]').forEach((b) => b.onclick = () => webTab(b.dataset.webtab));
  $('#web-form').onsubmit = (e) => { e.preventDefault(); WEB.q = $('#web-q').value; WEB.results = null; runWeb(); };
  $('#web-google').onclick = () => { const q = $('#web-q').value.trim(); if (q) window.open('https://www.google.com/search?q=' + encodeURIComponent(q) + (WEB.tab === 'images' ? '&tbm=isch' : ''), '_blank', 'noopener'); };
  $('#web-body').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-wiki]'); if (!a) return;
    e.preventDefault(); const t = a.dataset.wiki; WEB.q = t; $('#web-q').value = t; WEB.tab = 'article';
    wp.querySelectorAll('[data-webtab]').forEach((b) => b.classList.toggle('on', b.dataset.webtab === 'article'));
    const body = $('#web-body'); const my = ++WEB.seq; body.innerHTML = '<div class="web-empty">Loading…</div>';
    webArticle(t, body, my, t).catch(() => { if (my === WEB.seq) body.innerHTML = '<div class="web-empty">Could not load that article.</div>'; });
  });
  wp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') closeWeb(); });
  // drag the left edge to resize
  const h = $('#web-resize');
  h.onpointerdown = (e) => {
    e.preventDefault(); h.setPointerCapture(e.pointerId); const x0 = e.clientX, w0 = wp.offsetWidth;
    h.onpointermove = (ev) => { wp.style.width = Math.max(280, Math.min(window.innerWidth * 0.7, w0 + (x0 - ev.clientX))) + 'px'; };
    h.onpointerup = () => { h.onpointermove = h.onpointerup = null; try { localStorage.setItem('fp_web_w', wp.offsetWidth); } catch {} refitSoon(); };
  };
})();


// ---------- Touch: two-finger pinch zoom / pan (also cancels a stroke started by the first finger) ----------
const TOUCHES = new Map(); let firstTouchAt = 0, undoMark = -1, PINCH = null;
pagesEl.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  if (!TOUCHES.size) { firstTouchAt = Date.now(); undoMark = S.undo ? S.undo.length : -1; }
  TOUCHES.set(e.pointerId, true);
  if (TOUCHES.size >= 2) {
    e.stopImmediatePropagation(); e.preventDefault();
    // end whatever the first finger started (stroke, eraser, shape...) and undo it if it was just now
    for (const id of TOUCHES.keys()) if (id !== e.pointerId) pagesEl.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, pointerType: 'touch', bubbles: true }));
    if (Date.now() - firstTouchAt < 900 && undoMark >= 0) setTimeout(() => { while (S.undo.length > undoMark) undo(); S.redo = []; updateUndo(); }, 0);
    S.hlSelecting = false;
  }
}, true);
const dropTouch = (e) => { if (e.pointerType === 'touch') TOUCHES.delete(e.pointerId); };
addEventListener('pointerup', dropTouch, true); addEventListener('pointercancel', (e) => { if (e.isTrusted) dropTouch(e); }, true);
function touchMid(t) { return [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)]; }
pagesEl.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 2 || !S.pages || !S.pages.length) return;
  e.preventDefault();
  const [mx, my, d] = touchMid(e.touches); const el = S.el; const r = el.getBoundingClientRect();
  PINCH = { el, s0: S.scale, d0: Math.max(20, d), mx0: mx, my0: my, ox: mx - r.left, oy: my - r.top, k: 1, dx: 0, dy: 0 };
  el.style.transformOrigin = PINCH.ox + 'px ' + PINCH.oy + 'px'; el.style.willChange = 'transform';
  hideSelMenu();
}, { passive: false });
pagesEl.addEventListener('touchmove', (e) => {
  if (!PINCH) return; e.preventDefault();
  if (e.touches.length < 2) return;
  const [mx, my, d] = touchMid(e.touches);
  PINCH.k = Math.max(0.3 / PINCH.s0, Math.min(5 / PINCH.s0, d / PINCH.d0));
  PINCH.dx = mx - PINCH.mx0; PINCH.dy = my - PINCH.my0;
  PINCH.el.style.transform = `translate(${PINCH.dx}px,${PINCH.dy}px) scale(${PINCH.k})`;
}, { passive: false });
function endPinch() {
  if (!PINCH) return; const p = PINCH; PINCH = null;
  p.el.style.transform = ''; p.el.style.willChange = ''; p.el.style.transformOrigin = '';
  const cx = p.el.scrollLeft + p.ox, cy = p.el.scrollTop + p.oy; // content point under the fingers
  if (Math.abs(p.k - 1) > 0.03) setScale(p.s0 * p.k);
  const k = S.scale / p.s0;
  p.el.scrollLeft = cx * k - p.ox - p.dx; p.el.scrollTop = cy * k - p.oy - p.dy;
}
pagesEl.addEventListener('touchend', (e) => { if (PINCH && e.touches.length < 2) endPinch(); });
pagesEl.addEventListener('touchcancel', () => endPinch());


// ---------- Keep every device on the latest version (an old page never syncs) ----------
// Every 2 minutes and when the page comes back into view, compare our version with the one on GitHub.
// When newer: if nothing is unsaved and nothing is being typed, push sync state and reload
// (through the app.html launcher, which reloads itself), otherwise wait and try again.
const APP_V = +((import.meta.url.match(/[?&]v=(\d+)/) || [])[1] || 0);
const SITE = 'https://aboodananabood55-sketch.github.io/focuspdf/';
let NEW_V = 0;
async function checkUpdate() {
  if (DEMO || !APP_V) return;
  try {
    const html = await (await fetch(SITE + 'index.html?r=' + Date.now(), { cache: 'no-store' })).text();
    const v = +((html.match(/app\.js\?v=(\d+)/) || [])[1] || 0);
    if (v > APP_V) { NEW_V = v; applyUpdate(); }
  } catch {}
}
function busyHere() {
  return DOCS.some((d) => d.dirty || d.saving || d.loading) || (S && S.editing) || !$('#note-pop').classList.contains('hidden') || !!document.querySelector('.rv-edit')
    || (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName));
}
function applyUpdate() {
  if (!NEW_V) return;
  if (busyHere()) { setTimeout(applyUpdate, 20000); return; }
  try { syncPush(); } catch {}
  setTimeout(() => {
    if (busyHere()) { setTimeout(applyUpdate, 20000); return; }
    if (window.top !== window) { try { window.top.postMessage({ focuspdf: 'reload', v: NEW_V }, '*'); } catch {} }
    else { location.reload(); return; }
    // opened without the app.html launcher: Google only lets a tap reload it
    setTimeout(() => { if (!$('#upd-bar')) { const b = document.createElement('button'); b.id = 'upd-bar'; b.textContent = 'FocusPDF was updated — tap to reload'; b.onclick = () => { try { window.top.location.href = SITE + 'app.html'; } catch { location.reload(); } }; document.body.appendChild(b); } }, 4000);
  }, 1500);
}
if (!DEMO) {
  setInterval(checkUpdate, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
  setTimeout(checkUpdate, 15000);
  // tell the launcher we are alive (it offers a fallback link if the app never starts)
  if (window.top !== window) { try { window.top.postMessage({ focuspdf: 'alive', v: APP_V }, '*'); } catch {} }
}
