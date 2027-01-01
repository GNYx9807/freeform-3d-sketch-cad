import * as THREE from 'three';
import { getSketchWorldPoints } from '../sketch/chain.js';

const PRIORITY = { endpoint: 4, vertex: 3, midpoint: 2, edge: 2, curve: 1, surface: 0 };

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

    // Add segment midpoints (skip overly dense freeform curves)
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
 * Screen-space 3D endpoint/vertex/midpoint snap detector with visual ring indicator.
 */
export class SketchSnapManager {
  constructor(indicatorEl) {
    this.el = indicatorEl;
    this.projected = new THREE.Vector3();
    this.currentSnap = null;
  }

  findSnap(clientX, clientY, pointerType, camera, canvas, sketchesMap) {
    const thresholdPx = pointerType === 'pen' || pointerType === 'touch' ? 22 : 16;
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
   * 1. Existing sketch endpoint / vertex / midpoint
   * 2. Closest interior point along any visible sketch curve segment ('curve')
   * 3. Solid mesh triangle edge ('edge') or face point ('surface')
   */
  findMagneticAnchor(clientX, clientY, pointerType, camera, canvas, sketchesMap, solidMeshes, raycaster) {
    const thresholdPx = pointerType === 'pen' || pointerType === 'touch' ? 22 : 16;
    const rect = canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;

    // 1. Endpoint / Vertex / Midpoint
    const ptSnap = this.findSnap(clientX, clientY, pointerType, camera, canvas, sketchesMap);
    if (ptSnap) return ptSnap;

    const projectToScreen = (worldPt) => {
      this.projected.copy(worldPt).project(camera);
      if (this.projected.z < -1 || this.projected.z > 1) return null;
      return {
        x: (this.projected.x * 0.5 + 0.5) * rect.width,
        y: (-this.projected.y * 0.5 + 0.5) * rect.height,
      };
    };

    // 2. Interior point along any visible sketch segment ('curve')
    let bestCurve = null;
    let bestCurveDist = thresholdPx;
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
        if (hit2.dist < bestCurveDist) {
          bestCurveDist = hit2.dist;
          const worldPt = new THREE.Vector3().lerpVectors(a, b, hit2.t);
          const sc = projectToScreen(worldPt);
          bestCurve = {
            point: worldPt,
            kind: 'curve',
            sketchId: sk.id,
            screenX: sc ? sc.x : lx,
            screenY: sc ? sc.y : ly,
            distPx: hit2.dist,
          };
        }
      }
    }
    if (bestCurve) {
      this.currentSnap = bestCurve;
      this.renderIndicator(bestCurve);
      return bestCurve;
    }

    // 3. Solid mesh edge / surface hit
    if (raycaster && Array.isArray(solidMeshes) && solidMeshes.length > 0) {
      const ndc = new THREE.Vector2(
        (lx / Math.max(1, rect.width)) * 2 - 1,
        -(ly / Math.max(1, rect.height)) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(solidMeshes, false);
      if (hits.length > 0 && hits[0].face) {
        const hit = hits[0];
        const obj = hit.object;
        const worldNormal = hit.face.normal
          .clone()
          .transformDirection(obj.matrixWorld)
          .normalize();
        const posAttr = obj.geometry.getAttribute('position');
        let bestEdge = null;
        let bestEdgeDist = Math.min(thresholdPx, 18);

        if (posAttr) {
          const vA = new THREE.Vector3().fromBufferAttribute(posAttr, hit.face.a).applyMatrix4(obj.matrixWorld);
          const vB = new THREE.Vector3().fromBufferAttribute(posAttr, hit.face.b).applyMatrix4(obj.matrixWorld);
          const vC = new THREE.Vector3().fromBufferAttribute(posAttr, hit.face.c).applyMatrix4(obj.matrixWorld);
          const edges = [[vA, vB], [vB, vC], [vC, vA]];
          for (const [ea, eb] of edges) {
            const sa = projectToScreen(ea);
            const sb = projectToScreen(eb);
            if (!sa || !sb) continue;
            const hit2 = findClosestPointOnSegment2D(lx, ly, sa.x, sa.y, sb.x, sb.y);
            if (hit2.dist < bestEdgeDist) {
              bestEdgeDist = hit2.dist;
              const worldPt = new THREE.Vector3().lerpVectors(ea, eb, hit2.t);
              const sc = projectToScreen(worldPt);
              bestEdge = {
                point: worldPt,
                kind: 'edge',
                solidId: obj.userData?.id || null,
                faceNormal: worldNormal,
                screenX: sc ? sc.x : lx,
                screenY: sc ? sc.y : ly,
                distPx: hit2.dist,
              };
            }
          }
        }

        const anchor = bestEdge || {
          point: hit.point.clone(),
          kind: 'surface',
          solidId: obj.userData?.id || null,
          faceNormal: worldNormal,
          screenX: lx,
          screenY: ly,
          distPx: 0,
        };
        this.currentSnap = anchor;
        this.renderIndicator(anchor);
        return anchor;
      }
    }

    this.clear();
    return null;
  }

  renderIndicator(snap) {
    if (!this.el) return;
    if (!snap) {
      this.el.hidden = true;
      return;
    }

    const labelMap = {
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
