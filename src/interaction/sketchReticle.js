import * as THREE from 'three';

/**
 * 3D hover target reticle on the active workplane with a dashed vertical height drop line
 * down to Y=0 when hovering above or below the floor plane.
 */
export class SketchReticle {
  constructor(scene, camera, canvas, labelEl) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;
    this.labelEl = labelEl;

    this.group = new THREE.Group();
    this.group.name = 'SketchReticle';
    this.group.visible = false;

    // Reticle ring + center dot aligned to active workplane
    const ringGeo = new THREE.RingGeometry(2.2, 3.0, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    this.ringMesh = new THREE.Mesh(ringGeo, ringMat);
    this.ringMesh.renderOrder = 990;

    const dotGeo = new THREE.CircleGeometry(0.75, 16);
    dotGeo.rotateX(-Math.PI / 2);
    const dotMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.dotMesh = new THREE.Mesh(dotGeo, dotMat);
    this.dotMesh.renderOrder = 991;

    this.reticleNode = new THREE.Group();
    this.reticleNode.add(this.ringMesh, this.dotMesh);
    this.group.add(this.reticleNode);

    // Dashed vertical drop line to Y = 0
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0),
    ]);
    const lineMat = new THREE.LineDashedMaterial({
      color: 0x94a3b8,
      dashSize: 2.5,
      gapSize: 2.0,
      transparent: true,
      opacity: 0.78,
      depthTest: false,
    });
    this.dropLine = new THREE.Line(lineGeo, lineMat);
    this.dropLine.renderOrder = 988;
    this.dropLine.visible = false;
    this.group.add(this.dropLine);

    // Floor shadow dot at (x, 0, z)
    const shadowGeo = new THREE.CircleGeometry(1.4, 16);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.floorDot = new THREE.Mesh(shadowGeo, shadowMat);
    this.floorDot.renderOrder = 989;
    this.floorDot.visible = false;
    this.group.add(this.floorDot);

    this.scene.add(this.group);

    this.midWorld = new THREE.Vector3();
    this.projected = new THREE.Vector3();
    this.hasHeightLabel = false;
  }

  update(worldPoint, planeNormal, options = {}) {
    if (!worldPoint) {
      this.hide();
      return;
    }

    const showRing = options.showRing !== false;
    const anchorKind = options.anchorKind || 'plane';
    const ringColor = anchorKind === 'corner'
      ? 0x22c55e
      : anchorKind === 'edge' || anchorKind === 'curve'
        ? 0x22d3ee
        : anchorKind === 'surface'
          ? 0x60a5fa
          : 0x38bdf8;
    this.ringMesh.material.color.setHex(ringColor);
    this.group.visible = true;
    this.reticleNode.visible = showRing;
    this.reticleNode.position.copy(worldPoint);
    if (planeNormal) {
      this.reticleNode.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        planeNormal.clone().normalize()
      );
    }

    // Show vertical drop line & Y-height label when off the Y=0 floor
    if (Math.abs(worldPoint.y) > 0.5) {
      const attr = this.dropLine.geometry.getAttribute('position');
      attr.setXYZ(0, worldPoint.x, worldPoint.y, worldPoint.z);
      attr.setXYZ(1, worldPoint.x, 0, worldPoint.z);
      attr.needsUpdate = true;
      this.dropLine.computeLineDistances();
      this.dropLine.visible = true;

      this.floorDot.position.set(worldPoint.x, 0.05, worldPoint.z);
      this.floorDot.visible = true;

      this.midWorld.set(worldPoint.x, worldPoint.y * 0.5, worldPoint.z);
      this.hasHeightLabel = true;
      if (this.labelEl) {
        this.labelEl.textContent = `Y: ${worldPoint.y.toFixed(1)} mm`;
        this.labelEl.hidden = false;
      }
      this.updateLabelPosition();
    } else {
      this.dropLine.visible = false;
      this.floorDot.visible = false;
      this.hasHeightLabel = false;
      if (this.labelEl) this.labelEl.hidden = true;
    }
  }

  updateLabelPosition() {
    if (!this.labelEl || this.labelEl.hidden || !this.hasHeightLabel) return;
    this.projected.copy(this.midWorld).project(this.camera);
    if (this.projected.z > 1) {
      this.labelEl.style.opacity = '0';
      return;
    }
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    const x = (this.projected.x * 0.5 + 0.5) * w + 14;
    const y = (-this.projected.y * 0.5 + 0.5) * h;
    this.labelEl.style.opacity = '1';
    this.labelEl.style.transform = `translate(${x}px, -50%) translateY(${y}px)`;
  }

  hide() {
    this.group.visible = false;
    this.dropLine.visible = false;
    this.floorDot.visible = false;
    this.hasHeightLabel = false;
    if (this.labelEl) this.labelEl.hidden = true;
  }

  dispose() {
    this.ringMesh.geometry?.dispose();
    this.ringMesh.material?.dispose();
    this.dotMesh.geometry?.dispose();
    this.dotMesh.material?.dispose();
    this.dropLine.geometry?.dispose();
    this.dropLine.material?.dispose();
    this.floorDot.geometry?.dispose();
    this.floorDot.material?.dispose();
    this.scene.remove(this.group);
  }
}
