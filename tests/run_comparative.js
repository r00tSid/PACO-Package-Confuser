/*
 * E4 comparative evaluation: PACO v3.2 vs confused v0.5 on the 144-entry
 * stratified corpus derived from the 14 public manifests behind the survey.
 *
 * Target ground truth is an independent live registry probe (official npm,
 * PyPI and RubyGems APIs), with declaration-source classification:
 *   - positive (registry_absent exposure): registry declaration + HTTP 404
 *   - negative: published, removed/unpublished, inconclusive, or non-registry
 * Non-registry declarations are reported separately as a false-positive check.
 *
 * Outputs:
 *   results/ground_truth.json
 *   results/comparative_predictions.json
 *   results/comparative.json
 *   results/confused_runs/{npm,pip,rubygems}.txt
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('../core.js');
const H = require('./lib/harness.js');
const { SOURCES, FINDINGS } = require('./build_comparative_corpus.js');

const RESULT_DIR = path.join(__dirname, 'results');
const CONFUSED = path.join(__dirname, 'tools', 'confused', 'confused');
const CORPUS = path.join(__dirname, 'corpus');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function pct(x, d = 1) { return (100 * x).toFixed(d) + '%'; }

function apiUrl(eco, name) {
  if (eco === 'npm') return 'https://registry.npmjs.org/' + name;
  if (eco === 'pypi') return 'https://pypi.org/pypi/' + C.normalizeName('pypi', name) + '/json';
  return 'https://rubygems.org/api/v1/gems/' + encodeURIComponent(name) + '.json';
}

async function probeOnce(eco, name) {
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 20000);
  try {
    const res = await fetch(apiUrl(eco, name), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'accept': 'application/json, */*;q=0.5',
        'user-agent': 'PACO-research-comparative/1.0 (academic measurement; 2026-12-26)'
      }
    });
    const text = await res.text();
    return { status: res.status, text, retryAfter: res.headers.get('retry-after') };
  } catch (e) {
    return { status: null, error: e.name === 'AbortError' ? 'timeout' : (e.message || 'network_error'), text: '' };
  } finally {
    clearTimeout(timer);
  }
}

async function liveProbe(eco, name) {
  let attempts = 0;
  let last = null;
  for (let attempt = 0; attempt <= 2; attempt++) {
    attempts++;
    const r = await probeOnce(eco, name);
    last = { status: r.status, text: r.text, error: r.error || null, retryAfter: r.retryAfter || null };
    const retryable = r.status === null || r.status === 429 || r.status >= 500;
    if (!retryable) break;
    if (attempt < 2) {
      let wait = 700 * Math.pow(2, attempt);
      if (r.retryAfter) {
        const ra = C.parseRetryAfter(r.retryAfter);
        if (ra != null) wait = Math.min(ra, 10000);
      }
      await sleep(wait);
    }
  }
  const out = { eco, name, httpStatus: last.status, error: last.error, attempts, probeTime: new Date().toISOString() };
  if (last.status === 404) {
    out.registryState = 'registry_absent';
    if (eco === 'ruby') {
      // RubyGems returns 404 from its JSON API for a gem whose versions were
      // all yanked, while /gems/<name> can return a 200 page saying so.
      let html = null;
      for (let a = 0; a < 3; a++) {
        const controller = new AbortController();
        const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 20000);
        try {
          const hres = await fetch('https://rubygems.org/gems/' + encodeURIComponent(name), {
            redirect: 'follow', signal: controller.signal,
            headers: { 'accept': 'text/html', 'user-agent': 'PACO-research-comparative/1.0 (academic measurement; 2026-12-26)' }
          });
          const body = await hres.text();
          html = { status: hres.status, body };
          break;
        } catch (e) {
          html = { status: null, body: '', error: e.name === 'AbortError' ? 'timeout' : (e.message || 'network_error') };
          if (a < 2) await sleep(700 * Math.pow(2, a));
        } finally { clearTimeout(timer); }
      }
      if (html && html.status === 200 && /This gem is not currently hosted on RubyGems\.org/i.test(html.body)) {
        out.registryState = 'removed';
        out.rubyHtmlStatus = 200;
        out.removedEvidence = 'ruby_html_not_hosted';
      } else {
        out.rubyHtmlStatus = html ? html.status : null;
      }
    }
  } else if (last.status === 200) {
    let json = null;
    try { json = JSON.parse(last.text); } catch (e) {}
    if (eco === 'npm') {
      if (!json || typeof json !== 'object' || Array.isArray(json)) out.registryState = 'inconclusive';
      else if (json.time && typeof json.time === 'object' && json.time.unpublished) out.registryState = 'removed';
      else out.registryState = 'published';
    } else if (eco === 'pypi') {
      out.registryState = (json && typeof json === 'object' && !Array.isArray(json)) ? 'published' : 'inconclusive';
    } else {
      out.registryState = (json && typeof json === 'object' && !Array.isArray(json)) ? 'published' : 'inconclusive';
    }
  } else {
    out.registryState = 'inconclusive';
  }
  return out;
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(concurrency, items.length); w++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function confusedFlags(eco, filePath, outFile) {
  const args = eco === 'npm' ? ['-l', 'npm', '-v', filePath]
    : eco === 'pypi' ? ['-l', 'pip', '-v', filePath]
    : ['-l', 'rubygems', '-v', filePath];
  const t0 = Date.now();
  const r = spawnSync(CONFUSED, args, { encoding: 'utf8', timeout: 600000, maxBuffer: 32 * 1024 * 1024 });
  const wallMs = Date.now() - t0;
  const stdout = r.stdout || '';
  const stderr = r.stderr || '';
  const clean = stdout.replace(/\x1b\[[0-9;]*m/g, '');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, clean + (stderr ? '\n--- STDERR ---\n' + stderr : ''));
  const flags = [];
  for (const line of clean.split(/\r?\n/)) {
    const m = line.match(/^\s*\[!\]\s+(.+?)\s*$/);
    if (m) flags.push(m[1]);
  }
  const checking = clean.split(/\r?\n/).filter((l) => /^Checking:/.test(l));
  const transientLines = clean.split(/\r?\n/).filter((l) => /\[W\] Error when trying to request|connection reset by peer|i\/o timeout/i.test(l));
  return {
    eco, args, exitCode: r.status, signal: r.signal, error: r.error ? String(r.error.message || r.error) : null,
    wallMs, flags, checkingCount: checking.length, stdoutBytes: stdout.length,
    transientWarnings: transientLines.length, transientLines: transientLines.slice(0, 5),
    outputFile: path.relative(path.join(__dirname, '..'), outFile)
  };
}

async function pacoPredictions(entries, ground) {
  const byEco = { npm: 'npm', pypi: 'python', ruby: 'ruby' };
  const files = {
    npm: { path: path.join(CORPUS, 'npm', 'package.json'), filename: 'package.json', eco: 'npm' },
    pypi: { path: path.join(CORPUS, 'python', 'requirements.txt'), filename: 'requirements.txt', eco: 'python' },
    ruby: { path: path.join(CORPUS, 'ruby', 'Gemfile'), filename: 'Gemfile', eco: 'ruby' }
  };
  const out = { results: [], runs: [] };
  for (const eco of ['npm', 'pypi', 'ruby']) {
    const f = files[eco];
    const text = fs.readFileSync(f.path, 'utf8');
    let fetchCount = 0, fetchStatuses = {};
    const wrappedFetch = async (url, opts) => {
      fetchCount++;
      const res = await fetch(url, opts);
      fetchStatuses[res.status] = (fetchStatuses[res.status] || 0) + 1;
      return res;
    };
    const job = new C.ScanJob({
      eco: eco === 'pypi' ? 'pypi' : eco,
      target: 'comparative-corpus/' + f.filename,
      manifests: [{ eco: f.eco, filename: f.filename, sourceFile: 'comparative-corpus/' + f.filename, text }],
      options: { concurrency: 8, timeoutMs: 10000, maxRetries: 2, backoffMs: 500, maxRetryAfterMs: 30000, scopeCheck: true }
    });
    const t0 = Date.now();
    const exported = job.runAll({ fetchImpl: wrappedFetch }).then((res) => ({ res, wallMs: Date.now() - t0 }));
    const result = await exported;
    const outcomes = job.outcomes;
    const nonReg = job.nonRegistry;
    const ecoEntries = entries.filter((e) => e.eco === eco);
    let matched = 0;
    for (const e of ecoEntries) {
      let pred, record;
      if (e.source === 'non_registry') {
        const nr = nonReg.find((x) => x.name === e.name);
        pred = 'non_registry';
        record = { found: !!nr, hint: nr ? nr.hint : null };
      } else {
        const o = outcomes.find((x) => x.name === e.lookupName || x.name === e.name);
        pred = o ? o.state : 'missing';
        record = o ? {
          found: true, httpStatus: o.httpStatus, attempts: o.attempts, error: o.error,
          triage: o.triage, scopeOwnership: o.scopeOwnership, contextHints: o.contextHints
        } : { found: false };
      }
      if (record.found) matched++;
      out.results.push({
        eco, id: e.key, name: e.name, source: e.source, finding: !!e.finding,
        tool: 'paco_v3.2', predState: pred, predPositive: pred === 'registry_absent', ...record
      });
    }
    out.runs.push({
      eco, wallMs: result.wallMs, fetchRequests: fetchCount, fetchStatuses,
      counts: result.res.counts, declarations: result.res.declarations,
      improved: result.res.improved || null
    });
  }
  return out;
}

function confusedPredictions(entries, runSummaries) {
  const results = [];
  for (const run of runSummaries) {
    const eco = run.eco;
    const norms = new Set(run.flags.map((n) => (eco === 'pypi' ? C.normalizeName('pypi', n) : n)));
    for (const e of entries.filter((x) => x.eco === eco)) {
      const lookup = e.lookupName || e.name;
      const norm = eco === 'pypi' ? C.normalizeName('pypi', lookup) : lookup;
      const flagged = norms.has(norm);
      results.push({
        eco, id: e.key, name: e.name, source: e.source, finding: !!e.finding,
        tool: 'confused_v0.5', flagged, predState: flagged ? 'registry_absent' : 'not_flagged',
        predPositive: flagged
      });
    }
  }
  // account for flags not matching any declaration (diagnostic)
  const unmatched = [];
  for (const run of runSummaries) {
    const ids = new Set(entries.filter((x) => x.eco === run.eco).map((e) => e.lookupName || e.name));
    for (const f of run.flags) {
      const n = run.eco === 'pypi' ? C.normalizeName('pypi', f) : f;
      if (!ids.has(n)) unmatched.push({ eco: run.eco, flag: f });
    }
  }
  return { results, unmatched };
}

function computeMetrics(rows) {
  const truth = rows.map((r) => r.gtPositive ? 'positive' : 'negative');
  const pred = rows.map((r) => r.predPositive ? 'positive' : 'negative');
  const m = H.binaryMetrics(truth, pred, 'positive');
  const nPos = m.tp + m.fn, nNeg = m.tn + m.fp;
  const bootstrapF1 = H.bootstrapCI(rows, (sample) => {
    const mm = H.binaryMetrics(sample.map((r) => r.gtPositive ? 'positive' : 'negative'), sample.map((r) => r.predPositive ? 'positive' : 'negative'), 'positive');
    return mm.f1;
  }, { resamples: 4000, seed: 20261226 });
  return {
    n: rows.length, positives: nPos, negatives: nNeg,
    tp: m.tp, fp: m.fp, fn: m.fn, tn: m.tn,
    precision: m.precision, precisionCI: H.wilson(m.tp, m.tp + m.fp),
    recall: m.recall, recallCI: H.wilson(m.tp, m.tp + m.fn),
    f1: m.f1, f1CI_bootstrap: bootstrapF1,
    specificity: m.specificity, specificityCI: H.wilson(m.tn, m.tn + m.fp),
    fpr: m.fpr, fprCI: H.wilson(m.fp, m.fp + m.tn),
    fnr: m.fnr, fnrCI: H.wilson(m.fn, m.fn + m.tp),
    accuracy: m.accuracy, accuracyCI: H.wilson(m.tp + m.tn, rows.length)
  };
}

(async () => {
  fs.mkdirSync(RESULT_DIR, { recursive: true });
  const corpus = JSON.parse(fs.readFileSync(path.join(CORPUS, 'corpus.json'), 'utf8'));
  const entries = corpus.entries;
  if (entries.length !== 144) throw new Error('unexpected corpus size ' + entries.length);

  /* 1. Independent live ground truth */
  console.log('=== Probing official registries for 144 declarations ===');
  const gtRows = await runPool(entries, 6, async (e) => {
    const p = await liveProbe(e.eco, e.lookupName || e.name);
    return Object.assign({ id: e.key, eco: e.eco, name: e.name, source: e.source, finding: !!e.finding }, p);
  });
  const gtByKey = new Map(gtRows.map((g) => [g.id, g]));
  for (const e of entries) {
    const g = gtByKey.get(e.key);
    e.registryState = g.registryState;
    e.httpStatus = g.httpStatus;
    e.probeAttempts = g.attempts;
    e.gtClass = e.source === 'non_registry' ? 'non_registry' : g.registryState;
    e.gtPositive = e.source === 'registry' && g.registryState === 'registry_absent';
  }
  const gtSummary = {
    generatedAt: new Date().toISOString(),
    total: gtRows.length,
    states: gtRows.reduce((a, g) => { a[g.registryState] = (a[g.registryState] || 0) + 1; return a; }, {}),
    registryStatesByEco: {},
    targetPositives: entries.filter((e) => e.gtPositive).length,
    bySource: entries.reduce((a, e) => { a[e.source] = (a[e.source] || 0) + 1; return a; }, {}),
    rows: gtRows
  };
  for (const eco of ['npm', 'pypi', 'ruby']) {
    const rows = entries.filter((e) => e.eco === eco && e.source === 'registry');
    gtSummary.registryStatesByEco[eco] = rows.reduce((a, e) => { a[e.registryState] = (a[e.registryState] || 0) + 1; return a; }, {});
  }
  fs.writeFileSync(path.join(RESULT_DIR, 'ground_truth.json'), JSON.stringify(gtSummary, null, 2));
  console.log('ground truth states:', JSON.stringify(gtSummary.states), 'target positives:', gtSummary.targetPositives);
  for (const eco of ['npm', 'pypi', 'ruby']) console.log(' ', eco, JSON.stringify(gtSummary.registryStatesByEco[eco]));

  /* 2. PACO v3.2 live run */
  console.log('=== Running PACO v3.2 ===');
  const paco = await pacoPredictions(entries, gtByKey);
  for (const r of paco.runs) console.log('PACO', r.eco, 'wallMs', r.wallMs, 'requests', r.fetchRequests, 'counts', JSON.stringify(r.counts));

  /* 3. confused v0.5 runs. Retry if the network layer logs a transient
   * connection error, so the primary table measures classification logic
   * rather than a one-off TCP reset (the event is kept in attempts[]). */
  console.log('=== Running confused v0.5 ===');
  const confusedSpecs = [
    { eco: 'npm', file: path.join(CORPUS, 'npm', 'package.json'), out: 'npm.txt' },
    { eco: 'pypi', file: path.join(CORPUS, 'python', 'requirements.txt'), out: 'pip.txt' },
    { eco: 'ruby', file: path.join(CORPUS, 'ruby', 'Gemfile.lock'), out: 'rubygems.txt' }
  ];
  const runs = [];
  for (const spec of confusedSpecs) {
    const attempts = [];
    let chosen = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (attempt > 1) await sleep(4000);
      const rawOut = path.join(RESULT_DIR, 'confused_runs', spec.out.replace(/\.txt$/, `_attempt${attempt}.txt`));
      const r = confusedFlags(spec.eco, spec.file, rawOut);
      attempts.push({ attempt, wallMs: r.wallMs, flags: r.flags, exitCode: r.exitCode, transientWarnings: r.transientWarnings, transientLines: r.transientLines });
      if (!chosen || r.transientWarnings < chosen.transientWarnings) chosen = r;
      if (r.transientWarnings === 0) { chosen = r; break; }
    }
    const finalOut = path.join(RESULT_DIR, 'confused_runs', spec.out);
    fs.copyFileSync(path.join(__dirname, '..', chosen.outputFile), finalOut);
    chosen.outputFile = path.relative(path.join(__dirname, '..'), finalOut);
    chosen.attempts = attempts;
    chosen.transientClean = chosen.transientWarnings === 0;
    runs.push(chosen);
  }
  for (const r of runs) console.log('confused', r.eco, 'attempts', r.attempts.length, 'clean', r.transientClean, 'exit', r.exitCode, 'wallMs', r.wallMs, 'flags', r.flags.length, JSON.stringify(r.flags));

  const confused = confusedPredictions(entries, runs);

  /* 4. Merge predictions with ground truth */
  const combined = [];
  const pacoRows = [];
  const confusedRows = [];
  for (const e of entries) {
    const p = paco.results.find((r) => r.id === e.key && r.eco === e.eco);
    const c = confused.results.find((r) => r.id === e.key && r.eco === e.eco);
    if (!p || !c) throw new Error('missing prediction for ' + e.key);
    const base = {
      id: e.key, eco: e.eco, name: e.name, lookupName: e.lookupName,
      source: e.source, hint: e.hint || null, finding: !!e.finding, stratum: e.stratum,
      gtClass: e.gtClass, gtPositive: e.gtPositive, httpStatus: e.httpStatus,
      registryState: e.registryState
    };
    const pr = Object.assign({}, base, {
      tool: 'paco_v3.2', matchedInScan: !!p.found, predState: p.predState,
      predPositive: p.predPositive, triage: p.triage || null, scopeOwnership: p.scopeOwnership || null
    });
    const cr = Object.assign({}, base, {
      tool: 'confused_v0.5', flagged: !!c.flagged, predState: c.predState,
      predPositive: c.predPositive
    });
    pacoRows.push(pr);
    confusedRows.push(cr);
    combined.push({ paco: pr, confused: cr });
  }

  function buildEval(rows) {
    const overall = computeMetrics(rows);
    const perEco = {};
    for (const eco of ['npm', 'pypi', 'ruby']) perEco[eco] = computeMetrics(rows.filter((r) => r.eco === eco));
    const nonReg = rows.filter((r) => r.source === 'non_registry');
    const registry = rows.filter((r) => r.source === 'registry');
    const findings = rows.filter((r) => r.finding);
    const findingsReg = rows.filter((r) => r.finding && r.source === 'registry');
    const positives = rows.filter((r) => r.gtPositive);
    return {
      overall,
      perEco,
      nonRegistry: { total: nonReg.length, flagged: nonReg.filter((r) => r.predPositive).length, rows: nonReg.map((r) => ({ id: r.id, name: r.name, predPositive: r.predPositive, predState: r.predState })) },
      registryOnly: computeMetrics(registry),
      surveyFindings: {
        total: findings.length,
        registryAbsentPositives: findingsReg.length,
        tp: findingsReg.filter((r) => r.predPositive).length,
        fn: findingsReg.filter((r) => !r.predPositive).length,
        nonRegistryFlagged: findings.filter((r) => r.source === 'non_registry' && r.predPositive).map((r) => r.id)
      },
      positives: positives.map((r) => ({ id: r.id, name: r.name, eco: r.eco, finding: r.finding, stratum: r.stratum, predPositive: r.predPositive, predState: r.predState }))
    };
  }

  const pacoEval = buildEval(pacoRows);
  const confusedEval = buildEval(confusedRows);

  const summary = {
    generatedAt: new Date().toISOString(),
    pacoVersion: C.VERSION,
    corpus: {
      total: entries.length,
      perEco: { npm: entries.filter((e) => e.eco === 'npm').length, pypi: entries.filter((e) => e.eco === 'pypi').length, ruby: entries.filter((e) => e.eco === 'ruby').length },
      findingsUnique: entries.filter((e) => e.finding).length,
      findingOccurrences: corpus.findingOccurrences,
      sourceCounts: { registry: entries.filter((e) => e.source === 'registry').length, nonRegistry: entries.filter((e) => e.source === 'non_registry').length },
      gtPositives: entries.filter((e) => e.gtPositive).length,
      gtClassCounts: entries.reduce((a, e) => { a[e.gtClass] = (a[e.gtClass] || 0) + 1; return a; }, {})
    },
    groundTruth: { file: 'results/ground_truth.json', targetDefinition: 'registry-sourced declaration with independent live probe HTTP 404', nonRegistryHandling: 'non-registry declarations are outside the registry-resolution target; incorrectly flagging them is a false positive in the binary table' },
    paco: pacoEval,
    confused: confusedEval,
    runs: {
      paco: paco.runs,
      confused: runs.map((r) => Object.assign({}, r, { flags: r.flags }))
    },
    confusedUnmatched: confused.unmatched
  };

  fs.writeFileSync(path.join(RESULT_DIR, 'comparative_predictions.json'), JSON.stringify({ paco: pacoRows, confused: confusedRows }, null, 2));
  fs.writeFileSync(path.join(RESULT_DIR, 'comparative.json'), JSON.stringify(summary, null, 2));

  console.log('\n=== Comparative results ===');
  for (const [name, ev] of [['PACO v3.2', pacoEval], ['confused v0.5', confusedEval]]) {
    const m = ev.overall;
    console.log(`${name.padEnd(14)} TP=${m.tp} FP=${m.fp} FN=${m.fn} TN=${m.tn} P=${pct(m.precision)} R=${pct(m.recall)} F1=${pct(m.f1)} Spec=${pct(m.specificity)} FPR=${pct(m.fpr)} FNR=${pct(m.fnr)}`);
    for (const eco of ['npm', 'pypi', 'ruby']) {
      const x = ev.perEco[eco];
      console.log(`  ${eco.padEnd(4)} TP=${x.tp} FP=${x.fp} FN=${x.fn} TN=${x.tn} P=${pct(x.precision)} R=${pct(x.recall)} F1=${pct(x.f1)}`);
    }
    console.log(`  non-registry flagged ${ev.nonRegistry.flagged}/${ev.nonRegistry.total}; survey findings registry TP ${ev.surveyFindings.tp}/${ev.surveyFindings.registryAbsentPositives}; non-reg flagged findings ${JSON.stringify(ev.surveyFindings.nonRegistryFlagged)}`);
  }
  console.log('unmatched confused flags:', JSON.stringify(confused.unmatched));
  console.log('total confused wall ms:', runs.reduce((a, r) => a + r.wallMs, 0), 'paco wall ms:', paco.runs.reduce((a, r) => a + r.wallMs, 0));
})().catch((e) => { console.error(e); process.exit(1); });
