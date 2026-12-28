// Uji browser v1.4: alur daftar saat email gagal, admin (statistik + aktivasi manual), versi baru, privasi AI, uraian eKinerja, halaman panduan/privasi.
// Chromium sungguhan + berkas frontend sungguhan; API & layanan Google ditiru lewat page.route.
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require('playwright');
const FE = path.join(__dirname, '..', 'frontend'); let pass = 0; const ok = n => { pass++; console.log('  ✓', n); };
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const web = http.createServer((q, r) => { const u = q.url.split('?')[0];
  if (u === '/config.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end("window.EASYRHK_CONFIG={API_URL:'http://mock.local/exec',GOOGLE_CLIENT_ID:'x.apps.googleusercontent.com',GOOGLE_API_KEY:''};"); }
  if (u === '/version.json' && web.versionJson === null) { r.writeHead(404); return r.end(); }
  if (u === '/version.json') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(web.versionJson); }
  fs.readFile(path.join(FE, u === '/' ? 'index.html' : u), (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mime[path.extname(u === '/' ? 'x.html' : u)] || 'text/plain' }); r.end(d); }); }).listen(8095);
web.versionJson = '{"version":"1.4.0"}';
const BASE = 'http://localhost:8095/';
const api = { calls: [], registerEmail: true, resendError: null, admin: true };
const users = [{ userId: 'u1', nip: '1995**********1002', email: 'a@x.id', nikLast4: '0001', status: 'pending_email', created: '2026-12-01T00:00:00Z', lastLogin: '', reports: 0 },
               { userId: 'u2', nip: '1996**********2003', email: 'b@x.id', nikLast4: '0002', status: 'active', created: '2026-12-01T00:00:00Z', lastLogin: '', reports: 2 }];
function handle(a, p) {
  api.calls.push({ a, p });
  switch (a) {
    case 'register': return api.registerEmail ? { ok: true, data: { emailSent: true, message: 'Kode verifikasi dikirim ke a***@x.id. Jika tidak ada di Kotak Masuk, periksa folder Spam/Promosi.' } }
      : { ok: true, data: { emailSent: false, code: 'EMAIL_QUOTA', message: 'Kuota pengiriman email EasyRHK hari ini sudah habis. Coba lagi besok, atau minta admin mengaktifkan akun secara manual.' } };
    case 'resendOtp': return api.resendError ? { ok: false, error: 'EMAIL_QUOTA', message: api.resendError } : { ok: true, data: { message: 'Jika pendaftaran ditemukan, kode baru telah dikirim.' } };
    case 'login': return { ok: true, data: { token: 't'.repeat(64), user: { userId: 'uadm', nip: '199001012020011001', email: 'adm@x.id', nikLast4: '0009', status: 'active', isAdmin: api.admin }, settings: {} } };
    case 'me': return { ok: true, data: { user: { userId: 'uadm', nip: '199001012020011001', email: 'adm@x.id', nikLast4: '0009', status: 'active', isAdmin: api.admin }, settings: {}, aiShared: false, version: '1.4.0' } };
    case 'adminStats': return { ok: true, data: { version: '1.4.0', users: 2, byStatus: { pending_email: 1, active: 1 }, emailQuota: 5, requireApproval: false, allowlistOn: false, allowlistCount: 0, aiShared: false, lastBackup: '' } };
    case 'adminListUsers': return { ok: true, data: { users: users.map(u => Object.assign({}, u)) } };
    case 'adminActivate': { const u = users.find(x => x.userId === p.userId); if (u) u.status = 'active'; return { ok: true, data: {} }; }
    case 'listReports': return { ok: true, data: { reports: [] } };
    default: return { ok: true, data: {} };
  }
}
(async () => {
  const br = await chromium.launch(); let nextDlg = null, lastDlg = null; const ctx = await br.newContext({ permissions: ['clipboard-read', 'clipboard-write'] }); const page = await ctx.newPage(); const errs = [];
  page.on('dialog', async d => { lastDlg = d.message(); const n = nextDlg; nextDlg = null; if (n && n.accept) await d.accept(n.text); else await d.dismiss(); });
  page.on('pageerror', e => { errs.push(e.message); console.log('PAGEERR', e.message); });
  await ctx.route('http://mock.local/exec', async route => { const p = JSON.parse(route.request().postData() || '{}'); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(handle(p.action, p)) }); });
  await ctx.route('**/accounts.google.com/gsi/client*', r => r.fulfill({ contentType: 'text/javascript', body: 'window.google={accounts:{oauth2:{initTokenClient:function(){return {requestAccessToken:function(){}}},revoke:function(){}}}};' }));
  await ctx.route('**/apis.google.com/**', r => r.fulfill({ contentType: 'text/javascript', body: 'window.gapi={load:function(n,cb){}};' }));
  await ctx.route('https://generativelanguage.googleapis.com/**', async route => { api.gemini = (api.gemini || 0) + 1; await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"hasil":"ok"}' }] } }] }) }); });
  await ctx.route('**/fonts.g*apis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));

  console.log('Layar masuk, versi, tautan');
  await page.goto(BASE); await page.waitForSelector('#erhkAuth .erhk-card');
  const foot = await page.locator('#erhkAuth .erhk-foot').innerText(); assert(/EasyRHK v1\.4\.0/.test(foot) && /Panduan/.test(foot) && /Privasi/.test(foot)); ok('layar masuk menampilkan versi 1.4.0 + tautan Panduan & Privasi');
  assert.strictEqual(await page.locator('#erhkUpd').count(), 0); ok('tanpa versi baru, tidak ada spanduk pembaruan');

  console.log('Daftar saat email gagal');
  api.registerEmail = false; await page.click('#erhkAuth .erhk-tabs button:has-text("Daftar")');
  await page.fill('#a_nip', '199505052022011002'); await page.fill('#a_nik', '3301010101010001'); await page.fill('#a_em', 'a@x.id'); await page.fill('#a_pw', 'Passw0rdX1'); await page.fill('#a_pw2', 'Passw0rdX1');
  await page.click('#erhkAuth button:has-text("Daftar & kirim kode OTP")'); await page.waitForSelector('#a_otp');
  const m1 = await page.locator('#erhkAuth .erhk-msg').last().innerText(); const cls1 = await page.locator('#erhkAuth .erhk-msg').last().getAttribute('class');
  assert(/Kuota pengiriman email/.test(m1) && /Kirim ulang kode/.test(m1) && /err/.test(cls1)); ok('email gagal: pengguna melihat peringatan jelas (bukan "kode dikirim") dan tahu langkah berikutnya');
  assert(/Spam\/Promosi/.test(await page.locator('#erhkAuth').innerText()) && /aktivasi manual/.test(await page.locator('#erhkAuth').innerText())); ok('layar OTP memuat petunjuk Spam/Promosi dan aktivasi manual oleh admin');
  api.resendError = 'Kuota pengiriman email EasyRHK hari ini sudah habis. Coba lagi besok.'; await page.click('#erhkAuth button:text-is("Kirim ulang kode")');
  await page.waitForFunction(() => /Kuota/.test(document.querySelector('#erhkAuth .erhk-msg:last-of-type').innerText)); ok('"Kirim ulang kode" menampilkan galat sebenarnya');
  await page.click('#erhkAuth button:text-is("Kembali")');
  api.registerEmail = true; api.resendError = null; await page.click('#erhkAuth .erhk-tabs button:has-text("Daftar")');
  await page.fill('#a_nip', '199505052022011002'); await page.fill('#a_nik', '3301010101010001'); await page.fill('#a_em', 'a@x.id'); await page.fill('#a_pw', 'Passw0rdX1'); await page.fill('#a_pw2', 'Passw0rdX1');
  await page.click('#erhkAuth button:has-text("Daftar & kirim kode OTP")'); await page.waitForSelector('#a_otp');
  const cls2 = await page.locator('#erhkAuth .erhk-msg').last().getAttribute('class'); assert(/ok/.test(cls2)); ok('email berhasil: pesan sukses (hijau) seperti biasa');

  console.log('Admin: statistik & aktivasi manual');
  await page.click('#erhkAuth button:text-is("Kembali")');
  await page.fill('#a_nip', '199001012020011001'); await page.fill('#a_pw', 'Passw0rdX1'); await page.click('#erhkAuth .row button:text-is("Masuk")');
  await page.waitForSelector('#erhkChoose .pt'); await page.locator('#erhkChoose .pt', { hasText: 'Admin' }).click(); await page.waitForSelector('.erhk-modal h2:has-text("Dashboard Admin")');
  const row = page.locator('.erhk-modal tr', { hasText: 'a@x.id' }); await row.waitFor();
  assert(await row.locator('button:has-text("Aktifkan manual")').count() === 1); assert(await page.locator('.erhk-modal tr', { hasText: 'b@x.id' }).locator('button:has-text("Aktifkan manual")').count() === 0); ok('tombol "Aktifkan manual" hanya muncul untuk akun yang menunggu verifikasi');
  nextDlg = { accept: true, text: 'email OTP tidak masuk' }; await row.locator('button:has-text("Aktifkan manual")').click();
  await page.waitForFunction(() => !document.body.innerText.includes('pending_email')); const act = api.calls.find(c => c.a === 'adminActivate'); assert(act && act.p.userId === 'u1' && act.p.reason === 'email OTP tidak masuk'); ok('aktivasi manual mengirim alasan ke server dan daftar pengguna diperbarui');
  await page.click('.erhk-modal button:has-text("Statistik & kesehatan")'); await page.waitForSelector('.erhk-modal table th:has-text("Versi server")');
  const st = await page.locator('.erhk-modal').innerText(); assert(/Sisa kuota email hari ini tinggal 5/.test(st) && /Cadangan database belum pernah berjalan/.test(st) && /Siapa pun dengan email aktif/.test(st) && /Versi halaman\s+1\.4\.0/.test(st)); ok('statistik menampilkan peringatan: kuota email rendah, belum ada cadangan, pendaftaran terbuka');
  await page.click('.erhk-modal .erhk-x');

  console.log('Pemberitahuan versi baru');
  web.versionJson = '{"version":"9.9.9"}'; await page.reload(); await page.waitForSelector('#erhkUpd');
  assert(/9\.9\.9/.test(await page.locator('#erhkUpd').innerText())); ok('versi.json lebih baru: muncul spanduk "Ada versi baru"');
  web.versionJson = null; await page.reload(); await page.waitForTimeout(800); assert.strictEqual(await page.locator('#erhkUpd').count(), 0); ok('version.json tidak ada: diam, tanpa galat');
  web.versionJson = '{"version":"1.4.0"}';

  console.log('Peringatan privasi AI');
  await page.reload(); await page.waitForSelector('#erhkChoose .pt, #erhkBar'); if (await page.locator('#erhkChoose .pt').count()) await page.locator('#erhkChoose .pt', { hasText: 'Laporan RHK' }).first().click();
  await page.waitForSelector('#erhkBar'); await page.locator('#erhkBar button:has-text("Akun")').first().click(); await page.waitForSelector('#ai_key');
  assert(/INISIAL/i.test(await page.locator('.erhk-modal .erhk-warn').innerText())); ok('kotak kunci AI memuat peringatan privasi (inisial, tanpa diagnosis)');
  await page.fill('#ai_key', 'AQ.' + 'x'.repeat(40)); await page.click('.erhk-modal button:has-text("Simpan kunci")'); await page.click('.erhk-modal .erhk-x');
  await page.fill('#aiAktivitas', 'Mendampingi anak belajar malam'); let msg = null; lastDlg = null;
  await page.click('#erhkAiBtn'); await page.waitForTimeout(500); msg = lastDlg;
  assert(/DIKIRIM ke layanan Google Gemini/.test(msg) && /INISIAL/.test(msg) && !api.gemini); ok('sebelum mengirim ke AI muncul pemberitahuan privasi; menolak = tidak ada data terkirim');
  nextDlg = { accept: true }; await page.click('#erhkAiBtn'); await page.waitForFunction(() => window.__x === undefined && true); await page.waitForTimeout(800); assert.strictEqual(api.gemini, 1); ok('setuju = permintaan dikirim ke Gemini');
  lastDlg = null; await page.click('#erhkAiBtn'); await page.waitForTimeout(700); assert(lastDlg === null && api.gemini === 2); ok('pemberitahuan hanya sekali per sesi tab');

  console.log('Laporan harian: uraian eKinerja');
  await page.goto(BASE + 'harian.html'); await page.waitForSelector('#erhkUrBtn');
  await page.evaluate(() => { S.rows = [mkRow('2026-12-02', { keg: S.tpl.keg[2], rinc: 'Mendampingi peserta didik belajar malam. Memastikan semua anak mengerjakan tugas. Memeriksa kerapian kamar sebelum istirahat.' }),
    mkRow('2026-12-03', { keg: '', rinc: 'Kegiatan tanpa RHK terpilih.' }), mkRow('2026-12-04', { keg: S.tpl.keg[0], rinc: '   ' })]; render(); });
  await page.click('#erhkUrBtn'); await page.waitForSelector('.erhk-ur .ur-i');
  assert.strictEqual(await page.locator('.erhk-ur .ur-i').count(), 2); const t0 = await page.locator('.erhk-ur .ur-i').first().innerText();
  assert(/02\/12\/2026/.test(t0) && /RHK \d/.test(t0) && /Memeriksa kerapian kamar/.test(t0)); ok('hanya baris yang rinciannya terisi; tanggal dd/mm/yyyy, kode RHK, teks lengkap apa adanya');
  assert(/\(RHK belum dipilih\)/.test(await page.locator('.erhk-ur .ur-i').nth(1).innerText())); ok('baris tanpa RHK diberi tanda, tidak dikarang');
  await page.selectOption('#urLim', '100'.length ? '250' : '250'); await page.evaluate(() => { document.getElementById('urLim').innerHTML += '<option value="60">60</option>'; document.getElementById('urLim').value = '60'; document.getElementById('urLim').dispatchEvent(new Event('change')); });
  const t1 = await page.locator('.erhk-ur .ur-t').first().innerText(); assert(t1 === 'Mendampingi peserta didik belajar malam.' && /diringkas/.test(await page.locator('.erhk-ur .ur-h').first().innerText())); ok('batas karakter memotong per kalimat utuh dan diberi tanda "diringkas"');
  await page.evaluate(() => { document.getElementById('urLim').value = '0'; document.getElementById('urLim').dispatchEvent(new Event('change')); });
  await page.click('.erhk-modal button:has-text("Salin semua")'); await page.waitForSelector('.erhk-msg.ok'); const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert(/^02\/12\/2026 — RHK \d/.test(clip) && /\n\n03\/12\/2026 — \(RHK belum dipilih\)\nKegiatan tanpa RHK terpilih\.$/.test(clip)); ok('"Salin semua" menyalin semua uraian dengan format rapi');

  console.log('Halaman panduan & privasi');
  const pg = await (await ctx.request.get(BASE + 'panduan.html')).text(); assert(/Kode tidak masuk/.test(pg) && /RHK 6/.test(pg) && /Uraian eKinerja/.test(pg)); ok('panduan.html tersedia dan memuat bagian OTP, RHK 6, uraian eKinerja');
  const pv = await (await ctx.request.get(BASE + 'privasi.html')).text(); assert(/Google Gemini/.test(pv) && /inisial/.test(pv)); ok('privasi.html menyebut Gemini dan anjuran inisial');
  assert.deepStrictEqual(errs, [], errs.join(' | ')); ok('tidak ada galat JavaScript');
  await br.close(); web.close(); console.log(`\n${pass} pemeriksaan lulus`);
})().catch(e => { console.error('\nGAGAL:', e.message, (e.stack || '').split('\n').slice(1, 3).join(' / ')); process.exit(1); });
