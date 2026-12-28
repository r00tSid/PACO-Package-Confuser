/*
 * Builds the 144-entry comparative corpus from the public manifests behind
 * the March 2026 field-survey findings.
 *
 * Design (deterministic, seed 20261226):
 *   - 48 unique declarations per ecosystem (npm, PyPI, RubyGems) = 144.
 *   - All survey findings are represented. 21 finding occurrences map to 20
 *     unique names because "python" was reported from two files.
 *   - All 17 non-registry declarations parsed from the 14 current source
 *     manifests are included; a further path-source survey finding
 *     ("railsyard-markdown-content", commented out in the current Gemfile) is
 *     replayed from its recorded survey declaration.
 *   - The rest of each ecosystem's 48 entries are a seeded random sample of
 *     remaining registry declarations from the same 14 manifests.
 *
 * Outputs: tests/corpus/npm/, python/, ruby/, corpus.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const C = require('../core.js');
const H = require('./lib/harness.js');

const SRC = path.join(__dirname, 'corpus', 'source');
const OUT = path.join(__dirname, 'corpus');
const SEED = 20261226;
const TARGET = 48;

const SOURCES = [
  { file: 'Bounties-Network__Explorer__raw__master__package.json', eco: 'npm', parseName: 'package.json', url: 'https://github.com/Bounties-Network/Explorer/raw/master/package.json' },
  { file: 'PotWallet__PotWallet-Chain__raw__master__package.json', eco: 'npm', parseName: 'package.json', url: 'https://github.com/PotWallet/PotWallet-Chain/raw/master/package.json' },
  { file: 'direkshan-digital__apptension-saas-boilerplate__raw__master__package.json', eco: 'npm', parseName: 'package.json', url: 'https://github.com/direkshan-digital/apptension-saas-boilerplate/raw/master/package.json' },
  { file: 'Doubiiu__CodeTalker__raw__main__requirements.txt', eco: 'python', parseName: 'requirements.txt', url: 'https://github.com/Doubiiu/CodeTalker/raw/main/requirements.txt' },
  { file: 'icoxfog417__number_recognizer__raw__master__conda-requirements.txt', eco: 'python', parseName: 'conda-requirements.txt', url: 'https://github.com/icoxfog417/number_recognizer/raw/master/conda-requirements.txt' },
  { file: 'junwenxiong__diff_sal__raw__main__requirements.txt', eco: 'python', parseName: 'requirements.txt', url: 'https://github.com/junwenxiong/diff_sal/raw/main/requirements.txt' },
  { file: 'broutonlab__deep-learning-course__raw__2022-fall__requirements.txt', eco: 'python', parseName: 'requirements.txt', url: 'https://github.com/broutonlab/deep-learning-course/raw/2022-fall/requirements.txt' },
  { file: 'MSRG__qregress__raw__main__requirements.txt', eco: 'python', parseName: 'requirements.txt', url: 'https://github.com/MSRG/qregress/raw/main/requirements.txt' },
  { file: 'OpenSourcePolitics__decidim-cese__raw__master__Gemfile', eco: 'ruby', parseName: 'Gemfile', url: 'https://github.com/OpenSourcePolitics/decidim-cese/raw/master/Gemfile' },
  { file: 'baphled__dummyapp__raw__master__Gemfile', eco: 'ruby', parseName: 'Gemfile', url: 'https://github.com/baphled/dummyapp/raw/master/Gemfile' },
  { file: 'snyk-fixtures__ruby-app-uses-private-gem-with-vulns__raw__master__Gemfile', eco: 'ruby', parseName: 'Gemfile', url: 'https://github.com/snyk-fixtures/ruby-app-uses-private-gem-with-vulns/raw/master/Gemfile' },
  { file: 'RamilyaNigmatullina__pdp-1__raw__master__Gemfile', eco: 'ruby', parseName: 'Gemfile', url: 'https://github.com/RamilyaNigmatullina/pdp-1/raw/master/Gemfile' },
  { file: 'railsyard__railsyardcms__raw__master__Gemfile', eco: 'ruby', parseName: 'Gemfile', url: 'https://github.com/railsyard/railsyardcms/raw/master/Gemfile' },
  { file: 'c1505__WebsiteOne__raw__develop__Gemfile', eco: 'ruby', parseName: 'Gemfile', url: 'https://github.com/c1505/WebsiteOne/raw/develop/Gemfile' }
];

/* 21 survey finding occurrences from paco-demo-outputs (19 March 2026). */
const FINDINGS = [
  { eco: 'npm', name: '@fortawesome/pro-solid-svg-icons', occurrences: 1, sourceFile: 'https://github.com/Bounties-Network/Explorer/raw/master/package.json' },
  { eco: 'npm', name: '@fortawesome/pro-regular-svg-icons', occurrences: 1, sourceFile: 'https://github.com/Bounties-Network/Explorer/raw/master/package.json' },
  { eco: 'npm', name: '@fortawesome/pro-light-svg-icons', occurrences: 1, sourceFile: 'https://github.com/Bounties-Network/Explorer/raw/master/package.json' },
  { eco: 'npm', name: 'potchain-api', occurrences: 1, sourceFile: 'https://github.com/PotWallet/PotWallet-Chain/raw/master/package.json' },
  { eco: 'npm', name: '@sb/cli', occurrences: 1, sourceFile: 'https://github.com/direkshan-digital/apptension-saas-boilerplate/raw/master/package.json' },
  { eco: 'npm', name: '@sb/core', occurrences: 1, sourceFile: 'https://github.com/direkshan-digital/apptension-saas-boilerplate/raw/master/package.json' },
  { eco: 'pypi', name: 'pickle', occurrences: 1, sourceFile: 'https://github.com/Doubiiu/CodeTalker/raw/main/requirements.txt' },
  { eco: 'pypi', name: 'python', occurrences: 2, sourceFile: 'https://github.com/icoxfog417/number_recognizer/raw/master/conda-requirements.txt' },
  { eco: 'pypi', name: 'executin', occurrences: 1, sourceFile: 'https://github.com/junwenxiong/diff_sal/raw/main/requirements.txt' },
  { eco: 'pypi', name: 'umap', occurrences: 1, sourceFile: 'https://github.com/MSRG/qregress/raw/main/requirements.txt' },
  { eco: 'ruby', name: 'omniauth-france_connect', occurrences: 1, sourceFile: 'https://github.com/OpenSourcePolitics/decidim-cese/raw/master/Gemfile' },
  { eco: 'ruby', name: 'decidim-blog_author_petition', occurrences: 1, sourceFile: 'https://github.com/OpenSourcePolitics/decidim-cese/raw/master/Gemfile' },
  { eco: 'ruby', name: 'decidim-initiative_status', occurrences: 1, sourceFile: 'https://github.com/OpenSourcePolitics/decidim-cese/raw/master/Gemfile' },
  { eco: 'ruby', name: 'quik_cv_models', occurrences: 1, sourceFile: 'https://github.com/baphled/dummyapp/raw/master/Gemfile' },
  { eco: 'ruby', name: 'private', occurrences: 1, sourceFile: 'https://github.com/snyk-fixtures/ruby-app-uses-private-gem-with-vulns/raw/master/Gemfile' },
  { eco: 'ruby', name: 'fragments.js', occurrences: 1, sourceFile: 'https://github.com/RamilyaNigmatullina/pdp-1/raw/master/Gemfile' },
  { eco: 'ruby', name: 'rails-assets-jquery-debounce', occurrences: 1, sourceFile: 'https://github.com/RamilyaNigmatullina/pdp-1/raw/master/Gemfile' },
  { eco: 'ruby', name: 'rails-assets-jquery2', occurrences: 1, sourceFile: 'https://github.com/RamilyaNigmatullina/pdp-1/raw/master/Gemfile' },
  { eco: 'ruby', name: 'railsyard-markdown-content', occurrences: 1, sourceFile: 'https://github.com/railsyard/railsyardcms/raw/master/Gemfile' },
  { eco: 'ruby', name: 'code_climate_badges', occurrences: 1, sourceFile: 'https://github.com/c1505/WebsiteOne/raw/develop/Gemfile' }
];

const PARSE_ECO = { npm: 'npm', pypi: 'python', ruby: 'ruby' };
const REGISTRY_ECO = { npm: 'npm', python: 'pypi', ruby: 'ruby' };

const normalize = (eco, name) => (eco === 'pypi' ? C.normalizeName('pypi', name) : name);
const registryEco = (parseEco) => REGISTRY_ECO[parseEco];

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function loadFrame() {
  const frame = { npm: new Map(), python: new Map(), ruby: new Map() };
  const nonReg = { npm: new Map(), python: new Map(), ruby: new Map() };
  const fileSummary = [];
  for (const src of SOURCES) {
    const text = fs.readFileSync(path.join(SRC, src.file), 'utf8');
    const res = C.parseManifest(src.eco, src.parseName, text);
    const counts = { registry: 0, non_registry: 0 };
    for (const d of res.declarations) {
      if (d.source === 'non_registry') {
        counts.non_registry++;
        const key = normalize(registryEco(src.eco), d.name);
        if (!nonReg[src.eco].has(key)) {
          nonReg[src.eco].set(key, {
            key,
            eco: registryEco(src.eco),
            parseEco: src.eco,
            name: d.name,
            declaredName: d.declaredName,
            lookupName: null,
            section: d.section || '',
            spec: d.spec || '',
            source: 'non_registry',
            hint: d.hint || null,
            hints: d.hints || [],
            sourceFile: src.url,
            sourceLocal: src.file,
            finding: false,
            findingOccurrences: 0
          });
        }
        continue;
      }
      counts.registry++;
      const key = normalize(registryEco(src.eco), d.lookupName || d.name);
      if (!frame[src.eco].has(key)) {
        frame[src.eco].set(key, {
          key,
          eco: registryEco(src.eco),
          parseEco: src.eco,
          name: d.name,
          declaredName: d.declaredName,
          lookupName: key,
          section: d.section || '',
          spec: d.spec || '',
          source: 'registry',
          hint: null,
          hints: [],
          sourceFile: src.url,
          sourceLocal: src.file
        });
      }
    }
    fileSummary.push({ file: src.file, eco: src.eco, parseOk: res.ok, declarations: res.declarations.length, ...counts, hints: res.hints, warnings: res.warnings });
  }
  return { frame, nonReg, fileSummary };
}

function buildEntries({ frame, nonReg }) {
  const rng = H.mulberry32(SEED);
  const entries = [];
  const protocol = {};

  for (const [parseEco, regEco] of Object.entries({ npm: 'npm', python: 'pypi', ruby: 'ruby' })) {
    const regFrame = frame[parseEco];
    const nonRegFrame = nonReg[parseEco];
    const specialMap = new Map();

    // 1. All current non-registry declarations from the 14 manifests.
    for (const [key, entry] of nonRegFrame.entries()) specialMap.set(key, Object.assign({}, entry));

    // 2. Survey findings: resolve against current parsed declarations or replay
    // the two recorded findings whose declarations are absent/commented in the
    // current revision of the source files.
    for (const f of FINDINGS.filter((x) => x.eco === regEco)) {
      const key = normalize(regEco, f.name);
      let entry = regFrame.get(key) || specialMap.get(key);
      if (entry) {
        entry = Object.assign({}, entry, { finding: true, findingOccurrences: f.occurrences });
      } else if (f.name === 'omniauth-france_connect') {
        entry = {
          key, eco: regEco, parseEco, name: f.name, declaredName: f.name, lookupName: key,
          section: 'gem', spec: '', source: 'registry', hint: null, hints: [],
          sourceFile: f.sourceFile, sourceLocal: null, finding: true, findingOccurrences: f.occurrences,
          replayNote: 'survey finding; not present in the current revision of the source Gemfile'
        };
      } else if (f.name === 'railsyard-markdown-content') {
        entry = {
          key, eco: regEco, parseEco, name: f.name, declaredName: f.name, lookupName: null,
          section: 'gem', spec: ", :path => 'vendor/gems/railsyard-markdown-content'",
          source: 'non_registry', hint: 'path_source', hints: ['path_source'],
          sourceFile: f.sourceFile, sourceLocal: 'railsyard__railsyardcms__raw__master__Gemfile',
          finding: true, findingOccurrences: f.occurrences,
          replayNote: 'survey finding; source line is commented in the current Gemfile; declaration replayed with recorded path spec'
        };
      } else if (f.name === 'potchain-api' || f.name === '@sb/cli' || f.name === '@sb/core') {
        throw new Error(`Missing current non-registry finding ${regEco}:${f.name}`);
      } else {
        throw new Error(`Unhandled missing finding ${regEco}:${f.name}`);
      }
      specialMap.set(key, entry);
    }

    const special = [...specialMap.values()];
    if (special.length > TARGET) throw new Error(`special entries exceed target for ${parseEco}: ${special.length}`);
    const specialKeys = new Set(special.map((e) => e.key));
    const pool = [...regFrame.values()].filter((e) => !specialKeys.has(e.key));
    const need = TARGET - special.length;
    const sampled = shuffle(pool, rng).slice(0, need).map((e) => Object.assign({}, e, {
      finding: false, findingOccurrences: 0, sampled: true,
      stratum: 'sampled_registry'
    }));

    const all = special.map((e) => Object.assign(e, {
      stratum: e.finding ? (e.source === 'non_registry' ? 'finding_non_registry' : 'finding_registry') : 'non_registry_extra',
      sampled: false
    })).concat(sampled);
    all.sort((a, b) => (a.source === b.source ? a.name.localeCompare(b.name) : (a.source === 'non_registry' ? -1 : 1)));
    for (const e of all) {
      e.eco = regEco;
      e.key = `${regEco}:${e.lookupName || e.name}`;
    }
    entries.push(...all);

    protocol[regEco] = {
      target: TARGET,
      special: special.length,
      findingsUnique: special.filter((e) => e.finding).length,
      findingOccurrences: special.reduce((a, e) => a + (e.finding ? e.findingOccurrences : 0), 0),
      registryFindings: special.filter((e) => e.finding && e.source === 'registry').length,
      nonRegistryFindings: special.filter((e) => e.finding && e.source === 'non_registry').length,
      nonRegistryTotal: all.filter((e) => e.source === 'non_registry').length,
      nonRegistryExtra: special.filter((e) => !e.finding && e.source === 'non_registry').length,
      sampledRegistry: sampled.length,
      poolRemaining: pool.length
    };
  }
  return { entries, protocol };
}

function gemLine(e) {
  let line = `gem "${e.declaredName}"`;
  if (e.spec) {
    const s = e.spec.trim();
    line += s.startsWith(',') ? e.spec : `, ${e.spec}`;
  }
  return line;
}

function writeCorpusFiles(entries) {
  const npm = entries.filter((e) => e.eco === 'npm');
  const pypi = entries.filter((e) => e.eco === 'pypi');
  const ruby = entries.filter((e) => e.eco === 'ruby');
  for (const d of ['npm', 'python', 'ruby']) fs.mkdirSync(path.join(OUT, d), { recursive: true });

  const deps = {};
  for (const e of npm) {
    deps[e.declaredName] = e.spec || (e.source === 'registry' ? '^1.0.0' : '');
  }
  fs.writeFileSync(path.join(OUT, 'npm', 'package.json'),
    JSON.stringify({ name: 'paco-comparative-corpus-npm', version: '1.0.0', private: true, dependencies: deps }, null, 2) + '\n');

  const pyLines = pypi.map((e) => `${e.declaredName}${e.spec || ''}`);
  fs.writeFileSync(path.join(OUT, 'python', 'requirements.txt'), pyLines.join('\n') + '\n');

  const gemLines = ['source "https://rubygems.org"', ''];
  for (const e of ruby) gemLines.push(gemLine(e));
  fs.writeFileSync(path.join(OUT, 'ruby', 'Gemfile'), gemLines.join('\n') + '\n');

  const lock = ['GEM', '  remote: https://rubygems.org/', '  specs:'];
  for (const e of ruby.filter((x) => x.source === 'registry')) lock.push(`    ${e.declaredName} (1.0.0)`);
  const gitGems = ruby.filter((e) => e.source === 'non_registry' && e.hint !== 'path_source');
  const pathGems = ruby.filter((e) => e.source === 'non_registry' && e.hint === 'path_source');
  if (gitGems.length) {
    lock.push('', 'GIT', '  remote: https://example.invalid/repo.git', '  revision: 0000000000000000000000000000000000000000', '  specs:');
    for (const e of gitGems) lock.push(`    ${e.declaredName} (1.0.0)`);
  }
  if (pathGems.length) {
    lock.push('', 'PATH', '  remote: vendor/gems', '  specs:');
    for (const e of pathGems) lock.push(`    ${e.declaredName} (1.0.0)`);
  }
  lock.push('', 'PLATFORMS', '  ruby', '', 'DEPENDENCIES');
  for (const e of ruby) lock.push(`  ${e.declaredName}${e.source === 'non_registry' ? '!' : ''}`);
  lock.push('', 'BUNDLED WITH', '   2.5.0', '');
  fs.writeFileSync(path.join(OUT, 'ruby', 'Gemfile.lock'), lock.join('\n'));
}

function roundtrip(entries) {
  const checks = {};
  const parsedByEco = {
    npm: C.parseManifest('npm', 'package.json', fs.readFileSync(path.join(OUT, 'npm', 'package.json'), 'utf8')),
    pypi: C.parseManifest('python', 'requirements.txt', fs.readFileSync(path.join(OUT, 'python', 'requirements.txt'), 'utf8')),
    ruby: C.parseManifest('ruby', 'Gemfile', fs.readFileSync(path.join(OUT, 'ruby', 'Gemfile'), 'utf8'))
  };
  for (const eco of ['npm', 'pypi', 'ruby']) {
    const expected = entries.filter((e) => e.eco === eco);
    const parsed = parsedByEco[eco];
    const expectedKeys = new Map(expected.map((e) => [normalize(eco, e.name), e]));
    const actualKeys = new Map(parsed.declarations.map((d) => [normalize(eco, d.lookupName || d.name), d]));
    const missing = [...expectedKeys.keys()].filter((k) => !actualKeys.has(k));
    const extra = [...actualKeys.keys()].filter((k) => !expectedKeys.has(k));
    const sourceMismatch = expected.filter((e) => {
      const a = actualKeys.get(normalize(eco, e.name));
      if (!a) return false;
      return (a.source === 'non_registry') !== (e.source === 'non_registry');
    }).map((e) => ({ name: e.name, expected: e.source, actual: actualKeys.get(normalize(eco, e.name)).source, hint: actualKeys.get(normalize(eco, e.name)).hint }));
    checks[eco] = { expected: expected.length, actual: parsed.declarations.length, ok: parsed.ok, missing, extra, sourceMismatch };
  }
  return checks;
}

function buildCorpus() {
  const { frame, nonReg, fileSummary } = loadFrame();
  const { entries, protocol } = buildEntries({ frame, nonReg });
  writeCorpusFiles(entries);
  const rt = roundtrip(entries);
  return { frame, fileSummary, entries, protocol, roundtrip: rt };
}

if (require.main === module) {
  const { entries, protocol, roundtrip, fileSummary } = buildCorpus();
  const corpus = {
    generatedAt: new Date().toISOString(),
    description: '144-entry stratified comparative corpus (48 unique declarations per ecosystem) drawn from the 14 public manifests behind the March 2026 field survey.',
    sourceFiles: SOURCES,
    sourceFileSummaries: fileSummary,
    selectionSeed: SEED,
    targetPerEcosystem: TARGET,
    findings: FINDINGS,
    findingOccurrences: FINDINGS.reduce((a, f) => a + f.occurrences, 0),
    protocol,
    totalEntries: entries.length,
    countsByClass: {
      registry: entries.filter((e) => e.source === 'registry').length,
      nonRegistry: entries.filter((e) => e.source === 'non_registry').length
    },
    entries,
    roundtrip
  };
  fs.writeFileSync(path.join(OUT, 'corpus.json'), JSON.stringify(corpus, null, 2));
  console.log('=== Comparative corpus built ===');
  for (const [eco, p] of Object.entries(protocol)) console.log(eco, JSON.stringify(p));
  console.log('total entries:', entries.length, 'registry:', corpus.countsByClass.registry, 'non-registry:', corpus.countsByClass.nonRegistry);
  console.log('finding occurrences:', corpus.findingOccurrences, 'unique finding names:', entries.filter((e) => e.finding).length);
  for (const [eco, r] of Object.entries(roundtrip)) console.log('roundtrip', eco, JSON.stringify(r));
  if (entries.length !== 144) throw new Error('bad entry count');
  for (const r of Object.values(roundtrip)) {
    if (r.missing.length || r.extra.length || r.sourceMismatch.length || !r.ok) throw new Error('roundtrip mismatch');
  }
}

module.exports = { buildCorpus, SOURCES, FINDINGS };
