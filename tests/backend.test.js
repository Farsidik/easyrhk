// Uji backend (Code.gs asli, layanan Google tiruan). Jalankan: node tests/backend.test.js
const assert = require('assert'), { make } = require('./harness'); let n = 0; const ok = m => { n++; console.log('  ✓', m); };
const NIK = '3301010101010001', PW = 'Passw0rdX1', ADM = '199001012020011001', U1 = '199505052022011002', U2 = '199606062022012003';
const code = h => { const m = h.mails[h.mails.length - 1]; return m && /Kode Anda: (\d{6})/.exec(m.body)[1]; };
function reg(h, nip, email, nik) { return h.call('register', { nip, nik: nik || NIK.slice(0, 15) + String(nip).slice(-1), email, password: PW }); }
function full(h, nip, email) { const r = reg(h, nip, email); assert(r.ok && r.data.emailSent, 'daftar gagal ' + JSON.stringify(r)); h.clearCache(); const v = h.call('verifyRegistration', { nip, otp: code(h) }); assert(v.ok, JSON.stringify(v)); const l = h.call('login', { nip, password: PW }); assert(l.ok, JSON.stringify(l)); return l.data.token; }
const fresh = (o = {}) => make(Object.assign({ props: { ADMIN_NIPS: ADM } }, o));

console.log('Akun & OTP (alur normal)');
{ const h = fresh(); const r = reg(h, U1, 'a@x.id');
  assert(r.ok && r.data.emailSent === true && /Spam/.test(r.data.message) && h.mails.length === 1 && h.mails[0].to === 'a@x.id'); ok('daftar mengirim email OTP dan memberi tahu cek Spam');
  assert(!JSON.stringify(r).match(/\d{6}/)); ok('kode OTP tidak pernah ada di jawaban API');
  const bad = h.call('verifyRegistration', { nip: U1, otp: '000000' }); assert(!bad.ok && bad.error === 'OTP_WRONG'); ok('kode salah ditolak');
  h.clearCache(); const v = h.call('verifyRegistration', { nip: U1, otp: code(h) }); assert(v.ok && v.data.status === 'active'); ok('kode benar mengaktifkan akun');
  const l = h.call('login', { nip: U1, password: PW }); assert(l.ok && l.data.token); const me = h.call('me', { token: l.data.token }); assert(me.ok && me.data.version === '1.4.0'); ok('login & "me" mengembalikan versi 1.4.0');
  assert(h.call('ping').data.version === '1.4.0'); ok('ping melaporkan versi'); }

console.log('Email gagal / kuota habis');
{ const h = fresh({ mailQuota: 0 }); const r = reg(h, U1, 'a@x.id');
  assert(r.ok && r.data.emailSent === false && r.data.code === 'EMAIL_QUOTA' && /Kuota/.test(r.data.message) && h.mails.length === 0); ok('kuota 0: pendaftaran tersimpan, pengguna diberi tahu jujur (bukan "server error")');
  h.setQuota(50); const rs = h.call('resendOtp', { nip: U1 });
  assert(rs.ok && h.mails.length === 1); ok('setelah kuota pulih, kirim ulang langsung berhasil (tidak terkena jeda 60 detik)');
  h.clearCache(); const v = h.call('verifyRegistration', { nip: U1, otp: code(h) }); assert(v.ok); ok('kode dari kirim ulang dapat diverifikasi'); }
{ const h = fresh(); h.setMailError('Service invoked too many times for one day: email.'); const r = reg(h, U1, 'a@x.id');
  assert(r.ok && r.data.emailSent === false && r.data.code === 'EMAIL_QUOTA'); ok('galat Google "too many times" dikenali sebagai kuota habis');
  h.setMailError('Invalid argument: to'); h.clearCache(); const rs = h.call('resendOtp', { nip: U1 });
  assert(!rs.ok && rs.error === 'EMAIL_FAIL' && /alamat email/.test(rs.message)); ok('kirim ulang yang gagal menampilkan galat EMAIL_FAIL yang jelas');
  h.setMailError(null); const rs2 = h.call('resendOtp', { nip: U1 }); assert(rs2.ok && h.mails.length === 1); ok('email gagal tidak menghabiskan jatah 5 permintaan per jam'); }
{ const h = fresh(); full(h, U1, 'a@x.id'); h.setQuota(0); const f = h.call('forgotStart', { nip: U1, email: 'a@x.id' });
  assert(!f.ok && f.error === 'EMAIL_QUOTA'); ok('lupa password saat kuota habis: pesan jelas, tidak diam-diam'); h.setQuota(10);
  const f2 = h.call('forgotStart', { nip: U2, email: 'zz@x.id' }); assert(f2.ok && h.mails.length === 1); ok('NIP tak dikenal tetap dijawab netral (tanpa membocorkan akun)'); }

console.log('Daftar NIP (allowlist)');
{ const h = fresh(); assert(reg(h, U1, 'a@x.id').ok); ok('tanpa sheet allowlist, semua NIP boleh daftar');
  h.api.buatDaftarNip(); assert(h.sheets.allowlist); assert(reg(h, U2, 'b@x.id').ok); ok('sheet allowlist kosong = pembatasan mati');
  h.sheets.allowlist.rows[1] = [U1]; h.sheets.allowlist.rows[2] = [' ' + ADM + ' '];
  const no = reg(h, U2, 'b@x.id'); assert(!no.ok && no.error === 'NIP_NOT_ALLOWED'); ok('NIP di luar daftar ditolak');
  h.clearCache(); const yes = reg(h, U1, 'a@x.id'); assert(yes.ok); const adm = reg(h, ADM, 'adm@x.id'); assert(adm.ok); ok('NIP dalam daftar (spasi diabaikan) boleh daftar'); }

console.log('Admin: aktivasi manual & statistik');
{ const h = fresh(); const adminTok = full(h, ADM, 'adm@x.id'); const tok1 = full(h, U1, 'a@x.id');
  h.setQuota(0); reg(h, U2, 'b@x.id'); h.setQuota(100);
  const list = h.call('adminListUsers', { token: adminTok }).data.users; const pend = list.find(u => u.status === 'pending_email'); assert(pend);
  assert(!h.call('adminActivate', { token: tok1, userId: pend.userId, reason: 'x y z' }).ok && h.call('adminActivate', { token: tok1, userId: pend.userId, reason: 'x y z' }).error === 'FORBIDDEN'); ok('non-admin tidak bisa aktivasi manual');
  const noWhy = h.call('adminActivate', { token: adminTok, userId: pend.userId }); assert(!noWhy.ok && noWhy.error === 'ADMIN'); ok('aktivasi manual wajib alasan');
  const act = h.call('adminActivate', { token: adminTok, userId: pend.userId, reason: 'email OTP tidak masuk' }); assert(act.ok); ok('admin dapat mengaktifkan akun yang menunggu email');
  assert(h.call('login', { nip: U2, password: PW }).ok); ok('akun yang diaktifkan manual bisa login');
  const again = h.call('adminActivate', { token: adminTok, userId: pend.userId, reason: 'lagi' }); assert(!again.ok); ok('akun yang sudah aktif tidak bisa "diaktifkan" lagi');
  const au = h.call('adminAudit', { token: adminTok }).data.audit; assert(au.some(a => a.action === 'admin_activate' && /email OTP tidak masuk/.test(a.detail))); ok('aktivasi manual tercatat di audit log');
  const st = h.call('adminStats', { token: adminTok }); assert(st.ok && st.data.version === '1.4.0' && st.data.emailQuota === 100 && st.data.byStatus.active === 3 && st.data.allowlistOn === false && st.data.lastBackup === ''); ok('statistik admin: versi, sisa kuota email, jumlah akun per status');
  assert(h.call('adminStats', { token: tok1 }).error === 'FORBIDDEN'); ok('statistik hanya untuk admin'); }

console.log('Cadangan & pemicu');
{ const h = fresh(); for (let i = 0; i < 10; i++) h.api.backupMingguan();
  const alive = h.files.filter(f => !f.trashed); assert(h.folders.length === 1 && h.folders[0].name === 'EasyRHK Cadangan' && alive.length === 8 && h.files.length === 10); ok('cadangan disimpan di folder "EasyRHK Cadangan", hanya 8 salinan terakhir yang dipertahankan');
  assert(h.props.LAST_BACKUP); ok('waktu cadangan terakhir tercatat');
  h.api.pasangPemicu(); h.api.pasangPemicu(); assert(h.triggers.length === 2 && h.triggers.map(t => t.fn).sort().join() === 'backupMingguan,cleanup'); ok('pemicu otomatis terpasang sekali (aman dijalankan berulang)');
  h.api.cekEmail(); assert(h.mails.length === 1 && h.mails[0].to === 'owner@example.com'); h.setQuota(0); h.api.cekEmail(); assert(h.mails.length === 1); ok('cekEmail: kirim tes ke pemilik, dan tidak mengirim bila kuota habis'); }

console.log('Keamanan dasar (tetap berlaku)');
{ const h = fresh(); const t1 = full(h, U1, 'a@x.id'), t2 = full(h, U2, 'b@x.id');
  const r = h.call('upsertReport', { token: t1, title: 'Laporan A', period: '2026-12', rhk: 'RHK 6', role: 'waliAsuh', driveFileId: 'abcdefghij12' }); assert(r.ok);
  assert(h.call('listReports', { token: t2 }).data.reports.length === 0); ok('pengguna lain tidak melihat laporan milik orang lain');
  assert(h.call('deleteReport', { token: t2, reportId: r.data.report.reportId }).error === 'NOT_FOUND'); ok('tidak bisa menghapus laporan orang lain');
  for (let i = 0; i < 5; i++) h.call('login', { nip: U1, password: 'salah123X' }); assert(h.call('login', { nip: U1, password: PW }).error === 'LOCKED'); ok('login dikunci setelah 5 kali salah');
  assert(!JSON.stringify(h.sheets.users.rows).includes(PW) && !JSON.stringify(h.sheets.users.rows).includes(NIK)); ok('password dan NIK tidak tersimpan mentah');
  const h2 = fresh({ props: { ADMIN_NIPS: ADM, GEMINI_KEY: ' AQ.abc \n def ' } }); const t = full(h2, U1, 'a@x.id'); const ai = h2.call('aiGenerate', { token: t, prompt: 'halo' }); assert(ai.ok && h2.fetches[0].o.headers['x-goog-api-key'] === 'AQ.abcdef'); ok('AI bersama: spasi pada kunci dibuang, kunci hanya dikirim ke Google'); }
console.log(`\n${n} pemeriksaan lulus`);
