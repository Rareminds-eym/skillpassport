import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { experimental_readRawConfig } from 'wrangler';
import { build, resolveConfig } from 'vite';
import { pagesBuildSettings, selectPagesConfiguration, resetPagesConfiguration } from '../build-pages.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const database = 'https://sp-qa.db.rareminds.in';
const read = file => experimental_readRawConfig({ config: join(root, file) }).rawConfig;

for (const [target, suffix, environment, branch] of [
  ['qa', '-qa', 'qa', 'qa-environment'],
  ['dev', '-dev', 'development', 'dev'],
  ['production', '', 'production', 'production'],
]) {
  test(`${target}: Pages configuration uses its own services, queues, storage and identity`, () => {
    const settings = pagesBuildSettings(target, { CF_PAGES_BRANCH: branch });
    const config = read(settings.file);
    assert.equal(config.name, `skillpassport${suffix}`);
    assert.equal(config.pages_build_output_dir, 'dist');
    assert.equal(config.vars.ENVIRONMENT, environment);
    assert.match(config.vars.PLATFORM_ORG_ID, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(config.vars.SUPABASE_URL, target === 'production'
      ? 'https://dpooleduinyyzxgrcwko.supabase.co'
      : target === 'dev' ? 'https://sp-dev.db.rareminds.in' : database);
    assert.equal(settings.env.VITE_SUPABASE_URL, undefined);
    assert.equal(settings.env.VITE_SUPABASE_PUBLISHABLE_KEY, undefined);
    const services = Object.fromEntries(config.services.map(binding => [binding.binding, binding]));
    for (const [binding, service, entrypoint] of [
      ['SSO_SERVICE', 'sso-api', 'SsoWorker'],
      ['ZOHO_CANDIDATE_SOURCE', 'sso-api', 'ZohoCandidateProvisioner'],
      ['EMBEDDING_SERVICE', 'embedding-api', 'EmbeddingService'],
      ['PAYMENT_WORKER', 'razorpay-api', 'PaymentService'],
      ['EMAIL_SERVICE', 'shared-email-api', 'EmailService'],
    ]) {
      assert.equal(services[binding].service, service + suffix);
      assert.equal(services[binding].entrypoint, entrypoint);
      assert.equal(services[binding].environment, undefined);
    }
    assert.equal(services.JOB_INDEX_SERVICE.service,
      { qa: 'sp-dash-2-qa', dev: 'sp-dash-dev', production: 'sp-dash-2' }[target]);
    assert.equal(services.JOB_INDEX_SERVICE.entrypoint, 'JobIndexService');
    assert.equal(config.durable_objects.bindings[0].script_name, `realtime-worker${suffix}`);
    assert.deepEqual(config.queues.producers.map(p => p.queue), [
      `realtime-events-queue${suffix}`, `sso-reverse-sync-queue${suffix}`,
    ]);
    assert.equal(config.r2_buckets[0].bucket_name, `skill-echosystem${suffix}`);
    assert.equal(config.vars.MATCHING_EMBEDDING_MODEL, 'google/gemini-embedding-2-preview');
    if (target !== 'production') assert.equal(config.vars.COOKIE_DOMAIN, undefined);
    assert.equal(config.env?.qa, undefined, 'Pages does not support Workers-style named QA environments');
  });
}

test('build selection rejects unknown environments and mismatched branches', () => {
  for (const target of [undefined, 'preview', 'unknown', '__proto__', 'constructor']) {
    assert.throws(() => pagesBuildSettings(target, {}), /Choose dev, qa, or production/);
  }
  assert.throws(() => pagesBuildSettings('production', { CF_PAGES_BRANCH: 'feature/signup' }), /requires branch production/);
  assert.throws(() => pagesBuildSettings('dev', { CF_PAGES_BRANCH: 'feature/signup' }), /requires branch dev/);
});

test('QA feature-branch previews keep the QA configuration and database', () => {
  const settings = pagesBuildSettings('qa', {
    CF_PAGES_BRANCH: 'feature/signup',
  });
  assert.equal(settings.file, 'wrangler.qa.toml');
  assert.equal(settings.mode, 'qa');
  assert.equal(settings.env.ENVIRONMENT, 'qa');
  assert.equal(settings.env.CF_PAGES_BRANCH, 'feature/signup');
});

test('frontend builds reject every Supabase variable for every build target', () => {
  for (const target of ['dev', 'qa', 'production']) {
    assert.ok(pagesBuildSettings(target, {}));
    for (const name of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_PUBLISHABLE_KEY',
      'VITE_SUPABASE_SERVICE_ROLE_KEY', 'VITE_SUPABASE_SECRET_KEY']) {
      assert.throws(() => pagesBuildSettings(target, { [name]: 'fixture' }), error => {
        assert.match(error.message, new RegExp(`Remove ${name}: the frontend does not connect to Supabase`));
        assert.ok(!error.message.includes('fixture'));
        return true;
      });
    }
  }
});

test('rejects secret keys in any frontend variable without echoing them', () => {
  for (const target of ['dev', 'qa', 'production']) {
    for (const variable of ['VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_ANALYTICS_TOKEN']) {
      for (const key of ['sb_secret_synthetic_fixture', ' sb_secret_synthetic_fixture ']) {
        assert.throws(() => pagesBuildSettings(target, { [variable]: key }), error => {
          assert.match(error.message, /secret keys must never be frontend variables/);
          assert.ok(!error.message.includes(key.trim()));
          return true;
        });
      }
    }
  }
});

test('Vite validates effective file and process variables before bundling in every mode', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'frontend-env-'));
  const variables = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_ANALYTICS_TOKEN'];
  const previous = Object.fromEntries(variables.map(name => [name, process.env[name]]));
  const resolveBuild = mode => resolveConfig({
    root: directory, envDir: directory, configFile: join(root, 'vite.config.ts'), logLevel: 'silent',
  }, 'build', mode);
  try {
    for (const name of variables) delete process.env[name];
    for (const mode of ['development', 'qa', 'production']) {
      const modeFile = join(directory, `.env.${mode}`);
      writeFileSync(join(directory, '.env'), 'VITE_ANALYTICS_TOKEN=public_fixture\n');
      for (const [contents, reason] of [
        ['VITE_SUPABASE_PUBLISHABLE_KEY=sb_secret_synthetic_fixture\n', /secret keys must never/],
        ['VITE_ANALYTICS_TOKEN=sb_secret_synthetic_fixture\n', /secret keys must never/],
        ['VITE_SUPABASE_URL=https://database.invalid\n', /does not connect to Supabase/],
        ['VITE_SUPABASE_ANON_KEY=synthetic_fixture\n', /does not connect to Supabase/],
        ['VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic_fixture\n', /does not connect to Supabase/],
      ]) {
        writeFileSync(modeFile, contents);
        await assert.rejects(() => resolveBuild(mode), error => {
          assert.match(error.message, reason);
          assert.ok(!error.message.includes('synthetic_fixture'));
          return true;
        });
      }
      rmSync(modeFile);
      assert.equal((await resolveBuild(mode)).env.VITE_ANALYTICS_TOKEN, 'public_fixture');
      process.env.VITE_SUPABASE_URL = 'https://database.invalid';
      await assert.rejects(() => resolveBuild(mode), /does not connect to Supabase/);
      delete process.env.VITE_SUPABASE_URL;
    }
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Vite emits public fixtures and leaves existing output intact when variables are rejected', async () => {
  // Avoid Windows temporary-directory redirection changing the HTML entry root.
  const fixtureRoot = join(root, '.wrangler');
  mkdirSync(fixtureRoot, { recursive: true });
  const directory = mkdtempSync(join(fixtureRoot, 'frontend-build-'));
  const variables = ['VITE_SUPABASE_URL', 'VITE_ANALYTICS_TOKEN'];
  const previous = Object.fromEntries(variables.map(name => [name, process.env[name]]));
  const output = join(directory, 'dist/index.html');
  const options = {
    root: directory, envDir: directory, configFile: join(root, 'vite.config.ts'), logLevel: 'silent',
    build: { outDir: join(directory, 'dist') },
  };
  try {
    for (const name of variables) delete process.env[name];
    writeFileSync(join(directory, 'index.html'), '<main>Public fixture</main>');
    writeFileSync(join(directory, '.env'), 'VITE_ANALYTICS_TOKEN=public_fixture\n');
    await build(options);
    assert.ok(existsSync(output));
    const original = readFileSync(output, 'utf8');
    writeFileSync(join(directory, '.env'), 'VITE_ANALYTICS_TOKEN=sb_secret_rejected_fixture\n');
    await assert.rejects(() => build(options), /secret keys must never/);
    assert.equal(readFileSync(output, 'utf8'), original);
    rmSync(join(directory, 'dist'), { recursive: true });
    writeFileSync(join(directory, '.env'), 'VITE_SUPABASE_URL=https://database.invalid\n');
    await assert.rejects(() => build(options), /does not connect to Supabase/);
    assert.equal(existsSync(join(directory, 'dist')), false);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the Pages adapter redirect selects a real config without overwriting the tracked file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pages-config-'));
  const cwd = process.cwd();
  try {
    const original = readFileSync(join(root, 'wrangler.toml'), 'utf8');
    writeFileSync(join(directory, 'wrangler.toml'), original);
    writeFileSync(join(directory, 'wrangler.qa.toml'), readFileSync(join(root, 'wrangler.qa.toml')));
    selectPagesConfiguration(directory, 'wrangler.qa.toml');
    const redirect = join(directory, '.wrangler/deploy/config.json');
    assert.equal(resolve(directory, '.wrangler/deploy', JSON.parse(readFileSync(redirect)).configPath), join(directory, 'wrangler.qa.toml'));
    process.chdir(directory);
    const selected = experimental_readRawConfig({}, { useRedirectIfAvailable: true });
    assert.equal(selected.rawConfig.name, 'skillpassport-qa');
    assert.equal(readFileSync(join(directory, 'wrangler.toml'), 'utf8'), original);
    resetPagesConfiguration(directory);
    assert.equal(existsSync(redirect), false);
    assert.equal(experimental_readRawConfig({}).rawConfig.name, 'skillpassport');
  } finally {
    process.chdir(cwd);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('college embedding RPC is configured for every Pages target and local startup', () => {
  for (const file of ['wrangler.toml', 'wrangler.dev.toml', 'wrangler.qa.toml']) {
    const { rawConfig } = experimental_readRawConfig({ config: join(root, file) });
    const bindings = rawConfig.services.filter(service => service.binding === 'AI_EMBEDDING_SERVICE');
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].service, 'ai-api');
    assert.equal(bindings[0].entrypoint, 'EmbeddingService');
  }
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  for (const key of ['pages:dev', 'pages:start']) assert.ok(scripts[key].includes('--service AI_EMBEDDING_SERVICE=ai-api#EmbeddingService'));
});
