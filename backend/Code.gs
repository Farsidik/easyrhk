/**
 * EasyRHK — Backend (Google Apps Script Web App) — v1.4
 *
 * Peran backend ini:
 *   - akun (daftar + OTP email, login NIP+password, lupa/reset password)
 *   - sesi, pembatasan percobaan, audit log
 *   - metadata laporan (judul, periode, RHK, id file di Drive pengguna)
 *   - dashboard admin (tanpa akses ke ISI laporan)
 *
 * Yang TIDAK dilakukan backend ini:
 *   - tidak menyimpan foto/dokumen/isi laporan (semua ada di Google Drive pengguna,
 *     diunggah langsung oleh browser pengguna dengan izin "drive.file")
 *   - tidak menyimpan token Google milik pengguna
 *
 * Data disimpan di Google Sheets (spreadsheet tempat script ini menempel).
 * Rahasia (PEPPER, daftar admin) disimpan di Script Properties, bukan di kode.
 */

var VERSION = '1.4.0';
var SHEETS = {
  users:    ['user_id','nip','email','nik_hash','nik_last4','pass','status','created','last_login','settings'],
  sessions: ['token_hash','user_id','created','expires'],
  otps:     ['otp_id','user_id','purpose','code_hash','expires','attempts','used','created'],
  reports:  ['report_id','user_id','title','period','rhk','role','drive_file_id','created','updated','deleted'],
  audit:    ['ts','actor','action','target','detail']
};
var CFG = {
  PW_ITER: 1000,              // jumlah putaran hash password (disimpan per akun, bisa dinaikkan nanti)
  SESSION_DAYS: 14,
  OTP_MINUTES: 10,
  OTP_MAX_TRIES: 5,
  OTP_RESEND_SECONDS: 60,
  OTP_MAX_PER_HOUR: 5,
  LOGIN_MAX_FAIL: 5,
  LOGIN_LOCK_SECONDS: 900,
  NIP_LEN: 18,
  NIK_LEN: 16,
  MAX_BODY: 20000,
  MAX_BODY_AI: 40000,        // permintaan aiGenerate boleh lebih besar (isi prompt)
  AI_MAX_PROMPT: 24000,
  AI_LIMIT_PER_WINDOW: 12,   // jumlah permintaan AI per pengguna per jendela 6 jam (kunci bersama)
  AI_DEFAULT_MODEL: 'gemini-flash-latest',
  MAX_USERS_LIST: 1000,
  BACKUP_KEEP: 8,             // jumlah salinan cadangan mingguan yang disimpan
  BACKUP_FOLDER: 'EasyRHK Cadangan'
};

/* ============================ PEMASANGAN ============================ */

/** Jalankan SEKALI dari editor Apps Script (pilih fungsi "setup" lalu klik Jalankan). */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var cols = SHEETS[name];
    sh.getRange(1, 1, 1, cols.length).setNumberFormat('@').setValues([cols]);
    sh.setFrozenRows(1);
    // semua kolom berformat teks agar NIP 18 digit tidak berubah jadi angka
    sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), cols.length).setNumberFormat('@');
  });
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PEPPER')) {
    props.setProperty('PEPPER', randomHex(32));
  }
  if (props.getProperty('ADMIN_NIPS') === null) props.setProperty('ADMIN_NIPS', '');
  if (props.getProperty('REQUIRE_APPROVAL') === null) props.setProperty('REQUIRE_APPROVAL', 'false');
  Logger.log('Setup selesai. Isi ADMIN_NIPS di Project Settings > Script Properties.');
}

/** Opsional: pasang pemicu harian untuk membersihkan sesi/OTP kedaluwarsa. */
function cleanup() {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var now = nowMs();
    ['sessions', 'otps'].forEach(function (name) {
      var t = tbl(name), rows = t.all(), del = [];
      rows.forEach(function (r) { if (Number(r.expires) < now - 86400000) del.push(r._row); });
      del.sort(function (a, b) { return b - a; }).forEach(function (n) { t.sheet.deleteRow(n); });
    });
  } finally { lock.releaseLock(); }
}


/** Jalankan SEKALI: memasang pemicu otomatis (cadangan database tiap Senin dini hari + pembersihan harian). Aman diulang. */
function pasangPemicu() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'backupMingguan' || f === 'cleanup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backupMingguan').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(2).create();
  ScriptApp.newTrigger('cleanup').timeBased().everyDays(1).atHour(3).create();
  Logger.log('Pemicu terpasang: cadangan tiap Senin ±02.00 dan pembersihan harian ±03.00.');
}

/** Menyalin spreadsheet database ke folder "EasyRHK Cadangan" di Drive pemilik, menyimpan BACKUP_KEEP salinan terakhir. */
function backupMingguan() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var it = DriveApp.getFoldersByName(CFG.BACKUP_FOLDER);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(CFG.BACKUP_FOLDER);
  var stamp = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  DriveApp.getFileById(ss.getId()).makeCopy('Cadangan EasyRHK ' + stamp, folder);
  var files = [], fi = folder.getFiles();
  while (fi.hasNext()) { var f = fi.next(); if (/^Cadangan EasyRHK /.test(f.getName())) files.push(f); }
  files.sort(function (a, b) { return b.getDateCreated().getTime() - a.getDateCreated().getTime(); });
  files.slice(CFG.BACKUP_KEEP).forEach(function (f) { f.setTrashed(true); });
  PropertiesService.getScriptProperties().setProperty('LAST_BACKUP', iso());
  audit('sistem', 'backup', '', 'tersimpan ' + Math.min(files.length, CFG.BACKUP_KEEP) + ' salinan');
}

/** Opsional: membuat sheet "allowlist" (daftar NIP yang boleh mendaftar). Jika sheet berisi NIP, hanya NIP itu yang bisa daftar. */
function buatDaftarNip() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('allowlist') || ss.insertSheet('allowlist');
  sh.getRange(1, 1).setNumberFormat('@').setValue('nip');
  sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@');   // teks, agar NIP 18 digit tidak berubah jadi angka
  sh.setFrozenRows(1);
  Logger.log('Sheet "allowlist" siap. Tempel NIP (satu per baris) mulai A2. Kosongkan sheet (atau hapus) untuk mematikan pembatasan.');
}

/** Pengecekan cepat dari editor: menampilkan sisa kuota email dan mengirim email tes ke pemilik skrip. */
function cekEmail() {
  var q = MailApp.getRemainingDailyQuota();
  Logger.log('Sisa kuota email hari ini: ' + q);
  if (q < 1) { Logger.log('Kuota habis: email OTP tidak akan terkirim sampai kuota diatur ulang oleh Google.'); return; }
  var to = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({ to: to, name: 'EasyRHK', subject: 'Tes email EasyRHK', body: 'Jika email ini masuk, pengiriman email berfungsi. Periksa juga folder Spam.' });
  Logger.log('Email tes dikirim ke ' + to + '. Cek Kotak Masuk dan Spam.');
}

/* ============================ UTILITAS ============================ */

function nowMs() { return Date.now(); }
function iso(ms) { return new Date(ms === undefined ? nowMs() : ms).toISOString(); }
function prop(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function pepper() {
  var p = prop('PEPPER');
  if (!p) throw new Error('Belum setup: jalankan fungsi setup().');
  return p;
}
function toHex(bytes) {
  return bytes.map(function (b) { b = (b < 0) ? b + 256 : b; return ('0' + b.toString(16)).slice(-2); }).join('');
}
function sha256Hex(s) {
  return toHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8));
}
function hmacHex(key, msg) {
  return toHex(Utilities.computeHmacSha256Signature(msg, key));
}
function randomHex(nBytes) {
  var out = '';
  while (out.length < nBytes * 2) out += Utilities.getUuid().replace(/-/g, '');
  return out.slice(0, nBytes * 2);
}
function randomOtp() {
  var n = parseInt(randomHex(4), 16);
  return ('000000' + (n % 1000000)).slice(-6);
}
function safeEq(a, b) {
  a = String(a); b = String(b);
  var d = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
function hashPassword(pw, salt, iter) {
  salt = salt || randomHex(16); iter = iter || CFG.PW_ITER;
  var key = salt + pepper(), h = pw;
  for (var i = 0; i < iter; i++) h = hmacHex(key, h + '|' + pw);
  return 'v1$' + iter + '$' + salt + '$' + h;
}
function checkPassword(pw, stored) {
  var p = String(stored || '').split('$');
  if (p.length !== 4 || p[0] !== 'v1') return false;
  return safeEq(hashPassword(pw, p[2], Number(p[1])), stored);
}
function fail(code, message) { var e = new Error(message); e.code = code; e.user = true; return e; }

/* ----- tabel Sheets sederhana ----- */
function tbl(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('Sheet "' + name + '" belum ada. Jalankan setup().');
  var cols = SHEETS[name];
  return {
    sheet: sh,
    all: function () {
      var last = sh.getLastRow();
      if (last < 2) return [];
      var vals = sh.getRange(2, 1, last - 1, cols.length).getValues();
      return vals.map(function (row, i) {
        var o = { _row: i + 2 };
        cols.forEach(function (c, j) { o[c] = (row[j] === null || row[j] === undefined) ? '' : String(row[j]); });
        return o;
      });
    },
    append: function (obj) {
      var row = cols.map(function (c) { return obj[c] === undefined ? '' : String(obj[c]); });
      var r = sh.getLastRow() + 1;
      sh.getRange(r, 1, 1, cols.length).setNumberFormat('@').setValues([row]);
    },
    update: function (rowNo, obj) {
      var rng = sh.getRange(rowNo, 1, 1, cols.length);
      var cur = rng.getValues()[0];
      cols.forEach(function (c, j) { if (obj[c] !== undefined) cur[j] = String(obj[c]); });
      rng.setNumberFormat('@').setValues([cur]);
    }
  };
}
function findOne(name, pred) {
  var rows = tbl(name).all();
  for (var i = 0; i < rows.length; i++) if (pred(rows[i])) return rows[i];
  return null;
}

/* ----- penghitung pembatas (CacheService) ----- */
function counterGet(key) { var v = CacheService.getScriptCache().get(key); return v ? Number(v) : 0; }
function counterInc(key, ttl) {
  var c = CacheService.getScriptCache(), v = (c.get(key) ? Number(c.get(key)) : 0) + 1;
  c.put(key, String(v), ttl); return v;
}
function counterDel(key) { CacheService.getScriptCache().remove(key); }
function counterDec(key, ttl) { var v = counterGet(key) - 1; if (v > 0) CacheService.getScriptCache().put(key, String(v), ttl); else counterDel(key); }

/* ----- audit ----- */
function audit(actor, action, target, detail) {
  try { tbl('audit').append({ ts: iso(), actor: actor || '-', action: action, target: target || '', detail: detail || '' }); }
  catch (e) { Logger.log('audit gagal: ' + e.message); }
}

/* ============================ VALIDASI ============================ */

function vNip(s) { s = String(s || '').trim(); if (!/^\d+$/.test(s) || s.length !== CFG.NIP_LEN) throw fail('NIP_INVALID', 'NIP harus ' + CFG.NIP_LEN + ' digit angka.'); return s; }
function vNik(s) { s = String(s || '').trim(); if (!/^\d+$/.test(s) || s.length !== CFG.NIK_LEN) throw fail('NIK_INVALID', 'NIK harus ' + CFG.NIK_LEN + ' digit angka.'); return s; }
function vEmail(s) {
  s = String(s || '').trim().toLowerCase();
  if (s.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw fail('EMAIL_INVALID', 'Format email tidak valid.');
  return s;
}
function vPass(s) {
  s = String(s || '');
  if (s.length < 8 || s.length > 100 || !/[A-Za-z]/.test(s) || !/\d/.test(s)) throw fail('PASS_WEAK', 'Password minimal 8 karakter dan mengandung huruf dan angka.');
  return s;
}
function vOtp(s) { s = String(s || '').trim(); if (!/^\d{6}$/.test(s)) throw fail('OTP_INVALID', 'Kode OTP harus 6 digit.'); return s; }
/** Daftar NIP yang diizinkan (sheet "allowlist"). Sheet tidak ada / tanpa isi = semua NIP boleh mendaftar. */
function allowlistState() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('allowlist');
  if (!sh) return { on: false, list: [] };
  var last = sh.getLastRow();
  if (last < 2) return { on: false, list: [] };
  var list = sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0] == null ? '' : r[0]).replace(/\s+/g, ''); }).filter(Boolean);
  return { on: list.length > 0, list: list };
}
function clip(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n); }
function maskNip(n) { return n.slice(0, 4) + '**********' + n.slice(-4); }

/* ============================ OTP ============================ */

/** Mengirim email dengan pemeriksaan kuota. Galat dijelaskan ke pengguna (bukan "kesalahan server" umum). */
function sendMail(to, subject, body) {
  var left = null;
  try { left = MailApp.getRemainingDailyQuota(); } catch (e) {}
  if (left !== null && left < 1) throw fail('EMAIL_QUOTA', 'Kuota pengiriman email EasyRHK hari ini sudah habis. Coba lagi besok, atau minta admin mengaktifkan akun secara manual.');
  try { MailApp.sendEmail({ to: to, name: 'EasyRHK', subject: subject, body: body }); }
  catch (e) {
    Logger.log('EMAIL gagal: ' + (e && e.message));
    var quota = /too many times|quota|limit/i.test(String(e && e.message));
    throw fail(quota ? 'EMAIL_QUOTA' : 'EMAIL_FAIL', quota
      ? 'Kuota pengiriman email EasyRHK hari ini sudah habis. Coba lagi besok, atau minta admin mengaktifkan akun secara manual.'
      : 'Email tidak dapat dikirim saat ini. Periksa alamat email Anda, coba lagi beberapa saat lagi, atau hubungi admin.');
  }
}

function issueOtp(user, purpose) {
  var rl = 'otp:' + user.user_id, gap = 'otpgap:' + user.user_id + purpose;
  if (counterGet(gap)) throw fail('OTP_WAIT', 'Tunggu ' + CFG.OTP_RESEND_SECONDS + ' detik sebelum meminta kode lagi.');
  if (counterGet(rl) >= CFG.OTP_MAX_PER_HOUR) throw fail('OTP_LIMIT', 'Permintaan kode terlalu sering. Coba lagi satu jam lagi.');
  counterInc(rl, 3600);
  counterInc(gap, CFG.OTP_RESEND_SECONDS);
  var t = tbl('otps');
  t.all().forEach(function (o) { if (o.user_id === user.user_id && o.purpose === purpose && o.used !== '1') t.update(o._row, { used: '1' }); });
  var code = randomOtp(), id = randomHex(8);
  t.append({ otp_id: id, user_id: user.user_id, purpose: purpose, code_hash: hmacHex(pepper(), user.user_id + purpose + code),
             expires: nowMs() + CFG.OTP_MINUTES * 60000, attempts: 0, used: '0', created: iso() });
  var judul = purpose === 'register' ? 'Kode verifikasi pendaftaran EasyRHK' : 'Kode reset password EasyRHK';
  try {
    sendMail(user.email, judul, 'Kode Anda: ' + code + '\n\nBerlaku ' + CFG.OTP_MINUTES + ' menit. Jangan berikan kode ini kepada siapa pun, termasuk admin EasyRHK.\n' +
          'Jika Anda tidak merasa meminta kode ini, abaikan email ini.');
  } catch (e) {
    // email gagal: kode tidak pernah sampai, jadi jangan menghukum pengguna dengan jeda/batas per jam
    var row = findOne('otps', function (o) { return o.otp_id === id; }); if (row) t.update(row._row, { used: '1' });
    counterDel(gap); counterDec(rl, 3600);
    throw e;
  }
}
function consumeOtp(user, purpose, code) {
  var t = tbl('otps'), cand = null;
  t.all().forEach(function (o) { if (o.user_id === user.user_id && o.purpose === purpose && o.used !== '1') cand = o; });
  if (!cand) throw fail('OTP_NONE', 'Kode tidak ditemukan. Minta kode baru.');
  if (Number(cand.expires) < nowMs()) { t.update(cand._row, { used: '1' }); throw fail('OTP_EXPIRED', 'Kode sudah kedaluwarsa. Minta kode baru.'); }
  if (Number(cand.attempts) >= CFG.OTP_MAX_TRIES) { t.update(cand._row, { used: '1' }); throw fail('OTP_TRIES', 'Terlalu banyak percobaan. Minta kode baru.'); }
  var ok = safeEq(hmacHex(pepper(), user.user_id + purpose + code), cand.code_hash);
  if (!ok) { t.update(cand._row, { attempts: Number(cand.attempts) + 1 }); throw fail('OTP_WRONG', 'Kode salah.'); }
  t.update(cand._row, { used: '1' });
}

/* ============================ SESI ============================ */

function newSession(userId) {
  var token = randomHex(32), h = sha256Hex(token);
  var exp = nowMs() + CFG.SESSION_DAYS * 86400000;
  tbl('sessions').append({ token_hash: h, user_id: userId, created: iso(), expires: exp });
  return token;
}
function revokeSessions(userId, exceptHash) {
  var t = tbl('sessions');
  t.all().forEach(function (s) { if (s.user_id === userId && s.token_hash !== exceptHash) t.update(s._row, { expires: 0 }); });
  // cache sesi dibiarkan; setiap permintaan tetap memeriksa status akun, dan cache sesi dipendekkan (lihat auth)
}
function isAdminNip(nip) {
  var list = String(prop('ADMIN_NIPS') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  return list.indexOf(nip) >= 0;
}
function auth(token) {
  token = String(token || '');
  if (token.length < 32 || token.length > 200) throw fail('AUTH', 'Sesi tidak valid. Silakan login lagi.');
  var h = sha256Hex(token);
  var s = findOne('sessions', function (r) { return r.token_hash === h; });
  if (!s || Number(s.expires) < nowMs()) throw fail('AUTH', 'Sesi berakhir. Silakan login lagi.');
  var u = findOne('users', function (r) { return r.user_id === s.user_id; });
  if (!u || u.status !== 'active') throw fail('AUTH', 'Akun tidak aktif.');
  u.isAdmin = isAdminNip(u.nip);
  u._tokenHash = h;
  return u;
}
function publicUser(u) {
  return { userId: u.user_id, nip: u.nip, email: u.email, nikLast4: u.nik_last4, status: u.status, isAdmin: !!u.isAdmin };
}

/* ============================ AKSI PUBLIK ============================ */

var PUBLIC = {};
var PRIVATE = {};   // butuh login
var ADMIN = {};     // butuh login + admin
var MUTATES = { register: 1, resendOtp: 1, verifyRegistration: 1, login: 1, forgotStart: 1, forgotReset: 1, logout: 1,
                changePassword: 1, upsertReport: 1, deleteReport: 1, saveSettings: 1, adminSetStatus: 1, adminActivate: 1 };

PUBLIC.ping = function () { return { service: 'EasyRHK', version: VERSION }; };

PUBLIC.register = function (p) {
  var nip = vNip(p.nip), nik = vNik(p.nik), email = vEmail(p.email), pw = vPass(p.password);
  var al = allowlistState();
  if (al.on && al.list.indexOf(nip) < 0) throw fail('NIP_NOT_ALLOWED', 'NIP ini belum terdaftar sebagai peserta yang diizinkan. Hubungi admin.');
  var nikHash = hmacHex(pepper(), 'nik|' + nik);
  var users = tbl('users'), all = users.all();
  var dupe = all.filter(function (u) { return (u.nip === nip || u.email === email || u.nik_hash === nikHash); });
  var blocking = dupe.filter(function (u) { return u.status !== 'pending_email'; });
  if (blocking.length) throw fail('DUPLICATE', 'NIP, NIK, atau email sudah terdaftar. Jika lupa password, gunakan menu "Lupa password".');
  var rec = { nip: nip, email: email, nik_hash: nikHash, nik_last4: nik.slice(-4), pass: hashPassword(pw), status: 'pending_email', settings: '{}' };
  var pend = dupe[0];
  var user;
  if (pend) { // pendaftaran yang belum diverifikasi boleh ditimpa
    users.update(pend._row, rec); user = { user_id: pend.user_id, email: email };
  } else {
    rec.user_id = 'u' + randomHex(8); rec.created = iso(); rec.last_login = '';
    users.append(rec); user = { user_id: rec.user_id, email: email };
  }
  var masked = email.replace(/^(.).*(@.*)$/, '$1***$2');
  audit(user.user_id, 'register', user.user_id, '');
  try { issueOtp(user, 'register'); }
  catch (e) {
    if (!e.user || (e.code !== 'EMAIL_QUOTA' && e.code !== 'EMAIL_FAIL')) throw e;
    // pendaftaran tetap tersimpan (menunggu email); pengguna diberi tahu jujur dan bisa kirim ulang / diaktifkan admin
    audit(user.user_id, 'otp_email_failed', user.user_id, e.code);
    return { emailSent: false, code: e.code, message: e.message };
  }
  return { emailSent: true, message: 'Kode verifikasi dikirim ke ' + masked + '. Jika tidak ada di Kotak Masuk, periksa folder Spam/Promosi.' };
};

PUBLIC.resendOtp = function (p) {
  var nip = vNip(p.nip);
  var u = findOne('users', function (r) { return r.nip === nip && r.status === 'pending_email'; });
  if (u) issueOtp(u, 'register');
  return { message: 'Jika pendaftaran ditemukan, kode baru telah dikirim.' };
};

PUBLIC.verifyRegistration = function (p) {
  var nip = vNip(p.nip), code = vOtp(p.otp);
  var u = findOne('users', function (r) { return r.nip === nip && r.status === 'pending_email'; });
  if (!u) throw fail('OTP_NONE', 'Pendaftaran tidak ditemukan atau sudah diverifikasi.');
  consumeOtp(u, 'register', code);
  var st = prop('REQUIRE_APPROVAL') === 'true' ? 'pending_approval' : 'active';
  tbl('users').update(u._row, { status: st });
  audit(u.user_id, 'verify_email', u.user_id, st);
  return { status: st, message: st === 'active' ? 'Email terverifikasi. Silakan login.' : 'Email terverifikasi. Menunggu persetujuan admin.' };
};

PUBLIC.login = function (p) {
  var nip = String(p.nip || '').trim(), pw = String(p.password || '');
  if (!/^\d{5,30}$/.test(nip) || !pw || pw.length > 100) throw fail('LOGIN', 'NIP atau password salah.');
  var key = 'fail:' + nip;
  if (counterGet(key) >= CFG.LOGIN_MAX_FAIL) throw fail('LOCKED', 'Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.');
  var u = findOne('users', function (r) { return r.nip === nip; });
  var ok = u ? checkPassword(pw, u.pass) : (hashPassword(pw, 'dummy-salt-0000000000000000', CFG.PW_ITER), false);
  if (!ok) { counterInc(key, CFG.LOGIN_LOCK_SECONDS); throw fail('LOGIN', 'NIP atau password salah.'); }
  if (u.status === 'pending_email') throw fail('PENDING_EMAIL', 'Email belum diverifikasi. Selesaikan verifikasi OTP pendaftaran.');
  if (u.status === 'pending_approval') throw fail('PENDING_APPROVAL', 'Akun menunggu persetujuan admin.');
  if (u.status !== 'active') throw fail('DISABLED', 'Akun dinonaktifkan. Hubungi admin.');
  counterDel(key);
  var token = newSession(u.user_id);
  tbl('users').update(u._row, { last_login: iso() });
  u.isAdmin = isAdminNip(u.nip);
  audit(u.user_id, 'login', u.user_id, '');
  return { token: token, user: publicUser(u), settings: parseSettings(u.settings) };
};

PUBLIC.forgotStart = function (p) {
  var nip = vNip(p.nip), email = vEmail(p.email);
  var left = null; try { left = MailApp.getRemainingDailyQuota(); } catch (e) {}
  if (left !== null && left < 1) throw fail('EMAIL_QUOTA', 'Kuota pengiriman email EasyRHK hari ini sudah habis. Coba lagi besok atau hubungi admin.');
  var u = findOne('users', function (r) { return r.nip === nip && r.email === email && (r.status === 'active' || r.status === 'pending_approval'); });
  if (u) { try { issueOtp(u, 'reset'); audit(u.user_id, 'reset_request', u.user_id, ''); } catch (e) { if (!e.user) throw e; } }
  return { message: 'Jika NIP dan email cocok, kode reset telah dikirim.' };
};

PUBLIC.forgotReset = function (p) {
  var nip = vNip(p.nip), code = vOtp(p.otp), pw = vPass(p.newPassword);
  var u = findOne('users', function (r) { return r.nip === nip && (r.status === 'active' || r.status === 'pending_approval'); });
  if (!u) throw fail('OTP_NONE', 'Kode tidak ditemukan atau salah.');
  consumeOtp(u, 'reset', code);
  tbl('users').update(u._row, { pass: hashPassword(pw) });
  revokeSessions(u.user_id);
  counterDel('fail:' + nip);
  audit(u.user_id, 'reset_password', u.user_id, '');
  return { message: 'Password diganti. Silakan login.' };
};

/* ============================ AKSI LOGIN ============================ */

function parseSettings(s) { try { var o = JSON.parse(s || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } }

PRIVATE.me = function (p, u) { return { user: publicUser(u), settings: parseSettings(u.settings), aiShared: !!prop('GEMINI_KEY'), version: VERSION }; };

PRIVATE.logout = function (p, u) {
  var t = tbl('sessions'), s = findOne('sessions', function (r) { return r.token_hash === u._tokenHash; });
  if (s) t.update(s._row, { expires: 0 });
  audit(u.user_id, 'logout', u.user_id, '');
  return {};
};

PRIVATE.changePassword = function (p, u) {
  var oldp = String(p.oldPassword || ''), np = vPass(p.newPassword);
  if (!checkPassword(oldp, u.pass)) throw fail('LOGIN', 'Password lama salah.');
  tbl('users').update(u._row, { pass: hashPassword(np) });
  revokeSessions(u.user_id, u._tokenHash);
  audit(u.user_id, 'change_password', u.user_id, '');
  return { message: 'Password diganti. Sesi di perangkat lain dikeluarkan.' };
};

/* ----- AI bersama (opsional): kunci Gemini milik pengelola di Script Properties "GEMINI_KEY" ----- */
PRIVATE.aiGenerate = function (p, u) {
  var key = String(prop('GEMINI_KEY') || '').replace(/\s+/g, '');   // spasi/baris baru yang ikut tertempel dibuang
  if (!key) throw fail('AI_OFF', 'AI bersama belum diaktifkan. Pasang kunci Gemini pribadi di menu Akun.');
  var prompt = String(p.prompt || '');
  if (!prompt.trim()) throw fail('AI', 'Prompt kosong.');
  if (prompt.length > CFG.AI_MAX_PROMPT) throw fail('AI', 'Prompt terlalu panjang.');
  var win = Math.floor(Date.now() / 21600000), ck = 'ai:' + u.user_id + ':' + win;
  if (counterGet(ck) >= CFG.AI_LIMIT_PER_WINDOW) throw fail('AI_LIMIT', 'Batas pemakaian AI bersama tercapai (' + CFG.AI_LIMIT_PER_WINDOW + ' kali per 6 jam). Coba lagi nanti atau pasang kunci Gemini pribadi di menu Akun.');
  counterInc(ck, 21600);
  var model = prop('GEMINI_MODEL') || CFG.AI_DEFAULT_MODEL;
  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
    payload: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.6 } })
  });
  var code = res.getResponseCode();
  if (code === 429) throw fail('AI_QUOTA', 'Kuota AI gratis sedang penuh. Coba lagi beberapa menit lagi, atau pasang kunci Gemini pribadi di menu Akun.');
  if (code >= 400) {
    var why = ''; try { var eb = JSON.parse(res.getContentText()).error || {}; why = String(eb.message || eb.status || '').replace(/AIza[0-9A-Za-z_\-]+/g, '***').split(key).join('***').slice(0, 160); } catch (e) {}
    Logger.log('AI HTTP ' + code + ' ' + why);
    throw fail('AI', 'Layanan AI menolak permintaan (kode ' + code + ')' + (why ? ': ' + why : '') + (code === 400 || code === 403 ? ' Hubungi pengelola, atau pasang kunci Gemini pribadi di menu Akun.' : ' Coba lagi nanti.'));
  }
  var text = '';
  try { var d = JSON.parse(res.getContentText()); text = ((d.candidates || [])[0].content.parts || []).map(function (x) { return x.text || ''; }).join(''); } catch (e) {}
  if (!text.trim()) throw fail('AI', 'AI tidak mengembalikan hasil. Coba ubah teks kegiatan lalu ulangi.');
  return { text: text };
};

/* pengaturan: id folder Drive milik pengguna (id bukan rahasia, tetapi tetap dibatasi bentuknya) */
var ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
function cleanFolder(f) {
  if (!f) return null;
  if (!ID_RE.test(String(f.id || ''))) throw fail('SETTINGS', 'ID folder tidak valid.');
  return { id: String(f.id), name: clip(f.name, 80) };
}
PRIVATE.saveSettings = function (p, u) {
  var s = p.settings || {}, out = { folders: {} }, f = s.folders || {};
  ['root', 'foto', 'waliAsuh', 'waliAsrama'].forEach(function (k) { var c = cleanFolder(f[k]); if (c) out.folders[k] = c; });
  var json = JSON.stringify(out);
  if (json.length > 2000) throw fail('SETTINGS', 'Pengaturan terlalu besar.');
  tbl('users').update(u._row, { settings: json });
  return { settings: out };
};
PRIVATE.getSettings = function (p, u) { return { settings: parseSettings(u.settings) }; };

function reportOut(r) {
  return { reportId: r.report_id, title: r.title, period: r.period, rhk: r.rhk, role: r.role, driveFileId: r.drive_file_id, created: r.created, updated: r.updated };
}
PRIVATE.upsertReport = function (p, u) {
  var title = clip(p.title, 150) || 'Laporan tanpa judul';
  var period = clip(p.period, 7);
  if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw fail('REPORT', 'Periode harus berformat YYYY-MM.');
  var role = p.role === 'waliAsrama' ? 'waliAsrama' : 'waliAsuh';
  var fid = clip(p.driveFileId, 120);
  if (fid && !ID_RE.test(fid)) throw fail('REPORT', 'ID file Drive tidak valid.');
  var t = tbl('reports'), now = iso();
  if (p.reportId) {
    var r = findOne('reports', function (x) { return x.report_id === String(p.reportId); });
    if (!r || r.user_id !== u.user_id || r.deleted === '1') throw fail('NOT_FOUND', 'Laporan tidak ditemukan.');
    t.update(r._row, { title: title, period: period, rhk: clip(p.rhk, 20), role: role, drive_file_id: fid || r.drive_file_id, updated: now });
    r = findOne('reports', function (x) { return x.report_id === r.report_id; });
    return { report: reportOut(r) };
  }
  var n = tbl('reports').all().filter(function (x) { return x.user_id === u.user_id && x.deleted !== '1'; }).length;
  if (n >= 500) throw fail('LIMIT', 'Batas 500 laporan per akun tercapai.');
  var rec = { report_id: 'r' + randomHex(8), user_id: u.user_id, title: title, period: period, rhk: clip(p.rhk, 20), role: role,
              drive_file_id: fid, created: now, updated: now, deleted: '0' };
  t.append(rec);
  return { report: reportOut(rec) };
};
PRIVATE.listReports = function (p, u) {
  var q = clip(p.q, 60).toLowerCase(), per = clip(p.period, 7);
  var rows = tbl('reports').all().filter(function (r) {
    if (r.user_id !== u.user_id || r.deleted === '1') return false;   // pemisahan data: hanya milik sendiri
    if (per && r.period !== per) return false;
    if (q && (r.title + ' ' + r.rhk).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return a.updated < b.updated ? 1 : -1; });
  return { reports: rows.slice(0, 500).map(reportOut) };
};
PRIVATE.deleteReport = function (p, u) {
  var r = findOne('reports', function (x) { return x.report_id === String(p.reportId || ''); });
  if (!r || r.user_id !== u.user_id) throw fail('NOT_FOUND', 'Laporan tidak ditemukan.');
  tbl('reports').update(r._row, { deleted: '1', updated: iso() });
  return { driveFileId: r.drive_file_id };
};

/* ============================ AKSI ADMIN ============================ */
/* Admin tidak pernah melihat password, OTP, token, NIK lengkap, maupun isi laporan. */

ADMIN.adminListUsers = function (p, u) {
  var rows = tbl('users').all(), counts = {};
  tbl('reports').all().forEach(function (r) { if (r.deleted !== '1') counts[r.user_id] = (counts[r.user_id] || 0) + 1; });
  audit(u.user_id, 'admin_list_users', '', '');
  return { users: rows.slice(0, CFG.MAX_USERS_LIST).map(function (x) {
    return { userId: x.user_id, nip: maskNip(x.nip), email: x.email, nikLast4: x.nik_last4, status: x.status, created: x.created, lastLogin: x.last_login, reports: counts[x.user_id] || 0 };
  }) };
};
ADMIN.adminSetStatus = function (p, u) {
  var st = String(p.status);
  if (['active', 'disabled'].indexOf(st) < 0) throw fail('ADMIN', 'Status tidak valid.');
  var t = findOne('users', function (x) { return x.user_id === String(p.userId || ''); });
  if (!t) throw fail('NOT_FOUND', 'Pengguna tidak ditemukan.');
  if (t.user_id === u.user_id) throw fail('ADMIN', 'Tidak dapat mengubah status akun sendiri.');
  if (t.status === 'pending_email') throw fail('ADMIN', 'Email pengguna belum diverifikasi.');
  tbl('users').update(t._row, { status: st });
  if (st === 'disabled') revokeSessions(t.user_id);
  audit(u.user_id, 'admin_set_status', t.user_id, st + (p.reason ? ' | ' + clip(p.reason, 100) : ''));
  return {};
};
/** Aktivasi manual (mis. email OTP tidak terkirim). Wajib disertai alasan; tercatat di audit. */
ADMIN.adminActivate = function (p, u) {
  var t = findOne('users', function (x) { return x.user_id === String(p.userId || ''); });
  if (!t) throw fail('NOT_FOUND', 'Pengguna tidak ditemukan.');
  if (t.status !== 'pending_email' && t.status !== 'pending_approval') throw fail('ADMIN', 'Hanya akun yang menunggu verifikasi/persetujuan yang bisa diaktifkan.');
  var why = clip(p.reason, 100);
  if (why.length < 3) throw fail('ADMIN', 'Tuliskan alasan aktivasi manual.');
  tbl('users').update(t._row, { status: 'active' });
  audit(u.user_id, 'admin_activate', t.user_id, t.status + ' -> active | ' + why);
  return {};
};
ADMIN.adminStats = function (p, u) {
  var rows = tbl('users').all(), by = {};
  rows.forEach(function (r) { by[r.status] = (by[r.status] || 0) + 1; });
  var q = null; try { q = MailApp.getRemainingDailyQuota(); } catch (e) {}
  var al = allowlistState();
  return { version: VERSION, users: rows.length, byStatus: by, emailQuota: q, requireApproval: prop('REQUIRE_APPROVAL') === 'true',
           allowlistOn: al.on, allowlistCount: al.list.length, aiShared: !!prop('GEMINI_KEY'), lastBackup: prop('LAST_BACKUP') || '' };
};
ADMIN.adminAudit = function (p, u) {
  var rows = tbl('audit').all();
  return { audit: rows.slice(-200).reverse().map(function (r) { return { ts: r.ts, actor: r.actor, action: r.action, target: r.target, detail: r.detail }; }) };
};

/* ============================ ENTRY POINT ============================ */

function out(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

function doGet() { return out({ ok: true, data: PUBLIC.ping() }); }

function doPost(e) {
  var lock = null;
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (raw.length > CFG.MAX_BODY_AI) throw fail('BODY', 'Permintaan terlalu besar.');
    var p; try { p = JSON.parse(raw); } catch (x) { throw fail('BODY', 'Format permintaan salah.'); }
    var a = String(p.action || '');
    if (a !== 'aiGenerate' && raw.length > CFG.MAX_BODY) throw fail('BODY', 'Permintaan terlalu besar.');
    var fn = PUBLIC[a], needAuth = false, needAdmin = false;
    if (!fn && PRIVATE[a]) { fn = PRIVATE[a]; needAuth = true; }
    if (!fn && ADMIN[a]) { fn = ADMIN[a]; needAuth = true; needAdmin = true; }
    if (!fn) throw fail('ACTION', 'Aksi tidak dikenal.');
    if (MUTATES[a]) { lock = LockService.getScriptLock(); lock.waitLock(25000); }
    var user = null;
    if (needAuth) { user = auth(p.token); if (needAdmin && !user.isAdmin) throw fail('FORBIDDEN', 'Khusus admin.'); }
    return out({ ok: true, data: fn(p, user) });
  } catch (err) {
    if (err && err.user) return out({ ok: false, error: err.code, message: err.message });
    Logger.log('ERROR: ' + (err && err.message));   // tanpa data pengguna
    return out({ ok: false, error: 'SERVER', message: 'Terjadi kesalahan pada server. Coba lagi.' });
  } finally { if (lock) { try { lock.releaseLock(); } catch (x) {} } }
}
