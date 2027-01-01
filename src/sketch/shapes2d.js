import { ensureCCW } from './autoClean.js';

/**
 * Snaps a 2D workplane coordinate to the nearest `stepMm` grid intersection.
 */
export function snapPoint2DToGrid(p, stepMm = 5) {
  return {
    x: Math.round(p.x / stepMm) * stepMm,
    y: Math.round(p.y / stepMm) * stepMm,
  };
}

/**
 * Builds a clean CCW 2D rectangle contour from two opposite corner points.
 */
export function buildRectPoints2D(start, end) {
  const minX = Math.min(start.x, end.x);
  const maxX = Math.max(start.x, end.x);
  const minY = Math.min(start.y, end.y);
  const maxY = Math.max(start.y, end.y);
  const width = Math.round((maxX - minX) * 100) / 100;
  const height = Math.round((maxY - minY) * 100) / 100;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const points = ensureCCW([
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ]);
  return {
    points,
    width,
    height,
    cx,
    cy,
    closed: true,
    label: `${width.toFixed(1)} × ${height.toFixed(1)} mm`,
  };
}

/**
 * Builds a clean CCW 2D circle contour from center + outer radius point.
 */
export function buildCirclePoints2D(center, edgePt, segments = 48) {
  const radius = Math.round(Math.hypot(edgePt.x - center.x, edgePt.y - center.y) * 100) / 100;
  const diameter = Math.round(radius * 2 * 100) / 100;
  const points = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    points.push({
      x: center.x + Math.cos(a) * radius,
      y: center.y + Math.sin(a) * radius,
    });
  }
  return {
    points: ensureCCW(points),
    radius,
    diameter,
    cx: center.x,
    cy: center.y,
    closed: true,
    label: `Ø ${diameter.toFixed(1)} mm`,
  };
}
