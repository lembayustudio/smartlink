// GitHub-only preflight. This process has no Cloudflare credentials.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { inspectDownload } from './artifact.mjs';

export const repo = 'lembayustudio/smartlink';
export const project = 'lembayu-smartlink';
const owner = 'lembayustudio';
const ownerId = 256953200;
const id = /^[1-9][0-9]{0,17}$/;
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const operations = ['stage', 'promote', 'restore-preview', 'rollback-production'];

export function request(env) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_ACTOR, owner);
  assert.equal(env.GITHUB_ACTOR_ID, String(ownerId));
  assert.equal(env.GITHUB_TRIGGERING_ACTOR, owner);
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'Start a fresh dispatch for a new approval');
  assert.match(env.GITHUB_SHA, sha);
  assert.match(env.GITHUB_RUN_ID, id);
  assert.match(env.CI_RUN, id);
  assert.match(env.ARTIFACT_ID, id);
  assert.ok(operations.includes(env.OPERATION));
  const target = ['stage', 'restore-preview'].includes(env.OPERATION) ? 'staging' : 'production';
  assert.equal(env['ENABLE_' + target.toUpperCase()], 'true', 'Release target is locked');
  return {
    operation: env.OPERATION, target, run: env.CI_RUN, artifactId: env.ARTIFACT_ID,
    dispatch: env.GITHUB_RUN_ID, head: env.GITHUB_SHA,
  };
}

export function requireApproval(plan, reviews) {
  const relevant = reviews.filter(r => r.environments.some(e => e.name === plan.target));
  assert.equal(relevant.length, 1, 'Expected one environment review');
  const [review] = relevant;
  assert.equal(review.state, 'approved');
  assert.equal(review.user.id, ownerId);
  assert.equal(review.user.login, owner);
}

// Both jobs resolve live metadata; the second must match the first exactly.
export async function resolvePlan(env, get, now = Date.now()) {
  const plan = request(env);
  const runPath = '/actions/runs/' + plan.run;
  const [main, run, artifact, jobs] = await Promise.all([
    get('/git/ref/heads/main'), get(runPath), get('/actions/artifacts/' + plan.artifactId),
    get(runPath + '/jobs?filter=latest&per_page=100'),
  ]);
  assert.equal(main.object.sha, plan.head, 'Workflow is stale');
  assert.equal(String(run.id), plan.run);
  assert.equal(run.repository.full_name, repo);
  assert.equal(run.head_repository.full_name, repo);
  assert.equal(run.event, 'push');
  assert.equal(run.head_branch, 'main');
  assert.equal(run.path, '.github/workflows/ci.yml');
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.match(run.head_sha, sha);
  assert.match(String(run.run_attempt), id);
  if (['stage', 'promote'].includes(plan.operation)) {
    assert.equal(run.head_sha, plan.head, 'Forward releases require current main');
  } else {
    // A previous main build may be restored. Never execute its workflow code.
    assert.notEqual(run.head_sha, plan.head);
    const comparison = await get('/compare/' + run.head_sha + '...' + plan.head + '?per_page=1');
    assert.equal(comparison.status, 'ahead');
  }
  for (const name of ['Scaffold checks', 'Verify downloaded Pages artifact']) {
    const matches = jobs.jobs.filter(job => job.name === name);
    assert.equal(matches.length, 1, name);
    assert.equal(matches[0].conclusion, 'success', name);
  }
  assert.equal(String(artifact.id), plan.artifactId);
  assert.equal(String(artifact.workflow_run.id), plan.run);
  assert.equal(artifact.workflow_run.head_sha, run.head_sha);
  assert.equal(artifact.expired, false);
  assert.ok(Date.parse(artifact.expires_at) > now, 'Artifact expired');
  assert.equal(artifact.name, 'smartlink-' + run.head_sha + '-' + plan.run + '-' + run.run_attempt);
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/);
  const commit = await get('/git/commits/' + run.head_sha);
  assert.equal(commit.sha, run.head_sha);
  assert.match(commit.tree.sha, sha);
  const zip = artifact.digest.slice(7);
  const metadata = {
    repository: repo, commit: run.head_sha, tree: commit.tree.sha,
    run: plan.run, attempt: String(run.run_attempt),
  };
  // The owner records a passed preview or a known-good recovery point.
  // A raw Cloudflare deployment ID supplied at dispatch is never accepted.
  let evidence = null;
  if (plan.operation !== 'stage') {
    const receipt = plan.operation === 'promote' ? env.STAGING_QA : env.RECOVERY;
    const prefix = plan.artifactId + ':' + zip + ':';
    assert.ok(receipt?.startsWith(prefix), 'No matching release evidence');
    evidence = receipt.slice(prefix.length);
    assert.match(evidence, uuid);
  }
  return { ...plan, metadata, zip, evidence };
}

async function github(path) {
  const response = await fetch('https://api.github.com/repos/' + repo + path, {
    headers: { Authorization: 'Bearer ' + process.env.GH_TOKEN },
    redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok, 'GitHub metadata unavailable: ' + response.status);
  return response.json();
}

export async function check(env, get, directory, approved) {
  const plan = await resolvePlan(env, get);
  if (approved) {
    requireApproval(plan, await get('/actions/runs/' + plan.dispatch + '/approvals'));
  }
  const hashes = inspectDownload(directory, plan.metadata, plan.zip);
  const receipt = JSON.stringify({ ...plan, hashes });
  if (approved) assert.equal(receipt, env.EXPECTED_PLAN, 'Plan changed during approval');
  return receipt;
}

if (import.meta.main) {
  const [mode, directory] = process.argv.slice(2);
  assert.ok(['plan', 'approved'].includes(mode));
  const receipt = await check(process.env, github, directory, mode === 'approved');
  const plan = JSON.parse(receipt);
  appendFileSync(process.env.GITHUB_OUTPUT, 'receipt=' + receipt + '\ntarget=' + plan.target + '\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### ' + plan.operation + ' · ' + project +
    '\n\n' + JSON.stringify(plan, null, 2).split('\n').map(line => '    ' + line).join('\n') + '\n');
}
