<p align="center">
  <img src="./icons/icon128.png" alt="PACO Logo" width="150" height="150" />
</p>

<h1 align="center">⚡ PACO v3.2 – Dependency Hunter</h1>

<p align="center">
🛡️ Advanced Chrome Extension to detect unpublished, removed, or suspicious dependencies across GitHub repositories.
</p>

<p align="center">
Lightweight • Fast • Security-Focused • Zero Tracking
</p>

<p align="center">

<img src="https://img.shields.io/github/stars/r00tSid/PACO-Package-Confuser?style=for-the-badge">
<img src="https://img.shields.io/github/forks/r00tSid/PACO-Package-Confuser?style=for-the-badge">
<img src="https://img.shields.io/github/license/r00tSid/PACO-Package-Confuser?style=for-the-badge">
<img src="https://img.shields.io/badge/Security-SupplyChain-red?style=for-the-badge">
<img src="https://img.shields.io/badge/Extension-Chrome-green?style=for-the-badge">

</p>

<p align="center">
  <a href="https://www.producthunt.com/posts/paco-package-confuser?embed=true&utm_source=badge-featured&utm_medium=badge&utm_souce=badge-paco&#0045;package&#0045;confuser" target="_blank">
  <img src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=962953&theme=dark&t=1746719637755" alt="PACO Package Confuser | Product Hunt" width="250" height="54" />
  </a>
</p>

---



# 🎬 PACO in Action

PACO scanning a GitHub repository and detecting an unpublished dependency that could potentially lead to a **dependency confusion vulnerability**.

<p align="center">
  <img src="icons/3.1.png" alt="Extension Screenshot" width="240">
  <img src="icons/paco-demo.gif" alt="Demo Video" width="720">
</p>

---

# 🏆 Real World Impact:

<p align="center">
  <img src="icons/cloudflare_bounty.jpg" alt="Cloudflare Bounty" width="500">
  <img src="icons/microsoft_response.jpg" alt="Microsoft Acknowledgement" width="240">
</p>

PACO has been used to identify **real dependency confusion vulnerabilities** in bug bounty programs.

Findings discovered using PACO resulted in the following rewards:

- 💰 **$625 – Cloudflare Bug Bounty**
- 💰 **$350 – Cloudflare Bug Bounty**


These findings demonstrate how **supply-chain vulnerabilities still exist in modern software ecosystems**.

PACO helps security researchers and developers identify such risks before attackers do.

---

## 👨‍🔬 Tested By

**Sidhanta Palei (@r00tSid)**  
Security Researcher | Bug Bounty Hunter

---

# ⚠️ What is Dependency Confusion?

Dependency Confusion (Substitution Attack) is a **supply-chain vulnerability** where an attacker publishes a malicious package with the same name as an internal/private dependency.

If the build system prefers public registries, it may install the malicious package instead.

This can result in:

- Remote Code Execution
- Data Exfiltration
- CI/CD Compromise
- Supply Chain Attacks

PACO helps identify such risks early.

---

# 🚀 What is PACO?

**PACO (Package Confuser)** is a Chrome Extension designed to help developers and security researchers identify:

- 🔴 Unpublished packages
- ❌ Non-existent dependencies
- ⚠️ Potential dependency confusion risks
- 📦 Broken or removed packages

It scans public GitHub repositories and validates dependencies directly against official package registries.

---

# 🆕 What’s New in v3.2

v3.2 aligns the released extension with the state model described in the PACO paper
(release v3.2.0; the March 2026 field survey remains the archived v3.1 run).

## 🛡️ Robust registry client

- Explicit **10 s request timeout** per lookup (`AbortController`)
- **Retries** (2 retries, exponential backoff 500 ms → 1 s) on timeout, network errors and HTTP 408/425/429/500/502/503/504
- Honours **`Retry-After`** (delta-seconds or HTTP-date, capped at 30 s)
- Explicit **`INCONCLUSIVE`** state when retries are exhausted or a 200 response body is malformed (e.g. unparseable JSON) — a failed request is never counted as registry absence
- **Error log** in the JSON export (inconclusive entries, retried lookups, parse errors)

## 💾 Persistent scan state

- The scan job (queue, progress, results, options) is checkpointed in `chrome.storage.local` after every batch
- An interrupted scan (service-worker restart, browser reopen) shows a **Resume** button in the popup and is recovered automatically on startup

## 📦 Broader manifest coverage

- `package.json`: `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`; `npm:` aliases resolved to the target package; `file:`, `link:`, `workspace:`, git and URL specifiers classified as non-registry declarations (not queried)
- `requirements*.txt`: PEP 508 names with extras, version specifiers, environment markers, line continuations; direct references (`name @ url`), VCS/editable/local paths classified as non-registry; `--extra-index-url` and related options recorded as context hints
- `pyproject.toml`: PEP 621 `[project] dependencies` and optional dependency groups; Poetry dependency tables (including `git`/`path`/`url` sources)
- `Pipfile`: `[packages]` and `[dev-packages]`
- `Gemfile` (excluding `Gemfile.lock`): `gem` declarations with `git:`/`github:`/`path:` detection, per-source blocks, groups and conditional declarations recorded as context hints

## 🧭 Context hints and triage

- For scoped npm names that are registry-absent, PACO performs one scope-search hint check (does any public package exist under the scope?) and reports `scope_owned`, `scope_unclaimed` or `scope_unknown` along with a preliminary `triage` label (`owned_scope`, `candidate`, `scope_unknown`). This is a context hint, not a security verdict.

## 🧪 Reproducible test suite

`tests/` contains Node.js scripts and fixtures for parser evaluation, a labelled benchmark against a scripted mock registry, system tests, performance runs and live smoke checks.

---

# 🆕 What’s New in v3.1

PACO has evolved significantly from its initial release.

## 🔥 Smart Ecosystem Auto-Detection

PACO now automatically detects ecosystem based on:

- `Gemfile` → Ruby
- `package.json` → NPM
- `requirements.txt` → Python

Works on:

- Repository pages
- Blob/file pages
- GitHub search result pages

Detection priority:

1. URL-based detection
2. Repository file fallback

---

## 📦 JSON Export Support

One-click **SAVE SCAN RESULTS** button downloads a structured JSON report containing:

- Target URL
- Ecosystem
- Total dependencies scanned
- Total findings
- Timestamp
- Detailed findings list

---

## 🧠 Intelligent Deduplication

- Prevents duplicate dependency scans
- Prevents duplicate findings
- Optimized request queue for performance

---

## 🔎 Improved Search Page Handling

Fully supports scanning directly from GitHub search result pages.

Ecosystem detection is now **context-aware and URL-driven**.

---

# 🛠 Installation

1. Open **Google Chrome**
2. Navigate to chrome://extension
3. Enable **Developer Mode**
4. Click **Load Unpacked**
5. Select the PACO project folder
6. Done ✅

---

# 🎯 How to Use

1. Visit:

- A GitHub repository
- A dependency file (`Gemfile`, `package.json`, `requirements.txt`)
- A GitHub search results page

2. Click the **PACO extension icon**

3. Click **INITIATE SCAN**

4. PACO will:

- Detect ecosystem automatically
- Extract dependencies
- Query official registries
- Flag high-risk packages

5. Click **SAVE SCAN RESULTS** to download JSON report.

---

# 🔍 Supported Ecosystems

| Ecosystem | Files Scanned | Registry |
|-----------|--------------|----------|
| **Node.js** | `package.json` | registry.npmjs.org |
| **Ruby** | `Gemfile` (not `Gemfile.lock`) | rubygems.org |
| **Python** | `requirements*.txt`, `pyproject.toml`, `Pipfile` | pypi.org |

> More ecosystems coming soon: **Go Modules, Cargo, NuGet, Maven**

---

# 🧠 How PACO Works

### 1️⃣ Content Script
Detects repository context and extracts dependency files.

### 2️⃣ Dependency Extraction

- JSON + TOML parsing (NPM, Python `pyproject.toml`/`Pipfile`)
- Line-based PEP 508 subset parser (Python requirements)
- Block-aware `gem` parser (Ruby)

### 3️⃣ Registry Validation

Queries official registries to detect:

- ✅ Published
- ❌ Not Found
- 🔴 Unpublished
- ⚠️ Inconclusive (timeout / retry budget exhausted / malformed response)

### 4️⃣ Smart Filtering

- Deduplicates dependencies
- Handles concurrency efficiently (cap 40 lookups)
- Checkpoints job state in `chrome.storage.local` for recovery
- Provides clean JSON export including `counts`, `contextHints` and `errorLog`

---

# 📊 Example JSON Export

```json
{
 "timestamp": "2026-02-12T18:32:11Z",
 "target": "https://github.com/org/repo",
 "ecosystem": "RUBY",
 "totalDependencies": 14,
 "totalFindings": 1,
 "findings": [
  {
    "name": "example-package",
    "type": "ruby",
    "status": "Unpublished"
  }
 ]
}
```

## 🛠 Tech Stack

| Layer             | Tech Used                                |
| ----------------- | ---------------------------------------- |
| **Platform**      | Chrome Extension (Manifest V3)           |
| **Frontend**      | HTML, CSS, Vanilla JavaScript            |
| **Backend Logic** | Fetch API, async/await, RegEx            |
| **Concurrency**   | Custom batch queue with smart throttling |
| **Messaging**     | Chrome runtime message passing           |

---

## 🗂 Project Structure

```
paco/
├── background.js      # Service worker: manifest fetch, job execution, persistence
├── core.js            # Shared parsers, registry client, ScanJob (browser + Node)
├── content.js         # Scans GitHub pages for manifest links
├── manifest.json      # Chrome extension config (Manifest V3)
├── popup.html         # Extension popup UI
├── popup.js           # Popup logic and messaging
├── styles.css         # UI styling
├── icons/             # Icon assets (128x128, etc.)
└── tests/             # Node.js test suite, fixtures and measured results
```

---


## 👨‍💻 Authors

* **Anurag Kumar** – [@anurag6240](https://github.com/anurag6240)
* **Sidhanta Palei** – [@r00tSid](https://github.com/r00tSid)

---

## 📘 Attribution

* GitHub logo used under fair use ([GitHub Brand Guidelines](https://github.com/logos)).
* This extension is **not affiliated with or endorsed by GitHub**.

---


