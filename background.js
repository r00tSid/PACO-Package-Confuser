/*
 * PACO background service worker (v3.2.0)
 * - scans manifests fetched from GitHub raw URLs
 * - delegates parsing and registry lookups to PACOCore (core.js)
 * - checkpoints scan state in chrome.storage.local so an interrupted scan can
 *   be resumed after a service-worker restart
 */
importScripts("core.js");

const C = self.PACOCore;
const STORAGE_KEY = "paco.pendingJob";
const BATCH_SIZE = 40;
const MANIFEST_TIMEOUT_MS = 15000;
const MANIFEST_RETRIES = 2;

let activeRunner = null;

/* ================================
   MESSAGE HELPERS
================================== */

function safeSendMessage(message) {
    try {
        chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError);
    } catch (e) {
        /* popup closed */
    }
}

function storageGet(key) {
    return new Promise((resolve) => {
        chrome.storage.local.get(key, (items) => {
            resolve((items && items[key]) || null);
        });
    });
}

function storageSet(key, value) {
    return new Promise((resolve) => {
        chrome.storage.local.set({ [key]: value }, () => resolve());
    });
}

function storageRemove(key) {
    return new Promise((resolve) => {
        chrome.storage.local.remove(key, () => resolve());
    });
}

/* ================================
   MANIFEST FETCH
================================== */

async function fetchManifestText(url) {
    let lastError = null;
    for (let attempt = 0; attempt <= MANIFEST_RETRIES; attempt++) {
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            try { controller.abort(); } catch (e) { /* ignore */ }
        }, MANIFEST_TIMEOUT_MS);
        try {
            const response = await fetch(url, { cache: "no-store", signal: controller.signal });
            if (response.status === 429 || response.status === 500 || response.status === 502 ||
                response.status === 503 || response.status === 504) {
                lastError = "http_" + response.status;
            } else if (!response.ok) {
                throw new Error("http_" + response.status);
            } else {
                return await response.text();
            }
        } catch (error) {
            lastError = timedOut ? "timeout" : ((error && error.message) || "network_error");
            if (error && /^http_(400|401|403|404|410)$/.test(lastError)) break;
        } finally {
            clearTimeout(timer);
        }
        if (attempt < MANIFEST_RETRIES) {
            await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        }
    }
    throw new Error("manifest_fetch_failed:" + (lastError || "unknown"));
}

/* ================================
   JOB PREPARATION
================================== */

async function prepareJob(request) {
    const selected = Array.isArray(request.selectedFiles) ? request.selectedFiles : [];
    const files = request.files || {};
    const manifests = [];
    const fetchErrors = [];
    const seen = new Set();

    for (const eco of selected) {
        const list = Array.isArray(files[eco]) ? files[eco] : [];
        for (const file of list) {
            if (!file || !file.url || seen.has(file.url)) continue;
            seen.add(file.url);
            const filename = C.basename(file.url);
            try {
                const text = await fetchManifestText(file.url);
                manifests.push({ eco, filename, sourceFile: file.url, text });
            } catch (error) {
                fetchErrors.push({
                    eco,
                    filename,
                    sourceFile: file.url,
                    error: (error && error.message) || "manifest_fetch_failed"
                });
            }
        }
    }

    const job = new C.ScanJob({
        eco: selected.length === 1 ? selected[0] : null,
        target: request.target || "",
        manifests,
        options: { concurrency: C.DEFAULTS.concurrency, scopeCheck: true }
    });
    job.parseErrors = job.parseErrors.concat(fetchErrors);
    return job;
}

/* ================================
   JOB EXECUTION + CHECKPOINTING
================================== */

function snapshotSummary(snapshot, running) {
    if (!snapshot) return { pending: false, running: false };
    const counts = { published: 0, absent: 0, removed: 0, inconclusive: 0 };
    for (const o of snapshot.outcomes || []) {
        if (o.state === C.STATES.PUBLISHED) counts.published++;
        else if (o.state === C.STATES.REGISTRY_ABSENT) counts.absent++;
        else if (o.state === C.STATES.REMOVED) counts.removed++;
        else if (o.state === C.STATES.INCONCLUSIVE) counts.inconclusive++;
    }
    return {
        pending: !snapshot.finished && (snapshot.nextIndex || 0) < (snapshot.queue || []).length,
        running: !!running,
        id: snapshot.id,
        target: snapshot.target || "",
        ecosystem: snapshot.ecosystem || "",
        scanned: snapshot.nextIndex || 0,
        total: (snapshot.queue || []).length,
        counts,
        updatedAt: snapshot.updatedAt || snapshot.startedAt || 0
    };
}

async function executeJob(job, isResume) {
    const runner = (async () => {
        await storageSet(STORAGE_KEY, job.snapshot());
        let lastProgress = null;
        while (job.nextIndex < job.queue.length) {
            const p = await job.runBatch(BATCH_SIZE, { fetchImpl: fetch, now: () => Date.now() });
            lastProgress = p;
            await storageSet(STORAGE_KEY, job.snapshot());
            safeSendMessage({
                action: "updateProgress",
                scanned: p.scanned,
                total: p.total,
                counts: p.counts,
                resumed: !!isResume
            });
        }
        job.updatedAt = Date.now();
        const exportData = job.exportResult();
        await storageRemove(STORAGE_KEY);
        safeSendMessage({
            action: "scanComplete",
            results: exportData.findings,
            counts: exportData.counts,
            export: exportData
        });
        return exportData;
    })();

    activeRunner = runner;
    try {
        return await runner;
    } finally {
        activeRunner = null;
    }
}

async function resumePendingJob() {
    if (activeRunner) return activeRunner;
    const snapshot = await storageGet(STORAGE_KEY);
    if (!snapshot || snapshot.finished) return null;
    if ((snapshot.nextIndex || 0) >= (snapshot.queue || []).length) {
        await storageRemove(STORAGE_KEY);
        return null;
    }
    const job = C.ScanJob.resume(snapshot);
    return executeJob(job, true);
}

/* ================================
   MESSAGE LISTENER
================================== */

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

    if (request.action === "checkUnpublishedPackages") {
        (async () => {
            try {
                await storageRemove(STORAGE_KEY);
                const job = await prepareJob(request);
                if (!job.queue.length) {
                    const exportData = job.exportResult();
                    await storageRemove(STORAGE_KEY);
                    safeSendMessage({ action: "scanComplete", results: [], counts: exportData.counts, export: exportData });
                    sendResponse({ results: [], export: exportData });
                    return;
                }
                const exportData = await executeJob(job, false);
                sendResponse({ results: exportData.findings, export: exportData });
            } catch (error) {
                console.error("PACO scan error:", error);
                sendResponse({ error: (error && error.message) || "scan_error" });
            }
        })();
        return true;
    }

    if (request.action === "resumeScan") {
        resumePendingJob()
            .then((exportData) => {
                if (exportData) sendResponse({ results: exportData.findings, export: exportData });
                else sendResponse({ results: [], error: "no_pending_job" });
            })
            .catch((error) => sendResponse({ error: (error && error.message) || "resume_error" }));
        return true;
    }

    if (request.action === "getScanState") {
        storageGet(STORAGE_KEY)
            .then((snapshot) => sendResponse(snapshotSummary(snapshot, !!activeRunner)))
            .catch(() => sendResponse({ pending: false, running: false }));
        return true;
    }

    if (request.action === "clearScanState") {
        storageRemove(STORAGE_KEY).then(() => sendResponse({ ok: true }));
        return true;
    }
});

/* ================================
   RECOVERY ON WORKER STARTUP
================================== */

function recoverOnStartup() {
    resumePendingJob().catch((error) => console.error("PACO resume error:", error));
}

if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(recoverOnStartup);
    chrome.runtime.onInstalled.addListener(recoverOnStartup);
}
recoverOnStartup();
