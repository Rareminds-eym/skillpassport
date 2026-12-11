import importPlugin from 'eslint-plugin-import';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import * as ts from 'typescript';

// The upstream rule misses synthetic defaults and defaults inside ambient
// declarations. Ask TypeScript only when that rule reports an external .d.ts.
// Keep its resolver, parse errors and all other import rules unchanged.
const options = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ES2020,
  allowSyntheticDefaultImports: true,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};
const verifiedDefaults = new Map();

function acceptsExternalDefault(specifier, importer) {
  const resolved = ts.resolveModuleName(specifier, importer, options, ts.sys).resolvedModule;
  if (!resolved?.isExternalLibraryImport || !/\.d\.(?:ts|cts|mts)$/.test(resolved.resolvedFileName)) return false;
  const bytes = readFileSync(resolved.resolvedFileName);
  const packageFile = ts.findConfigFile(dirname(resolved.resolvedFileName), ts.sys.fileExists, 'package.json');
  const hash = createHash('sha256').update(bytes);
  if (packageFile) hash.update(readFileSync(packageFile));
  const key = JSON.stringify([resolved.resolvedFileName, specifier, hash.digest('hex')]);
  if (verifiedDefaults.has(key)) return verifiedDefaults.get(key);

  const file = importer + '.default-import-probe.mts';
  const text = `import candidate from ${JSON.stringify(specifier)}; void candidate;`;
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  const exists = host.fileExists.bind(host);
  host.readFile = path => path === file ? text : read(path);
  host.fileExists = path => path === file || exists(path);
  const program = ts.createProgram([file], options, host);
  const source = program.getSourceFile(file);
  if (!source) throw new Error('Default-import verification source was not created');
  const valid = ts.getPreEmitDiagnostics(program, source).length === 0;
  verifiedDefaults.set(key, valid);
  return valid;
}

const original = importPlugin.rules.default;
const declarationAwareDefault = {
  ...original,
  create(context) {
    const forwarding = Object.create(context, {
      report: {
        value(descriptor) {
          const node = descriptor.node;
          if (node.type === 'ImportDefaultSpecifier'
            && acceptsExternalDefault(node.parent.source.value, context.filename)) return;
          context.report(descriptor);
        },
      },
    });
    return original.create(forwarding);
  },
};

export default {
  ...importPlugin,
  rules: { ...importPlugin.rules, default: declarationAwareDefault },
};
