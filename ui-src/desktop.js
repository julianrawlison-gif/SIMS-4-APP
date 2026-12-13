  // ===================== desktop app (Tauri) — inactive on the website =====================
  let dirs = {}, modsRoot = null, watching = false, checkedOnce = false, qItemsCache = [];
  const pending = new Map(); // download path -> { d, t, ext, inner }
  const QKEY = 'sims4modscanner.quarantine', DKEY = 'sims4modscanner.dismissed';
  const invoke = DESKTOP ? window.__TAURI__.core.invoke : null;
  const T = window.__TAURI__ || {};

  class DiskFile { // looks enough like a browser File for the scan engine, but reads from disk
    constructor(e) { this.abs = e.abs; this.size = e.size; this.lastModified = e.mtime; this.name = e.path.split('/').pop(); }
    slice(s = 0, e = this.size) {
      const st = Math.max(0, Math.min(s, this.size)), en = Math.max(st, Math.min(e, this.size));
      return { arrayBuffer: () => invoke('read_range', { path: this.abs, start: st, len: en - st }) };
    }
    arrayBuffer() { return this.slice(0, this.size).arrayBuffer(); }
    sha256() { return invoke('sha256_file', { path: this.abs }); }
  }

  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || '') ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const qlog = () => load(QKEY, []);
  const dirOf = (rel) => rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '(top of Mods)';
  const qdir = () => invoke('quarantine_dir', { modsRoot, date: new Date().toISOString().slice(0, 10) });
  const goUpdates = () => { tab = 'updates'; if (R) render(); };

  function toast(msg, err, actions = []) {
    const el = document.createElement('div'); el.className = 'toast' + (err ? ' err' : '');
    el.innerHTML = `<div>${esc(msg)}</div>` + (actions.length ? `<div class="row-btns">${actions.map((a, i) => `<button data-i="${i}">${esc(a[0])}</button>`).join('')}<button data-x>Close</button></div>` : '');
    el.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => { el.remove(); actions[+b.dataset.i][1](); });
    const x = el.querySelector('[data-x]'); if (x) x.onclick = () => el.remove();
    $('toasts').appendChild(el); setTimeout(() => el.remove(), actions.length ? 20000 : 7000);
  }
  const reveal = (p) => T.opener.revealItemInDir(p).catch((e) => toast('Couldn\'t open the folder: ' + e, true));

  async function desktopInit() {
    document.querySelectorAll('.dt-only').forEach((e) => e.classList.remove('hide'));
    $('dropHint').classList.add('hide');
    document.querySelector('.sub').textContent = 'Finds duplicate, outdated, broken and clashing mods, moves them to quarantine, and installs the updates you download.';
    try { dirs = await invoke('default_dirs'); } catch { dirs = {}; }
    $('pickBtn').addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        const d = await T.dialog.open({ directory: true, multiple: false, defaultPath: dirs.mods || undefined, title: 'Choose your Sims 4 Mods folder' });
        if (d) scanDir(Array.isArray(d) ? d[0] : d);
      } catch (err) { toast('Couldn\'t open the folder picker: ' + err, true); }
    });
    if (dirs.mods) {
      const b = document.createElement('button'); b.className = 'primary'; b.textContent = 'Scan my Mods folder'; b.onclick = () => scanDir(dirs.mods);
      $('pickBtn').before(b); $('pickBtn').classList.remove('primary'); $('pickBtn').textContent = 'Choose another folder…';
      const p = document.createElement('p'); p.style.fontSize = '13px'; p.textContent = 'Found your Mods folder: ' + dirs.mods;
      $('drop').querySelector('.row-btns').after(p);
    }
    // Links open in the normal web browser.
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[target="_blank"]');
      if (a) { e.preventDefault(); T.opener.openUrl(a.href).catch(() => toast('Couldn\'t open ' + a.href, true)); }
    });
    $('dmGo').onclick = doQuarantine;
    $('dmCancel').onclick = () => $('dmodal').style.display = 'none';
    if (dirs.downloads) {
      try { await T.event.listen('download-ready', (ev) => handleDownload(ev.payload, false)); await invoke('watch_downloads', { dir: dirs.downloads }); watching = true; }
      catch (err) { console.warn('Downloads watcher unavailable', err); }
    }
  }

  async function scanDir(dir, keepTab) {
    keepTab = keepTab && dir === modsRoot;
    modsRoot = dir;
    $('prog').classList.remove('hide'); $('progTxt').textContent = 'Listing files…'; $('progBar').style.width = '0';
    let list;
    try { list = await invoke('list_files', { root: dir }); }
    catch (err) { $('prog').classList.add('hide'); toast(String(err), true); return; }
    isDemo = false;
    await run(list.map((e) => ({ path: e.path, file: new DiskFile(e) })), keepTab);
    // After-scan checks run one at a time in the background, so the window stays usable.
    (async () => {
      try { await loadDesktopLogs(false); await startLogWatch(); } catch (err) { console.warn('log check failed', err); }
      if (!checkedOnce && dirs.downloads) { checkedOnce = true; try { await checkDownloads(true); } catch (err) { console.warn('downloads check failed', err); } }
    })();
  }

  // ---------- quarantine ----------
  async function desktopQuarantine() {
    if (!modsRoot || isDemo) return toast('Scan your real Mods folder first — the sample folder can\'t be moved.', true);
    const bytes = [...sel].reduce((s, id) => s + R.files[id].size, 0);
    const q = await qdir();
    $('dmText').innerHTML = `Move <b>${sel.size}</b> file(s) (${fmtSize(bytes)}) out of your Mods folder into:<br><code>${esc(q)}</code>`;
    $('dmodal').style.display = 'flex';
  }
  async function moveToQuarantine(files, reason) {
    const q = await qdir();
    const res = await invoke('move_files', { fromRoot: modsRoot, toRoot: q, rels: files.map((f) => f.rel) });
    const ok = res.filter((r) => r.ok), byRel = new Map(files.map((f) => [f.rel, f]));
    if (ok.length) {
      const l = qlog();
      l.push({ when: Date.now(), qdir: q, modsRoot, reason, items: ok.map((r) => { const f = byRel.get(r.rel);
        return { rel: r.rel, dest: r.dest, name: f.name, ext: f.ext, norm: f.norm, size: f.size, mtime: f.mtime,
          extraCopy: f.id != null && R && (R.dupOf.has(f.id) || R.containedIds.has(f.id)) }; }) });
      store(QKEY, l.slice(-50));
    }
    return { ok, failed: res.filter((r) => !r.ok), q };
  }
  async function doQuarantine() {
    $('dmodal').style.display = 'none';
    const files = [...sel].map((id) => R.files[id]);
    const { ok, failed } = await moveToQuarantine(files, 'quarantine');
    sel.clear();
    toast(`Moved ${ok.length} file(s) to quarantine.` + (failed.length ? ` ${failed.length} couldn't be moved (${failed[0].error}).` : ''), !!failed.length && !ok.length,
      ok.length ? [['Open folder', () => reveal(ok[0].dest)], ['Undo', undoLast]] : []);
    scanDir(modsRoot, true);
  }
  async function undoLast() {
    const l = qlog(); const last = l.pop();
    if (!last) return toast('Nothing to undo.');
    const res = await invoke('move_files', { fromRoot: last.qdir, toRoot: last.modsRoot, rels: last.items.map((i) => i.rel) });
    const back = new Set(res.filter((r) => r.ok).map((r) => r.rel));
    const left = last.items.filter((i) => !back.has(i.rel));
    if (left.length) l.push({ ...last, items: left });
    store(QKEY, l);
    toast(`Restored ${back.size} file(s) to your Mods folder.` + (left.length ? ` ${left.length} weren't found in quarantine.` : ''), !back.size);
    if (modsRoot) scanDir(modsRoot, true);
  }
  function markUpdated(rel) {
    const l = qlog();
    l.forEach((b) => b.modsRoot === modsRoot && b.items.forEach((i) => { if (i.rel === rel) i.updated = true; }));
    store(QKEY, l);
  }

  // ---------- updates from the Downloads folder ----------
  function targets() {
    const flagged = new Set(updateIds()); const t = [];
    if (R) R.files.forEach((f) => { if ((f.kind === 'package' || f.kind === 'script') && f.cls !== 'broken')
      t.push({ name: f.name, ext: f.ext, norm: f.norm, rel: f.rel, size: f.size, mtime: f.mtime, inMods: true, flagged: flagged.has(f.id) }); });
    qlog().forEach((b) => b.modsRoot === modsRoot && b.items.forEach((i) => { if (!i.updated && !i.extraCopy) t.push({ ...i, inMods: false, flagged: true }); }));
    return t;
  }
  async function handleDownload(d, quiet, tgts) {
    if (!modsRoot || !R) return;
    const key = d.path + '|' + d.mtime;
    if (pending.has(d.path) || load(DKEY, []).includes(key)) return;
    const ext = d.name.split('.').pop().toLowerCase();
    const archive = ['zip', 'rar', '7z'].includes(ext);
    let inner = [];
    if (ext === 'zip' && d.size < 500e6) { try { inner = await invoke('zip_entries', { path: d.path }); } catch { inner = []; } }
    const cands = (ext === 'zip' ? inner : archive ? [] : [d.name]).map((n) => ({ ext: n.split('.').pop().toLowerCase(), norm: Core.normName(n) }));
    const zipNorm = archive ? Core.normName(d.name.replace(/\.(zip|rar|7z)$/i, '')) : '';
    let best = null;
    for (const t of (tgts || targets())) {
      if (!t.norm || t.norm.length < 4) continue;
      const hit = cands.some((c) => c.ext === t.ext && c.norm === t.norm) || (archive && zipNorm === t.norm);
      if (!hit) continue;
      if (t.inMods && (d.mtime <= t.mtime || (t.name === d.name && t.size === d.size))) continue; // not newer than what's installed
      if (!best || (t.flagged && !best.flagged) || (!t.inMods && best.inMods)) best = t;
    }
    if (!best) return;
    pending.set(d.path, { d, t: best, ext, inner, key });
    if (!quiet) toast(`New download: ${d.name} looks like an update for ${best.name}.`, false, [['Review & install', goUpdates]]);
    if (R && !quiet) render();
  }
  async function checkDownloads(quiet) {
    if (!dirs.downloads) return toast('Couldn\'t find your Downloads folder.', true);
    let list = [];
    try { list = await invoke('recent_downloads', { dir: dirs.downloads, days: 30 }); } catch (err) { return toast(String(err), true); }
    const before = pending.size;
    const tgts = targets(); // build once, not once per download
    for (const d of list) await handleDownload(d, true, tgts);
    const n = pending.size - before;
    if (n) toast(`Found ${n} mod update(s) in your Downloads folder.`, false, [['Review & install', goUpdates]]);
    else if (!quiet) toast('No new mod updates in your Downloads folder from the last 30 days.');
    if (R) render();
  }
  function dismiss(path) {
    const p = pending.get(path); if (!p) return;
    const l = load(DKEY, []); l.push(p.key); store(DKEY, l.slice(-500));
    pending.delete(path); render();
  }
  async function installPending(path, btn) {
    const p = pending.get(path); if (!p) return;
    const { d, t } = p;
    btn.disabled = true; btn.textContent = 'Installing…';
    let movedOld = false;
    try {
      if (t.inMods) {
        const f = R.files.find((x) => x.rel === t.rel) || t;
        const r = await moveToQuarantine([f], 'replaced by update');
        if (!r.ok.length) throw new Error('couldn\'t move the old version (' + (r.failed[0] && r.failed[0].error) + ')');
        movedOld = true;
      }
      markUpdated(t.rel);
      let destRel = t.rel.includes('/') ? t.rel.slice(0, t.rel.lastIndexOf('/')) : '';
      const hasScript = /\.ts4script$/i.test(d.name) || p.inner.some((n) => /\.ts4script$/i.test(n));
      if (hasScript && destRel.includes('/')) destRel = destRel.split('/')[0]; // script mods only load 1 folder deep
      const installed = await invoke('install_update', { src: d.path, modsRoot, destRel });
      const l = load(DKEY, []); l.push(p.key); store(DKEY, l.slice(-500));
      pending.delete(path);
      toast(`Installed ${installed.length} file(s) from ${d.name}.` + (movedOld ? ' The old version is in quarantine.' : ''), false, [['Show in folder', () => reveal(installed[0])]]);
      scanDir(modsRoot, true);
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Install';
      toast('Install failed: ' + (err.message || err) + (movedOld ? ' The old version was moved to quarantine — use Undo there if you need it back.' : ''), true,
        movedOld ? [['Undo move', undoLast]] : []);
      if (movedOld) scanDir(modsRoot, true);
    }
  }

  function desktopUpdatesHtml() {
    if (!modsRoot) return '';
    const p = [...pending.values()];
    qItemsCache = qlog().filter((b) => b.modsRoot === modsRoot).flatMap((b) => b.items.filter((i) => !i.updated && !i.extraCopy).map((i) => ({ ...i, when: b.when })));
    let html = `<div class="row-btns" style="justify-content:flex-start;margin:0 0 12px;align-items:center"><button id="chkDl">Check Downloads folder now</button>
      <span class="explain" style="margin:0">${watching ? 'Watching your Downloads folder — download an update in your browser and it appears here.' : ''}</span></div>`;
    if (p.length) html += `<div class="group pending"><h3>Ready to install from Downloads (${p.length})</h3>${p.map(({ d, t, ext }) => `<div class="item"><span></span>
      <div><div class="name">${esc(d.name)}</div><div class="path">Replaces ${esc(t.name)} ${t.inMods ? '— the old version moves to quarantine' : '(already in quarantine)'} · installs to ${esc(dirOf(t.rel))}</div>
      ${ext === 'rar' || ext === '7z' ? '<div class="note">Extract this with 7-Zip or WinRAR first — the extracted file will show up here.</div>' : ''}</div>
      <div class="meta">${fmtSize(d.size)}<br>${fmtDate(d.mtime)}<br><button class="ubtn saved" data-install="${esc(d.path)}">Install</button> <button class="ubtn" data-dismiss="${esc(d.path)}">Dismiss</button></div></div>`).join('')}</div>`;
    if (qItemsCache.length) html += `<div class="group"><h3>In quarantine, waiting for an update (${qItemsCache.length})</h3>${qItemsCache.slice(0, CAP).map((i, k) => `<div class="item"><span></span>
      <div><div class="name">${esc(i.name)}</div><div class="path">${esc(i.rel)}</div>${getLink(i) ? `<div class="note">Saved page: ${esc(getLink(i))}</div>` : ''}</div>
      <div class="meta">${fmtSize(i.size)}<br>moved ${fmtDate(i.when)}<br><button class="ubtn ${getLink(i) ? 'saved' : ''}" data-qupd="${k}">${getLink(i) ? 'Mod page ↗' : 'Find update'}</button></div></div>`).join('')}</div>`;
    return html;
  }
  function bindDesktopTab() {
    const c = $('chkDl'); if (c) c.onclick = () => checkDownloads(false);
    document.querySelectorAll('#tabBody [data-install]').forEach((b) => b.onclick = () => installPending(b.dataset.install, b));
    document.querySelectorAll('#tabBody [data-dismiss]').forEach((b) => b.onclick = () => dismiss(b.dataset.dismiss));
    document.querySelectorAll('#tabBody [data-qupd]').forEach((b) => b.onclick = () => openUpdFile(qItemsCache[+b.dataset.qupd]));
  }
  if (DESKTOP) desktopInit();
