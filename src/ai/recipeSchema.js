// Parametric CAD Recipe DSL v2 schema & validator (100% backward-compatible with v1).

const MAX_PARTS = 64;
const MAX_OPS = 64;
const MAX_POINTS = 256;

const ALLOWED_V2_TYPES = new Set(['extrude', 'ribbon', 'loft', 'primitive']);
const ALLOWED_OPS = new Set(['union', 'subtract', 'intersect']);
const ALLOWED_PLANES = new Set(['XY', 'XZ', 'YZ']);
const ALLOWED_RIBBON_PROFILES = new Set(['pill', 'beveled', 'round', 'flat', 'rectangular', 'circular']);
const ALLOWED_OPEN_FACES = new Set(['none', 'top', 'bottom', 'front', 'back', 'left', 'right']);

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeVec3(v, fallback) {
  if (Array.isArray(v) && v.length === 3 && v.every(isNum)) {
    return [v[0], v[1], v[2]];
  }
  if (v && typeof v === 'object' && isNum(v.x) && isNum(v.y) && isNum(v.z)) {
    return [v.x, v.y, v.z];
  }
  return [...fallback];
}

function normalizePoint2D(p) {
  if (Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1])) {
    return { x: p[0], y: p[1] };
  }
  if (p && typeof p === 'object' && isNum(p.x) && isNum(p.y)) {
    return { x: p.x, y: p.y };
  }
  return null;
}

function normalizePoint3D(p) {
  if (Array.isArray(p) && p.length >= 3 && isNum(p[0]) && isNum(p[1]) && isNum(p[2])) {
    return [p[0], p[1], p[2]];
  }
  if (p && typeof p === 'object' && isNum(p.x) && isNum(p.y) && isNum(p.z)) {
    return [p.x, p.y, p.z];
  }
  return null;
}

function normalizeBend(bend, errors, ctx) {
  if (!bend) return null;
  if (typeof bend !== 'object') {
    errors.push(`${ctx}.bend must be an object.`);
    return null;
  }
  const axis = bend.axis === 'x' ? 'x' : 'y';
  const angleDeg = Number(bend.angleDeg ?? 0);
  if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) > 60) {
    errors.push(`${ctx}.bend.angleDeg must be finite and within [-60, 60].`);
    return null;
  }
  return { axis, angleDeg };
}

function normalizeHollow(hollow, errors, ctx) {
  if (!hollow) return null;
  if (typeof hollow !== 'object') {
    errors.push(`${ctx}.hollow must be an object.`);
    return null;
  }
  const wallMm = Number(hollow.wallMm ?? hollow.wallThicknessMm ?? 2.0);
  const openFace = hollow.openFace ?? 'top';
  if (!Number.isFinite(wallMm) || wallMm < 0.3 || wallMm > 50) {
    errors.push(`${ctx}.hollow.wallMm must be between 0.3 and 50 mm.`);
    return null;
  }
  if (!ALLOWED_OPEN_FACES.has(openFace)) {
    errors.push(`${ctx}.hollow.openFace "${openFace}" is invalid.`);
    return null;
  }
  return { wallThicknessMm: wallMm, openFace };
}

function normalizeTransform(part) {
  const tr = part.transform && typeof part.transform === 'object' ? part.transform : {};
  return {
    position: normalizeVec3(tr.position ?? part.position, [0, 0, 0]),
    rotationDeg: normalizeVec3(tr.rotationDeg ?? part.rotationDeg, [0, 0, 0]),
    scale: normalizeVec3(tr.scale ?? part.scale, [1, 1, 1]),
  };
}

/**
 * Generates clean 2D CCW contour points from a Recipe v2 shape specification or raw points2D.
 */
export function buildContour2DFromSpec(spec, errors, ctx) {
  if (!spec || typeof spec !== 'object') {
    errors.push(`${ctx}: contour specification must be an object.`);
    return null;
  }

  if (Array.isArray(spec.points2D)) {
    if (spec.points2D.length < 3 || spec.points2D.length > MAX_POINTS) {
      errors.push(`${ctx}.points2D must have 3..${MAX_POINTS} points.`);
      return null;
    }
    const pts = spec.points2D.map(normalizePoint2D);
    if (pts.some((p) => !p)) {
      errors.push(`${ctx}.points2D contains invalid coordinates.`);
      return null;
    }
    return pts;
  }

  const shape = spec.shape && typeof spec.shape === 'object' ? spec.shape : spec;
  const kind = shape.kind || shape.type;
  const cx = clampNum(shape.cx ?? 0, -2000, 2000, 0);
  const cy = clampNum(shape.cy ?? 0, -2000, 2000, 0);

  if (kind === 'circle') {
    const r = clampNum(shape.radius ?? (shape.diameter ? shape.diameter * 0.5 : 15), 0.3, 1000, NaN);
    const segs = Math.round(clampNum(shape.segments ?? 36, 12, 96, 36));
    if (!Number.isFinite(r)) {
      errors.push(`${ctx}: circle requires finite radius.`);
      return null;
    }
    const pts = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return pts;
  }

  if (kind === 'oval' || kind === 'ellipse') {
    const rx = clampNum(shape.rx ?? (shape.width ? shape.width * 0.5 : 20), 0.3, 1000, NaN);
    const ry = clampNum(shape.ry ?? (shape.height ? shape.height * 0.5 : 14), 0.3, 1000, NaN);
    const segs = Math.round(clampNum(shape.segments ?? 40, 12, 96, 40));
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) {
      errors.push(`${ctx}: oval requires finite rx/ry or width/height.`);
      return null;
    }
    const pts = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
    return pts;
  }

  if (kind === 'rect' || kind === 'roundedRect') {
    const w = clampNum(shape.width ?? 30, 0.5, 2000, NaN);
    const h = clampNum(shape.height ?? 20, 0.5, 2000, NaN);
    if (!Number.isFinite(w) || !Number.isFinite(h)) {
      errors.push(`${ctx}: ${kind} requires finite width and height.`);
      return null;
    }
    const hw = w * 0.5;
    const hh = h * 0.5;
    const rawCr = kind === 'rect' ? 0 : Number(shape.cornerRadius ?? Math.min(w, h) * 0.2);
    const cr = Number.isFinite(rawCr) ? Math.max(0, Math.min(rawCr, Math.min(hw, hh) * 0.92)) : 0;
    if (cr < 0.1) {
      return [
        { x: cx - hw, y: cy - hh },
        { x: cx + hw, y: cy - hh },
        { x: cx + hw, y: cy + hh },
        { x: cx - hw, y: cy + hh },
      ];
    }
    const arcSegs = Math.round(clampNum(shape.arcSegments ?? 6, 3, 16, 6));
    const corners = [
      { x: cx + hw - cr, y: cy - hh + cr, a0: -Math.PI * 0.5, a1: 0 },
      { x: cx + hw - cr, y: cy + hh - cr, a0: 0, a1: Math.PI * 0.5 },
      { x: cx - hw + cr, y: cy + hh - cr, a0: Math.PI * 0.5, a1: Math.PI },
      { x: cx - hw + cr, y: cy - hh + cr, a0: Math.PI, a1: Math.PI * 1.5 },
    ];
    const pts = [];
    for (const c of corners) {
      for (let i = 0; i <= arcSegs; i++) {
        const a = c.a0 + ((c.a1 - c.a0) * i) / arcSegs;
        const px = c.x + Math.cos(a) * cr;
        const py = c.y + Math.sin(a) * cr;
        if (pts.length === 0 || Math.hypot(px - pts[pts.length - 1].x, py - pts[pts.length - 1].y) > 1e-3) {
          pts.push({ x: px, y: py });
        }
      }
    }
    return pts;
  }

  errors.push(`${ctx}: unsupported contour kind "${kind || 'missing'}".`);
  return null;
}

/**
 * Returns true if `payload` uses Parametric CAD Recipe DSL v2.
 */
export function isRecipeV2(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (payload.version === 2) return true;
  if (Array.isArray(payload.operations)) return true;
  if (Array.isArray(payload.parts)) {
    return payload.parts.some(
      (p) => p && (p.type === 'ribbon' || p.type === 'primitive' || Array.isArray(p.holes) || p.bend || p.mirrorX || p.hollow)
    );
  }
  return false;
}

/**
 * Validates and normalizes a Parametric CAD Recipe DSL v2 payload.
 * Returns `{ ok: true, normalized }` or `{ ok: false, errors }`.
 */
export function validateRecipeV2(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['Recipe payload must be a JSON object.'] };
  }

  const rawParts = Array.isArray(payload.parts) ? payload.parts : [];
  const rawOps = Array.isArray(payload.operations) ? payload.operations : [];

  if (rawParts.length === 0) {
    return { ok: false, errors: ['Recipe v2 must contain at least one item in "parts".'] };
  }
  if (rawParts.length > MAX_PARTS) {
    return { ok: false, errors: [`Recipe exceeds maximum ${MAX_PARTS} parts.`] };
  }
  if (rawOps.length > MAX_OPS) {
    return { ok: false, errors: [`Recipe exceeds maximum ${MAX_OPS} operations.`] };
  }

  const parts = [];
  const partIds = new Set();

  rawParts.forEach((p, idx) => {
    const ctx = `parts[${idx}]`;
    if (!p || typeof p !== 'object') {
      errors.push(`${ctx} must be an object.`);
      return;
    }
    const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `part_${idx + 1}`;
    if (partIds.has(id)) {
      errors.push(`Duplicate part id "${id}".`);
      return;
    }
    if (!ALLOWED_V2_TYPES.has(p.type)) {
      errors.push(`${ctx}.type "${p.type}" is not supported in Recipe v2. Allowed: extrude, ribbon, loft, primitive.`);
      return;
    }

    const transform = normalizeTransform(p);
    const bend = normalizeBend(p.bend, errors, ctx);
    const hollow = normalizeHollow(p.hollow ?? p.shell, errors, ctx);
    const mirrorX = Boolean(p.mirrorX ?? p.mirror?.x);
    const mirrorMerge = Boolean(p.mirrorMerge ?? p.mirror?.merge);
    const layFlat = Boolean(p.layFlat);

    const rec = {
      id,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : id,
      type: p.type,
      transform,
      bend,
      hollow,
      mirrorX,
      mirrorMerge,
      layFlat,
    };

    if (p.type === 'extrude') {
      const planeName = typeof p.plane === 'string' && ALLOWED_PLANES.has(p.plane.toUpperCase())
        ? p.plane.toUpperCase()
        : 'XZ';
      const depthOffset = clampNum(p.depthOffset ?? 0, -1000, 1000, 0);
      const height = clampNum(p.height ?? 10, -500, 500, NaN);
      const bevel = clampNum(p.bevel ?? 0, 0, 20, 0);
      if (!Number.isFinite(height) || Math.abs(height) < 0.1) {
        errors.push(`${ctx}.height must be a finite non-zero number.`);
        return;
      }
      const contour = buildContour2DFromSpec(p, errors, ctx);
      if (!contour) return;

      const holes = [];
      if (Array.isArray(p.holes)) {
        p.holes.forEach((hSpec, hIdx) => {
          const hPts = buildContour2DFromSpec(hSpec, errors, `${ctx}.holes[${hIdx}]`);
          if (hPts) holes.push(hPts);
        });
      }
      rec.extrude = { planeName, depthOffset, height, bevel, contour, holes };
    } else if (p.type === 'ribbon') {
      const rawPts = Array.isArray(p.points3D) ? p.points3D : [];
      if (rawPts.length < 2 || rawPts.length > MAX_POINTS) {
        errors.push(`${ctx}.points3D must contain 2..${MAX_POINTS} 3D points.`);
        return;
      }
      const points3D = rawPts.map(normalizePoint3D);
      if (points3D.some((pt) => !pt)) {
        errors.push(`${ctx}.points3D contains invalid coordinates.`);
        return;
      }
      const profile = ALLOWED_RIBBON_PROFILES.has(p.profile) ? p.profile : 'pill';
      const width = clampNum(p.width ?? 4, 0.6, 120, 4);
      const thickness = clampNum(p.thickness ?? 4, 0.6, 120, 4);
      const startScale = clampNum(p.startScale ?? 1.0, 0.3, 2.0, 1.0);
      const midScale = clampNum(p.midScale ?? 1.0, 0.3, 2.0, 1.0);
      const endScale = clampNum(p.endScale ?? 1.0, 0.3, 2.0, 1.0);
      const embedStart = p.embedStart === true ? 1.5 : clampNum(p.embedStart ?? 0, 0, 20, 0);
      const embedEnd = p.embedEnd === true ? 1.5 : clampNum(p.embedEnd ?? 0, 0, 20, 0);
      let planeNormal = null;
      if (typeof p.planeNormal === 'string') {
        const up = p.planeNormal.toUpperCase();
        planeNormal = up === 'X' ? [1, 0, 0] : up === 'Y' ? [0, 1, 0] : [0, 0, 1];
      } else if (p.planeNormal) {
        planeNormal = normalizeVec3(p.planeNormal, [0, 1, 0]);
      }
      rec.ribbon = {
        points3D,
        profile,
        width,
        thickness,
        startScale,
        midScale,
        endScale,
        closed: Boolean(p.closed),
        embedStart,
        embedEnd,
        planeNormal,
      };
    } else if (p.type === 'loft') {
      const rawSections = Array.isArray(p.sections) ? p.sections : Array.isArray(p.profiles) ? p.profiles : [];
      if (rawSections.length < 2 || rawSections.length > 32) {
        errors.push(`${ctx}.sections must contain 2..32 closed sections.`);
        return;
      }
      const sections = [];
      rawSections.forEach((sec, sIdx) => {
        const contour = buildContour2DFromSpec(sec, errors, `${ctx}.sections[${sIdx}]`);
        if (!contour) return;
        const planeName = typeof sec.plane === 'string' && ALLOWED_PLANES.has(sec.plane.toUpperCase())
          ? sec.plane.toUpperCase()
          : 'XZ';
        const depthOffset = clampNum(sec.depthOffset ?? sec.offset ?? 0, -1000, 1000, 0);
        sections.push({ contour, planeName, depthOffset });
      });
      rec.loft = { sections, samples: Math.round(clampNum(p.samples ?? 40, 12, 96, 40)) };
    } else if (p.type === 'primitive') {
      const shape = p.shape || 'box';
      if (!['box', 'roundedBox', 'cylinder', 'sphere', 'cone'].includes(shape)) {
        errors.push(`${ctx}.shape "${shape}" is invalid.`);
        return;
      }
      rec.primitive = {
        shape,
        width: clampNum(p.width ?? 20, 0.5, 2000, 20),
        depth: clampNum(p.depth ?? 20, 0.5, 2000, 20),
        height: clampNum(p.height ?? 20, 0.5, 2000, 20),
        radius: clampNum(p.radius ?? 10, 0.5, 1000, 10),
        radiusBottom: p.radiusBottom !== undefined ? clampNum(p.radiusBottom, 0.5, 1000, 10) : undefined,
        radiusTop: p.radiusTop !== undefined ? clampNum(p.radiusTop, 0.5, 1000, 10) : undefined,
        cornerRadius: clampNum(p.cornerRadius ?? 3, 0, 200, 3),
        segments: Math.round(clampNum(p.segments ?? 32, 12, 96, 32)),
      };
    }

    partIds.add(id);
    parts.push(rec);
  });

  const operations = [];
  const availableIds = new Set(partIds);

  rawOps.forEach((op, idx) => {
    const ctx = `operations[${idx}]`;
    if (!op || typeof op !== 'object') {
      errors.push(`${ctx} must be an object.`);
      return;
    }
    const kind = op.op || op.operation;
    if (!ALLOWED_OPS.has(kind)) {
      errors.push(`${ctx}.op must be union, subtract, or intersect.`);
      return;
    }
    const tools = Array.isArray(op.tools) ? op.tools : (op.tool ? [op.tool] : []);
    if (typeof op.target !== 'string' || !availableIds.has(op.target)) {
      errors.push(`${ctx}.target "${op.target}" does not match a known part/operation id.`);
      return;
    }
    if (tools.length === 0 || tools.some((t) => typeof t !== 'string' || !availableIds.has(t) || t === op.target)) {
      errors.push(`${ctx}.tool(s) must reference valid distinct part/operation ids.`);
      return;
    }
    const id = typeof op.id === 'string' && op.id.trim() ? op.id.trim() : `op_${idx + 1}`;
    availableIds.add(id);
    operations.push({
      id,
      name: typeof op.name === 'string' && op.name.trim() ? op.name.trim() : id,
      op: kind,
      target: op.target,
      tools,
      clearanceMm: clampNum(op.clearanceMm ?? 0, 0, 10, 0),
      bend: normalizeBend(op.bend, errors, ctx),
      hollow: normalizeHollow(op.hollow ?? op.shell, errors, ctx),
      mirrorX: Boolean(op.mirrorX),
      mirrorMerge: Boolean(op.mirrorMerge),
      layFlat: Boolean(op.layFlat),
    });
  });

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    normalized: {
      version: 2,
      name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : 'Parametric Recipe',
      mode: payload.mode === 'append' ? 'append' : 'replace',
      ghostSketches: Boolean(payload.ghostSketches),
      parts,
      operations,
    },
  };
}
