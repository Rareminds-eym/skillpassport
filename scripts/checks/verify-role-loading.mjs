import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
// Tailwind/PostCSS resolve parts of their configuration from the process CWD.
process.chdir(root);
const argument = process.argv[2];
const capture = argument === '--baseline';
const publicCapture = argument === '--public-baseline';
const publicMode = publicCapture || argument === '--public';
const capturing = capture || publicCapture;
assert.ok(process.argv.length === (argument ? 3 : 2) &&
  (!argument || ['--baseline', '--public-baseline', '--public'].includes(argument)), 'Unexpected verification arguments');
const baselinePath = fileURLToPath(new URL(publicMode
  ? './fixtures/public-layout-baseline.json' : './fixtures/role-loading-baseline.json', import.meta.url));
const definitions = [
  ['adminRoutes.jsx', 'AdminLayout', 'tsx'],
  ['learnerRoutes.jsx', 'LearnerLayout', 'jsx'],
  ['educatorRoutes.jsx', 'EducatorLayout', 'tsx'],
  ['recruiterRoutes.jsx', 'RecruiterLayout', 'tsx'],
];
const digest = source => createHash('sha256').update(source).digest('hex');
const headers = [
  ['LearnerHeader', '@/widgets/learner-dashboard/ui/Header', '/src/widgets/learner-dashboard/ui/Header.jsx'],
  ['EducatorHeader', '@/features/educator/ui/Header', '/src/features/educator/ui/Header.tsx'],
  ['AdminHeader', '@/features/admin/ui/Header', '/src/features/admin/ui/Header.tsx'],
  ['RecruiterHeader', '@/features/recruiter-pipeline/ui/Header', '/src/features/recruiter-pipeline/ui/Header.tsx'],
];
const publicSource = readFileSync(join(root, 'src/app/layouts/PublicLayout.jsx'), 'utf8');
let publicLayout;
if (publicCapture) {
  let expected = publicSource;
  for (const [name, path] of headers) {
    const before = `import ${name} from '${path}';`;
    assert.equal(expected.split(before).length, 2, `Expected one eager ${name} import`);
    expected = expected.replace(before, `const ${name} = lazy(() => import('${path}'));`);
  }
  const before = "import { useState } from 'react';";
  assert.equal(expected.split(before).length, 2);
  expected = expected.replace(before, "import { lazy, useState } from 'react';");
  publicLayout = { before: digest(publicSource), after: digest(expected) };
}
const routes = definitions.map(([file, name, extension]) => {
  const source = readFileSync(join(root, 'src/app/routes', file), 'utf8');
  const original = `import ${name} from "../layouts/${name}";`;
  const replacement = `const ${name} = lazy(() => import("../layouts/${name}"));`;
  const substitutions = [[original, replacement]];
  // This guard also imports EducatorLayout for assigned teaching. Deferring its
  // module preserves that branch while removing its second eager layout path.
  if (name === 'EducatorLayout') substitutions.push([
    "import ExternalEducatorGate from '@/features/external-teaching/ui/ExternalEducatorGate';",
    "const ExternalEducatorGate = lazy(() => import('@/features/external-teaching/ui/ExternalEducatorGate'));",
  ]);
  let expected = source;
  for (const [before, after] of substitutions) {
    if (capture) assert.equal(source.split(before).length, 2, `Expected exactly one eager import in ${file}`);
    expected = expected.replace(before, after);
  }
  return { file, module: `/src/app/layouts/${name}.${extension}`, before: digest(source), after: digest(expected) };
});
let baseline;
if (capturing) assert.equal(existsSync(baselinePath), false, 'Baseline already exists; never overwrite evidence after implementation');
else {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  assert.equal(baseline.routes.length, routes.length);
  for (const route of routes) {
    const expected = baseline.routes.find(entry => entry.file === route.file);
    assert.ok(expected);
    assert.equal(route.before, expected.after, `Changes exceed the declared import substitution in ${route.file}`);
  }
  if (publicMode) assert.equal(digest(publicSource), baseline.publicLayout.after, 'Changes exceed the five public header import substitutions');
  if (publicMode) {
    const source = readFileSync(join(root, 'src/features/subscription/model/useFeatureGate.ts'), 'utf8');
    assert.equal(digest(source), baseline.featureGate.after, 'Changes exceed the internal feature-gate service import substitution');
    assert.equal(source.split(baseline.featureGate.to).length, 2);
    assert.equal(digest(source.replace(baseline.featureGate.to, baseline.featureGate.from)), baseline.featureGate.before,
      'The feature-gate body differs from its captured baseline');
  }
}
const output = mkdtempSync(join(tmpdir(), 'skillpassport-role-loading-'));
let measured;
try {
  await build({
    root, logLevel: 'silent',
    build: { outDir: output },
    plugins: [{
      name: 'measure-initial-role-graph',
      generateBundle(_options, bundle) {
        const chunks = new Map(Object.values(bundle).filter(item => item.type === 'chunk').map(item => [item.fileName, item]));
        const seen = new Set();
        const visit = name => {
          if (seen.has(name)) return;
          const chunk = chunks.get(name);
          assert.ok(chunk, `Missing static chunk: ${name}`);
          seen.add(name);
          chunk.imports.forEach(visit);
        };
        const entries = [...chunks.values()].filter(chunk => chunk.isEntry);
        assert.ok(entries.length > 0);
        entries.forEach(chunk => visit(chunk.fileName));
        const initial = [...seen].map(name => chunks.get(name));
        const modules = new Set(initial.flatMap(chunk => Object.keys(chunk.modules).map(id => id.replaceAll('\\', '/'))));
        const initialLayouts = routes.filter(route => [...modules].some(id => id.endsWith(route.module))).map(route => route.file);
        const initialHeaders = headers.filter(([, , module]) => [...modules].some(id => id.endsWith(module))).map(([name]) => name);
        measured = {
          chunks: seen.size,
          javaScriptBytes: initial.reduce((size, chunk) => size + Buffer.byteLength(chunk.code), 0),
          summedGzipBytes: initial.reduce((size, chunk) => size + gzipSync(chunk.code).length, 0),
          initialLayouts,
          initialHeaders,
        };
      },
    }],
  });
  assert.ok(measured);
  if (capturing) {
    if (capture) assert.equal(measured.initialLayouts.length, routes.length, 'Baseline must demonstrate the eager-layout problem');
    if (publicCapture) {
      assert.deepEqual(measured.initialLayouts, [], 'Role layouts must already be deferred at the public-shell baseline');
      assert.equal(measured.initialHeaders.length, headers.length, 'Baseline must demonstrate all four eager role headers');
    }
    writeFileSync(baselinePath, JSON.stringify({ routes, measured, ...(publicLayout ? { publicLayout } : {}) }, null, 2) + '\n');
  } else {
    assert.deepEqual(measured.initialLayouts, [], 'Role layouts remain in the initial static graph');
    assert.ok(measured.javaScriptBytes < baseline.measured.javaScriptBytes, 'Initial JavaScript did not decrease');
    assert.ok(measured.summedGzipBytes < baseline.measured.summedGzipBytes, 'Initial summed gzip bytes did not decrease');
    if (publicMode) assert.deepEqual(measured.initialHeaders, [], 'Role headers remain in the initial static graph');
  }
  console.log(JSON.stringify({ before: baseline?.measured ?? measured, after: capturing ? undefined : measured }));
  console.log(capturing ? 'ROLE_LOADING_BASELINE' : publicMode ? 'PUBLIC_HEADERS_VERIFIED' : 'ROLE_LOADING_VERIFIED');
} finally {
  rmSync(output, { recursive: true, force: true });
}
