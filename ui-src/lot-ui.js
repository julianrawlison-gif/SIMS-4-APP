  // ===================== Lot CC finder (Troubleshoot tab) =====================
  let LOTS = null, lotKey = '', LOTRES = null, lotBusy = '';
  const lotFlags = (id) => {
    const f = R.files[id], out = [];
    if (LOG && objMap) for (const [name, ids] of objMap) if (ids.includes(id)) out.push(`named in your error log (${name})`);
    if (R.dupOf.has(id)) out.push('exact duplicate');
    if (R.olderVersion.has(id)) out.push('older copy of another file');
    if (R.containedIds.has(id)) out.push('already inside a merged file');
    if (R.conflicts.some((c) => (c.a === id || c.b === id) && c.level !== 'low')) out.push('overrides the same data as another mod');
    const o = R.outdated.find((x) => x.id === id); if (o && o.level !== 'low') out.push('likely outdated');
    return out;
  };
  async function readBytes(path, size) { return new Uint8Array(await invoke('read_range', { path, start: 0, len: size })); }
  async function loadTrayLots() {
    if (!DESKTOP || !modsRoot) return;
    lotBusy = 'Reading your Library…'; render();
    try {
      const files = await invoke('list_tray', { modsRoot });
      const groups = new Map(); // files of one Library item share the name after the first 10 characters
      for (const f of files) { const k = f.name.slice(10).replace(/\.(trayitem|blueprint)$/i, ''); const g = groups.get(k) || {}; g[f.name.toLowerCase().endsWith('.blueprint') ? 'bp' : 'ti'] = f; groups.set(k, g); }
      const out = [];
      for (const [k, g] of groups) {
        if (!g.bp || !g.ti) continue;
        const meta = Core.parseTrayItem(await readBytes(g.ti.path, g.ti.size));
        out.push({ key: k, name: meta.name || '(unnamed)', creator: meta.creator, kind: meta.type === 3 ? 'room' : 'lot', bp: g.bp, mtime: g.bp.mtime });
      }
      LOTS = out.sort((a, b) => b.mtime - a.mtime);
    } catch (err) { toast('Couldn\'t read your Library: ' + err, true); LOTS = []; }
    lotBusy = ''; render();
  }
  function analyzeLot(meta, bytes) {
    try {
      const lot = Core.parseBlueprint(bytes);
      LOTRES = { meta, lot, cc: Core.lotCC(lot, R) };
    } catch (err) { LOTRES = null; toast(String(err.message || err), true); }
    render();
  }
  async function analyzeDesktopLot(key) {
    const l = (LOTS || []).find((x) => x.key === key); if (!l) return;
    lotKey = key; lotBusy = `Reading ${l.name}…`; render();
    try { analyzeLot(l, await readBytes(l.bp.path, l.bp.size)); } finally { lotBusy = ''; render(); }
  }
  function lotPanelHtml() {
    let h = `<div class="panel"><h3 style="margin-top:0">Lot CC finder</h3>
      <p style="margin-top:0">Pick a lot or room from your Library to see exactly which of your CC files it uses, which items are flagged as problems, and to run the 50/50 test on just that lot's CC — far fewer rounds than testing all your CC.</p>`;
    if (DESKTOP) {
      if (!modsRoot) return h + '<p class="explain">Scan your Mods folder first.</p></div>';
      if (lotBusy) return h + `<p><b>${esc(lotBusy)}</b></p></div>`;
      if (!LOTS) h += `<button class="primary" id="lotLoad">Show my Library lots</button>`;
      else if (!LOTS.length) h += `<p class="explain">No lots or rooms found in your Tray folder. Save the lot to your Library first (in Build mode, click the "save to Library" icon), then check again.</p><button id="lotLoad">Check again</button>`;
      else h += `<div class="row-btns" style="justify-content:flex-start;align-items:center;margin:0">
          <select id="lotSel" style="font:inherit;padding:7px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);max-width:100%">
          <option value="">Choose a lot (${LOTS.length})…</option>${LOTS.map((l) => `<option value="${esc(l.key)}" ${l.key === lotKey ? 'selected' : ''}>${esc(l.name)}${l.creator ? ' — ' + esc(l.creator) : ''} (${l.kind}, ${fmtDate(l.mtime)})</option>`).join('')}</select>
          <button id="lotLoad">Refresh list</button></div>`;
    } else {
      h += `<p class="explain">Choose the lot's <code>.blueprint</code> file (and its <code>.trayitem</code> for the name) from <code>Documents\\Electronic Arts\\The Sims 4\\Tray</code>. ${R ? '' : 'Scan your Mods folder first so the lot can be matched to your files.'}</p>
        <label class="btn" for="lotInput">Choose lot files…</label><input id="lotInput" type="file" accept=".blueprint,.trayitem" multiple class="hide">`;
    }
    if (LOTRES) {
      const { meta, lot, cc } = LOTRES, ids = [...cc.files.keys()];
      const flagged = ids.map((id) => [id, lotFlags(id)]).filter(([, f]) => f.length);
      const missingObjs = cc.missing.reduce((s, m) => s + m.count, 0);
      const units = DESKTOP && ids.length ? buildUnits('lot').length : 0;
      h += `<div style="margin-top:14px"><b>${esc(meta.name || 'This lot')}</b>${meta.creator ? ' by ' + esc(meta.creator) : ''} — ${lot.objects.toLocaleString()} objects placed,
          ${cc.ccDefs.toLocaleString()} different custom items, ${cc.ea} game items.</div>
        <ul style="margin:8px 0">
          <li><b>${ids.length}</b> of your CC file${ids.length === 1 ? '' : 's'} ${ids.length === 1 ? 'is' : 'are'} used on this lot.</li>
          ${cc.missing.length ? `<li><b>${cc.missing.length}</b> custom item${cc.missing.length === 1 ? '' : 's'} (${missingObjs} placed) ${cc.missing.length === 1 ? "isn't" : "aren't"} in your Mods folder — missing CC. The game just leaves those out; missing CC doesn't cause endless loading screens.</li>` : '<li>No missing CC — you have every custom item this lot uses.</li>'}
          ${flagged.length ? `<li><b>${flagged.length}</b> of the lot's files ${flagged.length === 1 ? 'is' : 'are'} already flagged as problems — check ${flagged.length === 1 ? 'it' : 'these'} first (below).</li>` : ''}
        </ul>`;
      if (DESKTOP && units >= 2) {
        const st = bstate();
        h += `<button class="primary" id="lotTest" ${st || load(SKEY, null) ? 'disabled' : ''}>Run the 50/50 test on just this lot's CC (${ids.length} files, ~${Math.ceil(Math.log2(units))} rounds)</button>
          <p class="explain" style="margin:6px 0 0">Test in a copy of your save, and don't save during rounds. Each round, load this lot and answer whether it's still stuck.</p>`;
      }
      h += `</div></div>`;
      if (flagged.length) h += `<div class="group pending"><h3>Flagged files used on this lot — check these first</h3><div style="padding:10px 14px 0">${selRow('lotflag', flagged.map(([id]) => id), 'duplicates are safe; check outdated or overriding files first')}</div>${flagged.map(([id, f]) => item(id, { pill: 'high', note: esc(f.join(' · ')) + ` · used by ${cc.files.get(id).objects} object(s) on the lot` })).join('')}</div>`;
      if (ids.length) h += `<div class="group"><details><summary style="padding:10px 14px;cursor:pointer;font-weight:600">All ${ids.length} CC files this lot uses</summary>
        ${ids.sort((a, b) => cc.files.get(b).objects - cc.files.get(a).objects).slice(0, CAP).map((id) => item(id, { note: `${cc.files.get(id).objects} object(s) on the lot` })).join('')}</details></div>`;
      return h;
    }
    return h + '</div>';
  }
  function bindLotPanel() {
    const on = (id, ev, fn) => { const el = $(id); if (el) el[ev] = fn; };
    on('lotLoad', 'onclick', loadTrayLots);
    on('lotSel', 'onchange', (e) => e.target.value && analyzeDesktopLot(e.target.value));
    on('lotTest', 'onclick', () => bisectStart('lot'));
    on('lotInput', 'onchange', async (e) => {
      const fs = [...e.target.files], bp = fs.find((f) => /\.blueprint$/i.test(f.name)), ti = fs.find((f) => /\.trayitem$/i.test(f.name));
      if (!bp) return toastWeb('Choose the lot\'s .blueprint file (you can pick its .trayitem too).');
      const meta = ti ? Core.parseTrayItem(new Uint8Array(await ti.arrayBuffer())) : { name: bp.name, creator: '' };
      analyzeLot(meta, new Uint8Array(await bp.arrayBuffer()));
    });
  }
  function toastWeb(msg) { if (DESKTOP) toast(msg, true); else alertBanner(msg); }
  function alertBanner(msg) { $('banners').insertAdjacentHTML('afterbegin', `<div class="banner">${esc(msg)}</div>`); }
  function relinkLot() { if (LOTRES) LOTRES.cc = Core.lotCC(LOTRES.lot, R); } // file numbers change with each scan
