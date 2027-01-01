import * as THREE from 'three';

const MAX_HISTORY = 30;
let idCounter = 1;

export function nextId(prefix = 'obj') {
  return `${prefix}_${idCounter++}`;
}

export function syncIdCounter(ids = []) {
  for (const id of ids) {
    const m = /_(\d+)$/.exec(id);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= idCounter) idCounter = n + 1;
    }
  }
}

export function serializePlane(plane) {
  return {
    origin: [plane.origin.x, plane.origin.y, plane.origin.z],
    uAxis: [plane.uAxis.x, plane.uAxis.y, plane.uAxis.z],
    vAxis: [plane.vAxis.x, plane.vAxis.y, plane.vAxis.z],
    normal: [plane.normal.x, plane.normal.y, plane.normal.z],
    label: plane.label || 'Custom',
  };
}

export function deserializePlane(data) {
  const origin = new THREE.Vector3(...data.origin);
  const uAxis = new THREE.Vector3(...data.uAxis).normalize();
  const vAxis = new THREE.Vector3(...data.vAxis).normalize();
  const normal = new THREE.Vector3(...data.normal).normalize();
  return { origin, uAxis, vAxis, normal, label: data.label || 'Custom' };
}

export function serializeGeometry(geo) {
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  return {
    position: pos ? Array.from(pos.array, (v) => Math.round(v * 10000) / 10000) : [],
    index: idx ? Array.from(idx.array) : null,
  };
}

export function deserializeGeometry(data) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(data.position || [], 3));
  if (data.index && data.index.length > 0) {
    geo.setIndex(data.index);
  }
  const pos = geo.getAttribute('position');
  if (pos && pos.count > 0) {
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = pos.getX(i) * 0.01;
      uvs[i * 2 + 1] = pos.getZ(i) * 0.01;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export class AppState {
  constructor() {
    this.sketches = new Map();
    this.solids = new Map();
    this.selectedIds = [];
    this.tool = 'sketch';
    this.transformMode = 'translate';
    this.pushPullOp = 'new'; // 'new' | 'union' | 'subtract'
    this.fingerDraw = false;
    this.planeMode = 'XZ'; // 'XZ' (default) | 'XY' | 'YZ' | 'auto'
    this.depthOffset = 0;
    this.mirror = { x: false, y: false, z: false, merge: false };
    this.materialMode = 'cad';
    this.ghostSketches = false;
    this.snapEnabled = true;
    this.autoChain = true;
    this.history = [];
    this.historyIndex = -1;
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'update') {
    for (const fn of this.listeners) fn(reason, this);
  }

  exportProjectJSON() {
    const sketches = [];
    for (const s of this.sketches.values()) {
      sketches.push({
        id: s.id,
        name: s.name,
        visible: s.visible,
        type: s.type,
        closed: s.closed,
        is3DPolyline: Boolean(s.is3DPolyline),
        points3D: s.points3D ? s.points3D.map((p) => ({ x: p.x, y: p.y, z: p.z })) : null,
        mode: s.mode,
        snapStrength: s.snapStrength,
        confidence: s.confidence,
        params: structuredClone(s.params),
        plane: serializePlane(s.plane),
        rawPoints: s.rawPoints.map((p) => [p.x, p.y]),
        cleanPoints: s.cleanPoints.map((p) => [p.x, p.y]),
        points: s.points.map((p) => [p.x, p.y]),
        tubeDiameter: s.tubeDiameter ?? 10,
        tubeProfile: s.tubeProfile ?? 'circular',
      });
    }

    const solids = [];
    for (const solid of this.solids.values()) {
      solids.push({
        id: solid.id,
        name: solid.name,
        visible: solid.visible,
        kind: solid.kind,
        meta: structuredClone(solid.meta || {}),
        position: [solid.position.x, solid.position.y, solid.position.z],
        rotation: [solid.rotation.x, solid.rotation.y, solid.rotation.z],
        scale: [solid.scale.x, solid.scale.y, solid.scale.z],
        geometry: serializeGeometry(solid.geometry),
      });
    }

    return {
      version: 1,
      app: 'Freeform 3D Sketch CAD',
      mirror: { ...this.mirror },
      materialMode: this.materialMode,
      ghostSketches: Boolean(this.ghostSketches),
      workplane: {
        mode: this.planeMode,
        depthOffset: this.depthOffset,
      },
      sketches,
      solids,
      selectedIds: [...this.selectedIds],
    };
  }

  pushHistory() {
    const snapshot = this.exportProjectJSON();
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push(snapshot);
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    } else {
      this.historyIndex++;
    }
  }

  canUndo() {
    return this.historyIndex > 0;
  }

  canRedo() {
    return this.historyIndex < this.history.length - 1;
  }

  undoSnapshot() {
    if (!this.canUndo()) return null;
    this.historyIndex--;
    return this.history[this.historyIndex];
  }

  redoSnapshot() {
    if (!this.canRedo()) return null;
    this.historyIndex++;
    return this.history[this.historyIndex];
  }
}
