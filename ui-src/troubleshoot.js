  // ===================== Troubleshoot tab: live alerts, script switch, guided 50/50 test =====================
  const BKEY = 'sims4modscanner.bisect', SKEY = 'sims4modscanner.scriptsoff';
  let fixBusy = '', alerted = new Set(), logWatchFor = null;
  const bstate = () => load(BKEY, null);
  const keyOfFinding = (f) => f.kind + ':' + (f.object || f.mod || f.module || f.category || '');

  // ---------- live error alerts ----------
  async function startLogWatch() {
    if (!DESKTOP || !modsRoot || logWatchFor === modsRoot) return;
    logWatchFor = modsRoot;
    try {
      await T.event.listen('log-updated', (ev) => onLogUpdated(ev.payload));
      await invoke('watch_logs', { modsRoot });
    } catch (err) { console.warn('Log watcher unavailable', err); logWatchFor = null; }
    if (LOG) LOG.findings.forEach((f) => alerted.add(keyOfFinding(f))); // don't alert for errors you've already seen
  }
  async function notify(title, body) {
    try {
      const n = T.notification; if (!n) return;
      let ok = await n.isPermissionGranted();
      if (!ok) ok = (await n.requestPermission()) === 'granted';
      if (ok) n.sendNotification({ title, body });
    } catch { /* notifications are a bonus */ }
  }
  async function onLogUpdated(d) {
    if (!modsRoot) return;
    try { logFiles = await invoke('list_logs', { modsRoot }); } catch {}
    await readDesktopLog(d.path);
    const fresh = (LOG ? LOG.findings : []).filter((f) => f.level === 'high' && !alerted.has(keyOfFinding(f)));
    LOG && LOG.findings.forEach((f) => alerted.add(keyOfFinding(f)));
    for (const f of fresh.slice(0, 3)) {
      const what = f.kind === 'object' ? `Broken object: ${f.object}` : f.kind === 'mod' ? `Script mod error: ${f.mod}` : f.kind === 'missing-module' ? `Missing mod code: ${f.module}` : 'New error';
      toast(`New error while playing — ${what}. See the Error logs tab for the file and what to do.`, true, [['Show me', () => { tab = 'logs'; if (R) render(); }]]);
      notify('Sims 4 Mod Scanner found a problem', what);
    }
  }

  // ---------- helpers ----------
  const relOf = (e) => e.path.split('/').slice(1).join('/');
  async function holdDir(part) { return invoke('holding_dir', { modsRoot, part }); }
  /** Move rels between two roots. If anything fails, put back what did move and report. */
  async function moveSet(from, to, rels) {
    if (!rels.length) return { ok: true };
    const res = await invoke('move_files', { fromRoot: from, toRoot: to, rels });
    const bad = res.filter((r) => !r.ok);
    if (bad.length) {
      const moved = res.filter((r) => r.ok).map((r) => r.rel);
      if (moved.length) await invoke('move_files', { fromRoot: to, toRoot: from, rels: moved });
      return { ok: false, error: `${bad.length} file(s) couldn't be moved (${bad[0].error}). Close The Sims 4 and try again.` };
    }
    return { ok: true };
  }
  async function listHeld(part) {
    const dir = await holdDir(part);
    try { return { dir, rels: (await invoke('list_files', { root: dir })).map(relOf) }; } catch { return { dir, rels: [] }; }
  }
  async function gameClosed() { // the game reads Mods only at launch, so moving files while it runs gives misleading results
    let on = false; try { on = await invoke('game_running'); } catch {}
    if (on) toast('The Sims 4 is still running. Quit the game fully (back to the desktop) first, then click again. The game only reads your Mods folder when it starts, so each round needs a fresh launch.', true);
    return !on;
  }
  const busy = async (msg, fn) => { fixBusy = msg; if (R) render(); try { await fn(); } finally { fixBusy = ''; if (R) render(); } };

  // ---------- script mods switch ----------
  async function scriptsOff() {
    if (!(await gameClosed())) return;
    if (bstate()) return toast('Finish or stop the 50/50 test first.', true);
    const rels = R.files.filter((f) => f.kind === 'script').map((f) => f.rel);
    if (!rels.length) return toast('No script mods found in your Mods folder.');
    await busy('Turning script mods off…', async () => {
      const dir = await holdDir('ScriptsOff');
      const r = await moveSet(modsRoot, dir, rels);
      if (!r.ok) return toast(r.error, true);
      store(SKEY, { modsRoot, count: rels.length, when: Date.now() });
      toast(`Turned off ${rels.length} script mod(s). They're safe in Mods_Disabled_by_Scanner. Start the game and test.`);
      await scanDir(modsRoot, true);
    });
  }
  async function scriptsOn() {
    if (!(await gameClosed())) return;
    await busy('Turning script mods back on…', async () => {
      const { dir, rels } = await listHeld('ScriptsOff');
      const r = await moveSet(dir, modsRoot, rels);
      if (!r.ok) return toast(r.error, true);
      store(SKEY, null);
      toast(`Turned ${rels.length} script mod(s) back on.`);
      await scanDir(modsRoot, true);
    });
  }

  // ---------- guided 50/50 test ----------
  // A "unit" is switched off and on as one piece, so a mod is never split in half.
  // - Every file in a folder that holds a script mod belongs to that mod (its .package data, extra scripts).
  // - Elsewhere, files with the same name in the same folder go together (mod.package + mod.ts4script).
  // - "CC only" means looks and objects (hair, clothes, furniture, builds): no gameplay/tuning packages,
  //   nothing that belongs to a script mod.
  function buildUnits(scope) {
    const atRoot = (f) => !f.rel.includes('/');
    const scriptDirs = new Set(R.files.filter((f) => f.kind === 'script' && !atRoot(f)).map((f) => dirOf(f.rel)));
    const inModFolder = (f) => !atRoot(f) && scriptDirs.has(dirOf(f.rel));
    const keyOf = (f) => inModFolder(f) ? 'folder:' + dirOf(f.rel) : dirOf(f.rel) + '|' + f.norm;
    const mods = R.files.filter((f) => f.kind === 'package' || f.kind === 'script');
    const scriptKeys = new Set(mods.filter((f) => f.kind === 'script').map(keyOf));
    const pick = scope === 'lot' ? mods.filter((f) => LOTRES && LOTRES.cc.files.has(f.id))
      : scope === 'scripts' ? mods.filter((f) => scriptKeys.has(keyOf(f)))
      : scope === 'cc' ? mods.filter((f) => f.kind === 'package' && f.cls === 'cc' && !scriptKeys.has(keyOf(f)))
      : mods;
    const groups = new Map();
    for (const f of pick) { const k = keyOf(f); (groups.get(k) || groups.set(k, []).get(k)).push(f.rel); }
    return [...groups.values()];
  }
  async function applyDisabled(st, target) { // make exactly `target` (unit indexes) disabled
    const cur = new Set(st.disabled), tgt = new Set(target);
    const off = target.filter((u) => !cur.has(u)).flatMap((u) => st.units[u]);
    const on = st.disabled.filter((u) => !tgt.has(u)).flatMap((u) => st.units[u]);
    let r = await moveSet(st.hold, modsRoot, on); if (!r.ok) return r;
    r = await moveSet(modsRoot, st.hold, off);
    if (!r.ok) { await moveSet(modsRoot, st.hold, on); return r; } // undo the first half of this step
    st.disabled = target; return { ok: true };
  }
  async function clearCacheQuiet() { try { await invoke('clear_cache', { modsRoot }); } catch {} }
  async function bisectStart(scope) {
    if (load(SKEY, null)) return toast('Turn script mods back on before starting a 50/50 test.', true);
    const units = buildUnits(scope);
    if (units.length < 2) return toast('Not enough files to split for that choice.', true);
    if (!(await gameClosed())) return;
    await busy('Setting up round 1…', async () => {
      const st = { modsRoot, scope, units, suspects: units.map((_, i) => i), disabled: [], round: 1, total: Math.ceil(Math.log2(units.length)), hold: await holdDir('Test5050'), started: Date.now() };
      const r = await applyDisabled(st, st.suspects.slice(0, Math.ceil(st.suspects.length / 2)));
      if (!r.ok) return toast(r.error, true);
      await clearCacheQuiet(); store(BKEY, st); await scanDir(modsRoot, true);
    });
  }
  async function bisectAnswer(stillBroken) {
    const st = bstate(); if (!st) return;
    if (!(await gameClosed())) return;
    await busy('Setting up the next round…', async () => {
      const D = new Set(st.disabled), on = st.suspects.filter((u) => !D.has(u));
      const next = stillBroken ? on : st.suspects.filter((u) => D.has(u)); // the problem lives in this half
      st.history = (st.history || []).concat([{ round: st.round, off: st.disabled.length, files: st.disabled.reduce((s, u) => s + st.units[u].length, 0), broken: stillBroken, when: Date.now() }]);
      if (stillBroken && !on.length) return toast('Nothing left enabled to blame — the problem may not be caused by these files. Stop the test to restore everything.', true);
      if (next.length === 1) { // found it: put everything back and select the culprit
        const r = await applyDisabled(st, []); if (!r.ok) return toast(r.error, true);
        store(BKEY, null);
        const culprit = st.units[next[0]];
        store('sims4modscanner.lastculprit', { rels: culprit, when: Date.now(), history: st.history });
        await scanDir(modsRoot, true);
        sel = new Set(R.files.filter((f) => culprit.includes(f.rel)).map((f) => f.id));
        tab = 'fix'; render();
        return;
      }
      const r = await applyDisabled(st, next.slice(0, Math.ceil(next.length / 2)));
      if (!r.ok) return toast(r.error, true);
      st.suspects = next; st.round++; store(BKEY, st);
      await clearCacheQuiet(); await scanDir(modsRoot, true);
    });
  }
  async function bisectStop() {
    const st = bstate(); if (!st) return;
    if (!(await gameClosed())) return;
    await busy('Putting everything back…', async () => {
      const { dir, rels } = await listHeld('Test5050');
      const r = await moveSet(dir, modsRoot, rels);
      if (!r.ok) return toast(r.error, true);
      store(BKEY, null); toast(`Test stopped. ${rels.length} file(s) put back in your Mods folder.`);
      await scanDir(modsRoot, true);
    });
  }

  // What's off, what's still suspected, and the answers so far, so a test can be checked or resumed.
  function roundSets(st) {
    const D = new Set(st.disabled), S = new Set(st.suspects);
    const files = (us) => us.flatMap((u) => st.units[u]);
    return { off: files(st.disabled), on: files(st.suspects.filter((u) => !D.has(u))), cleared: files(st.units.map((_, i) => i).filter((u) => !S.has(u))) };
  }
  function roundDetails(st) {
    const s = roundSets(st), li = (rels) => rels.map((r) => `<li><code>${esc(r)}</code></li>`).join('');
    const list = (title, rels, note, open) => rels.length ? `<details ${open ? 'open' : ''} style="margin:6px 0"><summary><b>${title} (${rels.length})</b> — ${note}</summary><ul style="max-height:260px;overflow:auto;margin:6px 0;font-size:13px">${li(rels)}</ul></details>` : '';
    const hist = (st.history || []).map((x) => `<li>Round ${x.round}: ${x.files} file(s) off → <b>${x.broken ? "still broken" : 'worked'}</b></li>`).join('');
    return `<div style="margin:8px 0 12px">
      ${hist ? `<p style="margin:0 0 4px"><b>Your answers so far</b></p><ul style="margin:0 0 8px;font-size:13.5px">${hist}</ul>` : ''}
      ${list('Switched off this round', s.off, `in <code>Mods_Disabled_by_Scanner\\Test5050</code>`, false)}
      ${list('Still on and still suspected', s.on, 'in your Mods folder', false)}
      ${list('Already cleared', s.cleared, 'ruled out by earlier rounds and back in Mods', false)}
      <button id="bCopy">Copy this round's file list</button>
      <p class="explain" style="margin:6px 0 0">The test is saved as you go: you can close this app or restart your PC and it picks up at this round. Just don't move files in or out of Mods yourself during the test.</p></div>`;
  }
  function roundTsv(st) {
    const s = roundSets(st), rows = [['Status', 'File']];
    s.off.forEach((r) => rows.push(['Off this round', r])); s.on.forEach((r) => rows.push(['On, still suspected', r])); s.cleared.forEach((r) => rows.push(['Cleared', r]));
    const head = `Round ${st.round}, ${st.suspects.length} suspects left\r\n` + (st.history || []).map((x) => `Round ${x.round}: ${x.files} off -> ${x.broken ? 'still broken' : 'worked'}`).join('\r\n');
    return head + '\r\n\r\n' + rows.map((r) => r.join('\t')).join('\r\n');
  }

  // ---------- tab ----------
  function fixTabHtml() {
    if (!DESKTOP) return lotPanelHtml() + `<div class="panel"><h3 style="margin-top:0">More troubleshooting tools are in the Windows app</h3>
      <p style="margin:0">Live error alerts while you play, a one-click script mods off/on switch, and a guided 50/50 test need to move files on your PC, which a web page can't do. Get the Windows app to use them.</p></div>`;
    if (!modsRoot) return none('Scan your Mods folder first.');
    if (fixBusy) return `<div class="panel"><b>${esc(fixBusy)}</b> Please wait — don't open the game yet.</div>`;
    const st = bstate(), so = load(SKEY, null), last = load('sims4modscanner.lastculprit', null);
    const scripts = R.files.filter((f) => f.kind === 'script').length;
    let h = `<div class="panel"><h3 style="margin-top:0">Live error alerts</h3>
      <p style="margin:0">${logWatchFor ? '✓ On. While you play, the app watches the game\'s error log and alerts you (with a Windows notification) the moment a new broken object or failing mod shows up.' : 'Starting…'}</p></div>`;
    if (last && Date.now() - last.when < 3 * 864e5 && !st) {
      const ids = R.files.filter((f) => last.rels.includes(f.rel)).map((f) => f.id);
      h += `<div class="group pending"><h3>50/50 test result: found it</h3><div style="padding:10px 14px;font-size:14px">The problem comes from ${ids.length > 1 ? 'these files' : 'this file'}. Everything else is back in place. ${ids.length ? 'It\'s selected — click <b>Quarantine selected files</b>, then confirm the game works. Check the creator\'s page for an update with <b>Find update</b>.' : 'It has already been moved out of your Mods folder.'}
        <div class="row-btns" style="justify-content:flex-start"><button id="clearResult">Hide this result</button></div></div>${ids.map((id) => item(id, { pill: 'high' })).join('')}</div>`;
    }
    h += lotPanelHtml();
    h += `<div class="panel"><h3 style="margin-top:0">Script mods switch</h3>${st && !so ? '<p style="margin:0">Not available while a 50/50 test is running — finish or stop the test first.</p>' : so
      ? `<p><b>Script mods are OFF</b> — ${so.count} file(s) are waiting in <code>Mods_Disabled_by_Scanner</code> next to your Mods folder. Test the game <b>without saving</b>, then turn them back on.</p><button class="primary" id="scriptsOn">Turn script mods back on</button>`
      : `<p>Temporarily take out all ${scripts} script mod(s) (.ts4script) in one click — the fastest way to tell whether a script mod causes a crash, endless loading screen or broken saves. Close The Sims 4 first.</p><button class="primary" id="scriptsOff" ${scripts && !st ? '' : 'disabled'}>Turn script mods off</button>`}</div>`;
    if (st) {
      const D = new Set(st.disabled), offN = st.disabled.reduce((s, u) => s + st.units[u].length, 0);
      const left = Math.max(1, Math.ceil(Math.log2(st.suspects.length)));
      h += `<div class="group pending"><h3>Guided 50/50 test — round ${st.round} · ${st.suspects.length} suspect${st.suspects.length > 1 ? 's' : ''} left · about ${left} round${left > 1 ? 's' : ''} to go</h3>
        <div style="padding:12px 14px;font-size:14.5px">
        <p style="margin-top:0">This round, <b>${offN} file(s)</b> are temporarily switched off. The game's cache has been cleared for you.</p>
        ${roundDetails(st)}
        <div class="banner" style="background:var(--high-soft)"><b>Don't save the game during a test round.</b> Anything from switched-off CC is removed from a lot when you save it. Your files are safe either way.</div>
        <ol><li>Start The Sims 4 and try the thing that was broken (for example, load your custom lot). Missing CC and "missing content" messages are expected — some files are off this round.</li>
        <li>Quit the game <b>without saving</b>.</li>
        <li>Answer only about your original problem: <b>Still broken</b> = it happened again (e.g. the endless loading screen). <b>Works now</b> = it's gone, even if the lot looks different or shows errors.</li></ol>
        <div class="row-btns" style="justify-content:flex-start"><button class="primary" id="bStill">It's still broken</button><button class="primary" id="bFixed">It works now</button></div>
        <p class="explain" style="margin:12px 0 0">Some mods need other mods to work. If the game complains about missing mods during a round, ignore that and answer only about your original problem.</p>
        <div class="row-btns" style="justify-content:flex-start"><button id="bStop">Stop the test and put everything back</button></div></div></div>`;
    } else {
      const n = (s) => buildUnits(s).length, r = (k) => Math.ceil(Math.log2(Math.max(2, k)));
      h += `<div class="panel"><h3 style="margin-top:0">Guided 50/50 test</h3>
        <p>Finds the one mod causing a problem by switching off half your mods each round. You test the game and click whether it's still broken; the app keeps track and puts everything back at the end. Nothing is deleted.</p>
        <p><b>Don't save the game while a test is running</b> — CC that's switched off would be removed from lots you save. Testing CC also means lots load with some of their CC missing during the test; that's expected.</p>
        <p class="explain">What to test first:</p>
        <div class="row-btns" style="justify-content:flex-start">
          <button class="primary" data-bscope="scripts" ${so ? 'disabled' : ''}>Script mods (${n('scripts')}, ~${r(n('scripts'))} rounds)</button>
          <button data-bscope="cc" ${so ? 'disabled' : ''}>CC only — hair, clothes, objects (${n('cc')}, ~${r(n('cc'))} rounds)</button>
          <button data-bscope="all" ${so ? 'disabled' : ''}>Everything (${n('all')}, ~${r(n('all'))} rounds)</button></div>
        <p class="explain" style="margin:8px 0 0">Script mods are always switched off together with their own files and folder, so a mod is never split in half.</p>
        <p class="explain" style="margin:10px 0 0">Tip: for loading screens, crashes and save problems, start with <b>Script mods</b> — it doesn't remove anything from your lots. If the problem stays even with half of them off every round, run it again with <b>CC only</b>.</p></div>`;
    }
    return h;
  }
  function bindFixTab() {
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    on('scriptsOff', scriptsOff); on('scriptsOn', scriptsOn);
    on('bStill', () => bisectAnswer(true)); on('bFixed', () => bisectAnswer(false)); on('bStop', bisectStop); on('bCopy', () => { const st = bstate(); if (st) copy($('bCopy'), roundTsv(st)); });
    on('clearResult', () => { store('sims4modscanner.lastculprit', null); render(); });
    document.querySelectorAll('#tabBody [data-bscope]').forEach((b) => b.onclick = () => bisectStart(b.dataset.bscope));
  }
