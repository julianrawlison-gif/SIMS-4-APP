// Stand-in for the Tauri backend: an in-memory Windows-style file system.
(() => {
  const FS = new Map(); window.__FS = FS; window.__calls = [];
  const MODS = 'C:\\Users\\j\\Documents\\Electronic Arts\\The Sims 4\\Mods', DL = 'C:\\Users\\j\\Downloads', DESK = 'C:\\Users\\j\\Desktop';
  const listeners = {};
  const put = (abs, blob, mtime) => FS.set(abs, { blob, mtime });
  window.__seed = () => {
    for (const e of Core.demoEntries()) put(MODS + '\\' + e.path.split('/').slice(1).join('\\'), e.file, e.file.lastModified);
    const now = Date.now();
    put(DL + '\\RealisticAutonomy_v2.zip', Core.makeZip(['RealisticAutonomy/realistic_autonomy.package']), now - 60000);
    put(DL + '\\old_teleporter.ts4script', Core.makeZip(['teleporter/main.pyc', 'teleporter/new.pyc']), now - 30000);
    put(DL + '\\vacation_photos.zip', Core.makeZip(['IMG_1.jpg']), now);
  };
  const ext = (p) => p.split('.').pop().toLowerCase();
  const handlers = {
    default_dirs: () => ({ mods: MODS, desktop: DESK, downloads: DL }),
    list_files: ({ root }) => { const name = root.split('\\').pop(); const out = [];
      for (const [abs, f] of FS) if (abs.startsWith(root + '\\') && ['package', 'ts4script', 'zip', 'rar', '7z'].includes(ext(abs)))
        out.push({ path: name + '/' + abs.slice(root.length + 1).replace(/\\/g, '/'), abs, size: f.blob.size, mtime: f.mtime });
      return out; },
    read_range: ({ path, start, len }) => FS.get(path).blob.slice(start, start + len).arrayBuffer(),
    sha256_file: async ({ path }) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await FS.get(path).blob.arrayBuffer())), (b) => b.toString(16).padStart(2, '0')).join(''),
    move_files: ({ fromRoot, toRoot, rels }) => rels.map((rel) => { if (rel === window.__failRel) return { rel, ok: false, error: 'file in use' }; const src = fromRoot + '\\' + rel.replace(/\//g, '\\');
      if (!FS.has(src)) return { rel, ok: false, error: 'Not found' };
      const dst = toRoot + '\\' + rel.replace(/\//g, '\\'); FS.set(dst, FS.get(src)); FS.delete(src); return { rel, ok: true, dest: dst }; }),
    zip_entries: ({ path }) => path.includes('Realistic') ? ['realistic_autonomy.package'] : path.includes('vacation') ? [] : [],
    quarantine_dir: ({ date }) => DESK + '\\Sims4_Mod_Quarantine_' + date,
    install_update: ({ src, modsRoot, destRel }) => { if (destRel.includes('..')) throw 'outside'; const destDir = destRel ? modsRoot + '\\' + destRel.replace(/\//g, '\\') : modsRoot;
      if (ext(src) === 'zip') { const n = src.includes('Realistic') ? ['realistic_autonomy.package'] : []; const d = Date.now();
        n.forEach((x) => put(destDir + '\\' + x, new Blob([Core.makePackage([[0xE882D22F, 0, 0, 0xAAAA], [0xE882D22F, 0, 0, 0xB9]])]), d)); return n.map((x) => destDir + '\\' + x); }
      const name = src.split('\\').pop(); put(destDir + '\\' + name, FS.get(src).blob, Date.now()); return [destDir + '\\' + name]; },
    recent_downloads: ({ dir }) => [...FS].filter(([a]) => a.startsWith(dir + '\\') && ['package', 'ts4script', 'zip', 'rar', '7z'].includes(ext(a)))
      .map(([a, f]) => ({ path: a, name: a.split('\\').pop(), size: f.blob.size, mtime: f.mtime })),
    game_running: () => !!window.__gameRunning,
    find_names: async ({ files, names }) => { const hits = names.map(() => []);  // mirrors the Rust search (uncompressed/zlib/RefPack)
      for (let fi = 0; fi < files.length; fi++) { const blob = FS.get(files[fi].path).blob;
        for (const [pos, size, comp] of files[fi].entries) { let u8 = new Uint8Array(await blob.slice(pos, pos + size).arrayBuffer());
          if (comp === 0x5A42) u8 = new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
          else if (comp === 0xFFFF || comp === 0xFFFE) u8 = Core.refpack(u8);
          const t = new TextDecoder('latin1').decode(u8);
          names.forEach((n, ni) => { if (!hits[ni].includes(fi) && new RegExp('(^|[^A-Za-z0-9_])' + n + '(?![A-Za-z0-9_])').test(t)) hits[ni].push(fi); }); } }
      return hits; },
    watch_downloads: () => null,
    watch_logs: () => null,
    list_tray: ({ modsRoot }) => { const T = modsRoot.replace(/\\Mods$/, '') + '\\Tray\\'; return [...FS].filter(([a]) => a.startsWith(T)).map(([a, f]) => ({ path: a, name: a.slice(T.length), size: f.blob.size, mtime: f.mtime })); },
    holding_dir: ({ modsRoot, part }) => modsRoot.replace(/\\Mods$/, '') + '\\Mods_Disabled_by_Scanner\\' + part,
    clear_cache: ({ modsRoot }) => { const k = modsRoot.replace(/\\Mods$/, '') + '\\localthumbcache.package'; return FS.delete(k); },
    list_logs: () => [...FS].filter(([a]) => /\\last(UI)?Exception[^\\]*\.txt$/i.test(a)).map(([a, f]) => ({ path: a, name: a.split('\\').pop(), size: f.blob.size, mtime: f.mtime })),
  };
  window.__TAURI__ = {
    core: { invoke: async (cmd, args) => { window.__calls.push([cmd, args]); const h = handlers[cmd]; if (!h) throw 'no ' + cmd; return h(args || {}); } },
    dialog: { open: async () => MODS },
    opener: { openUrl: async (u) => window.__calls.push(['openUrl', u]), revealItemInDir: async (p) => window.__calls.push(['reveal', p]) },
    notification: { isPermissionGranted: async () => true, requestPermission: async () => 'granted', sendNotification: (n) => window.__calls.push(['notify', n]) },
    event: { listen: async (n, cb) => { listeners[n] = cb; return () => {}; } },
  };
  window.__emit = (n, payload) => listeners[n] && listeners[n]({ payload });
})();
