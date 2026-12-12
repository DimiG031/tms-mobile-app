import fs from 'node:fs';
import { ingressEdits, ingressSource, nativePath } from './lib/gpsNativeIngress.mts';
import { ingressKotlin } from './native/gpsIngressSource.mts';
const mode = process.argv[2];
if (!['--apply', '--remove'].includes(mode ?? '')) throw Error('Use --apply or --remove; rebuild Android.');
const root = new URL('../node_modules/', import.meta.url);
for (const [name, expected] of [['expo-location','19.0.8'],['expo-task-manager','14.0.9']]) {
  if (JSON.parse(fs.readFileSync(new URL(name+'/package.json',root),'utf8')).version !== expected) throw Error('Unsupported native dependency version');
}
const target = new URL(nativePath,root);
if (fs.existsSync(target) && fs.readFileSync(target,'utf8') !== ingressKotlin) throw Error('Native ingress source drift');
const prepared = ingressEdits.map(p => ({file: new URL(p.path,root), source: ingressSource(fs.readFileSync(new URL(p.path,root),'utf8'),p.edits,mode==='--remove')}));
// Validate every file before any mutation. Removing source never deletes runtime journal data.
for (const p of prepared) fs.writeFileSync(p.file,p.source);
if (mode==='--apply') fs.writeFileSync(target,ingressKotlin); else if(fs.existsSync(target)) fs.unlinkSync(target);
console.log('Native GPS ingress candidate '+mode+'. Rebuild required. Existing queues and journal data preserved; Android acceptance pending.');
