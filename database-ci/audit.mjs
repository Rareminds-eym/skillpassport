// Local reviewed-bootstrap audit only. Mandatory CI never selects this entrypoint.
import { writeFileSync } from 'node:fs';
import { staticChecks, execution } from '../scripts/checks/database-ci.mjs';
import { gitAt } from '../scripts/checks/database-integrity.mjs';

const root = process.cwd();
const base = gitAt(root)(['rev-parse', 'HEAD']).toString().trim();
const report = { base, status: 'FAIL', seeds: [] };
try {
  if (process.argv.slice(2).some(arg => arg !== '--execute')) throw new Error('Only --execute is supported. No database connection arguments are accepted.');
  const result = await staticChecks(root, base, { bootstrap: true });
  if (result.errors.length) throw new Error(result.errors.join('\n'));
  console.log('Static bootstrap audit: PASS');
  if (process.argv.includes('--execute')) await execution(root, base, result, report);
  report.status = 'PASS';
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally {
  writeFileSync('database-ci/local-execution-report.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
