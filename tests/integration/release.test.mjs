import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest, manifest, pack } from '../../tools/deployment/artifact.mjs';
import { check, project, repo, request, requireApproval, resolvePlan } from '../../tools/deployment/release.mjs';
import { apply } from '../../tools/deployment/pages.mjs';

const head = 'a'.repeat(40);
const old = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const evidence = '00000000-0000-4000-a000-000000000001';
const deployed = '00000000-0000-4000-a000-000000000002';
const current = '00000000-0000-4000-a000-000000000003';
const owner = { login: 'lembayustudio', id: 256953200 };
const approval = name => ({ state: 'approved', user: owner, environments: [{ name }] });
const linux = { skip: process.platform !== 'linux' };

function fixture(operation = 'stage', zip = 'd'.repeat(64)) {
  const commit = ['stage', 'promote'].includes(operation) ? head : old;
  const env = {
    OPERATION: operation, CI_RUN: '40', ARTIFACT_ID: '90', ENABLE_STAGING: 'true',
    ENABLE_PRODUCTION: 'true', GITHUB_RUN_ID: '50', GITHUB_SHA: head,
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: repo, GITHUB_ACTOR: owner.login, GITHUB_ACTOR_ID: String(owner.id),
    GITHUB_TRIGGERING_ACTOR: owner.login, GITHUB_RUN_ATTEMPT: '1',
    STAGING_QA: '90:' + zip + ':' + evidence, RECOVERY: '90:' + zip + ':' + evidence,
  };
  const run = {
    id: 40, event: 'push', repository: { full_name: repo }, head_repository: { full_name: repo },
    path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success',
    head_branch: 'main', head_sha: commit, run_attempt: 1,
  };
  const artifact = {
    id: 90, workflow_run: { id: 40, head_sha: commit }, digest: 'sha256:' + zip, expired: false,
    name: 'smartlink-' + commit + '-40-1', expires_at: '2099-01-01T00:00:00Z',
  };
  const jobs = ['Scaffold checks', 'Verify downloaded Pages artifact']
    .map(name => ({ name, conclusion: 'success' }));
  const responses = {
    '/git/ref/heads/main': { object: { sha: head } },
    '/actions/runs/40': run, '/actions/artifacts/90': artifact,
    '/actions/runs/40/jobs?filter=latest&per_page=100': { jobs },
    ['/git/commits/' + commit]: { sha: commit, tree: { sha: tree } },
    ['/compare/' + old + '...' + head + '?per_page=1']: { status: 'ahead' },
    '/actions/runs/50/approvals': [approval(request(env).target)],
  };
  function get(path) {
    assert.ok(Object.hasOwn(responses, path), path);
    return responses[path];
  }
  return { env, run, artifact, jobs, get, responses };
}

test('manual owner dispatch only, closed by default and no rerun or ref bypass', () => {
  const { env } = fixture();
  for (const patch of [
    { GITHUB_REPOSITORY: 'fork/smartlink' }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_REF: 'refs/tags/main' }, { GITHUB_REF: 'refs/heads/dev' },
    { GITHUB_ACTOR_ID: '1' }, { GITHUB_TRIGGERING_ACTOR: 'someone' }, { GITHUB_RUN_ATTEMPT: '2' },
    { OPERATION: 'main' }, { CI_RUN: '../' }, { ARTIFACT_ID: '90,91' }, { ENABLE_STAGING: '' },
    { OPERATION: 'promote', ENABLE_PRODUCTION: 'false' },
  ]) assert.throws(() => request({ ...env, ...patch }));
});

test('reject non-main, stale or incomplete runs and mismatched or expired artifacts', async () => {
  for (const mutate of [
    f => f.run.event = 'pull_request', f => f.run.head_branch = 'feature',
    f => f.run.head_repository.full_name = 'other/smartlink', f => f.run.conclusion = 'failure',
    f => f.run.path = '.github/workflows/release.yml', f => f.jobs.pop(),
    f => f.jobs[1].conclusion = 'skipped', f => f.run.run_attempt++,
    f => f.responses['/git/ref/heads/main'].object.sha = old, f => f.run.head_sha = old,
    f => f.artifact.id++, f => f.artifact.workflow_run.id++, f => f.artifact.expired = true,
    f => f.artifact.expires_at = '2000-01-01', f => f.artifact.digest = 'invalid',
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(resolvePlan(f.env, f.get));
  }
});

test('missing, denied, bypassed, duplicate and wrong-environment approvals fail closed', () => {
  const plan = request(fixture().env);
  const ok = approval('staging');
  for (const reviews of [[], [approval('production')], [ok, ok],
    [{ ...ok, state: 'rejected' }], [{ ...ok, state: 'bypassed' }],
    [{ ...ok, user: { ...owner, id: 123 } }]]) {
    assert.throws(() => requireApproval(plan, reviews));
  }
  requireApproval(plan, [ok]);
});

test('promotion and recovery require digest-bound evidence and valid ancestry', async () => {
  for (const op of ['promote', 'restore-preview', 'rollback-production']) {
    const { env, get, responses } = fixture(op);
    const key = op === 'promote' ? 'STAGING_QA' : 'RECOVERY';
    for (const value of ['', env[key].replace('90:', '91:'), env[key].replace('ddd', 'fff')]) {
      await assert.rejects(resolvePlan({ ...env, [key]: value }, get));
    }
    if (op !== 'promote') {
      responses['/compare/' + old + '...' + head + '?per_page=1'].status = 'diverged';
      await assert.rejects(resolvePlan(env, get));
    }
  }
});

function download(t, operation) {
  const root = mkdtempSync(join(tmpdir(), 'release-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'incoming');
  const bundle = join(root, 'bundle');
  mkdirSync(dir);
  mkdirSync(join(root, 'dist'));
  for (const file of ['index.html', '404.html', '_headers']) writeFileSync(join(root, 'dist', file), file);
  const metadata = { repository: repo, commit: fixture(operation).run.head_sha,
    tree, run: '40', attempt: '1' };
  pack(root, bundle, metadata, digest(manifest(root)));
  const zip = join(dir, 'fixture.zip');
  execFileSync('zip', ['-q', zip, 'dist.tar', 'SHA256SUMS', 'source.json'], { cwd: bundle });
  return { ...fixture(operation, digest(readFileSync(zip))), dir, zip };
}

// No network, GitHub token, Cloudflare token or Wrangler process in these tests.
for (const operation of ['stage', 'promote', 'restore-preview', 'rollback-production']) {
  test('rehearse ' + operation + ' with two checks and one authorized mutation', linux, async t => {
    const { env, get, dir, run } = download(t, operation);
    env.EXPECTED_PLAN = await check(env, get, dir, false);
    const production = ['promote', 'rollback-production'].includes(operation);
    const rollback = operation === 'rollback-production';
    let live = current;
    let writes = 0;
    function api(path, method) {
      if (!path) return { name: project, production_branch: 'main', canonical_deployment: { id: live } };
      if (method === 'POST') {
        assert.ok(rollback);
        assert.equal(path, '/deployments/' + evidence + '/rollback');
        writes++;
        live = evidence;
        return {};
      }
      const id = path.split('/').at(-1);
      const prod = id === evidence ? rollback : production;
      return { id, project_name: project, environment: prod ? 'production' : 'preview',
        latest_stage: { name: 'deploy', status: 'success' },
        deployment_trigger: { metadata: { branch: prod ? 'main' : 'staging', commit_hash: run.head_sha,
          commit_message: 'smartlink:' + env.STAGING_QA.split(':').slice(0, 2).join(':') } } };
    }
    function upload(args) {
      assert.ok(!rollback);
      assert.deepEqual(args.slice(0, 2), ['pages', 'deploy']);
      assert.equal(readFileSync(join(args[2], 'index.html'), 'utf8'), 'index.html');
      assert.equal(args[4], 'lembayu-smartlink');
      assert.equal(args[6], production ? 'main' : 'staging');
      assert.equal(args[8], run.head_sha);
      assert.equal(args[10], api('/deployments/' + deployed).deployment_trigger.metadata.commit_message);
      writes++;
      if (production) live = deployed;
      return deployed;
    }
    await assert.rejects(apply(env, dir, api, upload), /Approval required/);
    assert.equal(writes, 0);
    env.APPROVED_PLAN = await check(env, get, dir, true);
    assert.equal(await apply(env, dir, api, upload), rollback ? evidence : deployed);
    assert.equal(writes, 1);
    assert.equal(live, production ? (rollback ? evidence : deployed) : current);
  });
}

test('reject changed plans, wrong Pages target or replaced ZIP after approval', linux, async t => {
  const { env, get, dir, zip } = download(t, 'promote');
  env.EXPECTED_PLAN = await check(env, get, dir, false);
  const changed = { ...env, STAGING_QA: env.STAGING_QA.replace(evidence, current) };
  await assert.rejects(check(changed, get, dir, true), /Plan changed/);
  env.APPROVED_PLAN = await check(env, get, dir, true);
  const noWrite = () => assert.fail('Unexpected mutation');
  await assert.rejects(apply(env, dir, () => ({ name: project, production_branch: 'staging' }), noWrite),
    /Unexpected production branch/);
  const api = path => path ? { id: evidence, project_name: project, environment: 'production' }
    : { name: project, production_branch: 'main' };
  await assert.rejects(apply(env, dir, api, noWrite), /production/);
  writeFileSync(zip, 'changed');
  await assert.rejects(check(env, get, dir, true), /digest mismatch/);
});

test('manual workflow keeps the Pages credential in the final protected step', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
  const trigger = workflow.split('\npermissions:')[0];
  assert.match(trigger, /\non:\n  workflow_dispatch:/);
  assert.doesNotMatch(trigger, /^  (?:push|pull_request|workflow_run|schedule|workflow_call):/m);
  assert.doesNotMatch(workflow, /: write\b|cancel-in-progress: true|npm run build/);
  for (const [, ref] of workflow.matchAll(/uses: (\S+)/g)) assert.match(ref, /@[a-f0-9]{40}$/);
  const [plan, applyJob] = workflow.split('\n  apply:\n');
  assert.doesNotMatch(plan, /secrets\.|environment:/);
  assert.match(applyJob, /needs: plan/);
  assert.ok(applyJob.includes('environment: ${{ needs.plan.outputs.target }}'));
  const [checks, final] = applyJob.split('- name: Apply the approved Pages operation');
  assert.doesNotMatch(checks, /secrets\./);
  assert.match(checks, /release\.mjs approved/);
  assert.match(final, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(final, /pages\.mjs/);
});

test('a changed ZIP after the second review never reaches Wrangler', linux, async t => {
  const { env, get, dir, zip } = download(t, 'stage');
  env.EXPECTED_PLAN = await check(env, get, dir, false);
  env.APPROVED_PLAN = await check(env, get, dir, true);
  writeFileSync(zip, 'tampered');
  const noWrite = () => assert.fail('Unexpected upload');
  await assert.rejects(apply(env, dir, () => ({ name: project, production_branch: 'main' }), noWrite),
    /digest mismatch/);
});
