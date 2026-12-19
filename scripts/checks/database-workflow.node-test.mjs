import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require=createRequire(new URL('./database-tools/package.json',import.meta.url));
const {parse}=require('yaml');
const workflow=()=>parse(readFileSync('.github/workflows/ci.yml','utf8'));
test('isolated execution contains no mandatory function lint or application quality commands',()=>{
  const executor=readFileSync(new URL('./execute-database.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(executor,/['"]db['"]\s*,\s*['"]lint['"]|\btsc\b|\bvitest\b|npm run (?:typecheck|lint|test)/);
  assert.doesNotMatch(executor,/ENABLE ROW LEVEL SECURITY|FORCE ROW LEVEL SECURITY/i);
  assert.match(executor,/\[auth\]\s+enabled = false/);
});
export function assertDatabaseWorkflow(w) {
  assert.deepEqual(w.permissions,{contents:'read'});
  assert.equal(w.on.pull_request_target,undefined);
  for(const name of ['pull_request','push']){
    assert.ok(w.on[name].branches.includes('dev'));assert.ok(w.on[name].branches.includes('qa-environment'));
    for(const key of ['paths','paths-ignore','branches-ignore'])assert.equal(w.on[name][key],undefined);
  }
  assert.deepEqual(Object.keys(w.on).sort(),['pull_request','push','workflow_dispatch']);
  const validation=w.jobs['lint-and-validate'], execution=w.jobs['database-execution'];
  assert.ok(validation);assert.ok(execution);
  assert.deepEqual(validation.strategy.matrix.include,[{check:'migration-validation',scope:'migration'},{check:'seed-validation',scope:'seed'}]);
  assert.equal(validation.name,'${{ matrix.check }}');assert.equal(execution.name,'database-execution');
  assert.deepEqual(execution.needs,['lint-and-validate']);
  assert.equal(execution.if,'${{ always() }}');
  assert.equal(execution.steps[0].run,'test "$UPSTREAM_RESULT" = success');
  assert.equal(execution.steps[0].env.UPSTREAM_RESULT,"${{ needs['lint-and-validate'].result }}");
  for(const job of [validation,execution]){
    assert.equal(job.if,job===execution?'${{ always() }}':undefined);assert.equal(job['continue-on-error'],undefined);assert.equal(job.permissions,undefined);
    assert.equal(job['runs-on'],'ubuntu-latest');assert.ok(job['timeout-minutes']<=40);
    const checkout=job.steps.find(s=>s.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with.ref,'${{ github.sha }}');assert.equal(checkout.with['fetch-depth'],0);
    assert.ok(job.steps.some(s=>s.with?.path==='.database-trusted' && s.with.ref==='${{ steps.target.outputs.sha }}'));
    for(const step of job.steps){
      assert.equal(step['continue-on-error'],undefined);
      if(step.if)assert.equal(step.if,'always()');
      if(step.uses)assert.match(step.uses,/@[a-f0-9]{40}$/);
      if(step.uses?.startsWith('actions/checkout@'))assert.equal(step.with['persist-credentials'],false);
      assert.doesNotMatch(JSON.stringify(step),/secrets\./);
      if(step.run){assert.doesNotMatch(step.run,/\$\{\{|\|\|\s*true|npm run|npx|--linked|--db-url/);}
    }
  }
  assert.ok(validation.steps.some(s=>s.run?.includes('.database-trusted/scripts/checks/validate-database.js --root')));
  assert.ok(execution.steps.some(s=>s.run?.includes('.database-trusted/scripts/checks/execute-database.mjs')));
}
test('database workflow validates exact merge candidates with trusted tooling and no secrets',()=>assertDatabaseWorkflow(workflow()));
for(const [name,mutate] of [
  ['path filter skip',w=>w.on.pull_request.paths=['supabase/**']],
  ['missing QA trigger',w=>w.on.pull_request.branches=['dev']],
  ['privileged pull request trigger',w=>w.on.pull_request_target={}],
  ['skipped status job',w=>w.jobs['lint-and-validate'].if='false'],
  ['deleted execution check',w=>delete w.jobs['database-execution']],
  ['renamed required check',w=>w.jobs['database-execution'].name='fake'],
  ['ignored failure',w=>w.jobs['database-execution']['continue-on-error']=true],
  ['head-only checkout',w=>w.jobs['lint-and-validate'].steps[0].with.ref='${{ github.event.pull_request.head.sha }}'],
  ['untrusted runner',w=>w.jobs['database-execution']['runs-on']='self-hosted'],
  ['unpinned action',w=>w.jobs['database-execution'].steps.find(s=>s.uses).uses='actions/checkout@main'],
  ['credential exposure',w=>w.jobs['database-execution'].steps[0].env={TOKEN:'${{ secrets.PRODUCTION_TOKEN }}'}],
  ['weakened dependency',w=>w.jobs['database-execution'].needs=[]],
  ['skipped downstream job',w=>w.jobs['database-execution'].if='false'],
  ['upstream failure treated as success',w=>w.jobs['database-execution'].steps[0].run='echo success'],
])test(`workflow oracle rejects ${name}`,()=>{const w=workflow();mutate(w);assert.throws(()=>assertDatabaseWorkflow(w));});
