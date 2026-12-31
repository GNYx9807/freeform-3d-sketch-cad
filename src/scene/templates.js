import * as THREE from 'three';
import { generatePointsFromParams, ensureCCW } from '../sketch/autoClean.js';
import { createExtrudeGeometry } from '../geometry/extrude.js';
import { createTubeGeometry } from '../geometry/tube.js';
import { createLoftGeometry } from '../geometry/loft.js';
import { performBoolean } from '../geometry/boolean.js';
import { nextId } from '../core/state.js';

function makePlane(originArr, uArr, vArr, normalArr, label) {
  return {
    origin: new THREE.Vector3(...originArr),
    uAxis: new THREE.Vector3(...uArr).normalize(),
    vAxis: new THREE.Vector3(...vArr).normalize(),
    normal: new THREE.Vector3(...normalArr).normalize(),
    label,
  };
}

function makeCircleSketch(name, yHeight, radius, cx = 0, cy = 0) {
  const params = { cx, cy, radius };
  const cleanPoints = ensureCCW(generatePointsFromParams('circle', params, 48));
  return {
    id: nextId('sk'),
    name,
    visible: true,
    type: 'circle',
    closed: true,
    mode: 'clean',
    snapStrength: 1.0,
    confidence: 0.99,
    params,
    plane: makePlane([0, yHeight, 0], [1, 0, 0], [0, 0, -1], [0, 1, 0], 'XZ'),
    rawPoints: cleanPoints.map((p) => ({ x: p.x, y: p.y })),
    cleanPoints,
    points: cleanPoints.map((p) => ({ x: p.x, y: p.y })),
    tubeDiameter: 8,
    tubeProfile: 'circular',
  };
}

function makeSolid(name, kind, geometry, meta = {}) {
  return {
    id: nextId('solid'),
    name,
    visible: true,
    kind,
    geometry,
    meta,
    position: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };
}

export function loadTemplateData(templateName) {
  const sketches = [];
  const solids = [];

  if (templateName === 'vase') {
    const s1 = makeCircleSketch('Base Profile (Ø44)', 0, 22);
    const s2 = makeCircleSketch('Belly Profile (Ø64)', 28, 32);
    const s3 = makeCircleSketch('Rim Profile (Ø38)', 64, 19);
    sketches.push(s1, s2, s3);

    const loftGeo = createLoftGeometry(
      [
        { points2D: s1.points, plane: s1.plane },
        { points2D: s2.points, plane: s2.plane },
        { points2D: s3.points, plane: s3.plane },
      ],
      { samples: 48 }
    );
    solids.push(makeSolid('Loft Vase', 'loft', loftGeo, { profiles: 3 }));
    return { sketches, solids, message: 'Loaded "Loft Vase Profiles" (3 profiles + watertight loft).' };
  }

  if (templateName === 'bracket') {
    const plateParams = { cx: 0, cy: 0, width: 70, height: 42, angleDeg: 0, cornerRadius: 5 };
    const platePts = ensureCCW(generatePointsFromParams('rectangle', plateParams, 48));
    const xzPlane = makePlane([0, 0, 0], [1, 0, 0], [0, 0, -1], [0, 1, 0], 'XZ');
    const plateGeo = createExtrudeGeometry(platePts, xzPlane, { height: 14, bevel: 0 });

    const holeParams = { cx: 0, cy: 0, radius: 10 };
    const holePts = ensureCCW(generatePointsFromParams('circle', holeParams, 36));
    const cutterPlane = makePlane([0, -2, 0], [1, 0, 0], [0, 0, -1], [0, 1, 0], 'XZ');
    const cutterGeo = createExtrudeGeometry(holePts, cutterPlane, { height: 22, bevel: 0 });

    const bracketGeo = performBoolean(plateGeo, null, cutterGeo, null, 'subtract');
    plateGeo.dispose();
    cutterGeo.dispose();

    solids.push(makeSolid('Bracket Base (Cut)', 'boolean', bracketGeo, { operation: 'subtract' }));

    // Add a ready-to-push circle sketch on top of the bracket
    const topSketch = makeCircleSketch('Top Boss Sketch', 14, 7, 22, 0);
    sketches.push(topSketch);

    return { sketches, solids, message: 'Loaded "Bracket with Cutout" (Boolean hole + surface sketch).' };
  }

  if (templateName === 'handle') {
    const archPts = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = -45 + t * 90;
      const y = 4 + Math.sin(t * Math.PI) * 34;
      archPts.push({ x, y });
    }
    const xyPlane = makePlane([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], 'XY');
    const sk = {
      id: nextId('sk'),
      name: 'Handle Curve',
      visible: true,
      type: 'freeform',
      closed: false,
      mode: 'clean',
      snapStrength: 1.0,
      confidence: 0.9,
      params: { closed: false, smoothness: 0.8 },
      plane: xyPlane,
      rawPoints: archPts.map((p) => ({ x: p.x, y: p.y })),
      cleanPoints: archPts.map((p) => ({ x: p.x, y: p.y })),
      points: archPts.map((p) => ({ x: p.x, y: p.y })),
      tubeDiameter: 11,
      tubeProfile: 'circular',
    };
    sketches.push(sk);

    const pts3D = archPts.map((p) => new THREE.Vector3(p.x, p.y, 0));
    const tubeGeo = createTubeGeometry(pts3D, { diameter: 11, profile: 'circular', closed: false, radialSegments: 24 });
    solids.push(makeSolid('3D Tube Handle', 'tube', tubeGeo, { diameter: 11, profile: 'circular' }));
    return { sketches, solids, message: 'Loaded "3D Tube Handle" (11 mm watertight swept tube).' };
  }

  return { sketches: [], solids: [], message: 'Started a blank 3D workspace.' };
}
