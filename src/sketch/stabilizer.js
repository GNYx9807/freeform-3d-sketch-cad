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
 * 1-frame digitizer spike / outlier guard placed immediately before the One-Euro filter.
 * If a single sample jumps > maxJumpPx in < maxDtMs, it is held for 1 frame:
 * - If the next sample returns near the previous path, the single-frame spike is dropped as noise.
 * - If the next sample stays near the new position (genuine fast motion), both samples are accepted smoothly.
 */
export class DigitizerSpikeGuard {
  constructor(options = {}) {
    this.maxJumpPx = options.maxJumpPx ?? 45;
    this.maxDtMs = options.maxDtMs ?? 30;
    this.lastScreen = null;
    this.lastTime = 0;
    this.pending = null;
  }

  reset(pt, screenPt = pt, timestampMs = 0) {
    this.lastScreen = { x: screenPt.x, y: screenPt.y };
    this.lastTime = timestampMs;
    this.pending = null;
    return { x: pt.x, y: pt.y };
  }

  process(pt, screenPt = pt, timestampMs = 0) {
    if (!this.lastScreen) {
      return [this.reset(pt, screenPt, timestampMs)];
    }

    if (this.pending) {
      const distToPrev = Math.hypot(screenPt.x - this.lastScreen.x, screenPt.y - this.lastScreen.y);
      const distToPending = Math.hypot(screenPt.x - this.pending.screenPt.x, screenPt.y - this.pending.screenPt.y);
      const pend = this.pending;
      this.pending = null;

      // Next sample returned to the original trajectory -> discard the 1-frame spike!
      if (distToPrev <= this.maxJumpPx || distToPrev < distToPending * 0.75) {
        this.lastScreen = { x: screenPt.x, y: screenPt.y };
        this.lastTime = timestampMs;
        return [{ x: pt.x, y: pt.y, timestampMs }];
      }

      // Next sample confirms genuine fast motion -> accept pending and current smoothly
      this.lastScreen = { x: screenPt.x, y: screenPt.y };
      this.lastTime = timestampMs;
      return [
        { x: pend.pt.x, y: pend.pt.y, timestampMs: pend.timestampMs },
        { x: pt.x, y: pt.y, timestampMs },
      ];
    }

    const dt = Math.max(0, timestampMs - this.lastTime);
    const jumpPx = Math.hypot(screenPt.x - this.lastScreen.x, screenPt.y - this.lastScreen.y);
    if (jumpPx > this.maxJumpPx && dt < this.maxDtMs) {
      this.pending = {
        pt: { x: pt.x, y: pt.y },
        screenPt: { x: screenPt.x, y: screenPt.y },
        timestampMs,
      };
      return [];
    }

    this.lastScreen = { x: screenPt.x, y: screenPt.y };
    this.lastTime = timestampMs;
    return [{ x: pt.x, y: pt.y, timestampMs }];
  }

  flush() {
    this.pending = null;
  }
}

/**
 * Pure helper: stabilizes a sequence of 2D stroke points using an optional 1-frame
 * DigitizerSpikeGuard followed by One-Euro filtering, preserving exact first and last points.
 */
export function stabilizeStrokePoints(pts, options = {}) {
  if (!pts || pts.length <= 2) return pts ? pts.map((p) => ({ x: p.x, y: p.y })) : [];
  const stepMs = options.stepMs ?? 16;
  const useSpikeGuard = options.spikeGuard !== false;
  const guard = useSpikeGuard
    ? new DigitizerSpikeGuard({ maxJumpPx: options.maxJumpPx ?? 45, maxDtMs: options.maxDtMs ?? 30 })
    : null;
  const f = new OneEuroFilter2D(options);
  const first = pts[0];
  const out = [f.reset(first, first.t ?? 0)];
  if (guard) guard.reset(first, first.screen ?? first, first.t ?? 0);

  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const t = p.t ?? i * stepMs;
    if (guard) {
      const accepted = guard.process(p, p.screen ?? p, t);
      for (const a of accepted) {
        out.push(f.filter(a, a.timestampMs));
      }
    } else {
      out.push(f.filter(p, t));
    }
  }
  const last = pts[pts.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}
