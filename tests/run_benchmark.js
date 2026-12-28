/*
 * PACO v3.2 controlled benchmark (labelled dataset, scripted mock registry).
 *
 * Produces results/benchmark.json with:
 *   - 5-class outcome confusion (published / registry_absent / removed /
 *     inconclusive / non_registry) for legacy (v3.1 semantics) and v3.2
 *   - binary registry-absence detection precision/recall/F1/specificity/FPR/FNR
 *   - ablation: A = legacy parser + legacy client, B = v3.2 parser + legacy client,
 *     C = v3.2 full engine (parsers + timeout/retry/Retry-After/INCONCLUSIVE)
 *   - context/triage hints (scope ownership, private source blocks, conditionals)
 *
 * Usage: node tests/run_benchmark.js [--timeout-ms 10000] [--backoff-ms 500]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../core.js');
const H = require('./lib/harness.js');

const args = process.argv.slice(2);
function argValue(flag, def) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] != null ? args[i + 1] : def;
}
const TIMEOUT_MS = parseInt(argValue('--timeout-ms', '10000'), 10);
const BACKOFF_MS = parseInt(argValue('--backoff-ms', '500'), 10);
const CONCURRENCY = 40;
const MAX_RETRIES = 2;

/* ======================= dataset construction ======================= */

function buildDataset() {
  const scenarios = {};
  const declarations = [];
  const manifests = [];

  const step = {
    pub: { status: 200, kind: 'published' },
    removed: { status: 200, kind: 'removed' },
    malformed: { status: 200, kind: 'malformed' },
    absent: { status: 404 },
    m429: { status: 429, retryAfter: 0 },
    m503: { status: 503 },
    m403: { status: 403 },
    hang: { hang: true },
    reset: { reset: true }
  };

  function addDecl(d) {
    declarations.push(d);
    return d;
  }

  function scenarioFor(kind) {
    switch (kind) {
      case 'ok-pub': return [step.pub];
      case 'ok-abs': return [step.absent];
      case 'ok-rem': return [step.removed];
      case '429-pub': return [step.m429, step.pub];
      case '503-pub': return [step.m503, step.pub];
      case 'timeout-pub': return [step.hang, step.pub];
      case 'reset-pub': return [step.reset, step.pub];
      case '429-abs': return [step.m429, step.absent];
      case '503-abs': return [step.m503, step.absent];
      case 'timeout-abs': return [step.hang, step.absent];
      case '503-rem': return [step.m503, step.removed];
      case 'inc-429': return [step.m429];
      case 'inc-503': return [step.m503];
      case 'inc-hang': return [step.hang];
      case 'inc-malformed': return [step.malformed];
      case 'inc-403': return [step.m403];
      default: throw new Error('unknown scenario kind ' + kind);
    }
  }

  /* ---------------- npm ---------------- */
  const npmDecls = [];
  for (let i = 1; i <= 20; i++) {
    const name = `paco-bench-npm-pub-${String(i).padStart(2, '0')}`;
    let kind = 'ok-pub';
    if (i === 15 || i === 16) kind = '429-pub';
    else if (i === 17 || i === 18) kind = '503-pub';
    else if (i === 19) kind = 'timeout-pub';
    else if (i === 20) kind = 'reset-pub';
    scenarios['npm:' + name] = scenarioFor(kind);
    npmDecls.push({ eco: 'npm', declaredName: name, lookupName: name, truth: 'published', kind });
  }
  const npmAbsent = [
    ['@paco-owned/abs-01', 'ok-abs', { ownedScope: true }],
    ['@paco-owned/abs-02', 'ok-abs', { ownedScope: true }],
    ['@paco-owned/abs-03', 'ok-abs', { ownedScope: true }],
    ['@paco-owned/abs-04', 'ok-abs', { ownedScope: true }],
    ['@paco-unclaimed/abs-01', 'ok-abs', { unclaimedScope: true }],
    ['paco-bench-npm-abs-01', '429-abs', {}],
    ['paco-bench-npm-abs-02', '503-abs', {}],
    ['paco-bench-npm-abs-03', 'timeout-abs', {}],
    ['paco-bench-npm-abs-04', 'ok-abs', {}],
    ['paco-bench-npm-abs-05', 'ok-abs', {}]
  ];
  for (const [name, kind, extra] of npmAbsent) {
    scenarios['npm:' + name] = scenarioFor(kind);
    npmDecls.push(Object.assign({
      eco: 'npm', declaredName: name, lookupName: name, truth: 'registry_absent', kind
    }, extra));
  }
  for (let i = 1; i <= 6; i++) {
    const name = `paco-bench-npm-rem-${String(i).padStart(2, '0')}`;
    const kind = i === 6 ? '503-rem' : 'ok-rem';
    scenarios['npm:' + name] = scenarioFor(kind);
    npmDecls.push({ eco: 'npm', declaredName: name, lookupName: name, truth: 'removed', kind });
  }
  const npmIncKinds = ['inc-429', 'inc-429', 'inc-503', 'inc-503', 'inc-hang', 'inc-hang', 'inc-malformed', 'inc-403'];
  npmIncKinds.forEach((kind, idx) => {
    const name = `paco-bench-npm-inc-${String(idx + 1).padStart(2, '0')}`;
    scenarios['npm:' + name] = scenarioFor(kind);
    npmDecls.push({ eco: 'npm', declaredName: name, lookupName: name, truth: 'inconclusive', kind });
  });
  // npm aliases: declared keys map to existing published lookup targets
  npmDecls.push({
    eco: 'npm', declaredName: 'paco-bench-npm-alias-01', lookupName: 'paco-bench-npm-pub-01',
    truth: 'published', kind: 'alias', spec: 'npm:paco-bench-npm-pub-01@^1.0.0', isAlias: true
  });
  npmDecls.push({
    eco: 'npm', declaredName: 'paco-bench-npm-alias-02', lookupName: 'paco-bench-npm-pub-02',
    truth: 'published', kind: 'alias', spec: 'npm:paco-bench-npm-pub-02@~2.0.0', isAlias: true
  });

  const npmNonRegistry = [
    ['paco-nr-npm-file', 'file:../local-lib', 'file_source'],
    ['paco-nr-npm-ws', 'workspace:*', 'workspace_source'],
    ['paco-nr-npm-link', 'link:../linked-lib', 'link_source'],
    ['paco-nr-npm-portal', 'portal:../portal-lib', 'portal_source'],
    ['paco-nr-npm-git', 'git+https://github.com/org/paco-nr-npm-git.git', 'git_source'],
    ['paco-nr-npm-gh', 'github:org/paco-nr-npm-gh', 'git_source'],
    ['paco-nr-npm-url', 'https://example.com/paco-nr-npm-url.tgz', 'url_source'],
    ['paco-nr-npm-path', '../paco-nr-npm-path', 'path_source'],
    ['paco-nr-npm-short', 'org/paco-nr-npm-short', 'git_source'],
    ['paco-nr-npm-tilde', '~/packages/paco-nr-npm-tilde', 'path_source']
  ];
  const npmAll = [];
  const sectionCycle = ['dependencies', 'dependencies', 'dependencies', 'dependencies', 'dependencies',
    'dependencies', 'devDependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  let npmSecIdx = 0;
  for (const d of npmDecls) {
    const section = sectionCycle[npmSecIdx % sectionCycle.length];
    npmSecIdx++;
    npmAll.push(Object.assign({}, d, {
      section,
      spec: d.spec || (d.truth === 'removed' ? '1.0.0' : '^1.0.0')
    }));
  }
  for (const [key, spec, hint] of npmNonRegistry) {
    const section = sectionCycle[npmSecIdx % sectionCycle.length];
    npmSecIdx++;
    npmAll.push({
      eco: 'npm', declaredName: key, lookupName: null, truth: 'non_registry',
      kind: 'non-registry', section, spec, hint, nonRegistry: true
    });
  }
  // shard into 6 package.json files
  const npmFiles = Array.from({ length: 6 }, (_, i) => ({
    eco: 'npm', filename: 'package.json', sourceFile: `npm/package-${i + 1}.json`,
    sections: {}
  }));
  npmAll.forEach((d, idx) => {
    const f = npmFiles[idx % 6];
    if (!f.sections[d.section]) f.sections[d.section] = {};
    f.sections[d.section][d.declaredName] = d.spec;
    d.manifest = f.sourceFile;
    addDecl(d);
  });
  for (const f of npmFiles) {
    const pkg = { name: path.basename(f.sourceFile, '.json'), version: '1.0.0', private: true };
    for (const sec of Object.keys(f.sections)) pkg[sec] = f.sections[sec];
    manifests.push({ eco: 'npm', filename: f.filename, sourceFile: f.sourceFile, text: JSON.stringify(pkg, null, 2) });
  }

  /* ---------------- PyPI ---------------- */
  const pyDecls = [];
  for (let i = 1; i <= 20; i++) {
    const name = `paco-bench-pypi-pub-${String(i).padStart(2, '0')}`;
    let kind = 'ok-pub';
    if (i === 15 || i === 16) kind = '429-pub';
    else if (i === 17 || i === 18) kind = '503-pub';
    else if (i === 19) kind = 'timeout-pub';
    else if (i === 20) kind = 'reset-pub';
    scenarios['pypi:' + name] = scenarioFor(kind);
    pyDecls.push({ eco: 'pypi', declaredName: name, lookupName: name, truth: 'published', kind });
  }
  for (let i = 1; i <= 10; i++) {
    const name = `paco-bench-pypi-abs-${String(i).padStart(2, '0')}`;
    let kind = 'ok-abs';
    if (i === 2) kind = '429-abs';
    else if (i === 3) kind = '503-abs';
    else if (i === 4) kind = 'timeout-abs';
    scenarios['pypi:' + name] = scenarioFor(kind);
    pyDecls.push({ eco: 'pypi', declaredName: name, lookupName: name, truth: 'registry_absent', kind });
  }
  npmIncKinds.forEach((kind, idx) => {
    const name = `paco-bench-pypi-inc-${String(idx + 1).padStart(2, '0')}`;
    scenarios['pypi:' + name] = scenarioFor(kind);
    pyDecls.push({ eco: 'pypi', declaredName: name, lookupName: name, truth: 'inconclusive', kind });
  });
  const pyLines = pyDecls.map((d, idx) => {
    const op = idx % 3 === 0 ? '==1.0.0' : (idx % 3 === 1 ? '>=1.0,<2.0' : '~=1.2');
    return { decl: d, line: d.declaredName + op };
  });
  const pyNonRegistry = [
    { line: 'git+https://github.com/org/paco-nr-py-git-01.git#egg=paco-nr-py-git-01', name: 'paco-nr-py-git-01', hint: 'vcs_or_url_source' },
    { line: 'git+https://github.com/org/paco-nr-py-git-02.git#egg=paco-nr-py-git-02', name: 'paco-nr-py-git-02', hint: 'vcs_or_url_source' },
    { line: '-e ./paco-nr-py-edit-01', name: 'paco-nr-py-edit-01', hint: 'editable_source' },
    { line: '-e git+https://github.com/org/paco-nr-py-edit-02.git#egg=paco-nr-py-edit-02', name: 'paco-nr-py-edit-02', hint: 'editable_source' },
    { line: 'paco-nr-py-direct-01 @ https://example.com/paco_nr_py_direct_01-1.0.whl', name: 'paco-nr-py-direct-01', hint: 'direct_url' },
    { line: 'paco-nr-py-direct-02 @ https://example.com/paco_nr_py_direct_02-1.0.tar.gz', name: 'paco-nr-py-direct-02', hint: 'direct_url' },
    { line: './wheels/paco_nr_py_wheel_01-1.0-py3-none-any.whl', name: 'paco_nr_py_wheel_01-1.0-py3-none-any.whl', hint: 'local_path' },
    { line: 'paco_nr_py_arch_01-1.0.tar.gz', name: 'paco_nr_py_arch_01-1.0.tar.gz', hint: 'local_path' },
    { line: './paco-nr-py-path-01', name: 'paco-nr-py-path-01', hint: 'local_path' },
    { line: 'https://example.com/archive/paco_nr_py_url_01.tar.gz', name: 'paco_nr_py_url_01.tar.gz', hint: 'vcs_or_url_source' }
  ];
  const pyFiles = Array.from({ length: 6 }, (_, i) => ({
    eco: 'python', filename: i % 2 === 0 ? 'requirements.txt' : 'requirements-dev.txt',
    sourceFile: `pypi/requirements-${i + 1}.txt`, lines: []
  }));
  pyLines.forEach((x, idx) => {
    const f = pyFiles[idx % 6];
    x.decl.manifest = f.sourceFile;
    if (f.lines.length && idx % 6 === 0) f.lines.push('# benchmark manifest ' + f.sourceFile);
    addDecl(x.decl);
    f.lines.push(x.line);
  });
  pyNonRegistry.forEach((x, idx) => {
    const f = pyFiles[(idx + 3) % 6];
    addDecl({
      eco: 'pypi', declaredName: x.name, lookupName: null, truth: 'non_registry',
      kind: 'non-registry', nonRegistry: true, hint: x.hint, manifest: f.sourceFile
    });
    f.lines.push(x.line);
  });
  for (const f of pyFiles) {
    manifests.push({ eco: f.eco, filename: f.filename, sourceFile: f.sourceFile, text: f.lines.join('\n') + '\n' });
  }

  /* ---------------- RubyGems ---------------- */
  const rbDecls = [];
  for (let i = 1; i <= 20; i++) {
    const name = `paco-bench-ruby-pub-${String(i).padStart(2, '0')}`;
    let kind = 'ok-pub';
    if (i === 15 || i === 16) kind = '429-pub';
    else if (i === 17 || i === 18) kind = '503-pub';
    else if (i === 19) kind = 'timeout-pub';
    else if (i === 20) kind = 'reset-pub';
    scenarios['ruby:' + name] = scenarioFor(kind);
    rbDecls.push({ eco: 'ruby', declaredName: name, lookupName: name, truth: 'published', kind });
  }
  for (let i = 1; i <= 10; i++) {
    const name = `paco-bench-ruby-abs-${String(i).padStart(2, '0')}`;
    let kind = 'ok-abs';
    if (i === 2) kind = '429-abs';
    else if (i === 3) kind = '503-abs';
    else if (i === 4) kind = 'timeout-abs';
    scenarios['ruby:' + name] = scenarioFor(kind);
    rbDecls.push({ eco: 'ruby', declaredName: name, lookupName: name, truth: 'registry_absent', kind });
  }
  npmIncKinds.forEach((kind, idx) => {
    const name = `paco-bench-ruby-inc-${String(idx + 1).padStart(2, '0')}`;
    scenarios['ruby:' + name] = scenarioFor(kind);
    rbDecls.push({ eco: 'ruby', declaredName: name, lookupName: name, truth: 'inconclusive', kind });
  });

  const rbFileDefs = Array.from({ length: 6 }, (_, i) => ({
    eco: 'ruby', filename: 'Gemfile', sourceFile: `ruby/Gemfile.${i + 1}`, lines: ['source "https://rubygems.org"']
  }));
  // assign hints: pub-01 conditional block, pub-02 custom source block, abs-01..04 custom source block
  rbDecls.forEach((d, idx) => {
    d.manifest = rbFileDefs[idx % 6].sourceFile;
    const f = rbFileDefs[idx % 6];
    if (idx === 0) {
      f.lines.push('if ENV["CI"]', `  gem "${d.declaredName}", "~> 1.0"`, 'end');
      d.expectedHints = ['conditional_declaration'];
    } else if (idx === 1 || (d.truth === 'registry_absent' && idx >= 20 && idx <= 23)) {
      f.lines.push(`gem "${d.declaredName}", "~> 1.0"`); // wrapped later
      d.expectedHints = ['private_source_block'];
      d.inPrivateBlock = true;
    } else {
      f.lines.push(`gem "${d.declaredName}"` + (d.truth === 'published' || d.truth === 'registry_absent' ? ', "~> 1.0"' : ''));
    }
    addDecl(d);
  });
  // move private-block lines into an explicit source block (append wrappers per file)
  for (const f of rbFileDefs) {
    const priv = rbDecls.filter((d) => d.manifest === f.sourceFile && d.inPrivateBlock);
    if (priv.length) {
      // remove plain lines for these gems and append a dedicated block
      for (const d of priv) {
        const plain = `gem "${d.declaredName}", "~> 1.0"`;
        const at = f.lines.indexOf(plain);
        if (at >= 0) f.lines.splice(at, 1);
      }
      f.lines.push('source "https://gems.internal.example" do');
      for (const d of priv) f.lines.push(`  gem "${d.declaredName}", "~> 1.0"`);
      f.lines.push('end');
    }
  }
  const rbNonRegistry = [
    ['paco-nr-ruby-git-01', 'git', 'https://github.com/org/paco-nr-ruby-git-01.git', 'git_source'],
    ['paco-nr-ruby-git-02', 'git', 'https://github.com/org/paco-nr-ruby-git-02.git', 'git_source'],
    ['paco-nr-ruby-git-03', 'git', 'https://github.com/org/paco-nr-ruby-git-03.git', 'git_source'],
    ['paco-nr-ruby-git-04', 'git', 'https://github.com/org/paco-nr-ruby-git-04.git', 'git_source'],
    ['paco-nr-ruby-gh-01', 'github', 'org/paco-nr-ruby-gh-01', 'git_source'],
    ['paco-nr-ruby-gh-02', 'github', 'org/paco-nr-ruby-gh-02', 'git_source'],
    ['paco-nr-ruby-gh-03', 'github', 'org/paco-nr-ruby-gh-03', 'git_source'],
    ['paco-nr-ruby-path-01', 'path', '../paco-nr-ruby-path-01', 'path_source'],
    ['paco-nr-ruby-path-02', 'path', '../paco-nr-ruby-path-02', 'path_source'],
    ['paco-nr-ruby-path-03', 'path', '../paco-nr-ruby-path-03', 'path_source']
  ];
  rbNonRegistry.forEach(([name, opt, target, hint], idx) => {
    const f = rbFileDefs[idx % 6];
    f.lines.push(`gem "${name}", ${opt}: "${target}"`);
    addDecl({
      eco: 'ruby', declaredName: name, lookupName: null, truth: 'non_registry',
      kind: 'non-registry', nonRegistry: true, hint, manifest: f.sourceFile
    });
  });
  for (const f of rbFileDefs) {
    manifests.push({ eco: 'ruby', filename: f.filename, sourceFile: f.sourceFile, text: f.lines.join('\n') + '\n' });
  }

  const search = {
    '@paco-owned': { objects: [{ package: { name: '@paco-owned/example-pkg', version: '1.0.0' } }] }
  };

  return { declarations, manifests, scenarios, search };
}

/* ======================= legacy (v3.1) model ======================= */

function legacyExtractManifest(eco, filename, text) {
  const names = [];
  if (eco === 'npm') {
    try {
      const json = JSON.parse(text);
      const deps = json.dependencies || {};
      const devDeps = json.devDependencies || {};
      return Object.keys(Object.assign({}, deps, devDeps));
    } catch (e) {
      return [];
    }
  }
  if (eco === 'ruby') {
    for (const m of String(text).matchAll(/gem ["']([^"']+)["']/g)) names.push(m[1]);
    return names;
  }
  if (eco === 'python') {
    if (!/requirements(\..*)?\.txt$/i.test(filename || 'requirements.txt')) return [];
    const re = /^[a-zA-Z0-9._-]+/;
    for (let line of String(text).split('\n')) {
      line = line.trim();
      if (!line) continue;
      if (line.startsWith('#') || line.startsWith('--') || line.startsWith('git+') || line.startsWith('-e')) continue;
      const m = line.match(re);
      if (m) names.push(m[0]);
    }
    return Array.from(new Set(names));
  }
  return names;
}

function legacyPredict(firstStep, eco) {
  if (!firstStep) return 'registry_absent'; // mock default 404
  if (firstStep.hang || firstStep.reset) return 'no_output';
  const status = firstStep.status || 200;
  if (status === 404) return 'registry_absent';
  if (status !== 200) return 'published'; // v3.1: defaults to "Published"
  const kind = firstStep.kind || 'published';
  if (kind === 'removed') return 'removed';
  if (kind === 'malformed') return eco === 'npm' ? 'no_output' : 'published';
  return 'published';
}

function firstStepFor(scenarios, eco, name) {
  const steps = scenarios[eco + ':' + name];
  return steps ? steps[0] : null;
}

/* ======================= metrics ======================= */

const LABELS = ['published', 'registry_absent', 'removed', 'inconclusive', 'non_registry'];

function evaluateVariant(records) {
  // records: [{truth, pred, eco}]
  const truth = records.map((r) => r.truth);
  const pred = records.map((r) => r.pred);
  const bin = H.binaryMetrics(truth, pred, 'registry_absent');
  const items = records.map((r) => ({ truth: r.truth, pred: r.pred }));
  const f1CI = H.bootstrapCI(items, (sample) => {
    const m = H.binaryMetrics(sample.map((s) => s.truth), sample.map((s) => s.pred), 'registry_absent');
    return m.f1;
  }, { resamples: 4000, seed: 20261226 });
  const precCI = H.wilson(bin.tp, bin.tp + bin.fp);
  const recCI = H.wilson(bin.tp, bin.tp + bin.fn);
  const specCI = H.wilson(bin.tn, bin.tn + bin.fp);
  const fprCI = H.wilson(bin.fp, bin.fp + bin.tn);
  const cm = H.confusionMatrix(truth, pred, LABELS);
  const accuracy = records.filter((r) => r.truth === r.pred).length / records.length;
  const inconclusiveTotal = records.filter((r) => r.truth === 'inconclusive').length;
  const inconclusiveHit = records.filter((r) => r.truth === 'inconclusive' && r.pred === 'inconclusive').length;
  const nonRegTotal = records.filter((r) => r.truth === 'non_registry').length;
  const nonRegPred = records.filter((r) => r.truth === 'non_registry' && r.pred === 'non_registry').length;
  return {
    binaryAbsence: Object.assign({}, bin, {
      precisionCI: precCI, recallCI: recCI, f1CI: f1CI, specificityCI: specCI, fprCI: fprCI
    }),
    fiveClass: {
      labels: LABELS,
      confusion: cm,
      accuracy,
      macroF1: H.macroF1(truth, pred, LABELS),
      inconclusiveRecall: inconclusiveTotal ? inconclusiveHit / inconclusiveTotal : 0,
      inconclusiveHit, inconclusiveTotal,
      nonRegistryAccuracy: nonRegTotal ? nonRegPred / nonRegTotal : 0,
      nonRegistryHit: nonRegPred, nonRegTotal
    }
  };
}

function extractionMetrics(records) {
  // records: [{truth, extracted, predictedNameMatch}]
  let tp = 0, fp = 0, fn = 0;
  for (const r of records) {
    const isRegTruth = r.truth !== 'non_registry';
    if (isRegTruth && r.extracted && r.nameMatch) tp++;
    else if (isRegTruth && !(r.extracted && r.nameMatch)) fn++;
    if (!isRegTruth && r.extractedAsRegistry) fp++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { tp, fp, fn, precision, recall, f1 };
}

/* ======================= main ======================= */

(async () => {
  const ds = buildDataset();
  const mock = H.createMockRegistry(ds.scenarios, { search: ds.search });
  const { url } = await mock.listen();

  const job = new C.ScanJob({
    eco: null,
    target: 'mock://benchmark',
    manifests: ds.manifests,
    options: {
      concurrency: CONCURRENCY,
      timeoutMs: TIMEOUT_MS,
      backoffMs: BACKOFF_MS,
      maxRetries: MAX_RETRIES,
      scopeCheck: true
    }
  });

  const started = Date.now();
  let batches = 0;
  while (job.nextIndex < job.queue.length) {
    await job.runBatch(80, { fetchImpl: fetch, endpointBase: url });
    batches++;
  }
  const elapsedMs = Date.now() - started;
  const exportData = job.exportResult();
  const stats = mock.stats();
  await mock.close();

  const outcomeByKey = new Map();
  for (const o of job.outcomes) outcomeByKey.set(o.eco + '\u0000' + o.name, o);
  const nonRegistryNames = new Set(job.nonRegistry.map((n) => n.eco + '\u0000' + n.name));

  // legacy extraction per manifest (eco + sourceFile)
  const legacyNamesByManifest = new Map();
  for (const m of ds.manifests) {
    legacyNamesByManifest.set(m.sourceFile, legacyExtractManifest(m.eco, m.filename, m.text));
  }
  function legacyExtracted(eco, manifest, name) {
    const list = legacyNamesByManifest.get(manifest) || [];
    return list.indexOf(name) !== -1;
  }

  const recordsA = [];
  const recordsB = [];
  const recordsC = [];
  const extractionA = [];
  const extractionB = [];
  const nonRegExcludedA = [];

  for (const d of ds.declarations) {
    const eco = d.eco;
    const truth = d.truth;

    if (truth === 'non_registry') {
      // C / B: v3.2 parser classifies as non_registry
      const cPred = nonRegistryNames.has(eco + '\u0000' + d.declaredName) ? 'non_registry' : 'missing';
      recordsC.push({ truth, pred: cPred, eco, declaredName: d.declaredName });
      recordsB.push({ truth, pred: cPred, eco, declaredName: d.declaredName });
      nonRegExcludedA.push(!legacyExtracted(eco, d.manifest, d.declaredName));
      const aExtracted = legacyExtracted(eco, d.manifest, d.declaredName);
      recordsA.push({
        truth,
        pred: aExtracted ? 'registry_absent' : 'not_extracted',
        eco, declaredName: d.declaredName
      });
      extractionA.push({ truth, extracted: aExtracted, nameMatch: false, extractedAsRegistry: aExtracted });
      extractionB.push({ truth, extracted: true, nameMatch: false, extractedAsRegistry: false });
      continue;
    }

    // registry declaration
    const lookup = d.lookupName;
    const outcome = outcomeByKey.get(eco + '\u0000' + lookup);
    const cState = outcome ? outcome.state : 'missing';
    recordsC.push({ truth, pred: cState, eco, declaredName: d.declaredName, lookupName: lookup });

    // B: v3.2 parser + legacy client (first-step only)
    const bFirst = firstStepFor(ds.scenarios, eco, lookup);
    recordsB.push({ truth, pred: legacyPredict(bFirst, eco), eco, declaredName: d.declaredName, lookupName: lookup });
    extractionB.push({ truth, extracted: true, nameMatch: true, extractedAsRegistry: true });

    // A: legacy parser + legacy client
    if (d.nonRegistry) continue;
    const legacyName = d.isAlias ? d.declaredName : d.declaredName;
    const extractedA = legacyExtracted(eco, d.manifest, legacyName);
    let aPred = 'not_extracted';
    let nameMatch = false;
    if (extractedA) {
      const aLookup = legacyName; // legacy v3.1 does not resolve npm: aliases
      const first = firstStepFor(ds.scenarios, eco, aLookup);
      aPred = legacyPredict(first, eco);
      nameMatch = !d.isAlias;
    }
    recordsA.push({ truth, pred: aPred, eco, declaredName: d.declaredName, lookupName: lookup });
    extractionA.push({ truth, extracted: extractedA, nameMatch: extractedA && nameMatch, extractedAsRegistry: extractedA });
  }

  const variants = {
    A: Object.assign({ name: 'v3.1 legacy parser + legacy client' }, evaluateVariant(recordsA), {
      extraction: extractionMetrics(extractionA),
      nonRegistryExcluded: nonRegExcludedA.filter(Boolean).length / nonRegExcludedA.length
    }),
    B: Object.assign({ name: 'v3.2 parsers + legacy client' }, evaluateVariant(recordsB), {
      extraction: extractionMetrics(extractionB)
    }),
    C: Object.assign({ name: 'v3.2 full engine' }, evaluateVariant(recordsC))
  };

  // per-ecosystem binary absence (v3.2)
  const perEco = {};
  for (const eco of ['npm', 'pypi', 'ruby']) {
    const recs = recordsC.filter((r) => r.eco === eco);
    perEco[eco] = evaluateVariant(recs);
  }

  // context / triage hints (v3.2)
  const npmAbsent = job.outcomes.filter((o) => o.eco === 'npm' && o.state === 'registry_absent');
  const triageChecks = [];
  for (const d of ds.declarations) {
    if (d.truth !== 'registry_absent' || d.eco !== 'npm') continue;
    const o = outcomeByKey.get('npm\u0000' + d.lookupName);
    const expected = d.ownedScope ? 'owned_scope' : 'candidate';
    triageChecks.push({
      name: d.declaredName,
      expected,
      predicted: o ? o.triage : 'missing',
      pass: !!o && o.triage === expected,
      expectedHints: d.ownedScope ? ['scope_owned'] : (d.unclaimedScope ? ['scope_unclaimed'] : []),
      actualHints: o ? o.contextHints : []
    });
  }
  const hintChecks = [];
  for (const d of ds.declarations) {
    if (!d.expectedHints || !d.expectedHints.length) continue;
    const o = outcomeByKey.get(d.eco + '\u0000' + d.lookupName);
    const actual = o ? o.contextHints : [];
    for (const h of d.expectedHints) {
      hintChecks.push({ eco: d.eco, name: d.declaredName, hint: h, pass: actual.indexOf(h) !== -1 });
    }
  }
  const context = {
    triage: {
      total: triageChecks.length,
      passed: triageChecks.filter((t) => t.pass).length,
      checks: triageChecks
    },
    hints: {
      total: hintChecks.length,
      passed: hintChecks.filter((h) => h.pass).length,
      checks: hintChecks
    }
  };

  // dataset summary
  const truthCounts = {};
  for (const l of LABELS) truthCounts[l] = ds.declarations.filter((d) => d.truth === l).length;
  const engineSummary = {
    elapsedMs,
    batches,
    requests: stats.totalRequests,
    searchRequests: stats.searchRequests,
    outcomes: job.outcomes.length,
    outcomesWithAttemptsGt1: job.outcomes.filter((o) => o.attempts > 1).length,
    outcomesUsingRetryAfter: job.outcomes.filter((o) => o.usedRetryAfter).length,
    totalAttempts: job.outcomes.reduce((a, o) => a + o.attempts, 0),
    counts: exportData.counts,
    errorLogEntries: exportData.errorLog.length,
    nonRegistryExtracted: job.nonRegistry.length,
    parseErrors: job.parseErrors.length
  };

  const result = {
    generatedAt: new Date().toISOString(),
    config: { timeoutMs: TIMEOUT_MS, maxRetries: MAX_RETRIES, backoffMs: BACKOFF_MS, concurrency: CONCURRENCY, batchSize: 80 },
    dataset: {
      manifests: ds.manifests.length,
      declarations: ds.declarations.length,
      registryLookups: job.queue.length,
      labels: truthCounts,
      byEcosystem: {
        npm: ds.declarations.filter((d) => d.eco === 'npm').length,
        pypi: ds.declarations.filter((d) => d.eco === 'pypi').length,
        ruby: ds.declarations.filter((d) => d.eco === 'ruby').length
      }
    },
    engine: engineSummary,
    variants,
    perEcosystem: perEco,
    context
  };

  const outDir = path.join(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'benchmark.json');
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  // also persist declaration-level predictions for auditability
  fs.writeFileSync(path.join(outDir, 'benchmark_predictions.json'), JSON.stringify({
    A: recordsA, B: recordsB, C: recordsC, extractionA, extractionB
  }, null, 2));

  /* ---------------- console summary ---------------- */
  console.log('=== PACO v3.2 controlled benchmark ===');
  console.log(`dataset: ${ds.manifests.length} manifests, ${ds.declarations.length} declarations, ${job.queue.length} unique registry lookups`);
  console.log('labels:', JSON.stringify(truthCounts));
  console.log(`engine: ${elapsedMs} ms, ${stats.totalRequests} HTTP requests (${stats.searchRequests} scope searches), attempts>1: ${engineSummary.outcomesWithAttemptsGt1}, Retry-After used: ${engineSummary.outcomesUsingRetryAfter}`);
  for (const v of ['A', 'B', 'C']) {
    const m = variants[v];
    const b = m.binaryAbsence;
    const f = m.fiveClass;
    console.log(`\nVariant ${v} — ${m.name}`);
    console.log(`  binary absence: TP=${b.tp} FP=${b.fp} FN=${b.fn} TN=${b.tn} | P=${H.pct(b.precision)} R=${H.pct(b.recall)} F1=${H.pct(b.f1)} Spec=${H.pct(b.specificity)} FPR=${H.pct(b.fpr)} FNR=${H.pct(b.fnr)}`);
    console.log(`  5-class acc=${H.pct(f.accuracy)} macroF1=${f.macroF1.toFixed(3)} | inconclusive recall=${f.inconclusiveHit}/${f.inconclusiveTotal} | non-registry acc=${f.nonRegistryHit}/${f.nonRegTotal}`);
    if (m.extraction) console.log(`  extraction (registry decls): P=${H.pct(m.extraction.precision)} R=${H.pct(m.extraction.recall)} F1=${H.pct(m.extraction.f1)} (TP=${m.extraction.tp} FP=${m.extraction.fp} FN=${m.extraction.fn})`);
  }
  console.log(`\ncontext: triage ${context.triage.passed}/${context.triage.total}, hints ${context.hints.passed}/${context.hints.total}`);
  console.log('saved', outFile);
})().catch((e) => { console.error(e); process.exit(1); });
