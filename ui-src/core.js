/* Sims 4 Mod Scanner — core engine (no DOM). Runs entirely on the user's machine. */
const Core = (() => {
  const hex8 = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');

  // Resource types we can name. Anything else is shown as hex.
  const TYPE_NAMES = {
    0x034AEECB: 'CAS Part', 0x015A1849: 'Geometry', 0x00B2D882: 'DST Texture', 0x3453CF95: 'RLE2 Texture',
    0xBA856C78: 'RLES Texture', 0x3C1AF1F2: 'CAS Thumbnail', 0x5B282D45: 'Object Thumbnail', 0x2F7D0004: 'PNG Image',
    0x220557DA: 'String Table', 0xC0DB5AE7: 'Object Definition', 0x319E4F1D: 'Object Catalog', 0x01661233: 'Model',
    0x01D10F34: 'Model LOD', 0x01D0E75D: 'Material', 0x02019972: 'Material Set', 0xD382BF57: 'Footprint',
    0x03B4C61D: 'Light', 0xD3044521: 'Slot', 0x8EAF13DE: 'Rig', 0x545AC67A: 'SimData', 0x0354796A: 'Skin Tone',
    0xAC16FBEC: 'Region Map', 0x0355E0A6: 'Bone Delta', 0x6B20C4F3: 'Animation Clip', 0x03B33DDF: 'Tuning XML',
    0xE882D22F: 'Interaction Tuning', 0xCB5FDDC7: 'Trait Tuning', 0x6017E896: 'Buff Tuning', 0xB61DE6B4: 'Object Tuning',
  };
  // Asset-only types: a package made only of these is "CC" (looks), not a gameplay/tuning mod.
  const CC_TYPES = new Set([0x034AEECB, 0x015A1849, 0x00B2D882, 0x3453CF95, 0xBA856C78, 0x3C1AF1F2, 0x5B282D45,
    0x2F7D0004, 0x220557DA, 0x01661233, 0x01D10F34, 0x01D0E75D, 0x02019972, 0xD382BF57, 0x03B4C61D, 0xD3044521,
    0x8EAF13DE, 0x0354796A, 0xAC16FBEC, 0x0355E0A6]);
  const CC_MARKERS = new Set([0x034AEECB, 0xC0DB5AE7, 0x319E4F1D]); // CAS part / object def / catalog
  const OBJ_TYPES = new Set([0xC0DB5AE7, 0xB61DE6B4]); // object definition + object tuning: where object names live
  const typeName = (t) => TYPE_NAMES[t] || ('Type 0x' + hex8(t));

  async function readSlice(file, start, len) {
    return new Uint8Array(await file.slice(start, start + len).arrayBuffer());
  }

  // ---------- .package (DBPF) ----------
  async function parsePackage(file) {
    if (file.size === 0) return { ok: false, error: 'Empty file (0 bytes) — failed download or copy' };
    if (file.size < 96) return { ok: false, error: 'Too small to be a valid package — likely corrupt' };
    const h = await readSlice(file, 0, 96);
    const dv = new DataView(h.buffer);
    const magic = String.fromCharCode(h[0], h[1], h[2], h[3]);
    if (magic !== 'DBPF') return { ok: false, error: 'Not a real package file (bad header) — corrupt or renamed' };
    const major = dv.getUint32(4, true), minor = dv.getUint32(8, true);
    if (major !== 2 || minor !== 1) {
      const s3 = major === 2 && minor === 0;
      return { ok: false, sims3: s3, error: s3 ? 'This is Sims 3 content (package v2.0) — it will not work in Sims 4'
        : `Unknown package version ${major}.${minor} — not Sims 4 content` };
    }
    const count = dv.getUint32(36, true);
    const indexSize = dv.getUint32(44, true);
    const indexPos = dv.getUint32(64, true) || dv.getUint32(40, true);
    if (count === 0) return { ok: true, count: 0, keys: [], fps: [], types: {}, objEntries: [] };
    if (indexPos + indexSize > file.size || indexSize < 4)
      return { ok: false, error: 'Package index is cut off — incomplete download, re-download it' };
    const idx = await readSlice(file, indexPos, indexSize);
    const iv = new DataView(idx.buffer);
    let p = 0;
    const u32 = () => { const v = iv.getUint32(p, true); p += 4; return v; };
    const u16 = () => { const v = iv.getUint16(p, true); p += 2; return v; };
    try {
      const flags = u32();
      const cType = flags & 1 ? u32() : null;
      const cGroup = flags & 2 ? u32() : null;
      const cHi = flags & 4 ? u32() : null;
      const keys = []; const fps = []; const types = {}; const objEntries = []; let badData = 0;
      for (let i = 0; i < count; i++) {
        const type = cType ?? u32(); const group = cGroup ?? u32(); const hi = cHi ?? u32(); const lo = u32();
        const pos = u32(); let size = u32(); const mem = u32();
        let comp = 0;
        if (size & 0x80000000) { comp = u16(); u16(); }
        size &= 0x7fffffff;
        if (comp === 0xFFE0) continue; // deleted record
        if (pos + size > file.size) badData++;
        keys.push(hex8(type) + ':' + hex8(group) + ':' + hex8(hi) + hex8(lo)); fps.push((size & 0x7fffffff) + ':' + mem);
        if (OBJ_TYPES.has(type)) objEntries.push({ pos, size, mem, comp });
        types[type] = (types[type] || 0) + 1;
      }
      if (badData) return { ok: false, error: `${badData} resource(s) point past the end of the file — corrupt or truncated` };
      return { ok: true, count: keys.length, keys, fps, types, objEntries };
    } catch (e) {
      return { ok: false, error: 'Package index is unreadable — corrupt file' };
    }
  }

  function classifyPackage(pkg) {
    if (!pkg.ok) return 'broken';
    if (pkg.count === 0) return 'empty';
    const ts = Object.keys(pkg.types).map(Number);
    if (ts.some((t) => CC_MARKERS.has(t))) return 'cc';
    if (ts.every((t) => CC_TYPES.has(t))) return 'cc';
    return 'gameplay';
  }

  // ---------- .ts4script (zip) ----------
  async function parseScript(file) {
    if (file.size < 22) return { ok: false, error: 'Script file is empty or corrupt' };
    const tailLen = Math.min(file.size, 66000);
    const tail = await readSlice(file, file.size - tailLen, tailLen);
    const tv = new DataView(tail.buffer);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) { if (tv.getUint32(i, true) === 0x06054b50) { e = i; break; } }
    if (e < 0) return { ok: false, error: 'Not a valid .ts4script (zip) — corrupt or incomplete download' };
    const entries = tv.getUint16(e + 10, true), cdSize = tv.getUint32(e + 12, true), cdOff = tv.getUint32(e + 16, true);
    if (cdOff + cdSize > file.size) return { ok: false, error: '.ts4script is truncated — re-download it' };
    const cd = await readSlice(file, cdOff, cdSize); const cv = new DataView(cd.buffer);
    const modules = []; let p = 0; const dec = new TextDecoder();
    for (let i = 0; i < entries && p + 46 <= cd.length; i++) {
      if (cv.getUint32(p, true) !== 0x02014b50) break;
      const nl = cv.getUint16(p + 28, true), xl = cv.getUint16(p + 30, true), cl = cv.getUint16(p + 32, true);
      const name = dec.decode(cd.subarray(p + 46, p + 46 + nl));
      if (/\.pyc?$/i.test(name)) modules.push(name.replace(/\.pyc?$/i, '').toLowerCase());
      p += 46 + nl + xl + cl;
    }
    if (!modules.length) return { ok: false, error: 'No Python code inside — not a working script mod' };
    return { ok: true, modules: [...new Set(modules)] };
  }

  // ---------- names & versions ----------
  function normName(name) {
    let s = name.toLowerCase().replace(/\.(package|ts4script)$/, '');
    s = s.replace(/\s*\(\d+\)/g, ' ').replace(/(^|[^a-z0-9])(-\s*)?copy(\s*\d+)?(?=$|[^a-z0-9])/g, '$1');
    s = s.replace(/(^|[^a-z0-9])v(?:er(?:sion)?)?[._\- ]?\d+(?:[._\-]\d+)*[a-z]?(?=$|[^a-z0-9])/g, '$1');
    s = s.replace(/(^|[^a-z0-9])\d+(?:\.\d+)+[a-z]?(?=$|[^a-z0-9])/g, '$1');
    s = s.replace(/(^|[^a-z0-9])20[12]\d(?:[._\-]\d{1,2}){0,2}(?=$|[^a-z0-9])/g, '$1');
    s = s.replace(/(^|[^a-z0-9])(updated?|latest|fixed|final|patch(ed)?|hotfix)(?=$|[^a-z0-9])/g, '$1');
    return s.replace(/[^a-z0-9]+/g, '');
  }
  function versionOf(str) {
    const m = str.toLowerCase().match(/v(?:er(?:sion)?)?[._\- ]?(\d+(?:[._\-]\d+)*)|(\d+(?:\.\d+)+)|(20[12]\d(?:[._\-]\d{1,2}){1,2})/);
    if (!m) return null;
    return (m[1] || m[2] || m[3]).split(/[._\-]/).map(Number);
  }
  function cmpVer(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; }
    return 0;
  }

  async function sha256(file) {
    if (typeof file.sha256 === 'function') return file.sha256(); // desktop app hashes on disk
    const LIMIT = 128 * 1024 * 1024, CH = 4 * 1024 * 1024;
    let buf;
    if (file.size <= LIMIT) buf = await file.arrayBuffer();
    else { // sampled hash for very large files: start, middle, end + size
      const parts = [file.slice(0, CH), file.slice(Math.floor(file.size / 2), Math.floor(file.size / 2) + CH),
        file.slice(file.size - CH), new Blob([String(file.size)])];
      buf = await new Blob(parts).arrayBuffer();
    }
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; await fn(items[k], k); }
    }));
  }

  // ---------- main scan ----------
  async function scan(entries, opts = {}, onProgress = () => {}) {
    const patchDate = opts.patchDate || 0;
    const broken = (opts.brokenList || []).map(normName).filter((s) => s.length >= 4);
    const files = entries.map(({ file, path }, id) => {
      const parts = path.split('/').filter(Boolean);
      const rel = parts.slice(1).join('/');
      const name = parts[parts.length - 1];
      const ext = (name.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
      const kind = ext === 'package' ? 'package' : ext === 'ts4script' ? 'script'
        : ['zip', 'rar', '7z'].includes(ext) ? 'archive' : 'other';
      return { id, file, path, rel, name, ext, kind, size: file.size, mtime: file.lastModified, depth: parts.length - 2, norm: normName(name) };
    });
    const mods = files.filter((f) => f.kind === 'package' || f.kind === 'script');
    const total = mods.length; let done = 0;
    onProgress({ phase: 'Reading mod files', done, total });
    await pool(mods, 8, async (f) => {
      try {
        if (f.kind === 'package') { f.pkg = await parsePackage(f.file); f.cls = classifyPackage(f.pkg); }
        else { f.script = await parseScript(f.file); f.cls = f.script.ok ? 'script' : 'broken'; }
      } catch (e) { // locked, deleted mid-scan, or blocked by antivirus — report it instead of stopping the scan
        const r = { ok: false, error: 'Couldn\'t read this file (' + (e && e.message || e) + ') — is the game or another program using it?' };
        if (f.kind === 'package') f.pkg = r; else f.script = r; f.cls = 'broken';
      }
      done++; if (done % 25 === 0 || done === total) onProgress({ phase: 'Reading mod files', done, total });
    });

    // ---- exact duplicates: same size first, then hash ----
    const bySize = new Map();
    for (const f of mods) if (f.size > 0) { const k = f.ext + ':' + f.size; (bySize.get(k) || bySize.set(k, []).get(k)).push(f); }
    const cands = [...bySize.values()].filter((g) => g.length > 1).flat();
    let hd = 0;
    await pool(cands, 4, async (f) => { try { f.hash = await sha256(f.file); } catch { f.hash = 'unreadable:' + f.id; } hd++; onProgress({ phase: 'Comparing possible duplicates', done: hd, total: cands.length }); });
    const byHash = new Map();
    for (const f of cands) (byHash.get(f.hash) || byHash.set(f.hash, []).get(f.hash)).push(f);
    const isCopy = (f) => /\(\d+\)|copy/i.test(f.name) ? 1 : 0;
    const byPath = (a, b) => isCopy(a) - isCopy(b) || a.depth - b.depth || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel);
    const exactDupes = [...byHash.values()].filter((g) => g.length > 1).map((g) => {
      const s = [...g].sort(byPath); return { keep: s[0].id, ids: s.map((f) => f.id), size: s[0].size };
    });
    const dupOf = new Map(); // id -> keeper id
    for (const g of exactDupes) for (const id of g.ids) if (id !== g.keep) dupOf.set(id, g.keep);

    // ---- union-find for "same mod, different version" ----
    const par = new Map(); const reasons = new Map();
    const find = (x) => { while (par.get(x) !== undefined && par.get(x) !== x) x = par.get(x); return x; };
    const union = (a, b, why) => {
      if (!par.has(a)) par.set(a, a); if (!par.has(b)) par.set(b, b);
      const ra = find(a), rb = find(b); if (ra !== rb) par.set(rb, ra);
      const key = [a, b].sort((x, y) => x - y).join('-'); if (!reasons.has(key)) reasons.set(key, why);
    };
    const uniq = mods.filter((f) => !dupOf.has(f.id) && f.cls !== 'broken');
    // a) name match after stripping version numbers
    const byNorm = new Map();
    for (const f of uniq) if (f.norm.length >= 3) { const k = f.ext + '|' + f.norm; (byNorm.get(k) || byNorm.set(k, []).get(k)).push(f); }
    for (const g of byNorm.values()) for (let i = 1; i < g.length; i++) union(g[0].id, g[i].id, 'Same mod name, different version/copy');
    // b) identical resource list (re-saved / re-uploaded copy)
    const bySig = new Map();
    for (const f of uniq) if (f.pkg?.ok && f.pkg.count) {
      const sig = f.pkg.keys.slice().sort().join('|'); (bySig.get(sig) || bySig.set(sig, []).get(sig)).push(f);
    }
    for (const g of bySig.values()) for (let i = 1; i < g.length; i++) union(g[0].id, g[i].id, 'Same resources in both files (another copy or alternate option of one mod)');
    // c) script mods containing the same Python modules
    const byMods = new Map();
    for (const f of uniq) if (f.script?.ok) { const sig = f.script.modules.slice().sort().join('|'); (byMods.get(sig) || byMods.set(sig, []).get(sig)).push(f); }
    for (const g of byMods.values()) for (let i = 1; i < g.length; i++) union(g[0].id, g[i].id, 'Same Python code modules (two copies of one script mod)');

    const comps = new Map();
    for (const id of par.keys()) { const r = find(id); (comps.get(r) || comps.set(r, []).get(r)).push(id); }
    const versionGroups = [];
    const olderVersion = new Map(); // id -> keeper id
    for (const ids of comps.values()) {
      if (ids.length < 2) continue;
      const fs = ids.map((i) => files[i]);
      const vers = fs.map((f) => versionOf(f.name) || versionOf(f.rel));
      const allVer = vers.every(Boolean) && new Set(vers.map(String)).size === vers.length;
      const order = fs.map((f, i) => ({ f, v: vers[i] })).sort((a, b) =>
        (allVer ? cmpVer(b.v, a.v) : 0) || b.f.mtime - a.f.mtime);
      const keep = order[0].f.id;
      const why = new Set();
      for (const [k, w] of reasons) { const [a, b] = k.split('-').map(Number); if (ids.includes(a) && ids.includes(b)) why.add(w); }
      versionGroups.push({ keep, ids: order.map((o) => o.f.id), by: allVer ? 'version number' : 'newest file date', reasons: [...why] });
      for (const o of order.slice(1)) olderVersion.set(o.f.id, keep);
    }

    // ---- resource overlaps: merged-package containment + override conflicts ----
    onProgress({ phase: 'Checking for overlapping resources', done: 0, total: 1 });
    const keyMap = new Map();
    for (const f of uniq) if (f.pkg?.ok) f.pkg.keys.forEach((k, i) => { const e = [f.id, f.pkg.fps[i]]; const l = keyMap.get(k); if (l) l.push(e); else keyMap.set(k, [e]); });
    const pairs = new Map();
    for (const [k, es] of keyMap) {
      if (es.length < 2 || es.length > 30) continue;
      for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
        const [x, fx] = es[i], [y, fy] = es[j];
        if (x === y) continue;
        const pk = x < y ? x + '-' + y : y + '-' + x;
        let p = pairs.get(pk); if (!p) pairs.set(pk, p = { n: 0, diff: 0, keys: [] });
        p.n++; if (fx !== fy) p.diff++; if (p.keys.length < 6) p.keys.push(k);
      }
    }
    const prefix = (f) => { const w = f.name.toLowerCase().split(/[_\-\s.]+/)[0]; return w.length >= 3 ? w : null; };
    const sameGroup = (a, b) => par.has(a) && par.has(b) && find(a) === find(b);
    const contained = [], conflicts = [];
    for (const [pk, p] of pairs) {
      const [a, b] = pk.split('-').map(Number);
      if (sameGroup(a, b)) continue;
      const A = files[a], B = files[b];
      const small = A.pkg.count <= B.pkg.count ? A : B, big = small === A ? B : A;
      // Only a true duplicate if every shared resource has the same content, not just the same ID.
      if (p.n === small.pkg.count && small.pkg.count < big.pkg.count && p.diff === 0) {
        contained.push({ inner: small.id, outer: big.id, n: p.n });
      } else {
        const types = {}; for (const k of p.keys) { const t = parseInt(k.slice(0, 8), 16); types[typeName(t)] = 1; }
        const tuning = p.keys.some((k) => !CC_TYPES.has(parseInt(k.slice(0, 8), 16)));
        const sameMod = prefix(A) && prefix(A) === prefix(B);
        conflicts.push({ a, b, n: p.n, types: Object.keys(types), level: sameMod ? 'low' : tuning ? 'high' : 'medium', kind: sameMod ? 'internal' : 'package' });
      }
    }
    // script module conflicts between different script mods
    const modMap = new Map();
    for (const f of uniq) if (f.script?.ok) for (const m of f.script.modules) { const l = modMap.get(m); if (l) l.push(f.id); else modMap.set(m, [f.id]); }
    const spairs = new Map();
    for (const [m, ids] of modMap) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      if (sameGroup(ids[i], ids[j])) continue;
      const pk = ids[i] + '-' + ids[j]; let p = spairs.get(pk); if (!p) spairs.set(pk, p = { n: 0, keys: [] });
      p.n++; if (p.keys.length < 4) p.keys.push(m);
    }
    for (const [pk, p] of spairs) { const [a, b] = pk.split('-').map(Number); conflicts.push({ a, b, n: p.n, types: p.keys, level: 'high', kind: 'script' }); }
    const lr = { high: 0, medium: 1, low: 2 }; conflicts.sort((x, y) => lr[x.level] - lr[y.level] || y.n - x.n);
    const containedIds = new Map(contained.map((c) => [c.inner, c.outer]));

    // ---- outdated ----
    const outdated = [];
    for (const f of mods) {
      const why = []; let level = null;
      const up = (l) => { if (l === 'high' || !level) level = l; };
      if (olderVersion.has(f.id)) { up('high'); why.push(`A newer version is also installed: ${files[olderVersion.get(f.id)].name}`); }
      const hit = broken.find((b) => f.norm.includes(b));
      if (hit) { up('high'); why.push('Matches your known-broken list'); }
      if (patchDate && f.mtime && f.mtime < patchDate && f.cls !== 'broken') {
        if (f.kind === 'script') { up('high'); why.push('Script mod dated before the latest game patch — script mods break most often'); }
        else if (f.cls === 'gameplay') { up('medium'); why.push('Gameplay/tuning mod dated before the latest patch — check for an update'); }
        else if (opts.includeCC) { up('low'); why.push('CC dated before the latest patch (CC rarely breaks)'); }
      }
      if (level) outdated.push({ id: f.id, level, reasons: why });
    }
    const rank = { high: 0, medium: 1, low: 2 };
    outdated.sort((a, b) => rank[a.level] - rank[b.level] || files[a.id].mtime - files[b.id].mtime);

    // ---- folder & file problems ----
    const problems = [];
    for (const f of files) {
      if (f.kind === 'script' && f.depth > 1) problems.push({ id: f.id, level: 'high', msg: `Script mod is ${f.depth} folders deep — the game only loads .ts4script files at most 1 folder deep. Move it up.` });
      if (f.kind === 'package' && f.depth > 5) problems.push({ id: f.id, level: 'high', msg: `Package is ${f.depth} folders deep — the game ignores packages more than 5 folders deep.` });
      if (f.kind === 'archive') problems.push({ id: f.id, level: 'medium', msg: 'Archive was never extracted — the game can\'t read .zip/.rar/.7z. Extract it, then remove the archive.' });
      if (f.cls === 'broken') problems.push({ id: f.id, level: 'high', msg: (f.pkg || f.script).error });
      if (f.cls === 'empty') problems.push({ id: f.id, level: 'low', msg: 'Package contains no resources — does nothing, safe to remove.' });
    }

    const suggested = new Set([...dupOf.keys(), ...olderVersion.keys(), ...containedIds.keys(),
      ...problems.filter((p) => p.level === 'high' && files[p.id].cls === 'broken').map((p) => p.id)]);
    const stats = {
      total: files.length, packages: files.filter((f) => f.kind === 'package').length, scripts: files.filter((f) => f.kind === 'script').length,
      bytes: mods.reduce((s, f) => s + f.size, 0), root: (entries[0]?.path || '').split('/')[0],
    };
    onProgress({ phase: 'Done', done: 1, total: 1 });
    return { files, exactDupes, versionGroups, contained, conflicts, outdated, problems, suggested, stats, dupOf, olderVersion, containedIds };
  }

  // ======================= game error logs (lastException*.txt) =======================
  const ent = (s) => s.replace(/&#13;/g, '').replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const NOT_OBJECTS = new Set(['at', 'function', 'none', 'object', 'sim', 'id']);

  /** Split a log file into reports and pull out what matters from each one. */
  function parseLog(text, fileName = '') {
    const tag = (s, t) => { const m = s.match(new RegExp('<' + t + '>([\\s\\S]*?)</' + t + '>')); return m ? m[1] : ''; };
    const out = [];
    for (const m of String(text).matchAll(/<report>([\s\S]*?)<\/report>/g)) {
      const r = m[1];
      out.push(readReport({ file: fileName, type: tag(r, 'type'), time: tag(r, 'createtime'), category: tag(r, 'categoryid'),
        build: tag(r, 'buildsignature'), data: ent(tag(r, 'desyncdata') || tag(r, 'exceptiondata') || tag(r, 'data')) }));
    }
    return out;
  }

  function readReport(r) {
    const d = r.data;
    r.message = (d.split('\n')[0] || '').trim();
    const ex = d.match(/\(([A-Z]\w*(?:Error|Exception)): ([^\n]*?)\)\s*(?:\n|$)/) || d.match(/\b([A-Z]\w*(?:Error|Exception)): ([^\n]*?)(?:rtim=|\n|$)/);
    r.errType = ex ? ex[1] : ''; r.errText = ex ? ex[2].trim() : '';
    r.frames = [...d.matchAll(/File "([^"]+)", line (\d+), in ([\w<>.]+)/g)].map(([, path, line, fn]) => {
      const mod = /^\.[\\/]/.test(path) || /[\\/]Mods[\\/]/i.test(path) || /\.ts4script/i.test(path);
      let modName = '', inner = '';
      if (mod) {
        const segs = path.replace(/^\.[\\/]/, '').split(/[\\/]/);
        const zi = segs.findIndex((s) => /\.ts4script$/i.test(s));
        const rest = zi >= 0 ? segs.slice(zi + 1) : segs.slice(1);
        modName = zi >= 0 ? segs[zi].replace(/\.ts4script$/i, '') : segs[0];
        inner = rest.join('/').replace(/\.pyc?$/i, '').toLowerCase();
      }
      return { path, line: +line, fn, mod, modName, inner };
    });
    const last = r.frames[r.frames.length - 1];
    r.inModCode = !!(last && last.mod);
    r.objects = [...new Set([...d.matchAll(/\b([A-Za-z_][\w\-]*):0x[0-9a-fA-F]{6,}/g)].map((m) => m[1]).filter((n) => !NOT_OBJECTS.has(n.toLowerCase())))];
    const j = d.match(/Unable to find joint (\S+?)'? on ([A-Za-z_][\w\-]*):0x/);
    r.joint = j ? j[1] : '';
    const mm = (r.errType === 'ModuleNotFoundError' || r.errType === 'ImportError') && r.errText.match(/No module named '([^']+)'/);
    r.missingModule = mm ? mm[1] : '';
    const se = d.match(/Num Save Errors: (\d+)/), le = d.match(/Num Load Errors: (\d+)/);
    r.saveErrors = se ? +se[1] : 0; r.loadErrors = le ? +le[1] : 0;
    const v = (r.build || '').match(/(\d+\.\d+\.\d+\.\d+)-/); r.gameVersion = v ? v[1] : '';
    const cat = r.category.toLowerCase();
    r.kind = r.joint ? 'object-model'
      : r.missingModule ? 'missing-module'
      : /generating potential interactions for/i.test(r.message) && r.objects.length ? 'object-interactions'
      : r.inModCode ? 'mod-code'
      : /whims_tracker|whim_/.test(cat) || /whims_tracker\.py/.test(d) && /guid64/.test(r.errText) ? 'wants'
      : /posture_graph|part\.py|transition_sequence|caches\.py|algos\.py|routing/.test(cat) ? 'routing'
      : 'other';
    return r;
  }

  /** Group reports into findings, ranked by how likely each one is the real cause. */
  function diagnose(reports, R) {
    const scripts = R ? R.files.filter((f) => f.script && f.script.ok) : [];
    const scriptFor = (fr) => scripts.filter((f) => {
      if (fr.modName && f.name.replace(/\.ts4script$/i, '').toLowerCase() === fr.modName.toLowerCase()) return true;
      return !!fr.inner && f.script.modules.some((m) => m === fr.inner || fr.inner.endsWith('/' + m) || m.endsWith('/' + fr.inner));
    }).map((f) => f.id);
    const times = (rs) => rs.map((r) => r.time).filter(Boolean).sort();
    const F = new Map(); // key -> finding
    const add = (key, base, r) => {
      let f = F.get(key); if (!f) F.set(key, f = { ...base, reports: [], fileIds: [] });
      f.reports.push(r);
    };
    for (const r of reports) {
      if (r.kind === 'object-model') {
        const o = r.objects.find((n) => r.message.includes(n)) || r.objects[0];
        add('obj:' + o, { kind: 'object', object: o, level: 'high' }, r); F.get('obj:' + o).joint = r.joint;
      } else if (r.kind === 'object-interactions') {
        for (const o of r.objects) add('obj:' + o, { kind: 'object', object: o, level: 'high' }, r);
      } else if (r.kind === 'missing-module') {
        add('mm:' + r.missingModule, { kind: 'missing-module', module: r.missingModule, level: 'high' }, r);
      } else if (r.kind === 'mod-code') {
        const fr = r.frames[r.frames.length - 1];
        add('mod:' + fr.modName, { kind: 'mod', mod: fr.modName, level: 'high', frame: fr }, r);
      } else if (r.kind === 'wants') add('wants', { kind: 'wants', level: 'medium' }, r);
      else if (r.kind === 'routing') add('routing', { kind: 'routing', level: 'medium' }, r);
      else add('other:' + (r.category || r.errType || 'unknown'), { kind: 'other', category: r.category || r.errType, level: 'low' }, r);
      // mods that only appear part-way through the trail: involved, probably not the cause
      if (r.kind !== 'mod-code') for (const fr of r.frames) if (fr.mod) {
        const k = 'via:' + fr.modName; add(k, { kind: 'mod-via', mod: fr.modName, level: 'low', frame: fr }, r);
      }
    }
    for (const f of F.values()) {
      f.reports = [...new Set(f.reports)];
      f.count = f.reports.length; const t = times(f.reports); f.first = t[0] || ''; f.last = t[t.length - 1] || '';
      if (f.kind === 'mod' || f.kind === 'mod-via') f.fileIds = scriptFor(f.frame);
      if (f.kind === 'missing-module') f.fileIds = scripts.filter((s) => s.script.modules.some((m) => m.startsWith(f.module.replace(/\./g, '/')))).map((s) => s.id);
    }
    // a mod already listed as a real culprit doesn't need a second "passing through" entry
    for (const k of [...F.keys()]) if (k.startsWith('via:') && F.has('mod:' + k.slice(4))) F.delete(k);
    const objectCount = [...F.values()].filter((f) => f.kind === 'object').length;
    if (F.has('routing')) F.get('routing').linkedToObjects = objectCount > 0;
    const rank = { high: 0, medium: 1, low: 2 };
    const firstTime = times(reports)[0];
    for (const f of F.values()) f.firstInSession = !!firstTime && f.first === firstTime;
    // A broken object model is usually the root cause: routing errors follow from it. Earliest errors come next.
    const pri = (f) => (f.kind === 'object' && f.joint ? 0 : 1);
    const list = [...F.values()].sort((a, b) => rank[a.level] - rank[b.level] || pri(a) - pri(b)
      || (b.firstInSession - a.firstInSession) || b.count - a.count);
    const all = times(reports);
    return {
      findings: list,
      summary: {
        reports: reports.length, first: all[0] || '', last: all[all.length - 1] || '',
        gameVersion: (reports.find((r) => r.gameVersion) || {}).gameVersion || '',
        saveErrors: Math.max(0, ...reports.map((r) => r.saveErrors)), loadErrors: Math.max(0, ...reports.map((r) => r.loadErrors)),
        modded: reports.some((r) => /Modded: True/.test(r.data)),
      },
    };
  }

  // ---------- decompression of package resources ----------
  function refpack(src) { // EA's RefPack/QFS compression
    let p = 2; const big = src[0] & 0x80;
    let size = 0; for (let i = 0; i < (big ? 4 : 3); i++) size = size * 256 + src[p++];
    const out = new Uint8Array(size); let o = 0;
    while (p < src.length && o < size) {
      const b0 = src[p++]; let plain, copy = 0, off = 0;
      if (b0 < 0x80) { const b1 = src[p++]; plain = b0 & 3; copy = ((b0 & 0x1C) >> 2) + 3; off = ((b0 & 0x60) << 3) + b1 + 1; }
      else if (b0 < 0xC0) { const b1 = src[p++], b2 = src[p++]; plain = (b1 & 0xC0) >> 6; copy = (b0 & 0x3F) + 4; off = ((b1 & 0x3F) << 8) + b2 + 1; }
      else if (b0 < 0xE0) { const b1 = src[p++], b2 = src[p++], b3 = src[p++]; plain = b0 & 3; copy = ((b0 & 0x0C) << 6) + b3 + 5; off = ((b0 & 0x10) << 12) + (b1 << 8) + b2 + 1; }
      else if (b0 < 0xFC) plain = ((b0 & 0x1F) << 2) + 4;
      else plain = b0 & 3;
      for (let i = 0; i < plain && o < size; i++) out[o++] = src[p++];
      for (let i = 0; i < copy && o < size; i++, o++) out[o] = out[o - off];
      if (b0 >= 0xFC) break;
    }
    return out.subarray(0, o);
  }
  async function inflate(u8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('zlib not supported here');
    const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function resourceData(file, e) {
    const raw = new Uint8Array(await file.slice(e.pos, e.pos + (e.size & 0x7fffffff)).arrayBuffer());
    if (e.comp === 0) return raw;
    if (e.comp === 0x5A42) return inflate(raw);
    if (e.comp === 0xFFFF || e.comp === 0xFFFE) return refpack(raw);
    return raw;
  }

  /** Look inside object definitions/tuning of every package for the object names from a log. */
  async function findObjects(names, R, onProgress = () => {}) {
    const found = new Map(names.map((n) => [n, []]));
    if (!names.length || !R) return found;
    const want = names.map((n) => ({ n, re: new RegExp('(^|[^A-Za-z0-9_])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9_])') }));
    const pk = R.files.filter((f) => f.pkg && f.pkg.ok && f.pkg.objEntries && f.pkg.objEntries.length);
    // Desktop: let the native backend read everything in a few large batches (far fewer round trips).
    if (pk.length && pk[0].file && pk[0].file.abs && typeof window !== 'undefined' && window.__TAURI__) {
      const invoke = window.__TAURI__.core.invoke; let done = 0;
      for (let i = 0; i < pk.length; i += 50) {
        const batch = pk.slice(i, i + 50);
        const hits = await invoke('find_names', { names, files: batch.map((f) => ({ path: f.file.abs, entries: f.pkg.objEntries.map((e) => [e.pos, e.size, e.comp]) })) });
        hits.forEach((idxs, ni) => idxs.forEach((k) => found.get(names[ni]).push(batch[k].id)));
        done += batch.length; onProgress({ done, total: pk.length });
      }
      return found;
    }
    const dec = new TextDecoder('latin1'); let done = 0;
    await pool(pk, 3, async (f) => {
      try {
        let n = 0;
        for (const e of f.pkg.objEntries) {
          if (++n % 200 === 0) await new Promise((r) => setTimeout(r, 0)); // keep the window responsive
          const text = dec.decode(await resourceData(f.file, e));
          for (const w of want) if (w.re.test(text) && !found.get(w.n).includes(f.id)) found.get(w.n).push(f.id);
        }
      } catch { /* unreadable resource: skip this file */ }
      done++; if (done % 40 === 0 || done === pk.length) onProgress({ done, total: pk.length });
    });
    return found;
  }

  // ======================= Tray lots (Library) =======================
  // A lot saved to the Library is a .trayitem (name, creator) plus a .blueprint (the lot itself).
  // The .blueprint is [u32 version][u32 length] + Snappy-compressed data; inside, after a 12-byte header,
  // a protobuf message lists every placed object, each with its object-definition ID (field 15).
  function snappy(src) {
    let p = 0, len = 0, mul = 1;
    for (;;) { const c = src[p++]; len += (c & 0x7f) * mul; mul *= 128; if (c < 0x80) break; }
    const out = new Uint8Array(len); let o = 0;
    while (p < src.length && o < len) {
      const tag = src[p++], t = tag & 3; let l, off;
      if (t === 0) {
        l = tag >> 2;
        if (l >= 60) { const nb = l - 59; l = 0; for (let i = 0; i < nb; i++) l += src[p++] * 2 ** (8 * i); }
        l += 1; out.set(src.subarray(p, p + l), o); o += l; p += l; continue;
      }
      if (t === 1) { l = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | src[p++]; }
      else if (t === 2) { l = (tag >> 2) + 1; off = src[p] | (src[p + 1] << 8); p += 2; }
      else { l = (tag >> 2) + 1; off = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0; p += 4; }
      if (!off || off > o) throw new Error('bad lot data');
      for (let i = 0; i < l; i++, o++) out[o] = out[o - off];
    }
    return out.subarray(0, o);
  }
  // Minimal protobuf reader: varints come back as BigInt (object IDs are 64-bit).
  function pbFields(u8, start = 0, end = u8.length) {
    const out = []; let p = start;
    const vbig = () => { let r = 0n, s = 0n; for (;;) { const c = u8[p++]; r |= BigInt(c & 0x7f) << s; s += 7n; if (c < 0x80) return r; } };
    while (p < end) {
      const key = Number(vbig()), f = key >>> 3, w = key & 7;
      if (w === 0) out.push([f, w, vbig()]);
      else if (w === 1) { out.push([f, w, u8.subarray(p, p + 8)]); p += 8; }
      else if (w === 5) { out.push([f, w, u8.subarray(p, p + 4)]); p += 4; }
      else if (w === 2) { const n = Number(vbig()); out.push([f, w, u8.subarray(p, p + n)]); p += n; }
      else throw new Error('bad field');
      if (p > end) throw new Error('truncated');
    }
    return out;
  }
  const hex16 = (big) => big.toString(16).toUpperCase().padStart(16, '0');

  /** Read a .trayitem: what it is called and who made it. */
  function parseTrayItem(u8) {
    try {
      const f = pbFields(u8, 8, Math.min(u8.length, 8 + new DataView(u8.buffer, u8.byteOffset).getUint32(4, true)));
      const str = (n) => { const x = f.find((e) => e[0] === n && e[1] === 2); return x ? new TextDecoder().decode(x[2]) : ''; };
      const type = f.find((e) => e[0] === 2 && e[1] === 0);
      return { name: str(4), creator: str(7), type: type ? Number(type[2]) : 0 };
    } catch { return { name: '', creator: '', type: 0 }; }
  }

  /** Read a .blueprint: every placed object's definition ID (hex) with how many times it is used. */
  function parseBlueprint(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.length < 16 || dv.getUint32(4, true) !== u8.length - 8) throw new Error("This doesn't look like a lot (.blueprint) file");
    const d = snappy(u8.subarray(8));
    const dd = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const n = dd.getUint32(8, true);
    if (12 + n > d.length) throw new Error('Lot data is incomplete');
    const defs = new Map(); let objects = 0;
    for (const [f, w, v] of pbFields(d, 12, 12 + n)) {
      if (f !== 2 || w !== 2) continue;
      objects++;
      const g = pbFields(v).find((e) => e[0] === 15 && e[1] === 0);
      if (g) { const h = hex16(g[2]); defs.set(h, (defs.get(h) || 0) + 1); }
    }
    return { objects, defs }; // defs: hex instance -> count
  }

  /** Match a lot's objects to the package files that define them. */
  function lotCC(lot, R) {
    const DEF_TYPES = new Set(['C0DB5AE7', '319E4F1D']); // object definition, catalog object
    const byInst = new Map();
    if (R) for (const f of R.files) if (f.pkg && f.pkg.ok) for (const k of f.pkg.keys) {
      if (!DEF_TYPES.has(k.slice(0, 8))) continue;
      const inst = k.slice(18); let l = byInst.get(inst); if (!l) byInst.set(inst, l = new Set()); l.add(f.id);
    }
    const files = new Map(); const missing = []; let ea = 0;
    for (const [inst, count] of lot.defs) {
      const hit = byInst.get(inst);
      if (hit) for (const id of hit) { const e = files.get(id) || { objects: 0, defs: 0 }; e.objects += count; e.defs++; files.set(id, e); }
      else if (/^00000000/.test(inst)) ea++; // EA's own objects use small IDs
      else missing.push({ inst, count });
    }
    return { files, missing, ea, ccDefs: lot.defs.size - ea };
  }

  // ---------- demo / test fixtures ----------
  // keys: [type, group, instHi, instLo, data?, compression?, uncompressedSize?]
  function makePackage(keys, { major = 2, minor = 1 } = {}) {
    const blobs = keys.map((k) => k[4] || new Uint8Array(4));
    const n = keys.length, data = 96, dataLen = blobs.reduce((s, b) => s + b.length, 0), idxPos = data + dataLen, idxSize = 4 + n * 32;
    const buf = new ArrayBuffer(idxPos + idxSize); const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    u8.set([68, 66, 80, 70]); dv.setUint32(4, major, true); dv.setUint32(8, minor, true);
    dv.setUint32(36, n, true); dv.setUint32(44, idxSize, true); dv.setUint32(64, idxPos, true);
    let p = idxPos, at = data; dv.setUint32(p, 0, true); p += 4;
    keys.forEach((k, i) => {
      const b = blobs[i]; u8.set(b, at);
      for (const v of [k[0], k[1], k[2], k[3], at, b.length | 0x80000000, k[6] ?? b.length]) { dv.setUint32(p, v >>> 0, true); p += 4; }
      dv.setUint16(p, k[5] || 0, true); dv.setUint16(p + 2, 1, true); p += 4; at += b.length;
    });
    return u8;
  }
  function makePackageSized(keys) { // same IDs, different content size (an intentional override)
    const u8 = makePackage(keys); const dv = new DataView(u8.buffer); const idx = dv.getUint32(64, true) + 4;
    keys.forEach((_, i) => dv.setUint32(idx + i * 32 + 24, 999, true)); return u8;
  }
  function makeZip(names) {
    const enc = new TextEncoder(); const local = [], central = []; let off = 0;
    for (const nm of names) {
      const nb = enc.encode(nm);
      const lh = new Uint8Array(30 + nb.length); const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(26, nb.length, true); lh.set(nb, 30); local.push(lh);
      const ch = new Uint8Array(46 + nb.length); const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(28, nb.length, true); cv.setUint32(42, off, true); ch.set(nb, 46); central.push(ch);
      off += lh.length;
    }
    const cdSize = central.reduce((s, c) => s + c.length, 0);
    const eo = new Uint8Array(22); const ev = new DataView(eo.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, names.length, true); ev.setUint16(10, names.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true);
    return new Blob([...local, ...central, eo]);
  }
  function demoEntries() {
    const D = (s) => new Date(s).getTime();
    const F = (path, blob, date) => ({ path, file: new File([blob], path.split('/').pop(), { lastModified: D(date) }) });
    const cas = (i) => [[0x034AEECB, 0, 0x1000, i], [0x015A1849, 0, 0x1000, i], [0x00B2D882, 0, 0x1000, i]];
    const hair = makePackage(cas(1));
    const top = makePackage(cas(2));
    const merged = makePackage([...cas(2), ...cas(3), ...cas(4)]);
    const autoA = makePackage([[0xE882D22F, 0, 0, 0xAAAA], [0x545AC67A, 0, 0, 0xAAAA], [0xE882D22F, 0, 0, 0xB1]]);
    const autoB = makePackage([[0xE882D22F, 0, 0, 0xAAAA], [0xE882D22F, 0, 0, 0xB2]]);
    const solOld = makePackage([[0x03B33DDF, 0, 0, 0x501], [0x6017E896, 0, 0, 0x502]]);
    const solNew = makePackage([[0x03B33DDF, 0, 0, 0x501], [0x6017E896, 0, 0, 0x502], [0xCB5FDDC7, 0, 0, 0x503]]);
    const mcccMods = ['mc_cmd_center/mc_main.pyc', 'mc_cmd_center/mc_settings.pyc'];
    return [
      F('Mods/MCCC_2026_10/mc_cmd_center.ts4script', makeZip(mcccMods.concat('mc_cmd_center/mc_new.pyc')), '2026-11-02'),
      F('Mods/MCCC_2026_10/mc_cmd_center.package', makePackage([[0x220557DA, 0, 0, 0x77]]), '2026-11-02'),
      F('Mods/MCCC_2024_3/mc_cmd_center.ts4script', makeZip(mcccMods), '2024-04-10'),
      F('Mods/CC/Hair/ponytail_alpha.package', hair, '2025-06-01'),
      F('Mods/Downloads/ponytail_alpha (1).package', hair, '2025-06-01'),
      F('Mods/CC/Tops/cute_top.package', top, '2025-02-11'),
      F('Mods/CC/merged_clothes.package', merged, '2025-08-20'),
      F('Mods/Gameplay/better_autonomy.package', autoA, '2026-11-10'),
      F('Mods/Gameplay/realistic_autonomy.package', autoB, '2025-12-01'),
      F('Mods/Gameplay/slice_of_life_v1.104.package', solOld, '2025-09-01'),
      F('Mods/Gameplay/slice_of_life_v1.110.package', solNew, '2026-11-05'),
      F('Mods/Scripts/old_teleporter.ts4script', makeZip(['teleporter/main.pyc']), '2024-01-15'),
      F('Mods/Scripts/Extra/Deep/deep_script.ts4script', makeZip(['deepmod/main.pyc']), '2026-11-12'),
      F('Mods/Downloads/new_hair_set.zip', new Blob(['PK']), '2026-11-20'),
      F('Mods/CC/broken_download.package', new Blob([new Uint8Array(40)]), '2026-11-15'),
      F('Mods/CC/sims3_sofa.package', makePackage([[0x319E4F1D, 0, 0, 9]], { minor: 0 }), '2013-05-05'),
      F('Mods/SCCO 6.6.2/SCCO_Main.package', makePackage([[0x03B33DDF, 0, 0, 0x901], [0x03B33DDF, 0, 0, 0x902], [0x03B33DDF, 0, 0, 0x903]]), '2026-11-01'),
      F('Mods/SCCO 6.6.2/Features/SCCO_EP07_DessertAsBaking.package', makePackageSized([[0x03B33DDF, 0, 0, 0x902]]), '2026-11-01'),
      F('Mods/Resource.cfg', new Blob(['Priority 500']), '2014-09-02'),
    ];
  }

  return { scan, parsePackage, parseScript, normName, versionOf, typeName, demoEntries, makePackage, makeZip,
    parseLog, diagnose, findObjects, refpack, snappy, parseBlueprint, parseTrayItem, lotCC };
})();
if (typeof module !== 'undefined') module.exports = Core;
