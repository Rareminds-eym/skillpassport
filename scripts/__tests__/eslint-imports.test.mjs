import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import original from 'eslint-plugin-import';
import corrected from '../../.kiro/eslint/import-plugin.js';
import config from '../../eslint.config.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const originalImport = "import importPlugin from 'eslint-plugin-import';";
const correctedImport = "import importPlugin from './.kiro/eslint/import-plugin.js';";

test('only the reviewed plugin import changes; rule severities and resolver settings are retained', async () => {
  const fixture = JSON.parse(readFileSync(join(root, 'scripts/checks/fixtures/eslint-import-config.json')));
  assert.equal(createHash('sha256').update(fixture.source).digest('hex'), fixture.sha256);
  assert.equal(readFileSync(join(root, 'eslint.config.js'), 'utf8'), fixture.source.replace(originalImport, correctedImport));
  for (const [name, rule] of Object.entries(original.rules)) {
    if (name !== 'default') assert.equal(corrected.rules[name], rule);
  }
  const eslint = new ESLint({ cwd: root });
  for (const path of ['src/probe.tsx', 'src/probe.jsx', 'functions/probe.ts']) {
    const actual = await eslint.calculateConfigForFile(path);
    for (const rule of ['import/default', 'import/named', 'import/no-unresolved']) assert.equal(actual.rules[rule][0], 2);
  }
});

test('all five installed package defaults reproduce the original reports and pass the correction', async () => {
  const before = config.map(entry => entry.plugins?.import
    ? { ...entry, plugins: { ...entry.plugins, import: original } } : entry);
  const previous = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: before });
  const current = new ESLint({ cwd: root });
  const names = ['react', 'typescript', 'papaparse', 'react-apexcharts', 'qrcode'];
  const source = names.map((name, index) => `import value${index} from ${JSON.stringify(name)}; void value${index};`).join('\n');
  for (const path of ['src/probe.tsx', 'src/probe.jsx']) {
    const [oldResult] = await previous.lintText(source, { filePath: path });
    assert.equal(oldResult.messages.filter(message => message.ruleId === 'import/default').length, names.length);
    const [result] = await current.lintText(source, { filePath: path });
    assert.deepEqual(result.messages.filter(message => message.severity === 2), []);
  }
});

test('genuine ESM/default, named and unresolved import failures survive synthetic CommonJS support', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'skillpassport-import-controls-'));
  try {
    writeFileSync(join(directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', module: 'esnext' } }));
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
    const cjs = join(directory, 'node_modules/fixture-cjs');
    const esm = join(directory, 'node_modules/fixture-esm');
    const mutable = join(directory, 'node_modules/fixture-mutable');
    const broken = join(directory, 'node_modules/fixture-broken');
    for (const path of [cjs, esm, mutable, broken]) mkdirSync(path, { recursive: true });
    writeFileSync(join(cjs, 'package.json'), JSON.stringify({ name: 'fixture-cjs', main: 'index.cjs', types: 'index.d.cts' }));
    writeFileSync(join(cjs, 'index.cjs'), 'module.exports = { present: 1 };');
    writeFileSync(join(cjs, 'index.d.cts'), 'declare const value: { present: number }; export = value;');
    writeFileSync(join(esm, 'package.json'), JSON.stringify({ name: 'fixture-esm', type: 'module', exports: { '.': { import: { types: './index.d.mts', default: './index.mjs' }, require: './index.cjs' } } }));
    writeFileSync(join(esm, 'index.cjs'), 'module.exports = { present: 1 };');
    writeFileSync(join(esm, 'index.mjs'), 'export const present = 1;');
    writeFileSync(join(esm, 'index.d.mts'), 'export declare const present: number;');
    writeFileSync(join(directory, 'local.ts'), 'export const present = 1;');
    const writeMutable = type => writeFileSync(join(mutable, 'package.json'), JSON.stringify({ name: 'fixture-mutable', type, main: 'index.js', types: 'index.d.ts' }));
    writeMutable('commonjs');
    writeFileSync(join(mutable, 'index.js'), 'module.exports = { present: 1 };');
    writeFileSync(join(mutable, 'index.d.ts'), 'export declare const present: number;');
    writeFileSync(join(broken, 'package.json'), JSON.stringify({ name: 'fixture-broken', types: 'index.d.ts' }));
    writeFileSync(join(broken, 'index.d.ts'), 'export const = ;');
    assert.ok((await import(pathToFileURL(join(cjs, 'index.cjs')).href)).default);
    assert.equal('default' in await import(pathToFileURL(join(esm, 'index.mjs')).href), false);
    const eslint = new ESLint({ cwd: directory, overrideConfigFile: true, overrideConfig: {
      files: ['**/*.ts'], languageOptions: { parser: tseslint.parser, sourceType: 'module' },
      plugins: { import: corrected },
      settings: { 'import/parsers': { '@typescript-eslint/parser': ['.ts', '.cts', '.mts'] },
        'import/resolver': { typescript: { project: join(directory, 'tsconfig.json') } } },
      rules: { 'import/default': 'error', 'import/named': 'error', 'import/no-unresolved': 'error' },
    } });
    const lint = async source => (await eslint.lintText(source, { filePath: join(directory, 'probe.ts') }))[0].messages;
    assert.deepEqual(await lint('import value from "fixture-cjs"; void value;'), []);
    assert.deepEqual(await lint('import { present } from "fixture-esm"; void present;'), []);
    assert.deepEqual(await lint('import value from "fixture-mutable"; void value;'), []);
    writeMutable('module');
    writeFileSync(join(mutable, 'index.js'), 'export const present = 1;');
    for (const [source, rule] of [
      ['import value from "fixture-esm"; void value;', 'import/default'],
      ['import value from "./local"; void value;', 'import/default'],
      ['import { missing } from "fixture-esm"; void missing;', 'import/named'],
      ['import value from "fixture-missing"; void value;', 'import/no-unresolved'],
      ['import value from "fixture-mutable"; void value;', 'import/default'],
      ['import value from "fixture-broken"; void value;', 'import/default'],
    ]) assert.ok((await lint(source)).some(message => message.ruleId === rule && message.severity === 2), source);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
