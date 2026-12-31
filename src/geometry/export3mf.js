import * as THREE from 'three';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Zero-dependency STORE (method 0) ZIP archive writer.
 * `files` is an array of `{ name: string, data: Uint8Array | string }`.
 */
export function buildZipArchive(files) {
  const encoder = new TextEncoder();
  const entries = files.map((f) => {
    const nameBytes = encoder.encode(f.name);
    const dataBytes = typeof f.data === 'string' ? encoder.encode(f.data) : f.data;
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
      offset: 0,
    };
  });

  let localTotal = 0;
  for (const e of entries) {
    e.offset = localTotal;
    localTotal += 30 + e.nameBytes.length + e.dataBytes.length;
  }

  let cdTotal = 0;
  for (const e of entries) {
    cdTotal += 46 + e.nameBytes.length;
  }

  const totalSize = localTotal + cdTotal + 22;
  const buf = new ArrayBuffer(totalSize);
  const u8 = new Uint8Array(buf);
  const view = new DataView(buf);

  let pos = 0;
  // Local file headers + data
  for (const e of entries) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true);     // Version needed
    view.setUint16(pos + 6, 0, true);      // Flags
    view.setUint16(pos + 8, 0, true);      // Compression: STORE (0)
    view.setUint16(pos + 10, 0, true);     // Mod time
    view.setUint16(pos + 12, 0, true);     // Mod date
    view.setUint32(pos + 14, e.crc, true);
    view.setUint32(pos + 18, e.dataBytes.length, true);
    view.setUint32(pos + 22, e.dataBytes.length, true);
    view.setUint16(pos + 26, e.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);     // Extra len
    pos += 30;
    u8.set(e.nameBytes, pos);
    pos += e.nameBytes.length;
    u8.set(e.dataBytes, pos);
    pos += e.dataBytes.length;
  }

  const cdOffset = pos;
  // Central directory headers
  for (const e of entries) {
    view.setUint32(pos, 0x02014b50, true); // Central directory signature
    view.setUint16(pos + 4, 20, true);     // Version made by
    view.setUint16(pos + 6, 20, true);     // Version needed
    view.setUint16(pos + 8, 0, true);      // Flags
    view.setUint16(pos + 10, 0, true);     // Compression: STORE
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0, true);
    view.setUint32(pos + 16, e.crc, true);
    view.setUint32(pos + 20, e.dataBytes.length, true);
    view.setUint32(pos + 24, e.dataBytes.length, true);
    view.setUint16(pos + 28, e.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, e.offset, true);
    pos += 46;
    u8.set(e.nameBytes, pos);
    pos += e.nameBytes.length;
  }

  // End of central directory record
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, entries.length, true);
  view.setUint16(pos + 10, entries.length, true);
  view.setUint32(pos + 12, cdTotal, true);
  view.setUint32(pos + 16, cdOffset, true);
  view.setUint16(pos + 20, 0, true);

  return buf;
}

/**
 * Lightweight reader for STORE-compressed ZIP archives (used for unit verification).
 */
export function readZipEntries(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const u8 = new Uint8Array(arrayBuffer);
  const decoder = new TextDecoder();
  const files = new Map();

  let pos = 0;
  while (pos + 30 <= u8.length && view.getUint32(pos, true) === 0x04034b50) {
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = decoder.decode(u8.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = decoder.decode(u8.subarray(dataStart, dataStart + compSize));
    files.set(name, data);
    pos = dataStart + compSize;
  }
  return files;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmt(n) {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
}

/**
 * Exports one or more meshes/solids into a multi-part `.3mf` ArrayBuffer (mm scale, Z-up for slicers).
 * Accepts array of `THREE.Mesh` or `{ name, geometry, matrixWorld }`.
 */
export function build3MF(items) {
  const objectBlocks = [];
  const buildItems = [];

  let nextObjId = 1;
  for (const item of items) {
    const isMesh = item instanceof THREE.Mesh;
    const rawGeo = isMesh ? item.geometry : item.geometry;
    const name = (isMesh ? (item.userData?.name || item.name) : item.name) || `Solid_${nextObjId}`;
    const mat = isMesh ? (item.updateWorldMatrix(true, false), item.matrixWorld) : (item.matrixWorld || null);

    if (!rawGeo || !rawGeo.getAttribute('position')) continue;

    const geo = rawGeo.clone();
    if (mat) geo.applyMatrix4(mat);
    const pos = geo.getAttribute('position');
    const idx = geo.getIndex();

    // Convert Three.js Y-up (x, y, z) to slicer Z-up (x, -z, y) — determinant +1 preserves outward winding
    const vertsXml = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      vertsXml.push(`<vertex x="${fmt(x)}" y="${fmt(-z)}" z="${fmt(y)}"/>`);
    }

    const trisXml = [];
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    for (let i = 0; i < triCount; i++) {
      const a = idx ? idx.getX(i * 3) : i * 3;
      const b = idx ? idx.getX(i * 3 + 1) : i * 3 + 1;
      const c = idx ? idx.getX(i * 3 + 2) : i * 3 + 2;
      if (a === b || b === c || c === a) continue;
      trisXml.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    }

    const objId = nextObjId++;
    objectBlocks.push(
      `    <object id="${objId}" name="${escapeXml(name)}" type="model">\n` +
        `      <mesh>\n` +
        `        <vertices>\n          ${vertsXml.join('\n          ')}\n        </vertices>\n` +
        `        <triangles>\n          ${trisXml.join('\n          ')}\n        </triangles>\n` +
        `      </mesh>\n` +
        `    </object>`
    );
    buildItems.push(`    <item objectid="${objId}"/>`);
    geo.dispose();
  }

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
    `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n` +
    `  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n` +
    `</Types>\n`;

  const relsXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n` +
    `</Relationships>\n`;

  const modelXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n` +
    `  <metadata name="Application">Freeform 3D Sketch CAD</metadata>\n` +
    `  <resources>\n` +
    `${objectBlocks.join('\n')}\n` +
    `  </resources>\n` +
    `  <build>\n` +
    `${buildItems.join('\n')}\n` +
    `  </build>\n` +
    `</model>\n`;

  return buildZipArchive([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: '3D/3dmodel.model', data: modelXml },
  ]);
}
