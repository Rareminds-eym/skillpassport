import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Capture immutable expectations before the preview starts. URL paths are looked
// up in this map, never used to read arbitrary files from a browser response.
export function createArtifactVerifier(directory) {
  const hashes = new Map();
  function visit(relative = '') {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && (path === 'index.html' || /\.(?:m?js|css)$/.test(path))) {
        hashes.set('/' + path, digest(readFileSync(join(directory, path))));
      }
    }
  }
  visit();
  assert.ok(hashes.has('/index.html'), 'The fresh build must contain index.html');
  return ({ pathname, body, document = false }) => {
    const expected = hashes.get(document ? '/index.html' : pathname);
    assert.ok(expected, 'Browser received an asset outside the fresh build');
    assert.equal(digest(body), expected, 'Browser response differs from the fresh build');
  };
}
