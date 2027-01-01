import {
  autoCleanSketch,
  boundingBox2D,
  dist2,
  ensureCCW,
  generatePointsFromParams,
  trimOvershootTails2D,
} from './autoClean.js';

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

/**
 * Pure rule separating Long-Press Quick Menu from Hold-to-Snap (QuickShape):
 * - Long-Press: pointer stayed within < 6 px of start AND total stroke path < 12 px
 * - Hold-to-Snap: user drew a meaningful stroke (pathPx >= 12) and then paused
 */
export function shouldTriggerLongPress({ movedPx, pathPx }) {
  return movedPx < 6 && pathPx < 12;
}

/**
 * Snaps a 2D target point relative to `anchor` onto 0°/45°/90° axes with boundary hysteresis
 * (enter at ±6°, exit at ±9° by default) or perpendicular (90°) to an optional previous segment `prevDir`.
 */
export function snapAngle2D(anchor, pt, options = {}) {
  const stepDeg = options.stepDeg ?? 45;
  const enterThresholdDeg = options.enterThresholdDeg ?? options.thresholdDeg ?? 6;
  const exitThresholdDeg = options.exitThresholdDeg ?? Math.max(9, enterThresholdDeg + 3);
  const lockedAxisDeg = options.lockedAxisDeg ?? null;
  const lockedIsPerp = Boolean(options.lockedIsPerp);
  const prevDir = options.prevDir || null;

  const dx = pt.x - anchor.x;
  const dy = pt.y - anchor.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) {
    return { point: { x: pt.x, y: pt.y }, snapped: false, angleDeg: 0, lockedAxisDeg: null, isPerp: false };
  }

  const rawDeg = Math.atan2(dy, dx) * DEG;

  // Hysteresis: if already locked to an axis/perp angle, stay locked until exceeding ±exitThresholdDeg (9°)
  if (lockedAxisDeg !== null && Number.isFinite(lockedAxisDeg)) {
    const diff = Math.abs(((rawDeg - lockedAxisDeg + 540) % 360) - 180);
    if (diff <= exitThresholdDeg) {
      const r = lockedAxisDeg * RAD;
      const normDeg = ((Math.round(lockedAxisDeg) % 360) + 360) % 360;
      return {
        point: {
          x: anchor.x + Math.cos(r) * len,
          y: anchor.y + Math.sin(r) * len,
        },
        snapped: true,
        angleDeg: lockedIsPerp ? 90 : normDeg,
        lockedAxisDeg,
        isPerp: lockedIsPerp,
      };
    }
  }

  // Entry lock: 0 / 45 / 90 / 135 / 180 / ... within ±enterThresholdDeg (6°)
  const nearestAxis = Math.round(rawDeg / stepDeg) * stepDeg;
  const axisDiff = Math.abs(rawDeg - nearestAxis);
  if (axisDiff <= enterThresholdDeg) {
    const r = nearestAxis * RAD;
    const normDeg = ((nearestAxis % 360) + 360) % 360;
    return {
      point: {
        x: anchor.x + Math.cos(r) * len,
        y: anchor.y + Math.sin(r) * len,
      },
      snapped: true,
      angleDeg: normDeg,
      lockedAxisDeg: normDeg,
      isPerp: false,
    };
  }

  // Entry lock: perpendicular (90° ± enterThresholdDeg) to previous segment direction if provided
  if (prevDir && Math.hypot(prevDir.x, prevDir.y) > 1e-5) {
    const prevAngle = Math.atan2(prevDir.y, prevDir.x) * DEG;
    for (const offset of [90, -90]) {
      const targetDeg = prevAngle + offset;
      const diff = ((rawDeg - targetDeg + 540) % 360) - 180;
      if (Math.abs(diff) <= enterThresholdDeg) {
        const r = targetDeg * RAD;
        const normTarget = ((targetDeg % 360) + 360) % 360;
        return {
          point: {
            x: anchor.x + Math.cos(r) * len,
            y: anchor.y + Math.sin(r) * len,
          },
          snapped: true,
          angleDeg: 90,
          lockedAxisDeg: normTarget,
          isPerp: true,
        };
      }
    }
  }

  return {
    point: { x: pt.x, y: pt.y },
    snapped: false,
    angleDeg: Math.round(((rawDeg % 360) + 360) % 360),
    lockedAxisDeg: null,
    isPerp: false,
  };
}

function rdpSimple(pts, eps) {
  if (pts.length <= 2) return pts.slice();
  const a = pts[0];
  const b = pts[pts.length - 1];
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  let maxD = 0;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    let d;
    if (lenSq < 1e-10) d = dist2(p, a);
    else {
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq));
      d = Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
    }
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps) {
    const l = rdpSimple(pts.slice(0, idx + 1), eps);
    const r = rdpSimple(pts.slice(idx), eps);
    return l.slice(0, -1).concat(r);
  }
  return [a, b];
}

function computeAngularSpanDeg(pts, cx, cy) {
  const angles = pts.map((p) => Math.atan2(p.y - cy, p.x - cx)).sort((a, b) => a - b);
  if (angles.length < 4) return 0;
  let maxGap = 0;
  for (let i = 0; i < angles.length; i++) {
    const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + Math.PI * 2;
    const gap = next - angles[i];
    if (gap > maxGap) maxGap = gap;
  }
  return ((Math.PI * 2 - maxGap) * 180) / Math.PI;
}

function fitForgivingCircle(pts) {
  if (!pts || pts.length < 8) return null;
  const bb = boundingBox2D(pts);
  const aspect = Math.max(bb.width, bb.height) / Math.max(1e-3, Math.min(bb.width, bb.height));
  if (aspect > 1.45) return null;

  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;

  const spanDeg = computeAngularSpanDeg(pts, cx, cy);
  if (spanDeg < 265) return null;

  let sumR = 0;
  const rs = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const r = Math.hypot(pts[i].x - cx, pts[i].y - cy);
    rs[i] = r;
    sumR += r;
  }
  const radius = sumR / pts.length;
  if (radius < 2) return null;

  let sumSq = 0;
  for (let i = 0; i < rs.length; i++) {
    const e = rs[i] - radius;
    sumSq += e * e;
  }
  const rmseRatio = Math.sqrt(sumSq / rs.length) / radius;
  if (rmseRatio > 0.22) return null;

  return {
    cx: Math.round(cx * 100) / 100,
    cy: Math.round(cy * 100) / 100,
    radius: Math.round(radius * 100) / 100,
    rmseRatio,
  };
}

/**
 * Hold-to-Snap (QuickShape) detector:
 * Snaps a held freehand stroke into a crisp Line, Circle (forgiving of 35% gap/tremor),
 * Rectangle (90° corners), or clean Polygon.
 */
export function detectQuickShape(rawPoints2D) {
  if (!rawPoints2D || rawPoints2D.length < 2) {
    return { snapped: false };
  }

  const bb = boundingBox2D(rawPoints2D);
  if (bb.diag < 4) return { snapped: false };

  const startEndDist = dist2(rawPoints2D[0], rawPoints2D[rawPoints2D.length - 1]);
  const spanCheck = rawPoints2D.length >= 8 ? computeAngularSpanDeg(rawPoints2D, bb.cx, bb.cy) : 0;
  const isClosed = rawPoints2D.length >= 6 && (
    startEndDist <= Math.max(14, bb.diag * 0.35) ||
    (spanCheck >= 270 && startEndDist <= bb.diag * 0.48)
  );

  let workPts = rawPoints2D;
  if (isClosed) {
    const trimmed = trimOvershootTails2D(rawPoints2D);
    workPts = trimmed !== rawPoints2D ? trimmed : rawPoints2D;
  }

  const cleaned = autoCleanSketch(workPts, { snapStrength: 1.0, forceClosed: isClosed });

  if (cleaned.type === 'line') {
    const s = cleaned.params.start;
    const e = cleaned.params.end;
    const snapped = snapAngle2D(s, e, { stepDeg: 45, enterThresholdDeg: 6, exitThresholdDeg: 9 });
    const endPt = snapped.point;
    const length = Math.round(dist2(s, endPt) * 100) / 100;
    return {
      snapped: true,
      kind: 'line',
      closed: false,
      label: snapped.snapped ? `Snapped: Line (${snapped.angleDeg}°)` : 'Snapped: Line',
      points: [s, endPt],
      params: { start: s, end: endPt, length, angleDeg: snapped.angleDeg, lockedAxisDeg: snapped.lockedAxisDeg },
    };
  }

  if (cleaned.type === 'circle') {
    const pts = ensureCCW(generatePointsFromParams('circle', cleaned.params, 48));
    return {
      snapped: true,
      kind: 'circle',
      closed: true,
      label: `Snapped: Circle (Ø ${(cleaned.params.radius * 2).toFixed(1)} mm)`,
      points: pts,
      params: { ...cleaned.params },
    };
  }

  if (cleaned.type === 'rectangle') {
    // Guard against wobbly circles (whose OBB fill ratio is ~pi/4 = 0.785) being misclassified as rectangles
    const forgivingCirc = fitForgivingCircle(workPts);
    if (forgivingCirc) {
      const rectArea = Math.max(1, (cleaned.params.width || 1) * (cleaned.params.height || 1));
      const approxCircleArea = Math.PI * forgivingCirc.radius * forgivingCirc.radius;
      const fillRatio = approxCircleArea / rectArea;
      // A true rectangle has high corner sharpness & lower circle-fit quality; a wobbly circle has low rmseRatio
      if (forgivingCirc.rmseRatio < 0.105 || (forgivingCirc.rmseRatio < 0.16 && fillRatio > 0.72 && cleaned.confidence < 0.82)) {
        const params = { cx: forgivingCirc.cx, cy: forgivingCirc.cy, radius: forgivingCirc.radius };
        const pts = ensureCCW(generatePointsFromParams('circle', params, 48));
        return {
          snapped: true,
          kind: 'circle',
          closed: true,
          label: `Snapped: Circle (Ø ${(params.radius * 2).toFixed(1)} mm)`,
          points: pts,
          params,
        };
      }
    }

    // Align rectangle to axis if within ±8°
    const params = { ...cleaned.params };
    if (Math.abs(params.angleDeg) <= 8) params.angleDeg = 0;
    else if (Math.abs(Math.abs(params.angleDeg) - 90) <= 8) {
      params.angleDeg = 0;
      const tmp = params.width;
      params.width = params.height;
      params.height = tmp;
    }
    const pts = ensureCCW(generatePointsFromParams('rectangle', params, 48));
    return {
      snapped: true,
      kind: 'rectangle',
      closed: true,
      label: `Snapped: Rectangle (${params.width.toFixed(1)} × ${params.height.toFixed(1)} mm)`,
      points: pts,
      params,
    };
  }

  // Forgiving freehand circle check (e.g., hand-drawn glasses lens loop with up to 35% gap or wobble)
  if (isClosed) {
    const forgivingCirc = fitForgivingCircle(workPts);
    if (forgivingCirc) {
      const params = { cx: forgivingCirc.cx, cy: forgivingCirc.cy, radius: forgivingCirc.radius };
      const pts = ensureCCW(generatePointsFromParams('circle', params, 48));
      return {
        snapped: true,
        kind: 'circle',
        closed: true,
        label: `Snapped: Circle (Ø ${(params.radius * 2).toFixed(1)} mm)`,
        points: pts,
        params,
      };
    }
  }

  // Fallback for multi-corner closed polygon (triangle, L-shape, etc.)
  if (isClosed && workPts.length >= 4) {
    const eps = Math.max(1.8, bb.diag * 0.04);
    let farIdx = 1;
    let farD = -1;
    for (let i = 1; i < workPts.length; i++) {
      const d = dist2(workPts[0], workPts[i]);
      if (d > farD) {
        farD = d;
        farIdx = i;
      }
    }
    const halfA = rdpSimple(workPts.slice(0, farIdx + 1), eps);
    const halfB = rdpSimple(workPts.slice(farIdx).concat([workPts[0]]), eps);
    const poly = halfA.slice(0, -1).concat(halfB.slice(0, -1));
    if (poly.length >= 3 && poly.length <= 12) {
      return {
        snapped: true,
        kind: 'polygon',
        closed: true,
        label: `Snapped: Polygon (${poly.length} sides)`,
        points: ensureCCW(poly),
        params: { sides: poly.length },
      };
    }
  }

  return { snapped: false };
}

/**
 * Allows live fine-tuning of a Hold-to-Snap shape if the user keeps dragging after snap triggers.
 */
export function adjustQuickShapeLive(shape, dragPt2D) {
  if (!shape || !shape.snapped) return shape;

  if (shape.kind === 'line') {
    const start = shape.params.start;
    const snapped = snapAngle2D(start, dragPt2D, {
      stepDeg: 45,
      enterThresholdDeg: 6,
      exitThresholdDeg: 9,
      lockedAxisDeg: shape.params.lockedAxisDeg ?? null,
    });
    const length = Math.round(dist2(start, snapped.point) * 100) / 100;
    return {
      ...shape,
      points: [start, snapped.point],
      params: { ...shape.params, end: snapped.point, length, angleDeg: snapped.angleDeg, lockedAxisDeg: snapped.lockedAxisDeg },
      label: snapped.snapped ? `Line: ${length.toFixed(1)} mm · ${snapped.angleDeg}°` : `Line: ${length.toFixed(1)} mm`,
    };
  }

  if (shape.kind === 'circle') {
    const { cx, cy } = shape.params;
    const radius = Math.max(1, Math.round(Math.hypot(dragPt2D.x - cx, dragPt2D.y - cy) * 100) / 100);
    const params = { cx, cy, radius };
    return {
      ...shape,
      params,
      points: ensureCCW(generatePointsFromParams('circle', params, 48)),
      label: `Circle: Ø ${(radius * 2).toFixed(1)} mm`,
    };
  }

  if (shape.kind === 'rectangle') {
    const { cx, cy, angleDeg = 0 } = shape.params;
    const r = -angleDeg * RAD;
    const dx = dragPt2D.x - cx;
    const dy = dragPt2D.y - cy;
    const lx = Math.abs(dx * Math.cos(r) - dy * Math.sin(r));
    const ly = Math.abs(dx * Math.sin(r) + dy * Math.cos(r));
    const width = Math.max(2, Math.round(lx * 2 * 100) / 100);
    const height = Math.max(2, Math.round(ly * 2 * 100) / 100);
    const params = { ...shape.params, width, height };
    return {
      ...shape,
      params,
      points: ensureCCW(generatePointsFromParams('rectangle', params, 48)),
      label: `Rect: ${width.toFixed(1)} × ${height.toFixed(1)} mm`,
    };
  }

  return shape;
}
