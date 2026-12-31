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
  ensureOutwardNormals(welded);

  welded.computeBoundingBox();
  const bb = welded.boundingBox;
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
  const loader = new STLLoader();
  const raw = loader.parse(arrayBuffer);
  const res = normalizeImportedGeometry(raw, options);
  raw.dispose();
  return res;
}

/**
 * Parses an OBJ text string, merges all mesh children, and normalizes for CAD Remix mode.
 */
export function parseOBJText(objText, options = {}) {
  const loader = new OBJLoader();
  const root = loader.parse(objText);
  root.updateMatrixWorld(true);

  const parts = [];
  root.traverse((child) => {
    if (child.isMesh && child.geometry && child.geometry.getAttribute('position')) {
      const g = child.geometry.clone();
      g.applyMatrix4(child.matrixWorld);
      parts.push(g);
    }
  });

  if (parts.length === 0) {
    throw new Error('No mesh geometry found in OBJ file.');
  }

  const merged = parts.length === 1 ? parts[0] : combineGeometriesSimple(parts);
  if (parts.length > 1) {
    parts.forEach((p) => p.dispose());
  }

  const res = normalizeImportedGeometry(merged, options);
  merged.dispose();
  return res;
}

/**
 * Imports a browser File (.stl or .obj) and returns normalized geometry + diagnostics.
 */
export async function importMeshFile(file, options = {}) {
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
