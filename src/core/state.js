import * as THREE from 'three';

const MAX_HISTORY = 30;
let idCounter = 1;

export function nextId(prefix = 'obj') {
  return `${prefix}_${idCounter++}`;
}

/**
 * Pure selection helper supporting desktop Shift-click and tablet Multi-Select toggle.
 */
export function applySelectionClick(currentIds = [], targetId, { additive = false, multiSelect = false } = {}) {
  if (!targetId) return [];
  if (additive || multiSelect) {
    const idx = currentIds.indexOf(targetId);
    if (idx >= 0) {
      return currentIds.filter((id) => id !== targetId);
    }
    return [...currentIds, targetId];
  }
  return [targetId];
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

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(arr) {
  return Array.isArray(arr) && arr.length === 3 && arr.every(isFiniteNum);
}

export function normalizePoint2D(p) {
  if (Array.isArray(p) && p.length >= 2 && isFiniteNum(p[0]) && isFiniteNum(p[1])) {
    return { x: p[0], y: p[1] };
  }
  if (p && typeof p === 'object' && isFiniteNum(p.x) && isFiniteNum(p.y)) {
    return { x: p.x, y: p.y };
  }
  return null;
}

export function normalizePoint3D(p) {
  if (Array.isArray(p) && p.length >= 3 && isFiniteNum(p[0]) && isFiniteNum(p[1]) && isFiniteNum(p[2])) {
    return { x: p[0], y: p[1], z: p[2] };
  }
  if (p && typeof p === 'object' && isFiniteNum(p.x) && isFiniteNum(p.y) && isFiniteNum(p.z)) {
    return { x: p.x, y: p.y, z: p.z };
  }
  return null;
}

export function deserializePlane(data) {
  if (!data || !isFiniteVec3(data.origin) || !isFiniteVec3(data.uAxis) || !isFiniteVec3(data.vAxis) || !isFiniteVec3(data.normal)) {
    return {
      origin: new THREE.Vector3(0, 0, 0),
      uAxis: new THREE.Vector3(1, 0, 0),
      vAxis: new THREE.Vector3(0, 0, -1),
      normal: new THREE.Vector3(0, 1, 0),
      label: 'XZ',
    };
  }
  const origin = new THREE.Vector3(...data.origin);
  const uAxis = new THREE.Vector3(...data.uAxis);
  const vAxis = new THREE.Vector3(...data.vAxis);
  const normal = new THREE.Vector3(...data.normal);
  if (uAxis.lengthSq() < 1e-8 || vAxis.lengthSq() < 1e-8 || normal.lengthSq() < 1e-8) {
    return {
      origin: new THREE.Vector3(0, 0, 0),
      uAxis: new THREE.Vector3(1, 0, 0),
      vAxis: new THREE.Vector3(0, 0, -1),
      normal: new THREE.Vector3(0, 1, 0),
      label: 'XZ',
    };
  }
  return {
    origin,
    uAxis: uAxis.normalize(),
    vAxis: vAxis.normalize(),
    normal: normal.normalize(),
    label: typeof data.label === 'string' ? data.label : 'Custom',
  };
}

// Structural-sharing cache for immutable binary geometry snapshots (keyed by BufferGeometry + attribute versions)
const geomBinarySnapshotCache = new WeakMap();

export function serializeGeometry(geo) {
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  return {
    position: pos ? Array.from(pos.array, (v) => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0)) : [],
    index: idx ? Array.from(idx.array) : null,
  };
}

/**
 * Copy-on-write immutable binary geometry snapshot (Float32Array + Uint32Array/Uint16Array).
 * Reuses the exact same TypedArray references across Undo/Redo steps and IndexedDB autosaves
 * whenever the underlying BufferGeometry attributes have not changed (`version` check).
 */
export function serializeGeometryBinary(geo) {
  const pos = geo?.getAttribute?.('position');
  const idx = geo?.getIndex?.() || null;
  if (!pos || !pos.array) {
    return { position: new Float32Array(0), index: null };
  }
  const posVersion = pos.version ?? 0;
  const idxVersion = idx ? (idx.version ?? 0) : -1;
  const cached = geomBinarySnapshotCache.get(geo);
  if (
    cached &&
    cached.posAttr === pos &&
    cached.idxAttr === idx &&
    cached.posVersion === posVersion &&
    cached.idxVersion === idxVersion
  ) {
    return cached.snapshot;
  }

  const src = pos.array;
  const posCopy = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    posCopy[i] = Number.isFinite(src[i]) ? src[i] : 0;
  }
  const idxCopy = idx && idx.array ? idx.array.slice() : null;
  const snapshot = Object.freeze({ position: posCopy, index: idxCopy });
  geomBinarySnapshotCache.set(geo, { posAttr: pos, idxAttr: idx, posVersion, idxVersion, snapshot });
  return snapshot;
}

const MAX_DESERIALIZE_FLOATS = 250000 * 9;
const MAX_DESERIALIZE_INDICES = 250000 * 3;

export function deserializeGeometry(data) {
  const rawPos = data?.position;
  const isPosArray = Array.isArray(rawPos);
  const isPosTyped = rawPos instanceof Float32Array || (ArrayBuffer.isView(rawPos) && !(rawPos instanceof DataView));
  if (!data || (!isPosArray && !isPosTyped) || rawPos.length < 9 || rawPos.length % 3 !== 0 || rawPos.length > MAX_DESERIALIZE_FLOATS) {
    return null;
  }

  // Copy-on-write: ALWAYS allocate a fresh Float32Array so in-place mutations on the active
  // scene geometry can never corrupt shared Undo/Redo history buffers.
  const posCopy = new Float32Array(rawPos.length);
  for (let i = 0; i < rawPos.length; i++) {
    const v = rawPos[i];
    if (!isFiniteNum(v)) return null;
    posCopy[i] = v;
  }

  const vertCount = posCopy.length / 3;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(posCopy, 3));

  const rawIdx = data.index;
  const isIdxArray = Array.isArray(rawIdx);
  const isIdxTyped = ArrayBuffer.isView(rawIdx) && !(rawIdx instanceof DataView);
  if ((isIdxArray || isIdxTyped) && rawIdx.length > 0) {
    if (rawIdx.length % 3 !== 0 || rawIdx.length > MAX_DESERIALIZE_INDICES) {
      geo.dispose();
      return null;
    }
    const idxCopy = vertCount > 65535 ? new Uint32Array(rawIdx.length) : new Uint16Array(rawIdx.length);
    for (let i = 0; i < rawIdx.length; i++) {
      const vi = rawIdx[i];
      if (!Number.isInteger(vi) || vi < 0 || vi >= vertCount) {
        geo.dispose();
        return null;
      }
      idxCopy[i] = vi;
    }
    geo.setIndex(new THREE.BufferAttribute(idxCopy, 1));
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

/**
 * Validates a saved/autosaved snapshot item by item so corrupted entries are skipped
 * instead of crashing the application boot loop.
 */
export function sanitizeSnapshot(snap) {
  if (!snap || typeof snap !== 'object') {
    return { valid: false, sketches: [], solids: [], skippedCount: 0 };
  }

  const rawSketches = Array.isArray(snap.sketches) ? snap.sketches : [];
  const rawSolids = Array.isArray(snap.solids) ? snap.solids : [];
  const sketches = [];
  const solids = [];
  let skippedCount = 0;

  for (const sk of rawSketches) {
    try {
      if (!sk || typeof sk !== 'object' || typeof sk.id !== 'string' || !sk.id) {
        skippedCount++;
        continue;
      }
      const is3D = Boolean(sk.is3DPolyline);
      const plane = deserializePlane(sk.plane);
      if (is3D) {
        const pts3 = Array.isArray(sk.points3D) ? sk.points3D.map(normalizePoint3D).filter(Boolean) : [];
        if (pts3.length < 2) {
          skippedCount++;
          continue;
        }
        sketches.push({
          ...sk,
          params: sk.params && typeof sk.params === 'object' ? structuredClone(sk.params) : {},
          is3DPolyline: true,
          points3D: pts3,
          plane,
          rawPoints: [],
          cleanPoints: [],
          points: [],
          visible: sk.visible !== false,
        });
      } else {
        const rawPoints = Array.isArray(sk.rawPoints) ? sk.rawPoints.map(normalizePoint2D).filter(Boolean) : [];
        const cleanPoints = Array.isArray(sk.cleanPoints) ? sk.cleanPoints.map(normalizePoint2D).filter(Boolean) : [];
        const points = Array.isArray(sk.points) ? sk.points.map(normalizePoint2D).filter(Boolean) : [];
        const activePts = points.length >= 2 ? points : cleanPoints.length >= 2 ? cleanPoints : rawPoints;
        if (activePts.length < 2) {
          skippedCount++;
          continue;
        }
        sketches.push({
          ...sk,
          params: sk.params && typeof sk.params === 'object' ? structuredClone(sk.params) : {},
          is3DPolyline: false,
          plane,
          rawPoints: rawPoints.length >= 2 ? rawPoints : activePts,
          cleanPoints: cleanPoints.length >= 2 ? cleanPoints : activePts,
          points: points.length >= 2 ? points : activePts,
          visible: sk.visible !== false,
        });
      }
    } catch {
      skippedCount++;
    }
  }

  for (const so of rawSolids) {
    try {
      if (!so || typeof so !== 'object' || typeof so.id !== 'string' || !so.id) {
        skippedCount++;
        continue;
      }
      const geometry = deserializeGeometry(so.geometry);
      if (!geometry) {
        skippedCount++;
        continue;
      }
      const pos = isFiniteVec3(so.position) ? so.position : [0, 0, 0];
      const rot = isFiniteVec3(so.rotation) ? so.rotation : [0, 0, 0];
      const scl = isFiniteVec3(so.scale) && so.scale.every((v) => Math.abs(v) > 1e-4) ? so.scale : [1, 1, 1];
      solids.push({
        id: so.id,
        name: typeof so.name === 'string' && so.name ? so.name : so.id,
        visible: so.visible !== false,
        kind: typeof so.kind === 'string' ? so.kind : 'solid',
        meta: so.meta && typeof so.meta === 'object' ? structuredClone(so.meta) : {},
        position: pos,
        rotation: rot,
        scale: scl,
        geometry,
      });
    } catch {
      skippedCount++;
    }
  }

  const camera = snap.camera && isFiniteVec3(snap.camera.position) && isFiniteVec3(snap.camera.target)
    ? { position: snap.camera.position, target: snap.camera.target }
    : null;

  const workplane = snap.workplane && typeof snap.workplane === 'object'
    ? {
        mode: ['XZ', 'XY', 'YZ', 'auto'].includes(snap.workplane.mode) ? snap.workplane.mode : 'XZ',
        depthOffset: isFiniteNum(snap.workplane.depthOffset) ? snap.workplane.depthOffset : 0,
      }
    : null;

  return {
    valid: sketches.length > 0 || solids.length > 0,
    sketches,
    solids,
    skippedCount,
    selectedIds: Array.isArray(snap.selectedIds) ? snap.selectedIds : [],
    mirror: snap.mirror && typeof snap.mirror === 'object' ? snap.mirror : null,
    materialMode: ['cad', 'clay', 'wireframe', 'overhang'].includes(snap.materialMode) ? snap.materialMode : null,
    ghostSketches: snap.ghostSketches !== undefined ? Boolean(snap.ghostSketches) : undefined,
    camera,
    workplane,
    updatedAt: isFiniteNum(snap.updatedAt) ? snap.updatedAt : null,
  };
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
    this.multiSelect = false;
    this.planeMode = 'auto'; // Default smart Auto-Plane ('auto' | 'XZ' | 'XY' | 'YZ')
    this.depthOffset = 0;
    this.mirror = { x: false, y: false, z: false, merge: false };
    this.materialMode = 'cad';
    this.ghostSketches = false;
    this.snapEnabled = true;
    this.autoChain = true;
    this.penMode = 'solid'; // 'solid' | 'ribbon' | 'cut' | 'wire'
    this.drawShape = 'freehand'; // 'freehand' | 'rect' | 'circle' | 'line'
    this.organicSmooth = true;
    this.defaultSolidHeight = 6;
    this.defaultRibbonWidth = 4;
    this.defaultRibbonThickness = 4;
    this.defaultRibbonProfile = 'rectangular';
    this.history = [];
    this.historyIndex = -1;
    this.dirtyVersion = 0;
    this.lastAutosavedVersion = -1;
    this.listeners = new Set();
  }

  markDirty() {
    this.dirtyVersion++;
  }

  needsAutosave() {
    return this.dirtyVersion !== this.lastAutosavedVersion;
  }

  markAutosaved(savedVersion = this.dirtyVersion) {
    if (savedVersion > this.lastAutosavedVersion) {
      this.lastAutosavedVersion = savedVersion;
    }
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'update') {
    for (const fn of this.listeners) fn(reason, this);
  }

  exportSnapshot({ binary = false } = {}) {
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
        geometry: binary ? serializeGeometryBinary(solid.geometry) : serializeGeometry(solid.geometry),
      });
    }

    return {
      version: 1,
      schemaVersion: '2.4.1',
      app: 'Freeform 3D Sketch CAD',
      mirror: { ...this.mirror },
      materialMode: this.materialMode,
      ghostSketches: Boolean(this.ghostSketches),
      penMode: this.penMode,
      workplane: {
        mode: this.planeMode,
        depthOffset: this.depthOffset,
      },
      sketches,
      solids,
      selectedIds: [...this.selectedIds],
    };
  }

  exportProjectJSON() {
    return this.exportSnapshot({ binary: false });
  }

  exportBinarySnapshot() {
    return this.exportSnapshot({ binary: true });
  }

  pushHistory() {
    const snapshot = this.exportBinarySnapshot();
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push(snapshot);
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    } else {
      this.historyIndex++;
    }
    this.markDirty();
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
