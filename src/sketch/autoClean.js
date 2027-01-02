// Pure-math 2D sketch recognition, cleaning, resampling, and parametric generation.
// No DOM or Three.js dependencies so it runs identically in browser and Node tests.

const TAU = Math.PI * 2;
const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

export function dist2(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function polygonAreaSigned(pts) {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

export function ensureCCW(pts) {
  if (pts.length < 3) return pts.map((p) => ({ x: p.x, y: p.y }));
  return polygonAreaSigned(pts) < 0 ? [...pts].reverse().map((p) => ({ x: p.x, y: p.y })) : pts.map((p) => ({ x: p.x, y: p.y }));
}

export function boundingBox2D(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const width = maxX - minX;
  const height = maxY - minY;
  return {
    minX,
    maxX,
    minY,
    maxY,
    width,
    height,
    diag: Math.hypot(width, height),
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

export function deduplicatePoints(pts, minDist = 0.4) {
  if (!pts || pts.length === 0) return [];
  const out = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 1; i < pts.length; i++) {
    if (dist2(out[out.length - 1], pts[i]) >= minDist) {
      out.push({ x: pts[i].x, y: pts[i].y });
    }
  }
  if (out.length === 1 && pts.length > 1) {
    out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
  }
  return out;
}

export function polylineLength(pts, closed = false) {
  let len = 0;
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    len += dist2(pts[i], pts[(i + 1) % pts.length]);
  }
  return len;
}

export function resamplePolyline(pts, count, closed = false) {
  if (pts.length === 0) return [];
  if (pts.length === 1) return Array.from({ length: count }, () => ({ x: pts[0].x, y: pts[0].y }));

  const segCount = closed ? pts.length : pts.length - 1;
  const cum = [0];
  for (let i = 0; i < segCount; i++) {
    cum.push(cum[i] + dist2(pts[i], pts[(i + 1) % pts.length]));
  }
  const total = cum[segCount];
  if (total < 1e-6) {
    return Array.from({ length: count }, () => ({ x: pts[0].x, y: pts[0].y }));
  }

  const out = [];
  const step = closed ? total / count : total / Math.max(1, count - 1);
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const target = Math.min(total, i * step);
    while (seg < segCount - 1 && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (target - cum[seg]) / segLen : 0;
    const a = pts[seg];
    const b = pts[(seg + 1) % pts.length];
    out.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    });
  }
  return out;
}

function pointToSegmentDist(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-12) return dist2(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function normalizeAngleDeg(deg) {
  let a = deg % 180;
  if (a < -90) a += 180;
  if (a > 90) a -= 180;
  return a;
}

function snapAngle45(angleDeg, thresholdDeg = 12) {
  const snapped = Math.round(angleDeg / 45) * 45;
  if (Math.abs(angleDeg - snapped) <= thresholdDeg) {
    return snapped;
  }
  return angleDeg;
}

function fitLine(pts) {
  if (pts.length < 2) return null;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const len = dist2(a, b);
  if (len < 1e-3) return null;

  // PCA / least-squares line for robustness against noisy endpoints
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  const angleRad = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dx = Math.cos(angleRad);
  const dy = Math.sin(angleRad);

  let minT = Infinity;
  let maxT = -Infinity;
  let maxPerp = 0;
  let sumPerp = 0;
  for (const p of pts) {
    const rx = p.x - mx;
    const ry = p.y - my;
    const t = rx * dx + ry * dy;
    const perp = Math.abs(-rx * dy + ry * dx);
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
    if (perp > maxPerp) maxPerp = perp;
    sumPerp += perp;
  }

  const fitLen = maxT - minT;
  if (fitLen < 1e-3) return null;

  const avgPerp = sumPerp / pts.length;
  const deviationRatio = maxPerp / fitLen;
  const avgRatio = avgPerp / fitLen;
  if (deviationRatio > 0.085 && avgRatio > 0.04) return null;

  // Orient start->end to match user draw direction
  const startDot = (a.x - mx) * dx + (a.y - my) * dy;
  const endDot = (b.x - mx) * dx + (b.y - my) * dy;
  const t0 = startDot <= endDot ? minT : maxT;
  const t1 = startDot <= endDot ? maxT : minT;

  let start = { x: mx + t0 * dx, y: my + t0 * dy };
  let end = { x: mx + t1 * dx, y: my + t1 * dy };

  const rawAngleDeg = Math.atan2(end.y - start.y, end.x - start.x) * DEG;
  const snappedDeg = snapAngle45(rawAngleDeg, 12);
  if (snappedDeg !== rawAngleDeg) {
    const cx = (start.x + end.x) * 0.5;
    const cy = (start.y + end.y) * 0.5;
    const half = fitLen * 0.5;
    const r = snappedDeg * RAD;
    start = { x: cx - Math.cos(r) * half, y: cy - Math.sin(r) * half };
    end = { x: cx + Math.cos(r) * half, y: cy + Math.sin(r) * half };
  }

  return {
    type: 'line',
    confidence: Math.max(0.5, 1 - deviationRatio * 5),
    closed: false,
    params: {
      start: roundPt(start),
      end: roundPt(end),
      length: round2(dist2(start, end)),
      angleDeg: round2(Math.atan2(end.y - start.y, end.x - start.x) * DEG),
    },
  };
}

// Kasa algebraic least-squares circle fit
function fitCircle(pts) {
  const n = pts.length;
  if (n < 8) return null;

  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  const mx = sx / n;
  const my = sy / n;

  // Center coordinates for numerical stability
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;

  for (const p of pts) {
    const u = p.x - mx;
    const v = p.y - my;
    const uu = u * u;
    const vv = v * v;
    suu += uu;
    svv += vv;
    suv += u * v;
    suuu += uu * u;
    svvv += vv * v;
    suvv += u * vv;
    svuu += v * uu;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-8) return null;

  const rhs1 = 0.5 * (suuu + suvv);
  const rhs2 = 0.5 * (svvv + svuu);
  const uc = (rhs1 * svv - rhs2 * suv) / det;
  const vc = (suu * rhs2 - suv * rhs1) / det;

  const cx = mx + uc;
  const cy = my + vc;

  let sumR = 0;
  const rs = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(pts[i].x - cx, pts[i].y - cy);
    rs[i] = r;
    sumR += r;
  }
  const radius = sumR / n;
  if (radius < 1.0) return null;

  let sumSqErr = 0;
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.abs(rs[i] - radius);
    sumSqErr += e * e;
    if (e > maxErr) maxErr = e;
  }
  const rmse = Math.sqrt(sumSqErr / n);
  const rmseRatio = rmse / radius;
  const maxRatio = maxErr / radius;

  // Verify angular coverage (> 270 deg)
  const angles = pts.map((p) => Math.atan2(p.y - cy, p.x - cx)).sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 0; i < angles.length; i++) {
    const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + TAU;
    const gap = next - angles[i];
    if (gap > maxGap) maxGap = gap;
  }
  const angularSpanDeg = (TAU - maxGap) * DEG;

  if (rmseRatio > 0.14 || maxRatio > 0.3 || angularSpanDeg < 270) {
    return null;
  }

  return {
    type: 'circle',
    confidence: Math.max(0.5, 1 - rmseRatio * 4),
    closed: true,
    params: {
      cx: round2(cx),
      cy: round2(cy),
      radius: round2(radius),
    },
    rmseRatio,
  };
}

function convexHull(pts) {
  if (pts.length <= 3) return pts.slice();
  const sorted = [...pts].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function computeOBB(pts) {
  const hull = convexHull(pts);
  if (hull.length < 3) return null;

  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const edgeAngle = Math.atan2(b.y - a.y, b.x - a.x);
    const cos = Math.cos(-edgeAngle);
    const sin = Math.sin(-edgeAngle);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * cos - p.y * sin;
      const v = p.x * sin + p.y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (!best || area < best.area) {
      const cu = (minU + maxU) * 0.5;
      const cv = (minV + maxV) * 0.5;
      const cosW = Math.cos(edgeAngle);
      const sinW = Math.sin(edgeAngle);
      best = {
        cx: cu * cosW - cv * sinW,
        cy: cu * sinW + cv * cosW,
        width: w,
        height: h,
        angleRad: edgeAngle,
        angleDeg: normalizeAngleDeg(edgeAngle * DEG),
        area,
      };
    }
  }
  return best;
}

function fitRectangle(pts) {
  if (pts.length < 4) return null;
  const obb = computeOBB(pts);
  if (!obb || obb.width < 1 || obb.height < 1 || obb.area < 1) return null;

  const polyArea = Math.abs(polygonAreaSigned(pts));
  const areaRatio = polyArea / obb.area;
  if (areaRatio < 0.72) return null;

  const corners = getRectCorners(obb.cx, obb.cy, obb.width, obb.height, obb.angleDeg, 0);
  const bb = boundingBox2D(pts);
  const diag = Math.max(1e-3, bb.diag);

  let sumEdgeErr = 0;
  for (const p of pts) {
    let minD = Infinity;
    for (let i = 0; i < 4; i++) {
      const d = pointToSegmentDist(p, corners[i], corners[(i + 1) % 4]);
      if (d < minD) minD = d;
    }
    sumEdgeErr += minD;
  }
  const avgErrRatio = sumEdgeErr / pts.length / diag;
  if (avgErrRatio > 0.085) return null;

  // Snap orientation to 0 / 45 / 90 degrees when close
  let angleDeg = normalizeAngleDeg(obb.angleDeg);
  const snapped = snapAngle45(angleDeg, 12);
  let width = obb.width;
  let height = obb.height;
  if (snapped === 90 || snapped === -90) {
    angleDeg = 0;
    const tmp = width;
    width = height;
    height = tmp;
  } else {
    angleDeg = snapped;
  }

  return {
    type: 'rectangle',
    confidence: Math.max(0.5, Math.min(1, areaRatio * (1 - avgErrRatio * 4))),
    closed: true,
    params: {
      cx: round2(obb.cx),
      cy: round2(obb.cy),
      width: round2(width),
      height: round2(height),
      angleDeg: round2(angleDeg),
      cornerRadius: 0,
    },
    avgErrRatio,
  };
}

function chaikinSmooth(pts, iterations = 3, closed = false) {
  let curr = pts.map((p) => ({ x: p.x, y: p.y }));
  for (let iter = 0; iter < iterations; iter++) {
    const next = [];
    const n = curr.length;
    if (n < 3) break;
    if (!closed) {
      next.push({ x: curr[0].x, y: curr[0].y });
      for (let i = 0; i < n - 1; i++) {
        const p0 = curr[i];
        const p1 = curr[i + 1];
        next.push({ x: 0.75 * p0.x + 0.25 * p1.x, y: 0.75 * p0.y + 0.25 * p1.y });
        next.push({ x: 0.25 * p0.x + 0.75 * p1.x, y: 0.25 * p0.y + 0.75 * p1.y });
      }
      next.push({ x: curr[n - 1].x, y: curr[n - 1].y });
    } else {
      for (let i = 0; i < n; i++) {
        const p0 = curr[i];
        const p1 = curr[(i + 1) % n];
        next.push({ x: 0.75 * p0.x + 0.25 * p1.x, y: 0.75 * p0.y + 0.25 * p1.y });
        next.push({ x: 0.25 * p0.x + 0.75 * p1.x, y: 0.25 * p0.y + 0.75 * p1.y });
      }
    }
    curr = next;
  }
  return curr;
}

function getRectCorners(cx, cy, width, height, angleDeg = 0) {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const r = angleDeg * RAD;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const local = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];
  return local.map((p) => ({
    x: cx + p.x * cos - p.y * sin,
    y: cy + p.x * sin + p.y * cos,
  }));
}

export function generatePointsFromParams(type, params, segments = 64) {
  if (type === 'line') {
    const start = params.start || { x: 0, y: 0 };
    const end = params.end || { x: params.length || 20, y: 0 };
    return [
      { x: start.x, y: start.y },
      { x: end.x, y: end.y },
    ];
  }

  if (type === 'circle') {
    const { cx = 0, cy = 0, radius = 15 } = params;
    const pts = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * TAU;
      pts.push({
        x: cx + Math.cos(a) * radius,
        y: cy + Math.sin(a) * radius,
      });
    }
    return pts;
  }

  if (type === 'rectangle') {
    const { cx = 0, cy = 0, width = 30, height = 20, angleDeg = 0, cornerRadius = 0 } = params;
    const cr = Math.max(0, Math.min(cornerRadius || 0, Math.min(width, height) * 0.48));
    if (cr < 0.1) {
      return getRectCorners(cx, cy, width, height, angleDeg);
    }

    const hw = width * 0.5;
    const hh = height * 0.5;
    const arcSegs = 6;
    const localPts = [];
    const centers = [
      { x: hw - cr, y: -hh + cr, start: -Math.PI * 0.5, end: 0 },
      { x: hw - cr, y: hh - cr, start: 0, end: Math.PI * 0.5 },
      { x: -hw + cr, y: hh - cr, start: Math.PI * 0.5, end: Math.PI },
      { x: -hw + cr, y: -hh + cr, start: Math.PI, end: Math.PI * 1.5 },
    ];
    for (const c of centers) {
      for (let i = 0; i <= arcSegs; i++) {
        const a = c.start + ((c.end - c.start) * i) / arcSegs;
        localPts.push({
          x: c.x + Math.cos(a) * cr,
          y: c.y + Math.sin(a) * cr,
        });
      }
    }
    const r = angleDeg * RAD;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    return localPts.map((p) => ({
      x: cx + p.x * cos - p.y * sin,
      y: cy + p.x * sin + p.y * cos,
    }));
  }

  return params?.points ? params.points.map((p) => ({ x: p.x, y: p.y })) : [];
}

function blendPoints(rawPts, cleanPts, strength, closed) {
  const s = Math.max(0, Math.min(1, strength));
  if (s >= 0.999) return cleanPts;
  if (s <= 0.001) return rawPts;
  const targetCount = Math.max(cleanPts.length, 32);
  const a = resamplePolyline(rawPts, targetCount, closed);
  const b = resamplePolyline(cleanPts, targetCount, closed);
  return a.map((p, i) => ({
    x: p.x + (b[i].x - p.x) * s,
    y: p.y + (b[i].y - p.y) * s,
  }));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function roundPt(p) {
  return { x: round2(p.x), y: round2(p.y) };
}

/**
 * Main entry point: takes raw 2D points drawn on a workplane and returns:
 * { type, closed, confidence, params, cleanPoints, rawPoints, points }
 */
export function autoCleanSketch(rawPoints2D, options = {}) {
  const snapStrength = options.snapStrength ?? 1.0;
  const filtered = deduplicatePoints(rawPoints2D, 0.35);

  if (filtered.length < 2) {
    return {
      type: 'freeform',
      closed: false,
      confidence: 0,
      params: { closed: false, smoothness: 0 },
      cleanPoints: filtered,
      rawPoints: filtered,
      points: filtered,
    };
  }

  const bb = boundingBox2D(filtered);
  const startEndDist = dist2(filtered[0], filtered[filtered.length - 1]);
  const closeThreshold = Math.max(8, bb.diag * 0.2);
  const forceClosed = options.forceClosed;
  const isClosed = forceClosed !== undefined ? forceClosed : filtered.length >= 6 && startEndDist <= closeThreshold;

  // Working closed contour without duplicated trailing point
  const workPts = isClosed && startEndDist < 0.8 && filtered.length > 3 ? filtered.slice(0, -1) : filtered;

  let recognized = null;
  if (!isClosed) {
    recognized = fitLine(workPts);
  } else {
    const circleHit = fitCircle(workPts);
    const rectHit = fitRectangle(workPts);
    if (circleHit && rectHit) {
      // Compare fit quality carefully so rounded squares don't get misclassified as circles
      const circleScore = circleHit.rmseRatio;
      const rectScore = rectHit.avgErrRatio * 1.45;
      recognized = circleScore <= rectScore ? circleHit : rectHit;
    } else {
      recognized = circleHit || rectHit;
    }
  }

  let cleanPoints;
  let type;
  let confidence;
  let params;

  if (recognized) {
    type = recognized.type;
    confidence = recognized.confidence;
    params = recognized.params;
    cleanPoints = generatePointsFromParams(type, params, 64);
    if (isClosed) {
      cleanPoints = ensureCCW(cleanPoints);
    }
  } else {
    type = 'freeform';
    confidence = 0.7;
    const smoothed = chaikinSmooth(workPts, 3, isClosed);
    const targetCount = Math.min(96, Math.max(24, Math.round(polylineLength(smoothed, isClosed) / 2.5)));
    cleanPoints = resamplePolyline(smoothed, targetCount, isClosed);
    if (isClosed) {
      cleanPoints = ensureCCW(cleanPoints);
    }
    params = { closed: isClosed, smoothness: 0.75 };
  }

  const blended = blendPoints(workPts, cleanPoints, snapStrength, isClosed);

  return {
    type,
    closed: isClosed,
    confidence: round2(confidence),
    params,
    cleanPoints,
    rawPoints: filtered.map((p) => ({ x: p.x, y: p.y })),
    points: blended,
  };
}

function rdpSimplify(pts, epsilon) {
  if (!pts || pts.length <= 2) return pts ? pts.map((p) => ({ x: p.x, y: p.y })) : [];
  let maxDist = 0;
  let index = 0;
  const start = pts[0];
  const end = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(pts[i], start, end);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpSimplify(pts.slice(0, index + 1), epsilon);
    const right = rdpSimplify(pts.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];
}

function segmentIntersectionPoint2D(a, b, c, d, eps = 1e-6) {
  const s1x = b.x - a.x;
  const s1y = b.y - a.y;
  const s2x = d.x - c.x;
  const s2y = d.y - c.y;
  const denom = -s2x * s1y + s1x * s2y;
  if (Math.abs(denom) < eps) return null;

  const s = (-s1y * (a.x - c.x) + s1x * (a.y - c.y)) / denom;
  const t = (s2x * (a.y - c.y) - s2y * (a.x - c.x)) / denom;
  if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
    return { x: a.x + t * s1x, y: a.y + t * s1y };
  }
  return null;
}

/**
 * If the last ~25% of a freehand closed stroke crosses the first ~25% (natural pen overshoot),
 * trims both overshoot tails and uses the crossing point as the clean closing vertex.
 */
export function trimOvershootTails2D(pts) {
  if (!pts || pts.length < 6) return pts;
  const n = pts.length;
  const segCount = n - 1;
  const firstEnd = Math.max(1, Math.ceil(segCount * 0.25));
  const lastStart = Math.max(firstEnd + 1, Math.floor(segCount * 0.75));

  let best = null;
  let bestArea = -1;

  for (let i = 0; i < firstEnd; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    for (let j = Math.max(i + 2, lastStart); j < segCount; j++) {
      const c = pts[j];
      const d = pts[j + 1];
      const hit = segmentIntersectionPoint2D(a, b, c, d);
      if (!hit) continue;

      const candidate = [hit, ...pts.slice(i + 1, j + 1)];
      if (candidate.length < 3) continue;
      const area = Math.abs(polygonAreaSigned(candidate));
      if (area > bestArea) {
        bestArea = area;
        best = candidate;
      }
    }
  }

  return best || pts;
}

/**
 * Removes tiny local backtrack spikes / micro-loops caused by stylus jitter at 90° corners.
 */
function removeCornerMicroLoops2D(pts, closed = false, maxSpikeLen = 4.0) {
  if (!pts || pts.length < 4) return pts;
  let curr = pts.map((p) => ({ x: p.x, y: p.y }));
  let changed = true;
  let guard = 0;

  while (changed && guard < 4 && curr.length >= 4) {
    changed = false;
    guard++;
    const next = [];
    const n = curr.length;
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) {
        next.push(curr[i]);
        continue;
      }
      const prev = curr[(i - 1 + n) % n];
      const p = curr[i];
      const nxt = curr[(i + 1) % n];
      const v1x = p.x - prev.x;
      const v1y = p.y - prev.y;
      const v2x = nxt.x - p.x;
      const v2y = nxt.y - p.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-4 || l2 < 1e-4) {
        changed = true;
        continue;
      }
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      // Tiny backtrack spike: short legs reversing sharply back onto themselves
      if (dot < -0.55 && Math.min(l1, l2) <= maxSpikeLen) {
        changed = true;
        continue;
      }
      next.push(p);
    }
    if (next.length >= 3) {
      curr = next;
    } else {
      break;
    }
  }
  return curr;
}

/**
 * Organic tremor-filtering smoother for freehand CAD strokes.
 * Filters hand jitter with overshoot tail trimming, micro-loop cleanup, RDP + Chaikin smoothing
 * without forcing shapes into boxes/circles.
 */
export function smoothOrganicStroke(rawPoints2D, options = {}) {
  const rawBB = rawPoints2D && rawPoints2D.length >= 2 ? boundingBox2D(rawPoints2D) : { diag: 0 };
  const mergeDist = rawBB.diag > 20 ? 1.5 : 0.45;
  const filtered = deduplicatePoints(rawPoints2D, mergeDist);
  if (filtered.length < 2) {
    return {
      type: 'freeform',
      closed: false,
      confidence: 1.0,
      params: { closed: false, smoothness: 0 },
      cleanPoints: filtered,
      rawPoints: filtered,
      points: filtered,
    };
  }

  const bb = boundingBox2D(filtered);
  const startEndDist = dist2(filtered[0], filtered[filtered.length - 1]);
  const closeThreshold = Math.max(12, bb.diag * 0.28);
  const autoClose = options.autoClose !== false;
  let isClosed = options.forceClosed === true
    ? true
    : options.forceClosed === false
      ? false
      : autoClose && filtered.length >= 6 && startEndDist <= closeThreshold;

  let workPts = filtered;
  if (isClosed) {
    // 1. Trim natural pen closing overshoot (last 25% crossing first 25%)
    const trimmed = trimOvershootTails2D(workPts);
    if (trimmed !== workPts) {
      workPts = trimmed;
      isClosed = true;
    } else if (startEndDist < 1.5 && workPts.length > 3) {
      workPts = workPts.slice(0, -1);
    }
    // Also remove tiny backtrack loops at corners before RDP
    const maxSpike = Math.min(5.0, Math.max(2.0, bb.diag * 0.04));
    workPts = removeCornerMicroLoops2D(workPts, true, maxSpike);
  } else {
    const maxSpike = Math.min(4.0, Math.max(1.5, bb.diag * 0.03));
    workPts = removeCornerMicroLoops2D(workPts, false, maxSpike);
  }

  const epsilon = Math.max(0.6, bb.diag * 0.012);
  let simplified;
  if (isClosed && workPts.length >= 6) {
    // Split closed contour at farthest vertex from start so RDP preserves the loop cleanly
    let farIdx = 1;
    let farDist = -1;
    for (let i = 1; i < workPts.length; i++) {
      const d = dist2(workPts[0], workPts[i]);
      if (d > farDist) {
        farDist = d;
        farIdx = i;
      }
    }
    const halfA = rdpSimplify(workPts.slice(0, farIdx + 1), epsilon);
    const halfB = rdpSimplify(workPts.slice(farIdx).concat([workPts[0]]), epsilon);
    simplified = halfA.slice(0, -1).concat(halfB.slice(0, -1));
    if (simplified.length < 3) simplified = workPts;
  } else {
    simplified = rdpSimplify(workPts, epsilon);
  }

  if (isClosed) {
    simplified = removeCornerMicroLoops2D(simplified, true, Math.min(5.0, Math.max(2.0, bb.diag * 0.04)));
  }

  // Hybrid Straight/Curve Smoothing: preserve long straight edges while gently smoothing curved spans
  let smoothed;
  const nSimp = simplified.length;
  if (nSimp >= 3) {
    const hybrid = [];
    const segCount = isClosed ? nSimp : nSimp - 1;
    const straightLenThresh = Math.max(10, bb.diag * 0.18);
    for (let i = 0; i < segCount; i++) {
      const p0 = simplified[i];
      const p1 = simplified[(i + 1) % nSimp];
      const segLen = dist2(p0, p1);
      if (segLen >= straightLenThresh) {
        // Keep straight edge crisp by pinning endpoints
        hybrid.push({ x: p0.x, y: p0.y });
        hybrid.push({ x: p0.x * 0.9 + p1.x * 0.1, y: p0.y * 0.9 + p1.y * 0.1 });
        hybrid.push({ x: p0.x * 0.1 + p1.x * 0.9, y: p0.y * 0.1 + p1.y * 0.9 });
      } else {
        hybrid.push({ x: p0.x, y: p0.y });
        hybrid.push({ x: 0.75 * p0.x + 0.25 * p1.x, y: 0.75 * p0.y + 0.25 * p1.y });
        hybrid.push({ x: 0.25 * p0.x + 0.75 * p1.x, y: 0.25 * p0.y + 0.75 * p1.y });
      }
    }
    if (!isClosed) hybrid.push({ x: simplified[nSimp - 1].x, y: simplified[nSimp - 1].y });
    smoothed = chaikinSmooth(hybrid, 1, isClosed);
  } else {
    smoothed = chaikinSmooth(simplified, 2, isClosed);
  }
  const len = polylineLength(smoothed, isClosed);
  const targetCount = Math.min(96, Math.max(24, Math.round(len / 2.5)));
  let cleanPoints = resamplePolyline(smoothed, targetCount, isClosed);
  if (isClosed) {
    cleanPoints = ensureCCW(cleanPoints);
  }

  return {
    type: 'freeform',
    closed: isClosed,
    confidence: 1.0,
    params: { closed: isClosed, smoothness: 0.7 },
    cleanPoints,
    rawPoints: filtered.map((p) => ({ x: p.x, y: p.y })),
    points: cleanPoints.map((p) => ({ x: p.x, y: p.y })),
  };
}

function orient2D(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment2D(a, b, p, eps = 1e-6) {
  return (
    Math.min(a.x, b.x) - eps <= p.x &&
    p.x <= Math.max(a.x, b.x) + eps &&
    Math.min(a.y, b.y) - eps <= p.y &&
    p.y <= Math.max(a.y, b.y) + eps
  );
}

function segmentsIntersect2D(a, b, c, d, eps = 1e-6) {
  const o1 = orient2D(a, b, c);
  const o2 = orient2D(a, b, d);
  const o3 = orient2D(c, d, a);
  const o4 = orient2D(c, d, b);

  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
      ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) {
    return true;
  }

  if (Math.abs(o1) <= eps && onSegment2D(a, b, c, eps)) return true;
  if (Math.abs(o2) <= eps && onSegment2D(a, b, d, eps)) return true;
  if (Math.abs(o3) <= eps && onSegment2D(c, d, a, eps)) return true;
  if (Math.abs(o4) <= eps && onSegment2D(c, d, b, eps)) return true;
  return false;
}

/**
 * Returns true if any two non-adjacent segments of a 2D polyline/polygon genuinely cross.
 * Adjacent segments (including wrap-around when `closed` is true) and shared endpoints are ignored.
 */
export function hasSelfIntersection2D(points2D, closed = true) {
  if (!points2D || points2D.length < 4) return false;
  const eps = 1e-4;
  // Deduplicate consecutive coincident vertices so adjacent edges are never misclassified as non-adjacent
  const pts = [];
  for (let i = 0; i < points2D.length; i++) {
    const p = points2D[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (pts.length === 0 || dist2(pts[pts.length - 1], p) >= eps) {
      pts.push(p);
    }
  }
  if (closed && pts.length > 2 && dist2(pts[0], pts[pts.length - 1]) < eps) {
    pts.pop();
  }
  const n = pts.length;
  if (n < 4) return false;
  const segCount = closed ? n : n - 1;

  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (dist2(a, b) < eps) continue;

    for (let j = i + 2; j < segCount; j++) {
      // Skip wrap-around adjacent pair (last edge & first edge)
      if (closed && i === 0 && j === segCount - 1) continue;
      const c = pts[j];
      const d = pts[(j + 1) % n];
      if (dist2(c, d) < eps) continue;

      if (segmentsIntersect2D(a, b, c, d, 1e-6)) {
        return true;
      }
    }
  }
  return false;
}
