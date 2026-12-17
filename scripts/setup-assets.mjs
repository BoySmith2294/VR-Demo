// Copies the MediaPipe tasks-vision WASM fileset into public/wasm and downloads
// Google's pretrained gesture_recognizer.task (float16, Apache-2.0) into public/models.
// It holds the same hand landmark model as hand_landmarker.task plus a gesture classifier. Idempotent: rerunning it
// only changes files that are missing or differ. Runs on `npm install`
// (postinstall) and on `npm run setup-assets`.
//
// Env:
//   HAND_TRACKING_SKIP_MODEL=1  skip the model download (offline install);
//                               the app will not start tracking until it exists.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WASM_DEST = join(ROOT, 'public', 'wasm');
const MODEL_DEST = join(ROOT, 'public', 'models', 'gesture_recognizer.task');
// Pinned model: versioned path `float16/1/` (not `latest`). On 2026-12-17 it was
// byte-identical to `latest` (same GCS md5, Last-Modified 2023-04-26) and to the
// Hugging Face mirror litert-community/MediaPipe-GestureRecognizer (model card: apache-2.0).
// Changing the model means changing all three values together, after testing the new file.
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const MODEL_SHA256 = '97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482';
const MODEL_BYTES = 8_373_440;

const log = (msg) => console.log(`[setup-assets] ${msg}`);

function findWasmSource() {
  const require = createRequire(join(ROOT, 'package.json'));
  // The exports map hides package.json, so resolve the entry and walk up to the
  // directory whose package.json names this package.
  let dir = dirname(require.resolve('@mediapipe/tasks-vision'));
  while (dir !== dirname(dir)) {
    const pj = join(dir, 'package.json');
    if (existsSync(pj) && JSON.parse(readFileSync(pj, 'utf8')).name === '@mediapipe/tasks-vision') {
      return join(dir, 'wasm');
    }
    dir = dirname(dir);
  }
  throw new Error('cannot locate @mediapipe/tasks-vision package root');
}

async function sameBytes(a, b) {
  if (!existsSync(b)) return false;
  const [sa, sb] = await Promise.all([stat(a), stat(b)]);
  if (sa.size !== sb.size) return false;
  const [ba, bb] = await Promise.all([readFile(a), readFile(b)]);
  return ba.equals(bb);
}

async function copyWasm() {
  const src = findWasmSource();
  const files = (await readdir(src)).filter((f) => !f.startsWith('.'));
  if (files.length === 0) throw new Error(`no files in ${src}`);
  await mkdir(WASM_DEST, { recursive: true });
  let copied = 0;
  for (const f of files) {
    const from = join(src, f);
    const to = join(WASM_DEST, f);
    if (await sameBytes(from, to)) continue;
    await copyFile(from, to);
    copied++;
  }
  log(`wasm: ${files.length} files, ${copied} copied, ${files.length - copied} unchanged → public/wasm`);
}

/** @returns {Promise<{ size: number, sha256: string } | null>} */
async function fingerprint(path) {
  if (!existsSync(path)) return null;
  const buf = await readFile(path);
  return { size: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
}

const matchesPin = (fp) => fp !== null && fp.size === MODEL_BYTES && fp.sha256 === MODEL_SHA256;

async function downloadModel() {
  const current = await fingerprint(MODEL_DEST);
  if (matchesPin(current)) {
    log(`model: present, sha256 OK (${current.size} bytes, ${MODEL_SHA256.slice(0, 12)}…), skip download`);
    return;
  }
  if (current) {
    log(`model: existing file does NOT match the pin (${current.size} bytes, sha256 ${current.sha256}); replacing it`);
  }
  if (process.env.HAND_TRACKING_SKIP_MODEL === '1') {
    log('model: MISSING/STALE and HAND_TRACKING_SKIP_MODEL=1, skipped. Run `npm run setup-assets` when online.');
    return;
  }
  await mkdir(dirname(MODEL_DEST), { recursive: true });
  log(`model: downloading ${MODEL_URL}`);
  const res = await fetch(MODEL_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`model download failed: HTTP ${res.status} from ${MODEL_URL}`);
  const part = `${MODEL_DEST}.part`;
  await writeFile(part, Buffer.from(await res.arrayBuffer()));
  const got = await fingerprint(part);
  if (!matchesPin(got)) {
    await rm(part, { force: true });
    throw new Error(
      'model sha256 MISMATCH, refusing to install it.\n' +
        `  url:      ${MODEL_URL}\n` +
        `  expected: ${MODEL_BYTES} bytes, sha256 ${MODEL_SHA256}\n` +
        `  got:      ${got.size} bytes, sha256 ${got.sha256}\n` +
        '  The file at that URL changed or was tampered with. Do not bypass this check:\n' +
        '  test the new model first, then update MODEL_URL / MODEL_SHA256 / MODEL_BYTES in scripts/setup-assets.mjs.',
    );
  }
  await rename(part, MODEL_DEST); // atomic: never leave a half file at the final path
  log(`model: saved ${got.size} bytes, sha256 OK ${got.sha256}`);
}

try {
  await copyWasm();
  await downloadModel();
} catch (err) {
  console.error(`[setup-assets] FAILED: ${err.message}`);
  console.error('[setup-assets] Fix the cause, then run `npm run setup-assets`.');
  process.exit(1);
}
