// Standard parametric 3D design schema for serverless AI JSON paste & local MCP bridge.

export const ALLOWED_PART_TYPES = new Set([
  'box',
  'roundedBox',
  'cylinder',
  'sphere',
  'cone',
  'extrude',
  'tube',
  'loft',
]);

export const ALLOWED_BOOLEAN_OPS = new Set(['union', 'subtract']);
export const ALLOWED_OPEN_FACES = new Set(['none', 'top', 'bottom', 'front', 'back', 'left', 'right']);

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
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

function normalizeShell(shell, errors, ctx) {
  if (!shell) return null;
  if (typeof shell !== 'object') {
    errors.push(`${ctx}.shell must be an object.`);
    return null;
  }
  const wallThicknessMm = Number(shell.wallThicknessMm ?? 2.5);
  const openFace = shell.openFace ?? 'top';
  if (!isNum(wallThicknessMm) || wallThicknessMm < 0.2) {
    errors.push(`${ctx}.shell.wallThicknessMm must be >= 0.2 mm.`);
    return null;
  }
  if (!ALLOWED_OPEN_FACES.has(openFace)) {
    errors.push(`${ctx}.shell.openFace must be one of: ${Array.from(ALLOWED_OPEN_FACES).join(', ')}.`);
    return null;
  }
  return { wallThicknessMm, openFace };
}

function normalizeMirror(mirror) {
  if (!mirror || typeof mirror !== 'object') return null;
  return {
    x: Boolean(mirror.x),
    y: Boolean(mirror.y),
    z: Boolean(mirror.z),
    merge: Boolean(mirror.merge),
  };
}

/**
 * Validates and normalizes an AI-generated parametric 3D design payload.
 * Returns `{ ok: true, normalized }` or `{ ok: false, errors }`.
 */
export function validateDesignPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['Design payload must be a JSON object.'] };
  }

  const mode = payload.mode === 'replace' ? 'replace' : 'append';
  const ghostSketches = payload.ghostSketches !== false;

  const rawParts = Array.isArray(payload.parts) ? payload.parts : [];
  const rawBooleans = Array.isArray(payload.booleans) ? payload.booleans : [];

  if (rawParts.length === 0 && rawBooleans.length === 0) {
    return { ok: false, errors: ['Payload must contain at least one item in "parts".'] };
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
    if (!ALLOWED_PART_TYPES.has(p.type)) {
      errors.push(`${ctx}.type "${p.type}" is not supported. Allowed: ${Array.from(ALLOWED_PART_TYPES).join(', ')}.`);
      return;
    }
    const params = p.params && typeof p.params === 'object' ? { ...p.params } : {};
    const shell = normalizeShell(p.shell, errors, ctx);
    const mirror = normalizeMirror(p.mirror);

    partIds.add(id);
    parts.push({
      id,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : id,
      type: p.type,
      params,
      position: normalizeVec3(p.position, [0, 0, 0]),
      rotationDeg: normalizeVec3(p.rotationDeg, [0, 0, 0]),
      scale: normalizeVec3(p.scale, [1, 1, 1]),
      shell,
      mirror,
      layFlat: Boolean(p.layFlat),
    });
  });

  const booleans = [];
  const availableIds = new Set(partIds);

  rawBooleans.forEach((b, idx) => {
    const ctx = `booleans[${idx}]`;
    if (!b || typeof b !== 'object') {
      errors.push(`${ctx} must be an object.`);
      return;
    }
    const op = b.operation;
    if (!ALLOWED_BOOLEAN_OPS.has(op)) {
      errors.push(`${ctx}.operation must be "union" or "subtract".`);
      return;
    }
    if (typeof b.target !== 'string' || !availableIds.has(b.target)) {
      errors.push(`${ctx}.target "${b.target}" does not match a known part/boolean id.`);
      return;
    }
    if (typeof b.tool !== 'string' || !availableIds.has(b.tool)) {
      errors.push(`${ctx}.tool "${b.tool}" does not match a known part/boolean id.`);
      return;
    }
    if (b.target === b.tool) {
      errors.push(`${ctx}.target and .tool cannot be the same id.`);
      return;
    }
    const id = typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `bool_${idx + 1}`;
    availableIds.add(id);
    booleans.push({
      id,
      name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : id,
      operation: op,
      target: b.target,
      tool: b.tool,
      shell: normalizeShell(b.shell, errors, ctx),
      mirror: normalizeMirror(b.mirror),
      layFlat: Boolean(b.layFlat),
    });
  });

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    normalized: {
      mode,
      ghostSketches,
      parts,
      booleans,
    },
  };
}

/**
 * Generates a compact, copy-ready prompt containing the current 3D sketches & solids
 * plus the exact JSON schema required by Freeform 3D Sketch CAD.
 */
export function buildAIContextPrompt(stateSnapshot) {
  const sketches = (stateSnapshot?.sketches || []).map((sk) => {
    const pts = (sk.points || []).slice(0, 24).map((p) =>
      Array.isArray(p) ? [round1(p[0]), round1(p[1])] : [round1(p.x), round1(p.y)]
    );
    return {
      name: sk.name,
      type: sk.type,
      closed: sk.closed,
      planeLabel: sk.plane?.label || 'XZ',
      planeOriginMm: (sk.plane?.origin || [0, 0, 0]).map(round1),
      planeNormal: (sk.plane?.normal || [0, 1, 0]).map((v) => Math.round(v * 100) / 100),
      params: sk.params,
      samplePoints2D: pts,
    };
  });

  const solids = (stateSnapshot?.solids || []).map((so) => ({
    id: so.id,
    name: so.name,
    kind: so.kind,
    positionMm: (so.position || [0, 0, 0]).map(round1),
    rotationDeg: (so.rotation || [0, 0, 0]).map((r) => round1((r * 180) / Math.PI)),
  }));

  const example = {
    mode: 'append',
    ghostSketches: true,
    parts: [
      {
        id: 'body',
        name: 'Enclosure Body',
        type: 'roundedBox',
        params: { width: 60, depth: 40, height: 24, cornerRadius: 4 },
        position: [0, 0, 0],
        shell: { wallThicknessMm: 2.5, openFace: 'top' },
        layFlat: true,
      },
      {
        id: 'hole',
        name: 'Port Cutout',
        type: 'cylinder',
        params: { radius: 6, height: 30, segments: 32 },
        position: [30, 12, 0],
        rotationDeg: [0, 0, 90],
      },
    ],
    booleans: [
      {
        id: 'final_enclosure',
        name: 'Clean Enclosure',
        operation: 'subtract',
        target: 'body',
        tool: 'hole',
        layFlat: true,
      },
    ],
  };

  return [
    'Convert my rough 3D CAD sketches into clean, watertight, 3D-printable parametric JSON.',
    'Units: millimeters (Y-up, print bed is Y=0). Return ONLY a valid JSON object matching this schema:',
    '- Supported part types: box, roundedBox, cylinder, sphere, cone, extrude, tube, loft',
    '- Optional per-part or boolean modifiers: position [x,y,z], rotationDeg [rx,ry,rz], scale [sx,sy,sz], shell { wallThicknessMm, openFace: "none"|"top"|"bottom"|"front"|"back"|"left"|"right" }, mirror { x, y, z, merge }, layFlat (boolean)',
    '- Optional booleans: [{ id, name, operation: "union"|"subtract", target, tool, shell, mirror, layFlat }]',
    '',
    'Current Scene Context:',
    JSON.stringify({ sketches, solids }, null, 2),
    '',
    'Example Output JSON:',
    JSON.stringify(example, null, 2),
  ].join('\n');
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}
