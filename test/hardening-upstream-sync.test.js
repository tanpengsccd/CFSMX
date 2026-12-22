import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const workflow = JSON.parse(execFileSync('ruby', [
  '-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load_file(ARGV.first))',
  '.github/workflows/sync.yml',
], { encoding: 'utf8' }));
const job = workflow.jobs.sync_latest_from_upstream;
const step = job.steps.find(({ run }) => run);

test('同步工作流 YAML 可解析，排除主仓并仅允许快进', () => {
  assert.equal(job.if, "${{ github.repository != 'tanpengsccd/CFSMX' }}");
  assert.match(step.run, /git merge --ff-only FETCH_HEAD/);
});

function simulate(t, failure, summary = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'sync-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = `
    git() {
      case "$1" in
        config|fetch) return 0 ;;
        rev-parse) echo "$2" ;;
        merge) [ "$FAILURE" != diverged ] ;;
        diff) echo '.github/workflows/example.yml' ;;
        push) echo "$FAILURE" >&2; return 1 ;;
        *) exit 99 ;;
      esac
    }
  ` + step.run;
  const result = spawnSync('bash', ['-e', '-c', script], {
    cwd, encoding: 'utf8',
    env: { PATH: process.env.PATH, TMPDIR: cwd, ...step.env, FAILURE: failure,
      GITHUB_STEP_SUMMARY: summary ? join(cwd, 'summary') : '' },
  });
  assert.deepEqual(readdirSync(cwd), summary ? ['summary'] : [], result.stderr);
  return { ...result, summary: summary ? readFileSync(join(cwd, 'summary'), 'utf8') : '' };
}

const denied = "refusing to allow a GitHub App to create or update workflow without workflows permission";
test('workflow 权限拒绝仅警告，列出文件与恢复步骤', t => {
  const result = simulate(t, denied);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /::warning::/);
  assert.doesNotMatch(result.stdout, /::error::/);
  assert.ok(result.summary.includes('.github/workflows/example.yml'));
  assert.match(result.summary, /Sync fork.*git pull.*git push/s);
  assert.match(result.summary, /PAT/);
  assert.equal(simulate(t, denied, false).status, 0);
});

test('分支保护拒推即使涉及 workflow 也要失败', t => {
  const result = simulate(t, 'workflow checks pending: protected branch');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::/);
  assert.match(result.summary, /分支保护/);
});

test('分支分叉时跳过同步并写入摘要', t => {
  const result = simulate(t, 'diverged');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /::warning::/);
  assert.match(result.summary, /无法快进/);
});
