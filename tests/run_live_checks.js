/*
 * Live registry checks (26 December 2026).
 *  Part A: PACO v3.2 client smoke test against official registries.
 *  Part B: stability re-check of the 21 survey findings and the Microsoft case.
 *
 * Outputs: results/live_smoke.json, results/live_recheck.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../core.js');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function rawProbe(url, opts = {}) {
  const timeoutMs = opts.timeoutMs || 20000;
  const maxRetries = opts.maxRetries == null ? 2 : opts.maxRetries;
  let last = { status: null, error: null, attempts: 0 };
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    last.attempts++;
    const controller = new AbortController();
    const timer = setTimeout(() => { try { controller.abort(); } catch (e) { /* ignore */ } }, timeoutMs);
    let timedOut = false;
    timer && null;
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'accept': 'application/json, text/html;q=0.9, */*;q=0.8',
          'user-agent': 'PACO-research-recheck/1.0 (academic measurement)'
        }
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        last = { status: res.status, error: 'http_' + res.status, attempts: last.attempts };
        if (attempt < maxRetries) {
          let wait = 500 * Math.pow(2, attempt);
          const ra = C.parseRetryAfter(res.headers.get('retry-after'));
          if (ra != null) wait = Math.min(ra, 10000);
          await sleep(wait);
          continue;
        }
        return last;
      }
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not json */ }
      return { status: res.status, error: null, attempts: last.attempts, text, json };
    } catch (e) {
      last = { status: null, error: e.name === 'AbortError' ? 'timeout' : (e.message || 'network_error'), attempts: last.attempts };
      if (attempt < maxRetries) { await sleep(500 * Math.pow(2, attempt)); continue; }
      return last;
    } finally {
      clearTimeout(timer);
    }
  }
  return last;
}

const REGISTRY = {
  npm: (n) => 'https://registry.npmjs.org/' + encodeURIComponent(n),
  pypi: (n) => 'https://pypi.org/pypi/' + C.normalizeName('pypi', n) + '/json',
  ruby: (n) => 'https://rubygems.org/api/v1/gems/' + encodeURIComponent(n) + '.json'
};

async function officialStatus(eco, name) {
  const p = await rawProbe(REGISTRY[eco](name));
  let state = 'inconclusive';
  let detail = {};
  if (p.status === 404) state = 'registry_absent';
  else if (p.status === 200 && p.json) {
    if (eco === 'npm') {
      if (p.json.time && p.json.time.unpublished) state = 'removed';
      else state = 'published';
      detail = {
        latest: p.json['dist-tags'] && p.json['dist-tags'].latest,
        versions: p.json.versions ? Object.keys(p.json.versions) : [],
        unpublished: !!(p.json.time && p.json.time.unpublished),
        maintainers: (p.json.maintainers || []).map((m) => m.name || m)
      };
    } else if (eco === 'pypi') {
      state = 'published';
      detail = { version: p.json.info && p.json.info.version, name: p.json.info && p.json.info.name };
    } else {
      state = 'published';
      detail = { version: p.json.version, name: p.json.name };
    }
  } else if (p.status === 200) {
    state = 'inconclusive';
  }
  return { eco, name, state, httpStatus: p.status, error: p.error, attempts: p.attempts, detail };
}

/* ---------------- Part A: PACO live smoke ---------------- */

async function runSmoke() {
  const cases = [
    { eco: 'npm', name: 'express', expected: 'published' },
    { eco: 'npm', name: '@babel/core', expected: 'published' },
    { eco: 'npm', name: 'paco-smoke-nonexistent-npm-20261226', expected: 'registry_absent' },
    { eco: 'pypi', name: 'requests', expected: 'published' },
    { eco: 'pypi', name: 'flask', expected: 'published' },
    { eco: 'pypi', name: 'paco-smoke-nonexistent-pypi-20261226', expected: 'registry_absent' },
    { eco: 'ruby', name: 'rails', expected: 'published' },
    { eco: 'ruby', name: 'paco-smoke-nonexistent-ruby-20261226', expected: 'registry_absent' }
  ];
  const results = [];
  for (const c of cases) {
    const t0 = Date.now();
    const r = await C.checkPackage({
      eco: c.eco, name: c.name, fetchImpl: fetch,
      timeoutMs: 15000, maxRetries: 2, backoffMs: 500
    });
    results.push({
      eco: c.eco, name: c.name, expected: c.expected,
      actual: r.state, httpStatus: r.httpStatus, error: r.error,
      attempts: r.attempts, elapsedMs: Date.now() - t0, pass: r.state === c.expected
    });
  }
  const scopeOwned = await C.checkScopeOwnership('@fortawesome', {
    fetchImpl: fetch, timeoutMs: 15000, maxRetries: 2, backoffMs: 500
  });
  const unclaimedName = '@paco-smoke-unclaimed-20261226-xyz';
  const scopeUnclaimed = await C.checkScopeOwnership(unclaimedName, {
    fetchImpl: fetch, timeoutMs: 15000, maxRetries: 2, backoffMs: 500
  });
  const out = {
    generatedAt: new Date().toISOString(),
    version: C.VERSION,
    cases: results,
    allPass: results.every((r) => r.pass),
    scopeChecks: {
      owned: { scope: '@fortawesome', result: scopeOwned, expected: 'owned', pass: scopeOwned.ownership === 'owned' },
      unclaimed: { scope: unclaimedName, result: scopeUnclaimed, expected: 'unclaimed', pass: scopeUnclaimed.ownership === 'unclaimed' }
    }
  };
  return out;
}

/* ---------------- Part B: stability re-check ---------------- */

const SURVEY_FINDINGS = {
  npm: ['@fortawesome/pro-solid-svg-icons', '@fortawesome/pro-regular-svg-icons', '@fortawesome/pro-light-svg-icons',
    'potchain-api', '@sb/cli', '@sb/core'],
  pypi: ['pickle', 'python', 'executin', 'umap'],
  ruby: ['omniauth-france_connect', 'decidim-blog_author_petition', 'decidim-initiative_status', 'quik_cv_models',
    'private', 'fragments.js', 'rails-assets-jquery-debounce', 'rails-assets-jquery2',
    'railsyard-markdown-content', 'code_climate_badges']
};

async function runRecheck() {
  const survey = [];
  for (const [eco, names] of Object.entries(SURVEY_FINDINGS)) {
    const rows = await Promise.all(names.map((n) => officialStatus(eco, n)));
    for (const r of rows) survey.push(r);
  }
  const microsoft = {
    holder: await officialStatus('npm', 'ts-plugin-file-path-support'),
    scopedVariant: await officialStatus('npm', '@vscode/ts-plugin-file-path-support'),
    scopeEvidence: await officialStatus('npm', '@fortawesome/fontawesome-free')
  };
  // npm scope search evidence for @fortawesome
  const searchUrl = 'https://registry.npmjs.org/-/v1/search?text=' + encodeURIComponent('scope:@fortawesome') + '&size=5';
  const sp = await rawProbe(searchUrl);
  const searchObjects = (sp.json && Array.isArray(sp.json.objects)) ? sp.json.objects : [];
  microsoft.scopeSearch = {
    url: searchUrl,
    httpStatus: sp.status,
    total: sp.json ? sp.json.total : null,
    sampleNames: searchObjects.map((o) => o.package && o.package.name).filter(Boolean),
    allInScope: searchObjects.length > 0 && searchObjects.every((o) => o.package && o.package.name && o.package.name.startsWith('@fortawesome/'))
  };
  const out = {
    generatedAt: new Date().toISOString(),
    surveyFindings: {
      total: survey.length,
      absent: survey.filter((s) => s.state === 'registry_absent').length,
      changed: survey.filter((s) => s.state !== 'registry_absent'),
      rows: survey
    },
    microsoftCase: microsoft
  };
  return out;
}

(async () => {
  const outDir = path.join(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const smoke = await runSmoke();
  fs.writeFileSync(path.join(outDir, 'live_smoke.json'), JSON.stringify(smoke, null, 2));
  console.log('=== Live smoke (PACO client) ===');
  for (const r of smoke.cases) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.eco.padEnd(4)} ${r.name.padEnd(40)} expected=${r.expected.padEnd(15)} actual=${String(r.actual).padEnd(15)} http=${r.httpStatus} attempts=${r.attempts} ${r.elapsedMs}ms`);
  }
  console.log('scope:', JSON.stringify(smoke.scopeChecks));

  const recheck = await runRecheck();
  fs.writeFileSync(path.join(outDir, 'live_recheck.json'), JSON.stringify(recheck, null, 2));
  console.log('=== Stability re-check ===');
  console.log(`survey findings absent today: ${recheck.surveyFindings.absent}/${recheck.surveyFindings.total}`);
  for (const r of recheck.surveyFindings.rows) {
    console.log(`  ${r.eco.padEnd(4)} ${r.name.padEnd(42)} http=${r.httpStatus} state=${r.state}`);
  }
  console.log('Microsoft holder:', JSON.stringify(recheck.microsoftCase.holder));
  console.log('Microsoft scoped variant:', JSON.stringify(recheck.microsoftCase.scopedVariant));
  console.log('Scope evidence:', JSON.stringify(recheck.microsoftCase.scopeEvidence));
  console.log('Scope search:', JSON.stringify(recheck.microsoftCase.scopeSearch));
})().catch((e) => { console.error(e); process.exit(1); });
