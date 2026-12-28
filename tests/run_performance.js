/*
 * PACO v3.2 performance and scalability measurement (local scripted registry).
 * 240 published packages, fixed 25 ms server latency, concurrency 1 / 8 / 40,
 * three trials per setting.
 *
 * Output: results/performance.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../core.js');
const H = require('./lib/harness.js');

const N = 240;
const LATENCY_MS = 25;
const TRIALS = 3;
const CONCURRENCIES = [1, 8, 40];

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

(async () => {
  const scenarios = {};
  const deps = {};
  for (let i = 0; i < N; i++) {
    const name = `perf-npm-${String(i).padStart(3, '0')}`;
    scenarios['npm:' + name] = [{ status: 200, kind: 'published', delayMs: LATENCY_MS }];
    deps[name] = '^1.0.0';
  }
  const manifest = { name: 'fixture-performance', version: '1.0.0', dependencies: deps };
  const mock = H.createMockRegistry(scenarios, {});
  const { url } = await mock.listen();

  const rows = [];
  for (const concurrency of CONCURRENCIES) {
    const trialRows = [];
    for (let t = 0; t < TRIALS; t++) {
      mock.resetStats();
      const job = new C.ScanJob({
        eco: 'npm', target: 'mock://performance',
        manifests: [{ eco: 'npm', filename: 'package.json', sourceFile: 'perf/package.json', text: JSON.stringify(manifest) }],
        options: { concurrency, timeoutMs: 5000, maxRetries: 0, backoffMs: 0, scopeCheck: false }
      });
      const t0 = process.hrtime.bigint();
      await job.runAll({ fetchImpl: fetch, endpointBase: url }, { batchSize: N });
      const t1 = process.hrtime.bigint();
      const wallMs = Number(t1 - t0) / 1e6;
      const lat = job.outcomes.map((o) => o.elapsedMs).sort((a, b) => a - b);
      const stats = mock.stats();
      trialRows.push({
        wallMs: +wallMs.toFixed(2),
        throughput: +(N / (wallMs / 1000)).toFixed(2),
        meanLatencyMs: +(lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(2),
        medianLatencyMs: percentile(lat, 50),
        p95LatencyMs: percentile(lat, 95),
        maxLatencyMs: lat[lat.length - 1],
        requests: stats.totalRequests,
        published: job.outcomes.filter((o) => o.state === 'published').length,
        theoreticalMs: +(N * LATENCY_MS / concurrency).toFixed(1)
      });
    }
    const mean = (key) => +(trialRows.reduce((a, r) => a + r[key], 0) / trialRows.length).toFixed(2);
    const aggregate = {
      concurrency,
      trials: TRIALS,
      wallMs: trialRows.map((r) => r.wallMs),
      meanWallMs: mean('wallMs'),
      meanThroughput: mean('throughput'),
      meanLatencyMs: mean('meanLatencyMs'),
      meanP95Ms: mean('p95LatencyMs'),
      theoreticalMs: trialRows[0].theoreticalMs,
      efficiency: +((trialRows[0].theoreticalMs / mean('wallMs')) * 100).toFixed(1),
      requestsPerTrial: trialRows.map((r) => r.requests),
      allPublished: true
    };
    rows.push(aggregate);
  }

  await mock.close();

  // scaling relative to concurrency 1
  const base = rows[0].meanWallMs;
  for (const r of rows) r.speedupVs1 = +(base / r.meanWallMs).toFixed(2);

  const summary = {
    generatedAt: new Date().toISOString(),
    version: C.VERSION,
    config: { packages: N, latencyMs: LATENCY_MS, trials: TRIALS, concurrencies: CONCURRENCIES, maxRetries: 0 },
    rows
  };
  const outDir = path.join(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'performance.json'), JSON.stringify(summary, null, 2));

  console.log('=== PACO v3.2 performance (240 published packages, 25 ms scripted latency) ===');
  for (const r of rows) {
    console.log(`c=${String(r.concurrency).padStart(2)}  mean wall=${r.meanWallMs} ms (trials ${r.wallMs.join(', ')})  throughput=${r.meanThroughput}/s  meanLat=${r.meanLatencyMs} ms  p95=${r.meanP95Ms} ms  speedup=${r.speedupVs1}x  efficiency=${r.efficiency}%  requests=${r.requestsPerTrial.join('/')}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
