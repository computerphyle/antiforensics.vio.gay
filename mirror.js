
'use strict';

const DATA_MIRRORS = (Array.isArray(window.DATA_MIRRORS) ? window.DATA_MIRRORS : [])
  .filter(Boolean).map(base => String(base).replace(/\/?$/, '/'));
let mirrorPreferred = 0;
let dataManifestPromise;
async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function mirroredBytes(path, expectedHash, validate) {
  let last;
  for (let step = 0; step < DATA_MIRRORS.length; step++) {
    const at = (mirrorPreferred + step) % DATA_MIRRORS.length;
    const url = new URL(path, DATA_MIRRORS[at]).href;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url, {signal: controller.signal});
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      let bytes = new Uint8Array(await response.arrayBuffer());
      if (path.endsWith('.gz') && bytes[0] === 0x1f && bytes[1] === 0x8b) {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      }
      if (expectedHash && await sha256(bytes) !== expectedHash)
        throw new Error('content hash mismatch');
      if (validate) validate(bytes);
      mirrorPreferred = at;
      return bytes;
    } catch (error) {
      last = error;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error(`all data mirrors failed for ${path}: ${last?.message || 'unavailable'}`);
}
function dataManifest() {
  if (!DATA_MIRRORS.length) return Promise.resolve(null);
  const manifestPath = 'manifest.json?release=' + encodeURIComponent(window.DATA_MANIFEST_SHA256 || 'latest');
  if (!dataManifestPromise) dataManifestPromise = mirroredBytes(manifestPath, window.DATA_MANIFEST_SHA256,
    bytes => {
      const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
      if (manifest.format !== 1 || !manifest.index?.bin || !manifest.index?.json ||
          !manifest.manuals || !manifest.chunks || !manifest.apps || !Array.isArray(manifest.languages))
        throw new Error('invalid data manifest');
    }).then(bytes => JSON.parse(new TextDecoder().decode(bytes)));
  return dataManifestPromise;
}
