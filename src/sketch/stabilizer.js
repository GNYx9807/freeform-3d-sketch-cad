// Adaptive One-Euro Filter for low-latency stylus/mouse stroke stabilization.
// Filters hand tremor strongly when drawing slowly while tracking fast motion with minimal lag.

function alpha(dt, cutoff) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / Math.max(dt, 1e-4));
}

class LowPass1D {
  constructor() {
    this.initialized = false;
    this.y = 0;
  }

  reset(val = 0) {
    this.initialized = true;
    this.y = val;
    return val;
  }

  filter(val, a) {
    if (!this.initialized) return this.reset(val);
    this.y = a * val + (1 - a) * this.y;
    return this.y;
  }
}

export class OneEuroFilter2D {
  constructor(options = {}) {
    this.minCutoff = options.minCutoff ?? 1.6;
    this.beta = options.beta ?? 0.015;
    this.dCutoff = options.dCutoff ?? 1.0;

    this.xFilter = new LowPass1D();
    this.yFilter = new LowPass1D();
    this.dxFilter = new LowPass1D();
    this.dyFilter = new LowPass1D();
    this.lastTime = 0;
    this.lastRawX = 0;
    this.lastRawY = 0;
    this.active = false;
  }

  reset(pt, timestampMs = 0) {
    this.active = true;
    this.lastTime = timestampMs;
    this.lastRawX = pt.x;
    this.lastRawY = pt.y;
    this.xFilter.reset(pt.x);
    this.yFilter.reset(pt.y);
    this.dxFilter.reset(0);
    this.dyFilter.reset(0);
    return { x: pt.x, y: pt.y };
  }

  filter(pt, timestampMs) {
    if (!this.active) return this.reset(pt, timestampMs);
    const dt = Math.max(0.004, Math.min(0.25, (timestampMs - this.lastTime) / 1000));
    this.lastTime = timestampMs;

    const dx = (pt.x - this.lastRawX) / dt;
    const dy = (pt.y - this.lastRawY) / dt;
    this.lastRawX = pt.x;
    this.lastRawY = pt.y;

    const ad = alpha(dt, this.dCutoff);
    const edx = this.dxFilter.filter(dx, ad);
    const edy = this.dyFilter.filter(dy, ad);

    const speed = Math.hypot(edx, edy);
    const cutoff = this.minCutoff + this.beta * speed;
    const a = alpha(dt, cutoff);

    return {
      x: this.xFilter.filter(pt.x, a),
      y: this.yFilter.filter(pt.y, a),
    };
  }
}

/**
 * Pure helper: stabilizes a sequence of 2D stroke points using One-Euro filtering
 * while preserving the exact first and last points.
 */
export function stabilizeStrokePoints(pts, options = {}) {
  if (!pts || pts.length <= 2) return pts ? pts.map((p) => ({ x: p.x, y: p.y })) : [];
  const stepMs = options.stepMs ?? 16;
  const f = new OneEuroFilter2D(options);
  const out = [f.reset(pts[0], 0)];
  for (let i = 1; i < pts.length - 1; i++) {
    out.push(f.filter(pts[i], i * stepMs));
  }
  const last = pts[pts.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}
