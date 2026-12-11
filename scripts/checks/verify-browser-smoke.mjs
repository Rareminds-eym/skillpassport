import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import puppeteer from 'puppeteer';
import { compileEnvironment, compileFrontend } from '../lib/compile-environment.mjs';
import { createArtifactVerifier } from '../lib/browser-artifact.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

// The CLI invokes this in a sanitized child so Vite cannot consume ambient public
// credentials. The fresh output is owned by this run rather than an old dist tree.
export async function verifyBuiltBrowser(previewOrigin) {
  const target = new URL(previewOrigin);
  assert.equal(target.pathname, '/');
  assert.equal(target.protocol, 'http:');
  assert.ok(target.port, 'Pass the explicitly approved preview port');
  assert.equal(target.search + target.hash + target.username + target.password, '');
  const origin = target.origin;
  process.chdir(root);
  const directory = mkdtempSync(join(tmpdir(), 'skillpassport-browser-build-'));
  let server;
  let browser;
  try {
    await compileFrontend({ root, mode: 'development', outDir: directory });
    const verifyArtifact = createArtifactVerifier(directory);
    server = await preview({ root, mode: 'development', envDir: false, build: { outDir: directory },
      preview: { host: target.hostname, port: Number(target.port), strictPort: true, open: false } });
    browser = await puppeteer.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    const failedAssets = [];
    const validatedAssets = new Set();
    const pendingAssets = new Set();
    const blocked = new Set();
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.protocol === 'data:' || url.protocol === 'blob:') return request.continue();
      if (url.origin !== origin) {
        blocked.add(url.origin);
        return request.abort('blockedbyclient');
      }
      if (url.pathname.startsWith('/api/')) {
        return request.respond({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Not authenticated' }) });
      }
      return request.continue();
    });
    page.on('pageerror', error => errors.push(error.message));
    // Prove the error detector is live before trusting an empty error list.
    const control = new Promise(resolve => page.once('pageerror', resolve));
    await page.evaluate(() => setTimeout(() => { throw new Error('synthetic browser error control'); }, 0));
    await control;
    assert.equal(errors.length, 1);
    assert.match(errors[0], /synthetic browser error control$/);
    errors.length = 0;
    page.on('requestfailed', request => {
      const url = new URL(request.url());
      if (url.origin === origin && ['script', 'stylesheet'].includes(request.resourceType())) failedAssets.push(`${request.failure()?.errorText}: ${url.pathname}`);
    });
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.origin !== origin) return;
      const type = response.request().resourceType();
      if (!['script', 'stylesheet'].includes(type)) return;
      // A 304 reuses a previously validated browser cache entry and need not
      // repeat Content-Type. It is not a new script response body.
      if (response.status() === 304 && validatedAssets.has(response.url())) return;
      const mime = response.headers()['content-type'] ?? '';
      if (response.status() >= 400 || !(type === 'script' ? /javascript/.test(mime) : /text\/css/.test(mime))) failedAssets.push(`${response.status()} ${type} ${mime}: ${url.pathname}`);
      else {
        const validation = response.buffer().then(body => {
          verifyArtifact({ pathname: url.pathname, body });
          validatedAssets.add(response.url());
        }).catch(() => failedAssets.push(`Artifact mismatch: ${url.pathname}`));
        pendingAssets.add(validation);
        validation.finally(() => pendingAssets.delete(validation));
      }
    });
    const observations = [];
    // Match the existing route contract: learners redirect to login; the other
    // subscription-protected portals send guests to the public homepage.
    const routes = [
      ['/', '/'], ['/login', '/login'], ['/learner/dashboard', '/login'],
      ['/educator/dashboard', '/'], ['/recruitment/overview', '/'],
      ['/college-admin/dashboard', '/'], ['/school-admin/dashboard', '/'], ['/university-admin/dashboard', '/'],
    ];
    for (const [path, expectedPath] of routes) {
      const response = await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle0', timeout: 30000 });
      assert.equal(response.status(), 200, `Preview failed for ${path}`);
      verifyArtifact({ pathname: path, body: await response.buffer(), document: true });
      await Promise.all(pendingAssets);
      await page.waitForFunction(() => document.body.innerText.trim().length > 0, { timeout: 10000 });
      const text = await page.$eval('body', body => body.innerText);
      const finalPath = new URL(page.url()).pathname;
      observations.push({ path, finalPath, text: text.slice(0, 240) });
      console.log(JSON.stringify(observations.at(-1)));
      assert.equal(errors.length, 0, `Unhandled browser errors: ${errors.join('; ')}`);
      assert.equal(failedAssets.length, 0, `Built JavaScript/CSS assets must load: ${failedAssets.slice(0, 3).join('; ')}`);
      assert.ok(!/something went wrong|unexpected application error/i.test(text), `Application error screen for ${path}`);
      assert.ok(!/^loading[.\s…]*$/i.test(text.trim()), `Application did not finish initialization for ${path}`);
      assert.equal(finalPath, expectedPath, `Unexpected public/guest navigation for ${path}`);
      assert.ok(text.length > 100, `Public UI is unexpectedly empty for ${path}`);
      assert.ok(expectedPath === '/login' ? text.includes('Sign In') : text.includes('Skill Passport Chronicles'), `Expected public screen missing for ${path}`);
    }
    // Exercise client-side navigation as well as hard reloads of nested URLs.
    const homepage = await page.goto(origin, { waitUntil: 'networkidle0', timeout: 30000 });
    verifyArtifact({ pathname: '/', body: await homepage.buffer(), document: true });
    await page.click('a[href="/login"]');
    await page.waitForFunction(() => location.pathname === '/login' && document.body.innerText.includes('Sign In'), { timeout: 10000 });
    await Promise.all(pendingAssets);
    assert.deepEqual(errors, []);
    assert.deepEqual(failedAssets, []);
    console.log(`Checked ${observations.length} routes; ${blocked.size} external origins blocked; no authenticated or provider requests performed.`);
    console.log('BROWSER_SMOKE_VERIFIED');
  } finally {
    try { await browser?.close(); }
    finally {
      try { await server?.close(); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3, 'Pass the explicitly approved preview origin');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import { verifyBuiltBrowser } from './scripts/checks/verify-browser-smoke.mjs'; await verifyBuiltBrowser(process.argv[1]);",
    process.argv[2]], { cwd: root, env: compileEnvironment(process.env), encoding: 'utf8',
    timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  // Build diagnostics may contain configuration data; expose only the outcome.
  assert.equal(result.error, undefined, 'Isolated browser verification could not complete');
  assert.equal(result.status, 0, 'Fresh-build browser verification failed');
  assert.match(result.stdout, /BROWSER_SMOKE_VERIFIED/);
  console.log('Fresh isolated development build: HTML and loaded JavaScript/CSS bytes match the served artifact.');
  console.log('BROWSER_SMOKE_VERIFIED');
}
