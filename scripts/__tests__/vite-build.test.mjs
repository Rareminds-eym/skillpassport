import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { build, loadConfigFromFile } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const configFile = join(root, 'vite.config.ts');

test('native config loader resolves aliases for build and serve without legacy transforms', async () => {
  for (const command of ['build', 'serve']) {
    const loaded = await loadConfigFromFile({ command, mode: 'development' }, configFile, root, 'silent', undefined, 'native');
    assert.ok(loaded);
    assert.equal(loaded.config.resolve.alias['@'], join(root, 'src'));
    assert.equal(loaded.config.resolve.alias.jose, join(root, 'node_modules/jose'));
    assert.equal(loaded.config.esbuild, undefined);
    assert.equal(loaded.config.build.minify, 'oxc');
  }
});

test('native test configuration resolves every existing alias without CommonJS globals', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, join(root, 'vitest.config.js'), root, 'silent', undefined, 'native');
  assert.ok(loaded);
  for (const [alias, path] of Object.entries({
    '@': './src', jose: './node_modules/jose',
    '@rareminds-eym/auth-core/internal': '../skill-echosystem-packages/auth-core/dist/internal.js',
    '@rareminds-eym/auth-core': '../skill-echosystem-packages/auth-core/dist/index.js',
    '@rareminds-eym/sso-gateway': '../skill-echosystem-packages/sso-gateway/dist/index.js',
    '@rareminds-eym/entitlements': '../skill-echosystem-packages/entitlements/dist/index.js',
  })) assert.equal(loaded.config.resolve.alias[alias], join(root, path));
});

test('both build modes remove unused debug calls and debugger while preserving observable effects', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vite-logging-'));
  const variables = ['VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_SERVICE_ROLE_KEY', 'VITE_SUPABASE_URL'];
  const previous = Object.fromEntries(variables.map(name => [name, process.env[name]]));
  try {
    for (const name of variables) delete process.env[name];
    writeFileSync(join(directory, '.env'), 'VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic_fixture\nVITE_SUPABASE_URL=https://database.invalid\n');
    writeFileSync(join(directory, 'index.html'), '<script type="module" src="/probe.js"></script>');
    writeFileSync(join(directory, 'dependency.js'), 'globalThis.__probe = { effects: ["dependency"] };');
    const source = `
      import './dependency.js';
      function effect(label) { globalThis.__probe.effects.push(label); return label; }
      console.log('unused log', effect('log'));
      console.debug('unused debug', effect('debug'));
      console.info('unused info', effect('info'));
      globalThis.__probe.used = console.log(effect('used'));
      console.warn(effect('warn'));
      console.error(effect('error'));
      debugger;
    `;
    writeFileSync(join(directory, 'probe.js'), source);

    const execute = code => {
      const calls = [];
      const context = {
        console: Object.fromEntries(['log', 'debug', 'info', 'warn', 'error'].map(level => [
          level, (...args) => { calls.push([level, ...args]); return 'observed-return'; },
        ])),
        // The generated module-preload polyfill exits for a supporting browser.
        document: { createElement: () => ({ relList: { supports: () => true } }) },
      };
      runInNewContext(code, context);
      return { calls, result: JSON.parse(JSON.stringify(context.__probe)) };
    };

    // Positive control: the same execution oracle observes all original debug calls.
    const original = execute(`globalThis.__probe = { effects: ['dependency'] };${source.replace("import './dependency.js';", '')}`);
    assert.equal(original.calls.length, 6);
    assert.match(source, /\bdebugger\b/);
    for (const mode of ['development', 'production']) {
      const result = await build({
        root: directory, envDir: directory, configFile, mode, publicDir: false, logLevel: 'silent',
        build: { write: false },
      });
      assert.ok(!Array.isArray(result));
      const entry = result.output.find(item => item.type === 'chunk' && item.isEntry);
      assert.ok(entry);
      const transformed = execute(entry.code);
      assert.deepEqual(transformed.result, original.result);
      assert.deepEqual(transformed.calls, [
        ['log', 'used'], ['warn', 'warn'], ['error', 'error'],
      ]);
      assert.doesNotMatch(entry.code, /\bdebugger\b/);
    }
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('native chunk grouping preserves the existing package policy', async () => {
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configFile, root, 'silent', undefined, 'native');
  const output = config.build.rolldownOptions.output;
  assert.equal(output.manualChunks, undefined);
  assert.equal(output.codeSplitting.groups.length, 1);
  const classify = output.codeSplitting.groups[0].name;
  for (const [id, expected] of [
    ['\0commonjsHelpers.js', 'vendor-react'], ['\0vite/preload-helper.js', 'vendor'],
    ['/app/src/entry.ts', undefined],
    ...['react', 'react-dom', 'react-router-dom', 'react-is', 'scheduler'].map(name => [`/app/node_modules/${name}/index.js`, 'vendor-react']),
    ['/app/node_modules/@supabase/supabase-js/dist/index.js', 'vendor-supabase'],
    ...['recharts', 'victory-vendor', 'd3-scale', 'apexcharts', 'react-apexcharts'].map(name => [`/app/node_modules/${name}/index.js`, 'vendor']),
    ...['framer-motion', 'gsap', 'lottie-react', '@tsparticles/react', '@lottiefiles/dotlottie-react'].map(name => [`/app/node_modules/${name}/index.js`, 'vendor-animation']),
    ...['jspdf', 'jspdf-autotable', 'pdfjs-dist', 'pdf-lib', 'html2canvas', 'docx'].map(name => [`/app/node_modules/${name}/index.js`, 'vendor-pdf']),
    ...['react-icons', '@heroicons/react', 'lucide-react'].map(name => [`/app/node_modules/${name}/index.js`, 'vendor-icons']),
    ['/app/node_modules/country-state-city/index.js', 'vendor-geo-data'],
    ['/app/node_modules/xlsx/index.js', 'vendor-xlsx'],
    ...['papaparse', 'csv-parse'].map(name => [`/app/node_modules/${name}/index.js`, 'vendor-csv']),
    ['/app/node_modules/other/index.js', 'vendor'],
  ]) assert.equal(classify(id), expected, id);
});

test('native and compatibility chunking emit equivalent executable static and dynamic graphs', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vite-chunking-'));
  const variables = ['VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_SERVICE_ROLE_KEY', 'VITE_SUPABASE_URL'];
  const previous = Object.fromEntries(variables.map(name => [name, process.env[name]]));
  try {
    for (const name of variables) delete process.env[name];
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
    writeFileSync(join(directory, '.env'), 'VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic_fixture\nVITE_SUPABASE_URL=https://database.invalid\n');
    for (const [name, source] of [
      ['react', "globalThis.__chunkEffects.push('react'); export const value = 2;"],
      ['recharts', "import { value } from 'react'; globalThis.__chunkEffects.push('chart'); export const chart = value + 1;"],
      ['framer-motion', "import { value } from 'react'; globalThis.__chunkEffects.push('motion'); export const motion = value + 2;"],
    ]) {
      const folder = join(directory, 'node_modules', name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js' }));
      writeFileSync(join(folder, 'index.js'), source);
    }
    writeFileSync(join(directory, 'entry.js'), "import { value } from 'react'; import { chart } from 'recharts'; globalThis.__chunkEffects.push('entry'); export const initial = value + chart; export const load = () => import('./lazy.js');");
    writeFileSync(join(directory, 'lazy.js'), "import { motion } from 'framer-motion'; globalThis.__chunkEffects.push('lazy'); export const result = motion + 1;");
    const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configFile, root, 'silent', undefined, 'native');
    const output = config.build.rolldownOptions.output;
    const observations = [];
    for (const native of [false, true]) {
      const outDir = join(directory, native ? 'native' : 'compatibility');
      const result = await build({
        ...config, configFile: false, root: directory, envDir: directory, publicDir: false, logLevel: 'silent',
        build: { ...config.build, outDir, lib: { entry: join(directory, 'entry.js'), formats: ['es'] },
          rolldownOptions: { ...config.build.rolldownOptions, output: { ...output,
            codeSplitting: native ? output.codeSplitting : undefined,
            manualChunks: native ? undefined : output.codeSplitting.groups[0].name,
          } },
        },
      });
      const bundle = Array.isArray(result) ? result[0] : result;
      const chunks = bundle.output.filter(item => item.type === 'chunk');
      assert.ok(chunks.some(item => item.isDynamicEntry), 'Fixture must preserve a real dynamic import');
      globalThis.__chunkEffects = [];
      const entry = chunks.find(item => item.isEntry);
      assert.ok(entry);
      const loaded = await import(pathToFileURL(join(outDir, entry.fileName)).href);
      assert.equal(loaded.initial, 5);
      assert.deepEqual(globalThis.__chunkEffects, ['react', 'chart', 'entry']);
      assert.equal((await loaded.load()).result, 5);
      assert.deepEqual(globalThis.__chunkEffects, ['react', 'chart', 'entry', 'motion', 'lazy']);
      observations.push(chunks.map(item => ({ fileName: item.fileName, code: item.code, imports: item.imports,
        dynamicImports: item.dynamicImports, modules: Object.keys(item.modules).sort() })).sort((a, b) => a.fileName.localeCompare(b.fileName)));
    }
    assert.deepEqual(observations[1], observations[0]);
  } finally {
    delete globalThis.__chunkEffects;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});


test('CI test configuration resolves installed packages without sibling checkout aliases', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, join(root, 'vitest.ci.config.js'), root, 'silent', undefined, 'native');
  assert.deepEqual(Object.keys(loaded.config.resolve.alias).sort(), ['@', 'jose']);
  assert.equal(loaded.config.envDir, false);
  assert.equal(loaded.config.test.passWithNoTests, false);
  assert.equal(loaded.config.test.allowOnly, false);
});
