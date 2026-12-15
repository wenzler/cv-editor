#!/usr/bin/env node
/**
 * Zero-dependency DOM test runner for the CV editor.
 *
 * Starts a local static server, launches headless Chromium to load
 * tests/harness.html, collects JSON results POSTed back by the harness,
 * prints a summary, and exits non-zero on failure.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TIMEOUT_MS = Number(process.env.CV_TEST_TIMEOUT_MS || 60000);

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return ({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
  })[ext] || 'application/octet-stream';
}

function safeResolve(urlPath) {
  const decoded = decodeURIComponent((urlPath || '/').split('?')[0]);
  const rel = decoded === '/' ? '/tests/harness.html' : decoded;
  const full = path.resolve(ROOT, '.' + rel);
  if (!full.startsWith(ROOT + path.sep) && full !== ROOT) return null;
  return full;
}

function startServer() {
  return new Promise((resolve) => {
    let resultsResolve;
    const resultsPromise = new Promise((r) => { resultsResolve = r; });
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/__test_results__')) {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 5_000_000) req.destroy(); });
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
          res.end('{"ok":true}');
          try { resultsResolve(JSON.parse(body)); } catch (e) { resultsResolve({ _parseError: String(e), raw: body.slice(0, 2000) }); }
        });
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': 'content-type' });
        res.end();
        return;
      }
      const file = safeResolve(req.url || '/');
      if (!file) { res.writeHead(403); res.end('Forbidden'); return; }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('Not found: ' + (req.url || '')); return; }
        res.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-store' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, resultsPromise });
    });
  });
}

function isRunnableBinary(file) {
  try {
    const r = spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0;
  } catch (e) {
    return false;
  }
}

function findExecutable(candidates) {
  for (const c of candidates) {
    if (!c) continue;
    let file = null;
    if (path.isAbsolute(c)) { if (fs.existsSync(c)) file = c; }
    else {
      const r = spawnSync('which', [c], { encoding: 'utf8' });
      if (r.status === 0) file = r.stdout.trim().split(/\n/)[0] || null;
    }
    // Skip binaries that exist but cannot actually run (e.g. snap in a container).
    if (file && isRunnableBinary(file)) return file;
  }
  return null;
}

function findChrome() {
  const env = process.env.CVEDITOR_CHROME || process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  const candidates = [
    env,
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  const cacheBases = [
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    '/home/isolated/.cache/ms-playwright',
  ];
  for (const base of cacheBases) {
    try {
      if (!fs.existsSync(base)) continue;
      for (const entry of fs.readdirSync(base).sort().reverse()) {
        if (!entry.startsWith('chromium')) continue;
        for (const rel of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/chrome', 'chrome-linux64/chrome']) {
          candidates.push(path.join(base, entry, rel));
        }
      }
    } catch {}
  }
  candidates.push('/snap/bin/chromium');
  return findExecutable(candidates);
}

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.error('ERROR: no Chromium/Chrome binary found. Set CVEDITOR_CHROME.');
    process.exit(2);
  }
  const { server, port, resultsPromise } = await startServer();
  const url = `http://127.0.0.1:${port}/tests/harness.html?autorun=1`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cveditor-domtests-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-software-rasterizer',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-default-apps',
    `--user-data-dir=${userDataDir}`,
    url,
  ];
  console.log(`Using Chrome: ${chrome}`);
  console.log(`Server: http://127.0.0.1:${port}/`);
  console.log(`Running: ${url}`);

  let chromeProc;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`ERROR: tests timed out after ${TIMEOUT_MS}ms`);
    try { chromeProc?.kill('SIGKILL'); } catch {}
  }, TIMEOUT_MS);

  const chromeDone = new Promise((resolve) => {
    chromeProc = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    chromeProc.stdout.on('data', (d) => { if (process.env.CV_TEST_VERBOSE) process.stdout.write(d); });
    chromeProc.stderr.on('data', (d) => { err += d.toString(); if (process.env.CV_TEST_VERBOSE) process.stderr.write(d); });
    chromeProc.on('error', (e) => resolve({ error: e, stderr: err }));
    chromeProc.on('close', (code, signal) => resolve({ code, signal, stderr: err }));
  });

  let results;
  try {
    results = await Promise.race([
      resultsPromise,
      chromeDone.then((r) => ({ _chromeExited: r })),
    ]);
    if (results && results._chromeExited && !results.tests) {
      const grace = await Promise.race([resultsPromise, new Promise((r) => setTimeout(() => r(null), 1500))]);
      if (grace && grace.tests) results = grace;
      else {
        clearTimeout(timer);
        console.error('Chrome exited before posting test results.');
        console.error('Chrome exit:', JSON.stringify(results._chromeExited).slice(0, 2000));
        process.exit(2);
      }
    }
  } finally {
    clearTimeout(timer);
    try { chromeProc?.kill('SIGKILL'); } catch {}
    try { server.close(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  printResults(results);
  process.exit(results && results.failed === 0 && !results._parseError ? 0 : 1);
}

function printResults(results) {
  if (results._parseError) {
    console.error('ERROR: failed to parse test results JSON:', results._parseError);
    console.error(results.raw || '');
    return;
  }
  const tests = Array.isArray(results.tests) ? results.tests : [];
  const passed = tests.filter(t => t.pass).length;
  const failed = tests.filter(t => !t.pass).length;
  console.log('\n=== CV Editor DOM Tests ===');
  for (const t of tests) {
    const status = t.pass ? 'PASS' : 'FAIL';
    console.log(`[${status}] ${t.name}${t.durationMs != null ? ` (${t.durationMs}ms)` : ''}`);
    if (!t.pass && t.error) {
      console.log(`  Error: ${t.error}`);
      if (t.stack) console.log(`  ${String(t.stack).split('\n').slice(0, 8).join('\n  ')}`);
    }
  }
  console.log('---');
  console.log(`Total: ${tests.length}  Passed: ${passed}  Failed: ${failed}`);
  if (results.consoleErrors && results.consoleErrors.length) {
    console.log(`Console errors captured: ${results.consoleErrors.length}`);
    for (const e of results.consoleErrors.slice(0, 20)) console.log(`  [console] ${e}`);
  }
  console.log('\nJSON_RESULTS_START');
  console.log(JSON.stringify(results));
  console.log('JSON_RESULTS_END');
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
