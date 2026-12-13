  // ===================== Error logs tab (website + app) =====================
  let LOGREPS = null, LOG = null, objMap = null, objBusy = '', logFiles = [], logPick = '';
  const tFmt = (t) => t ? t.replace(/^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d).*$/, '$2/$3 $4') : '';

  function analyzeLogs() {
    if (!LOGREPS) return;
    LOG = Core.diagnose(LOGREPS, R);
    objMap = null;
    const names = LOG.findings.filter((f) => f.kind === 'object').map((f) => f.object);
    if (R && names.length) {
      objBusy = 'Searching your mods for ' + names.length + ' object(s)…';
      Core.findObjects(names, R, ({ done, total }) => { objBusy = `Searching your mods for the objects… ${done} / ${total} files`; const el = $('objBusy'); if (el) el.textContent = objBusy; })
        .then((m) => { objMap = m; objBusy = ''; if (tab === 'logs' && R) render(); });
    }
    if (R) render();
  }
  const pad = (n) => String(n).padStart(2, '0');
  const asLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  /** Some logs are stamped in UTC. If the newest entry is hours away from the file's own save time, shift to local time. */
  function alignTimes(reps, mtime) {
    const ts = reps.map((r) => Date.parse((r.time || '').replace(' ', 'T'))).filter((x) => !isNaN(x));
    if (!mtime || !ts.length) return;
    const delta = mtime - Math.max(...ts), q = 15 * 60e3;
    if (Math.abs(delta) < 45 * 60e3 || Math.abs(delta) > 15 * 3600e3) return;
    const shift = Math.round(delta / q) * q;
    for (const r of reps) { const t = Date.parse((r.time || '').replace(' ', 'T')); if (!isNaN(t)) r.time = asLocal(new Date(t + shift)); }
  }
  function loadLogTexts(list) { // [{ name, text, mtime }]
    LOGREPS = list.flatMap(({ name, text, mtime }) => { const reps = Core.parseLog(text, name); alignTimes(reps, mtime); return reps; });
    analyzeLogs();
  }

  function findingHtml(f, i) {
    const n = f.count, when = f.first ? ` · ${tFmt(f.first)}${f.last && f.last !== f.first ? '–' + tFmt(f.last).slice(6) : ''}` : '';
    const ver = LOG.summary.gameVersion ? ` (game version ${esc(LOG.summary.gameVersion)})` : '';
    let title = '', body = '', files = f.fileIds || [];
    if (f.kind === 'object') {
      title = `Broken object: <code>${esc(f.object)}</code>`;
      body = f.joint
        ? `Its 3D model is missing a part the game expects (<code>${esc(f.joint)}</code>), so the game can't place it or work out how Sims use it. Sims around it freeze, reset and fail to route.`
        : `The game can't read this object's settings, so its interactions keep failing.`;
      if (f.firstInSession) body += ' <b>This was the first error when the game loaded.</b>';
      if (objMap) {
        files = objMap.get(f.object) || [];
        body += files.length
          ? ` Found in the file${files.length > 1 ? 's' : ''} below — quarantine ${files.length > 1 ? 'them' : 'it'} and test, or check the creator's page for an update.`
          : ` <br>It isn't defined by any file in your Mods folder, so it's probably an EA object. A mod that changes it may be the problem — or delete that object from the lot and see if the errors stop.`;
      } else if (!R) body += ' <br>Scan your Mods folder to find which file this object comes from.';
      else body += ` <br><span id="objBusy">${esc(objBusy || 'Searching your mods for this object…')}</span>`;
    } else if (f.kind === 'mod') {
      title = `Script mod error: <code>${esc(f.mod)}</code>`;
      body = `The error happened inside this mod's own code — usually because it's outdated${ver}. Update it or take it out.`;
      if (!files.length) body += R ? ` <br>Couldn't match it to a .ts4script file in your Mods folder.` : ' <br>Scan your Mods folder to find its file.';
    } else if (f.kind === 'missing-module') {
      title = `A script mod can't find <code>${esc(f.module)}</code>`;
      body = files.length
        ? 'The file that should provide it is installed (below) but failed to load — it is probably outdated.'
        : "That code isn't installed. A script mod needs another mod (often a \"core\" or library mod) that's missing or outdated — check its requirements.";
    } else if (f.kind === 'wants') {
      title = "Sims' wants and fears are erroring";
      body = "A want or fear points at something that no longer exists — common after removing a mod that added wants, or after a game patch. Update mods that add wants, fears or aspirations.";
    } else if (f.kind === 'routing') {
      title = 'Sims can’t route and keep resetting';
      body = f.linkedToObjects
        ? 'These are side effects of the broken object(s) above. Fix those first — these usually disappear with them.'
        : 'Usually caused by a broken object on the lot (often a bed, sofa or chair), or a mod that changes how Sims move.';
    } else if (f.kind === 'mod-via') {
      title = `<code>${esc(f.mod)}</code> shows up in the error trail`;
      body = 'Its code was running when the error happened, but the error came from somewhere else, so it’s probably not the cause. Just make sure it’s up to date.';
    } else {
      title = `Other error: <code>${esc(f.category)}</code>`;
      body = esc(f.reports[0].message.slice(0, 220));
    }
    const r0 = f.reports[0];
    const trail = r0.frames.filter((x) => x.mod).map((x) => `${x.path}:${x.line} in ${x.fn}`).join('\n');
    return `<div class="group"><h3><span class="pill p-${f.level}">${f.level === 'high' ? 'likely cause' : f.level === 'medium' ? 'related' : 'minor'}</span>
        ${title} <span style="font-weight:400;color:var(--muted)">— ${n} error${n > 1 ? 's' : ''}${when}</span></h3>
      <div style="padding:10px 14px;font-size:14px">${body}
        <details style="margin-top:6px"><summary style="font-weight:400;color:var(--muted)">Show the error text</summary>
        <pre style="white-space:pre-wrap;font-size:12px;background:var(--bg);padding:8px;border-radius:8px">${esc(r0.message)}${r0.errType ? '\n' + esc(r0.errType + ': ' + r0.errText) : ''}${trail ? '\n\nMod code involved:\n' + esc(trail) : ''}</pre></details></div>
      ${files.map((id) => item(id, { pill: f.level === 'high' ? 'high' : null })).join('')}</div>`;
  }

  function logsTabHtml() {
    const where = '<code>Documents\\Electronic Arts\\The Sims 4\\</code>';
    let top = DESKTOP
      ? (logFiles.length
        ? `<div class="row-btns" style="justify-content:flex-start;margin:0 0 12px;align-items:center">
             <label class="f" style="margin:0">Log file <select id="logSel" style="font:inherit;padding:6px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink)">
             ${logFiles.map((l) => `<option value="${esc(l.path)}" ${l.path === logPick ? 'selected' : ''}>${esc(l.name)} — ${fmtDate(l.mtime)} ${new Date(l.mtime).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</option>`).join('')}</select></label>
             <button id="logReload">Check for new logs</button></div>`
        : `<p class="explain">No error logs found in ${where} — that's good news. If the game misbehaves, play until it happens, quit, then click <button class="link" id="logReload">check again</button>.</p>`)
      : `<p class="explain">The game writes errors to <code>lastException</code> files in ${where} Choose one or more to analyze. ${R ? '' : 'Scan your Mods folder first so the culprits can be matched to your files.'}</p>
         <div class="row-btns" style="justify-content:flex-start;margin:0 0 12px"><label class="btn" for="logInput">Choose log file(s)…</label>
         <input id="logInput" type="file" accept=".txt,.xml,.log" multiple class="hide"></div>`;
    if (!LOG) return top;
    const s = LOG.summary;
    const head = `<div class="panel" style="padding:14px 16px"><b>${s.reports} error${s.reports === 1 ? '' : 's'}</b> logged ${s.first ? `from ${esc(tFmt(s.first))} to ${esc(tFmt(s.last))}` : ''}
      ${s.gameVersion ? ` · game version ${esc(s.gameVersion)}` : ''} · save errors recorded: <b style="color:${s.saveErrors ? 'var(--high)' : 'inherit'}">${s.saveErrors}</b>
      <div class="explain" style="margin:6px 0 0">Likely causes are listed first. Tick a file to add it to your quarantine selection. Fixing the top item often clears the rest — after a fix, play again and check for a new log.</div></div>`;
    if (!LOG.findings.length) return top + head + none('No errors in this log.');
    return top + head + LOG.findings.map(findingHtml).join('');
  }

  function bindLogsTab() {
    const inp = $('logInput');
    if (inp) inp.onchange = async () => {
      const list = await Promise.all([...inp.files].map(async (f) => ({ name: f.name, text: await f.text(), mtime: f.lastModified })));
      if (list.length) loadLogTexts(list);
    };
    const sel = $('logSel'); if (sel) sel.onchange = () => readDesktopLog(sel.value);
    const rl = $('logReload'); if (rl) rl.onclick = () => loadDesktopLogs(true);
  }

  async function readDesktopLog(path) {
    const l = logFiles.find((x) => x.path === path); if (!l) return;
    logPick = path;
    const cap = 8e6; // very large logs: the newest 8 MB holds the recent errors
    const start = l.size > cap ? l.size - cap : 0;
    const buf = await invoke('read_range', { path, start, len: l.size - start });
    loadLogTexts([{ name: l.name, text: new TextDecoder().decode(buf), mtime: l.mtime }]);
  }
  async function loadDesktopLogs(force) {
    if (!DESKTOP || !modsRoot) return;
    try { logFiles = await invoke('list_logs', { modsRoot }); } catch { logFiles = []; }
    if (logFiles.length && (force || !LOGREPS || !logFiles.some((l) => l.path === logPick))) await readDesktopLog(logFiles[0].path);
    else if (LOGREPS) analyzeLogs(); // re-match culprits to the files from the new scan
    else if (R) render();
  }
