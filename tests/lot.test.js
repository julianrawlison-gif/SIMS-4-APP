// Tests for the Lot CC finder. Run: node tests/lot.test.js
const Core = require('../ui-src/core.js');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };
const varint = (n) => { n = BigInt(n); const o = []; do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const field = (f, w, bytes) => [...varint((f << 3) | w), ...(w === 2 ? varint(bytes.length) : []), ...bytes];
const u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const snappyLiteral = (u8) => { // valid Snappy stream made of literal blocks only
  const out = [...varint(u8.length)];
  for (let p = 0; p < u8.length; p += 60) { const n = Math.min(60, u8.length - p); out.push((n - 1) << 2, ...u8.slice(p, p + n)); }
  return out;
};
// a lot with 3 placed objects: two of one CC item, one EA item
const CC = 0xC967F4DA7F855C2An, EA = 134522342n;
const obj = (id, def) => field(2, 2, [...field(1, 0, varint(id)), ...field(15, 0, varint(def))]);
const msg = [...field(1, 0, varint(7)), ...obj(1, CC), ...obj(2, CC), ...obj(3, EA)];
const inner = [...u32(0xfea1baad), ...u32(2), ...u32(msg.length), ...msg];
const comp = snappyLiteral(inner);
const blueprint = new Uint8Array([...u32(1), ...u32(comp.length), ...comp]);

const lot = Core.parseBlueprint(blueprint);
assert(lot.objects === 3 && lot.defs.size === 2, 'reads placed objects and their definitions');
assert(lot.defs.get('C967F4DA7F855C2A') === 2, 'keeps full 64-bit IDs (no rounding)');

// Snappy back-reference: literal "abcd" then copy 8 bytes from 4 back
const sn = Core.snappy(new Uint8Array([12, 3 << 2, 97, 98, 99, 100, 0x01 | ((8 - 4) << 2), 4]));
assert(new TextDecoder().decode(sn) === 'abcdabcdabcd', 'Snappy back-references decode');

// .trayitem: 8-byte header, then name (field 4) and creator (field 7)
const enc = (s) => [...new TextEncoder().encode(s)];
const tiMsg = [...field(2, 0, varint(2)), ...field(4, 2, enc('Test Plaza')), ...field(7, 2, enc('someCreator'))];
const meta = Core.parseTrayItem(new Uint8Array([0, 0, 0, 0, ...u32(tiMsg.length), ...tiMsg]));
assert(meta.name === 'Test Plaza' && meta.creator === 'someCreator' && meta.type === 2, 'reads lot name, creator and type');

(async () => {
  const hi = Number(CC >> 32n), lo = Number(CC & 0xffffffffn);
  const files = [
    ['CC/plaza_bench.package', Core.makePackage([[0xC0DB5AE7, 0, hi, lo]])],
    ['CC/unrelated_sofa.package', Core.makePackage([[0xC0DB5AE7, 0, 1, 2]])],
  ].map(([p, b]) => ({ path: 'Mods/' + p, file: new File([b], p.split('/').pop()) }));
  const R = await Core.scan(files, {});
  const cc = Core.lotCC(lot, R);
  assert(cc.files.size === 1 && R.files[[...cc.files.keys()][0]].name === 'plaza_bench.package', 'matches the lot to the right CC file');
  assert(cc.files.get([...cc.files.keys()][0]).objects === 2, 'counts how many placed objects use it');
  assert(cc.ea === 1 && cc.missing.length === 0, 'separates EA items and reports no missing CC');
  console.log('all lot tests passed');
})();
