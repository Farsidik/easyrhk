/* EasyRHK — lapisan akun + Google Drive personal di atas template v17.
 * Tidak mengubah susunan laporan v17. Menambah: login/daftar/OTP, simpan laporan ke Drive milik pengguna,
 * daftar laporan, folder per template, panel admin. Semua teks dari server ditampilkan sebagai teks (bukan HTML). */
(function () {
  'use strict';
  var APP_VERSION = '1.4.0';
  var CFG = window.EASYRHK_CONFIG || {};
  var KIND = window.EASYRHK_KIND === 'harian' ? 'harian' : 'rhk';   // halaman ini: laporan RHK (index.html) atau laporan harian (harian.html)
  var SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var DRIVE = 'https://www.googleapis.com/drive/v3', UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  var E = { session: null, settings: {}, tokenClient: null, gtoken: null, gexp: 0, driveOn: false, local: false,
            kind: KIND, busy: false, dirty: false, timer: null, imgMap: {}, imgCache: {}, dests: [], destFoto: {} };
  window.EasyRHK = E;

  /* ---------- util ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') el.className = attrs[k]; else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k]);
    });
    (function add(list) { list.forEach(function (c) { if (c == null || c === false) return; if (Array.isArray(c)) return add(c); el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }); })([].slice.call(arguments, 2));
    return el;
  }
  function $e(id) { return document.getElementById(id); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fmtDate(s) { try { var d = new Date(s); return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return s; } }
  function status(txt, cls) { var s = $e('erhkSt'); if (s) { s.textContent = txt; s.className = cls || ''; } }
  function say(m) { if (typeof toast === 'function') toast(m, 4000); }

  /* ---------- API backend (Apps Script) ---------- */
  function api(action, payload) {
    var body = Object.assign({ action: action }, payload || {});
    if (E.session && !('token' in body)) body.token = E.session.token;
    return fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .catch(function () { throw { code: 'NET', message: 'Tidak dapat menghubungi server. Periksa internet atau alamat API_URL.' }; })
      .then(function (j) {
        if (j.ok) return j.data;
        if (j.error === 'AUTH' && E.session) { E.session = null; lsDel('easyrhk_session'); say('Sesi berakhir. Silakan login lagi.'); setTimeout(function () { location.reload(); }, 1200); }
        throw { code: j.error, message: j.message };
      });
  }

  /* ---------- Google Drive (izin drive.file, langsung dari browser) ---------- */
  function loadGis() {
    return new Promise(function (res, rej) {
      if (window.google && google.accounts && google.accounts.oauth2) return res();
      var s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = function () { res(); }; s.onerror = function () { rej({ message: 'Gagal memuat layanan Google. Periksa internet.' }); };
      document.head.appendChild(s);
    });
  }
  function getToken(interactive) {
    if (E.gtoken && Date.now() < E.gexp - 60000) return Promise.resolve(E.gtoken);
    if (!CFG.GOOGLE_CLIENT_ID) return Promise.reject({ message: 'GOOGLE_CLIENT_ID belum diisi di config.js.' });
    return loadGis().then(function () {
      return new Promise(function (res, rej) {
        if (!E.tokenClient) {
          E.tokenClient = google.accounts.oauth2.initTokenClient({ client_id: CFG.GOOGLE_CLIENT_ID, scope: SCOPE, callback: function () {} });
        }
        E.tokenClient.callback = function (r) {
          if (r.error || !r.access_token) return rej({ message: 'Izin Google Drive belum diberikan.' });
          E.gtoken = r.access_token; E.gexp = Date.now() + (Number(r.expires_in) || 3600) * 1000;
          E.driveOn = true; lsSet(uk('drive'), '1'); renderBar(); res(E.gtoken);
        };
        E.tokenClient.error_callback = function () { rej({ message: 'Jendela izin Google ditutup atau diblokir.' }); };
        E.tokenClient.requestAccessToken({ prompt: interactive ? '' : 'none' });
      });
    });
  }
  function uk(n) { return 'easyrhk_' + n + '_' + (E.session ? E.session.user.userId : 'x'); }
  function driveFetch(url, opts, retried) {
    return getToken(false).then(function (t) {
      opts = opts || {}; opts.headers = Object.assign({}, opts.headers, { Authorization: 'Bearer ' + t });
      return fetch(url, opts);
    }).then(function (r) {
      if (r.status === 401 && !retried) { E.gtoken = null; return driveFetch(url, opts, true); }
      if (!r.ok) { var e = new Error('Drive ' + r.status); e.status = r.status; throw e; }
      return r;
    });
  }
  function qEsc(s) { return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
  function folderOk(id) {
    return driveFetch(DRIVE + '/files/' + encodeURIComponent(id) + '?fields=id,trashed,mimeType').then(function (r) { return r.json(); })
      .then(function (f) { return !f.trashed && f.mimeType === 'application/vnd.google-apps.folder'; }, function () { return false; });
  }
  function folderInfo(id) {
    return driveFetch(DRIVE + '/files/' + encodeURIComponent(id) + '?fields=id,name,trashed,mimeType').then(function (r) { return r.json(); })
      .then(function (f) { return (!f.trashed && f.mimeType === 'application/vnd.google-apps.folder') ? f : null; }, function () { return null; });
  }
  function makeFolder(name, parent) {
    var q = "mimeType='application/vnd.google-apps.folder' and trashed=false and name='" + qEsc(name) + "'" + (parent ? " and '" + qEsc(parent) + "' in parents" : '');
    return driveFetch(DRIVE + '/files?fields=files(id,name)&q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (j) {
      if (j.files && j.files.length) return j.files[0].id;
      var meta = { name: name, mimeType: 'application/vnd.google-apps.folder' }; if (parent) meta.parents = [parent];
      return driveFetch(DRIVE + '/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) })
        .then(function (r) { return r.json(); }).then(function (f) { return f.id; });
    });
  }
  var TPL_NAME = { waliAsuh: 'Laporan Wali Asuh', waliAsrama: 'Laporan Wali Asrama', harian: 'Laporan Harian' };
  /** Kunci folder jenis laporan yang sedang dibuka. */
  function fkey() { return KIND === 'harian' ? 'harian' : (S.role === 'waliAsrama' ? 'waliAsrama' : 'waliAsuh'); }
  /** Simpan salinan lokal di browser (laporan RHK memakai localStorage; laporan harian sudah disimpan halaman sendiri di IndexedDB). */
  function cacheState() { if (KIND === 'rhk') { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} } }
  /** Tanggal acuan & judul berkas. */
  /** Pastikan folder ada (pulihkan otomatis bila terhapus/dipindah ke sampah). Mengembalikan {root, foto, tpl}. */
  function ensureFolders(role, destId) {
    var f = (E.settings.folders = E.settings.folders || {}), changed = false;
    function ensure(key, name, parentKey) {
      return Promise.resolve(f[key] && f[key].id ? folderOk(f[key].id) : false).then(function (ok) {
        if (ok) return f[key].id;
        return makeFolder(name, parentKey ? f[parentKey].id : null).then(function (id) { f[key] = { id: id, name: name }; changed = true; return id; });
      });
    }
    return ensure('root', 'EasyRHK').then(function () { return ensure('foto', 'Foto', 'root'); })
      .then(function () { return ensure(role, TPL_NAME[role] || role, 'root'); })
      .then(function () { return changed ? api('saveSettings', { settings: { folders: f } }).then(function (r) { E.settings = r.settings; }) : null; })
      .then(function () {
        var base = { root: f.root.id, foto: f.foto.id, tpl: f[role].id };
        if (!destId) return base;
        return folderOk(destId).then(function (ok) {
          if (!ok) { status('Folder tujuan tidak bisa diakses — memakai folder otomatis', 'warn'); return base; }
          var cached = E.destFoto[destId];
          return (cached ? folderOk(cached) : Promise.resolve(false)).then(function (cok) {
            if (cok) return { root: base.root, foto: cached, tpl: destId };
            return makeFolder('Foto', destId).then(function (fid) { E.destFoto[destId] = fid; return { root: base.root, foto: fid, tpl: destId }; });
          });
        });
      });
  }
  function multipart(opts) {
    var b = 'erhk' + Date.now() + Math.random().toString(36).slice(2), meta = opts.id ? { name: opts.name } : { name: opts.name, parents: [opts.parent] };
    var blob = new Blob(['--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n--' + b + '\r\nContent-Type: ' + opts.mime + '\r\n\r\n', opts.body, '\r\n--' + b + '--']);
    return driveFetch(UPLOAD + '/files' + (opts.id ? '/' + encodeURIComponent(opts.id) : '') + '?uploadType=multipart&fields=id', { method: opts.id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: blob })
      .then(function (r) { return r.json(); }).then(function (j) { return j.id; });
  }
  function blobToDataUrl(blob) { return new Promise(function (res, rej) { var fr = new FileReader(); fr.onload = function () { res(fr.result); }; fr.onerror = rej; fr.readAsDataURL(blob); }); }

  /* ---------- gambar: Base64 (v17) <-> berkas Drive ---------- */
  function hashStr(s) { var a = 2166136261, b = 5381; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = ((b << 5) + b + c) | 0; } return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length.toString(36); }
  function walk(o, fn) {
    if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) { if (typeof o[i] === 'string') { var r = fn(o[i]); if (r !== undefined) o[i] = r; } else if (o[i] && typeof o[i] === 'object') walk(o[i], fn); } }
    else if (o && typeof o === 'object') { Object.keys(o).forEach(function (k) { var v = o[k]; if (typeof v === 'string') { var r = fn(v); if (r !== undefined) o[k] = r; } else if (v && typeof v === 'object') walk(v, fn); }); }
  }
  function collect(o, pred) { var out = []; walk(o, function (v) { if (pred(v)) out.push(v); }); return out; }
  var IS_IMG = function (v) { return v.indexOf('data:image/') === 0; }, IS_REF = function (v) { return v.indexOf('drive:') === 0; };

  function externalize(state, folderId) {
    var clone = JSON.parse(JSON.stringify(state)), imgs = Array.from(new Set(collect(clone, IS_IMG))), map = {};
    var chain = Promise.resolve();
    imgs.forEach(function (d) {
      chain = chain.then(function () {
        var k = hashStr(d);
        if (E.imgMap[k]) { map[d] = 'drive:' + E.imgMap[k]; return; }
        return fetch(d).then(function (r) { return r.blob(); }).then(function (blob) {
          var ext = blob.type === 'image/png' ? 'png' : 'jpg';
          return multipart({ name: 'img_' + k + '.' + ext, parent: folderId, mime: blob.type || 'image/jpeg', body: blob });
        }).then(function (id) { E.imgMap[k] = id; E.imgCache[id] = d; lsSet(uk('imgmap'), JSON.stringify(E.imgMap)); map[d] = 'drive:' + id; });
      });
    });
    return chain.then(function () { walk(clone, function (v) { if (IS_IMG(v)) return map[v]; }); return clone; });
  }
  function hydrate(state) {
    var refs = Array.from(new Set(collect(state, IS_REF))), data = {}, missing = 0, i = 0;
    function worker() {
      if (i >= refs.length) return Promise.resolve();
      var ref = refs[i++], id = ref.slice(6);
      if (E.imgCache[id]) { data[ref] = E.imgCache[id]; return worker(); }
      return driveFetch(DRIVE + '/files/' + encodeURIComponent(id) + '?alt=media').then(function (r) { return r.blob(); }).then(blobToDataUrl)
        .then(function (d) { E.imgCache[id] = d; data[ref] = d; }, function () { missing++; data[ref] = ''; }).then(worker);
    }
    return Promise.all([worker(), worker(), worker()]).then(function () { walk(state, function (v) { if (IS_REF(v)) return data[v]; }); return missing; });
  }

  /* ---------- sinkronisasi laporan ---------- */
  function periodOf() {
    if (KIND === 'harian') return /^\d{4}-\d{2}$/.test(S.bulan || '') ? S.bulan : new Date().toISOString().slice(0, 7);
    var d = (S.rows || []).map(function (r) { return r.date; }).filter(Boolean).sort()[0] || (typeof todayS !== 'undefined' ? todayS : new Date().toISOString().slice(0, 10));
    return d.slice(0, 7);
  }
  function titleOf(period) {
    var p = period.split('-'), nm = (typeof BLN !== 'undefined' ? BLN[Number(p[1]) - 1] : p[1]) + ' ' + p[0];
    if (KIND === 'harian') return 'Laporan Harian — ' + (typeof BLN !== 'undefined' ? BLN[Number(p[1]) - 1] : p[1]) + ' ' + p[0];
    return (S.rhk || 'Laporan') + ' — ' + (S.role === 'waliAsrama' ? 'Wali Asrama' : 'Wali Asuh') + ' — ' + nm;
  }
  function onSave() { if (E.local || !E.session) return; if (!E.driveOn) { status('Tersimpan di browser · Drive belum terhubung', 'warn'); return; } E.dirty = true; clearTimeout(E.timer); E.timer = setTimeout(syncNow, 4000); status('Menunggu sinkron…', ''); }
  function syncNow() {
    if (E.local || !E.session) return Promise.resolve();
    if (E.busy) { E.dirty = true; return Promise.resolve(); }
    clearTimeout(E.timer); E.busy = true; E.dirty = false; status('Menyimpan ke Drive…', '');
    var role = fkey(), period = periodOf(), erhk = (S.erhk = S.erhk || {});
    return getToken(false).then(function () { return ensureFolders(role, erhk.dest); })
      .then(function (fo) { return moveIfNeeded(erhk, fo.tpl).then(function () { return fo; }); })
      .then(function (fo) {
        return externalize(S, fo.foto).then(function (clone) {
          var title = erhk.title || titleOf(period); clone.erhk = { reportId: erhk.reportId || '', title: title };
          var body = JSON.stringify({ app: 'EasyRHK', v: 1, kind: KIND, state: clone });
          return multipart({ id: erhk.fileId || null, name: title.replace(/[\\/:*?"<>|]/g, '-') + '.json', parent: fo.tpl, mime: 'application/json', body: body })
            .catch(function (e) { if (e.status === 404 && erhk.fileId) { erhk.fileId = null; return multipart({ name: title.replace(/[\\/:*?"<>|]/g, '-') + '.json', parent: fo.tpl, mime: 'application/json', body: body }); } throw e; })
            .then(function (fileId) {
              erhk.fileId = fileId; erhk.parentId = fo.tpl;
              var pay = { title: title, period: period, rhk: KIND === 'harian' ? 'HARIAN' : (S.rhk || ''), role: role === 'waliAsrama' ? 'waliAsrama' : 'waliAsuh', driveFileId: fileId, reportId: erhk.reportId || undefined };
              return api('upsertReport', pay).catch(function (e) { if (e.code === 'NOT_FOUND') { delete pay.reportId; return api('upsertReport', pay); } throw e; });
            });
        });
      })
      .then(function (r) { erhk.reportId = r.report.reportId; erhk.title = r.report.title; cacheState(); status('Tersimpan di Drive ✓ ' + new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }), 'ok'); })
      .catch(function (e) {
        if (e && e.message && /Izin|diblokir|GOOGLE_CLIENT/.test(e.message)) { E.driveOn = false; renderBar(); status('Perlu hubungkan Drive (klik tombol)', 'warn'); }
        else status('Gagal sinkron: ' + ((e && e.message) || 'kesalahan') + ' — data aman di browser', 'err');
      })
      .then(function () { E.busy = false; if (E.dirty) { clearTimeout(E.timer); E.timer = setTimeout(syncNow, 1500); } });
  }
  /* bila folder tujuan laporan diganti, pindahkan berkas yang sudah ada; bila gagal, buat salinan baru di folder tujuan */
  function moveIfNeeded(erhk, target) {
    if (!erhk.fileId || erhk.parentId === target) return Promise.resolve();
    return driveFetch(DRIVE + '/files/' + encodeURIComponent(erhk.fileId) + '?fields=parents').then(function (r) { return r.json(); }).then(function (m) {
      var cur = (m.parents || [])[0];
      if (cur === target) { erhk.parentId = target; return; }
      return driveFetch(DRIVE + '/files/' + encodeURIComponent(erhk.fileId) + '?addParents=' + encodeURIComponent(target) + (cur ? '&removeParents=' + encodeURIComponent(cur) : '') + '&fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        .then(function () { erhk.parentId = target; });
    }).catch(function () { erhk.fileId = null; erhk.parentId = null; });
  }
  function connectDrive() { return getToken(true).then(function () { status('Drive terhubung ✓', 'ok'); return syncNow(); }, function (e) { alert(e.message); }); }

  /* ---------- UI dasar ---------- */
  function modal(content, wide) {
    var m = h('div', { class: 'erhk-modal', onclick: function (ev) { if (ev.target === m) m.remove(); } }, h('div', { class: 'erhk-card' + (wide ? ' wide' : '') }, content));
    document.body.appendChild(m); return m;
  }
  function msgBox() { return h('div', { class: 'erhk-msg' }); }
  function showMsg(box, text, ok) { box.className = 'erhk-msg ' + (ok ? 'ok' : 'err'); box.textContent = text; }
  function field(label, type, id, ph, extra) { return [h('label', { for: id }, label), h('input', Object.assign({ id: id, type: type, placeholder: ph || '', autocomplete: type === 'password' ? 'current-password' : 'off' }, extra || {}))]; }
  function val(id) { return $e(id).value; }
  function btn(txt, cls, fn) { var b = h('button', { class: cls || '', type: 'button' }, txt); b.addEventListener('click', function () { b.disabled = true; Promise.resolve().then(fn).catch(function (e) { try { console.error("EasyRHK tombol:", e && (e.stack || e.message || e)); } catch (x) {} }).then(function () { b.disabled = false; }); }); return b; }

  /* ---------- logo & merek ---------- */
  var LOGO_INNER = "<defs><linearGradient id=\"g1@@\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#1d3f9e\"/><stop offset=\"1\" stop-color=\"#0891b2\"/></linearGradient><linearGradient id=\"g2@@\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#fb923c\"/><stop offset=\"1\" stop-color=\"#ea580c\"/></linearGradient><clipPath id=\"cp@@\"><rect width=\"120\" height=\"120\" rx=\"28\"/></clipPath><filter id=\"sh@@\" x=\"-20%\" y=\"-20%\" width=\"140%\" height=\"150%\"><feDropShadow dx=\"0\" dy=\"3\" stdDeviation=\"3\" flood-color=\"#0b1f4d\" flood-opacity=\".28\"/></filter></defs><rect width=\"120\" height=\"120\" rx=\"28\" fill=\"url(#g1@@)\"/><g clip-path=\"url(#cp@@)\"><circle cx=\"104\" cy=\"14\" r=\"34\" fill=\"#fff\" opacity=\".07\"/><circle cx=\"10\" cy=\"112\" r=\"30\" fill=\"#fff\" opacity=\".06\"/></g><!-- lembar laporan dengan sudut terlipat --><g filter=\"url(#sh@@)\"><path d=\"M30 20h37l23 23v53a6 6 0 0 1-6 6H30a6 6 0 0 1-6-6V26a6 6 0 0 1 6-6z\" fill=\"#fff\"/></g><path d=\"M67 20l23 23H73a6 6 0 0 1-6-6z\" fill=\"#bfdbfe\"/><!-- hati = pendampingan / kepedulian --><path d=\"M46 52.5c-5-3.6-9.5-7-9.5-11.2a5.4 5.4 0 0 1 9.5-3.5 5.4 5.4 0 0 1 9.5 3.5c0 4.2-4.5 7.6-9.5 11.2z\" fill=\"#0891b2\"/><!-- baris laporan --><rect x=\"33\" y=\"62\" width=\"40\" height=\"5\" rx=\"2.5\" fill=\"#c7d2e4\"/><rect x=\"33\" y=\"73\" width=\"30\" height=\"5\" rx=\"2.5\" fill=\"#dbe3f1\"/><rect x=\"33\" y=\"84\" width=\"22\" height=\"5\" rx=\"2.5\" fill=\"#dbe3f1\"/><!-- lencana centang = laporan selesai --><g filter=\"url(#sh@@)\"><circle cx=\"85\" cy=\"86\" r=\"19\" fill=\"url(#g2@@)\"/></g><circle cx=\"85\" cy=\"86\" r=\"19\" fill=\"none\" stroke=\"#fff\" stroke-width=\"3.5\"/><path d=\"M76 86.500l6.500 6.500L95 79.5\" fill=\"none\" stroke=\"#fff\" stroke-width=\"6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>";
  function logoSvg(px, pf) { return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="' + px + '" height="' + px + '" aria-hidden="true">' + LOGO_INNER.replace(/@@/g, pf) + '</svg>'; }
  function logo(px, pf) { var sp = document.createElement('span'); sp.style.display = 'inline-flex'; sp.style.flex = 'none'; sp.innerHTML = logoSvg(px, pf); return sp; }
  function setFavicon() {
    var l = document.querySelector('link[rel="icon"]') || document.head.appendChild(h('link', { rel: 'icon' }));
    l.setAttribute('type', 'image/svg+xml'); l.setAttribute('href', 'data:image/svg+xml,' + encodeURIComponent(logoSvg(64, 'fv').replace('aria-hidden="true"', '')));
  }
  function feat(ic, t, d) { return h('li', {}, h('span', { class: 'ic' }, ic), h('div', {}, h('b', {}, t), h('small', {}, d))); }
  function heroPanel() {
    return h('div', { class: 'erhk-hero' },
      h('div', { class: 'erhk-brand' }, logo(54, 'hb'), h('div', {}, h('b', {}, 'Easy', h('span', {}, 'RHK')), h('small', {}, 'Laporan pendampingan, lebih mudah.'))),
      h('div', { class: 'erhk-hl' }, h('h1', {}, 'Laporan RHK dan Laporan Harian selesai lebih cepat dan lebih rapi.'),
        h('p', {}, 'Dirancang untuk Wali Asuh dan Wali Asrama: pilih jenis laporan, sesuaikan kegiatan, tambahkan foto, lalu simpan sebagai PDF atau Word.')),
      h('ul', { class: 'erhk-ft' },
        feat('📝', 'Isi cepat', 'Narasi tiap RHK dan shift sudah disiapkan. Anda tinggal menyesuaikan.'),
        feat('☁️', 'Tersimpan di Drive Anda', 'Laporan dan foto masuk ke folder Google Drive milik Anda sendiri.'),
        feat('📄', 'PDF dan Word yang rapi', 'Foto potret dan lanskap tertata, bisa langsung dikirim ke folder pilihan.')),
      h('div', { class: 'erhk-c1' }), h('div', { class: 'erhk-c2' }),
      h('small', { class: 'erhk-cr' }, 'Template dibuat oleh IG: @Farsidik'));
  }
  var TITLES = { login: ['Selamat datang kembali', 'Masuk dengan NIP dan password Anda.'], register: ['Buat akun baru', 'Cukup sekali. Setelah itu langsung bisa membuat laporan.'],
    forgot: ['Atur ulang password', 'Kode reset dikirim ke email yang terdaftar.'], otp: ['Verifikasi email', 'Masukkan 6 digit kode yang dikirim ke email Anda.'], resetotp: ['Password baru', 'Masukkan kode dari email dan password baru Anda.'] };

  /* ---------- layar masuk / daftar ---------- */
  /** Baris kecil: versi aplikasi + tautan panduan dan privasi (berkas ada di folder yang sama dengan halaman). */
  function footLinks() {
    return h('p', { class: 's erhk-foot' }, 'EasyRHK v' + APP_VERSION + ' · ', h('a', { href: 'panduan.html', target: '_blank', rel: 'noopener' }, 'Panduan'), ' · ', h('a', { href: 'privasi.html', target: '_blank', rel: 'noopener' }, 'Privasi'));
  }
  function authScreen() {
    var box = $e('erhkAuth'); if (box) box.remove();
    var card = h('div', { class: 'erhk-card' }), wrap = h('div', { id: 'erhkAuth' }, heroPanel(), h('div', { class: 'erhk-formwrap' }, card));
    document.body.appendChild(wrap);
    var tab = 'login', pendingNip = '';
    function draw(msg, ok) {
      card.innerHTML = '';
      var ti = TITLES[tab] || TITLES.login;
      card.appendChild(h('div', { class: 'erhk-chead' }, logo(40, 'cd'), h('div', {}, h('h2', {}, CFG.API_URL ? ti[0] : 'EasyRHK'), h('p', { class: 's' }, CFG.API_URL ? ti[1] : 'Laporan RHK Wali Asuh / Wali Asrama.'))));
      if (!CFG.API_URL) {
        card.appendChild(h('div', { class: 'erhk-msg err' }, 'Aplikasi belum dikonfigurasi (API_URL kosong di config.js). Ikuti PANDUAN_PEMASANGAN.md, atau gunakan mode lokal di bawah.'));
        card.appendChild(h('div', { class: 'row' }, btn('Lanjut tanpa akun (mode lokal, seperti v17)', 'g', function () { E.local = true; wrap.remove(); renderBar(); status('Mode lokal — tidak ada sinkron', 'warn'); })));
        return;
      }
      if (tab !== 'otp' && tab !== 'resetotp') card.appendChild(h('div', { class: 'erhk-tabs' },
        ['login:Masuk', 'register:Daftar', 'forgot:Lupa password'].map(function (x) { var p = x.split(':'); return h('button', { type: 'button', class: tab === p[0] ? 'on' : '', onclick: function () { tab = p[0]; draw(); } }, p[1]); })));
      var m = msgBox(); var ctl = [];
      if (tab === 'login') {
        ctl = [].concat(field('NIP', 'text', 'a_nip', '18 digit', { inputmode: 'numeric', maxlength: 30 }), field('Password', 'password', 'a_pw', ''),
          [h('div', { class: 'row' }, btn('Masuk', '', function () {
            return api('login', { nip: val('a_nip').trim(), password: val('a_pw'), token: undefined }).then(function (d) { startSession(d); }, function (e) {
              if (e.code === 'PENDING_EMAIL') { pendingNip = val('a_nip').trim(); tab = 'otp'; draw('Email belum diverifikasi. Masukkan kode OTP, atau klik "Kirim ulang kode".', false); } else showMsg(m, e.message, false); });
          }))]);
      } else if (tab === 'register') {
        ctl = [].concat(field('NIP (18 digit)', 'text', 'a_nip', '', { inputmode: 'numeric', maxlength: 18 }), field('NIK (16 digit)', 'text', 'a_nik', '', { inputmode: 'numeric', maxlength: 16 }),
          field('Email aktif', 'email', 'a_em', 'nama@gmail.com'), field('Password (min. 8, huruf + angka)', 'password', 'a_pw', ''), field('Ulangi password', 'password', 'a_pw2', ''),
          [h('p', { class: 's' }, 'NIK hanya dipakai untuk memastikan akun unik; yang tersimpan hanya sidik digital dan 4 digit terakhir.'),
           h('div', { class: 'row' }, btn('Daftar & kirim kode OTP', '', function () {
            if (val('a_pw') !== val('a_pw2')) return showMsg(m, 'Ulangi password tidak sama.', false);
            return api('register', { nip: val('a_nip').trim(), nik: val('a_nik').trim(), email: val('a_em').trim(), password: val('a_pw'), token: undefined })
              .then(function (d) {
                pendingNip = val('a_nip').trim(); tab = 'otp';
                if (d.emailSent === false) draw(d.message + ' Pendaftaran Anda sudah tersimpan: klik "Kirim ulang kode" nanti, atau minta admin mengaktifkan akun.', false);
                else draw(d.message, true);
              }, function (e) { showMsg(m, e.message, false); });
          }))]);
      } else if (tab === 'otp') {
        ctl = [].concat([h('h3', {}, 'Verifikasi email'), h('p', { class: 's' }, 'Email belum masuk? Periksa folder Spam/Promosi, tunggu 1 menit, lalu klik "Kirim ulang kode". Jika tetap gagal, hubungi admin untuk aktivasi manual.')], field('Kode OTP (6 digit) dari email', 'text', 'a_otp', '', { inputmode: 'numeric', maxlength: 6 }),
          [h('div', { class: 'row' }, btn('Verifikasi', '', function () {
            return api('verifyRegistration', { nip: pendingNip, otp: val('a_otp').trim(), token: undefined }).then(function (d) { tab = 'login'; draw(d.message, true); }, function (e) { showMsg(m, e.message, false); });
          }), btn('Kirim ulang kode', 'g', function () { return api('resendOtp', { nip: pendingNip, token: undefined }).then(function (d) { showMsg(m, d.message, true); }, function (e) { showMsg(m, e.message, false); }); }),
          btn('Kembali', 'g', function () { tab = 'login'; draw(); }))]);
      } else if (tab === 'forgot') {
        ctl = [].concat(field('NIP', 'text', 'a_nip', '', { inputmode: 'numeric', maxlength: 18 }), field('Email terdaftar', 'email', 'a_em', ''),
          [h('div', { class: 'row' }, btn('Kirim kode reset', '', function () {
            return api('forgotStart', { nip: val('a_nip').trim(), email: val('a_em').trim(), token: undefined }).then(function (d) { pendingNip = val('a_nip').trim(); tab = 'resetotp'; draw(d.message, true); }, function (e) { showMsg(m, e.message, false); });
          }))]);
      } else if (tab === 'resetotp') {
        ctl = [].concat([h('h3', {}, 'Atur password baru')], field('Kode OTP dari email', 'text', 'a_otp', '', { inputmode: 'numeric', maxlength: 6 }), field('Password baru (min. 8, huruf + angka)', 'password', 'a_pw', ''),
          [h('div', { class: 'row' }, btn('Simpan password baru', '', function () {
            return api('forgotReset', { nip: pendingNip, otp: val('a_otp').trim(), newPassword: val('a_pw'), token: undefined }).then(function (d) { tab = 'login'; draw(d.message, true); }, function (e) { showMsg(m, e.message, false); });
          }), btn('Kembali', 'g', function () { tab = 'login'; draw(); }))]);
      }
      ctl.forEach(function (c) { card.appendChild(c); }); card.appendChild(m);
      card.appendChild(footLinks());
      if (msg) showMsg(m, msg, ok);
      var first = card.querySelector('input'); if (first) first.focus();
    }
    draw();
  }

  function startSession(d) {
    E.session = { token: d.token, user: d.user }; E.settings = d.settings || {};
    lsSet('easyrhk_session', JSON.stringify(E.session));
    var a = $e('erhkAuth'); if (a) a.remove();
    afterLogin(true);
  }

  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }
  /** Muat laporan milik akun ini ke halaman (RHK: localStorage, Harian: IndexedDB). */
  function loadOwn(uid) {
    if (KIND === 'harian') {
      KEY = 'rhk_harian_u_' + uid;
      return Promise.resolve().then(function () { return idbGet(KEY); }).then(function (own) {
        if (own) return;
        return idbGet('rhk_harian_v1').then(function (old) {
          if (old && confirm('Ditemukan data laporan harian lama di browser ini. Impor ke akun Anda sekarang?\n(Pilih Batal untuk memulai laporan kosong.)')) return idbSet(KEY, old);
        });
      }).catch(function () {}).then(function () { return load(); }).then(function () { render(); initBar(); });
    }
    var userKey = 'rhk_template_u_' + uid, legacy = lsGet('rhk_template_v1');
    if (!lsGet(userKey) && legacy && confirm('Ditemukan data template v17 lama di browser ini. Impor ke akun Anda sekarang?\n(Pilih Batal untuk memulai laporan kosong.)')) lsSet(userKey, legacy);
    KEY = userKey; load(); initRhkSel(); render(); $('fTempat').value = S.ttd.tempat;
    return Promise.resolve();
  }
  function afterLogin(fresh) {
    var uid = E.session.user.userId;
    try { E.imgMap = JSON.parse(lsGet(uk('imgmap')) || '{}'); } catch (e) { E.imgMap = {}; }
    loadDests();
    var pend = null; try { pend = JSON.parse(lsGet('easyrhk_pending_open') || 'null'); } catch (e) {}
    if (pend) lsDel('easyrhk_pending_open');
    loadOwn(uid).then(function () {
      E.driveOn = lsGet(uk('drive')) === '1' && !!E.gtoken;
      renderBar();
      status('Masuk sebagai NIP ' + E.session.user.nip, '');
      if (lsGet(uk('drive')) === '1') getToken(false).then(function () { status('Drive terhubung ✓', 'ok'); }, function () { status('Klik "Hubungkan Drive" untuk sinkron', 'warn'); });
      else status('Klik "Hubungkan Drive" agar laporan & foto tersimpan di Drive Anda', 'warn');
      api('me').then(function (d) { E.settings = d.settings || {}; E.aiShared = !!d.aiShared; });
      if (pend && pend.reportId && kindOf(pend) === KIND) { ssSet('easyrhk_kind_ok', '1'); openReport(pend, null, null, true); }
      else if (fresh || !ssGet('easyrhk_kind_ok')) chooseKind();
    });
  }
  function kindOf(r) { return r && r.rhk === 'HARIAN' ? 'harian' : 'rhk'; }
  var KIND_PAGE = { rhk: 'index.html', harian: 'harian.html' };
  var KIND_NAME = { rhk: 'Laporan RHK', harian: 'Laporan Harian' };
  /** Beranda setelah masuk: layar penuh bergaya portal layanan, kartu besar untuk tiap menu. */
  function displayName() {
    var n = (S && S.ttd && S.ttd.nama) || '';
    if (!n || /^nama lengkap, gelar$/i.test(n.trim()) || /^nama pelapor/i.test(n.trim())) return 'NIP ' + (E.session ? E.session.user.nip : '');
    return n.trim().toUpperCase();
  }
  var ICONS = {
    rhk: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 12h5M10 15.5h5M10 8.5h2"/>',
    harian: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/><path d="M8 14h3M13 14h3M8 17h3"/>',
    laporan: '<path d="M4 7l8-4 8 4-8 4z"/><path d="M4 12l8 4 8-4"/><path d="M4 17l8 4 8-4"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    akun: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.5 4-6.5 8-6.5s7 2 8 6.5"/>',
    admin: '<path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>'
  };
  function svgIcon(k) { var sp = h('span', { class: 'ic' }); sp.innerHTML = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + ICONS[k] + '</svg>'; return sp; }
  function chooseKind() {
    var old = $e('erhkChoose'); if (old) old.remove();
    var last = lsGet('easyrhk_kind') || KIND;
    function close() { var c = $e('erhkChoose'); if (c) c.remove(); }
    function pick(k) {
      lsSet('easyrhk_kind', k); ssSet('easyrhk_kind_ok', '1');
      if (k === KIND) { close(); return; }
      if (E.dirty && E.session) syncNow().then(function () { location.href = KIND_PAGE[k]; }); else location.href = KIND_PAGE[k];
    }
    function tile(ic, label, fn, tag) { return h('button', { type: 'button', class: 'pt' + (tag ? ' last' : ''), onclick: fn }, svgIcon(ic), h('span', { class: 'lb' }, label), tag ? h('i', { class: 'tag' }, tag) : null); }
    var tiles = [
      tile('rhk', 'Laporan RHK', function () { pick('rhk'); }, last === 'rhk' ? 'Terakhir dipakai' : ''),
      tile('harian', 'Laporan Harian', function () { pick('harian'); }, last === 'harian' ? 'Terakhir dipakai' : ''),
      tile('laporan', 'Laporan Saya', function () { ssSet('easyrhk_kind_ok', '1'); close(); openReports(); }),
      tile('folder', 'Folder Drive', function () { ssSet('easyrhk_kind_ok', '1'); close(); openFolders(); }),
      tile('akun', 'Akun Saya', function () { ssSet('easyrhk_kind_ok', '1'); close(); openAccount(); })
    ];
    if (E.session && E.session.user.isAdmin) tiles.push(tile('admin', 'Admin', function () { ssSet('easyrhk_kind_ok', '1'); close(); openAdmin(); }));
    var cover = h('div', { id: 'erhkChoose', class: 'portal' },
      h('div', { class: 'ptop' }, h('span', { class: 'hi' }, 'Selamat Datang, ' + displayName()),
        h('span', { class: 'pbtns' }, h('button', { type: 'button', onclick: function () { ssSet('easyrhk_kind_ok', '1'); close(); }, title: 'Tutup beranda dan lanjut mengerjakan' }, '✕ Tutup'), h('button', { type: 'button', onclick: logout }, '⎋ Keluar'))),
      h('div', { class: 'pmid' },
        h('div', { class: 'plogo' }, logo(86, 'pl')),
        h('h1', {}, 'Layanan Laporan Wali Asuh & Wali Asrama'),
        h('p', {}, 'Pilih jenis laporan yang ingin dikerjakan'),
        h('div', { class: 'ptiles' }, tiles),
        h('small', {}, 'EasyRHK · Sekolah Rakyat Terintegrasi 1 Cilacap')));
    cover.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') close(); });
    document.body.appendChild(cover);
  }

  /* ---------- bilah atas ---------- */
  function renderBar() {
    var old = $e('erhkBar'); if (old) old.remove();
    var bar = h('div', { id: 'erhkBar', class: 'no-print' }, logo(22, 'tb'), h('b', {}, 'EasyRHK'), h('span', { class: 'kindtag', title: 'Jenis laporan yang sedang dibuka' }, KIND_NAME[KIND]));
    if (E.session) {
      bar.appendChild(h('span', {}, 'NIP ' + E.session.user.nip));
      bar.appendChild(h('button', { class: E.driveOn ? '' : 'pri', onclick: connectDrive }, E.driveOn ? '☁ Drive terhubung' : '☁ Hubungkan Drive'));
      bar.appendChild(h('button', { onclick: chooseKind, title: 'Pindah antara Laporan RHK dan Laporan Harian' }, '🔀 Jenis laporan'));
      bar.appendChild(h('button', { onclick: openReports }, '📚 Laporan saya'));
      bar.appendChild(h('button', { onclick: newReport }, '➕ Laporan baru'));
      bar.appendChild(h('button', { onclick: openFolders }, '📁 Folder Drive'));
      bar.appendChild(h('label', { style: 'display:flex;gap:4px;align-items:center' }, 'Simpan ke:', h('select', { id: 'erhkDest', onchange: destChange })));
      bar.appendChild(h('button', { class: 'pri', onclick: function () { return uploadPdf('text'); }, title: 'PDF berisi teks asli: bisa disalin, dicari, dan diconvert ke Word' }, '📤 PDF teks → Drive'));
      bar.appendChild(h('button', { onclick: function () { return uploadPdf('img'); }, title: 'Tampilan persis seperti di layar (teks tetap bisa disalin)' }, '🖼 PDF tampilan → Drive'));
      bar.appendChild(h('button', { onclick: uploadWord }, '📤 Word → Drive'));
      bar.appendChild(h('button', { onclick: uploadFile, title: 'Unggah berkas PDF/Word yang sudah Anda simpan sendiri' }, '📤 Unggah berkas'));
      bar.appendChild(h('span', { id: 'erhkSt' }, ''));
      bar.appendChild(h('span', { class: 'sp' }));
      if (E.session.user.isAdmin) bar.appendChild(h('button', { onclick: openAdmin }, '🛡 Admin'));
      bar.appendChild(h('button', { onclick: openAccount }, '👤 Akun'));
      bar.appendChild(h('button', { onclick: logout }, 'Keluar'));
    } else { bar.appendChild(h('span', { id: 'erhkSt' }, 'Mode lokal')); bar.appendChild(h('button', { onclick: chooseKind, title: 'Pindah antara Laporan RHK dan Laporan Harian' }, '🔀 Jenis laporan')); }
    var top = $e('top'); top.insertBefore(bar, top.firstChild); syncDestSel();
  }
  function logout() {
    var go = function () { E.session = null; lsDel('easyrhk_session'); location.reload(); };
    (E.dirty ? syncNow() : Promise.resolve()).then(function () { return api('logout'); }).catch(function () {}).then(go);
  }

  /* ---------- Laporan saya ---------- */
  function openReports() {
    var list = h('div', { class: 'erhk-list' }), m = msgBox();
    var q = h('input', { id: 'rq', type: 'text', placeholder: 'Cari judul/RHK/harian…' }), per = h('input', { id: 'rp', type: 'month' });
    var mod = modal([h('button', { class: 'x erhk-x', onclick: function () { mod.remove(); } }, '×'), h('h2', {}, 'Laporan saya'),
      h('p', { class: 's' }, 'Isi laporan ada di Google Drive Anda; di sini hanya daftar & pencarian.'),
      h('div', { class: 'row' }, q, per, btn('Cari', 'g', load)), list, m], true);
    function load() {
      list.textContent = 'Memuat…';
      return api('listReports', { q: q.value, period: per.value }).then(function (d) {
        list.innerHTML = ''; if (!d.reports.length) list.appendChild(h('div', { class: 'erhk-item' }, 'Belum ada laporan.'));
        d.reports.forEach(function (r) {
          list.appendChild(h('div', { class: 'erhk-item' }, h('div', { class: 't' }, h('b', {}, r.title), h('small', {}, KIND_NAME[kindOf(r)] + ' · ' + (r.period || '-') + ' · diubah ' + fmtDate(r.updated))),
            btn('Buka', '', function () { return openReport(r, mod, m); }), btn('Hapus', 'd', function () { return delReport(r, load, m); })));
        });
      }, function (e) { list.textContent = ''; showMsg(m, e.message, false); });
    }
    load();
  }
  /** Pasang isi laporan ke halaman sesuai jenisnya. */
  function applyState(state) {
    if (KIND === 'harian') return Promise.resolve().then(function () { merge(state); return save(); }).then(function () { render(); initBar(); });
    lsSet(KEY, JSON.stringify(state)); load(); initRhkSel(); render(); $('fTempat').value = S.ttd.tempat; return Promise.resolve();
  }
  function openReport(r, mod, m, quiet) {
    var k = kindOf(r), note = function (t, ok) { if (m) showMsg(m, t, ok); else status(t, ok ? '' : 'err'); };
    if (k !== KIND) {   // laporan jenis lain: pindah halaman, lalu dibuka otomatis di sana
      if (!confirm('Ini ' + KIND_NAME[k] + '. Pindah ke halaman ' + KIND_NAME[k] + ' dan membukanya?')) return Promise.resolve();
      lsSet('easyrhk_pending_open', JSON.stringify(r)); lsSet('easyrhk_kind', k); ssSet('easyrhk_kind_ok', '1');
      return (E.dirty ? syncNow() : Promise.resolve()).then(function () { location.href = KIND_PAGE[k]; });
    }
    if (!quiet && !confirm('Buka laporan ini? Perubahan di layar saat ini akan disimpan dulu.')) return Promise.resolve();
    note('Mengunduh dari Drive…', true);
    return (E.dirty ? syncNow() : Promise.resolve()).then(function () { return getToken(true); })
      .then(function () { return driveFetch(DRIVE + '/files/' + encodeURIComponent(r.driveFileId) + '?alt=media'); }).then(function (x) { return x.json(); })
      .then(function (pkg) {
        var okPkg = pkg && pkg.app === 'EasyRHK' && pkg.state && pkg.state.kop && (KIND === 'harian' ? Array.isArray(pkg.state.rows) : !!pkg.state.sec);
        if (!okPkg) throw { message: 'Berkas bukan ' + KIND_NAME[KIND] + ' EasyRHK yang valid.' };
        return hydrate(pkg.state).then(function (missing) {
          pkg.state.erhk = Object.assign({}, pkg.state.erhk, { reportId: r.reportId, title: r.title, fileId: r.driveFileId });
          return applyState(pkg.state).then(function () {
            if (mod) mod.remove(); say(missing ? '✓ Laporan dibuka (' + missing + ' gambar tidak ditemukan di Drive)' : '✓ Laporan dibuka');
          });
        });
      }).catch(function (e) {
        note(e.status === 404 ? 'Berkas tidak ditemukan di Drive. Pastikan Anda menghubungkan akun Google yang sama seperti saat menyimpan, dan berkas belum dihapus.' : (e.message || 'Gagal membuka.'), false);
      });
  }
  function delReport(r, reload, m) {
    if (!confirm('Hapus laporan "' + r.title + '"?\nBerkasnya di Drive Anda juga akan dipindahkan ke Sampah.')) return Promise.resolve();
    return api('deleteReport', { reportId: r.reportId }).then(function (d) {
      return getToken(true).then(function () { return driveFetch(DRIVE + '/files/' + encodeURIComponent(d.driveFileId), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); })
        .catch(function () { showMsg(m, 'Terhapus dari daftar, tetapi berkas Drive belum bisa dipindah ke Sampah (hapus manual).', false); });
    }).then(function () { if (S.erhk && S.erhk.reportId === r.reportId) { delete S.erhk.reportId; delete S.erhk.fileId; } return reload(); }, function (e) { showMsg(m, e.message, false); });
  }
  function newReport() {
    if (!confirm('Mulai laporan baru? Laporan saat ini disimpan dulu. Logo, tanda tangan, kop, dan template Anda dipertahankan.')) return;
    save(); (E.dirty ? syncNow() : Promise.resolve()).then(function () {
      var keep;
      if (KIND === 'harian') {
        keep = {}; ['kop', 'ttd', 'ks', 'id', 'L', 'R', 'logo', 'font', 'fs', 'page', 'orient', 'ctlMode', 'ttdAl', 'tpl', 'cols', 'mode', 'h', 'wk', 'auto'].forEach(function (k) { if (S[k] !== undefined) keep[k] = S[k]; });
        if (keep.ttd) keep.ttd = Object.assign({}, keep.ttd, { l1: String(keep.ttd.l1 || 'Cilacap, ').split(',')[0] + ', ' + tglLabel(ym0 + '-' + lastDay(ym0)) });
        return applyState(keep).then(function () { say('✓ Laporan baru dimulai'); });
      }
      keep = { kop: S.kop, ttd: S.ttd, role: S.role, roleTpls: S.roleTpls, font: S.font, fs: S.fs, page: S.page, orient: S.orient, ctlMode: S.ctlMode };
      return applyState(keep).then(function () { say('✓ Laporan baru dimulai'); });
    });
  }

  /* ---------- Folder Drive per template ---------- */
  function openFolders() {
    var m = msgBox(), body = h('div', {});
    var mod = modal([h('button', { class: 'erhk-x', onclick: function () { mod.remove(); } }, '×'), h('h2', {}, 'Folder Google Drive'),
      h('p', { class: 's' }, 'Aplikasi hanya dapat melihat folder/berkas yang ia buat sendiri atau yang Anda pilih lewat aplikasi (izin "drive.file"), bukan seluruh Drive Anda.'), body, m], true);
    function draw() {
      body.innerHTML = ''; var f = (E.settings.folders = E.settings.folders || {});
      body.appendChild(destSection(m, draw)); body.appendChild(h('h3', {}, 'Folder otomatis EasyRHK'));
      [['root', 'Folder utama'], ['foto', 'Foto'], ['waliAsuh', 'Template Wali Asuh'], ['waliAsrama', 'Template Wali Asrama'], ['harian', 'Laporan Harian']].forEach(function (x) {
        var cur = f[x[0]];
        body.appendChild(h('div', { class: 'erhk-item' }, h('div', { class: 't' }, h('b', {}, x[1]), h('small', {}, cur ? 'Folder: ' + cur.name : 'Belum dibuat (otomatis dibuat saat pertama menyimpan)')),
          cur ? h('a', { href: 'https://drive.google.com/drive/folders/' + encodeURIComponent(cur.id), target: '_blank', rel: 'noopener' }, 'Buka') : null,
          x[0] === 'root' ? null : btn('Ganti nama folder…', 'g', function () {
            var nm = prompt('Nama folder baru untuk "' + x[1] + '" (dibuat di dalam folder EasyRHK):', cur ? cur.name : x[1]); if (!nm || !nm.trim()) return Promise.resolve();
            return getToken(true).then(function () { return ensureFolders(fkey()); })
              .then(function () { return makeFolder(nm.trim().slice(0, 80), f.root.id); })
              .then(function (id) { f[x[0]] = { id: id, name: nm.trim().slice(0, 80) }; return api('saveSettings', { settings: { folders: f } }); })
              .then(function (r) { E.settings = r.settings; showMsg(m, 'Folder diperbarui. Laporan berikutnya masuk ke folder ini.', true); draw(); }, function (e) { showMsg(m, e.message, false); });
          })));
      });
      body.appendChild(h('div', { class: 'row' }, btn('Putuskan Drive dari aplikasi ini', 'd', function () {
        if (!confirm('Putuskan koneksi Drive? Berkas yang sudah ada tetap di Drive Anda.')) return Promise.resolve();
        if (E.gtoken && window.google && google.accounts) google.accounts.oauth2.revoke(E.gtoken, function () {});
        E.gtoken = null; E.driveOn = false; lsDel(uk('drive')); renderBar(); status('Drive diputus', 'warn'); mod.remove(); return Promise.resolve();
      })));
    }
    draw();
  }

  /* ---------- Akun ---------- */
  function openAccount() {
    var m = msgBox(), u = E.session.user;
    var mod = modal([h('button', { class: 'erhk-x', onclick: function () { mod.remove(); } }, '×'), h('h2', {}, 'Akun saya'),
      h('p', { class: 's' }, 'NIP ' + u.nip + ' · ' + u.email + ' · NIK ****' + u.nikLast4), footLinks(),
      h('h3', {}, 'Ganti password')].concat(field('Password lama', 'password', 'c_old', ''), field('Password baru', 'password', 'c_new', ''),
      [h('div', { class: 'row' }, btn('Ganti password', '', function () {
        return api('changePassword', { oldPassword: val('c_old'), newPassword: val('c_new') }).then(function (d) { showMsg(m, d.message, true); }, function (e) { showMsg(m, e.message, false); });
      })), m, h('h3', {}, 'Kunci AI (Gemini) pribadi'), aiKeyBox(null)]));
  }

  /* ---------- Admin ---------- */
  function openAdmin() {
    var body = h('div', {}), m = msgBox();
    var mod = modal([h('button', { class: 'erhk-x', onclick: function () { mod.remove(); } }, '×'), h('h2', {}, 'Dashboard Admin'),
      h('p', { class: 's' }, 'Admin tidak dapat melihat password, OTP, NIK lengkap, maupun isi laporan. Setiap tindakan admin dicatat di audit log.'),
      h('div', { class: 'row' }, btn('Pengguna', 'g', users), btn('Statistik & kesehatan', 'g', stats), btn('Audit log', 'g', audit)), body, m], true);
    function users() {
      return api('adminListUsers').then(function (d) {
        var t = h('table', {}, h('tr', {}, h('th', {}, 'NIP'), h('th', {}, 'Email'), h('th', {}, 'Status'), h('th', {}, 'Laporan'), h('th', {}, 'Login terakhir'), h('th', {}, '')));
        d.users.forEach(function (u) {
          t.appendChild(h('tr', {}, h('td', {}, u.nip), h('td', {}, u.email), h('td', {}, u.status), h('td', {}, String(u.reports)), h('td', {}, u.lastLogin ? fmtDate(u.lastLogin) : '-'),
            h('td', {}, (u.status === 'pending_email' || u.status === 'pending_approval') ? btn('Aktifkan manual', '', function () {
              var why = prompt('Alasan aktivasi manual (wajib, dicatat di audit log). Contoh: "email OTP tidak masuk":', ''); if (why === null) return Promise.resolve();
              if (String(why).trim().length < 3) { showMsg(m, 'Alasan wajib diisi.', false); return Promise.resolve(); }
              return api('adminActivate', { userId: u.userId, reason: why }).then(function () { showMsg(m, 'Akun diaktifkan.', true); return users(); }, function (e) { showMsg(m, e.message, false); });
            }) : (u.status === 'active' || u.status === 'disabled') && u.userId !== E.session.user.userId ? btn(u.status === 'active' ? 'Nonaktifkan' : 'Aktifkan', u.status === 'active' ? 'd' : '', function () {
              var why = prompt('Alasan (dicatat di audit log):', ''); if (why === null) return Promise.resolve();
              return api('adminSetStatus', { userId: u.userId, status: u.status === 'active' ? 'disabled' : 'active', reason: why }).then(users, function (e) { showMsg(m, e.message, false); });
            }) : '')));
        });
        body.innerHTML = ''; body.appendChild(t);
      }, function (e) { showMsg(m, e.message, false); });
    }
    function stats() {
      return api('adminStats').then(function (d) {
        var warn = [], info = [];
        if (d.emailQuota !== null && d.emailQuota < 20) warn.push('Sisa kuota email hari ini tinggal ' + d.emailQuota + '. Kode OTP tidak akan terkirim jika habis.');
        if (!d.lastBackup) warn.push('Cadangan database belum pernah berjalan. Jalankan fungsi pasangPemicu di editor Apps Script.');
        else if (Date.now() - new Date(d.lastBackup).getTime() > 10 * 86400000) warn.push('Cadangan terakhir lebih dari 10 hari lalu (' + fmtDate(d.lastBackup) + '). Periksa pemicu di Apps Script.');
        if (!d.requireApproval && !d.allowlistOn) warn.push('Siapa pun dengan email aktif bisa membuat akun. Pertimbangkan REQUIRE_APPROVAL=true atau sheet "allowlist" berisi NIP peserta.');
        if (d.version !== APP_VERSION) info.push('Versi server (' + d.version + ') berbeda dari versi halaman (' + APP_VERSION + '). Pastikan keduanya sudah diperbarui.');
        var rows = [['Versi server', d.version], ['Versi halaman', APP_VERSION], ['Jumlah akun', String(d.users)],
          ['Akun per status', Object.keys(d.byStatus).map(function (k) { return k + ': ' + d.byStatus[k]; }).join(', ') || '-'],
          ['Sisa kuota email hari ini', d.emailQuota === null ? 'tidak diketahui' : String(d.emailQuota)],
          ['Persetujuan admin (REQUIRE_APPROVAL)', d.requireApproval ? 'menyala' : 'mati'],
          ['Daftar NIP (allowlist)', d.allowlistOn ? 'menyala (' + d.allowlistCount + ' NIP)' : 'mati'],
          ['AI bersama', d.aiShared ? 'aktif' : 'belum diaktifkan'], ['Cadangan terakhir', d.lastBackup ? fmtDate(d.lastBackup) : 'belum ada']];
        var t = h('table', {}); rows.forEach(function (r) { t.appendChild(h('tr', {}, h('th', {}, r[0]), h('td', {}, r[1]))); });
        body.innerHTML = '';
        warn.forEach(function (w) { body.appendChild(h('div', { class: 'erhk-msg err' }, '⚠ ' + w)); });
        info.forEach(function (w) { body.appendChild(h('div', { class: 'erhk-msg' }, 'ℹ ' + w)); });
        body.appendChild(t);
      }, function (e) { showMsg(m, e.message, false); });
    }
    function audit() {
      return api('adminAudit').then(function (d) {
        var t = h('table', {}, h('tr', {}, h('th', {}, 'Waktu'), h('th', {}, 'Pelaku'), h('th', {}, 'Aksi'), h('th', {}, 'Target'), h('th', {}, 'Rincian')));
        d.audit.forEach(function (a) { t.appendChild(h('tr', {}, h('td', {}, fmtDate(a.ts)), h('td', {}, a.actor), h('td', {}, a.action), h('td', {}, a.target), h('td', {}, a.detail))); });
        body.innerHTML = ''; body.appendChild(t);
      }, function (e) { showMsg(m, e.message, false); });
    }
    users();
  }

  /* ---------- folder tujuan pilihan pengguna (link / Google Picker) ---------- */
  function loadDests() { try { E.dests = JSON.parse(lsGet(uk('dests')) || '[]'); } catch (e) { E.dests = []; } if (!Array.isArray(E.dests)) E.dests = []; }
  function saveDests() { lsSet(uk('dests'), JSON.stringify(E.dests)); syncDestSel(); }
  function addDest(id, name) {
    var nm = String(name || 'Folder Drive').slice(0, 80), ex = E.dests.filter(function (d) { return d.id === id; })[0];
    if (ex) ex.name = nm; else E.dests.push({ id: id, name: nm }); saveDests();
  }
  function parseFolderId(s) {
    s = String(s || '').trim();
    var m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(s) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(s);
    if (m) return m[1];
    return /^[A-Za-z0-9_-]{15,}$/.test(s) ? s : null;
  }
  function syncDestSel() {
    var sel = $e('erhkDest'); if (!sel || typeof S === 'undefined' || !S) return;
    var cur = (S.erhk && S.erhk.dest) || '', known = false;
    sel.innerHTML = '';
    sel.appendChild(h('option', { value: '' }, 'Otomatis (EasyRHK / Laporan ' + (S.role === 'waliAsrama' ? 'Wali Asrama' : 'Wali Asuh') + ')'));
    E.dests.forEach(function (d) { if (d.id === cur) known = true; sel.appendChild(h('option', { value: d.id }, d.name)); });
    if (cur && !known) sel.appendChild(h('option', { value: cur }, '(folder lain)'));
    sel.value = cur;
  }
  function destChange() {
    S.erhk = S.erhk || {}; S.erhk.dest = this.value; save();
    if (E.driveOn) syncNow(); else say('Pilihan folder tersimpan; berlaku saat Drive terhubung.');
  }
  function loadPicker() {
    return new Promise(function (res, rej) {
      if (window.google && google.picker) return res();
      function go() { gapi.load('picker', { callback: res, onerror: function () { rej({ message: 'Gagal memuat Google Picker.' }); } }); }
      if (window.gapi && gapi.load) return go();
      var sc = document.createElement('script'); sc.src = 'https://apis.google.com/js/api.js'; sc.async = true; sc.onload = go;
      sc.onerror = function () { rej({ message: 'Gagal memuat Google Picker. Periksa internet.' }); }; document.head.appendChild(sc);
    });
  }
  /** Jendela pemilih folder resmi Google. Memilih folder di sini adalah yang MEMBERI izin drive.file ke folder tersebut. */
  function pickFolder() {
    if (!CFG.GOOGLE_API_KEY) return Promise.reject({ message: 'GOOGLE_API_KEY belum diisi di config.js (lihat panduan Langkah Picker).' });
    return getToken(true).then(function (t) {
      return loadPicker().then(function () {
        return new Promise(function (res) {
          var view = new google.picker.DocsView(google.picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes('application/vnd.google-apps.folder');
          new google.picker.PickerBuilder().setAppId(String(CFG.GOOGLE_CLIENT_ID).split('-')[0]).setOAuthToken(t).setDeveloperKey(CFG.GOOGLE_API_KEY)
            .setOrigin(location.protocol + '//' + location.host).addView(view).enableFeature(google.picker.Feature.MULTISELECT_ENABLED).setTitle('Pilih satu atau beberapa folder tujuan laporan (tahan Ctrl untuk memilih banyak)').setLocale('id')
            .setCallback(function (d) { if (d.action === 'picked') res(d.docs || []); else if (d.action === 'cancel') res(null); }).build().setVisible(true);
        });
      });
    });
  }
  function doPick(m, redraw) {
    return pickFolder().then(function (docs) {
      if (!docs || !docs.length) return;
      docs.forEach(function (doc) { addDest(doc.id, doc.name); });
      showMsg(m, docs.length === 1 ? 'Folder "' + docs[0].name + '" ditambahkan dan siap dipakai.' : docs.length + ' folder ditambahkan dan siap dipakai.', true); redraw();
    }, function (e) { showMsg(m, e.message || 'Gagal membuka pemilih folder.', false); });
  }
  function addFromLink(text, m, redraw) {
    var id = parseFolderId(text);
    if (!id) return Promise.resolve(showMsg(m, 'Link folder tidak dikenali. Contoh: https://drive.google.com/drive/folders/1AbC...', false));
    return getToken(true).then(function () { return folderInfo(id); }).then(function (info) {
      if (info) { addDest(info.id, info.name); showMsg(m, 'Folder "' + info.name + '" ditambahkan.', true); redraw(); return; }
      if (!CFG.GOOGLE_API_KEY) return showMsg(m, 'Aplikasi belum punya izin ke folder itu (izin Drive hanya mencakup folder yang dibuat/dipilih lewat aplikasi). Pasang GOOGLE_API_KEY sesuai panduan lalu gunakan tombol "Pilih folder dari Drive saya".', false);
      showMsg(m, 'Izin ke folder ini belum ada (aturan keamanan Google, cukup sekali). Jendela pemilih dibuka: pilih folder tersebut lalu klik Pilih.', true);
      return doPick(m, redraw);
    }, function (e) { showMsg(m, e.message || 'Gagal.', false); });
  }
  function destSection(m, redraw) {
    var box = h('div', {}, h('h3', {}, 'Folder tujuan saya (folder Drive yang sudah Anda punya)'),
      h('p', { class: 's' }, 'Tambahkan folder Anda sendiri, lalu pilih folder mana yang dipakai untuk tiap laporan lewat menu "Simpan ke" di bilah atas.'));
    var list = h('div', { class: 'erhk-list' });
    if (!E.dests.length) list.appendChild(h('div', { class: 'erhk-item' }, 'Belum ada folder pilihan.'));
    E.dests.forEach(function (d) {
      list.appendChild(h('div', { class: 'erhk-item' }, h('div', { class: 't' }, h('b', {}, d.name)),
        h('a', { href: 'https://drive.google.com/drive/folders/' + encodeURIComponent(d.id), target: '_blank', rel: 'noopener' }, 'Buka'),
        btn('Hapus dari daftar', 'g', function () { E.dests = E.dests.filter(function (x) { return x.id !== d.id; }); saveDests(); redraw(); return Promise.resolve(); })));
    });
    var inp = h('input', { type: 'text', placeholder: 'Tempel link folder Drive…' });
    box.appendChild(list);
    box.appendChild(h('div', { class: 'row' }, inp, btn('Tambah dari link', '', function () { return addFromLink(inp.value, m, redraw); })));
    box.appendChild(h('div', { class: 'row' }, btn('📂 Pilih folder dari Drive saya', 'g', function () { return doPick(m, redraw); })));
    return box;
  }

  /* ---------- unggah hasil ke Drive ---------- */
  function targetFolder() {
    return ensureFolders(fkey(), S.erhk && S.erhk.dest).then(function (fo) { return fo.tpl; });
  }
  function uploadBlob(blob, name, mime) {
    if (!E.session || E.local) { alert('Masuk dan hubungkan Drive dulu.'); return Promise.resolve(); }
    status('Mengunggah ' + name + '…', '');
    return getToken(true).then(targetFolder).then(function (parent) { return multipart({ name: name, parent: parent, mime: mime || 'application/octet-stream', body: blob }); })
      .then(function (id) { status('Terunggah ke Drive ✓ ' + name, 'ok'); say('✓ ' + name + ' tersimpan di folder tujuan Drive'); return id; },
            function (e) { status('Gagal unggah: ' + (e.message || 'kesalahan'), 'err'); alert('Gagal mengunggah: ' + (e.message || 'kesalahan') + '\nPastikan Drive terhubung dan folder tujuan masih ada.'); });
  }
  function uploadWord() { return uploadBlob(new Blob(['﻿', buildWord()], { type: 'application/msword' }), fnama() + '.doc', 'application/msword'); }
  function uploadFile() {
    var inp = h('input', { type: 'file', accept: '.pdf,.doc,.docx,.png,.jpg,.jpeg', style: 'display:none' });
    inp.addEventListener('change', function () {
      var f = inp.files[0]; inp.remove(); if (!f) return;
      if (f.size > 25 * 1024 * 1024) return alert('Berkas lebih dari 25 MB. Kecilkan dulu.');
      uploadBlob(f, f.name.replace(/[\\/:*?"<>|]/g, '-'), f.type);
    });
    document.body.appendChild(inp); inp.click();
  }

  /* ---------- PDF langsung dari halaman, lalu unggah ke Drive ---------- */
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var sc = document.createElement('script'); sc.src = src; sc.onload = function () { res(); };
      sc.onerror = function () { rej({ message: 'Gagal memuat ' + src + '. Pastikan folder "vendor" ikut terunggah ke GitHub.' }); }; document.head.appendChild(sc);
    });
  }
  function loadPdfLibs() {
    return Promise.all([window.html2canvas ? 1 : loadScript('vendor/html2canvas.min.js'), (window.jspdf && window.jspdf.jsPDF) ? 1 : loadScript('vendor/jspdf.umd.min.js')]);
  }
  /** Titik potong halaman: hanya di sela blok (baris tabel, paragraf, foto), tidak memotong tengah teks/foto. */
  function pageBreaks(clone, pageH, rep) {
    var base = clone.getBoundingClientRect().top, total = clone.scrollHeight, atoms = [], forced = [], heads = [];
    [].slice.call(clone.querySelectorAll('.hd, .it > table.kv')).forEach(function (el) { var r = el.getBoundingClientRect(); if (r.height > 1) heads.push([r.top - base, r.bottom - base]); });
    [].slice.call(clone.querySelectorAll('*')).forEach(function (el) {
      var r = el.getBoundingClientRect(); if (r.height < 1) return;
      var leaf = el.children.length === 0 && (el.textContent.trim() || el.tagName === 'IMG');
      if (leaf || el.tagName === 'TR' || el.tagName === 'IMG') atoms.push([r.top - base, r.bottom - base]);
      var cs = getComputedStyle(el); if ((cs.pageBreakBefore === 'always' || cs.breakBefore === 'page') && r.top - base > 5) forced.push(r.top - base);
    });
    var cuts = [0], top = 0, guard = 0;
    while (top < total - 2 && guard++ < 200) {
      var cap = (rep && top > rep.hBot + 0.5 && top < rep.tBot - 2) ? pageH - rep.h : pageH, limit = top + cap, f = forced.filter(function (y) { return y > top + 5 && y <= limit; }).sort(function (a, b) { return a - b; })[0], cut;
      if (f !== undefined) cut = f;
      else if (limit >= total) cut = total;
      else {
        var cand = atoms.map(function (a) { return a[0]; }).concat(atoms.map(function (a) { return a[1]; })).filter(function (y) { return y > top + cap * 0.3 && y <= limit; }).sort(function (a, b) { return b - a; });
        cut = limit;
        for (var i = 0; i < cand.length; i++) { var y = cand[i]; if (!atoms.some(function (a) { return a[0] < y - 0.5 && a[1] > y + 0.5; })) { cut = y; break; } }
      }
      heads.forEach(function (hh) { if (f === undefined && cut < total && hh[1] > cut - 8 && hh[1] <= cut + 8 && hh[0] > top + cap * 0.3) cut = hh[0]; });   // judul bagian/sub-judul ikut pindah ke halaman berikutnya
      cuts.push(cut); top = cut;
    }
    cuts[cuts.length - 1] = Math.max(cuts[cuts.length - 1], total);
    return cuts;
  }
  /** Salinan laporan yang tersembunyi + titik potong halaman (dipakai kedua jenis PDF). */
  function prepPdf() {
    var dim = pageDim(), pw = dim[0], ph = dim[1], PX = 3.7795, M = KIND === 'harian' ? { x: 10, t: 10, b: 12 } : { x: 15, t: 12, b: 12 };   // sama dengan @page template
    var cwMm = pw - 2 * M.x, chMm = ph - M.t - M.b, cwPx = Math.round(cwMm * PX), holder;
    var P = { pw: pw, ph: ph, PX: PX, cwMm: cwMm, chMm: chMm, cwPx: cwPx, M: M };
    return loadPdfLibs().then(function () {
      holder = h('div', { style: 'position:absolute;left:-99999px;top:0;width:' + cwPx + 'px;background:#fff' });
      holder.appendChild(h('style', {}, '[contenteditable]:empty:before{content:""!important}[contenteditable]{outline:none!important}.sg{outline:none!important}.gb{background:none!important}.lamp{margin-top:0!important}'));
      var clone = $e('doc').cloneNode(true);
      clone.style.cssText = 'margin:0;padding:0;width:' + cwPx + 'px;zoom:1;box-shadow:none;background:#fff;transform:none'; clone.classList.add('hide-allctl', 'hide-kopctl');
      [].slice.call(clone.querySelectorAll('.no-print,.pg,.add,.ctl')).forEach(function (n) { n.remove(); });   // tombol/isian penyunting tidak ikut tercetak, sama seperti aturan cetak v17
      holder.appendChild(clone); document.body.appendChild(holder);
      var imgs = [].slice.call(clone.querySelectorAll('img')).map(function (im) { return im.complete ? 1 : new Promise(function (r) { im.onload = im.onerror = r; }); });
      return Promise.all(imgs).then(function () { P.clone = clone; P.holder = holder;
        var th = clone.querySelector('table.tb1 thead'), tbl = th && th.closest('table');   // judul kolom tabel diulang di tiap halaman lanjutan
        if (th && tbl && th.getBoundingClientRect().height > 1) { var b0 = clone.getBoundingClientRect().top, ra = th.getBoundingClientRect(), rt = tbl.getBoundingClientRect(); P.rep = { hTop: ra.top - b0, hBot: ra.bottom - b0, h: ra.height, tBot: rt.bottom - b0 }; }
        P.cuts = pageBreaks(clone, chMm * PX, P.rep); return P; });
    });
  }
  /** Membaca tata letak yang sudah dihitung browser: baris teks (beserta gaya), garis/bingkai, dan gambar. */
  function collectLayout(clone) {
    var b0 = clone.getBoundingClientRect(), L = { texts: [], rects: [], imgs: [], fills: [] }, ctx = document.createElement('canvas').getContext('2d'), dcache = {};
    function rgb(str) { var m = /rgba?\(([^)]+)\)/.exec(str || ''); if (!m) return [0, 0, 0]; var p = m[1].split(',').map(parseFloat); return [p[0] || 0, p[1] || 0, p[2] || 0]; }
    function descent(font, fs) { if (dcache[font] != null) return dcache[font]; var d = 0.21; try { ctx.font = font; var m = ctx.measureText('Hg'); if (m.fontBoundingBoxDescent) d = m.fontBoundingBoxDescent / fs; } catch (e) {} return (dcache[font] = d); }
    [].slice.call(clone.querySelectorAll('*')).forEach(function (el) {
      var cs = getComputedStyle(el), r = el.getBoundingClientRect(); if (cs.display === 'none' || r.width <= 0 || r.height <= 0) return;
      var x = r.left - b0.left, y = r.top - b0.top;
      var bg = /rgba?\(/.test(cs.backgroundColor) ? rgb(cs.backgroundColor) : null, ba = /rgba\(/.test(cs.backgroundColor) ? parseFloat(cs.backgroundColor.split(',')[3]) : 1;
      if (bg && ba > 0.5 && el !== clone && !el.classList.contains('gb') && !(bg[0] > 250 && bg[1] > 250 && bg[2] > 250)) L.fills.push({ x: x, y: y, w: r.width, h: r.height, c: bg });
      if (el.tagName === 'IMG') L.imgs.push({ el: el, x: x, y: y, w: r.width, h: r.height, fit: cs.objectFit });
      [['Top', x, y, r.width, 0], ['Bottom', x, r.bottom - b0.top, r.width, 1], ['Left', x, y, 0, r.height], ['Right', r.right - b0.left, y, 0, r.height]].forEach(function (sd, i) {
        var w = parseFloat(cs['border' + sd[0] + 'Width']), st = cs['border' + sd[0] + 'Style']; if (!(w > 0) || st === 'none' || st === 'hidden') return;
        var col = rgb(cs['border' + sd[0] + 'Color']);
        if (i === 0) L.rects.push({ x: sd[1], y: sd[2], w: sd[3], h: w, c: col });
        else if (i === 1) L.rects.push({ x: sd[1], y: sd[2] - w, w: sd[3], h: w, c: col });
        else if (i === 2) L.rects.push({ x: sd[1], y: sd[2], w: w, h: sd[4], c: col });
        else L.rects.push({ x: sd[1] - w, y: sd[2], w: w, h: sd[4], c: col });
      });
    });
    var tw = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT, null), n;
    while ((n = tw.nextNode())) {
      var txt = n.nodeValue; if (!/\S/.test(txt)) continue;
      var el = n.parentElement; if (!el || el.closest('script,style,select,option,textarea,button')) continue;
      var cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var fs = parseFloat(cs.fontSize) || 16, bold = parseInt(cs.fontWeight, 10) >= 600 || cs.fontWeight === 'bold', ital = cs.fontStyle === 'italic';
      var fam0 = (cs.fontFamily.split(',')[0] || '').toLowerCase(), fam = /times|georgia|cambria|garamond|book antiqua|serif$/.test(fam0) && !/sans/.test(fam0) ? 'times' : /courier|consolas|mono/.test(fam0) ? 'courier' : 'helvetica';
      var ul = false, anc = el, block = null; while (anc && anc !== clone.parentNode) { var ac = getComputedStyle(anc); if (/underline/.test(ac.textDecorationLine || '')) ul = true; if (!block && ac.display !== 'inline') block = ac; anc = anc.parentElement; }
      var just = block && block.textAlign === 'justify', col = rgb(cs.color), desc = descent((ital ? 'italic ' : '') + (bold ? 'bold ' : '') + fs + 'px ' + cs.fontFamily, fs);
      var words = [], re = /\S+/g, m, rg = document.createRange();
      while ((m = re.exec(txt))) {
        rg.setStart(n, m.index); rg.setEnd(n, m.index + m[0].length);
        var rs = [].slice.call(rg.getClientRects()).filter(function (q) { return q.width > 0.2; });
        if (rs.length === 1) words.push({ s: m[0], l: rs[0].left, r: rs[0].right, t: rs[0].top, b: rs[0].bottom });
        else if (rs.length > 1) for (var k = 0; k < m[0].length; k++) {   // kata terpotong di tepi baris: dibaca per huruf
          rg.setStart(n, m.index + k); rg.setEnd(n, m.index + k + 1); var q = rg.getClientRects()[0];
          if (q && q.width > 0) words.push({ s: m[0][k], l: q.left, r: q.right, t: q.top, b: q.bottom, glue: k > 0 });
        }
      }
      var cur = null;
      function flush() { if (cur) { L.texts.push(cur); cur = null; } }
      words.forEach(function (w) {
        if (cur && Math.abs(w.t - cur.t) <= (cur.b - cur.t) * 0.5 && w.l >= cur.r - 2) { cur.s += (w.glue ? '' : ' ') + w.s; cur.r = w.r; cur.words.push(w); if (w.glue) cur.glued = true; }
        else { flush(); cur = { s: w.s, l: w.l, r: w.r, t: w.t, b: w.b, words: [w], glued: !!w.glue, fs: fs, bold: bold, ital: ital, fam: fam, ul: ul, just: just, col: col, desc: desc }; }
      });
      flush();
    }
    L.texts.forEach(function (t) { t.l -= b0.left; t.r -= b0.left; t.t -= b0.top; t.b -= b0.top; t.words.forEach(function (w) { w.l -= b0.left; w.r -= b0.left; }); });
    return L;
  }
  var WIN = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '•': '·', ' ': ' ', '​': '', ' ': ' ', ' ': ' ' };
  function pdfSafe(str) { return String(str).replace(/[^\x20-\x7e¡-ÿ]/g, function (c) { return WIN[c] != null ? WIN[c] : ''; }); }
  function imgData(it) {
    var im = it.el, src = im.currentSrc || im.src, nw = im.naturalWidth, nh = im.naturalHeight; if (!nw || !nh || !src) return null;
    var png = /^data:image\/png/i.test(src), jpg = /^data:image\/jpe?g/i.test(src), fit = it.fit, x = it.x, y = it.y, w = it.w, hh = it.h;
    if (fit === 'contain' || fit === 'scale-down') { var r = Math.min(w / nw, hh / nh); x += (w - nw * r) / 2; y += (hh - nh * r) / 2; w = nw * r; hh = nh * r; fit = 'fill'; }
    if (fit === 'cover') {   // dipotong persis seperti di layar
      var r2 = Math.max(w / nw, hh / nh), cv = document.createElement('canvas'), sw = w / r2, sh = hh / r2; cv.width = Math.round(w * 2); cv.height = Math.round(hh * 2);
      var c2 = cv.getContext('2d'); c2.fillStyle = '#fff'; c2.fillRect(0, 0, cv.width, cv.height); c2.drawImage(im, (nw - sw) / 2, (nh - sh) / 2, sw, sh, 0, 0, cv.width, cv.height);
      return { d: cv.toDataURL('image/jpeg', 0.92), f: 'JPEG', x: x, y: y, w: w, h: hh };
    }
    if (png || jpg) return { d: src, f: png ? 'PNG' : 'JPEG', x: x, y: y, w: w, h: hh };
    var cv2 = document.createElement('canvas'); cv2.width = nw; cv2.height = nh; var c3 = cv2.getContext('2d'); c3.fillStyle = '#fff'; c3.fillRect(0, 0, nw, nh); c3.drawImage(im, 0, 0);
    return { d: cv2.toDataURL('image/jpeg', 0.92), f: 'JPEG', x: x, y: y, w: w, h: hh };
  }
  /** Tulis teks ke halaman PDF. invisible=true: lapisan teks tak terlihat di atas gambar halaman. dy: geser ke bawah (px) untuk ruang judul tabel. */
  function drawTexts(pdf, L, y0, y1, dy, P, invisible) {
    var X0 = P.M.x, Y0 = P.M.t, PX = P.PX;
    L.texts.forEach(function (t) {
      if (t.t < y0 - 0.5 || t.t >= y1 - 0.5) return;
      var str = pdfSafe(t.s); if (!str.trim()) return;
      pdf.setFont(t.fam, t.bold && t.ital ? 'bolditalic' : t.bold ? 'bold' : t.ital ? 'italic' : 'normal'); pdf.setFontSize(t.fs * 0.75);
      if (!invisible) pdf.setTextColor(t.col[0], t.col[1], t.col[2]);
      var base = Y0 + (t.b - t.desc * t.fs - y0 + dy) / PX, tgt = (t.r - t.l) / PX, nat = pdf.getTextWidth(str), extra = tgt - nat;
      var opt = invisible ? { renderingMode: 'invisible' } : {};
      var stretched = t.just && t.words.length > 1 && !t.glued && extra > nat * 0.03;
      if (stretched) t.words.forEach(function (w) { pdf.text(pdfSafe(w.s), X0 + w.l / PX, base, opt); });
      else { var o = Object.assign({}, opt); if (str.length > 1 && Math.abs(extra) > 0.05) o.charSpace = extra / (str.length - 1); pdf.text(str, X0 + t.l / PX, base, o); }
      if (t.ul && !invisible) { pdf.setFillColor(t.col[0], t.col[1], t.col[2]); pdf.rect(X0 + t.l / PX, base + t.fs * 0.1 / PX, tgt, Math.max(0.12, t.fs * 0.06 / PX), 'F'); }
    });
  }
  /** Gambar latar, foto, garis, lalu teks untuk irisan halaman [y0,y1) pada koordinat laporan. */
  function paintSlice(pdf, L, y0, y1, dy, P) {
    var X0 = P.M.x, Y0 = P.M.t, PX = P.PX;
    L.fills.forEach(function (r) {
      var a = Math.max(r.y, y0), z = Math.min(r.y + r.h, y1); if (z <= a) return;
      pdf.setFillColor(r.c[0], r.c[1], r.c[2]); pdf.rect(X0 + r.x / PX, Y0 + (a - y0 + dy) / PX, r.w / PX, (z - a) / PX, 'F');
    });
    L.imgs.forEach(function (it) {
      var cy = it.y + it.h / 2; if (cy < y0 || cy >= y1) return; var d = imgData(it); if (!d) return;
      try { pdf.addImage(d.d, d.f, X0 + d.x / PX, Y0 + (d.y - y0 + dy) / PX, d.w / PX, d.h / PX, undefined, 'FAST'); } catch (e) {}
    });
    L.rects.forEach(function (r) {
      var a = Math.max(r.y, y0), z = Math.min(r.y + r.h, y1); if (z <= a) return;
      pdf.setFillColor(r.c[0], r.c[1], r.c[2]); pdf.rect(X0 + r.x / PX, Y0 + (a - y0 + dy) / PX, Math.max(r.w, 0.3) / PX, (z - a) / PX, 'F');
    });
    drawTexts(pdf, L, y0, y1, dy, P, false);
  }
  /** mode 'img': foto halaman + teks tak terlihat (tampilan persis layar). mode 'text': PDF teks asli. */
  function makePdfBlob(mode) {
    mode = mode || 'text'; var P;
    return prepPdf().then(function (p) {
      P = p; var jsPDF = window.jspdf.jsPDF, pdf = new jsPDF({ unit: 'mm', format: [Math.min(P.pw, P.ph), Math.max(P.pw, P.ph)], orientation: P.pw > P.ph ? 'landscape' : 'portrait', compress: true });
      var cuts = P.cuts, PX = P.PX, M = P.M, R = P.rep, chain = Promise.resolve(), L = collectLayout(P.clone), hdrImg = null;
      function shot(y, hgt) { return html2canvas(P.clone, { scale: 2, backgroundColor: '#fff', useCORS: true, logging: false, x: 0, y: Math.floor(y), width: P.cwPx, height: Math.ceil(hgt), windowWidth: P.cwPx, scrollX: 0, scrollY: 0 }); }
      for (var i = 0; i < cuts.length - 1; i++) (function (i) {
        chain = chain.then(function () {
          var y0 = cuts[i], y1 = cuts[i + 1], rp = !!(R && y0 > R.hBot + 0.5 && y0 < R.tBot - 2), dy = rp ? R.h : 0;
          status('Membuat PDF… halaman ' + (i + 1) + ' dari ' + (cuts.length - 1), ''); if (i > 0) pdf.addPage();
          if (mode === 'img') {
            return shot(y0, y1 - y0).then(function (cv) {
              pdf.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', M.x, M.t + dy / PX, P.cwMm, (y1 - y0) / PX, undefined, 'FAST');
              drawTexts(pdf, L, y0, y1, dy, P, true);
              if (!rp) return;
              return (hdrImg ? Promise.resolve(hdrImg) : shot(R.hTop, R.h).then(function (hc) { return (hdrImg = hc); })).then(function (hc) {
                pdf.addImage(hc.toDataURL('image/jpeg', 0.92), 'JPEG', M.x, M.t, P.cwMm, R.h / PX, undefined, 'FAST');
                drawTexts(pdf, L, R.hTop, R.hBot, 0, P, true);
              });
            });
          }
          paintSlice(pdf, L, y0, y1, dy, P);
          if (rp) paintSlice(pdf, L, R.hTop, R.hBot, 0, P);   // judul kolom di bagian atas halaman lanjutan
        });
      })(i);
      return chain.then(function () { return pdf.output('blob'); });
    }).then(function (b) { if (P && P.holder) P.holder.remove(); return b; }, function (e) { if (P && P.holder) P.holder.remove(); throw e; });
  }
  function downloadBlob(blob, name) { var a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 1000); }
  function uploadPdf(mode) {
    mode = mode === 'img' ? 'img' : 'text';
    if (!E.session || E.local) { alert('Masuk dan hubungkan Drive dulu.'); return Promise.resolve(); }
    var name = fnama() + (mode === 'img' ? ' (tampilan)' : '') + '.pdf', erhk = (S.erhk = S.erhk || {}), kid = mode === 'img' ? 'pdfImgId' : 'pdfId', kpar = mode === 'img' ? 'pdfImgParent' : 'pdfParent';
    status('Membuat PDF…', '');
    return makePdfBlob(mode).then(function (blob) {
      status('Mengunggah PDF…', '');
      return getToken(true).then(targetFolder).then(function (parent) {
        var upd = erhk[kid] && erhk[kpar] === parent ? erhk[kid] : null;
        return multipart({ id: upd, name: name, parent: parent, mime: 'application/pdf', body: blob })
          .catch(function (e) { if (e.status === 404 && upd) return multipart({ name: name, parent: parent, mime: 'application/pdf', body: blob }); throw e; })
          .then(function (id) { erhk[kid] = id; erhk[kpar] = parent; cacheState(); return id; });
      }).then(function (id) {
        status('PDF terunggah ✓ ' + name, 'ok');
        var mod = modal([h('h2', {}, 'PDF tersimpan di Drive'), h('p', { class: 's' }, name + ' (' + Math.round(blob.size / 1024) + ' KB). Unggah ulang pada laporan yang sama akan memperbarui berkas ini, bukan membuat salinan baru.'),
          h('div', { class: 'row' }, h('a', { href: 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view', target: '_blank', rel: 'noopener' }, 'Buka di Drive'), btn('Tutup', 'g', function () { mod.remove(); return Promise.resolve(); }))]);
      }, function (e) {
        downloadBlob(blob, name); status('Gagal unggah — PDF diunduh ke komputer', 'err');
        alert('PDF sudah dibuat tetapi gagal diunggah (' + (e.message || 'kesalahan') + '). Salinannya diunduh ke komputer Anda. Pastikan Drive terhubung lalu coba lagi.');
      });
    }, function (e) { status('Gagal membuat PDF', 'err'); alert('Gagal membuat PDF: ' + (e && e.message || 'kesalahan') + '\nSebagai gantinya gunakan Unduh PDF lalu "📤 Unggah PDF".'); });
  }

  /* ---------- perbaikan ekspor Word: foto potret/lanskap dihitung ulang agar muat di kotaknya ---------- */
  function fixWordGallery(html) {
    var d = new DOMParser().parseFromString(html, 'text/html'), imgs = [].slice.call(d.querySelectorAll('.gal img'));
    var sp = d.querySelector('.ttd-space'); if (sp && sp.querySelector('img')) sp.style.textAlign = 'left';   // posisi gambar tanda tangan dihitung dari tepi kiri blok
    var tin = d.querySelector('.tin'), liveTin = document.querySelector('#doc .tin'), changed = !!sp;
    if (tin && liveTin) {   // Word tidak mengenal "fit-content": blok dijadikan tabel rata kanan selebar isi yang terukur di layar
      var N = Math.ceil(liveTin.getBoundingClientRect().width) + 6, al = tin.style.textAlign === 'center' ? 'center' : 'left';
      var tb = d.createElement('table'), tr = d.createElement('tr'), td = d.createElement('td');
      tb.setAttribute('align', 'right'); tb.setAttribute('width', String(N)); tb.setAttribute('cellpadding', '0'); tb.setAttribute('cellspacing', '0'); tb.style.cssText = 'width:' + N + 'px;border-collapse:collapse';
      td.setAttribute('align', al); td.style.textAlign = al; td.style.padding = '0';
      while (tin.firstChild) td.appendChild(tin.firstChild);
      tr.appendChild(td); tb.appendChild(tr); tin.parentNode.replaceChild(tb, tin);
      var im0 = sp && sp.querySelector('img');
      if (im0) { var off = Math.max(0, (Number(S.ttd.x) || 0) - Math.max(0, (Number(S.ttd.bw) || 270) - N)); im0.style.marginLeft = off + 'px'; }
      changed = true;
    }
    var wrapHtml = function () { return '<html ' + [].slice.call(d.documentElement.attributes).map(function (a) { return a.name + '="' + a.value.replace(/"/g, '&quot;') + '"'; }).join(' ') + '>' + d.documentElement.innerHTML + '</html>'; };
    if (!imgs.length) return changed ? wrapHtml() : html;
    var live = [].slice.call(document.querySelectorAll('#doc .gal img')), L = S.lamp, n = L.cols || 3, dim = pageDim();
    var cellW = Math.floor((dim[0] - 30) * 3.7795 / n - 10);                                  // lebar isi halaman (margin 1,5 cm) dibagi kolom
    var maxH = L.mode === 'asli' ? Math.floor((dim[1] - 40) * 3.7795 * 0.45) : Math.max(60, Number(L.h) || 145);
    imgs.forEach(function (im, i) {
      var src = live[i], nw = (src && src.naturalWidth) || 800, nh = (src && src.naturalHeight) || 600;
      var r = Math.min(cellW / nw, maxH / nh);
      im.setAttribute('width', String(Math.max(1, Math.round(nw * r)))); im.setAttribute('height', String(Math.max(1, Math.round(nh * r)))); im.removeAttribute('style');
    });
    [].slice.call(d.querySelectorAll('.gal .gb')).forEach(function (g) { g.removeAttribute('style'); g.setAttribute('align', 'center'); });
    [].slice.call(d.querySelectorAll('.gal td')).forEach(function (td) { td.setAttribute('align', 'center'); td.setAttribute('valign', 'top'); });
    return wrapHtml();
  }

  /* ---------- AI langsung di dalam halaman (tanpa pindah tab) ---------- */
  var GEM = 'https://generativelanguage.googleapis.com/v1beta/models/';
  function gemKey() { return lsGet(uk('gemkey')) || ''; }
  function gemModel() { return lsGet(uk('gemmodel')) || 'gemini-flash-latest'; }
  /** Menjalankan "Buat prompt AI" bawaan template tetapi menangkap isi prompt-nya, tanpa membuka ChatGPT. */
  function capturePrompt(fn) {
    var got = null, oo = window.open, oe = document.execCommand, cb = navigator.clipboard, own = false;
    window.open = function () { return null; };
    document.execCommand = function (c) { if (c === 'copy' && document.activeElement && document.activeElement.tagName === 'TEXTAREA') got = document.activeElement.value; return false; };
    if (cb) { try { cb.writeText = function (t) { if (got == null) got = t; return new Promise(function () {}); }; own = true; } catch (e) {} }
    try { (fn || window.buatPromptAI)(); } finally { window.open = oo; document.execCommand = oe; if (cb && own) { try { delete cb.writeText; } catch (e) {} } var t = $e('toast'); if (t) t.style.display = 'none'; }
    return fixPromptRhk6(got);
  }
  function geminiDirect(prompt) {
    return fetch(GEM + encodeURIComponent(gemModel()) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': gemKey() },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.6 } }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { st: r.status, j: j }; }); }, function () { throw { message: 'Tidak dapat menghubungi layanan AI. Periksa koneksi internet.' }; })
      .then(function (x) {
        if (x.st === 429) throw { message: 'Kuota gratis kunci Gemini Anda sedang penuh. Tunggu beberapa menit lalu coba lagi.' };
        var why = ''; try { why = String(x.j.error.message || '').replace(/AIza[0-9A-Za-z_\-]+/g, '***').slice(0, 160); } catch (e) {}
        if (x.st === 400 || x.st === 401 || x.st === 403) throw { message: 'Kunci Gemini ditolak Google' + (why ? ' (' + why + ')' : '') + '. Periksa kunci di menu Akun saya, atau buat kunci baru di AI Studio.' };
        if (x.st === 404) throw { message: 'Model AI "' + gemModel() + '" tidak ditemukan. Kosongkan kolom model di menu Akun saya.' };
        if (x.st >= 400) throw { message: 'Layanan AI sedang bermasalah (kode ' + x.st + '). Coba lagi nanti.' };
        var text = ''; try { text = x.j.candidates[0].content.parts.map(function (q) { return q.text || ''; }).join(''); } catch (e) {}
        if (!text.trim()) throw { message: 'AI tidak mengembalikan hasil. Coba ubah teks kegiatan lalu ulangi.' };
        return text;
      });
  }
  /** Kotak isian kunci Gemini pribadi (dipakai di menu Akun dan di jendela pengantar AI). */
  function aiKeyBox(after) {
    var m = msgBox(), inp = h('input', { id: 'ai_key', type: 'password', placeholder: 'Tempel kunci dari Google AI Studio', autocomplete: 'off' }), md = h('input', { id: 'ai_model', type: 'text', placeholder: 'Model (boleh dikosongkan)', value: lsGet(uk('gemmodel')) || '' });
    if (gemKey()) inp.value = '••••••••••••••••';
    var box = h('div', {},
      h('p', { class: 's erhk-warn' }, 'Privasi: teks kegiatan yang Anda tulis dikirim ke layanan Google Gemini. Tulis anak dengan INISIAL; jangan memuat nama lengkap, alamat, nomor identitas, atau diagnosis/kondisi kesehatan.'),
      h('p', { class: 's' }, 'Dengan kunci ini, tombol "Buat dengan AI" bekerja langsung di halaman dan memakai kuota gratis Google milik Anda sendiri. Kunci hanya disimpan di browser ini, tidak dikirim ke server EasyRHK.'),
      h('p', { class: 's' }, '1) Buka ', h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener' }, 'aistudio.google.com/apikey'), ' dan masuk dengan akun Google. 2) Klik "Create API key". 3) Salin kuncinya, tempel di bawah.'),
      inp, md, h('div', { class: 'row' },
        btn('Simpan kunci', '', function () {
          var v = inp.value.trim(); if (!v || /^•+$/.test(v)) { showMsg(m, gemKey() ? 'Kunci sudah tersimpan.' : 'Tempel kuncinya dulu.', !!gemKey()); return Promise.resolve(); }
          if (!/^[A-Za-z0-9_.\-]{20,100}$/.test(v)) { showMsg(m, 'Bentuk kunci tidak dikenali. Salin ulang seluruh kunci dari AI Studio.', false); return Promise.resolve(); }
          lsSet(uk('gemkey'), v); lsSet(uk('gemmodel'), md.value.trim()); inp.value = '••••••••••••••••'; showMsg(m, 'Kunci tersimpan di browser ini ✓', true);
          if (after) after(); return Promise.resolve();
        }),
        btn('Hapus kunci', 'g', function () { lsDel(uk('gemkey')); inp.value = ''; showMsg(m, 'Kunci dihapus dari browser ini.', true); return Promise.resolve(); })), m);
    return box;
  }
  function aiIntro() {
    var mod = modal([h('button', { class: 'erhk-x', onclick: function () { mod.remove(); } }, '×'), h('h2', {}, 'Aktifkan AI langsung'),
      h('p', { class: 's' }, E.aiShared === false || !E.session ? 'Fitur ini perlu kunci Gemini gratis milik Anda.' : 'Pengelola belum mengaktifkan AI bersama, jadi pakai kunci Gemini gratis milik Anda.'),
      aiKeyBox(function () { mod.remove(); aiLangsung(); })]);
  }
  /** Pemberitahuan privasi sekali per sesi tab sebelum teks dikirim ke Google Gemini. */
  function aiNotice() {
    if (ssGet('easyrhk_ai_notice') === '1') return true;
    var okk = confirm('Privasi AI\n\nTeks kegiatan yang Anda tulis akan DIKIRIM ke layanan Google Gemini untuk disusun.\n\n• Tulis anak dengan INISIAL, bukan nama lengkap.\n• Jangan menulis alamat, nomor identitas, atau diagnosis/kondisi kesehatan.\n\nLanjutkan?');
    if (okk) ssSet('easyrhk_ai_notice', '1'); return okk;
  }
  function aiLangsung() {
    var useOwn = !!gemKey(), useShared = !useOwn && !!E.aiShared && !!E.session && !E.local;
    if (!useOwn && !useShared) { aiIntro(); return; }
    var prompt = capturePrompt(); if (!prompt) return;   // template sudah menampilkan peringatan bila kegiatan kosong
    if (!aiNotice()) return;
    var b = $e('erhkAiBtn'), old = b ? b.textContent : ''; if (b) { b.disabled = true; b.textContent = '⏳ AI sedang menyusun…'; }
    status('AI sedang menyusun…', '');
    (useOwn ? geminiDirect(prompt) : api('aiGenerate', { prompt: prompt }).then(function (d) { return d.text; })).then(function (text) {
      $e('aiHasil').value = text; status('', ''); window.terapkanAI();
    }, function (e) { status('', ''); alert((e && e.message) || 'AI gagal. Coba lagi.'); }).then(function () { if (b) { b.disabled = false; b.textContent = old; } });
  }

  /* ---------- RHK 6: Tugas tambahan (Wali Asuh) ---------- */
  var RHK6 = {
    keg: 'RHK 6. Tugas tambahan yang melekat pada pelaksanaan tugas pokok sesuai dengan beban kerja Wali Asuh',
    grup: { kode: 'RHK 6', judul: 'Tugas tambahan yang melekat pada pelaksanaan tugas pokok sesuai dengan beban kerja Wali Asuh', fokus: 'Penugasan kedinasan di luar pendampingan rutin',
      tip: 'Digunakan untuk penugasan kedinasan atau kegiatan di luar pendampingan rutin peserta didik, misalnya pelatihan, rapat, atau tugas dari pimpinan. Cantumkan dasar penugasan (surat tugas atau perintah pimpinan) dan hanya yang benar-benar dilakukan.',
      items: [
        { judul: 'Pelatihan, bimbingan teknis, atau rapat', teks: 'Mengikuti [nama kegiatan] sebagai bagian dari penugasan dan peningkatan kompetensi dalam pelaksanaan tugas Wali Asuh.' },
        { judul: 'Mendampingi kegiatan sekolah di luar jam asuh', teks: 'Melaksanakan pendampingan atau pengamanan pada kegiatan [nama kegiatan] sesuai penugasan pimpinan.' },
        { judul: 'Penugasan kedinasan dari pimpinan', teks: 'Melaksanakan penugasan dari pimpinan berupa [uraian tugas] dan melaporkan pelaksanaannya.' },
        { judul: 'Administrasi dan pelaporan', teks: 'Menyusun atau melengkapi [dokumen/data/laporan] sebagai bagian dari penugasan.' },
        { judul: 'Penerimaan tamu atau kunjungan', teks: 'Membantu pelaksanaan [kegiatan] yang berkaitan dengan kunjungan atau tamu sekolah sesuai penugasan.' }] },
    nar: {
      judul: 'LAPORAN TUGAS TAMBAHAN YANG MELEKAT PADA PELAKSANAAN TUGAS POKOK SESUAI DENGAN BEBAN KERJA WALI ASUH',
      gambaran: 'Selain pendampingan rutin peserta didik, Wali Asuh dapat menerima penugasan tambahan dari pimpinan dan melaksanakan kegiatan kedinasan yang berkaitan dengan tugas pokok serta kebutuhan Sekolah Rakyat. Pelaksanaan tugas tambahan disesuaikan dengan dasar penugasan, waktu, dan beban kerja pada saat kegiatan berlangsung.',
      maksud: 'Kegiatan ini dimaksudkan untuk mendokumentasikan pelaksanaan tugas tambahan yang diberikan kepada Wali Asuh. Tujuannya adalah memastikan penugasan terlaksana sesuai ketentuan, mendukung kelancaran kegiatan sekolah, dan dapat dipertanggungjawabkan.',
      ruang: 'Ruang lingkup meliputi penerimaan penugasan, persiapan, pelaksanaan kegiatan [sebutkan jenis tugas], serta pelaporan hasil kepada pimpinan sesuai kegiatan yang dilaksanakan.',
      kegiatan: 'Wali Asuh melaksanakan tugas tambahan berupa [sebutkan kegiatan] berdasarkan [surat tugas/arahan pimpinan, sebutkan nomor atau tanggal jika ada] pada [hari/tanggal] pukul [..] s.d. [..] WIB di [tempat]. Pelaksanaan meliputi [uraikan tindakan yang benar-benar dilakukan] serta [koordinasi atau pelaporan kepada pihak terkait apabila dilakukan].',
      hasil: 'Tugas tambahan telah dilaksanakan melalui [sebutkan kegiatan]. Hasil yang dapat dibuktikan yaitu [uraikan keluaran nyata, misalnya kegiatan terlaksana, dokumen tersusun, atau materi diikuti]. Kendala atau tindak lanjut: [isi jika ada, hapus jika tidak ada].',
      kesimpulan: 'Secara keseluruhan, tugas tambahan berupa [sebutkan kegiatan] telah dilaksanakan sesuai penugasan. Pelaksanaan tugas ini menjadi bagian dari dukungan Wali Asuh terhadap kegiatan Sekolah Rakyat di luar pendampingan rutin.',
      ket: 'Pelaksanaan tugas tambahan Wali Asuh berupa [nama kegiatan] pada [hari/tanggal], sebagaimana tampak pada dokumentasi.' },
    fokusAI: 'Catat dasar penugasan (surat tugas atau perintah pimpinan) hanya jika diberikan, jenis tugas, waktu dan tempat, tindakan yang benar-benar dilakukan, serta keluaran nyata. Jangan mengarang nomor surat, tanggal, atau hasil.',
    panduan: ['Tugas kedinasan atau di luar pendampingan rutin', 'RHK 6']
  };
  /** Menambahkan RHK 6 ke sebuah template jabatan Wali Asuh. Hanya MENAMBAH; tidak mengubah isi yang sudah ada. */
  function addRhk6(tpl) {
    if (!tpl || typeof tpl !== 'object') return false; var ch = false;
    if (Array.isArray(tpl.keg) && !tpl.keg.some(function (k) { return String(k).indexOf('RHK 6.') === 0; })) { tpl.keg.push(RHK6.keg); ch = true; }
    if (Array.isArray(tpl.rhk) && !tpl.rhk.some(function (g) { return g && g.kode === 'RHK 6'; })) { tpl.rhk.push(JSON.parse(JSON.stringify(RHK6.grup))); ch = true; }
    if (tpl.nar && typeof tpl.nar === 'object') Object.keys(RHK6.nar).forEach(function (f) {
      if (Array.isArray(tpl.nar[f]) && !tpl.nar[f].some(function (x) { return x && x.l === 'RHK 6'; })) { tpl.nar[f].push({ l: 'RHK 6', t: RHK6.nar[f] }); ch = true; }
    });
    return ch;
  }
  /** Pengguna lama: tambahkan RHK 6 satu kali saja (bendera S.rhk6), agar RHK 6 yang sengaja dihapus tidak muncul lagi. */
  function migrateRhk6() {
    if (KIND !== 'rhk' || !S || S.rhk6 === 1) return false;
    S.rhk6 = 1; var ch = false;
    if (S.roleTpls && S.roleTpls.waliAsuh) ch = addRhk6(S.roleTpls.waliAsuh);
    if (S.role === 'waliAsuh' && S.tpl && S.tpl !== (S.roleTpls || {}).waliAsuh) ch = addRhk6(S.tpl) || ch;
    return ch;
  }
  /** Petunjuk AI khusus RHK 6 (menggantikan kalimat bawaan template untuk RHK yang tidak dikenalnya). */
  function fixPromptRhk6(p) {
    if (p == null || !S || S.rhk !== 'RHK 6') return p;
    return p.replace('Fokus pengisian khusus RHK: Sesuaikan uraian dengan kegiatan yang benar-benar dilakukan dan RHK jabatan.', 'Fokus pengisian khusus RHK: ' + RHK6.fokusAI)
            .replace('Pastikan isi sesuai RHK jabatan yang dipilih dan jangan mencampurkan tugas jabatan lain.', 'Pastikan isi sesuai tugas tambahan yang diberikan dan tidak mengarang dasar penugasan.');
  }

  /* ---------- kait ke v17 ---------- */
  /** Memberi tahu bila ada versi baru di server (berkas version.json). Diam saja bila berkasnya tidak ada / tidak bisa dibaca. */
  function cmpVer(a, b) { a = String(a).split('.').map(Number); b = String(b).split('.').map(Number); for (var i = 0; i < 3; i++) { var d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0 ? 1 : -1; } return 0; }
  function checkUpdate() {
    if (!window.fetch || $e('erhkUpd')) return;
    fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      var v = j && (j.version || j.v); if (!v || !/^\d+\.\d+\.\d+$/.test(v) || cmpVer(v, APP_VERSION) <= 0 || $e('erhkUpd')) return;
      document.body.appendChild(h('div', { id: 'erhkUpd', class: 'erhk-upd' }, 'Ada versi baru EasyRHK (' + v + '). Simpan pekerjaan Anda, lalu ',
        h('button', { type: 'button', onclick: function () { location.reload(); } }, 'muat ulang'), h('button', { type: 'button', class: 'x', title: 'Tutup', onclick: function () { var x = $e('erhkUpd'); if (x) x.remove(); } }, '×')));
    }).catch(function () {});
  }

  /** Laporan harian: kumpulan uraian per tanggal untuk ditempel ke eKinerja. Hanya memakai teks yang sudah Anda tulis di kolom Rincian. */
  function ringkasKalimat(t, max) {
    t = String(t || '').replace(/\s+/g, ' ').trim(); if (!max || t.length <= max) return { text: t, cut: false };
    var sent = t.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [t], out = '';
    for (var i = 0; i < sent.length; i++) { if ((out + sent[i]).trim().length > max) break; out += sent[i]; }
    out = out.trim(); if (out) return { text: out, cut: true };
    var w = t.slice(0, max - 1), sp = w.lastIndexOf(' '); return { text: (sp > 20 ? w.slice(0, sp) : w).replace(/[,;:\s]+$/, '') + '…', cut: true };
  }
  function tglId(ds) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : (ds || ''); }
  function salinTeks(t) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).then(function () { return true; }, function () { return legacyCopy(t); }); } catch (e) {}
    return Promise.resolve(legacyCopy(t));
  }
  function legacyCopy(t) { var a = document.createElement('textarea'); a.value = t; a.style.position = 'fixed'; a.style.opacity = '0'; document.body.appendChild(a); a.select(); var ok = false; try { ok = document.execCommand('copy'); } catch (e) {} a.remove(); return ok; }
  function uraianEkinerja() {
    var rows = (S.rows || []).filter(function (r) { return String(r.rinc || '').trim(); });
    var m = msgBox(), list = h('div', { class: 'erhk-ur' }), lim = h('select', { id: 'urLim' }, [['0', 'Tanpa batas (teks lengkap)'], ['250', 'Maks. 250 karakter'], ['500', 'Maks. 500 karakter'], ['1000', 'Maks. 1000 karakter']].map(function (o) { return h('option', { value: o[0] }, o[1]); }));
    var mod = modal([h('button', { class: 'erhk-x', onclick: function () { mod.remove(); } }, '×'), h('h2', {}, 'Uraian untuk eKinerja'),
      h('p', { class: 's' }, 'Teks diambil dari kolom Rincian laporan harian Anda, tanpa menambah isi baru. Periksa kembali sebelum menempel ke eKinerja, dan sesuaikan dengan batas karakter di sana.'),
      h('div', { class: 'row' }, h('label', { for: 'urLim' }, 'Panjang uraian:'), lim, btn('Salin semua', '', function () { return salinTeks(rows.map(line).join('\n\n')).then(function (ok) { showMsg(m, ok ? 'Semua uraian disalin ✓' : 'Gagal menyalin. Salin satu per satu.', ok); }); })), m, list], true);
    function item(r) { var k = /^RHK\s*\d+/i.exec(r.keg || ''); var u = ringkasKalimat(r.rinc, Number(lim.value)); return { tgl: tglId(r.date), rhk: k ? k[0].toUpperCase().replace(/\s+/, ' ') : '(RHK belum dipilih)', text: u.text, cut: u.cut }; }
    function line(r) { var i = item(r); return i.tgl + ' — ' + i.rhk + '\n' + i.text; }
    function draw() {
      list.innerHTML = '';
      if (!rows.length) { list.appendChild(h('p', { class: 's' }, 'Belum ada baris yang rinciannya terisi.')); return; }
      rows.forEach(function (r) {
        var i = item(r);
        list.appendChild(h('div', { class: 'ur-i' }, h('div', { class: 'ur-h' }, h('b', {}, i.tgl), ' · ', i.rhk, ' · ', String(i.text.length) + ' karakter' + (i.cut ? ' (diringkas: kalimat awal saja)' : '')),
          h('div', { class: 'ur-t' }, i.text), btn('Salin', 'g', function () { return salinTeks(i.text).then(function (ok) { showMsg(m, ok ? 'Uraian ' + i.tgl + ' disalin ✓' : 'Gagal menyalin.', ok); }); })));
      });
    }
    lim.addEventListener('change', draw); draw();
  }

  function hook() {
    checkUpdate(); setInterval(checkUpdate, 30 * 60000);
    var bp = document.querySelector('#bar button[onclick*="buatPromptAI"]');
    if (bp && bp.parentNode) {
      bp.parentNode.insertBefore(h('button', { class: 'b', id: 'erhkAiBtn', type: 'button', onclick: aiLangsung, title: 'AI menyusun isi langsung di halaman ini, tanpa pindah ke ChatGPT' }, '⚡ Buat dengan AI'), bp);
      bp.textContent = 'Salin prompt (ChatGPT)'; bp.className = 'b s';
    }
    var origSave = window.save;
    window.save = function () { var r = origSave.apply(this, arguments); onSave(); return r; };
    var origRender = window.render;
    window.render = function () { origRender.apply(this, arguments); syncDestSel(); };
    var origWord = window.buildWord;
    if (KIND === 'rhk') window.buildWord = function () { var html = origWord.apply(this, arguments); try { return fixWordGallery(html); } catch (e) { return html; } };
    window.addEventListener('afterprint', function () { if (E.session && E.driveOn) say('Mau PDF langsung masuk Drive tanpa unduh? Pakai tombol "📤 PDF teks → Drive" di bilah atas.'); });
    /* Blok tanda tangan: blok tetap di kanan, isinya (tanggal, nama, NIP) rata tengah atau rata kiri.
       Nilai lama (r/c/l) tetap dipakai apa adanya. Laporan lama yang masih "r" (bawaan) dipindah ke "rc" sekali saja. */
    if (KIND === 'harian') {   // laporan harian: perataan tanda tangan sudah ada di templatnya sendiri
      var aiB = $e('erhkAiBtn');
      if (aiB && aiB.parentNode) aiB.parentNode.insertBefore(h('button', { class: 'b s', id: 'erhkUrBtn', type: 'button', onclick: uraianEkinerja, title: 'Kumpulan uraian per tanggal untuk ditempel ke eKinerja' }, '📋 Uraian eKinerja'), aiB);
      window.addEventListener('beforeunload', function () { if (E.dirty && E.session) { try { save(); } catch (e) {} } });
      return;
    }
    /* RHK 6: bagian dari template Wali Asuh. Isinya tidak mengikuti shift, jadi memakai narasi template (bukan narasi per-shift). */
    try {
      addRhk6(DEFTPL);
      if (typeof PANDUAN !== 'undefined' && !PANDUAN.some(function (r) { return r[1] === 'RHK 6'; })) PANDUAN.push(RHK6.panduan.slice());
      var origShiftNar = window.asuhShiftNarrative;
      if (typeof origShiftNar === 'function') window.asuhShiftNarrative = function (kode) { return kode === 'RHK 6' ? null : origShiftNar.apply(this, arguments); };
      var origPrompt = window.buatPromptAI;
      window.buatPromptAI = function () {
        if (!S || S.rhk !== 'RHK 6') return origPrompt.apply(this, arguments);
        var p = fixPromptRhk6(capturePrompt(origPrompt)); if (p == null) return;
        var box = document.createElement('textarea'); box.value = p; document.body.appendChild(box); box.select(); try { document.execCommand('copy'); } catch (e) {} box.remove();
        try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(p).catch(function () {}); } catch (e) {}
        window.open('https://chatgpt.com/', '_blank', 'noopener'); toast('✓ Prompt disalin. Tempel di ChatGPT pada tab baru.', 3000);
      };
    } catch (e) {}
    var sel = $e('ttdAl');
    if (sel) { sel.innerHTML = ''; [['rl', 'Blok di kanan · nama & NIP sejajar kiri (disarankan)'], ['rc', 'Blok di kanan · nama & NIP rata tengah'], ['r', 'Rata kanan (bawaan lama)'], ['c', 'Blok di tengah'], ['l', 'Blok di kiri']].forEach(function (o) { sel.appendChild(h('option', { value: o[0] }, o[1])); }); }
    var origTtd = window.ttdHTML;
    window.ttdHTML = function () {
      var html = origTtd.apply(this, arguments), a = S.ttd && S.ttd.al;
      if (a !== 'rc' && a !== 'rl') return html;
      /* Isi blok (tanggal, nama, NIP) dibungkus kotak selebar baris terpanjang dan menempel ke kanan,
         lalu semua baris di dalamnya rata tengah (rc) atau rata kiri (rl): rapi otomatis, berapa pun panjang nama. */
      var spacer = '<div class="no-print" style="height:0"></div>', i = html.indexOf(spacer);
      if (i < 0) return html;
      html = html.slice(0, i + spacer.length) + '<div class="tin" style="text-align:' + (a === 'rc' ? 'center' : 'left') + '">' + html.slice(i + spacer.length);
      var end = html.indexOf('<div class="sg"'); if (end < 0) end = html.lastIndexOf('</div>');
      return html.slice(0, end) + '</div>' + html.slice(end);
    };
    var origLoad = window.load;
    function migrateTtd() { if (S && S.ttd && S.ttd.v3 !== 1) { S.ttd.v3 = 1; if (!S.ttd.al || S.ttd.al === 'r' || S.ttd.al === 'rc') { S.ttd.al = 'rl'; return true; } } return false; }
    window.load = function () { origLoad.apply(this, arguments); migrateTtd(); migrateRhk6(); };
    var m6 = migrateRhk6(), mt = migrateTtd();
    if (m6) { try { initRhkSel(); save(); } catch (e) {} }
    if (m6 || mt) render();
    var origReset = window.resetSemua;
    window.resetSemua = function () { origReset.apply(this, arguments); if (S && S.erhk) { delete S.erhk; } };
    window.addEventListener('beforeunload', function () { if (E.dirty && E.session) { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} } });
  }
  function boot() {
    hook(); setFavicon(); renderBar(); if (KIND === 'harian') document.title = document.title.replace(/^(?!EasyRHK)/, 'EasyRHK · ');
    var saved = null; try { saved = JSON.parse(lsGet('easyrhk_session') || 'null'); } catch (e) {}
    if (CFG.API_URL && saved && saved.token) {
      E.session = saved;
      api('me').then(function (d) { E.session.user = d.user; E.settings = d.settings || {}; lsSet('easyrhk_session', JSON.stringify(E.session)); afterLogin(false); }, function () { E.session = null; lsDel('easyrhk_session'); authScreen(); });
      // layar penutup sementara sesi diperiksa
      var cover = h('div', { id: 'erhkAuth', class: 'erhk-cover' }, h('div', { class: 'erhk-card' }, h('h2', {}, 'EasyRHK'), h('p', { class: 's' }, 'Memeriksa sesi…')));
      document.body.appendChild(cover); var iv = setInterval(function () { if (E.session && $e('erhkBar') && $e('erhkSt') && $e('erhkSt').textContent) { cover.remove(); clearInterval(iv); } else if (!E.session) { cover.remove(); clearInterval(iv); } }, 150);
    } else authScreen();
  }
  E.version = APP_VERSION; E._test = { makePdfBlob: makePdfBlob, externalize: externalize, hydrate: hydrate, ensureFolders: ensureFolders, syncNow: syncNow };
  boot();
})();
