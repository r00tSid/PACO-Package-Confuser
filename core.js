/*
 * PACO core (v3.2.0)
 * Shared by the Chrome extension (service worker via importScripts) and the
 * Node.js test/benchmark harness (module.exports).
 *
 * Implements:
 *   - manifest discovery filters (package.json, requirements*.txt, pyproject.toml,
 *     Pipfile, Gemfile) and format-specific parsers
 *   - registry lookup client with explicit request timeout, retries on
 *     timeout/network/408/425/429/5xx, Retry-After support, and an explicit
 *     INCONCLUSIVE state for exhausted or malformed responses
 *   - npm scope-ownership hint for scoped registry-absent names
 *   - a resumable, serialisable ScanJob used for Chrome-storage persistence
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PACOCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = '3.2.0';

  const STATES = Object.freeze({
    PUBLISHED: 'published',
    REGISTRY_ABSENT: 'registry_absent',
    REMOVED: 'removed',
    INCONCLUSIVE: 'inconclusive',
    NON_REGISTRY: 'non_registry'
  });

  const STATE_LABELS = Object.freeze({
    published: 'Published',
    registry_absent: 'Not Found',
    removed: 'Unpublished',
    inconclusive: 'Inconclusive',
    non_registry: 'Non-Registry'
  });

  const DEFAULTS = Object.freeze({
    timeoutMs: 10000,
    maxRetries: 2,
    backoffMs: 500,
    maxRetryAfterMs: 30000,
    concurrency: 40,
    scopeCheck: true
  });

  const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);

  /* ======================================================================
     NAME NORMALISATION
     ====================================================================== */

  function normalizeName(eco, name) {
    const n = String(name == null ? '' : name).trim();
    if (eco === 'pypi') {
      return n.toLowerCase().replace(/[-_.]+/g, '-');
    }
    return n;
  }

  /* ======================================================================
     MANIFEST DISCOVERY FILTER
     ====================================================================== */

  function basename(pathOrUrl) {
    const clean = String(pathOrUrl == null ? '' : pathOrUrl).split(/[?#]/)[0];
    const parts = clean.split('/');
    return parts[parts.length - 1] || '';
  }

  function manifestKind(pathOrUrl) {
    const b = basename(pathOrUrl);
    if (!b) return null;
    if (/^package\.json$/i.test(b)) return 'npm';
    // requirements.txt, requirements-dev.txt, dev-requirements.txt, requirements.prod.txt
    if (/^(?:[A-Za-z0-9._-]*-)?requirements(?:[._-][A-Za-z0-9._-]+)?\.txt$/i.test(b)) return 'python';
    if (/^pyproject\.toml$/i.test(b)) return 'python';
    if (/^Pipfile$/i.test(b)) return 'python';
    if (/^Gemfile(?:\.[^/]+)?$/i.test(b) && !/\.lock$/i.test(b)) return 'ruby';
    return null;
  }

  /* ======================================================================
     SPECIFIER CLASSIFICATION
     ====================================================================== */

  function classifyNpmSpec(name, spec) {
    const s = String(spec == null ? '' : spec).trim();
    if (/^npm:/i.test(s)) {
      const rest = s.slice(4).trim();
      const at = rest.lastIndexOf('@');
      const target = at > 0 ? rest.slice(0, at) : rest;
      return { source: 'registry', lookupName: target.trim() || name, hint: 'npm_alias' };
    }
    if (/^file:/i.test(s)) return { source: 'non_registry', hint: 'file_source' };
    if (/^link:/i.test(s)) return { source: 'non_registry', hint: 'link_source' };
    if (/^portal:/i.test(s)) return { source: 'non_registry', hint: 'portal_source' };
    if (/^workspace:/i.test(s)) return { source: 'non_registry', hint: 'workspace_source' };
    if (/^(git\+|git:|github:|gitlab:|bitbucket:)/i.test(s)) return { source: 'non_registry', hint: 'git_source' };
    if (/^https?:\/\//i.test(s)) return { source: 'non_registry', hint: 'url_source' };
    if (/^(?:\.{1,2}\/|\/|~\/)/.test(s)) return { source: 'non_registry', hint: 'path_source' };
    // GitHub shorthand: "user/repo" or "user/repo#ref"
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#.*)?$/.test(s)) return { source: 'non_registry', hint: 'git_source' };
    return { source: 'registry', lookupName: name, hint: null };
  }

  /* ======================================================================
     package.json PARSER
     ====================================================================== */

  function parsePackageJson(text) {
    const out = { ok: true, kind: 'package.json', declarations: [], hints: [], warnings: [] };
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      out.ok = false;
      out.error = 'json_parse_error';
      out.warnings.push('json_parse_error');
      return out;
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      out.ok = false;
      out.error = 'json_not_object';
      out.warnings.push('json_not_object');
      return out;
    }
    const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
    for (const section of sections) {
      const obj = json[section];
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      for (const key of Object.keys(obj)) {
        const declaredName = String(key).trim();
        if (!declaredName) continue;
        const spec = typeof obj[key] === 'string' ? obj[key] : String(obj[key]);
        const cls = classifyNpmSpec(declaredName, spec);
        if (cls.source === 'non_registry') {
          out.declarations.push({
            eco: 'npm', name: declaredName, declaredName, lookupName: null,
            section, spec, source: 'non_registry', hint: cls.hint, hints: [cls.hint]
          });
        } else {
          const lookupName = String(cls.lookupName).trim();
          out.declarations.push({
            eco: 'npm', name: lookupName, declaredName, lookupName,
            section, spec, source: 'registry', hint: cls.hint, hints: cls.hint ? [cls.hint] : []
          });
          if (cls.hint) out.hints.push(cls.hint);
        }
      }
    }
    return out;
  }

  /* ======================================================================
     PYTHON: requirements.txt / PEP 508 subset
     ====================================================================== */

  function stripReqComment(line) {
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        return line.slice(0, i);
      }
    }
    return line;
  }

  function logicalRequirementLines(text) {
    const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let buf = '';
    for (const line of raw) {
      const stripped = stripReqComment(line);
      if (/\\\s*$/.test(stripped)) {
        buf += stripped.replace(/\\\s*$/, '') + ' ';
        continue;
      }
      out.push((buf + stripped).trim());
      buf = '';
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }

  function extractEggName(url) {
    const m = url.match(/[#&]egg=([^&\s]+)/);
    if (!m) return null;
    let n = decodeURIComponent(m[1]);
    n = n.replace(/\[.*\]$/, '');
    return n || null;
  }

  /**
   * Parse one PEP 508-style requirement line.
   * Returns {source:'registry'|'non_registry', ...} or null (empty) or {warning}.
   */
  function parseRequirementString(raw) {
    const str = String(raw == null ? '' : raw).trim();
    if (!str) return null;

    // Direct reference: "name @ url"
    const direct = str.match(/^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*@\s*(.+)$/);
    if (direct && !/\s/.test(direct[1])) {
      return {
        source: 'non_registry', name: direct[1], declaredName: direct[1],
        hint: 'direct_url', spec: direct[2].trim()
      };
    }
    // VCS or URL requirement
    if (/^(?:git\+|hg\+|svn\+|bzr\+|git:\/\/|https?:\/\/|ssh:\/\/)/i.test(str)) {
      const egg = extractEggName(str);
      return {
        source: 'non_registry',
        name: egg || str.split(/[?#]/)[0].split('/').pop() || '(url)',
        declaredName: egg || '(url)',
        hint: 'vcs_or_url_source', spec: str
      };
    }
    // Local path or archive
    if (/^(?:\.{1,2}\/|\/|~\/)/.test(str) || /^[^\s=<>!~]+\.(?:whl|tar\.gz|tgz|zip)$/i.test(str)) {
      const base = str.split(/[?#]/)[0].split('/').pop() || str;
      return { source: 'non_registry', name: base, declaredName: base, hint: 'local_path', spec: str };
    }
    // Standard PEP 508 name
    const m = str.match(/^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(.*)$/);
    if (!m) {
      return { warning: 'unparsed_requirement: ' + str };
    }
    const name = m[1];
    return { source: 'registry', name, declaredName: name, hint: null, spec: (m[2] || '').trim() };
  }

  function parseRequirements(text) {
    const out = { ok: true, kind: 'requirements.txt', declarations: [], hints: [], warnings: [] };
    const addHint = (h) => { if (out.hints.indexOf(h) === -1) out.hints.push(h); };
    const lines = logicalRequirementLines(text);
    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith('-')) {
        // pip option line
        if (/^(?:--extra-index-url|--index-url|-i)(?:\s+|=)/i.test(line)) {
          addHint(/^--?extra-index-url/i.test(line) ? 'extra_index_configured' : 'custom_index_configured');
        } else if (/^(?:--find-links|-f)(?:\s+|=)/i.test(line)) {
          addHint('find_links_configured');
        } else if (/^(?:-r|--requirement|-c|--constraint)(?:\s+|=)/i.test(line)) {
          addHint('recursive_include');
        } else if (/^(?:-e|--editable)(?:\s+|=)/i.test(line)) {
          const target = line.replace(/^(?:-e|--editable)(?:\s+|=)/i, '').trim();
          const sub = parseRequirementString(target);
          if (sub && sub.source === 'non_registry') {
            out.declarations.push({
              eco: 'pypi', name: sub.name, declaredName: sub.declaredName, lookupName: null,
              section: 'editable', spec: target, source: 'non_registry',
              hint: 'editable_source', hints: ['editable_source']
            });
          } else if (sub && sub.source === 'registry') {
            // e.g. "-e ." handled above; "-e somepkg" is unusual but treat as editable non-registry
            out.declarations.push({
              eco: 'pypi', name: sub.name, declaredName: sub.declaredName, lookupName: null,
              section: 'editable', spec: target, source: 'non_registry',
              hint: 'editable_source', hints: ['editable_source']
            });
          } else {
            addHint('editable_source');
          }
        }
        continue;
      }
      const parsed = parseRequirementString(line);
      if (!parsed) continue;
      if (parsed.warning) { out.warnings.push(parsed.warning); continue; }
      if (parsed.source === 'non_registry') {
        out.declarations.push({
          eco: 'pypi', name: parsed.name, declaredName: parsed.declaredName, lookupName: null,
          section: 'requirements', spec: parsed.spec || '', source: 'non_registry',
          hint: parsed.hint, hints: [parsed.hint]
        });
      } else {
        const lookupName = normalizeName('pypi', parsed.name);
        out.declarations.push({
          eco: 'pypi', name: lookupName, declaredName: parsed.name, lookupName,
          section: 'requirements', spec: parsed.spec || '', source: 'registry',
          hint: null, hints: []
        });
      }
    }
    return out;
  }

  /* ======================================================================
     MINIMAL TOML PARSER (for pyproject.toml and Pipfile)
     ====================================================================== */

  function stripTomlComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (q === '"' && c === '\\') { i++; continue; }
        if (c === q) q = null;
      } else if (c === '"' || c === "'") {
        q = c;
      } else if (c === '#') {
        return line.slice(0, i);
      }
    }
    return line;
  }

  function tomlStatementComplete(line) {
    let q = null;
    let depth = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (q === '"' && c === '\\') { i++; continue; }
        if (c === q) q = null;
      } else if (c === '"' || c === "'") {
        q = c;
      } else if (c === '[' || c === '{') {
        depth++;
      } else if (c === ']' || c === '}') {
        depth--;
      }
    }
    return q === null && depth <= 0;
  }

  function splitTopLevel(str, sep) {
    const parts = [];
    let q = null;
    let depth = 0;
    let start = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) {
        if (q === '"' && c === '\\') { i++; continue; }
        if (c === q) q = null;
      } else if (c === '"' || c === "'") {
        q = c;
      } else if (c === '[' || c === '{') {
        depth++;
      } else if (c === ']' || c === '}') {
        depth--;
      } else if (c === sep && depth === 0) {
        parts.push(str.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(str.slice(start));
    return parts;
  }

  function findTopLevelEquals(str) {
    let q = null;
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) {
        if (q === '"' && c === '\\') { i++; continue; }
        if (c === q) q = null;
      } else if (c === '"' || c === "'") {
        q = c;
      } else if (c === '[' || c === '{') {
        depth++;
      } else if (c === ']' || c === '}') {
        depth--;
      } else if (c === '=' && depth === 0) {
        return i;
      }
    }
    return -1;
  }

  function parseTomlString(raw) {
    const s = raw.trim();
    if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
      try { return JSON.parse(s); } catch (e) {
        return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }
    if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
      return s.slice(1, -1);
    }
    return s;
  }

  function parseTomlValue(raw) {
    const s = raw.trim();
    if (!s) return '';
    if (s[0] === '"' || s[0] === "'") {
      // make sure the whole value is a single string (not "a" + ...)
      return parseTomlString(s);
    }
    if (s[0] === '[') {
      const inner = s.slice(1, s.lastIndexOf(']'));
      const parts = splitTopLevel(inner, ',');
      const arr = [];
      for (const p of parts) {
        const t = p.trim();
        if (!t) continue;
        arr.push(parseTomlValue(t));
      }
      return arr;
    }
    if (s[0] === '{') {
      const inner = s.slice(1, s.lastIndexOf('}'));
      const obj = {};
      for (const part of splitTopLevel(inner, ',')) {
        const t = part.trim();
        if (!t) continue;
        const eq = findTopLevelEquals(t);
        if (eq < 0) continue;
        let k = t.slice(0, eq).trim();
        k = k.replace(/^["']|["']$/g, '');
        obj[k] = parseTomlValue(t.slice(eq + 1));
      }
      return obj;
    }
    if (s === 'true') return true;
    if (s === 'false') return false;
    return s;
  }

  function parseToml(text) {
    const sections = {};
    const warnings = [];
    let ok = true;
    let current = '';
    const rawLines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    while (i < rawLines.length) {
      let line = stripTomlComment(rawLines[i]).trim();
      i++;
      if (!line) continue;
      let guard = 0;
      while (!tomlStatementComplete(line) && i < rawLines.length && guard < 500) {
        line += ' ' + stripTomlComment(rawLines[i]).trim();
        i++;
        guard++;
      }
      if (!tomlStatementComplete(line)) {
        ok = false;
        warnings.push('unterminated_toml_statement');
      }
      if (/^\[\[/.test(line)) {
        const m = line.match(/^\[\[\s*([^\]]+?)\s*\]\]\s*$/);
        current = '__array_table__';
        if (!m) warnings.push('malformed_toml_array_table');
        continue;
      }
      if (/^\[/.test(line)) {
        const m = line.match(/^\[\s*([^\]]+?)\s*\]\s*$/);
        if (!m) {
          ok = false;
          warnings.push('malformed_toml_table_header');
          continue;
        }
        current = m[1].split('.').map((p) => p.trim().replace(/^["']|["']$/g, '')).join('.');
        if (!sections[current]) sections[current] = [];
        continue;
      }
      const eq = findTopLevelEquals(line);
      if (eq < 0) {
        warnings.push('unparsed_toml_line');
        continue;
      }
      const rawKey = line.slice(0, eq).trim();
      const rawVal = line.slice(eq + 1).trim();
      const key = rawKey.split('.').map((p) => p.trim().replace(/^["']|["']$/g, '')).join('.');
      let val;
      try {
        val = parseTomlValue(rawVal);
      } catch (e) {
        ok = false;
        warnings.push('malformed_toml_value:' + key);
        continue;
      }
      if (current === '__array_table__') continue;
      if (!sections[current]) sections[current] = [];
      sections[current].push({ key, value: val, raw: rawVal });
    }
    return { ok, sections, warnings };
  }

  /* ======================================================================
     pyproject.toml
     ====================================================================== */

  function parsePyproject(text) {
    const out = { ok: true, kind: 'pyproject.toml', declarations: [], hints: [], warnings: [] };
    const toml = parseToml(text);
    for (const w of toml.warnings) out.warnings.push(w);
    if (!toml.ok) {
      out.ok = false;
      out.error = toml.warnings[0] || 'toml_parse_error';
    }
    const addHint = (h) => { if (out.hints.indexOf(h) === -1) out.hints.push(h); };

    function addRequirementString(str, section) {
      const parsed = parseRequirementString(str);
      if (!parsed) return;
      if (parsed.warning) { out.warnings.push(parsed.warning); return; }
      if (parsed.source === 'non_registry') {
        out.declarations.push({
          eco: 'pypi', name: parsed.name, declaredName: parsed.declaredName, lookupName: null,
          section, spec: parsed.spec || '', source: 'non_registry', hint: parsed.hint, hints: [parsed.hint]
        });
      } else {
        const lookupName = normalizeName('pypi', parsed.name);
        out.declarations.push({
          eco: 'pypi', name: lookupName, declaredName: parsed.name, lookupName,
          section, spec: parsed.spec || '', source: 'registry', hint: null, hints: []
        });
      }
    }

    // PEP 621: [project] dependencies and [project.optional-dependencies]
    for (const entry of toml.sections['project'] || []) {
      if (entry.key === 'dependencies' && Array.isArray(entry.value)) {
        for (const v of entry.value) if (typeof v === 'string') addRequirementString(v, 'project.dependencies');
      }
    }
    for (const group of Object.keys(toml.sections)) {
      if (group === 'project.optional-dependencies') {
        for (const entry of toml.sections[group]) {
          if (Array.isArray(entry.value)) {
            for (const v of entry.value) {
              if (typeof v === 'string') addRequirementString(v, 'project.optional-dependencies.' + entry.key);
            }
          }
        }
      }
    }

    // Poetry dependency tables
    function addPoetryTable(sectionName) {
      for (const entry of toml.sections[sectionName] || []) {
        const name = entry.key;
        if (!name || /^python$/i.test(name)) continue;
        const value = entry.value;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          let hint = null;
          if (value.git !== undefined) hint = 'git_source';
          else if (value.path !== undefined) hint = 'path_source';
          else if (value.url !== undefined) hint = 'url_source';
          if (hint) {
            out.declarations.push({
              eco: 'pypi', name, declaredName: name, lookupName: null,
              section: sectionName, spec: entry.raw, source: 'non_registry', hint, hints: [hint]
            });
            continue;
          }
        }
        if (typeof value === 'string') addRequirementString(name + (value ? ' ' + value : ''), sectionName);
        else {
          const lookupName = normalizeName('pypi', name);
          out.declarations.push({
            eco: 'pypi', name: lookupName, declaredName: name, lookupName,
            section: sectionName, spec: entry.raw, source: 'registry', hint: null, hints: []
          });
        }
      }
    }
    for (const sectionName of Object.keys(toml.sections)) {
      if (/^tool\.poetry\.(?:dev-)?dependencies$/.test(sectionName) ||
          /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(sectionName)) {
        addPoetryTable(sectionName);
      }
      if (sectionName === 'build-system') {
        for (const entry of toml.sections[sectionName]) {
          if (entry.key === 'requires' && Array.isArray(entry.value) && entry.value.length) addHint('build_system_requires');
        }
      }
    }
    return out;
  }

  /* ======================================================================
     Pipfile
     ====================================================================== */

  function parsePipfile(text) {
    const out = { ok: true, kind: 'Pipfile', declarations: [], hints: [], warnings: [] };
    const toml = parseToml(text);
    for (const w of toml.warnings) out.warnings.push(w);
    if (!toml.ok) {
      out.ok = false;
      out.error = toml.warnings[0] || 'toml_parse_error';
    }
    for (const sectionName of ['packages', 'dev-packages']) {
      for (const entry of toml.sections[sectionName] || []) {
        const name = entry.key;
        if (!name) continue;
        const value = entry.value;
        let hint = null;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          if (value.git !== undefined) hint = 'git_source';
          else if (value.path !== undefined) hint = 'path_source';
          else if (value.file !== undefined) hint = 'file_source';
        }
        if (hint) {
          out.declarations.push({
            eco: 'pypi', name, declaredName: name, lookupName: null,
            section: sectionName, spec: entry.raw, source: 'non_registry', hint, hints: [hint]
          });
        } else {
          const lookupName = normalizeName('pypi', name);
          out.declarations.push({
            eco: 'pypi', name: lookupName, declaredName: name, lookupName,
            section: sectionName, spec: entry.raw, source: 'registry', hint: null, hints: []
          });
        }
      }
    }
    return out;
  }

  /* ======================================================================
     Gemfile PARSER
     ====================================================================== */

  function stripRubyComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '\\') { i++; continue; }
        if (c === q) q = null;
      } else if (c === '"' || c === "'") {
        q = c;
      } else if (c === '#') {
        return line.slice(0, i);
      }
    }
    return line;
  }

  function isDefaultRubySource(url) {
    const u = String(url || '').trim().toLowerCase();
    return /^https?:\/\/(?:www\.)?rubygems\.org\/?(?:.*)?$/.test(u) || u === '';
  }

  function parseGemfile(text) {
    const out = { ok: true, kind: 'Gemfile', declarations: [], hints: [], warnings: [] };
    const addHint = (h) => { if (out.hints.indexOf(h) === -1) out.hints.push(h); };
    const rawLines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const stack = [];
    let globalSource = '';
    for (const rawLine of rawLines) {
      const line = stripRubyComment(rawLine).trim();
      if (!line) continue;

      // block terminators
      if (/^end\b/.test(line)) {
        if (stack.length) stack.pop();
        continue;
      }
      // source "url" do ... end
      let m = line.match(/^source\s*\(?\s*(['"])([^'"]+)\1\s*\)?\s*do\b/);
      if (m) {
        stack.push({ type: 'source', url: m[2] });
        continue;
      }
      // global source "url"
      m = line.match(/^source\s*\(?\s*(['"])([^'"]+)\1\s*\)?\s*$/);
      if (m) {
        globalSource = m[2];
        if (!isDefaultRubySource(m[2])) addHint('private_source_block');
        continue;
      }
      // git_source(...) { ... } or git_source(:github) do ... end
      if (/^git_source\b/.test(line)) {
        if (/\bdo\b\s*$/.test(line)) stack.push({ type: 'other' });
        continue;
      }
      // other blocks ending with "do"
      if (/\bdo\b\s*$/.test(line)) {
        const conditional = /^(?:if|unless|case)\b/.test(line);
        stack.push({ type: conditional ? 'conditional' : 'other' });
        continue;
      }
      // conditional keywords without do
      if (/^(?:if|unless|case)\b/.test(line)) {
        stack.push({ type: 'conditional' });
        continue;
      }
      if (/^(?:else|elsif|when)\b/.test(line)) continue;
      if (/^gemspec\b/.test(line)) {
        addHint('gemspec_directive');
        continue;
      }
      if (/^eval_gemfile\b/.test(line)) {
        addHint('recursive_include');
        continue;
      }
      if (/^gem\s*\(?\s*['"][^'"]*#\{/.test(line)) {
        out.warnings.push('dynamic_gem_name');
        addHint('dynamic_gem_name');
        continue;
      }
      const gm = line.match(/^gem\s*\(?\s*(['"])([^'"]*)\1(.*)$/);
      if (!gm) continue;
      const name = gm[2];
      const rest = gm[3] || '';
      if (!name) continue;
      const conditionalBlock = stack.some((b) => b.type === 'conditional');
      const privateBlock = stack.some((b) => b.type === 'source' && !isDefaultRubySource(b.url)) ||
        (!isDefaultRubySource(globalSource) && !stack.some((b) => b.type === 'source'));
      const isGit = /(?:^|[\s,(]):?(?:git|github|gist|bitbucket|gitlab)\s*(?::|=>)/.test(rest);
      const isPath = /(?:^|[\s,(]):?path\s*(?::|=>)/.test(rest);
      const condModifier = /(?:^|\s)(?:if|unless)\s/.test(rest);
      const srcOpt = rest.match(/(?:^|[\s,(]):?source\s*(?::|=>)\s*(['"])([^'"]+)\1/);
      const hints = [];
      if (isGit) hints.push('git_source');
      if (isPath) hints.push('path_source');
      if (condModifier || conditionalBlock) hints.push('conditional_declaration');
      if (srcOpt && !isDefaultRubySource(srcOpt[2])) hints.push('private_source_option');
      if (privateBlock) hints.push('private_source_block');
      for (const h of hints) addHint(h);
      if (isGit || isPath) {
        out.declarations.push({
          eco: 'ruby', name, declaredName: name, lookupName: null,
          section: 'gem', spec: rest.trim(), source: 'non_registry',
          hint: isGit ? 'git_source' : 'path_source', hints
        });
      } else {
        out.declarations.push({
          eco: 'ruby', name: name.trim(), declaredName: name, lookupName: name.trim(),
          section: 'gem', spec: rest.trim().replace(/^,\s*/, ''), source: 'registry',
          hint: null, hints
        });
      }
    }
    return out;
  }

  /* ======================================================================
     MANIFEST PARSER DISPATCH
     ====================================================================== */

  function parseManifest(eco, filename, text) {
    const b = basename(filename || '');
    let res;
    if (eco === 'npm') {
      res = parsePackageJson(text);
    } else if (eco === 'ruby') {
      res = parseGemfile(text);
    } else if (eco === 'python') {
      if (/^pyproject\.toml$/i.test(b)) res = parsePyproject(text);
      else if (/^Pipfile$/i.test(b)) res = parsePipfile(text);
      else res = parseRequirements(text);
    } else {
      res = { ok: false, kind: 'unknown', declarations: [], hints: [], warnings: ['unknown_ecosystem'], error: 'unknown_ecosystem' };
    }
    res.eco = eco;
    res.filename = b;
    return res;
  }

  /* ======================================================================
     REGISTRY CLIENT
     ====================================================================== */

  function buildRegistryUrl(eco, name, base) {
    const b = base ? String(base).replace(/\/+$/, '') : null;
    if (b) return b + '/' + eco + '/' + name;
    if (eco === 'npm') return 'https://registry.npmjs.org/' + name;
    if (eco === 'pypi') return 'https://pypi.org/pypi/' + name + '/json';
    if (eco === 'ruby') return 'https://rubygems.org/gems/' + name;
    throw new Error('unknown ecosystem: ' + eco);
  }

  function buildScopeSearchUrl(scope, base) {
    const b = base ? String(base).replace(/\/+$/, '') : null;
    const q = encodeURIComponent('scope:' + scope);
    if (b) return b + '/npm-search?text=' + q + '&size=5';
    return 'https://registry.npmjs.org/-/v1/search?text=' + q + '&size=5';
  }

  function parseRetryAfter(value, nowMs) {
    if (value == null) return null;
    const v = String(value).trim();
    if (!v) return null;
    if (/^\d+$/.test(v)) return Math.max(0, parseInt(v, 10) * 1000);
    const t = Date.parse(v);
    if (!isNaN(t)) return Math.max(0, t - (nowMs == null ? Date.now() : nowMs));
    return null;
  }

  /**
   * Interpret a registry response body/status. Pure function.
   */
  function interpretResponse(eco, status, bodyText) {
    if (status === 404) return { state: STATES.REGISTRY_ABSENT };
    if (status === 200) {
      const body = bodyText == null ? '' : String(bodyText);
      if (eco === 'npm') {
        let data;
        try { data = JSON.parse(body); } catch (e) { return { state: STATES.INCONCLUSIVE, error: 'malformed_json' }; }
        if (!data || typeof data !== 'object' || Array.isArray(data)) return { state: STATES.INCONCLUSIVE, error: 'malformed_json' };
        if (data.time && typeof data.time === 'object' && data.time.unpublished) return { state: STATES.REMOVED };
        return { state: STATES.PUBLISHED };
      }
      if (eco === 'pypi') {
        let data;
        try { data = JSON.parse(body); } catch (e) { return { state: STATES.INCONCLUSIVE, error: 'malformed_json' }; }
        if (!data || typeof data !== 'object' || Array.isArray(data)) return { state: STATES.INCONCLUSIVE, error: 'malformed_json' };
        return { state: STATES.PUBLISHED };
      }
      if (eco === 'ruby') {
        if (!body || body.length < 16) return { state: STATES.INCONCLUSIVE, error: 'empty_or_truncated_body' };
        const trimmed = body.trim();
        if (trimmed.startsWith('{')) {
          try {
            const data = JSON.parse(trimmed);
            if (data && typeof data === 'object' && data.time && data.time.unpublished) {
              return { state: STATES.REMOVED };
            }
          } catch (e) { /* not JSON; inspect as HTML page */ }
        }
        // RubyGems serves a 200 HTML page for gems whose versions are all yanked.
        if (/This gem is not currently hosted on RubyGems\.org/i.test(body)) {
          return { state: STATES.REMOVED };
        }
        return { state: STATES.PUBLISHED };
      }
    }
    return { state: STATES.INCONCLUSIVE, error: 'unexpected_status_' + status };
  }

  function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Query one package name with timeout, retries and Retry-After handling.
   */
  async function checkPackage(opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const eco = o.eco;
    const name = o.name;
    const fetchImpl = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw new Error('fetchImpl is required');
    const sleep = o.sleep || defaultSleep;
    const now = o.now || (() => Date.now());
    const url = buildRegistryUrl(eco, name, o.endpointBase);
    const started = now();
    let attempts = 0;
    let lastStatus = null;
    let lastError = null;
    let waitMs = 0;
    let usedRetryAfter = false;

    for (let attempt = 0; attempt <= o.maxRetries; attempt++) {
      attempts++;
      let res = null;
      let body = '';
      let err = null;
      let timedOut = false;
      const controller = new AbortController();
      let timer = null;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          try { controller.abort(); } catch (e) { /* ignore */ }
          const te = new Error('timeout');
          te.code = 'PACO_TIMEOUT';
          reject(te);
        }, o.timeoutMs);
      });
      try {
        res = await Promise.race([
          fetchImpl(url, {
            method: 'GET',
            cache: 'no-store',
            redirect: 'follow',
            signal: controller.signal,
            headers: { 'accept': 'application/json, text/html;q=0.9,*/*;q=0.8' }
          }),
          timeoutPromise
        ]);
        if (res) lastStatus = res.status;
        body = await Promise.race([res.text(), timeoutPromise]);
      } catch (e) {
        if (timedOut || (e && (e.code === 'PACO_TIMEOUT' || e.name === 'AbortError'))) {
          err = 'timeout';
        } else {
          err = (e && e.message) ? e.message : 'network_error';
        }
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (err) {
        lastError = err;
        if (attempt < o.maxRetries) {
          const delay = o.backoffMs * Math.pow(2, attempt);
          await sleep(delay);
          waitMs += delay;
          continue;
        }
        const elapsedMs = now() - started;
        return {
          eco, name, state: STATES.INCONCLUSIVE, label: STATE_LABELS.inconclusive,
          attempts, httpStatus: lastStatus, error: lastError, elapsedMs, waitMs, usedRetryAfter
        };
      }

      if (lastStatus === 200) {
        const interp = interpretResponse(eco, 200, body);
        const elapsedMs = now() - started;
        if (interp.state === STATES.INCONCLUSIVE) {
          return {
            eco, name, state: STATES.INCONCLUSIVE, label: STATE_LABELS.inconclusive,
            attempts, httpStatus: 200, error: interp.error || 'malformed_response',
            elapsedMs, waitMs, usedRetryAfter
          };
        }
        return {
          eco, name, state: interp.state, label: STATE_LABELS[interp.state],
          attempts, httpStatus: 200, error: null, elapsedMs, waitMs, usedRetryAfter
        };
      }

      if (lastStatus === 404) {
        return {
          eco, name, state: STATES.REGISTRY_ABSENT, label: STATE_LABELS.registry_absent,
          attempts, httpStatus: 404, error: null, elapsedMs: now() - started, waitMs, usedRetryAfter
        };
      }

      if (RETRYABLE_HTTP.has(lastStatus)) {
        lastError = 'http_' + lastStatus;
        if (attempt < o.maxRetries) {
          let ra = null;
          try {
            if (res && res.headers && typeof res.headers.get === 'function') {
              ra = parseRetryAfter(res.headers.get('retry-after'), now());
            }
          } catch (e) { ra = null; }
          let delay;
          if (ra != null) {
            delay = Math.min(ra, o.maxRetryAfterMs);
            usedRetryAfter = true;
          } else {
            delay = o.backoffMs * Math.pow(2, attempt);
          }
          await sleep(delay);
          waitMs += delay;
          continue;
        }
        return {
          eco, name, state: STATES.INCONCLUSIVE, label: STATE_LABELS.inconclusive,
          attempts, httpStatus: lastStatus, error: lastError,
          elapsedMs: now() - started, waitMs, usedRetryAfter
        };
      }

      // non-retryable unexpected status (e.g., 400, 401, 403, 410)
      return {
        eco, name, state: STATES.INCONCLUSIVE, label: STATE_LABELS.inconclusive,
        attempts, httpStatus: lastStatus, error: 'http_' + lastStatus,
        elapsedMs: now() - started, waitMs, usedRetryAfter
      };
    }

    return {
      eco, name, state: STATES.INCONCLUSIVE, label: STATE_LABELS.inconclusive,
      attempts, httpStatus: lastStatus, error: lastError || 'retries_exhausted',
      elapsedMs: now() - started, waitMs, usedRetryAfter
    };
  }

  /**
   * npm scope-ownership hint: does any public package exist under the scope?
   * Returns ownership: 'owned' | 'unclaimed' | 'unknown'.
   * This is a heuristic context hint, not proof of ownership.
   */
  async function checkScopeOwnership(scope, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const fetchImpl = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) return { scope, ownership: 'unknown', error: 'no_fetch' };
    const url = buildScopeSearchUrl(scope, o.endpointBase);
    const controller = new AbortController();
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { controller.abort(); } catch (e) { /* ignore */ }
        reject(new Error('timeout'));
      }, o.timeoutMs);
    });
    try {
      const res = await Promise.race([
        fetchImpl(url, { method: 'GET', cache: 'no-store', signal: controller.signal, headers: { 'accept': 'application/json' } }),
        timeoutPromise
      ]);
      if (!res || res.status !== 200) {
        return { scope, ownership: 'unknown', error: 'http_' + (res ? res.status : 'none') };
      }
      const text = await Promise.race([res.text(), timeoutPromise]);
      let data;
      try { data = JSON.parse(text); } catch (e) {
        return { scope, ownership: 'unknown', error: 'malformed_json' };
      }
      const objects = data && Array.isArray(data.objects) ? data.objects : [];
      const owned = objects.some((x) => x && x.package && typeof x.package.name === 'string' &&
        x.package.name.indexOf(scope + '/') === 0);
      return { scope, ownership: owned ? 'owned' : 'unclaimed', packsFound: objects.length };
    } catch (e) {
      return { scope, ownership: 'unknown', error: (e && e.message) ? e.message : 'error' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* ======================================================================
     RESUME-SAFE SCAN JOB
     ====================================================================== */

  function serialisableOptions(options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    return {
      timeoutMs: o.timeoutMs,
      maxRetries: o.maxRetries,
      backoffMs: o.backoffMs,
      maxRetryAfterMs: o.maxRetryAfterMs,
      concurrency: o.concurrency,
      scopeCheck: o.scopeCheck
    };
  }

  function scopeHints(scope) {
    if (!scope) return [];
    if (scope.ownership === 'owned') return ['scope_owned'];
    if (scope.ownership === 'unclaimed') return ['scope_unclaimed'];
    return ['scope_unknown'];
  }

  class ScanJob {
    constructor(config) {
      config = config || {};
      const options = serialisableOptions(config.options);
      this.version = VERSION;
      this.id = config.id || ('paco-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));
      this.target = config.target || '';
      this.ecosystem = config.eco || null;
      this.options = options;
      this.startedAt = typeof config.startedAt === 'number' ? config.startedAt : Date.now();
      this.updatedAt = this.startedAt;
      this.manifests = [];
      this.queue = [];
      this.nextIndex = 0;
      this.declarationsExtracted = 0;
      this.nonRegistry = [];
      this.parseErrors = [];
      this.outcomes = [];
      this.finished = false;
      this._queueKeys = new Map();
      this._build(config.manifests || []);
    }

    _build(manifests) {
      for (const m of manifests) {
        const eco = m.eco || this.ecosystem;
        const filename = m.filename || '';
        const sourceFile = m.sourceFile || filename;
        this.manifests.push({ filename, sourceFile, eco });
        const parsed = parseManifest(eco, filename, m.text == null ? '' : m.text);
        if (!parsed.ok) {
          this.parseErrors.push({ sourceFile, filename, eco, error: parsed.error || 'parse_error', warnings: parsed.warnings || [] });
          continue;
        }
        for (const d of parsed.declarations) {
          this.declarationsExtracted++;
          if (d.source === 'non_registry') {
            this.nonRegistry.push({
              name: d.name, declaredName: d.declaredName, type: d.eco, eco: d.eco,
              hint: d.hint, hints: d.hints || [], section: d.section || '',
              spec: d.spec || '', sourceFile
            });
            continue;
          }
          const key = d.eco + '\u0000' + d.name;
          const existing = this._queueKeys.get(key);
          if (existing) {
            if (existing.sourceFiles.indexOf(sourceFile) === -1) existing.sourceFiles.push(sourceFile);
            if (existing.declaredNames.indexOf(d.declaredName) === -1) existing.declaredNames.push(d.declaredName);
            if (existing.sections.indexOf(d.section) === -1) existing.sections.push(d.section);
            for (const h of (d.hints || [])) if (existing.hints.indexOf(h) === -1) existing.hints.push(h);
          } else {
            const item = {
              eco: d.eco,
              name: d.name,
              declaredNames: [d.declaredName],
              sections: [d.section || ''],
              sourceFiles: [sourceFile],
              hints: (d.hints || []).slice()
            };
            this._queueKeys.set(key, item);
            this.queue.push(item);
          }
        }
      }
    }

    snapshot() {
      return {
        version: this.version,
        id: this.id,
        target: this.target,
        ecosystem: this.ecosystem,
        options: this.options,
        startedAt: this.startedAt,
        updatedAt: this.updatedAt,
        manifests: this.manifests,
        queue: this.queue,
        nextIndex: this.nextIndex,
        declarationsExtracted: this.declarationsExtracted,
        nonRegistry: this.nonRegistry,
        parseErrors: this.parseErrors,
        outcomes: this.outcomes,
        finished: this.finished
      };
    }

    static resume(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') throw new Error('invalid scan snapshot');
      const job = Object.create(ScanJob.prototype);
      job.version = snapshot.version || VERSION;
      job.id = snapshot.id;
      job.target = snapshot.target || '';
      job.ecosystem = snapshot.ecosystem || null;
      job.options = Object.assign({}, DEFAULTS, snapshot.options || {});
      job.startedAt = snapshot.startedAt || Date.now();
      job.updatedAt = snapshot.updatedAt || job.startedAt;
      job.manifests = snapshot.manifests || [];
      job.queue = snapshot.queue || [];
      job.nextIndex = snapshot.nextIndex || 0;
      job.declarationsExtracted = snapshot.declarationsExtracted || 0;
      job.nonRegistry = snapshot.nonRegistry || [];
      job.parseErrors = snapshot.parseErrors || [];
      job.outcomes = snapshot.outcomes || [];
      job.finished = !!snapshot.finished;
      job._queueKeys = new Map();
      for (const item of job.queue) job._queueKeys.set(item.eco + '\u0000' + item.name, item);
      return job;
    }

    get total() { return this.queue.length; }
    get scanned() { return this.nextIndex; }
    get done() { return this.nextIndex >= this.queue.length; }

    counts() {
      let published = 0;
      let absent = 0;
      let removed = 0;
      let inconclusive = 0;
      for (const o of this.outcomes) {
        if (o.state === STATES.PUBLISHED) published++;
        else if (o.state === STATES.REGISTRY_ABSENT) absent++;
        else if (o.state === STATES.REMOVED) removed++;
        else if (o.state === STATES.INCONCLUSIVE) inconclusive++;
      }
      return {
        manifests: this.manifests.length,
        declarations: this.declarationsExtracted,
        lookups: this.queue.length,
        scanned: this.nextIndex,
        published,
        absent,
        removed,
        inconclusive,
        nonRegistry: this.nonRegistry.length,
        parseErrors: this.parseErrors.length
      };
    }

    /**
     * Process up to maxItems queued lookups. deps = {fetchImpl, sleep, now, endpointBase}
     */
    async runBatch(maxItems, deps) {
      const runtime = deps || {};
      const o = Object.assign({}, this.options, runtime);
      const batchSize = Math.max(1, maxItems || (this.options.concurrency * 2));
      const start = this.nextIndex;
      const end = Math.min(this.queue.length, start + batchSize);
      const items = this.queue.slice(start, end);
      const results = new Array(items.length);
      let cursor = 0;
      const concurrency = Math.max(1, Math.min(this.options.concurrency, items.length || 1));
      const self = this;

      async function worker() {
        while (true) {
          const idx = cursor++;
          if (idx >= items.length) return;
          const item = items[idx];
          let r;
          try {
            r = await checkPackage(Object.assign({}, o, { eco: item.eco, name: item.name }));
          } catch (e) {
            r = {
              eco: item.eco, name: item.name, state: STATES.INCONCLUSIVE,
              label: STATE_LABELS.inconclusive, attempts: 0, httpStatus: null,
              error: 'exception: ' + ((e && e.message) ? e.message : 'unknown'), elapsedMs: 0, waitMs: 0
            };
          }
          if (r.state === STATES.REGISTRY_ABSENT && item.eco === 'npm' &&
              /^@[^/]+\//.test(item.name) && self.options.scopeCheck) {
            const scope = item.name.slice(0, item.name.indexOf('/'));
            const sc = await checkScopeOwnership(scope, Object.assign({}, o, { eco: 'npm' }));
            r.scope = sc;
          }
          results[idx] = r;
        }
      }

      const workers = [];
      for (let w = 0; w < concurrency; w++) workers.push(worker());
      await Promise.all(workers);

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const r = results[i];
        const contextHints = [];
        for (const h of (item.hints || [])) if (contextHints.indexOf(h) === -1) contextHints.push(h);
        for (const h of scopeHints(r.scope)) if (contextHints.indexOf(h) === -1) contextHints.push(h);
        let triage = null;
        if (r.state === STATES.REGISTRY_ABSENT) {
          if (r.scope && r.scope.ownership === 'owned') triage = 'owned_scope';
          else if (r.scope && r.scope.ownership === 'unknown') triage = 'scope_unknown';
          else triage = 'candidate';
        }
        this.outcomes.push({
          eco: item.eco,
          type: item.eco,
          name: item.name,
          declaredNames: item.declaredNames,
          sections: item.sections,
          sourceFiles: item.sourceFiles,
          state: r.state,
          status: STATE_LABELS[r.state],
          attempts: r.attempts,
          httpStatus: r.httpStatus,
          error: r.error || null,
          elapsedMs: r.elapsedMs || 0,
          waitMs: r.waitMs || 0,
          usedRetryAfter: !!r.usedRetryAfter,
          contextHints,
          scopeOwnership: r.scope ? r.scope.ownership : null,
          triage
        });
      }

      this.nextIndex = end;
      this.updatedAt = Date.now();
      if (this.nextIndex >= this.queue.length) this.finished = true;
      return {
        processed: items.length,
        scanned: this.nextIndex,
        total: this.queue.length,
        counts: this.counts()
      };
    }

    async runAll(deps, opts) {
      const o = opts || {};
      const onProgress = o.onProgress || null;
      const batchSize = o.batchSize || (this.options.concurrency * 2);
      while (this.nextIndex < this.queue.length) {
        const p = await this.runBatch(batchSize, deps);
        if (onProgress) onProgress(p);
        if (o.stopAfter && this.nextIndex >= o.stopAfter) break;
      }
      return this.exportResult();
    }

    exportResult() {
      const c = this.counts();
      const findings = this.outcomes
        .filter((x) => x.state !== STATES.PUBLISHED)
        .map((x) => ({
          name: x.name,
          type: x.type,
          status: x.status,
          state: x.state,
          sourceFile: x.sourceFiles && x.sourceFiles.length ? x.sourceFiles[0] : '',
          sourceFiles: x.sourceFiles || [],
          attempts: x.attempts,
          httpStatus: x.httpStatus,
          error: x.error,
          contextHints: x.contextHints || [],
          scopeOwnership: x.scopeOwnership || null,
          triage: x.triage || null
        }));
      const errorLog = [];
      for (const x of this.outcomes) {
        if (x.state === STATES.INCONCLUSIVE || (x.error && x.attempts > 1)) {
          errorLog.push({
            name: x.name, type: x.type, state: x.state, httpStatus: x.httpStatus,
            error: x.error, attempts: x.attempts, sourceFile: x.sourceFiles && x.sourceFiles[0] ? x.sourceFiles[0] : ''
          });
        }
      }
      for (const pe of this.parseErrors) {
        errorLog.push({ name: pe.sourceFile, type: pe.eco, state: 'parse_error', error: pe.error, attempts: 0, sourceFile: pe.sourceFile });
      }
      return {
        version: this.version,
        scanId: this.id,
        timestamp: new Date(this.startedAt).toISOString(),
        durationMs: Math.max(0, this.updatedAt - this.startedAt),
        target: this.target,
        ecosystem: (this.ecosystem || '').toUpperCase(),
        totalDependencies: c.lookups,
        totalFindings: findings.length,
        counts: c,
        findings,
        nonRegistry: this.nonRegistry,
        parseErrors: this.parseErrors,
        errorLog
      };
    }
  }

  /* ======================================================================
     EXPORTS
     ====================================================================== */

  return {
    VERSION,
    STATES,
    STATE_LABELS,
    DEFAULTS,
    normalizeName,
    basename,
    manifestKind,
    classifyNpmSpec,
    parsePackageJson,
    parseRequirements,
    parsePyproject,
    parsePipfile,
    parseGemfile,
    parseManifest,
    parseToml,
    buildRegistryUrl,
    buildScopeSearchUrl,
    parseRetryAfter,
    interpretResponse,
    checkPackage,
    checkScopeOwnership,
    ScanJob
  };
});
