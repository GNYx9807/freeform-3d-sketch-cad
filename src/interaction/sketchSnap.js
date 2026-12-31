import * as THREE from 'three';
import { getSketchWorldPoints } from '../sketch/chain.js';

const PRIORITY = { endpoint: 3, vertex: 2, midpoint: 1 };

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

  renderIndicator(snap) {
    if (!this.el) return;
    if (!snap) {
      this.el.hidden = true;
      return;
    }

    this.el.className = `snap-indicator snap-${snap.kind}`;
    const label = snap.kind === 'endpoint' ? 'Endpoint' : snap.kind === 'midpoint' ? 'Midpoint' : 'Vertex';
    this.el.innerHTML = `<span class="snap-glyph"></span><span class="snap-text">${label}</span>`;
    this.el.style.transform = `translate(${snap.screenX}px, ${snap.screenY}px)`;
    this.el.hidden = false;
  }

  clear() {
    this.currentSnap = null;
    if (this.el) this.el.hidden = true;
  }
}
