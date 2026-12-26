import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildAutoDiscoveryInstallCommand,
  buildCustomInstallCommand
} from '../src/shared/installCommand.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shPath = resolve(root, 'public/install-agent.sh');
const ps1Path = resolve(root, 'public/install-agent.ps1');

function makeFakeElf(arch = 'amd64', payloadSuffix = 'valid') {
  const buf = Buffer.alloc(64, 0);
  // \x7fELF
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 2; // 64-bit
  buf[5] = 1; // little endian
  buf[6] = 1; // ELF version
  // e_machine at offset 18..19 (little endian)
  if (arch === 'amd64') {
    buf[18] = 0x3e;
    buf[19] = 0x00;
  } else if (arch === 'arm64') {
    buf[18] = 0xb7;
    buf[19] = 0x00;
  } else if (arch === 'armv7') {
    buf[18] = 0x28;
    buf[19] = 0x00;
  }
  return Buffer.concat([buf, Buffer.from(`cfsmx-agent-${arch}-${payloadSuffix}`)]);
}

function makeFakeMacho(payloadSuffix = 'valid') {
  const buf = Buffer.alloc(32, 0);
  // 64-bit little-endian Mach-O magic: CF FA ED FE
  buf[0] = 0xcf;
  buf[1] = 0xfa;
  buf[2] = 0xed;
  buf[3] = 0xfe;
  return Buffer.concat([buf, Buffer.from(`cfsmx-agent-darwin-${payloadSuffix}`)]);
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function startMockReleaseServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise((resolveClose) => server.close(resolveClose))
  };
}

function runShAsync(args, { env, timeoutMs = 15000 } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('/bin/sh', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        resolveRun({ status: null, stdout, stderr: `${stderr}\n[TIMEOUT after ${timeoutMs}ms]` });
      }
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectRun(err);
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolveRun({ status: code, stdout, stderr });
      }
    });
  });
}

test('install-agent.sh passes both bash -n and strict POSIX sh -n syntax checks', () => {
  execFileSync('bash', ['-n', shPath], { stdio: 'pipe' });
  execFileSync('/bin/sh', ['-n', shPath], { stdio: 'pipe' });
});

test('install-agent.sh retries primary GitHub 503 and fails over to public mirror with valid ELF + SHA-256', async (t) => {
  const validBin = makeFakeElf('amd64', 'mirror1-authentic');
  const validSha = sha256Hex(validBin);
  const checksumsTxt = `${validSha}  cfsmx-agent-linux-amd64\n`;
  const hits = [];

  const mock = await startMockReleaseServer((req, res) => {
    hits.push(req.url);
    // Direct GitHub (no /m1 prefix): always 503
    if (req.url.startsWith('/tanpengsccd/cfsmx-agent/releases/download/v0.1.0-beta.1/')) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('Service Unavailable');
      return;
    }
    // Fallback mirror 1 (/m1/http://127.0.0.1:PORT/...)
    if (req.url.startsWith('/m1/') && req.url.endsWith('/checksums.txt')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(checksumsTxt);
      return;
    }
    if (req.url.startsWith('/m1/') && req.url.endsWith('/cfsmx-agent-linux-amd64')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(validBin);
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  t.after(() => mock.close());

  const tempDir = mkdtempSync(join(tmpdir(), 'cfsmx-item136-s1-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const binDir = join(tempDir, 'bin');

  const res = await runShAsync([
    shPath,
    'install',
    '--version=v0.1.0-beta.1',
    '-secret=demo_secret_placeholder',
    '-url=https://panel.example.com/update'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CONFIG_BASE_DIR: join(tempDir, 'cfg'),
      CFSMX_SKIP_INSTALL_RUN: '1',
      CFSMX_TEST_OS: 'Linux',
      CFSMX_TEST_ARCH: 'x86_64',
      CFSMX_GITHUB_BASE: mock.baseUrl,
      CFSMX_GITHUB_API_BASE: mock.baseUrl,
      CFSMX_FALLBACK_MIRRORS: `${mock.baseUrl}/m1`,
      CFSMX_RETRY_MAX: '3',
      CFSMX_RETRY_SLEEP_SEC: '0'
    }
  });

  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  const directBinRetries = hits.filter((u) => u === '/tanpengsccd/cfsmx-agent/releases/download/v0.1.0-beta.1/cfsmx-agent-linux-amd64').length;
  assert.equal(directBinRetries, 3, 'Direct GitHub must retry 3 times on 503 before failing over');
  const installed = join(binDir, 'cfsmx-agent');
  assert.equal(existsSync(installed), true);
  assert.deepEqual(readFileSync(installed), validBin);
  assert.equal(statSync(installed).mode & 0o111, 0o111, 'installed binary must be executable');
});

test('install-agent.sh rejects HTML error page (magic check) and tampered binary (SHA-256) before succeeding on clean mirror', async (t) => {
  const authenticBin = makeFakeElf('amd64', 'mirror3-clean');
  const tamperedBin = makeFakeElf('amd64', 'mirror2-tampered-wrong-sha');
  const authenticSha = sha256Hex(authenticBin);
  const checksumsTxt = `${authenticSha}  cfsmx-agent-linux-amd64\n`;
  const hits = [];

  const mock = await startMockReleaseServer((req, res) => {
    hits.push(req.url);
    if (req.url.endsWith('/checksums.txt')) {
      // Mirror 1 returns HTML for checksums too, proving checksums HTML detection works!
      if (req.url.startsWith('/m1/')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!DOCTYPE html><html><body>Mirror 1 Error</body></html>');
        return;
      }
      if (req.url.startsWith('/m2/') || req.url.startsWith('/m3/')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(checksumsTxt);
        return;
      }
      res.writeHead(503);
      res.end('Direct 503');
      return;
    }

    if (req.url.endsWith('/cfsmx-agent-linux-amd64')) {
      if (req.url.startsWith('/m1/')) {
        // Mirror 1 hijacks / returns HTML 200 error page
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!DOCTYPE html><html><head><title>503 Proxy Blocked</title></head><body>Oops</body></html>');
        return;
      }
      if (req.url.startsWith('/m2/')) {
        // Mirror 2 returns valid ELF magic header but wrong SHA-256
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(tamperedBin);
        return;
      }
      if (req.url.startsWith('/m3/')) {
        // Mirror 3 returns authentic ELF matching SHA-256
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(authenticBin);
        return;
      }
      res.writeHead(503);
      res.end('Direct 503');
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });
  t.after(() => mock.close());

  const tempDir = mkdtempSync(join(tmpdir(), 'cfsmx-item136-s2-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const binDir = join(tempDir, 'bin');

  const res = await runShAsync([
    shPath,
    'install',
    '--version=0.1.0-beta.1',
    '-secret=demo_secret_placeholder',
    '-url=https://panel.example.com/update'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CONFIG_BASE_DIR: join(tempDir, 'cfg'),
      CFSMX_SKIP_INSTALL_RUN: '1',
      CFSMX_TEST_OS: 'Linux',
      CFSMX_TEST_ARCH: 'x86_64',
      CFSMX_GITHUB_BASE: mock.baseUrl,
      CFSMX_GITHUB_API_BASE: mock.baseUrl,
      CFSMX_FALLBACK_MIRRORS: `${mock.baseUrl}/m1 ${mock.baseUrl}/m2 ${mock.baseUrl}/m3`,
      CFSMX_RETRY_MAX: '1',
      CFSMX_RETRY_SLEEP_SEC: '0'
    }
  });

  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.match(res.stderr, /未通过 linux\/amd64 可执行文件魔数校验/);
  assert.match(res.stderr, /SHA-256 校验失败/);
  assert.match(res.stdout, /魔数与 SHA-256 双重校验通过/);
  assert.deepEqual(readFileSync(join(binDir, 'cfsmx-agent')), authenticBin);
});

test('install-agent.sh supports Mach-O magic check, explicit --mirror priority, and /releases/latest 404 beta fallback', async (t) => {
  const machoBin = makeFakeMacho('arm64-beta1');
  const machoSha = sha256Hex(machoBin);
  const checksumsTxt = `${machoSha}  cfsmx-agent-darwin-arm64\n`;
  const hits = [];

  const mock = await startMockReleaseServer((req, res) => {
    hits.push(req.url);
    if (req.url.endsWith('/releases/latest')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Not Found' }));
      return;
    }
    if (req.url.includes('/releases?per_page=20')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        { tag_name: 'v0.1.0-draft', draft: true, prerelease: true },
        { tag_name: 'v0.1.0-beta.1', draft: false, prerelease: true }
      ]));
      return;
    }
    if (req.url.startsWith('/explicit/') && req.url.endsWith('/checksums.txt')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(checksumsTxt);
      return;
    }
    if (req.url.startsWith('/explicit/') && req.url.endsWith('/cfsmx-agent-darwin-arm64')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(machoBin);
      return;
    }
    res.writeHead(503);
    res.end('should not hit fallback when explicit mirror succeeds');
  });
  t.after(() => mock.close());

  const tempDir = mkdtempSync(join(tmpdir(), 'cfsmx-item136-s3-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const binDir = join(tempDir, 'bin');

  // 1. Default (no explicit --channel): 404 on /releases/latest auto-falls back to v0.1.0-beta.1 and prioritizes --mirror
  const autoRes = await runShAsync([
    shPath,
    'install',
    `--mirror=${mock.baseUrl}/explicit`,
    '-secret=demo_secret_placeholder',
    '-url=https://panel.example.com/update'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CONFIG_BASE_DIR: join(tempDir, 'cfg'),
      CFSMX_SKIP_INSTALL_RUN: '1',
      CFSMX_TEST_OS: 'Darwin',
      CFSMX_TEST_ARCH: 'arm64',
      CFSMX_GITHUB_BASE: mock.baseUrl,
      CFSMX_GITHUB_API_BASE: mock.baseUrl,
      CFSMX_FALLBACK_MIRRORS: '',
      CFSMX_RETRY_MAX: '1',
      CFSMX_RETRY_SLEEP_SEC: '0'
    }
  });
  assert.equal(autoRes.status, 0, `stdout:\n${autoRes.stdout}\nstderr:\n${autoRes.stderr}`);
  assert.match(autoRes.stdout, /自动回退至最新 Beta 预发布版/);
  assert.deepEqual(readFileSync(join(binDir, 'cfsmx-agent')), machoBin);
  assert.ok(hits.some((u) => u.startsWith('/explicit/') && u.endsWith('/cfsmx-agent-darwin-arm64')));

  // 2. Explicit --channel=stable with /releases/latest 404 exits non-zero with clear guidance
  const strictStable = await runShAsync([
    shPath,
    'install',
    '--channel=stable',
    `--mirror=${mock.baseUrl}/explicit`,
    '-secret=demo_secret_placeholder',
    '-url=https://panel.example.com/update'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CONFIG_BASE_DIR: join(tempDir, 'cfg'),
      CFSMX_SKIP_INSTALL_RUN: '1',
      CFSMX_TEST_OS: 'Darwin',
      CFSMX_TEST_ARCH: 'arm64',
      CFSMX_GITHUB_BASE: mock.baseUrl,
      CFSMX_GITHUB_API_BASE: mock.baseUrl,
      CFSMX_FALLBACK_MIRRORS: '',
      CFSMX_RETRY_MAX: '1',
      CFSMX_RETRY_SLEEP_SEC: '0'
    }
  });
  assert.equal(strictStable.status, 1);
  assert.match(strictStable.stderr, /--channel=beta/);
});

test('install-agent.sh continues failover to direct GitHub when explicit mirror returns 404 on /releases/latest (P1-2)', async (t) => {
  const validBin = makeFakeElf('amd64', 'stable-v1-direct');
  const validSha = sha256Hex(validBin);
  const checksumsTxt = `${validSha}  cfsmx-agent-linux-amd64\n`;
  const hits = [];

  const mock = await startMockReleaseServer((req, res) => {
    hits.push(req.url);
    // Explicit mirror does not proxy api.github.com -> returns 404
    if (req.url.startsWith('/badmirror/') && req.url.endsWith('/releases/latest')) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Mirror does not support API');
      return;
    }
    // Direct GitHub API returns stable v1.0.0
    if (req.url === '/repos/tanpengsccd/cfsmx-agent/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v1.0.0', draft: false, prerelease: false }));
      return;
    }
    // Release assets served via mirror or direct
    if (req.url.endsWith('/releases/download/v1.0.0/checksums.txt')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(checksumsTxt);
      return;
    }
    if (req.url.endsWith('/releases/download/v1.0.0/cfsmx-agent-linux-amd64')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(validBin);
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  t.after(() => mock.close());

  const tempDir = mkdtempSync(join(tmpdir(), 'cfsmx-item136-p1-2-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const binDir = join(tempDir, 'bin');

  const res = await runShAsync([
    shPath,
    'install',
    '--channel=stable',
    `--mirror=${mock.baseUrl}/badmirror`,
    '-secret=demo_secret_placeholder',
    '-url=https://panel.example.com/update'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CONFIG_BASE_DIR: join(tempDir, 'cfg'),
      CFSMX_SKIP_INSTALL_RUN: '1',
      CFSMX_TEST_OS: 'Linux',
      CFSMX_TEST_ARCH: 'x86_64',
      CFSMX_GITHUB_BASE: mock.baseUrl,
      CFSMX_GITHUB_API_BASE: mock.baseUrl,
      CFSMX_FALLBACK_MIRRORS: '',
      CFSMX_RETRY_MAX: '1',
      CFSMX_RETRY_SLEEP_SEC: '0'
    }
  });

  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.ok(hits.some((u) => u.startsWith('/badmirror/') && u.endsWith('/releases/latest')));
  assert.ok(hits.includes('/repos/tanpengsccd/cfsmx-agent/releases/latest'), 'must fail over to direct API after mirror 404');
  assert.deepEqual(readFileSync(join(binDir, 'cfsmx-agent')), validBin);
});

test('install-agent.sh strips --mirror and --channel on uninstall/status/doctor and rejects truncated ELF and invalid mirror chars (P1-3, P2-1, P2-4)', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'cfsmx-item136-p1-3-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const binDir = join(tempDir, 'bin');
  mkdirSync(binDir, { recursive: true });

  // Fake installed cfsmx-agent that captures argv NUL-delimited
  const argsFile = join(tempDir, 'agent-argv.txt');
  const fakeAgent = join(binDir, 'cfsmx-agent');
  writeFileSync(fakeAgent, `#!/bin/sh
: > "$CFSMX_CAPTURE_ARGV"
for a in "$@"; do
  printf '%s\\0' "$a" >> "$CFSMX_CAPTURE_ARGV"
done
exit 0
`, 'utf8');
  chmodSync(fakeAgent, 0o755);

  // 1. P1-3: uninstall MUST NOT receive --mirror or --channel
  const uninst = await runShAsync([
    shPath,
    'uninstall',
    '--install-ghproxy=https://gh-proxy.org/',
    '--channel=beta',
    '-instance=prod'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CAPTURE_ARGV: argsFile
    }
  });
  assert.equal(uninst.status, 0, `stdout:\n${uninst.stdout}\nstderr:\n${uninst.stderr}`);
  const captured = readFileSync(argsFile, 'utf8').replace(/\0$/, '').split('\0');
  assert.deepEqual(captured, ['uninstall', '-instance=prod']);
  assert.ok(!captured.some((a) => a.includes('mirror') || a.includes('channel') || a.includes('ghproxy')));

  // Also test space-separated --mirror / --channel on status & doctor
  const docRes = await runShAsync([
    shPath,
    'doctor',
    '--mirror', 'https://gh-proxy.org/',
    '--channel', 'beta',
    '--instance=prod'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: binDir,
      CFSMX_CAPTURE_ARGV: argsFile
    }
  });
  assert.equal(docRes.status, 0, docRes.stderr);
  assert.deepEqual(readFileSync(argsFile, 'utf8').replace(/\0$/, '').split('\0'), ['doctor', '--instance=prod']);

  // 2. P2-4: mirror containing '|' or whitespace is rejected immediately
  for (const badMirror of ['https://gh-proxy.org|evil', 'https://gh-proxy.org bad', 'ftp://gh-proxy.org']) {
    const badRes = await runShAsync([
      shPath,
      'install',
      `--mirror=${badMirror}`,
      '-secret=demo_secret_placeholder',
      '-url=https://panel.example.com/update'
    ], {
      env: {
        PATH: process.env.PATH,
        HOME: tempDir,
        TMPDIR: tempDir,
        INSTALL_BIN_DIR: binDir,
        CFSMX_SKIP_INSTALL_RUN: '1'
      }
    });
    assert.equal(badRes.status, 1, `expected invalid mirror ${badMirror} to exit 1`);
    assert.match(badRes.stderr, /无效的 --mirror/);
  }

  // 3. P2-1: truncated < 20-byte ELF must be rejected even if SHA-256 matches checksums.txt
  const truncatedElf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00]);
  const truncatedSha = sha256Hex(truncatedElf);
  const mock = await startMockReleaseServer((req, res) => {
    if (req.url.endsWith('/checksums.txt')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`${truncatedSha}  cfsmx-agent-linux-amd64\n`);
      return;
    }
    if (req.url.endsWith('/cfsmx-agent-linux-amd64')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(truncatedElf);
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  t.after(() => mock.close());

  const truncBinDir = join(tempDir, 'trunc-bin');
  const truncRes = await runShAsync([
    shPath,
    'install',
    '--version=v0.1.0-beta.1',
    '-secret=demo_secret_placeholder',
    '-url=https://panel.example.com/update'
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: tempDir,
      TMPDIR: tempDir,
      INSTALL_BIN_DIR: truncBinDir,
      CFSMX_CONFIG_BASE_DIR: join(tempDir, 'cfg'),
      CFSMX_SKIP_INSTALL_RUN: '1',
      CFSMX_TEST_OS: 'Linux',
      CFSMX_TEST_ARCH: 'x86_64',
      CFSMX_GITHUB_BASE: mock.baseUrl,
      CFSMX_GITHUB_API_BASE: mock.baseUrl,
      CFSMX_FALLBACK_MIRRORS: '',
      CFSMX_RETRY_MAX: '1',
      CFSMX_RETRY_SLEEP_SEC: '0'
    }
  });
  assert.equal(truncRes.status, 1, 'truncated <20B ELF must be rejected');
  assert.match(truncRes.stderr, /未通过 linux\/amd64 可执行文件魔数校验/);
  assert.equal(existsSync(join(truncBinDir, 'cfsmx-agent')), false);
});

test('install-agent.ps1 implements Scheme A multi-mirror failover, PS 5.1 -UserAgent, -Mirror normalization, .prev overwrite safety, and zero private domains', () => {
  const rawBytes = readFileSync(ps1Path);
  assert.equal(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf, true, 'install-agent.ps1 must preserve UTF-8 BOM for Windows PS 5.1');
  const ps1 = rawBytes.toString('utf8');
  assert.match(ps1, /tanpengsccd\/cfsmx-agent/);
  assert.match(ps1, /https:\/\/gh-proxy\.org/);
  assert.match(ps1, /https:\/\/hk\.gh-proxy\.org/);
  assert.match(ps1, /0x4D\s*-and\s*\$buf\[1\]\s*-eq\s*0x5A/);
  assert.match(ps1, /Get-FileHash\s+-LiteralPath\s+\$binStage\s+-Algorithm\s+SHA256/);
  assert.match(ps1, /checksums\.txt/);
  assert.match(ps1, /cfsmx-agent-windows-amd64\.exe/);
  assert.match(ps1, /cfsmx-agent-windows-arm64\.exe/);
  assert.match(ps1, /-Mirror/);
  assert.match(ps1, /-InstallGhProxy/);
  assert.match(ps1, /-Channel/);
  assert.match(ps1, /Move-Item/);
  // P0-1 regression: PS 5.1 forbids setting User-Agent inside -Headers; must use native -UserAgent
  assert.match(ps1, /Invoke-WebRequest[^\n]*-UserAgent\s+'cfsmx-installer\/2\.0'/);
  assert.doesNotMatch(ps1, /-Headers\s*@\{[^}]*User-Agent/i, 'must never pass User-Agent inside -Headers (breaks PowerShell 5.1)');
  // P1-1 / P1-2 / P1-3 / P2-2 static guards
  assert.match(ps1, /IsDirect\s*=\s*\$true/);
  assert.match(ps1, /if\s*\(\$cand\.IsDirect\)/);
  assert.match(ps1, /\$allowDownloadFlags\s*=\s*\(\$ActionName\s*-eq\s*'install'\s*-or\s*\$ActionName\s*-eq\s*'update'\)/);
  assert.match(ps1, /cfsmx-agent\.exe\.prev/);
  assert.match(ps1, /Stop-Service/);
  const allowedHosts = new Set([
    'github.com',
    'api.github.com',
    'raw.githubusercontent.com',
    'gh-proxy.org',
    'hk.gh-proxy.org'
  ]);
  for (const [label, src] of [['install-agent.ps1', ps1], ['install-agent.sh', readFileSync(shPath, 'utf8')]]) {
    const urls = src.match(/https?:\/\/[A-Za-z0-9._-]+/g) || [];
    assert.ok(urls.length > 0, `${label} should declare upstream/mirror URLs`);
    for (const u of urls) {
      const host = new URL(u).hostname;
      assert.ok(allowedHosts.has(host), `${label} contains unexpected hardcoded host: ${host}`);
    }
  }
});

test('command generator supports --channel=beta and --mirror while LICENSE and bilingual READMEs align with MIT-NC', () => {
  const host = 'https://panel.example.com';
  const linuxBeta = buildCustomInstallCommand({
    host,
    serverId: 'srv-1',
    secret: 'demo_secret_placeholder',
    channel: 'beta',
    mirror: 'https://gh-proxy.org'
  });
  assert.match(linuxBeta, /--mirror='https:\/\/gh-proxy\.org'/);
  assert.match(linuxBeta, /--channel=beta/);

  const winBeta = buildAutoDiscoveryInstallCommand({
    host,
    targetOs: 'windows',
    secret: 'demo_secret_placeholder',
    channel: 'beta',
    mirror: 'https://gh-proxy.org'
  });
  assert.match(winBeta, /--mirror='https:\/\/gh-proxy\.org'/);
  assert.match(winBeta, /--channel='beta'/);

  const dockerBeta = buildCustomInstallCommand({
    host,
    targetOs: 'docker',
    serverId: 'srv-1',
    secret: 'demo_secret_placeholder',
    channel: 'beta'
  });
  assert.match(dockerBeta, /ghcr\.io\/tanpengsccd\/cfsmx-agent:beta/);

  const license = readFileSync(resolve(root, 'LICENSE'), 'utf8');
  assert.match(license, /MIT Non-Commercial License \(MIT-NC\)/);
  assert.match(license, /Copyright \(c\) 2026 tanpengsccd/);
  assert.match(license, /Copyright \(c\) 2026 huilang-me/);

  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');

  const readmeZh = readFileSync(resolve(root, 'README.md'), 'utf8');
  const readmeEn = readFileSync(resolve(root, 'README_EN.md'), 'utf8');
  assert.match(readmeZh, /License-MIT--NC/);
  assert.match(readmeZh, /MIT-NC 许可/);
  assert.match(readmeZh, /tanpengsccd\/cfsmx-agent/);
  assert.match(readmeEn, /License-MIT--NC/);
  assert.match(readmeEn, /MIT-NC License/);
  assert.match(readmeEn, /tanpengsccd\/cfsmx-agent/);
});
