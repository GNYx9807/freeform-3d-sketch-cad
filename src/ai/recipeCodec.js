// Zero-dependency URL hash codec for Parametric CAD Recipes (#recipe=...).
// Uses native CompressionStream/DecompressionStream('deflate-raw') in browsers
// and built-in node:zlib in Node.js CLI / tests, with base64url JSON fallback.

export const LIVE_APP_URL = 'https://gnyx9807.github.io/freeform-3d-sketch-cad/';
export const MAX_ENCODED_HASH_CHARS = 128 * 1024; // 128 KB URL safety limit
export const MAX_DECOMPRESSED_BYTES = 1024 * 1024; // 1 MB zip-bomb cap
export const RECOMMENDED_MAX_URL_CHARS = 8192;

function uint8ToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const b64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUint8(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9\-_]+$/.test(str)) {
    throw new Error('Invalid base64url recipe payload.');
  }
  const padLen = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function readStreamWithCap(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch {}
      throw new Error('Recipe payload exceeds safe size limit.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function deflateRawBytes(inputBytes) {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(inputBytes);
      writer.close();
      return await readStreamWithCap(cs.readable, MAX_DECOMPRESSED_BYTES);
    } catch {
      // Fallback below
    }
  }
  if (typeof process !== 'undefined' && process.versions?.node) {
    const zlib = await import('node:zlib');
    return new Uint8Array(zlib.deflateRawSync(inputBytes, { level: 9 }));
  }
  return null;
}

async function inflateRawBytes(compressedBytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    return await readStreamWithCap(ds.readable, MAX_DECOMPRESSED_BYTES);
  }
  if (typeof process !== 'undefined' && process.versions?.node) {
    const zlib = await import('node:zlib');
    const buf = zlib.inflateRawSync(compressedBytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new Error('Browser does not support deflate-raw decompression.');
}

/**
 * Encodes a recipe object into a compact `#recipe=...` hash & shareable URL.
 */
export async function encodeRecipeToShareUrl(recipe, baseUrl = LIVE_APP_URL) {
  const json = JSON.stringify(recipe);
  const rawBytes = new TextEncoder().encode(json);
  if (rawBytes.byteLength > MAX_DECOMPRESSED_BYTES) {
    throw new Error('Recipe JSON is too large to encode.');
  }

  let encoded;
  const compressed = await deflateRawBytes(rawBytes);
  if (compressed && compressed.byteLength < rawBytes.byteLength) {
    encoded = `z.${uint8ToBase64Url(compressed)}`;
  } else {
    encoded = `j.${uint8ToBase64Url(rawBytes)}`;
  }

  const hash = `#recipe=${encoded}`;
  const cleanBase = String(baseUrl || LIVE_APP_URL).split('#')[0];
  const url = `${cleanBase}${hash}`;
  return {
    encoded,
    hash,
    url,
    rawBytes: rawBytes.byteLength,
    encodedLength: encoded.length,
    tooLongForUrl: url.length > RECOMMENDED_MAX_URL_CHARS,
  };
}

/**
 * Extracts and decodes a recipe object from a URL hash (`#recipe=...`) or raw payload string.
 */
export async function decodeRecipeFromHash(hashOrPayload) {
  if (typeof hashOrPayload !== 'string' || !hashOrPayload.trim()) {
    throw new Error('Empty recipe hash.');
  }
  let payload = hashOrPayload.trim();
  const idx = payload.indexOf('#recipe=');
  if (idx >= 0) {
    payload = payload.slice(idx + '#recipe='.length);
  } else if (payload.startsWith('recipe=')) {
    payload = payload.slice('recipe='.length);
  }
  // Strip any trailing hash params if present
  const amp = payload.indexOf('&');
  if (amp >= 0) payload = payload.slice(0, amp);

  if (!payload || payload.length > MAX_ENCODED_HASH_CHARS) {
    throw new Error('Recipe link payload is missing or exceeds size limit.');
  }

  let jsonBytes;
  if (payload.startsWith('z.')) {
    const comp = base64UrlToUint8(payload.slice(2));
    jsonBytes = await inflateRawBytes(comp);
  } else if (payload.startsWith('j.')) {
    jsonBytes = base64UrlToUint8(payload.slice(2));
  } else {
    // Plain base64url JSON fallback (also try deflate-raw if JSON.parse fails)
    const raw = base64UrlToUint8(payload);
    try {
      const text = new TextDecoder().decode(raw);
      return JSON.parse(text);
    } catch {
      jsonBytes = await inflateRawBytes(raw);
    }
  }

  if (jsonBytes.byteLength > MAX_DECOMPRESSED_BYTES) {
    throw new Error('Decompressed recipe exceeds safe limit.');
  }
  const text = new TextDecoder().decode(jsonBytes);
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Decoded recipe is not a valid JSON object.');
  }
  return parsed;
}
