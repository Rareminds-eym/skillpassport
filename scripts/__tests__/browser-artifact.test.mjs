import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createArtifactVerifier } from '../lib/browser-artifact.mjs';

test('fresh artifact bytes are required for SPA documents and nested scripts/styles', () => {
  const directory = mkdtempSync(join(tmpdir(), 'browser-artifact-'));
  try {
    const html = '<script type="module" src="/assets/current.js"></script>';
    mkdirSync(join(directory, 'assets'));
    writeFileSync(join(directory, 'index.html'), html);
    writeFileSync(join(directory, 'assets/current.js'), 'console.warn("synthetic current build");');
    writeFileSync(join(directory, 'assets/current.css'), 'body{color:navy}');
    const verify = createArtifactVerifier(directory);
    verify({ pathname: '/learner/dashboard', body: Buffer.from(html), document: true });
    verify({ pathname: '/assets/current.js', body: Buffer.from('console.warn("synthetic current build");') });
    verify({ pathname: '/assets/current.css', body: Buffer.from('body{color:navy}') });
    assert.throws(() => verify({ pathname: '/', body: Buffer.from('<p>stale build</p>'), document: true }), /differs/);
    assert.throws(() => verify({ pathname: '/assets/current.js', body: Buffer.from('throw Error("altered");') }), /differs/);
    assert.throws(() => verify({ pathname: '/assets/old.js', body: Buffer.from('stale') }), /outside/);
    assert.throws(() => verify({ pathname: '/../index.html', body: Buffer.from(html) }), /outside/);
    // Changing disk after capture must not silently redefine the expected build.
    writeFileSync(join(directory, 'assets/current.js'), 'altered after capture');
    assert.throws(() => verify({ pathname: '/assets/current.js', body: Buffer.from('altered after capture') }), /differs/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('missing build output cannot produce a valid verifier', () => {
  const directory = mkdtempSync(join(tmpdir(), 'browser-artifact-empty-'));
  try { assert.throws(() => createArtifactVerifier(directory), /index.html/); }
  finally { rmSync(directory, { recursive: true, force: true }); }
});
