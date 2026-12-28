/*
 * Statistical re-analysis of the March 2026 field survey counts already
 * reported in the paper. This script does not re-run the survey; it recomputes
 * intervals and tests from the published counts.
 *
 * Output: results/survey_reanalysis.json
 */
'use strict';

const fs = require('fs');
const path = require('path');

const Z = 1.959963984540054;

function wilson(k, n, z = Z) {
  if (!n) return [0, 0];
  const p = k / n;
  const den = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / den;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// log-factorials up to N
const MAXN = 20000;
const logFact = new Float64Array(MAXN + 1);
for (let i = 1; i <= MAXN; i++) logFact[i] = logFact[i - 1] + Math.log(i);
function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  return logFact[n] - logFact[k] - logFact[n - k];
}

function fisherExact(a, b, c, d) {
  // table [[a,b],[c,d]]; two-sided p and odds ratio
  const r1 = a + b, r2 = c + d, c1 = a + c, n = r1 + r2;
  const lo = Math.max(0, c1 - r2), hi = Math.min(r1, c1);
  const pObs = Math.exp(logChoose(r1, a) + logChoose(r2, c1 - a) - logChoose(n, c1));
  let pTwo = 0;
  let pGreater = 0, pLess = 0;
  for (let x = lo; x <= hi; x++) {
    const p = Math.exp(logChoose(r1, x) + logChoose(r2, c1 - x) - logChoose(n, c1));
    if (p <= pObs * (1 + 1e-9)) pTwo += p;
    if (x >= a) pGreater += p;
    if (x <= a) pLess += p;
  }
  const pTwoSided = Math.min(1, pTwo);
  const or = (b === 0 || c === 0) ? Infinity : (a * d) / (b * c);
  let ci = null;
  if (a > 0 && b > 0 && c > 0 && d > 0) {
    const se = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
    ci = [Math.exp(Math.log(or) - Z * se), Math.exp(Math.log(or) + Z * se)];
  }
  return {
    table: [[a, b], [c, d]],
    oddsRatio: or,
    oddsRatioCI: ci,
    pTwoSided,
    pGreaterOneSided: Math.min(1, pGreater),
    pLessOneSided: Math.min(1, pLess)
  };
}

function chiSquareIndependence(table) {
  const rows = table.length, cols = table[0].length;
  const rowSums = table.map((r) => r.reduce((a, b) => a + b, 0));
  const colSums = Array.from({ length: cols }, (_, j) => table.reduce((a, r) => a + r[j], 0));
  const n = rowSums.reduce((a, b) => a + b, 0);
  let chi2 = 0;
  const expected = table.map(() => new Array(cols).fill(0));
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const e = (rowSums[i] * colSums[j]) / n;
      expected[i][j] = e;
      chi2 += Math.pow(table[i][j] - e, 2) / e;
    }
  }
  const df = (rows - 1) * (cols - 1);
  // p-value for chi-square with df=2 has closed form; for other df use series for df even / simple numeric integration
  function pValueChi2(x, df) {
    if (df === 2) return Math.exp(-x / 2);
    if (df === 1) return 2 * (1 - normCdf(Math.sqrt(x)));
    // general regularized upper incomplete gamma via simple series/continued fraction (sufficient here)
    if (df === 4) return Math.exp(-x / 2) * (1 + x / 2);
    throw new Error('df not supported');
  }
  function normCdf(z) {
    // Abramowitz & Stegun 7.1.26 via erf approximation
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989422804014327 * Math.exp(-z * z / 2);
    const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z >= 0 ? 1 - p : p;
  }
  const p = pValueChi2(chi2, df);
  const cramersV = Math.sqrt(chi2 / (n * Math.min(rows - 1, cols - 1)));
  return { chi2, df, p, n, cramersV, expected };
}

const files = {
  npm: { scanned: 298, filesWithFindings: 3, findings: 6, lookups: 1790 },
  pypi: { scanned: 279, filesWithFindings: 5, findings: 5, lookups: 786 },
  ruby: { scanned: 176, filesWithFindings: 6, findings: 10, lookups: 886 }
};
const total = {
  scanned: Object.values(files).reduce((a, f) => a + f.scanned, 0),
  filesWithFindings: Object.values(files).reduce((a, f) => a + f.filesWithFindings, 0),
  findings: Object.values(files).reduce((a, f) => a + f.findings, 0),
  lookups: Object.values(files).reduce((a, f) => a + f.lookups, 0)
};

const prevalence = {};
for (const [eco, f] of Object.entries(files)) {
  const ci = wilson(f.filesWithFindings, f.scanned);
  const lookupCi = wilson(f.findings, f.lookups);
  prevalence[eco] = {
    filesWithFindings: f.filesWithFindings,
    filesScanned: f.scanned,
    fileRate: f.filesWithFindings / f.scanned,
    fileCI95: ci,
    findings: f.findings,
    lookups: f.lookups,
    lookupRate: f.findings / f.lookups,
    lookupCI95: lookupCi
  };
}
prevalence.all = {
  filesWithFindings: total.filesWithFindings,
  filesScanned: total.scanned,
  fileRate: total.filesWithFindings / total.scanned,
  fileCI95: wilson(total.filesWithFindings, total.scanned),
  findings: total.findings,
  lookups: total.lookups,
  lookupRate: total.findings / total.lookups,
  lookupCI95: wilson(total.findings, total.lookups)
};

// RubyGems vs npm+PyPI (file level)
const rubyOther = fisherExact(6, 170, 8, 569);
// three-ecosystem table
const three = chiSquareIndependence([
  [3, 295],
  [5, 274],
  [6, 170]
]);
// pairwise Fisher tests
const pairwise = {
  npm_vs_pypi: fisherExact(3, 295, 5, 274),
  npm_vs_rubygems: fisherExact(3, 295, 6, 170),
  pypi_vs_rubygems: fisherExact(5, 274, 6, 170)
};

// Lookup-level exploratory test (explicitly not independent; reported with caveat)
const lookupLevel = fisherExact(10, 876, 11, 2565);

// Adjudication categories of the 21 findings
const categories = [
  { name: 'Potential dependency-confusion candidate (Level 2)', npm: 2, pypi: 0, ruby: 4 },
  { name: 'Standard-library or built-in module', npm: 0, pypi: 1, ruby: 0 },
  { name: 'Invalid or typographical entry', npm: 0, pypi: 4, ruby: 1 },
  { name: 'Removed or unavailable package', npm: 0, pypi: 0, ruby: 3 },
  { name: 'Private registry or owned scope (not claimable)', npm: 3, pypi: 0, ruby: 1 },
  { name: 'Uncertain', npm: 1, pypi: 0, ruby: 1 }
];
const adjudication = categories.map((c) => {
  const n = c.npm + c.pypi + c.ruby;
  return { name: c.name, npm: c.npm, pypi: c.pypi, ruby: c.ruby, total: n, proportion: n / 21, ci95: wilson(n, 21) };
});

// Registry-absence precision check (21/21 re-query agreement)
const agreement = { agreed: 21, total: 21, observedPrecision: 1, ci95: wilson(21, 21) };

// Candidate share sensitivity (if uncertain excluded / allocated)
const candidateSensitivity = {
  base: { candidates: 6, findings: 21, share: 6 / 21 },
  excludingUncertain: { candidates: 6, findings: 19, share: 6 / 19 },
  uncertainAsCandidates: { candidates: 8, findings: 21, share: 8 / 21 }
};

const out = {
  generatedAt: new Date().toISOString(),
  source: 'Published survey counts (19 March 2026 collection; 28 October 2026 re-query); no new survey run',
  unitsNote: 'File-level and lookup-level proportions use different denominators and are not interchangeable; lookups are not independent.',
  prevalence,
  comparisons: {
    rubyVsOtherFileLevel: rubyOther,
    threeEcosystemChiSquare: three,
    pairwiseFileLevel: pairwise,
    lookupLevelExploratory: lookupLevel
  },
  adjudication,
  agreement,
  candidateSensitivity
};

const outDir = path.join(__dirname, 'results');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'survey_reanalysis.json'), JSON.stringify(out, null, 2));

function pct(x, d = 2) { return (100 * x).toFixed(d) + '%'; }
console.log('=== Survey statistical re-analysis (published counts) ===');
for (const [k, v] of Object.entries(prevalence)) {
  console.log(`${k.padEnd(5)} files ${v.filesWithFindings}/${v.filesScanned} = ${pct(v.fileRate)} (95% CI ${pct(v.fileCI95[0])}-${pct(v.fileCI95[1])}) | findings/lookups ${v.findings}/${v.lookups} = ${pct(v.lookupRate)} (${pct(v.lookupCI95[0])}-${pct(v.lookupCI95[1])})`);
}
console.log('Ruby vs npm+PyPI:', JSON.stringify(rubyOther));
console.log('3-eco chi-square:', JSON.stringify({ chi2: three.chi2, df: three.df, p: three.p, cramersV: three.cramersV }));
console.log('pairwise:', Object.entries(pairwise).map(([k, v]) => `${k}: OR=${v.oddsRatio.toFixed(2)} p=${v.pTwoSided.toFixed(4)}`).join(' | '));
console.log('lookup-level exploratory OR=', lookupLevel.oddsRatio.toFixed(2), 'p=', lookupLevel.pTwoSided.toFixed(4));
for (const a of adjudication) console.log(`${a.name.padEnd(55)} ${a.total}/21 = ${pct(a.proportion)} (95% CI ${pct(a.ci95[0], 1)}-${pct(a.ci95[1], 1)})`);
console.log('agreement 21/21 = 100% (95% CI ' + pct(agreement.ci95[0], 1) + '-' + pct(agreement.ci95[1], 1) + ')');
