import * as THREE from 'three';
import { getSketchWorldPoints } from '../sketch/chain.js';

const PRIORITY = { corner: 5, endpoint: 4, vertex: 3, midpoint: 3, edge: 2, curve: 1, surface: 0 };

/**
 * Pure comparator: picks the best snap candidate within screen threshold.
 * Camera-nearest 3D depth is the primary factor whenever candidates differ by > 4 mm
 * (preventing side-view jumps to hidden back corners); at equal depth, priority & 2D distance win.
 */
export function pickBestSnapCandidate(candidates, frontSurfaceDist = Infinity) {
  if (!candidates || candidates.length === 0) return null;
  let best = null;
  for (const cand of candidates) {
    // Reject hidden back-side candidates behind a hit front surface
    if (Number.isFinite(frontSurfaceDist) && Number.isFinite(cand.cameraDist) && cand.cameraDist > frontSurfaceDist + 6.0) {
      continue;
    }
    if (!best) {
      best = cand;
      continue;
    }
    const camDiff = (cand.cameraDist ?? 0) - (best.cameraDist ?? 0);
    if (Math.abs(camDiff) > 4.0) {
      // Significantly closer to camera always wins
      if (camDiff < 0) best = cand;
      continue;
    }
    const prioA = PRIORITY[cand.kind] ?? 0;
    const prioB = PRIORITY[best.kind] ?? 0;
    if (prioA > prioB || (prioA === prioB && (cand.distPx ?? 0) < (best.distPx ?? 0))) {
      best = cand;
    }
  }
  return best;
}

const featureEdgeCache = new WeakMap();

function quantKey(v) {
  return `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)}`;
}

/**
 * Extracts only true feature edges (dihedral angle > thresholdDeg or boundary),
 * true corners (where non-collinear feature edges meet), and edge midpoints
 * from a BufferGeometry — completely filtering out flat-face triangulation diagonals.
 */
export function extractFeatureEdges(geometry, thresholdDeg = 15) {
  if (!geometry) return { edges: [], corners: [], midpoints: [] };
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count < 3) return { edges: [], corners: [], midpoints: [] };

  const idx = geometry.getIndex();
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const cosThreshold = Math.cos((thresholdDeg * Math.PI) / 180);

  const vertByKey = new Map();
  const edgeMap = new Map();

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    vA.fromBufferAttribute(pos, i0);
    vB.fromBufferAttribute(pos, i1);
    vC.fromBufferAttribute(pos, i2);

    ab.subVectors(vB, vA);
    ac.subVectors(vC, vA);
    const normal = new THREE.Vector3().crossVectors(ab, ac);
    if (normal.lengthSq() < 1e-10) continue;
    normal.normalize();

    const triVerts = [
      { key: quantKey(vA), pt: vA.clone() },
      { key: quantKey(vB), pt: vB.clone() },
      { key: quantKey(vC), pt: vC.clone() },
    ];
    for (const tv of triVerts) {
      if (!vertByKey.has(tv.key)) vertByKey.set(tv.key, tv.pt);
    }

    const pairs = [
      [triVerts[0], triVerts[1]],
      [triVerts[1], triVerts[2]],
      [triVerts[2], triVerts[0]],
    ];
    for (const [p1, p2] of pairs) {
      if (p1.key === p2.key) continue;
      const edgeKey = p1.key < p2.key ? `${p1.key}|${p2.key}` : `${p2.key}|${p1.key}`;
      let rec = edgeMap.get(edgeKey);
      if (!rec) {
        rec = { k1: p1.key < p2.key ? p1.key : p2.key, k2: p1.key < p2.key ? p2.key : p1.key, normals: [] };
        edgeMap.set(edgeKey, rec);
      }
      rec.normals.push(normal);
    }
  }

  const edges = [];
  const midpoints = [];
  const adjacency = new Map(); // vertKey -> array of unit direction vectors of incident feature edges

  for (const rec of edgeMap.values()) {
    let isFeature = rec.normals.length === 1;
    if (!isFeature) {
      for (let i = 0; i < rec.normals.length && !isFeature; i++) {
        for (let j = i + 1; j < rec.normals.length; j++) {
          if (rec.normals[i].dot(rec.normals[j]) < cosThreshold) {
            isFeature = true;
            break;
          }
        }
      }
    }
    if (!isFeature) continue;

    const a = vertByKey.get(rec.k1);
    const b = vertByKey.get(rec.k2);
    const len = a.distanceTo(b);
    if (len < 1e-3) continue;

    edges.push([a, b]);
    if (len >= 3) {
      midpoints.push(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5));
    }

    const dirAB = new THREE.Vector3().subVectors(b, a).normalize();
    const dirBA = dirAB.clone().negate();
    if (!adjacency.has(rec.k1)) adjacency.set(rec.k1, []);
    if (!adjacency.has(rec.k2)) adjacency.set(rec.k2, []);
    adjacency.get(rec.k1).push(dirAB);
    adjacency.get(rec.k2).push(dirBA);
  }

  // True corners: vertices where >= 2 non-collinear feature edges meet (or open feature endpoints)
  const corners = [];
  for (const [k, dirs] of adjacency.entries()) {
    let isCorner = dirs.length === 1 || dirs.length >= 3;
    if (!isCorner && dirs.length === 2) {
      if (Math.abs(dirs[0].dot(dirs[1])) < 0.96) {
        isCorner = true;
      }
    }
    if (isCorner) {
      corners.push(vertByKey.get(k));
    }
  }

  return { edges, corners, midpoints };
}

export function getCachedFeatureEdges(geometry, thresholdDeg = 15) {
  if (!geometry) return { edges: [], corners: [], midpoints: [] };
  let cached = featureEdgeCache.get(geometry);
  if (!cached) {
    cached = extractFeatureEdges(geometry, thresholdDeg);
    featureEdgeCache.set(geometry, cached);
  }
  return cached;
}

/**
 * Pure math helper: returns closest point on 3D segment AB to point P.
 */
export function findClosestPointOnSegment3D(p, a, b) {
  const pv = p instanceof THREE.Vector3 ? p : new THREE.Vector3(p.x, p.y, p.z);
  const av = a instanceof THREE.Vector3 ? a : new THREE.Vector3(a.x, a.y, a.z);
  const bv = b instanceof THREE.Vector3 ? b : new THREE.Vector3(b.x, b.y, b.z);
  const ab = new THREE.Vector3().subVectors(bv, av);
  const lenSq = ab.lengthSq();
  if (lenSq < 1e-10) return av.clone();
  const t = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(pv, av).dot(ab) / lenSq));
  return av.clone().addScaledVector(ab, t);
}

/**
 * Pure math helper: returns closest point projection parameter t in [0,1] and pixel distance
 * from screen point (px, py) to 2D segment (ax, ay) -> (bx, by).
 */
export function findClosestPointOnSegment2D(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-8) {
    return { t: 0, dist: Math.hypot(px - ax, py - ay) };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  return { t, dist: Math.hypot(px - cx, py - cy) };
}

/**
 * Collects all 3D snap candidates (endpoints, vertices, midpoints) from visible sketches.
 */
export function collectSnapCandidates(sketchesMap) {
  const candidates = [];
  const iter = sketchesMap instanceof Map ? sketchesMap.values() : sketchesMap;

  for (const sk of iter) {
    if (!sk || !sk.visible) continue;
    const pts = getSketchWorldPoints(sk);
    const n = pts.length;
    if (n === 0) continue;

    if (!sk.closed) {
      candidates.push({ point: pts[0], kind: 'endpoint', sketchId: sk.id });
      if (n > 1) {
        candidates.push({ point: pts[n - 1], kind: 'endpoint', sketchId: sk.id });
      }
      for (let i = 1; i < n - 1; i++) {
        candidates.push({ point: pts[i], kind: 'vertex', sketchId: sk.id });
      }
    } else {
      for (let i = 0; i < n; i++) {
        candidates.push({ point: pts[i], kind: 'vertex', sketchId: sk.id });
      }
    }

    const segCount = sk.closed ? n : n - 1;
    if (segCount > 0 && segCount <= 32) {
      for (let i = 0; i < segCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        if (a.distanceTo(b) >= 4) {
          candidates.push({
            point: new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5),
            kind: 'midpoint',
            sketchId: sk.id,
          });
        }
      }
    }
  }

  return candidates;
}

/**
 * Screen-space 3D True Feature-Edge, Corner, Midpoint & Surface Magnetic Snap detector
 * with sticky hysteresis for stylus/tablet precision.
 */
export class SketchSnapManager {
  constructor(indicatorEl) {
    this.el = indicatorEl;
    this.projected = new THREE.Vector3();
    this.currentSnap = null;
    this._tmpA = new THREE.Vector3();
    this._tmpB = new THREE.Vector3();
  }

  findSnap(clientX, clientY, pointerType, camera, canvas, sketchesMap) {
    const thresholdPx = pointerType === 'pen' || pointerType === 'touch' ? 19 : 14;
    const rect = canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;

    const candidates = collectSnapCandidates(sketchesMap);
    let best = null;
    let bestPriority = -1;
    let bestDist = thresholdPx;

    for (const c of candidates) {
      this.projected.copy(c.point).project(camera);
      if (this.projected.z < -1 || this.projected.z > 1) continue;

      const sx = (this.projected.x * 0.5 + 0.5) * rect.width;
      const sy = (-this.projected.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(sx - lx, sy - ly);
      if (d > thresholdPx) continue;

      const prio = PRIORITY[c.kind] || 0;
      if (prio > bestPriority || (prio === bestPriority && d < bestDist)) {
        bestPriority = prio;
        bestDist = d;
        best = {
          point: c.point.clone(),
          kind: c.kind,
          sketchId: c.sketchId,
          screenX: sx,
          screenY: sy,
          distPx: d,
        };
      }
    }

    this.currentSnap = best;
    this.renderIndicator(best);
    return best;
  }

  /**
   * Finds the best magnetic anchor for starting or hovering a 3D stroke:
   * Priority: Corner > Endpoint > Midpoint > True Feature Edge > Curve > Surface
   * Uses sticky hysteresis (1.35x release radius) so 1-2 mm stylus tremor keeps lock.
   */
  findMagneticAnchor(clientX, clientY, pointerType, camera, canvas, sketchesMap, solidMeshes, raycaster) {
    const thresholdPx = pointerType === 'pen' || pointerType === 'touch' ? 19 : 14;
    const stickyPx = thresholdPx * 1.35;
    const rect = canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;

    const projectToScreen = (worldPt) => {
      this.projected.copy(worldPt).project(camera);
      if (this.projected.z < -1 || this.projected.z > 1) return null;
      return {
        x: (this.projected.x * 0.5 + 0.5) * rect.width,
        y: (-this.projected.y * 0.5 + 0.5) * rect.height,
      };
    };

    // First, raycast visible solids to determine the front-most surface depth at cursor
    // so hidden back-side corners/edges behind the front face are never chosen!
    let frontHit = null;
    let frontSurfaceDist = Infinity;
    if (raycaster && Array.isArray(solidMeshes) && solidMeshes.length > 0) {
      const ndc = new THREE.Vector2(
        (lx / Math.max(1, rect.width)) * 2 - 1,
        -(ly / Math.max(1, rect.height)) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(solidMeshes, false);
      if (hits.length > 0 && hits[0].face) {
        frontHit = hits[0];
        frontSurfaceDist = frontHit.distance;
      }
    }

    // Sticky lock: hold high-priority point until > stickyPx, unless occluded by a much closer front face
    if (this.currentSnap && ['corner', 'endpoint', 'midpoint'].includes(this.currentSnap.kind)) {
      const curCamDist = camera.position.distanceTo(this.currentSnap.point);
      const notOccluded = curCamDist <= frontSurfaceDist + 6.0;
      const sc = projectToScreen(this.currentSnap.point);
      if (notOccluded && sc && Math.hypot(sc.x - lx, sc.y - ly) <= stickyPx) {
        const held = { ...this.currentSnap, cameraDist: curCamDist, screenX: sc.x, screenY: sc.y };
        this.currentSnap = held;
        this.renderIndicator(held);
        return held;
      }
    }

    const candidates = [];

    // 1. Cached True Feature Corners, Midpoints & Outer Edges of visible solids
    if (Array.isArray(solidMeshes) && solidMeshes.length > 0) {
      for (const mesh of solidMeshes) {
        if (!mesh.visible || !mesh.geometry) continue;
        mesh.updateWorldMatrix(true, false);
        const feat = getCachedFeatureEdges(mesh.geometry, 15);
        const solidId = mesh.userData?.id || null;

        for (const cLocal of feat.corners) {
          this._tmpA.copy(cLocal).applyMatrix4(mesh.matrixWorld);
          const sc = projectToScreen(this._tmpA);
          if (!sc) continue;
          const d = Math.hypot(sc.x - lx, sc.y - ly);
          if (d <= thresholdPx) {
            candidates.push({
              point: this._tmpA.clone(),
              kind: 'corner',
              solidId,
              cameraDist: camera.position.distanceTo(this._tmpA),
              screenX: sc.x,
              screenY: sc.y,
              distPx: d,
            });
          }
        }

        for (const mLocal of feat.midpoints) {
          this._tmpA.copy(mLocal).applyMatrix4(mesh.matrixWorld);
          const sc = projectToScreen(this._tmpA);
          if (!sc) continue;
          const d = Math.hypot(sc.x - lx, sc.y - ly);
          if (d <= thresholdPx) {
            candidates.push({
              point: this._tmpA.clone(),
              kind: 'midpoint',
              solidId,
              cameraDist: camera.position.distanceTo(this._tmpA),
              screenX: sc.x,
              screenY: sc.y,
              distPx: d,
            });
          }
        }

        for (const [aLocal, bLocal] of feat.edges) {
          this._tmpA.copy(aLocal).applyMatrix4(mesh.matrixWorld);
          this._tmpB.copy(bLocal).applyMatrix4(mesh.matrixWorld);
          const sa = projectToScreen(this._tmpA);
          const sb = projectToScreen(this._tmpB);
          if (!sa || !sb) continue;
          const hit2 = findClosestPointOnSegment2D(lx, ly, sa.x, sa.y, sb.x, sb.y);
          if (hit2.dist <= thresholdPx) {
            const worldPt = new THREE.Vector3().lerpVectors(this._tmpA, this._tmpB, hit2.t);
            const sc = projectToScreen(worldPt);
            candidates.push({
              point: worldPt,
              kind: 'edge',
              solidId,
              edgeSegment: [this._tmpA.clone(), this._tmpB.clone()],
              cameraDist: camera.position.distanceTo(worldPt),
              screenX: sc ? sc.x : lx,
              screenY: sc ? sc.y : ly,
              distPx: hit2.dist,
            });
          }
        }
      }
    }

    // 2. Sketch endpoints / vertices / midpoints
    const skCandidates = collectSnapCandidates(sketchesMap);
    for (const c of skCandidates) {
      const sc = projectToScreen(c.point);
      if (!sc) continue;
      const d = Math.hypot(sc.x - lx, sc.y - ly);
      if (d <= thresholdPx) {
        candidates.push({
          point: c.point.clone(),
          kind: c.kind,
          sketchId: c.sketchId,
          cameraDist: camera.position.distanceTo(c.point),
          screenX: sc.x,
          screenY: sc.y,
          distPx: d,
        });
      }
    }

    // 3. Sketch interior curve segments
    const iter = sketchesMap instanceof Map ? sketchesMap.values() : sketchesMap;
    for (const sk of iter) {
      if (!sk || !sk.visible) continue;
      const pts = getSketchWorldPoints(sk);
      const n = pts.length;
      if (n < 2) continue;
      const segCount = sk.closed ? n : n - 1;
      for (let i = 0; i < segCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const sa = projectToScreen(a);
        const sb = projectToScreen(b);
        if (!sa || !sb) continue;
        const hit2 = findClosestPointOnSegment2D(lx, ly, sa.x, sa.y, sb.x, sb.y);
        if (hit2.dist <= thresholdPx) {
          const worldPt = new THREE.Vector3().lerpVectors(a, b, hit2.t);
          const sc = projectToScreen(worldPt);
          candidates.push({
            point: worldPt,
            kind: 'curve',
            sketchId: sk.id,
            cameraDist: camera.position.distanceTo(worldPt),
            screenX: sc ? sc.x : lx,
            screenY: sc ? sc.y : ly,
            distPx: hit2.dist,
          });
        }
      }
    }

    // 4. Front solid surface hit
    let frontNormal = null;
    let frontSolidId = null;
    if (frontHit && frontHit.face) {
      frontNormal = frontHit.face.normal
        .clone()
        .transformDirection(frontHit.object.matrixWorld)
        .normalize();
      frontSolidId = frontHit.object.userData?.id || null;
      candidates.push({
        point: frontHit.point.clone(),
        kind: 'surface',
        solidId: frontSolidId,
        faceNormal: frontNormal,
        cameraDist: frontSurfaceDist,
        screenX: lx,
        screenY: ly,
        distPx: 0,
      });
    }

    const best = pickBestSnapCandidate(candidates, frontSurfaceDist);
    if (best && frontNormal && best.solidId === frontSolidId && !best.faceNormal) {
      best.faceNormal = frontNormal;
    }

    this.currentSnap = best;
    this.renderIndicator(best);
    return best;
  }

  renderIndicator(snap) {
    if (!this.el) return;
    if (!snap) {
      this.el.hidden = true;
      return;
    }

    const labelMap = {
      corner: 'Corner',
      endpoint: 'Endpoint',
      midpoint: 'Midpoint',
      vertex: 'Vertex',
      curve: 'Curve',
      edge: 'Edge',
      surface: 'Surface',
    };
    this.el.className = `snap-indicator snap-${snap.kind}`;
    const label = labelMap[snap.kind] || 'Snap';
    this.el.innerHTML = `<span class="snap-glyph"></span><span class="snap-text">${label}</span>`;
    this.el.style.transform = `translate(${snap.screenX}px, ${snap.screenY}px)`;
    this.el.hidden = false;
  }

  clear() {
    this.currentSnap = null;
    if (this.el) this.el.hidden = true;
  }
}
