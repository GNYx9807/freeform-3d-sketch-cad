import * as THREE from 'three';

const cache = new Map();

function createOverhangShader(selected = false) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLightDir: { value: new THREE.Vector3(0.55, 0.8, 0.45).normalize() },
      uSelected: { value: selected ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vViewPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPos = viewMatrix * worldPos;
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uLightDir;
      uniform float uSelected;
      varying vec3 vWorldNormal;
      varying vec3 vViewPos;
      void main() {
        vec3 N = normalize(vWorldNormal);
        float diff = max(dot(N, uLightDir), 0.0) * 0.7 + 0.3;
        float rim = pow(1.0 - max(dot(normalize(vViewPos), N), 0.0), 3.0) * 0.18;

        // Overhang relative to print bed (+Y up): cos(45 deg) = 0.7071
        vec3 baseColor = vec3(0.45, 0.56, 0.72);
        if (N.y < -0.7071) {
          baseColor = vec3(0.95, 0.20, 0.22); // Steep >45° overhang
        } else if (N.y < -0.60) {
          baseColor = vec3(0.96, 0.62, 0.12); // Caution 37°-45° overhang
        }
        if (uSelected > 0.5) {
          baseColor = mix(baseColor, vec3(0.35, 0.72, 1.0), 0.22);
        }
        gl_FragColor = vec4(baseColor * diff + vec3(rim), 1.0);
      }
    `,
  });
}

export function getSolidMaterial(mode = 'cad', selected = false) {
  const key = `${mode}_${selected ? 'sel' : 'norm'}`;
  if (cache.has(key)) return cache.get(key);

  let mat;
  if (mode === 'clay') {
    mat = new THREE.MeshStandardMaterial({
      color: selected ? 0xe5b89a : 0xcfb9a6,
      roughness: 0.92,
      metalness: 0.02,
      emissive: selected ? 0x2a1a0e : 0x000000,
    });
  } else if (mode === 'wireframe') {
    mat = new THREE.MeshBasicMaterial({
      color: selected ? 0x60a5fa : 0x94a3b8,
      wireframe: true,
    });
  } else if (mode === 'overhang') {
    mat = createOverhangShader(selected);
  } else {
    mat = new THREE.MeshStandardMaterial({
      color: selected ? 0x60a5fa : 0x647896,
      roughness: 0.36,
      metalness: 0.22,
      emissive: selected ? 0x0c2d5c : 0x000000,
    });
  }

  cache.set(key, mat);
  return mat;
}
