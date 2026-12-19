import { chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
for (const name of ['pre-commit','pre-push']) chmodSync(`.githooks/${name}`,0o755);
execFileSync('git',['config','core.hooksPath','.githooks'],{stdio:'inherit'});
console.log('Hooks enabled. Set branch.<your-branch>.databaseTarget to dev or qa-environment.');
