import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { reconstructDesign } from '../src/ai/reconstructor.js';
import { encodeRecipeToShareUrl, decodeRecipeFromHash } from '../src/ai/recipeCodec.js';
import { analyzeManifold } from '../src/geometry/manifold.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * Generates a valid synthetic PNG (256x160) using only Node built-in zlib (zero dependencies).
 */
function makeSyntheticSketchPng(width = 256, height = 160) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x++) {
      const idx = rowStart + 1 + x * 3;
      const onBorder = x > 24 && x < width - 24 && y > 35 && y < height - 35 && (Math.abs(y - 36) < 2 || Math.abs(y - (height - 36)) < 2 || Math.abs(x - 25) < 2 || Math.abs(x - (width - 25)) < 2);
      raw[idx] = onBorder ? 40 : 242;
      raw[idx + 1] = onBorder ? 40 : 245;
      raw[idx + 2] = onBorder ? 48 : 250;
    }
  }
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

test('[V280-01] Ergonomic Glasses DSL v2 recipe builds 100% watertight curved frame + linked Mirror X editable pill temples', () => {
  const recipePath = path.join(PROJECT_ROOT, 'examples', 'ergonomic-glasses.recipe.json');
  const recipe = JSON.parse(fs.readFileSync(recipePath, 'utf8'));
  const res = reconstructDesign(recipe);

  assert.equal(res.solids.length, 3, 'Expected curved front frame + left temple + mirrored right temple');
  for (const s of res.solids) {
    const a = analyzeManifold(s.geometry);
    assert.equal(a.isWatertight, true, `${s.name} must be watertight`);
    assert.equal(a.openEdges, 0, `${s.name} must have 0 open edges`);
    assert.equal(a.nonManifoldEdges, 0, `${s.name} must have 0 non-manifold edges`);
  }

  const front = res.solids.find((s) => s.id === 'front_frame');
  const frontBB = analyzeManifold(front.geometry).boundingBox;
  assert.ok(frontBB.depth > 6.5, `Bent front frame Z depth (${frontBB.depth.toFixed(2)} mm) must show facial wrap curvature`);

  const temples = res.solids.filter((s) => s.meta?.sourceType === 'ribbon');
  assert.equal(temples.length, 2, 'Expected 2 linked Mirror X ribbon temples');
  assert.ok(temples[0].meta.mirrorPairId && temples[0].meta.mirrorPairId === temples[1].meta.mirrorPairId);
  assert.equal(temples[0].meta.ribbonParams.profile, 'pill');
  assert.equal(temples[0].meta.ribbonParams.startScale, 1.25);

  for (const s of res.solids) s.geometry.dispose();
});

test('[V280-02] Recipe codec roundtrips deflate-raw base64url losslessly and rejects corrupt/oversized payloads', async () => {
  const recipePath = path.join(PROJECT_ROOT, 'examples', 'ergonomic-glasses.recipe.json');
  const recipe = JSON.parse(fs.readFileSync(recipePath, 'utf8'));

  const encoded = await encodeRecipeToShareUrl(recipe);
  assert.ok(encoded.hash.startsWith('#recipe=z.'), 'Should compress recipe with deflate-raw z. prefix');
  assert.ok(encoded.encodedLength < encoded.rawBytes, 'Compressed payload should be smaller than raw JSON');

  const decoded = await decodeRecipeFromHash(encoded.url);
  assert.deepEqual(decoded, recipe, 'Decoded recipe must exactly match original JSON');

  // Corrupt payload rejected cleanly
  await assert.rejects(() => decodeRecipeFromHash('#recipe=z.!!!invalid!!!'), /Invalid base64url/i);

  // Oversized payload rejected cleanly
  const huge = `#recipe=z.${'A'.repeat(200 * 1024)}`;
  await assert.rejects(() => decodeRecipeFromHash(huge), /size limit/i);
});

test('[V280-03] Clearance offset Boolean subtract expands cutout by exact clearanceMm and stays watertight', () => {
  const makeRecipe = (clearanceMm) => ({
    version: 2,
    name: 'Clearance Test',
    parts: [
      { id: 'plate', type: 'primitive', shape: 'box', width: 40, depth: 40, height: 10 },
      { id: 'pin', type: 'primitive', shape: 'cylinder', radius: 5, height: 20, transform: { position: [0, -5, 0] } },
    ],
    operations: [
      { id: 'plate_with_hole', op: 'subtract', target: 'plate', tool: 'pin', clearanceMm },
    ],
  });

  const tight = reconstructDesign(makeRecipe(0));
  const loose = reconstructDesign(makeRecipe(0.5));

  const aTight = analyzeManifold(tight.solids[0].geometry);
  const aLoose = analyzeManifold(loose.solids[0].geometry);

  assert.equal(aTight.isWatertight, true);
  assert.equal(aLoose.isWatertight, true);
  assert.ok(
    aLoose.volumeCm3 < aTight.volumeCm3 - 0.1,
    `Clearance subtract (${aLoose.volumeCm3.toFixed(3)} cm3) must remove more volume than 0-clearance (${aTight.volumeCm3.toFixed(3)} cm3)`
  );

  tight.solids.forEach((s) => s.geometry.dispose());
  loose.solids.forEach((s) => s.geometry.dispose());
});

test('[V280-04] CLI visual self-check produces 4view.png, overlay.png, report.json, .f3d.json, and .stl', (t) => {
  const chromeCandidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  const hasChrome = chromeCandidates.some((c) => fs.existsSync(c));
  const hasDist = fs.existsSync(path.join(PROJECT_ROOT, 'dist', 'index.html'));
  if (!hasChrome || !hasDist) {
    t.skip('Skipping headless Chrome CLI E2E (Chrome binary or dist/ not available in this environment).');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-check-e2e-'));
  try {
    const sketchPng = path.join(tmpDir, 'sketch.png');
    fs.writeFileSync(sketchPng, makeSyntheticSketchPng(256, 160));
    const f3dOut = path.join(tmpDir, 'glasses.f3d.json');
    const stlOut = path.join(tmpDir, 'glasses.stl');

    execFileSync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, 'scripts', 'cad-render-check.mjs'),
        '--recipe', path.join(PROJECT_ROOT, 'examples', 'ergonomic-glasses.recipe.json'),
        '--sketch', sketchPng,
        '--view', 'front',
        '--out', tmpDir,
        '--export-f3d', f3dOut,
        '--export-stl', stlOut,
      ],
      { cwd: PROJECT_ROOT, timeout: 45000, stdio: 'pipe' }
    );

    const fourView = path.join(tmpDir, '4view.png');
    const overlay = path.join(tmpDir, 'overlay.png');
    const reportPath = path.join(tmpDir, 'report.json');

    assert.ok(fs.statSync(fourView).size > 10 * 1024, '4view.png must be > 10 KB');
    assert.ok(fs.statSync(overlay).size > 10 * 1024, 'overlay.png must be > 10 KB');
    assert.ok(fs.statSync(f3dOut).size > 1024, '.f3d.json export must be non-empty');
    assert.ok(fs.statSync(stlOut).size > 1024, '.stl export must be non-empty');

    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(report.allWatertight, true);
    assert.equal(report.partCount, 3);
    assert.ok(report.shareUrl.startsWith('https://gnyx9807.github.io/freeform-3d-sketch-cad/#recipe='));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
