// Menjalankan Code.gs ASLI di dalam `vm` dengan layanan Google tiruan (Sheets, Properties, Cache, Lock, MailApp, UrlFetchApp, Drive, ScriptApp).
const vm = require('vm'), fs = require('fs'), path = require('path'), crypto = require('crypto');
function make(opts = {}) {
  const props = Object.assign({}, opts.props || {}), cache = new Map(), sheets = {}, mails = [], fetches = [], triggers = [], files = [], folders = [];
  let mailQuota = opts.mailQuota == null ? 100 : opts.mailQuota, mailThrow = null, now = Date.now();
  const mkSheet = name => { const s = { name, rows: [[]], frozen: 0,
    getLastRow() { return this.rows.length - 1 < 1 && !this.rows[0].length ? 0 : this.rows.length; }, getMaxRows() { return Math.max(this.rows.length, 1000); },
    getRange(r, c, nr = 1, nc = 1) { const sh = this; return {
      setNumberFormat() { return this; },
      setValues(v) { v.forEach((row, i) => { sh.rows[r - 1 + i] = sh.rows[r - 1 + i] || []; row.forEach((x, j) => sh.rows[r - 1 + i][c - 1 + j] = x); }); return this; },
      setValue(x) { sh.rows[r - 1] = sh.rows[r - 1] || []; sh.rows[r - 1][c - 1] = x; return this; },
      getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(((sh.rows[r - 1 + i] || [])[c - 1 + j]) ?? ''); out.push(row); } return out; } }; },
    setFrozenRows() {}, deleteRow(n) { this.rows.splice(n - 1, 1); } }; sheets[name] = s; return s; };
  const ss = { getSheetByName: n => sheets[n] || null, insertSheet: n => mkSheet(n), getId: () => 'SSID0000000001' };
  const hm = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest();
  const sandbox = { console, Date, JSON, Math, Object, Array, String, Number, RegExp, Error, parseInt, encodeURIComponent, Logger: { log() {} },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    CacheService: { getScriptCache: () => ({ get: k => { const e = cache.get(k); return e && e.exp > now ? e.v : null; }, put: (k, v, ttl) => cache.set(k, { v: String(v), exp: now + (ttl || 60) * 1000 }), remove: k => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { computeDigest: (a, s) => Array.from(crypto.createHash('sha256').update(s).digest()).map(b => b > 127 ? b - 256 : b),
      computeHmacSha256Signature: (msg, key) => Array.from(hm(key, msg)).map(b => b > 127 ? b - 256 : b), getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, formatDate: (d) => d.toISOString().slice(0, 10) },
    MailApp: { getRemainingDailyQuota: () => mailQuota, sendEmail: m => { if (mailThrow) throw new Error(mailThrow); mails.push(m); mailQuota--; } },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    UrlFetchApp: { fetch: (u, o) => { fetches.push({ u, o }); const r = (sandbox.__aiReply || (() => ({ code: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }] }) })))(u, o); return { getResponseCode: () => r.code, getContentText: () => r.body }; } },
    ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 1 } },
    ScriptApp: { WeekDay: { MONDAY: 1 }, getProjectTriggers: () => triggers.slice(), deleteTrigger: t => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: fn => { const t = { fn }; const b = { timeBased: () => b, onWeekDay: () => b, atHour: () => b, everyDays: () => b, create: () => { t.getHandlerFunction = () => fn; triggers.push(t); return t; } }; return b; } },
    DriveApp: { getFoldersByName: n => ({ hasNext: () => folders.some(f => f.name === n), next: () => folders.find(f => f.name === n) }),
      createFolder: n => { const f = { name: n, getFiles: () => { const l = files.filter(x => x.parent === f && !x.trashed); let i = 0; return { hasNext: () => i < l.length, next: () => l[i++] }; } }; folders.push(f); return f; },
      getFileById: () => ({ makeCopy: (name, folder) => { files.push({ name, parent: folder, trashed: false, created: files.length, getName() { return this.name; }, getDateCreated() { return { getTime: () => this.created }; }, setTrashed(b) { this.trashed = b; } }); } }) } };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backend', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  vm.runInContext('globalThis.__api = { setup, doPost, doGet, cleanup, backupMingguan, pasangPemicu, buatDaftarNip, cekEmail, VERSION: () => VERSION };', ctx);
  ctx.__api.setup();
  const call = (action, body = {}) => JSON.parse(ctx.__api.doPost({ postData: { contents: JSON.stringify(Object.assign({ action }, body)) } }).s);
  return { ctx, api: ctx.__api, call, props, mails, fetches, sheets, files, folders, triggers,
    setQuota: n => { mailQuota = n; }, getQuota: () => mailQuota, setMailError: m => { mailThrow = m; },
    clearCache: () => cache.clear() };
}
module.exports = { make };
