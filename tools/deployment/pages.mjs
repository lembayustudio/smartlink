// Only the protected final step has a Pages credential. Tests inject a fake API
// and uploader. No branch, project, URL or command comes from dispatch input.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inspectDownload } from './artifact.mjs';
import { project, request } from './release.mjs';

const marker = plan => 'smartlink:' + plan.artifactId + ':' + plan.zip;
const deploymentId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const branch = production => production ? 'main' : 'staging';

function confirmDeployment(deployment, plan, production, id) {
  assert.match(deployment.id, deploymentId);
  assert.equal(deployment.id, id);
  assert.equal(deployment.project_name, project);
  assert.equal(deployment.environment, production ? 'production' : 'preview');
  assert.equal(deployment.latest_stage.name, 'deploy');
  assert.equal(deployment.latest_stage.status, 'success');
  const metadata = deployment.deployment_trigger.metadata;
  assert.equal(metadata.branch, branch(production));
  assert.equal(metadata.commit_hash, plan.metadata.commit);
  assert.equal(metadata.commit_message, marker(plan));
}

export function uploadArgs(plan, dist) {
  assert.notEqual(plan.operation, 'rollback-production');
  return ['pages', 'deploy', dist, '--project-name', project, '--branch',
    branch(plan.target === 'production'), '--commit-hash', plan.metadata.commit,
    '--commit-message', marker(plan)];
}

export async function apply(env, directory, api, upload) {
  const input = request(env);
  assert.ok(env.APPROVED_PLAN && env.APPROVED_PLAN === env.EXPECTED_PLAN, 'Approval required');
  const plan = JSON.parse(env.APPROVED_PLAN);
  for (const [key, value] of Object.entries(input)) assert.equal(plan[key], value);
  const production = input.target === 'production';
  const rollback = input.operation === 'rollback-production';
  const current = await api('');
  assert.equal(current.name, project);
  assert.equal(current.production_branch, 'main', 'Unexpected production branch');
  if (input.operation !== 'stage') {
    assert.match(plan.evidence, deploymentId);
    const previous = await api('/deployments/' + plan.evidence);
    confirmDeployment(previous, plan, rollback, plan.evidence);
    if (rollback) {
      assert.match(current.canonical_deployment?.id, deploymentId);
      assert.notEqual(current.canonical_deployment.id, plan.evidence);
    }
  }
  // Check the ZIP and its entire inventory again in the credentialed step.
  // Only the already-verified dist directory is visible to Wrangler.
  let id;
  inspectDownload(directory, plan.metadata, plan.zip, dist => {
    if (!rollback) id = upload(uploadArgs(plan, dist), dirname(dist));
  }, plan.hashes);
  if (rollback) {
    await api('/deployments/' + plan.evidence + '/rollback', 'POST');
    id = plan.evidence;
  }
  assert.match(id, deploymentId);
  confirmDeployment(await api('/deployments/' + id), plan, production, id);
  const after = await api('');
  assert.equal(after.canonical_deployment?.id, production ? id : current.canonical_deployment?.id,
    'Unexpected production state. Inspect the dashboard before retrying.');
  return id;
}

if (import.meta.main) {
  const env = process.env;
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  assert.ok(/^[a-f0-9]{32}$/.test(account) && token, 'Missing Pages configuration');
  const api = async (path, method = 'GET') => {
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' +
      account + '/pages/projects/' + project + path, {
      method, headers: { Authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    assert.ok(response.ok, 'Pages API error ' + response.status);
    const body = await response.json();
    assert.equal(body.success, true);
    return body.result;
  };
  const upload = (args, cwd) => {
    const output = join(cwd, 'result.jsonl');
    execFileSync(resolve('tools/deployment/node_modules/.bin/wrangler'), args, {
      cwd, timeout: 180000, stdio: ['ignore', 'inherit', 'inherit'],
      env: { PATH: env.PATH, HOME: cwd, CI: 'true', WRANGLER_SEND_METRICS: 'false',
        WRANGLER_OUTPUT_FILE_PATH: output, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token },
    });
    const result = readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .find(entry => entry.type === 'pages-deploy-detailed' && entry.version === 1);
    assert.equal(result?.pages_project, project);
    return result.deployment_id;
  };
  const id = await apply(env, process.argv[2], api, upload);
  const plan = JSON.parse(env.APPROVED_PLAN);
  appendFileSync(env.GITHUB_STEP_SUMMARY, '\nVerified Pages deployment ID: ' + id +
    '\n\nReceipt for owner review: `' + marker(plan).slice('smartlink:'.length) + ':' + id + '`\n');
}
