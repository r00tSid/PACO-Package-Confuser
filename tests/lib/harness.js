/*
 * Shared test harness for PACO v3.2 experiments.
 * - scripted local mock registry (npm/pypi/ruby + npm scope search)
 * - Wilson intervals, bootstrap CIs, confusion matrices
 * - deterministic PRNG
 */
'use strict';

const http = require('http');
const { URL } = require('url');
const C = require('../../core.js');

/* ---------------- statistics ---------------- */

function wilson(k, n, z = 1.959963984540054) {
  if (!n || n <= 0) return [0, 0];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bootstrapCI(items, metricFn, opts = {}) {
  const resamples = opts.resamples || 4000;
  const seed = opts.seed || 20261226;
  const rng = mulberry32(seed);
  const n = items.length;
  if (!n) return [0, 0];
  const vals = [];
  for (let r = 0; r < resamples; r++) {
    const sample = new Array(n);
    for (let i = 0; i < n; i++) sample[i] = items[Math.floor(rng() * n)];
    const v = metricFn(sample);
    if (typeof v === 'number' && !isNaN(v)) vals.push(v);
  }
  vals.sort((a, b) => a - b);
  if (!vals.length) return [0, 0];
  const lo = vals[Math.floor(0.025 * vals.length)];
  const hi = vals[Math.min(vals.length - 1, Math.floor(0.975 * vals.length))];
  return [lo, hi];
}

function binaryMetrics(truth, pred, positive) {
  // truth/pred are arrays of labels; positive = label treated as positive class
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (let i = 0; i < truth.length; i++) {
    const t = truth[i] === positive;
    const p = pred[i] === positive;
    if (t && p) tp++;
    else if (!t && p) fp++;
    else if (!t && !p) tn++;
    else fn++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const specificity = tn + fp > 0 ? tn / (tn + fp) : 0;
  const fpr = fp + tn > 0 ? fp / (fp + tn) : 0;
  const fnr = fn + tp > 0 ? fn / (fn + tp) : 0;
  const accuracy = (tp + tn + fp + fn) > 0 ? (tp + tn) / (tp + tn + fp + fn) : 0;
  return { tp, fp, tn, fn, precision, recall, f1, specificity, fpr, fnr, accuracy };
}

function confusionMatrix(truth, pred, labels) {
  const idx = {};
  labels.forEach((l, i) => { idx[l] = i; });
  const m = labels.map(() => labels.map(() => 0));
  for (let i = 0; i < truth.length; i++) {
    const t = idx[truth[i]];
    const p = idx[pred[i]];
    if (t == null) continue;
    if (p == null) continue;
    m[t][p]++;
  }
  return m;
}

function macroF1(truth, pred, labels) {
  const f1s = [];
  for (const label of labels) {
    let tp = 0, fp = 0, fn = 0;
    for (let i = 0; i < truth.length; i++) {
      if (truth[i] === label && pred[i] === label) tp++;
      else if (truth[i] !== label && pred[i] === label) fp++;
      else if (truth[i] === label && pred[i] !== label) fn++;
    }
    const p = tp + fp > 0 ? tp / (tp + fp) : 0;
    const r = tp + fn > 0 ? tp / (tp + fn) : 0;
    f1s.push(p + r > 0 ? (2 * p * r) / (p + r) : 0);
  }
  return f1s.reduce((a, b) => a + b, 0) / f1s.length;
}

function pct(x, digits = 1) {
  return (100 * x).toFixed(digits) + '%';
}

function pctCI(ci, digits = 1) {
  return `${(100 * ci[0]).toFixed(digits)}-${(100 * ci[1]).toFixed(digits)}%`;
}

/* ---------------- mock registry ---------------- */

function defaultBody(eco, kind, name) {
  if (kind === 'published') {
    if (eco === 'npm') {
      return JSON.stringify({
        name,
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name, version: '1.0.0' } },
        time: { created: '2020-01-01T00:00:00.000Z', modified: '2024-01-01T00:00:00.000Z', '1.0.0': '2020-01-01T00:00:00.000Z' }
      });
    }
    if (eco === 'pypi') {
      return JSON.stringify({ info: { name, version: '1.0.0' }, releases: { '1.0.0': [] } });
    }
    return `<html><body><h1>${name}</h1><p>RubyGems gem page for ${name} (mock).</p></body></html>`;
  }
  if (kind === 'removed') {
    return JSON.stringify({
      name,
      time: {
        created: '2020-01-01T00:00:00.000Z',
        modified: '2024-01-01T00:00:00.000Z',
        unpublished: { time: '2024-01-01T00:00:00.000Z', versions: ['1.0.0'] }
      }
    });
  }
  if (kind === 'malformed') {
    if (eco === 'ruby') return '';
    return '{"oops": ';
  }
  return JSON.stringify({ error: 'Not found' });
}

/**
 * createMockRegistry(scenarios, options)
 * scenarios: { 'npm:express': [{status:200, kind:'published'}, ...], ... }
 *   step fields: status, kind ('published'|'removed'|'malformed'), delayMs, hang, reset,
 *                retryAfter (header seconds), headers, body
 * options.search: { '@owned': {objects:[{package:{name:'@owned/example'}}]} } special scopes:
 *   scope key value may be {status:500} to simulate failure.
 * key suffix ':firstStep' is not used; scenarios are arrays of steps.
 */
function createMockRegistry(scenarios, options = {}) {
  const sc = scenarios || {};
  const search = options.search || {};
  const requestsByKey = Object.create(null);
  const requestLog = [];
  let totalRequests = 0;
  let searchRequests = 0;
  const activeTimers = new Set();

  function keyLookup(eco, rawName) {
    let key = eco + ':' + rawName;
    if (Object.prototype.hasOwnProperty.call(sc, key)) return { key, name: rawName };
    if (eco === 'pypi') {
      const norm = C.normalizeName('pypi', rawName);
      const key2 = 'pypi:' + norm;
      if (Object.prototype.hasOwnProperty.call(sc, key2)) return { key: key2, name: norm };
    }
    return { key, name: rawName };
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pathname = u.pathname;

    // npm scope search
    if (pathname === '/npm-search') {
      searchRequests++;
      const text = u.searchParams.get('text') || '';
      const m = text.match(/^scope:(.+)$/);
      const scope = m ? m[1] : '';
      const entry = Object.prototype.hasOwnProperty.call(search, scope) ? search[scope] : { objects: [] };
      const status = entry.status || 200;
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'search failed' }));
        return;
      }
      const objects = entry.objects || [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ objects, total: objects.length }));
      return;
    }

    const m = pathname.match(/^\/(npm|pypi|ruby)\/(.+)$/);
    if (!m) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const eco = m[1];
    const rawName = decodeURIComponent(m[2]);
    const { key, name } = keyLookup(eco, rawName);
    totalRequests++;
    const count = (requestsByKey[key] || 0) + 1;
    requestsByKey[key] = count;
    const steps = sc[key] || [{ status: 404 }];
    const stepIdx = Math.min(count - 1, steps.length - 1);
    const step = steps[stepIdx];
    requestLog.push({ key, eco, name, attempt: count, stepIdx, at: Date.now() });

    if (step.reset) {
      req.socket.destroy();
      return;
    }
    if (step.hang) {
      // never respond from the server side; client timeout aborts the request
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        try { res.destroy(); } catch (e) { /* ignore */ }
      }, step.hangMs || 60000);
      activeTimers.add(timer);
      req.on('close', () => { clearTimeout(timer); activeTimers.delete(timer); });
      return;
    }

    const respond = () => {
      const status = step.status || 200;
      const headers = Object.assign({}, step.headers || {});
      let body;
      if (status === 200) {
        const kind = step.kind || 'published';
        body = step.body != null ? step.body : defaultBody(eco, kind, name);
        headers['content-type'] = eco === 'ruby' ? 'text/html; charset=utf-8' : 'application/json';
      } else {
        body = step.body != null ? step.body : JSON.stringify({ error: 'HTTP ' + status });
        headers['content-type'] = 'application/json';
      }
      if (step.retryAfter != null) headers['retry-after'] = String(step.retryAfter);
      res.writeHead(status, headers);
      res.end(body);
    };

    if (step.delayMs && step.delayMs > 0) {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        try { respond(); } catch (e) { /* client may have aborted */ }
      }, step.delayMs);
      activeTimers.add(timer);
      req.on('close', () => { clearTimeout(timer); activeTimers.delete(timer); });
    } else {
      respond();
    }
  });

  return {
    listen() {
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          resolve({
            url: `http://127.0.0.1:${addr.port}`,
            port: addr.port
          });
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        for (const t of activeTimers) clearTimeout(t);
        activeTimers.clear();
        server.closeAllConnections && server.closeAllConnections();
        server.close(() => resolve());
      });
    },
    stats() {
      return { totalRequests, searchRequests, requestsByKey: Object.assign({}, requestsByKey), requestLog: requestLog.slice() };
    },
    resetStats() {
      totalRequests = 0;
      searchRequests = 0;
      for (const k of Object.keys(requestsByKey)) delete requestsByKey[k];
      requestLog.length = 0;
    }
  };
}

module.exports = {
  wilson,
  mulberry32,
  bootstrapCI,
  binaryMetrics,
  confusionMatrix,
  macroF1,
  pct,
  pctCI,
  createMockRegistry,
  defaultBody
};
