import * as THREE from 'three';
import { analyzeManifold } from './manifold.js';

// Per-BufferGeometry topology & local bounding-box cache, invalidated automatically
// whenever `geometry.attributes.position.version` or `geometry.index.version` changes.
const geometryMetricsCache = new WeakMap();

let cacheHits = 0;
let cacheMisses = 0;

export function getMetricsCacheStats() {
  return { hits: cacheHits, misses: cacheMisses };
}

export function resetMetricsCacheStats() {
  cacheHits = 0;
  cacheMisses = 0;
}

/**
 * Returns cached local manifold analysis + local Box3 for a BufferGeometry.
 * Automatically invalidates if the geometry's position or index attribute was mutated in-place.
 */
export function getCachedManifoldEntry(geometry) {
  if (!geometry) return null;
  const pos = geometry.getAttribute?.('position');
  const idx = geometry.getIndex?.() || null;
  const posVersion = pos ? (pos.version ?? 0) : -1;
  const idxVersion = idx ? (idx.version ?? 0) : -1;

  const cached = geometryMetricsCache.get(geometry);
  if (
    cached &&
    cached.posAttr === pos &&
    cached.idxAttr === idx &&
    cached.posVersion === posVersion &&
    cached.idxVersion === idxVersion
  ) {
    cacheHits++;
    return cached;
  }

  cacheMisses++;
  const analysis = analyzeManifold(geometry);
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const localBox = geometry.boundingBox
    ? geometry.boundingBox.clone()
    : new THREE.Box3(
        new THREE.Vector3(...analysis.boundingBox.min),
        new THREE.Vector3(...analysis.boundingBox.max)
      );

  const entry = { posAttr: pos, idxAttr: idx, posVersion, idxVersion, analysis, localBox };
  geometryMetricsCache.set(geometry, entry);
  return entry;
}

/**
 * Computes aggregate scene metrics across visible solid meshes in O(N) without cloning
 * geometries or re-running manifold edge hashing on unchanged meshes.
 */
export function computeSceneSolidMetrics(meshes) {
  if (!meshes || meshes.length === 0) {
    return {
      triangleCount: 0,
      volumeCm3: 0,
      plaWeightGrams: 0,
      openEdges: 0,
      nonManifoldEdges: 0,
      isWatertight: false,
      boundingBox: { width: 0, height: 0, depth: 0 },
    };
  }

  let totalTris = 0;
  let totalVolCm3 = 0;
  let totalWeight = 0;
  let openEdges = 0;
  let nonManifold = 0;
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const worldBox = new THREE.Box3();

  for (const mesh of meshes) {
    if (!mesh?.geometry) continue;
    mesh.updateWorldMatrix(true, false);
    const entry = getCachedManifoldEntry(mesh.geometry);
    if (!entry) continue;

    const a = entry.analysis;
    const det = Math.abs(mesh.matrixWorld.determinant());
    const volScale = Number.isFinite(det) ? det : 0;

    worldBox.copy(entry.localBox).applyMatrix4(mesh.matrixWorld);

    totalTris += a.triangleCount;
    totalVolCm3 += a.volumeCm3 * volScale;
    totalWeight += a.plaWeightGrams * volScale;
    openEdges += a.openEdges;
    nonManifold += a.nonManifoldEdges;
    min.min(worldBox.min);
    max.max(worldBox.max);
  }

  return {
    triangleCount: totalTris,
    volumeCm3: totalVolCm3,
    plaWeightGrams: totalWeight,
    openEdges,
    nonManifoldEdges: nonManifold,
    isWatertight: totalTris > 0 && openEdges === 0 && nonManifold === 0,
    boundingBox: {
      width: Number.isFinite(min.x) ? max.x - min.x : 0,
      height: Number.isFinite(min.y) ? max.y - min.y : 0,
      depth: Number.isFinite(min.z) ? max.z - min.z : 0,
    },
  };
}
