// Tests for the error-log reader and the object finder. Run: node tests/logs.test.js
const Core = require('../ui-src/core.js');
const zlib = require('zlib');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };
const enc = (s) => new TextEncoder().encode(s);

// --- a small log in the game's format (written for this test) ---
const rep = (time, cat, data) => `<report><version>2</version><type>desync</type><createtime>${time}</createtime>` +
  `<buildsignature>Local.Unknown.Unknown.1.130.60.1030-1.200.000.725.Release</buildsignature><categoryid>${cat}</categoryid>` +
  `<desyncdata>${data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '&#13;&#10;')}\nNum Save Errors: 2\nModded: True</desyncdata></report>`;
const log = '<?xml version="1.0" ?><root>' + [
  rep('2026-12-09 10:00:01', 'part.py:268', "Exception in placement (KeyError: 'Unable to find joint b__slot__3 on object_testSofa_01:0x0000111122223333')\nTraceback:\n  File \"T:\\InGame\\Gameplay\\Scripts\\Server\\objects\\part.py\", line 268, in get_joint_transform\nKeyError: 'x'"),
  rep('2026-12-09 10:00:05', 'posture_graph.py:4938', "Posture graph threw an exception (TypeError: 'NoneType' object is not iterable)\n  File \"postures\\posture_graph.py\", line 4938, in heuristic_fn_right\nTypeError: x"),
  rep('2026-12-09 10:00:06', 'state.py:3005', "Exception while generating potential interactions for object_lamp_Creator2023:0x00aa00bb00cc00dd: (KeyError: None)\n  File \"T:\\InGame\\Gameplay\\Scripts\\Server\\objects\\components\\state.py\", line 3005, in get_state\nKeyError: None"),
  rep('2026-12-09 10:00:07', 'cool_mod.py:12', "Exception in update (AttributeError: 'NoneType' object has no attribute 'foo')\n  File \"T:\\InGame\\Gameplay\\Scripts\\Server\\zone.py\", line 523, in update\n  File \".\\CoolMod\\coolmod\\main.py\", line 12, in tick\nAttributeError: x"),
  rep('2026-12-09 10:00:08', 'mod_loader.py:1', "Failed to load (ModuleNotFoundError: No module named 'oldlib.core')\n  File \".\\Other\\loader.py\", line 1, in load\nModuleNotFoundError: x"),
].join('\n') + '</root>';

const reps = Core.parseLog(log, 'lastException.txt');
assert(reps.length === 5, 'reads 5 reports');
assert(reps[0].kind === 'object-model' && reps[0].joint === 'b__slot__3', 'broken object model + joint');
assert(reps[2].kind === 'object-interactions' && reps[2].objects[0] === 'object_lamp_Creator2023', 'object interaction error names the object');
assert(reps[3].kind === 'mod-code' && reps[3].frames[1].modName === 'CoolMod' && reps[3].frames[1].inner === 'coolmod/main', 'error inside a script mod');
assert(reps[4].missingModule === 'oldlib.core', 'missing module');

(async () => {
  // --- fake Mods: packages that define the objects, compressed three different ways ---
  const OBJD = 0xC0DB5AE7;
  const refpackLiteral = (u8) => { // minimal RefPack encoder: literal blocks + end marker
    const out = [0x10, 0xFB, (u8.length >> 16) & 255, (u8.length >> 8) & 255, u8.length & 255]; let p = 0;
    while (u8.length - p >= 4) { const n = Math.min(112, (u8.length - p) & ~3); out.push(0xE0 + ((n - 4) >> 2)); for (let i = 0; i < n; i++) out.push(u8[p++]); }
    out.push(0xFC + (u8.length - p)); while (p < u8.length) out.push(u8[p++]);
    return new Uint8Array(out);
  };
  const sofaTxt = enc('\x14object_testSofa_01\x00tuning');
  const files = [
    ['CC/sofa.package', Core.makePackage([[OBJD, 0, 0, 1, sofaTxt, 0]])],
    ['CC/lamp_zlib.package', Core.makePackage([[OBJD, 0, 0, 2, new Uint8Array(zlib.deflateSync(enc('name=object_lamp_Creator2023;'))), 0x5A42, 29]])],
    ['CC/lamp_refpack.package', Core.makePackage([[OBJD, 0, 0, 3, refpackLiteral(enc('xx object_lamp_Creator2023 yy')), 0xFFFF, 29]])],
    ['CC/similar_name.package', Core.makePackage([[OBJD, 0, 0, 4, enc('object_testSofa_010'), 0]])],
    ['Scripts/CoolMod.ts4script', Core.makeZip(['coolmod/main.pyc', 'coolmod/util.pyc'])],
    ['Scripts/oldstuff.ts4script', Core.makeZip(['oldlib/core/thing.pyc'])],
  ].map(([p, b]) => ({ path: 'Mods/' + p, file: new File([b], p.split('/').pop(), { lastModified: Date.now() }) }));
  const R = await Core.scan(files, {});

  // RefPack with a back-reference: "abc" + copy 6 from 3 back + "X"
  const rp = Core.refpack(new Uint8Array([0x10, 0xFB, 0, 0, 10, 0x0F, 2, 97, 98, 99, 0xFD, 88]));
  assert(new TextDecoder().decode(rp) === 'abcabcabcX', 'RefPack back-references decode');

  const found = await Core.findObjects(['object_testSofa_01', 'object_lamp_Creator2023', 'object_notInstalled_01'], R);
  const names = (n) => found.get(n).map((id) => R.files[id].name).sort();
  assert(JSON.stringify(names('object_testSofa_01')) === '["sofa.package"]', 'finds uncompressed object, ignores similar names');
  assert(JSON.stringify(names('object_lamp_Creator2023')) === '["lamp_refpack.package","lamp_zlib.package"]', 'finds zlib and RefPack compressed objects');
  assert(found.get('object_notInstalled_01').length === 0, 'reports objects not in Mods');

  const d = Core.diagnose(reps, R);
  const k = d.findings.map((f) => f.kind + ':' + (f.object || f.mod || f.module || ''));
  assert(k[0] === 'object:object_testSofa_01', 'broken model ranks first: ' + k.join(', '));
  const mod = d.findings.find((f) => f.kind === 'mod');
  assert(mod && mod.fileIds.map((id) => R.files[id].name)[0] === 'CoolMod.ts4script', 'maps the erroring code to CoolMod.ts4script');
  const mm = d.findings.find((f) => f.kind === 'missing-module');
  assert(mm && mm.fileIds.map((id) => R.files[id].name)[0] === 'oldstuff.ts4script', 'maps a missing module to the file that should contain it');
  assert(d.summary.saveErrors === 2 && d.summary.gameVersion === '1.130.60.1030', 'summary: save errors and game version');
  console.log('all log tests passed');
})();
