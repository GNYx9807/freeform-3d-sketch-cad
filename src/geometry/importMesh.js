import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { analyzeManifold, ensureOutwardNormals, mergeAndWeld } from './manifold.js';
import { combineGeometriesSimple } from './mirror.js';

export const UNIT_SCALE_FACTORS = {
  mm: 1,
  cm: 10,
  in: 25.4,
};

export const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB tablet safety cap
export const MAX_IMPORT_TRIANGLES = 250000;

/**
 * Validates raw STL ArrayBuffer before passing to Three.js STLLoader to prevent
 * malformed 84-byte binary STL header OOM crashes and DataView RangeErrors.
 */
export function validateSTLBuffer(arrayBuffer) {
  if (!arrayBuffer || typeof arrayBuffer.byteLength !== 'number' || arrayBuffer.byteLength === 0) {
    throw new Error('STL file is empty.');
  }
  if (arrayBuffer.byteLength > MAX_IMPORT_FILE_BYTES) {
    throw new Error(`STL file exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB tablet safety limit.`);
  }

  const bytes = new Uint8Array(arrayBuffer);
  // Check whether buffer looks like ASCII STL ("solid ...")
  let isAscii = false;
  if (bytes.length >= 15) {
    const headLen = Math.min(256, bytes.length);
    let head = '';
    for (let i = 0; i < headLen; i++) head += String.fromCharCode(bytes[i]);
    if (/^\s*solid\b/i.test(head) && head.includes('facet')) {
      isAscii = true;
    } else if (/^\s*solid\b/i.test(head) && bytes.length < 84) {
      // Short ASCII file without binary header
      isAscii = true;
    }
  }

  if (!isAscii) {
    if (bytes.length < 84) {
      throw new Error('STL file is truncated or corrupted (missing 84-byte binary header).');
    }
    const view = new DataView(arrayBuffer);
    const faces = view.getUint32(80, true);
    if (faces === 0) {
      throw new Error('STL file contains 0 triangles.');
    }
    if (faces > MAX_IMPORT_TRIANGLES) {
      throw new Error(`STL file has ${faces.toLocaleString()} triangles (limit: ${MAX_IMPORT_TRIANGLES.toLocaleString()} for tablet stability).`);
    }
    const expectedBytes = 84 + faces * 50;
    if (expectedBytes > bytes.length) {
      throw new Error(`Corrupted binary STL: header declares ${faces} triangles (${expectedBytes} bytes) but file is only ${bytes.length} bytes.`);
    }
  }
}

/**
 * Normalizes an imported BufferGeometry into millimeter-scale, welded, outward-facing
 * topology resting on Y=0 (centered on XZ by default). Detects extreme scales.
 */
export function normalizeImportedGeometry(rawGeometry, options = {}) {
  const unit = options.unit in UNIT_SCALE_FACTORS ? options.unit : 'mm';
  const scaleFactor = UNIT_SCALE_FACTORS[unit];
  const centerXZ = options.centerXZ !== false;
  const dropToBed = options.dropToBed !== false;
  const weldTol = options.weldTol ?? 1e-4;

  const geo = rawGeometry.clone();
  if (scaleFactor !== 1) {
    geo.scale(scaleFactor, scaleFactor, scaleFactor);
  }

  const welded = mergeAndWeld(geo, weldTol);
  geo.dispose();
  const posAttr = welded.getAttribute('position');
  const idxAttr = welded.getIndex();
  const triCount = idxAttr ? idxAttr.count / 3 : (posAttr ? posAttr.count / 3 : 0);
  if (!posAttr || posAttr.count < 3 || triCount < 1) {
    welded.dispose();
    throw new Error('Imported mesh contains no valid triangles.');
  }
  if (triCount > MAX_IMPORT_TRIANGLES) {
    welded.dispose();
    throw new Error(`Imported mesh has ${Math.round(triCount).toLocaleString()} triangles (limit: ${MAX_IMPORT_TRIANGLES.toLocaleString()}).`);
  }
  ensureOutwardNormals(welded);

  welded.computeBoundingBox();
  const bb = welded.boundingBox;
  if (!bb || bb.isEmpty() || !Number.isFinite(bb.min.y)) {
    welded.dispose();
    throw new Error('Imported mesh has invalid or non-finite coordinates.');
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  bb.getCenter(center);
  bb.getSize(size);

  const tx = centerXZ ? -center.x : 0;
  const ty = dropToBed ? -bb.min.y : 0;
  const tz = centerXZ ? -center.z : 0;
  if (Math.abs(tx) > 1e-6 || Math.abs(ty) > 1e-6 || Math.abs(tz) > 1e-6) {
    welded.translate(tx, ty, tz);
  }

  welded.computeVertexNormals();
  welded.computeBoundingBox();
  welded.computeBoundingSphere();

  const analysis = analyzeManifold(welded, weldTol);
  const maxDim = Math.max(analysis.boundingBox.width, analysis.boundingBox.height, analysis.boundingBox.depth);

  let scaleWarning = null;
  if (maxDim > 0 && maxDim < 2.0) {
    scaleWarning = {
      kind: 'too_small',
      maxDimMm: maxDim,
      message: `Imported model is tiny (${maxDim.toFixed(2)} mm max). It may be in inches or cm.`,
    };
  } else if (maxDim > 800) {
    scaleWarning = {
      kind: 'too_large',
      maxDimMm: maxDim,
      message: `Imported model is very large (${maxDim.toFixed(0)} mm max). Consider scaling down.`,
    };
  }

  return { geometry: welded, analysis, scaleWarning, unit };
}

/**
 * Parses a Binary or ASCII STL ArrayBuffer and normalizes it for CAD Remix mode.
 */
export function parseSTLBuffer(arrayBuffer, options = {}) {
  validateSTLBuffer(arrayBuffer);
  const loader = new STLLoader();
  const raw = loader.parse(arrayBuffer);
  try {
    return normalizeImportedGeometry(raw, options);
  } finally {
    raw.dispose();
  }
}

/**
 * Parses an OBJ text string, merges all mesh children, and normalizes for CAD Remix mode.
 */
export function parseOBJText(objText, options = {}) {
  if (typeof objText !== 'string' || objText.trim().length === 0) {
    throw new Error('OBJ file is empty.');
  }
  if (objText.length > MAX_IMPORT_FILE_BYTES) {
    throw new Error(`OBJ file exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB tablet safety limit.`);
  }
  const loader = new OBJLoader();
  const root = loader.parse(objText);
  root.updateMatrixWorld(true);

  const parts = [];
  let totalVerts = 0;
  root.traverse((child) => {
    if (child.isMesh && child.geometry && child.geometry.getAttribute('position')) {
      const g = child.geometry.clone();
      g.applyMatrix4(child.matrixWorld);
      totalVerts += g.getAttribute('position').count;
      parts.push(g);
    }
  });

  if (parts.length === 0) {
    throw new Error('No mesh geometry found in OBJ file.');
  }
  if (totalVerts > MAX_IMPORT_TRIANGLES * 3) {
    parts.forEach((p) => p.dispose());
    throw new Error(`OBJ mesh exceeds tablet triangle limit (${MAX_IMPORT_TRIANGLES.toLocaleString()}).`);
  }

  const merged = parts.length === 1 ? parts[0] : combineGeometriesSimple(parts);
  if (parts.length > 1) {
    parts.forEach((p) => p.dispose());
  }

  try {
    return normalizeImportedGeometry(merged, options);
  } finally {
    merged.dispose();
  }
}

/**
 * Imports a browser File (.stl or .obj) and returns normalized geometry + diagnostics.
 */
export async function importMeshFile(file, options = {}) {
  if (file && typeof file.size === 'number' && file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error(`File exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB tablet safety limit.`);
  }
  const fileName = file?.name || 'imported_mesh';
  const ext = fileName.split('.').pop()?.toLowerCase();

  if (ext === 'stl') {
    const buffer = await file.arrayBuffer();
    const res = parseSTLBuffer(buffer, options);
    return {
      name: fileName.replace(/\.[^.]+$/, ''),
      format: 'stl',
      sourceFile: fileName,
      ...res,
    };
  }

  if (ext === 'obj') {
    const text = await file.text();
    const res = parseOBJText(text, options);
    return {
      name: fileName.replace(/\.[^.]+$/, ''),
      format: 'obj',
      sourceFile: fileName,
      ...res,
    };
  }

  throw new Error(`Unsupported mesh format ".${ext}". Please import a .STL or .OBJ file.`);
}
