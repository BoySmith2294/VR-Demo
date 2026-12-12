// Load skeleton.glb with the app's own three.js GLTFLoader (Node, no WebGL) and check it against skeleton.json.
// Run from the app folder: node tools/anatomy/verify_glb.mjs [public/models/anatomy]
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Box3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const dir = process.argv[2] ?? 'public/models/anatomy';
const glbPath = join(dir, 'skeleton.glb');
const meta = JSON.parse(readFileSync(join(dir, 'skeleton.json'), 'utf8'));
const buf = readFileSync(glbPath);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

const gltf = await new Promise((resolve, reject) => new GLTFLoader().parse(ab, '', resolve, reject));
const meshes = [];
gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });

const fail = [];
const byId = new Map(meta.bones.map((b) => [b.id, b]));
let tris = 0;
const nodeOf = (m) => (byId.has(m.name) ? m : m.parent); // exporter may wrap a mesh in its node
const seen = new Set();
for (const m of meshes) {
  const node = nodeOf(m);
  const b = byId.get(node.name);
  if (!b) { fail.push(`mesh not in json: ${m.name}`); continue; }
  seen.add(b.id);
  if (node.userData.name !== b.name) fail.push(`userData.name mismatch ${b.id}: ${node.userData.name}`);
  if (node.parent?.name !== b.group) fail.push(`group node mismatch ${b.id}: ${node.parent?.name}`);
  const g = m.geometry;
  tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
  if (!g.attributes.normal) fail.push(`no normals ${b.id}`);
}
for (const id of byId.keys()) if (!seen.has(id)) fail.push(`missing in glb: ${id}`);

const box = new Box3().setFromObject(gltf.scene);
const size = box.max.clone().sub(box.min);
console.log(JSON.stringify({
  file: glbPath,
  bytes: statSync(glbPath).size,
  meshes: meshes.length,
  bonesInJson: meta.bones.length,
  tris,
  trisInJson: meta.counts.tris,
  extensionsUsed: gltf.parser.json.extensionsUsed ?? [],
  sizeMetres: size.toArray().map((v) => +v.toFixed(3)),
  groups: gltf.scene.children.flatMap((c) => (c.children.length ? [c.name] : c.children.map((x) => x.name))),
  sample: meshes.slice(0, 3).map((m) => ({ name: nodeOf(m).name, userData: nodeOf(m).userData })),
}, null, 1));
if (fail.length) { console.error('FAIL', fail.slice(0, 20), fail.length); process.exit(1); }
console.log('VERIFY_OK');
