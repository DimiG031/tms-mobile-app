import { patches, probeSource } from "./lib/gpsNativeProbe.mts";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ingressEdits, ingressSource } from './lib/gpsNativeIngress.mts';
import { ingressKotlin } from './native/gpsIngressSource.mts';
for(const patch of ingressEdits){
 const source=fs.readFileSync(new URL('../node_modules/'+patch.path,import.meta.url),'utf8');
 const result=ingressSource(source,patch.edits);
 const probes=patches.find(p=>p.path===patch.path)?.edits ?? [];
 const probed=probeSource(source,probes);
 assert.equal(ingressSource(ingressSource(probed,patch.edits),patch.edits,true),probed);
 assert.equal(ingressSource(result,patch.edits),result);
 assert.equal(ingressSource(result,patch.edits,true),source);
 for(const [before,after] of patch.edits){
  assert.throws(()=>ingressSource(source.replace(before,''),patch.edits));
  assert.throws(()=>ingressSource(source+'\n'+before,patch.edits));
  assert.throws(()=>ingressSource(result+'\n'+after,patch.edits));
 }
}
assert.ok(ingressKotlin.includes('check(edit.commit())'));
assert.ok(ingressKotlin.includes('row.getString("owner") == cfg.getString("owner")'));
assert.ok(!ingressKotlin.includes('http'));
console.log('Native ingress patch: drift, duplicate, idempotent/remove source guards passed; not an Android execution test');
