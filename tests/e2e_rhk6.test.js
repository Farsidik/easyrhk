// Uji RHK 6 (Tugas tambahan): isi template, migrasi pengguna lama, petunjuk AI. Tanpa login (yang diuji isi template).
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert'); const { chromium } = require('playwright');
const FE = path.join(__dirname, '..', 'frontend'); let pass = 0; const ok = n => { pass++; console.log('  ✓', n); };
const web = http.createServer((q, r) => { const u = q.url.split('?')[0];
  if (u === '/config.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end("window.EASYRHK_CONFIG={API_URL:'',GOOGLE_CLIENT_ID:'',GOOGLE_API_KEY:''};"); }
  fs.readFile(path.join(FE, u === '/' ? 'index.html' : u), (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': u === '/' || u.endsWith('.html') ? 'text/html; charset=utf-8' : u.endsWith('.js') ? 'text/javascript' : 'text/css' }); r.end(d); }); }).listen(8091);
(async () => {
  const br = await chromium.launch(), page = await (await br.newContext()).newPage(), errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
  const open = async () => { await page.goto('http://localhost:8091/'); await page.waitForSelector('#erhkAuth'); await page.waitForTimeout(300); assert(await page.evaluate(() => typeof S !== 'undefined' && !!S.tpl)); };
  await open();
  const opts = await page.$$eval('#rhkSel option', o => o.map(x => x.textContent)); assert(opts.length === 7 && opts[6].startsWith('RHK 6. Tugas tambahan')); ok('pilihan RHK 1–6 (RHK 6 = Tugas tambahan)');
  const d = await page.evaluate(() => ({ g: S.tpl.rhk.map(x => x.kode), nar: Object.values(S.tpl.nar).every(v => v.some(x => x.l === 'RHK 6')), it: S.tpl.rhk[5].items.length, pg: PANDUAN.filter(r => r[1] === 'RHK 6').length }));
  assert.deepStrictEqual(d.g.length, 6); assert(d.nar && d.it === 5 && d.pg === 1); ok('8 bagian narasi, 5 pilihan kegiatan, 1 baris panduan untuk RHK 6');
  const res = {}; for (const sh of ['pagi', 'siang', 'malam']) { await page.evaluate(s => { setShift(s); S.rhk = ''; applyRhk('RHK 6'); }, sh); res[sh] = await page.evaluate(() => ({ j: S.judul, row: S.rows[0].keg })); }
  assert(res.pagi.j.startsWith('LAPORAN TUGAS TAMBAHAN') && JSON.stringify(res.pagi) === JSON.stringify(res.malam) && res.pagi.row.startsWith('RHK 6.')); ok('isi RHK 6 sama untuk semua shift; baris lampiran otomatis RHK 6');
  await page.evaluate(() => { setShift('pagi'); S.rhk = ''; applyRhk('RHK 4'); }); assert(/KESEHATAN/.test(await page.evaluate(() => S.judul))); ok('RHK 1–5 tetap memakai narasi per-shift');
  const cap = () => page.evaluate(() => { let got = null; const oo = window.open; window.open = () => null; document.getElementById('aiAktivitas').value = 'Mengikuti rapat'; const ex = document.execCommand; document.execCommand = c => { if (c === 'copy' && document.activeElement.tagName === 'TEXTAREA') got = got || document.activeElement.value; return true; }; buatPromptAI(); document.execCommand = ex; window.open = oo; return got; });
  await page.evaluate(() => { S.rhk = 'RHK 6'; }); const p6 = await cap(); assert(p6.includes('dasar penugasan') && p6.includes('Jangan mengarang nomor surat') && !p6.includes('jangan mencampurkan tugas jabatan lain')); ok('prompt RHK 6 memakai petunjuk khusus');
  await page.evaluate(() => { S.rhk = 'RHK 4'; }); const p4 = await cap(); assert(p4.includes('jangan mencampurkan tugas jabatan lain')); ok('prompt RHK 4 tidak berubah');
  await page.evaluate(() => { const t = S.tpl; S.roleTpls.waliAsuh = t; t.keg = t.keg.slice(0, 5); t.rhk = t.rhk.slice(0, 5); Object.keys(t.nar).forEach(k => t.nar[k] = t.nar[k].filter(x => x.l !== 'RHK 6')); t.rhk[0].items[0].teks = 'TEKS SAYA'; delete S.rhk6; S.judul = 'JUDUL SAYA'; save(); });
  await open(); const m = await page.evaluate(() => ({ n: S.tpl.rhk.length, mine: S.tpl.rhk[0].items[0].teks, j: S.judul, f: S.rhk6 })); assert.deepStrictEqual(m, { n: 6, mine: 'TEKS SAYA', j: 'JUDUL SAYA', f: 1 }); ok('pengguna lama: RHK 6 ditambahkan, ubahan sendiri tidak hilang');
  await page.evaluate(() => { const t = S.tpl; S.roleTpls.waliAsuh = t; t.keg = t.keg.slice(0, 5); t.rhk = t.rhk.slice(0, 5); save(); }); await open(); assert.strictEqual(await page.evaluate(() => S.tpl.rhk.length), 5); ok('RHK 6 yang sengaja dihapus tidak muncul lagi');
  await page.evaluate(() => { localStorage.clear(); }); await open(); await page.evaluate(() => switchRole('waliAsrama'));
  const as = await page.$$eval('#rhkSel option', o => o.map(x => x.textContent)); assert(as.length === 8 && as[7].startsWith('RHK 6. Koordinasi dengan koordinator asrama')); ok('template Wali Asrama tidak berubah (RHK 6 miliknya tetap Koordinasi)');
  assert.deepStrictEqual(errs, [], errs.join('|')); ok('tidak ada galat JavaScript'); await br.close(); web.close(); console.log(`\n${pass} pemeriksaan lulus`);
})().catch(e => { console.error('\nGAGAL:', e.message); process.exit(1); });
