const Core = require('../ui-src/core.js');
(async () => {
  const r = await Core.scan(Core.demoEntries(), { patchDate: new Date('2026-10-27').getTime(), brokenList: [] });
  const n = (id) => r.files[id].rel;
  console.log('stats', r.stats);
  console.log('EXACT', r.exactDupes.map(g => g.ids.map(n)));
  console.log('VERSIONS', r.versionGroups.map(g => ({keep: n(g.keep), all: g.ids.map(n), by: g.by, reasons: g.reasons})));
  console.log('CONTAINED', r.contained.map(c => [n(c.inner), n(c.outer)]));
  console.log('CONFLICTS', r.conflicts.map(c => [n(c.a), n(c.b), c.n, c.types, c.level]));
  console.log('OUTDATED', r.outdated.map(o => [n(o.id), o.level, o.reasons]));
  console.log('PROBLEMS', r.problems.map(p => [n(p.id), p.level, p.msg]));
  console.log('SUGGESTED', [...r.suggested].map(n));
  for (const s of ['MCCC_v2024.3.1','slice_of_life_v1.104','ponytail_alpha (1)','hair_01','hair_02','WW_Updated_2025_2','TwistedMexi-TOOL-v1_93']) console.log(s,'->',Core.normName(s+'.package'), Core.versionOf(s));
})();
