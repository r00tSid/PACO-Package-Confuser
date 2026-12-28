/*
 * PACO v3.2 parser evaluation against labelled fixtures.
 * Compares the released v3.1 extraction rules ("legacy") with PACO v3.2.
 *
 * Output: results/parser_eval.json
 * Usage: node tests/run_parser_eval.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../core.js');

const FIX = path.join(__dirname, 'fixtures');

/* Labelled ground truth for each fixture.
 * registry: expected registry lookup names (PEP 503-normalised for PyPI)
 * nonRegistry: expected non-registry declarations with hint
 * hints: fixture-level context hints expected as a subset
 */
const FIXTURES = [
  {
    file: 'npm/basic_package.json', eco: 'npm', parseName: 'package.json', format: 'npm',
    legacy: { eco: 'npm', name: 'package.json' },
    expected: {
      ok: true,
      registry: ['express', '@scope/alpha', '@scope/beta', 'jest', 'eslint-plugin-fixture', 'fsevents', 'react'],
      nonRegistry: [
        ['local-file', 'file_source'], ['workspace-lib', 'workspace_source'],
        ['link-lib', 'link_source'], ['portal-lib', 'portal_source']
      ],
      hints: ['npm_alias']
    }
  },
  {
    file: 'npm/git_url_package.json', eco: 'npm', parseName: 'package.json', format: 'npm',
    legacy: { eco: 'npm', name: 'package.json' },
    expected: {
      ok: true,
      registry: ['registry-optional'],
      nonRegistry: [
        ['git-https', 'git_source'], ['github-short', 'git_source'], ['shorthand', 'git_source'],
        ['url-tgz', 'url_source'], ['path-rel', 'path_source'], ['path-tilde', 'path_source'],
        ['path-abs', 'path_source']
      ],
      hints: []
    }
  },
  {
    file: 'npm/optional_only_package.json', eco: 'npm', parseName: 'package.json', format: 'npm',
    legacy: { eco: 'npm', name: 'package.json' },
    expected: { ok: true, registry: ['peer-a'], nonRegistry: [], hints: [] }
  },
  {
    file: 'npm/malformed_package.json', eco: 'npm', parseName: 'package.json', format: 'npm',
    legacy: { eco: 'npm', name: 'package.json' },
    malformed: true,
    expected: { ok: false, registry: [], nonRegistry: [], hints: [], error: 'json_parse_error' }
  },
  {
    file: 'python/requirements.txt', eco: 'python', parseName: 'requirements.txt', format: 'python-requirements',
    legacy: { eco: 'python', name: 'requirements.txt' },
    expected: {
      ok: true,
      registry: ['requests', 'django', 'flask', 'name-with-sep', 'continued-pkg'],
      nonRegistry: [
        ['direct-wheel', 'direct_url'], ['private-tool', 'vcs_or_url_source'],
        ['archived-1.2.0.tar.gz', 'vcs_or_url_source'], ['editable-local', 'editable_source'],
        ['local-wheel-0.1.0-py3-none-any.whl', 'local_path'], ['local-archive-1.0.0.tar.gz', 'local_path']
      ],
      hints: ['extra_index_configured', 'recursive_include']
    }
  },
  {
    file: 'python/requirements-dev.txt', eco: 'python', parseName: 'requirements-dev.txt', format: 'python-requirements',
    legacy: { eco: 'python', name: 'requirements-dev.txt' },
    expected: {
      ok: true,
      registry: ['pytest', 'pytest-cov', 'mypy', 'pre-commit'],
      nonRegistry: [],
      hints: []
    }
  },
  {
    file: 'python/pyproject_pep621.toml', eco: 'python', parseName: 'pyproject.toml', format: 'python-pyproject',
    legacy: { eco: 'python', name: 'pyproject.toml' },
    expected: {
      ok: true,
      registry: ['requests', 'pydantic', 'pytest', 'ruff', 'sphinx'],
      nonRegistry: [['internal-sdk', 'direct_url']],
      hints: ['build_system_requires']
    }
  },
  {
    file: 'python/pyproject_poetry.toml', eco: 'python', parseName: 'pyproject.toml', format: 'python-pyproject',
    legacy: { eco: 'python', name: 'pyproject.toml' },
    expected: {
      ok: true,
      registry: ['httpx', 'factory-boy'],
      nonRegistry: [['private-git', 'git_source'], ['local-poetry', 'path_source']],
      hints: []
    }
  },
  {
    file: 'python/Pipfile', eco: 'python', parseName: 'Pipfile', format: 'python-pipfile',
    legacy: { eco: 'python', name: 'Pipfile' },
    expected: {
      ok: true,
      registry: ['requests', 'django', 'pytest'],
      nonRegistry: [['private-git', 'git_source'], ['local-file', 'path_source']],
      hints: []
    }
  },
  {
    file: 'python/malformed_pyproject.toml', eco: 'python', parseName: 'pyproject.toml', format: 'python-pyproject',
    legacy: { eco: 'python', name: 'pyproject.toml' },
    malformed: true,
    expected: { ok: false, registry: [], nonRegistry: [], hints: [], error: 'unterminated_toml_statement' }
  },
  {
    file: 'ruby/Gemfile.main', eco: 'ruby', parseName: 'Gemfile', format: 'ruby',
    legacy: { eco: 'ruby', name: 'Gemfile' },
    expected: {
      ok: true,
      registry: ['rails', 'pg', 'sidekiq', 'rspec-rails', 'rubocop', 'rack'],
      nonRegistry: [
        ['internal-git', 'git_source'], ['internal-gh', 'git_source'],
        ['internal-path', 'path_source'], ['bitbucket-gem', 'git_source']
      ],
      hints: ['git_source', 'path_source']
    }
  },
  {
    file: 'ruby/Gemfile.sources', eco: 'ruby', parseName: 'Gemfile', format: 'ruby',
    legacy: { eco: 'ruby', name: 'Gemfile' },
    expected: {
      ok: true,
      registry: ['public-gem', 'conditional-gem', 'modifier-gem', 'private-gem-block', 'private-gem-with-source', 'private-option-gem'],
      nonRegistry: [],
      hints: ['conditional_declaration', 'private_source_block', 'private_source_option', 'gemspec_directive', 'recursive_include', 'dynamic_gem_name'],
      declarationHints: {
        'conditional-gem': ['conditional_declaration'],
        'modifier-gem': ['conditional_declaration'],
        'private-gem-block': ['private_source_block'],
        'private-gem-with-source': ['private_source_option', 'private_source_block'],
        'private-option-gem': ['private_source_option']
      },
      warnings: ['dynamic_gem_name']
    }
  }
];

/* Manifest discovery checks */
const DISCOVERY = [
  ['package.json', 'npm'], ['sub/package.json', 'npm'],
  ['requirements.txt', 'python'], ['requirements-dev.txt', 'python'], ['dev-requirements.txt', 'python'],
  ['requirements.prod.txt', 'python'], ['pyproject.toml', 'python'], ['Pipfile', 'python'],
  ['Gemfile', 'ruby'], ['Gemfile.dev', 'ruby'],
  ['package-lock.json', null], ['Gemfile.lock', null], ['Pipfile.lock', null],
  ['poetry.lock', null], ['setup.py', null], ['environment.yml', null],
  ['README.md', null], ['notpackage.json', null]
];

/* ---------------- legacy v3.1 extraction rules ---------------- */

function legacyExtract(eco, filename, text) {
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
    if (!/^requirements(\..*)?\.txt$/i.test(filename || 'requirements.txt')) return [];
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
  return [];
}

function legacyExtractFromFixture(fx, text) {
  return legacyExtract(fx.legacy.eco, fx.legacy.name, text);
}

function normPred(eco, name) {
  return eco === 'python' ? C.normalizeName('pypi', name) : name;
}

/* ---------------- metrics helpers ---------------- */

function setDiff(expected, predicted) {
  const exp = new Set(expected);
  const pred = new Set(predicted);
  let tp = 0, fp = 0, fn = 0;
  for (const p of pred) {
    if (exp.has(p)) tp++;
    else fp++;
  }
  for (const e of exp) if (!pred.has(e)) fn++;
  return { tp, fp, fn };
}

function prf(tp, fp, fn) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : (tp + fn === 0 ? 1 : 0);
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}

function evaluateParser(fx, res) {
  const expected = fx.expected;
  const expReg = (expected.registry || []).map((n) => normPred(fx.eco, n));
  const expNon = expected.nonRegistry || [];
  const predReg = [];
  const predNon = [];
  const warnings = [];
  const declWarnings = [];

  if (res.ok === false) {
    // malformed fixture: no declarations are considered extracted
  } else {
    for (const d of res.declarations || []) {
      if (d.source === 'non_registry') predNon.push({ name: d.name, hint: d.hint, declaredName: d.declaredName });
      else predReg.push(normPred(fx.eco, d.lookupName || d.name));
    }
  }

  const reg = setDiff(expReg, predReg);
  const nonPredNames = predNon.map((d) => d.name);
  const expNonNames = expNon.map((x) => x[0]);
  const non = setDiff(expNonNames, nonPredNames);

  // non-registry hint correctness
  let hintCorrect = 0;
  for (const [name, hint] of expNon) {
    const hit = predNon.find((d) => d.name === name);
    if (hit && hit.hint === hint) hintCorrect++;
  }

  // fixture-level hints present
  let fixtureHintsPassed = 0;
  for (const h of expected.hints || []) {
    if ((res.hints || []).indexOf(h) !== -1) fixtureHintsPassed++;
  }

  // declaration-level hints
  let declHintsPassed = 0, declHintsTotal = 0;
  for (const [name, hints] of Object.entries(expected.declarationHints || {})) {
    const d = (res.declarations || []).find((x) => x.name === name);
    for (const h of hints) {
      declHintsTotal++;
      if (d && (d.hints || []).indexOf(h) !== -1) declHintsPassed++;
    }
  }

  // warnings
  let warningsPassed = 0;
  for (const w of expected.warnings || []) {
    if ((res.warnings || []).indexOf(w) !== -1) warningsPassed++;
  }

  // malformed detection
  let malformedHandled = null;
  if (fx.malformed) {
    malformedHandled = res.ok === false && (res.error === expected.error || (res.warnings || []).indexOf(expected.error) !== -1);
  }

  return {
    registry: Object.assign({ tp: reg.tp, fp: reg.fp, fn: reg.fn }, prf(reg.tp, reg.fp, reg.fn)),
    nonRegistry: Object.assign({ tp: non.tp, fp: non.fp, fn: non.fn }, prf(non.tp, non.fp, non.fn)),
    nonRegistryHintCorrect: hintCorrect,
    nonRegistryTotal: expNon.length,
    fixtureHints: { passed: fixtureHintsPassed, total: (expected.hints || []).length },
    declarationHints: { passed: declHintsPassed, total: declHintsTotal },
    warnings: { passed: warningsPassed, total: (expected.warnings || []).length },
    malformedHandled,
    actual: {
      ok: res.ok, error: res.error || null,
      registry: predReg, nonRegistry: predNon,
      hints: res.hints || [], warnings: res.warnings || []
    }
  };
}

function evaluateLegacy(fx, text) {
  const expected = fx.expected;
  const extracted = legacyExtractFromFixture(fx, text);
  const pred = extracted.map((n) => normPred(fx.eco, n));
  const expReg = (expected.registry || []).map((n) => normPred(fx.eco, n));
  const reg = setDiff(expReg, pred);
  const expNon = expected.nonRegistry || [];
  // a non-registry declaration is killed only if not emitted as a registry candidate
  let nonTp = 0, nonFn = 0, nonFp = 0;
  for (const [name] of expNon) {
    const emitted = pred.indexOf(normPred(fx.eco, name)) !== -1;
    if (emitted) nonFn++;
    else nonTp++;
  }
  for (const p of pred) {
    const isExpReg = expReg.indexOf(p) !== -1;
    const isExpNon = expNon.some(([n]) => normPred(fx.eco, n) === p);
    if (!isExpReg && !isExpNon) nonFp++;
  }
  return {
    registry: Object.assign({ tp: reg.tp, fp: reg.fp, fn: reg.fn }, prf(reg.tp, reg.fp, reg.fn)),
    nonRegistryKeptOut: { tp: nonTp, fp: nonFp, fn: nonFn, total: expNon.length },
    malformedHandled: fx.malformed ? false : null,
    extracted: pred
  };
}

/* ---------------- main ---------------- */

function aggregate(rows, key) {
  const out = {};
  for (const r of rows) {
    const f = r.format;
    if (!out[f]) out[f] = { fixtures: 0, registry: { tp: 0, fp: 0, fn: 0 }, nonRegistry: { tp: 0, fp: 0, fn: 0 }, malformedTotal: 0, malformedHandled: 0 };
    out[f].fixtures++;
    for (const m of ['registry', 'nonRegistry']) {
      out[f][m].tp += r[key][m].tp;
      out[f][m].fp += r[key][m].fp;
      out[f][m].fn += r[key][m].fn;
    }
    if (r[key].malformedHandled != null) {
      out[f].malformedTotal++;
      if (r[key].malformedHandled) out[f].malformedHandled++;
    }
  }
  for (const f of Object.keys(out)) {
    out[f].registry = Object.assign(out[f].registry, prf(out[f].registry.tp, out[f].registry.fp, out[f].registry.fn));
    out[f].nonRegistry = Object.assign(out[f].nonRegistry, prf(out[f].nonRegistry.tp, out[f].nonRegistry.fp, out[f].nonRegistry.fn));
  }
  return out;
}

function totalAggregate(rows, key) {
  const tot = { fixtures: rows.length, registry: { tp: 0, fp: 0, fn: 0 }, nonRegistry: { tp: 0, fp: 0, fn: 0 } };
  for (const r of rows) {
    for (const m of ['registry', 'nonRegistry']) {
      tot[m].tp += r[key][m].tp;
      tot[m].fp += r[key][m].fp;
      tot[m].fn += r[key][m].fn;
    }
  }
  for (const m of ['registry', 'nonRegistry']) tot[m] = Object.assign(tot[m], prf(tot[m].tp, tot[m].fp, tot[m].fn));
  return tot;
}

const v32 = [], legacy = [];
for (const fx of FIXTURES) {
  const text = fs.readFileSync(path.join(FIX, fx.file), 'utf8');
  const res = C.parseManifest(fx.eco, fx.parseName, text);
  const v = evaluateParser(fx, res);
  const l = evaluateLegacy(fx, text);
  v32.push(Object.assign({
    file: fx.file, format: fx.format, malformed: !!fx.malformed
  }, v));
  legacy.push(Object.assign({
    file: fx.file, format: fx.format, malformed: !!fx.malformed
  }, l));
}

const discoveryChecks = DISCOVERY.map(([name, expected]) => {
  const actual = C.manifestKind(name);
  return { name, expected, actual, pass: actual === expected };
});

function aggParser(rows) {
  const out = {};
  for (const r of rows) {
    if (!out[r.format]) out[r.format] = { fixtures: 0, registry: { tp: 0, fp: 0, fn: 0 }, nonRegistry: { tp: 0, fp: 0, fn: 0 }, malformedTotal: 0, malformedHandled: 0 };
    const a = out[r.format];
    a.fixtures++;
    for (const m of ['registry', 'nonRegistry']) {
      a[m].tp += r[m].tp; a[m].fp += r[m].fp; a[m].fn += r[m].fn;
    }
    if (r.malformed) { a.malformedTotal++; if (r.malformedHandled) a.malformedHandled++; }
  }
  for (const f of Object.keys(out)) {
    out[f].registry = Object.assign(out[f].registry, prf(out[f].registry.tp, out[f].registry.fp, out[f].registry.fn));
    out[f].nonRegistry = Object.assign(out[f].nonRegistry, prf(out[f].nonRegistry.tp, out[f].nonRegistry.fp, out[f].nonRegistry.fn));
  }
  return out;
}

function aggLegacy(rows) {
  const out = {};
  for (const r of rows) {
    if (!out[r.format]) out[r.format] = { fixtures: 0, registry: { tp: 0, fp: 0, fn: 0 }, nonRegistryKeptOut: { tp: 0, fp: 0, fn: 0, total: 0 }, malformedTotal: 0, malformedHandled: 0 };
    const a = out[r.format];
    a.fixtures++;
    a.registry.tp += r.registry.tp; a.registry.fp += r.registry.fp; a.registry.fn += r.registry.fn;
    a.nonRegistryKeptOut.tp += r.nonRegistryKeptOut.tp;
    a.nonRegistryKeptOut.fp += r.nonRegistryKeptOut.fp;
    a.nonRegistryKeptOut.fn += r.nonRegistryKeptOut.fn;
    a.nonRegistryKeptOut.total += r.nonRegistryKeptOut.total;
    if (r.malformed) a.malformedTotal++;
  }
  for (const f of Object.keys(out)) out[f].registry = Object.assign(out[f].registry, prf(out[f].registry.tp, out[f].registry.fp, out[f].registry.fn));
  return out;
}

function totalParser(rows) {
  const tot = { fixtures: rows.length, registry: { tp: 0, fp: 0, fn: 0 }, nonRegistry: { tp: 0, fp: 0, fn: 0 } };
  for (const r of rows) {
    for (const m of ['registry', 'nonRegistry']) {
      tot[m].tp += r[m].tp; tot[m].fp += r[m].fp; tot[m].fn += r[m].fn;
    }
  }
  for (const m of ['registry', 'nonRegistry']) tot[m] = Object.assign({}, tot[m], prf(tot[m].tp, tot[m].fp, tot[m].fn));
  return tot;
}

const legNon = legacy.reduce((a, r) => {
  a.tp += r.nonRegistryKeptOut.tp; a.fn += r.nonRegistryKeptOut.fn; a.fp += r.nonRegistryKeptOut.fp;
  return a;
}, { tp: 0, fp: 0, fn: 0 });
legNon.total = legNon.tp + legNon.fn;
legNon.precision = 0; legNon.recall = legNon.total ? legNon.tp / legNon.total : 0; legNon.f1 = 0;

const summary = {
  generatedAt: new Date().toISOString(),
  version: C.VERSION,
  fixtures: FIXTURES.length,
  declaredItems: v32.reduce((a, r) => a + r.actual.registry.length + r.actual.nonRegistry.length, 0),
  expectedRegistryDeclarations: FIXTURES.reduce((a, f) => a + (f.expected.registry || []).length, 0),
  expectedNonRegistryDeclarations: FIXTURES.reduce((a, f) => a + (f.expected.nonRegistry || []).length, 0),
  v32: {
    perFixture: v32,
    perFormat: aggParser(v32),
    total: totalParser(v32)
  },
  legacy: {
    perFixture: legacy,
    perFormat: aggLegacy(legacy),
    total: Object.assign(totalParser([]), {
      registry: (() => {
        const t = { tp: 0, fp: 0, fn: 0 };
        for (const r of legacy) { t.tp += r.registry.tp; t.fp += r.registry.fp; t.fn += r.registry.fn; }
        return Object.assign(t, prf(t.tp, t.fp, t.fn));
      })(),
      nonRegistryKeptOut: legNon
    })
  },
  hints: {
    fixtureHintsPassed: v32.reduce((a, r) => a + r.fixtureHints.passed, 0),
    fixtureHintsTotal: v32.reduce((a, r) => a + r.fixtureHints.total, 0),
    declarationHintsPassed: v32.reduce((a, r) => a + r.declarationHints.passed, 0),
    declarationHintsTotal: v32.reduce((a, r) => a + r.declarationHints.total, 0),
    warningsPassed: v32.reduce((a, r) => a + r.warnings.passed, 0),
    warningsTotal: v32.reduce((a, r) => a + r.warnings.total, 0),
    nonRegistryHintCorrect: v32.reduce((a, r) => a + r.nonRegistryHintCorrect, 0),
    nonRegistryTotal: v32.reduce((a, r) => a + r.nonRegistryTotal, 0)
  },
  malformed: {
    total: v32.filter((r) => r.malformed).length,
    handledByV32: v32.filter((r) => r.malformed && r.malformedHandled).length,
    handledByLegacy: 0
  },
  discovery: {
    total: discoveryChecks.length,
    passed: discoveryChecks.filter((d) => d.pass).length,
    checks: discoveryChecks
  }
};

const outDir = path.join(__dirname, 'results');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'parser_eval.json'), JSON.stringify(summary, null, 2));

function fmtMetric(m) {
  return `P=${(100 * m.precision).toFixed(1)}% R=${(100 * m.recall).toFixed(1)}% F1=${(100 * m.f1).toFixed(1)}% (TP=${m.tp} FP=${m.fp} FN=${m.fn})`;
}
console.log('=== PACO v3.2 parser evaluation ===');
console.log(`fixtures=${summary.fixtures}, expected registry=${summary.expectedRegistryDeclarations}, expected non-registry=${summary.expectedNonRegistryDeclarations}`);
for (const [f, a] of Object.entries(summary.v32.perFormat)) {
  console.log(`v3.2 ${f} (${a.fixtures} fixtures) registry: ${fmtMetric(a.registry)} | non-registry: ${fmtMetric(a.nonRegistry)}`);
}
console.log(`v3.2 TOTAL registry: ${fmtMetric(summary.v32.total.registry)}`);
console.log(`v3.2 TOTAL non-registry: ${fmtMetric(summary.v32.total.nonRegistry)}`);
for (const [f, a] of Object.entries(summary.legacy.perFormat)) {
  console.log(`legacy ${f} (${a.fixtures} fixtures) registry: ${fmtMetric(a.registry)}`);
}
console.log(`legacy TOTAL registry: ${fmtMetric(summary.legacy.total.registry)}`);
console.log(`legacy non-registry emitted as registry: ${summary.legacy.total.nonRegistryKeptOut.fn}/${summary.legacy.total.nonRegistryKeptOut.total} (kept out ${summary.legacy.total.nonRegistryKeptOut.tp})`);
console.log('hints:', JSON.stringify(summary.hints));
console.log('malformed:', JSON.stringify(summary.malformed));
console.log('discovery:', `${summary.discovery.passed}/${summary.discovery.total}`);
