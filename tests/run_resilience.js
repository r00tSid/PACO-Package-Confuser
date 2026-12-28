/*
 * PACO v3.2 client robustness and persistence tests.
 * Measures real elapsed times for timeout, retry, Retry-After, malformed
 * responses, and serialises/resumes an interrupted ScanJob between batches.
 *
 * Output: results/resilience.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../core.js');
const H = require('./lib/harness.js');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

(async () => {
  /* ---------------- Part 1: client behaviour ---------------- */
  const scenarios = {
    'npm:case-timeout-no-retry': [{ hang: true }],
    'npm:case-timeout-exhausted': [{ hang: true }],
    'npm:case-503-recover': [{ status: 503 }, { status: 200, kind: 'published' }],
    'npm:case-429-retry-after': [{ status: 429, retryAfter: 1 }, { status: 200, kind: 'published' }],
    'npm:case-429-cap': [{ status: 429, retryAfter: 120 }, { status: 200, kind: 'published' }],
    'npm:case-reset-recover': [{ reset: true }, { status: 200, kind: 'published' }],
    'npm:case-503-exhausted': [{ status: 503 }],
    'npm:case-403': [{ status: 403 }],
    'npm:case-malformed-json': [{ status: 200, body: '{"oops":' }],
    'npm:case-404': [{ status: 404 }],
    'npm:case-removed': [{ status: 200, kind: 'removed' }],
    'ruby:case-truncated': [{ status: 200, body: '<html>short' }],
    'ruby:case-404': [{ status: 404 }],
    'ruby:case-removed-page': [{ status: 200, body: '<html><body><p>This gem is not currently hosted on RubyGems.org. Yanked versions of this gem may already exist.</p></body></html>' }],
    'ruby:case-removed-json': [{ status: 200, kind: 'removed' }]
  };
  const mock = H.createMockRegistry(scenarios, {
    search: { '@paco-owned': { objects: [{ package: { name: '@paco-owned/example' } }] } }
  });
  const { url } = await mock.listen();

  const cases = [
    {
      id: 'timeout_no_retry', eco: 'npm', name: 'case-timeout-no-retry',
      opts: { timeoutMs: 250, maxRetries: 0, backoffMs: 40 },
      expected: { state: 'inconclusive', error: 'timeout', attempts: 1, minElapsed: 240, maxElapsed: 1500 }
    },
    {
      id: 'timeout_exhausted', eco: 'npm', name: 'case-timeout-exhausted',
      opts: { timeoutMs: 150, maxRetries: 2, backoffMs: 40 },
      expected: { state: 'inconclusive', error: 'timeout', attempts: 3, minElapsed: 500, maxElapsed: 2500 }
    },
    {
      id: 'transient_503_recover', eco: 'npm', name: 'case-503-recover',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 60 },
      expected: { state: 'published', error: null, attempts: 2, minElapsed: 50, maxElapsed: 1500 }
    },
    {
      id: 'transient_429_retry_after_1s', eco: 'npm', name: 'case-429-retry-after',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 20 },
      expected: { state: 'published', error: null, attempts: 2, minElapsed: 950, maxElapsed: 3000, usedRetryAfter: true, minWait: 950 }
    },
    {
      id: 'retry_after_capped', eco: 'npm', name: 'case-429-cap',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 20, maxRetryAfterMs: 300 },
      expected: { state: 'published', error: null, attempts: 2, minElapsed: 280, maxElapsed: 1500, usedRetryAfter: true, minWait: 290, maxWait: 700 }
    },
    {
      id: 'connection_reset_recover', eco: 'npm', name: 'case-reset-recover',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'published', error: null, attempts: 2, minElapsed: 40, maxElapsed: 1500 }
    },
    {
      id: '503_exhausted', eco: 'npm', name: 'case-503-exhausted',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'inconclusive', error: 'http_503', attempts: 3, minElapsed: 140, maxElapsed: 1500, minWait: 140 }
    },
    {
      id: '403_non_retryable', eco: 'npm', name: 'case-403',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'inconclusive', error: 'http_403', attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'malformed_json_200', eco: 'npm', name: 'case-malformed-json',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'inconclusive', error: 'malformed_json', attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'not_found_404', eco: 'npm', name: 'case-404',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'registry_absent', error: null, attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'unpublished_200', eco: 'npm', name: 'case-removed',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'removed', error: null, attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'ruby_truncated_body', eco: 'ruby', name: 'case-truncated',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'inconclusive', error: 'empty_or_truncated_body', attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'ruby_404', eco: 'ruby', name: 'case-404',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'registry_absent', error: null, attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'ruby_yanked_html', eco: 'ruby', name: 'case-removed-page',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'removed', error: null, attempts: 1, minElapsed: 0, maxElapsed: 500 }
    },
    {
      id: 'ruby_removed_json', eco: 'ruby', name: 'case-removed-json',
      opts: { timeoutMs: 1000, maxRetries: 2, backoffMs: 50 },
      expected: { state: 'removed', error: null, attempts: 1, minElapsed: 0, maxElapsed: 500 }
    }
  ];

  const results = [];
  for (const c of cases) {
    const t0 = Date.now();
    const r = await C.checkPackage(Object.assign({
      eco: c.eco, name: c.name, fetchImpl: fetch, endpointBase: url
    }, c.opts));
    const wall = Date.now() - t0;
    const exp = c.expected;
    const checks = {
      state: r.state === exp.state,
      error: r.error === exp.error,
      attempts: r.attempts === exp.attempts,
      elapsed: wall >= exp.minElapsed && wall <= exp.maxElapsed,
      elapsedReported: r.elapsedMs >= exp.minElapsed - 30 && r.elapsedMs <= exp.maxElapsed + 200
    };
    if (exp.usedRetryAfter != null) checks.usedRetryAfter = r.usedRetryAfter === exp.usedRetryAfter;
    if (exp.minWait != null) checks.wait = r.waitMs >= exp.minWait;
    if (exp.maxWait != null) checks.waitMax = r.waitMs <= exp.maxWait;
    results.push({
      id: c.id, eco: c.eco, name: c.name, options: c.opts, expected: exp,
      actual: {
        state: r.state, label: r.label, error: r.error, attempts: r.attempts,
        httpStatus: r.httpStatus, elapsedMs: r.elapsedMs, wallMs: wall,
        waitMs: r.waitMs, usedRetryAfter: r.usedRetryAfter
      },
      checks, pass: Object.values(checks).every(Boolean)
    });
  }

  // Scope ownership hint checks
  const scopeOwned = await C.checkScopeOwnership('@paco-owned', { fetchImpl: fetch, endpointBase: url, timeoutMs: 1000 });
  const scopeUnclaimed = await C.checkScopeOwnership('@paco-unclaimed', { fetchImpl: fetch, endpointBase: url, timeoutMs: 1000 });
  const scopeChecks = {
    owned: scopeOwned.ownership === 'owned',
    unclaimed: scopeUnclaimed.ownership === 'unclaimed'
  };

  // Pure Retry-After parsing checks
  const nowRef = Date.parse('2026-12-26T12:00:00Z');
  const retryAfterParse = {
    seconds: C.parseRetryAfter('2', nowRef),
    zero: C.parseRetryAfter('0', nowRef),
    httpDate: C.parseRetryAfter('Sat, 26 Dec 2026 12:00:05 GMT', nowRef),
    invalid: C.parseRetryAfter('soon', nowRef),
    missing: C.parseRetryAfter(null, nowRef)
  };

  await mock.close();

  /* ---------------- Part 2: persistence / resume ---------------- */
  const N = 120;
  const persistScenarios = {};
  for (let i = 0; i < N; i++) {
    const name = `persist-npm-${String(i).padStart(3, '0')}`;
    persistScenarios['npm:' + name] = [{ status: 200, kind: 'published', delayMs: 8 }];
  }
  const pMock = H.createMockRegistry(persistScenarios, {});
  const { url: pUrl } = await pMock.listen();

  const names = Object.keys(persistScenarios).map((k) => k.slice(4));
  const pkg = { name: 'fixture-persistence', version: '1.0.0', dependencies: {} };
  for (const n of names) pkg.dependencies[n] = '^1.0.0';
  const job = new C.ScanJob({
    eco: 'npm', target: 'mock://persistence',
    manifests: [{ eco: 'npm', filename: 'package.json', sourceFile: 'persistence/package.json', text: JSON.stringify(pkg) }],
    options: { concurrency: 8, timeoutMs: 2000, maxRetries: 1, backoffMs: 20, scopeCheck: false }
  });

  const phases = [];
  let snapshot;
  // phase 1: 40 items then simulate worker kill
  let p1 = await job.runBatch(40, { fetchImpl: fetch, endpointBase: pUrl });
  snapshot = JSON.parse(JSON.stringify(job.snapshot()));
  phases.push({ phase: 'before_kill_1', processed: p1.processed, nextIndex: snapshot.nextIndex, outcomes: snapshot.outcomes.length, snapshotBytes: JSON.stringify(snapshot).length, requests: pMock.stats().totalRequests });
  let resumed1 = C.ScanJob.resume(snapshot);
  // phase 2: another 40 items then kill again
  let p2 = await resumed1.runBatch(40, { fetchImpl: fetch, endpointBase: pUrl });
  snapshot = JSON.parse(JSON.stringify(resumed1.snapshot()));
  phases.push({ phase: 'before_kill_2', processed: p2.processed, nextIndex: snapshot.nextIndex, outcomes: snapshot.outcomes.length, snapshotBytes: JSON.stringify(snapshot).length, requests: pMock.stats().totalRequests });
  let resumed2 = C.ScanJob.resume(snapshot);
  // phase 3: finish remaining
  let p3 = await resumed2.runBatch(200, { fetchImpl: fetch, endpointBase: pUrl });
  phases.push({ phase: 'final', processed: p3.processed, nextIndex: p3.scanned, outcomes: resumed2.outcomes.length, finished: resumed2.finished, requests: pMock.stats().totalRequests });
  const exportData = resumed2.exportResult();
  const pStats = pMock.stats();
  await pMock.close();

  const persistence = {
    totalLookups: N,
    phases,
    requestCount: pStats.totalRequests,
    duplicateRequests: pStats.totalRequests - N,
    outcomeCount: resumed2.outcomes.length,
    finished: resumed2.finished,
    allPublished: resumed2.outcomes.every((o) => o.state === 'published'),
    counts: exportData.counts,
    resumeChecks: {
      snapshotNextIndexFirst: phases[0].nextIndex === 40,
      snapshotNextIndexSecond: phases[1].nextIndex === 80,
      noDuplicateRequests: pStats.totalRequests === N,
      outcomesComplete: resumed2.outcomes.length === N,
      allStatesPreserved: resumed2.outcomes.every((o) => o.state === 'published'),
      searchNotCalled: pStats.searchRequests === 0
    }
  };
  persistence.pass = Object.values(persistence.resumeChecks).every(Boolean);

  const summary = {
    generatedAt: new Date().toISOString(),
    version: C.VERSION,
    client: {
      total: results.length,
      passed: results.filter((r) => r.pass).length,
      cases: results,
      scopeChecks: { actual: { owned: scopeOwned, unclaimed: scopeUnclaimed }, checks: scopeChecks, pass: Object.values(scopeChecks).every(Boolean) },
      retryAfterParse
    },
    persistence,
    requests: mock.stats()
  };

  const outDir = path.join(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'resilience.json'), JSON.stringify(summary, null, 2));

  console.log('=== PACO v3.2 client robustness ===');
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id.padEnd(28)} state=${r.actual.state.padEnd(15)} err=${String(r.actual.error).padEnd(24)} attempts=${r.actual.attempts} wall=${r.actual.wallMs}ms wait=${r.actual.waitMs}ms retryAfter=${r.actual.usedRetryAfter}`);
  }
  console.log(`client ${summary.client.passed}/${summary.client.total}, scope checks ${JSON.stringify(scopeChecks)}`);
  console.log('retryAfterParse', JSON.stringify(retryAfterParse));
  console.log('=== Persistence / resume ===');
  for (const ph of phases) console.log(JSON.stringify(ph));
  console.log('requests', pStats.totalRequests, 'outcomes', resumed2.outcomes.length, 'finished', resumed2.finished, 'pass', persistence.pass);
})().catch((e) => { console.error(e); process.exit(1); });
