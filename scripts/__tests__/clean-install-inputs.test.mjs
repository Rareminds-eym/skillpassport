import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';
import { isolatedFiles, isolatedDirectories } from '../checks/verify-clean-install.mjs';
import { verifyCiBuild } from '../checks/verify-ci-build.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function validateInputs(files) {
  const supplied = new Set(files);
  assert.equal(supplied.size, files.length, 'Duplicate isolated input');
  const covered = file => supplied.has(file) || isolatedDirectories.some(directory => file.startsWith(directory + '/'));
  const pending = [...files.filter(file => /\.[mc]?js$/.test(file))];
  verifyCiBuild({ run: (_command, args) => {
    for (const arg of args) {
      if (/^(scripts\/|tsconfig\.|vitest\.)/.test(arg)) {
        assert.ok(covered(arg), `Missing CI input: ${arg}`);
        if (/\.[mc]?js$/.test(arg)) pending.push(arg);
      }
    }
    return { status: 0 };
  } });
  const visited = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    assert.ok(existsSync(resolve(root, file)), `Input does not exist: ${file}`);
    const ast = ts.createSourceFile(file, readFileSync(resolve(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of ast.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const name = statement.moduleSpecifier.text;
      if (!name.startsWith('.')) continue;
      const target = relative(root, resolve(root, dirname(file), name)).replaceAll('\\', '/');
      assert.ok(covered(target), `Missing module dependency: ${target} imported by ${file}`);
      if (/\.[mc]?js$/.test(target)) pending.push(target);
    }
  }
}

test('isolated inputs contain every CI entrypoint and its local script dependency closure', () => validateInputs(isolatedFiles));
test('isolated dependency checks reject the three demonstrated omissions', () => {
  for (const missing of ['scripts/__tests__/pages-config.test.mjs', 'scripts/build-pages.mjs', 'scripts/checks/qa-proof-followups.mjs']) {
    assert.throws(() => validateInputs(isolatedFiles.filter(file => file !== missing)), /Missing (?:CI input|module dependency)/);
  }
});
