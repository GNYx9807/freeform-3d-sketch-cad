import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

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
  for (const m of meshes) {
    const clone = m.clone();
    m.updateWorldMatrix(true, false);
    clone.position.copy(m.position);
    clone.quaternion.copy(m.quaternion);
    clone.scale.copy(m.scale);
    group.add(clone);
  }

  const exporter = new GLTFExporter();
  return new Promise((resolve, reject) => {
    exporter.parse(
      group,
      (res) => {
        if (res instanceof ArrayBuffer) {
          resolve(res);
        } else {
          reject(new Error('Expected binary ArrayBuffer from GLTFExporter.'));
        }
      },
      (err) => reject(err),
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
