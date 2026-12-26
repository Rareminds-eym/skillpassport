// Local reviewed-bootstrap audit only. Mandatory CI never selects this entrypoint.
import { writeFileSync } from 'node:fs';
import { staticChecks, execution, squawk } from '../scripts/checks/database-ci.mjs';
import { gitAt } from '../scripts/checks/database-integrity.mjs';

const root = process.cwd();
const report = { sourceState: 'working-tree', status: 'FAIL', seeds: [] };
try {
  if (process.env.GITHUB_ACTIONS === 'true') throw new Error('Local bootstrap audits cannot substitute for mandatory GitHub validation.');
  const args = process.argv.slice(2); let baseRef = 'origin/qa-environment';
  for (let i=0;i<args.length;i++) {
    if(args[i]==='--base' && args[i+1]) baseRef=args[++i];
    else if(args[i]!=='--execute') throw new Error('Only --execute and --base <Git ref> are supported. No database connection arguments are accepted.');
  }
  const base = gitAt(root)(['rev-parse','--verify',`${baseRef}^{commit}`]).toString().trim();
  Object.assign(report,{baseRef,base,candidate:gitAt(root)(['rev-parse','HEAD']).toString().trim()});
  const result = await staticChecks(root, base, { bootstrap: true });
  if (result.errors.length) throw new Error(result.errors.join('\n'));
  squawk(root, result.added);
  console.log('Static bootstrap audit: PASS');
  if (process.argv.includes('--execute')) await execution(root, base, result, report);
  report.status = 'PASS';
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally {
  writeFileSync('database-ci/local-execution-report.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
