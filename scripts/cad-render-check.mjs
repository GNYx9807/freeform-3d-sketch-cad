#!/usr/bin/env node
/**
 * Headless Sketch-to-CAD Visual Self-Verification CLI for Freeform 3D Sketch CAD.
 * Usage:
 *   node scripts/cad-render-check.mjs --recipe <recipe.json> [--sketch <sketch.png>]
 *     [--view front|right|top] [--out <dir>] [--export-f3d <out.f3d.json>] [--export-stl <out.stl>]
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as THREE from 'three';

import { reconstructDesign } from '../src/ai/reconstructor.js';
import { encodeRecipeToShareUrl, LIVE_APP_URL } from '../src/ai/recipeCodec.js';
import { analyzeManifold } from '../src/geometry/manifold.js';
import { buildBinarySTL } from '../src/geometry/export.js';
import { AppState } from '../src/core/state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = { view: 'front', out: '/tmp/cad-render-check' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--recipe' && v) { out.recipe = v; i++; }
    else if (k === '--sketch' && v) { out.sketch = v; i++; }
    else if (k === '--view' && v) { out.view = v.toLowerCase(); i++; }
    else if (k === '--out' && v) { out.out = v; i++; }
    else if (k === '--export-f3d' && v) { out.exportF3d = v; i++; }
    else if (k === '--export-stl' && v) { out.exportStl = v; i++; }
  }
  return out;
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const full = path.resolve(distDir, rel);
      if (!full.startsWith(distDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function launchHeadlessChrome(chromeBin) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1024,1024',
      'about:blank',
    ];
    const proc = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`Timed out waiting for Chrome DevTools URL.\n${stderr}`));
    }, 15000);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, browserWsUrl: m[1] });
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  let seq = 1;
  const pending = new Map();
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const close = () => {
    try { ws.close(); } catch {}
  };
  return { send, close };
}

async function renderInHeadlessChrome({ distDir, hash, sketchDataUrl, view, dimsLabel }) {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    throw new Error('No Chrome/Chromium binary found. Set CHROME_PATH env var.');
  }

  const { server, port } = await startStaticServer(distDir);
  let proc = null;
  let cdp = null;
  try {
    const launched = await launchHeadlessChrome(chromeBin);
    proc = launched.proc;
    const browserHttpBase = launched.browserWsUrl.replace(/^ws:\/\//, 'http://').split('/devtools/')[0];
    const targetsResp = await fetch(`${browserHttpBase}/json/list`);
    const targets = await targetsResp.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Could not attach to headless Chrome page target.');
    }

    cdp = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/${hash}` });

    // Wait for window.sketchCAD to finish loading the #recipe= solids
    const evalJs = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Page eval error');
      }
      return res.result?.value;
    };

    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      ready = await evalJs(`Boolean(window.sketchCAD && window.sketchCAD.state && window.sketchCAD.state.solids.size > 0 && !window.location.hash)`);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!ready) {
      throw new Error('Timed out waiting for Freeform 3D Sketch CAD to load #recipe= solids.');
    }

    // 1. Capture high-res 4-view PNG with W x H x D mm banner
    const fourViewDataUrl = await evalJs(`(() => {
      const sm = window.sketchCAD.sceneMgr;
      const baseUrl = sm.capture4ViewSnapshot(1024);
      if (!baseUrl) return null;
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0);
          ctx.fillStyle = 'rgba(11, 14, 20, 0.85)';
          ctx.fillRect(0, c.height - 34, c.width, 34);
          ctx.fillStyle = '#e8eef7';
          ctx.font = 'bold 14px ui-sans-serif, system-ui, sans-serif';
          ctx.fillText(${JSON.stringify(dimsLabel)}, 16, c.height - 12);
          resolve(c.toDataURL('image/png'));
        };
        img.src = baseUrl;
      });
    })()`);

    // 2. Capture aligned orthographic overlay PNG if --sketch was provided
    let overlayDataUrl = null;
    if (sketchDataUrl) {
      overlayDataUrl = await evalJs(`(async () => {
        const sm = window.sketchCAD.sceneMgr;
        const view = ${JSON.stringify(view)};
        const sketchUrl = ${JSON.stringify(sketchDataUrl)};

        const loadImg = (src) => new Promise((res, rej) => {
          const im = new Image();
          im.onload = () => res(im);
          im.onerror = rej;
          im.src = src;
        });

        const sketchImg = await loadImg(sketchUrl);
        const W = Math.max(512, Math.min(1280, sketchImg.naturalWidth || 800));
        const H = Math.max(512, Math.min(1280, sketchImg.naturalHeight || 600));

        // Compute visible solid bounds
        const meshes = sm.getVisibleSolidMeshes();
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const m of meshes) {
          m.updateWorldMatrix(true, false);
          m.geometry.computeBoundingBox();
          const b = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
          minX = Math.min(minX, b.min.x); minY = Math.min(minY, b.min.y); minZ = Math.min(minZ, b.min.z);
          maxX = Math.max(maxX, b.max.x); maxY = Math.max(maxY, b.max.y); maxZ = Math.max(maxZ, b.max.z);
        }
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        const sx = Math.max(10, maxX - minX);
        const sy = Math.max(10, maxY - minY);
        const sz = Math.max(10, maxZ - minZ);
        const dist = Math.max(sx, sy, sz) * 2.4;

        // Render clean orthographic view using existing renderer
        const prevSize = sm.renderer.getSize({ x: 0, y: 0, set(x, y) { this.x = x; this.y = y; return this; } });
        const prevPR = sm.renderer.getPixelRatio();
        const savedHelper = sm.transformHelper.visible;
        const savedPush = sm.pushPull.group.visible;
        const savedGrid = sm.workplane.gridGroup?.visible;
        const savedAxes = sm.axes?.visible;

        sm.transformHelper.visible = false;
        sm.pushPull.group.visible = false;
        if (sm.workplane.gridGroup) sm.workplane.gridGroup.visible = false;
        if (sm.axes) sm.axes.visible = false;

        const savedCamPos = sm.camera.position.clone();
        const savedCamUp = sm.camera.up.clone();
        const savedTarget = sm.controls.target.clone();
        const savedAspect = sm.camera.aspect;

        try {
          sm.camera.aspect = W / H;
          sm.camera.updateProjectionMatrix();
          if (view === 'right') {
            sm.camera.position.set(cx + dist, cy, cz);
            sm.camera.up.set(0, 1, 0);
          } else if (view === 'top') {
            sm.camera.position.set(cx, cy + dist, cz + 0.01);
            sm.camera.up.set(0, 0, -1);
          } else {
            sm.camera.position.set(cx, cy, cz + dist);
            sm.camera.up.set(0, 1, 0);
          }
          sm.camera.lookAt(cx, cy, cz);
          sm.renderer.setPixelRatio(1);
          sm.renderer.setSize(W, H, false);
          sm.renderer.render(sm.scene, sm.camera);

          const out = document.createElement('canvas');
          out.width = W;
          out.height = H;
          const ctx = out.getContext('2d');
          ctx.fillStyle = '#0b0e14';
          ctx.fillRect(0, 0, W, H);
          // Draw original user sketch underneath
          ctx.drawImage(sketchImg, 0, 0, W, H);
          // Composite semi-transparent 3D model render on top
          ctx.globalAlpha = 0.62;
          ctx.drawImage(sm.renderer.domElement, 0, 0, W, H);
          ctx.globalAlpha = 1.0;

          ctx.fillStyle = 'rgba(11, 14, 20, 0.8)';
          ctx.fillRect(10, 10, 260, 26);
          ctx.fillStyle = '#38bdf8';
          ctx.font = 'bold 12px ui-sans-serif, system-ui, sans-serif';
          ctx.fillText('OVERLAY (' + view.toUpperCase() + ') — 3D over Sketch', 18, 27);
          return out.toDataURL('image/png');
        } finally {
          sm.camera.position.copy(savedCamPos);
          sm.camera.up.copy(savedCamUp);
          sm.camera.aspect = savedAspect;
          sm.camera.updateProjectionMatrix();
          sm.controls.target.copy(savedTarget);
          sm.renderer.setPixelRatio(prevPR);
          sm.renderer.setSize(prevSize.x, prevSize.y, false);
          sm.transformHelper.visible = savedHelper;
          sm.pushPull.group.visible = savedPush;
          if (sm.workplane.gridGroup) sm.workplane.gridGroup.visible = savedGrid;
          if (sm.axes) sm.axes.visible = savedAxes;
        }
      })()`);
    }

    return { fourViewDataUrl, overlayDataUrl };
  } finally {
    cdp?.close();
    if (proc) {
      try { proc.kill('SIGTERM'); } catch {}
    }
    server.close();
  }
}

function writeDataUrlPng(dataUrl, outPath) {
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.recipe) {
    console.error('Usage: node scripts/cad-render-check.mjs --recipe <recipe.json> [--sketch <sketch.png>] [--view front|right|top] [--out <dir>] [--export-f3d <out.f3d.json>] [--export-stl <out.stl>]');
    process.exit(1);
  }

  const recipePath = path.resolve(args.recipe);
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });

  const recipe = JSON.parse(fs.readFileSync(recipePath, 'utf8'));
  const rebuilt = reconstructDesign(recipe);
  const encoded = await encodeRecipeToShareUrl(recipe, LIVE_APP_URL);

  // Per-part topology & aggregate metrics
  const partsReport = [];
  let totalTris = 0;
  let totalVolCm3 = 0;
  let totalWeightG = 0;
  let allWatertight = rebuilt.solids.length > 0;
  const totalBox = new THREE.Box3();

  for (const s of rebuilt.solids) {
    const a = analyzeManifold(s.geometry);
    if (!a.isWatertight) allWatertight = false;
    totalTris += a.triangleCount;
    totalVolCm3 += a.volumeCm3;
    totalWeightG += a.plaWeightGrams;
    s.geometry.computeBoundingBox();
    if (s.geometry.boundingBox) totalBox.union(s.geometry.boundingBox);

    partsReport.push({
      id: s.id,
      name: s.name,
      kind: s.kind,
      isWatertight: a.isWatertight,
      openEdges: a.openEdges,
      nonManifoldEdges: a.nonManifoldEdges,
      triangleCount: a.triangleCount,
      volumeCm3: Math.round(a.volumeCm3 * 1000) / 1000,
      plaWeightGrams: Math.round(a.plaWeightGrams * 100) / 100,
      boundingBox: a.boundingBox,
    });
  }

  const totalSize = new THREE.Vector3();
  if (!totalBox.isEmpty()) totalBox.getSize(totalSize);
  const totalDims = {
    widthMm: Math.round(totalSize.x * 100) / 100,
    heightMm: Math.round(totalSize.y * 100) / 100,
    depthMm: Math.round(totalSize.z * 100) / 100,
  };
  const dimsLabel = `${recipe.name || 'Model'}  |  ${totalDims.widthMm.toFixed(1)} × ${totalDims.heightMm.toFixed(1)} × ${totalDims.depthMm.toFixed(1)} mm  |  ${totalWeightG.toFixed(1)} g PLA  |  ${allWatertight ? 'Watertight' : 'NON-MANIFOLD'}`;

  // Optional .stl export
  let stlOutPath = null;
  if (args.exportStl) {
    stlOutPath = path.resolve(args.exportStl);
    fs.mkdirSync(path.dirname(stlOutPath), { recursive: true });
    const stlBuf = buildBinarySTL(rebuilt.solids.map((s) => s.geometry));
    fs.writeFileSync(stlOutPath, Buffer.from(stlBuf));
  }

  // Optional .f3d.json export
  let f3dOutPath = null;
  if (args.exportF3d) {
    f3dOutPath = path.resolve(args.exportF3d);
    fs.mkdirSync(path.dirname(f3dOutPath), { recursive: true });
    const state = new AppState();
    rebuilt.solids.forEach((s, idx) => {
      state.solids.set(s.id, {
        id: s.id,
        name: s.name,
        visible: true,
        kind: s.kind,
        geometry: s.geometry,
        meta: s.meta || {},
        colorIndex: idx,
        position: new THREE.Vector3(0, 0, 0),
        rotation: new THREE.Euler(0, 0, 0),
        scale: new THREE.Vector3(1, 1, 1),
      });
    });
    fs.writeFileSync(f3dOutPath, JSON.stringify(state.exportProjectJSON(), null, 2), 'utf8');
  }

  // Dispose Node-side geometries now that exports & metrics are complete
  for (const s of rebuilt.solids) s.geometry.dispose();

  // Ensure dist/ exists for headless WebGL render
  const distDir = path.join(PROJECT_ROOT, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    execSync('npm run build', { cwd: PROJECT_ROOT, stdio: 'inherit' });
  }

  let sketchDataUrl = null;
  if (args.sketch) {
    const skBuf = fs.readFileSync(path.resolve(args.sketch));
    const ext = path.extname(args.sketch).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
    sketchDataUrl = `data:${mime};base64,${skBuf.toString('base64')}`;
  }

  const { fourViewDataUrl, overlayDataUrl } = await renderInHeadlessChrome({
    distDir,
    hash: encoded.hash,
    sketchDataUrl,
    view: args.view,
    dimsLabel,
  });

  const fourViewPath = path.join(outDir, '4view.png');
  writeDataUrlPng(fourViewDataUrl, fourViewPath);

  let overlayPath = null;
  if (overlayDataUrl) {
    overlayPath = path.join(outDir, 'overlay.png');
    writeDataUrlPng(overlayDataUrl, overlayPath);
  }

  const report = {
    recipeName: recipe.name || path.basename(recipePath),
    allWatertight,
    partCount: partsReport.length,
    totalTriangles: totalTris,
    totalVolumeCm3: Math.round(totalVolCm3 * 1000) / 1000,
    estimatedPlaWeightGrams: Math.round(totalWeightG * 100) / 100,
    totalBoundingBoxMm: totalDims,
    shareUrl: encoded.url,
    encodedChars: encoded.encodedLength,
    files: {
      fourViewPng: fourViewPath,
      overlayPng: overlayPath,
      f3dJson: f3dOutPath,
      stl: stlOutPath,
    },
    parts: partsReport,
  };

  const reportPath = path.join(outDir, 'report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log(`CAD Render Check complete: ${dimsLabel}`);
  console.log(`4-View PNG: ${fourViewPath}`);
  if (overlayPath) console.log(`Overlay PNG: ${overlayPath}`);
  console.log(`Report JSON: ${reportPath}`);
  console.log(`Share URL (${encoded.encodedLength} chars): ${encoded.url}`);

  if (!allWatertight) {
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(`cad-render-check failed: ${err?.message || err}`);
  process.exit(1);
});
