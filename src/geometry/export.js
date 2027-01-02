import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { analyzeManifold } from './manifold.js';

/**
 * Checks whether all meshes/geometries are strictly watertight (printable without repair).
 */
export function evaluateExportPrintReadiness(items) {
  let triangleCount = 0;
  let openEdges = 0;
  let nonManifoldEdges = 0;

  for (const item of items) {
    let temp = null;
    if (item instanceof THREE.Mesh) {
      item.updateWorldMatrix(true, false);
      temp = item.geometry.clone();
      temp.applyMatrix4(item.matrixWorld);
    } else if (item instanceof THREE.BufferGeometry) {
      temp = item.clone();
    }
    if (!temp) continue;
    const a = analyzeManifold(temp);
    temp.dispose();
    triangleCount += a.triangleCount;
    openEdges += a.openEdges;
    nonManifoldEdges += a.nonManifoldEdges;
  }

  return {
    printable: triangleCount > 0 && openEdges === 0 && nonManifoldEdges === 0,
    openEdges,
    nonManifoldEdges,
    triangleCount,
  };
}

/**
 * Exports one or more Three.js Meshes or BufferGeometries to a Binary STL ArrayBuffer (mm scale).
 */
export function buildBinarySTL(items) {
  const group = new THREE.Group();
  const tempMat = new THREE.MeshBasicMaterial();

  for (const item of items) {
    if (item instanceof THREE.Mesh) {
      const clone = new THREE.Mesh(item.geometry.clone(), tempMat);
      item.updateWorldMatrix(true, false);
      clone.geometry.applyMatrix4(item.matrixWorld);
      group.add(clone);
    } else if (item instanceof THREE.BufferGeometry) {
      group.add(new THREE.Mesh(item.clone(), tempMat));
    }
  }

  const exporter = new STLExporter();
  const result = exporter.parse(group, { binary: true });

  // Clean up cloned geometries
  group.traverse((child) => {
    if (child.isMesh && child.geometry) child.geometry.dispose();
  });
  tempMat.dispose();

  if (result instanceof DataView) {
    return result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength);
  }
  if (result instanceof ArrayBuffer) {
    return result;
  }
  throw new Error('Unexpected STLExporter binary output.');
}

/**
 * Exports an array of Three.js Meshes to a Binary GLB ArrayBuffer.
 */
export function exportGLB(meshes) {
  const group = new THREE.Group();
  group.name = 'Sketch3D_CAD_Export';
  const tempMaterials = [];
  for (const m of meshes) {
    // Non-recursive clone excludes helper children like edgeOutline LineSegments
    const clone = m.clone(false);
    m.updateWorldMatrix(true, false);
    clone.position.copy(m.position);
    clone.quaternion.copy(m.quaternion);
    clone.scale.copy(m.scale);
    if (clone.material && (clone.material.isShaderMaterial || clone.material.wireframe)) {
      const mat = new THREE.MeshStandardMaterial({
        color: clone.material.color ? clone.material.color.clone() : new THREE.Color(0x60a5fa),
        roughness: 0.45,
        metalness: 0.1,
      });
      tempMaterials.push(mat);
      clone.material = mat;
    }
    group.add(clone);
  }

  const cleanup = () => {
    for (const mat of tempMaterials) mat.dispose();
  };

  const exporter = new GLTFExporter();
  return new Promise((resolve, reject) => {
    exporter.parse(
      group,
      (res) => {
        cleanup();
        if (res instanceof ArrayBuffer) {
          resolve(res);
        } else {
          reject(new Error('Expected binary ArrayBuffer from GLTFExporter.'));
        }
      },
      (err) => {
        cleanup();
        reject(err);
      },
      { binary: true }
    );
  });
}

export function downloadArrayBuffer(buffer, filename, mimeType = 'application/octet-stream') {
  const blob = new Blob([buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
