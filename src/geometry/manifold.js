import * as THREE from 'three';

export const PLA_DENSITY_G_CM3 = 1.24;

/**
 * Welds coincident vertices using an integer spatial hash grid, removes degenerate
 * triangles, and returns a clean indexed BufferGeometry with position, normal, and uv.
 */
export function mergeAndWeld(geometry, tol = 1e-4, options = {}) {
  const safeTol = Number.isFinite(tol) && tol > 0 ? tol : 1e-4;
  const skipAreaFilter = Boolean(options.skipAreaFilter);
  const posAttr = geometry.getAttribute('position');
  if (!posAttr || posAttr.count === 0) {
    return new THREE.BufferGeometry();
  }

  const invTol = 1 / Math.max(safeTol, 1e-7);
  const srcIndex = geometry.getIndex();
  const triCount = srcIndex ? Math.floor(srcIndex.count / 3) : Math.floor(posAttr.count / 3);

  const vertexMap = new Map();
  const positions = [];
  const indices = [];

  const isVertFinite = (srcIdx) =>
    Number.isFinite(posAttr.getX(srcIdx)) &&
    Number.isFinite(posAttr.getY(srcIdx)) &&
    Number.isFinite(posAttr.getZ(srcIdx));

  const getVertIndex = (srcIdx) => {
    const x = posAttr.getX(srcIdx);
    const y = posAttr.getY(srcIdx);
    const z = posAttr.getZ(srcIdx);
    const kx = Math.round(x * invTol);
    const ky = Math.round(y * invTol);
    const kz = Math.round(z * invTol);
    const key = `${kx},${ky},${kz}`;
    let id = vertexMap.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      vertexMap.set(key, id);
      positions.push(x, y, z);
    }
    return id;
  };

  for (let i = 0; i < triCount; i++) {
    const i0 = srcIndex ? srcIndex.getX(i * 3) : i * 3;
    const i1 = srcIndex ? srcIndex.getX(i * 3 + 1) : i * 3 + 1;
    const i2 = srcIndex ? srcIndex.getX(i * 3 + 2) : i * 3 + 2;
    if (!isVertFinite(i0) || !isVertFinite(i1) || !isVertFinite(i2)) continue;

    const a = getVertIndex(i0);
    const b = getVertIndex(i1);
    const c = getVertIndex(i2);
    if (a === b || b === c || c === a) continue;

    if (!skipAreaFilter) {
      // Skip near-zero area degenerate triangles
      const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
      const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
      const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      if (cx * cx + cy * cy + cz * cz < 1e-16) continue;
    }

    indices.push(a, b, c);
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(indices);
  ensureUVAttribute(out);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Resolves T-junctions created by CSG triangle splitting by subdividing any open edge
 * that passes through another vertex in the mesh within `tol`.
 */
export function resolveTJunctions(geometry, tol = 1e-3, maxPasses = 4) {
  const safeTol = Number.isFinite(tol) && tol > 0 ? tol : 1e-3;
  const posAttr = geometry.getAttribute('position');
  const idxAttr = geometry.getIndex();
  if (!posAttr || !idxAttr) return geometry;

  const positions = Array.from(posAttr.array);
  const vertCount = positions.length / 3;
  let tris = [];
  for (let i = 0; i < idxAttr.count; i += 3) {
    tris.push([idxAttr.getX(i), idxAttr.getX(i + 1), idxAttr.getX(i + 2)]);
  }

  const tolSq = safeTol * safeTol;
  const keyOf = (u, v) => (u < v ? `${u}_${v}` : `${v}_${u}`);

  // Build 3D uniform spatial hash grid lazily only if open edges exist
  let spatialGrid = null;
  let invCell = 1;
  const ensureSpatialGrid = () => {
    if (spatialGrid) return;
    let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
    let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
    for (let w = 0; w < vertCount; w++) {
      const px = positions[w * 3], py = positions[w * 3 + 1], pz = positions[w * 3 + 2];
      if (px < bMinX) bMinX = px;
      if (py < bMinY) bMinY = py;
      if (pz < bMinZ) bMinZ = pz;
      if (px > bMaxX) bMaxX = px;
      if (py > bMaxY) bMaxY = py;
      if (pz > bMaxZ) bMaxZ = pz;
    }
    const diag = Math.hypot(bMaxX - bMinX, bMaxY - bMinY, bMaxZ - bMinZ);
    const cellsPerAxis = Math.max(1, Math.min(32, Math.cbrt(Math.max(1, vertCount))));
    const cellSize = Math.max(safeTol * 4, diag / cellsPerAxis, 1e-4);
    invCell = 1 / cellSize;
    spatialGrid = new Map();
    for (let w = 0; w < vertCount; w++) {
      const cx = Math.floor(positions[w * 3] * invCell);
      const cy = Math.floor(positions[w * 3 + 1] * invCell);
      const cz = Math.floor(positions[w * 3 + 2] * invCell);
      const ck = `${cx},${cy},${cz}`;
      let bucket = spatialGrid.get(ck);
      if (!bucket) {
        bucket = [];
        spatialGrid.set(ck, bucket);
      }
      bucket.push(w);
    }
  };

  for (let pass = 0; pass < maxPasses; pass++) {
    // Count undirected edges to focus only on boundary (open) edges
    const edgeCount = new Map();
    for (const [a, b, c] of tris) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = keyOf(u, v);
        edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
      }
    }

    const openEdges = [];
    for (const [k, count] of edgeCount.entries()) {
      if (count === 1) openEdges.push(k);
    }
    if (openEdges.length === 0) break;

    ensureSpatialGrid();

    // Map each open edge key -> sorted array of interior vertices lying on it
    const edgeSplits = new Map();
    let anySplit = false;

    for (const k of openEdges) {
      const [uStr, vStr] = k.split('_');
      const u = Number(uStr);
      const v = Number(vStr);

      const ax = positions[u * 3], ay = positions[u * 3 + 1], az = positions[u * 3 + 2];
      const bx = positions[v * 3], by = positions[v * 3 + 1], bz = positions[v * 3 + 2];
      const ex = bx - ax, ey = by - ay, ez = bz - az;
      const lenSq = ex * ex + ey * ey + ez * ez;
      if (lenSq < tolSq) continue;

      const minX = Math.min(ax, bx) - safeTol, maxX = Math.max(ax, bx) + safeTol;
      const minY = Math.min(ay, by) - safeTol, maxY = Math.max(ay, by) + safeTol;
      const minZ = Math.min(az, bz) - safeTol, maxZ = Math.max(az, bz) + safeTol;

      const cx0 = Math.floor(minX * invCell), cx1 = Math.floor(maxX * invCell);
      const cy0 = Math.floor(minY * invCell), cy1 = Math.floor(maxY * invCell);
      const cz0 = Math.floor(minZ * invCell), cz1 = Math.floor(maxZ * invCell);

      const hits = [];
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const bucket = spatialGrid.get(`${cx},${cy},${cz}`);
            if (!bucket) continue;
            for (let bi = 0; bi < bucket.length; bi++) {
              const w = bucket[bi];
              if (w === u || w === v) continue;
              const px = positions[w * 3], py = positions[w * 3 + 1], pz = positions[w * 3 + 2];
              if (px < minX || px > maxX || py < minY || py > maxY || pz < minZ || pz > maxZ) continue;
              const t = ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / lenSq;
              if (t <= 1e-4 || t >= 1 - 1e-4) continue;
              const dx = ax + t * ex - px;
              const dy = ay + t * ey - py;
              const dz = az + t * ez - pz;
              if (dx * dx + dy * dy + dz * dz <= tolSq) {
                hits.push({ w, t });
              }
            }
          }
        }
      }

      if (hits.length > 0) {
        hits.sort((p, q) => p.t - q.t);
        edgeSplits.set(k, { u, v, hits: hits.map((h) => h.w) });
        anySplit = true;
      }
    }

    if (!anySplit) break;

    const getOrderedSplits = (a, b) => {
      const k = keyOf(a, b);
      const entry = edgeSplits.get(k);
      if (!entry) return null;
      return entry.u === a ? entry.hits : [...entry.hits].reverse();
    };

    const nextTris = [];
    for (const [a, b, c] of tris) {
      const sab = getOrderedSplits(a, b);
      const sbc = getOrderedSplits(b, c);
      const sca = getOrderedSplits(c, a);
      if (!sab && !sbc && !sca) {
        nextTris.push([a, b, c]);
        continue;
      }
      // Build subdivided boundary polygon and fan-triangulate from the vertex with fewest splits
      const poly = [];
      poly.push(a);
      if (sab) poly.push(...sab);
      poly.push(b);
      if (sbc) poly.push(...sbc);
      poly.push(c);
      if (sca) poly.push(...sca);

      // Rotate so the fan anchor is an original corner opposite the most split edge
      let anchorIdx = 0;
      if (sab && !sbc && !sca) anchorIdx = poly.indexOf(c);
      else if (sbc && !sab && !sca) anchorIdx = poly.indexOf(a);
      else if (sca && !sab && !sbc) anchorIdx = poly.indexOf(b);

      const anchor = poly[anchorIdx];
      for (let i = 1; i < poly.length - 1; i++) {
        const v1 = poly[(anchorIdx + i) % poly.length];
        const v2 = poly[(anchorIdx + i + 1) % poly.length];
        if (anchor !== v1 && v1 !== v2 && v2 !== anchor) {
          nextTris.push([anchor, v1, v2]);
        }
      }
    }
    tris = nextTris;
  }

  const outIndices = [];
  for (const [a, b, c] of tris) {
    outIndices.push(a, b, c);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(outIndices);
  ensureUVAttribute(out);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Stitches sub-micron boundary slits left after CSG splitting by merging pairs of
 * open-edge vertices closer than `maxGapMm` (midpoint + collapse degenerate tris).
 */
export function stitchBoundaryMicroGaps(geometry, maxGapMm = 1e-3, maxPasses = 3) {
  const safeGap = Number.isFinite(maxGapMm) && maxGapMm > 0 ? maxGapMm : 1e-3;
  const posAttr = geometry.getAttribute('position');
  const idxAttr = geometry.getIndex();
  if (!posAttr || !idxAttr) return geometry;

  const positions = Array.from(posAttr.array);
  let tris = [];
  for (let i = 0; i < idxAttr.count; i += 3) {
    tris.push([idxAttr.getX(i), idxAttr.getX(i + 1), idxAttr.getX(i + 2)]);
  }

  const maxGapSq = safeGap * safeGap;
  const invCell = 1 / Math.max(safeGap, 1e-6);
  const keyOf = (u, v) => (u < v ? `${u}_${v}` : `${v}_${u}`);

  for (let pass = 0; pass < maxPasses; pass++) {
    const edgeCount = new Map();
    for (const [a, b, c] of tris) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = keyOf(u, v);
        edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
      }
    }

    const openVertSet = new Set();
    for (const [k, count] of edgeCount.entries()) {
      if (count === 1) {
        const [uStr, vStr] = k.split('_');
        openVertSet.add(Number(uStr));
        openVertSet.add(Number(vStr));
      }
    }
    const openVerts = Array.from(openVertSet);
    if (openVerts.length < 2) break;

    const parent = new Map();
    const find = (x) => {
      let r = x;
      while (parent.has(r) && parent.get(r) !== r) r = parent.get(r);
      let c = x;
      while (parent.has(c) && parent.get(c) !== r) {
        const n = parent.get(c);
        parent.set(c, r);
        c = n;
      }
      return r;
    };

    // 3D spatial hash grid (27 neighbor cells) for O(V_open) expected stitching
    const grid = new Map();
    for (let i = 0; i < openVerts.length; i++) {
      const u = openVerts[i];
      const cx = Math.floor(positions[u * 3] * invCell);
      const cy = Math.floor(positions[u * 3 + 1] * invCell);
      const cz = Math.floor(positions[u * 3 + 2] * invCell);
      const ck = `${cx},${cy},${cz}`;
      let bucket = grid.get(ck);
      if (!bucket) {
        bucket = [];
        grid.set(ck, bucket);
      }
      bucket.push(u);
    }

    let mergedAny = false;
    for (let i = 0; i < openVerts.length; i++) {
      const u = openVerts[i];
      const ux = positions[u * 3], uy = positions[u * 3 + 1], uz = positions[u * 3 + 2];
      const cx = Math.floor(ux * invCell);
      const cy = Math.floor(uy * invCell);
      const cz = Math.floor(uz * invCell);
      for (let dxCell = -1; dxCell <= 1; dxCell++) {
        for (let dyCell = -1; dyCell <= 1; dyCell++) {
          for (let dzCell = -1; dzCell <= 1; dzCell++) {
            const bucket = grid.get(`${cx + dxCell},${cy + dyCell},${cz + dzCell}`);
            if (!bucket) continue;
            for (let bi = 0; bi < bucket.length; bi++) {
              const v = bucket[bi];
              if (v <= u) continue;
              const dx = positions[v * 3] - ux;
              const dy = positions[v * 3 + 1] - uy;
              const dz = positions[v * 3 + 2] - uz;
              if (dx * dx + dy * dy + dz * dz < maxGapSq) {
                const ru = find(u);
                const rv = find(v);
                if (ru !== rv) {
                  parent.set(rv, ru);
                  positions[ru * 3] = (positions[ru * 3] + positions[rv * 3]) * 0.5;
                  positions[ru * 3 + 1] = (positions[ru * 3 + 1] + positions[rv * 3 + 1]) * 0.5;
                  positions[ru * 3 + 2] = (positions[ru * 3 + 2] + positions[rv * 3 + 2]) * 0.5;
                  mergedAny = true;
                }
              }
            }
          }
        }
      }
    }

    if (!mergedAny) break;

    const nextTris = [];
    for (const [a, b, c] of tris) {
      const na = find(a);
      const nb = find(b);
      const nc = find(c);
      if (na === nb || nb === nc || nc === na) continue;
      nextTris.push([na, nb, nc]);
    }
    tris = nextTris;
  }

  const outIndices = [];
  for (const [a, b, c] of tris) outIndices.push(a, b, c);
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(outIndices);
  ensureUVAttribute(out);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Ensures geometry has a valid UV attribute (required by three-bvh-csg).
 */
export function ensureUVAttribute(geometry) {
  const pos = geometry.getAttribute('position');
  if (!pos) return geometry;
  const uv = geometry.getAttribute('uv');
  if (uv && uv.count === pos.count) return geometry;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uvs[i * 2] = pos.getX(i) * 0.01;
    uvs[i * 2 + 1] = pos.getZ(i) * 0.01;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geometry;
}

/**
 * Computes signed volume of a triangle mesh in mm^3.
 */
export function computeSignedVolume(geometry) {
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count < 3) return 0;
  const idx = geometry.getIndex();
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

  let vol = 0;
  for (let i = 0; i < triCount; i++) {
    const a = idx ? idx.getX(i * 3) : i * 3;
    const b = idx ? idx.getX(i * 3 + 1) : i * 3 + 1;
    const c = idx ? idx.getX(i * 3 + 2) : i * 3 + 2;

    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);

    vol +=
      (ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx)) /
      6.0;
  }
  return vol;
}

/**
 * Flips triangle winding if signed volume is negative, ensuring outward normals.
 */
export function ensureOutwardNormals(geometry) {
  const vol = computeSignedVolume(geometry);
  if (vol < 0) {
    const idx = geometry.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i += 3) {
        const tmp = idx.getX(i + 1);
        idx.setX(i + 1, idx.getX(i + 2));
        idx.setX(i + 2, tmp);
      }
      idx.needsUpdate = true;
    } else {
      const pos = geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i += 3) {
        const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, bx, by, bz);
      }
      pos.needsUpdate = true;
    }
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Analyzes mesh manifoldness, watertightness, volume, PLA weight, and mm bounding box.
 */
export function analyzeManifold(geometry, tol = 1e-4) {
  const safeTol = Number.isFinite(tol) && tol > 0 ? tol : 1e-4;
  const posAttr = geometry.getAttribute('position');
  const emptyResult = {
    openEdges: 0,
    nonManifoldEdges: 0,
    isWatertight: false,
    triangleCount: 0,
    signedVolumeMm3: 0,
    volumeCm3: 0,
    plaWeightGrams: 0,
    boundingBox: { width: 0, height: 0, depth: 0, min: [0, 0, 0], max: [0, 0, 0] },
  };
  if (!posAttr || posAttr.count === 0) {
    return emptyResult;
  }

  const invTol = 1 / Math.max(safeTol, 1e-7);
  const srcIndex = geometry.getIndex();
  const triCount = srcIndex ? Math.floor(srcIndex.count / 3) : Math.floor(posAttr.count / 3);

  const vertexMap = new Map();
  const vertIds = new Int32Array(posAttr.count);
  let nextId = 0;

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return emptyResult;
    }
    const key = `${Math.round(x * invTol)},${Math.round(y * invTol)},${Math.round(z * invTol)}`;
    let id = vertexMap.get(key);
    if (id === undefined) {
      id = nextId++;
      vertexMap.set(key, id);
    }
    vertIds[i] = id;
  }

  const edgeCounts = new Map();
  const halfEdgeCounts = new Map();
  let validTris = 0;

  const addEdge = (u, v) => {
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const key = `${a}_${b}`;
    edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
    const dirKey = `${u}>${v}`;
    halfEdgeCounts.set(dirKey, (halfEdgeCounts.get(dirKey) || 0) + 1);
  };

  for (let i = 0; i < triCount; i++) {
    const a = vertIds[srcIndex ? srcIndex.getX(i * 3) : i * 3];
    const b = vertIds[srcIndex ? srcIndex.getX(i * 3 + 1) : i * 3 + 1];
    const c = vertIds[srcIndex ? srcIndex.getX(i * 3 + 2) : i * 3 + 2];
    if (a === b || b === c || c === a) continue;
    validTris++;
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  let inconsistentOrientation = false;
  for (const count of edgeCounts.values()) {
    if (count === 1) openEdges++;
    else if (count > 2) nonManifoldEdges++;
  }
  for (const [dirKey, count] of halfEdgeCounts.entries()) {
    if (count !== 1) {
      inconsistentOrientation = true;
      break;
    }
    const sep = dirKey.indexOf('>');
    const revKey = `${dirKey.slice(sep + 1)}>${dirKey.slice(0, sep)}`;
    if (halfEdgeCounts.get(revKey) !== 1) {
      inconsistentOrientation = true;
      break;
    }
  }

  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const size = new THREE.Vector3();
  bb.getSize(size);

  const signedVolumeMm3 = computeSignedVolume(geometry);
  const absVolMm3 = Math.abs(signedVolumeMm3);
  const volumeCm3 = absVolMm3 / 1000;
  const plaWeightGrams = volumeCm3 * PLA_DENSITY_G_CM3;

  return {
    openEdges,
    nonManifoldEdges,
    isWatertight:
      validTris > 0 &&
      openEdges === 0 &&
      nonManifoldEdges === 0 &&
      !inconsistentOrientation &&
      Number.isFinite(signedVolumeMm3) &&
      absVolMm3 > 1e-6,
    triangleCount: validTris,
    signedVolumeMm3,
    volumeCm3,
    plaWeightGrams,
    boundingBox: {
      width: size.x,
      height: size.y,
      depth: size.z,
      min: [bb.min.x, bb.min.y, bb.min.z],
      max: [bb.max.x, bb.max.y, bb.max.z],
    },
  };
}

/**
 * Helper to convert a 2D point on a plane definition into a 3D world point.
 */
export function plane2DTo3D(p2, plane) {
  const o = plane.origin;
  const u = plane.uAxis;
  const v = plane.vAxis;
  return new THREE.Vector3(
    o.x + u.x * p2.x + v.x * p2.y,
    o.y + u.y * p2.x + v.y * p2.y,
    o.z + u.z * p2.x + v.z * p2.y
  );
}

/**
 * Ensures a plane object has orthonormal Vector3 axes.
 */
export function normalizePlane(plane) {
  const origin = new THREE.Vector3(plane.origin.x, plane.origin.y, plane.origin.z);
  const uAxis = new THREE.Vector3(plane.uAxis.x, plane.uAxis.y, plane.uAxis.z).normalize();
  const vAxis = new THREE.Vector3(plane.vAxis.x, plane.vAxis.y, plane.vAxis.z).normalize();
  const normal = new THREE.Vector3().crossVectors(uAxis, vAxis).normalize();
  // Re-orthogonalize vAxis
  vAxis.crossVectors(normal, uAxis).normalize();
  return { origin, uAxis, vAxis, normal };
}
