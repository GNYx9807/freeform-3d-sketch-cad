import * as THREE from 'three';
import { getSketchWorldPoints } from '../sketch/chain.js';

const PRIORITY = { corner: 5, endpoint: 4, vertex: 3, midpoint: 3, edge: 2, curve: 1, surface: 0 };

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

    // Sticky lock: if already snapped to a high-priority point (corner/endpoint/midpoint), hold until > stickyPx
    if (this.currentSnap && ['corner', 'endpoint', 'midpoint'].includes(this.currentSnap.kind)) {
      const sc = projectToScreen(this.currentSnap.point);
      if (sc && Math.hypot(sc.x - lx, sc.y - ly) <= stickyPx) {
        const held = { ...this.currentSnap, screenX: sc.x, screenY: sc.y };
        this.currentSnap = held;
        this.renderIndicator(held);
        return held;
      }
    }

    let best = null;
    let bestPrio = -1;
    let bestDist = thresholdPx;

    const consider = (cand) => {
      const prio = PRIORITY[cand.kind] ?? 0;
      if (prio > bestPrio || (prio === bestPrio && cand.distPx < bestDist)) {
        bestPrio = prio;
        bestDist = cand.distPx;
        best = cand;
      }
    };

    // 1. Cached True Feature Corners, Midpoints & Outer Edges of visible solids
    if (Array.isArray(solidMeshes) && solidMeshes.length > 0) {
      for (const mesh of solidMeshes) {
        if (!mesh.visible || !mesh.geometry) continue;
        mesh.updateWorldMatrix(true, false);
        const feat = getCachedFeatureEdges(mesh.geometry, 15);
        const solidId = mesh.userData?.id || null;

        // Corners (Priority 5)
        for (const cLocal of feat.corners) {
          this._tmpA.copy(cLocal).applyMatrix4(mesh.matrixWorld);
          const sc = projectToScreen(this._tmpA);
          if (!sc) continue;
          const d = Math.hypot(sc.x - lx, sc.y - ly);
          if (d <= thresholdPx) {
            consider({
              point: this._tmpA.clone(),
              kind: 'corner',
              solidId,
              screenX: sc.x,
              screenY: sc.y,
              distPx: d,
            });
          }
        }

        // Feature-Edge Midpoints (Priority 3)
        for (const mLocal of feat.midpoints) {
          this._tmpA.copy(mLocal).applyMatrix4(mesh.matrixWorld);
          const sc = projectToScreen(this._tmpA);
          if (!sc) continue;
          const d = Math.hypot(sc.x - lx, sc.y - ly);
          if (d <= thresholdPx) {
            consider({
              point: this._tmpA.clone(),
              kind: 'midpoint',
              solidId,
              screenX: sc.x,
              screenY: sc.y,
              distPx: d,
            });
          }
        }

        // True Outer Feature Edges (Priority 2 — flat-face diagonals completely excluded!)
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
            consider({
              point: worldPt,
              kind: 'edge',
              solidId,
              edgeSegment: [this._tmpA.clone(), this._tmpB.clone()],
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
        consider({
          point: c.point.clone(),
          kind: c.kind,
          sketchId: c.sketchId,
          screenX: sc.x,
          screenY: sc.y,
          distPx: d,
        });
      }
    }

    // 3. Sketch interior curve segments (Priority 1)
    if (bestPrio < PRIORITY.curve) {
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
            consider({
              point: worldPt,
              kind: 'curve',
              sketchId: sk.id,
              screenX: sc ? sc.x : lx,
              screenY: sc ? sc.y : ly,
              distPx: hit2.dist,
            });
          }
        }
      }
    }

    // 4. Solid surface hit (Priority 0 — also enriches corner/edge with faceNormal if ray hits solid)
    if (raycaster && Array.isArray(solidMeshes) && solidMeshes.length > 0) {
      const ndc = new THREE.Vector2(
        (lx / Math.max(1, rect.width)) * 2 - 1,
        -(ly / Math.max(1, rect.height)) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(solidMeshes, false);
      if (hits.length > 0 && hits[0].face) {
        const hit = hits[0];
        const worldNormal = hit.face.normal
          .clone()
          .transformDirection(hit.object.matrixWorld)
          .normalize();
        const solidId = hit.object.userData?.id || null;

        if (!best) {
          best = {
            point: hit.point.clone(),
            kind: 'surface',
            solidId,
            faceNormal: worldNormal,
            screenX: lx,
            screenY: ly,
            distPx: 0,
          };
        } else if (best.solidId === solidId && !best.faceNormal) {
          best.faceNormal = worldNormal;
        }
      }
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
