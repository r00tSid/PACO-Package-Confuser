document.addEventListener("DOMContentLoaded", () => {

    const scanBtn = document.getElementById("scan-btn");
    const resumeBtn = document.getElementById("resume-btn");
    const saveBtn = document.getElementById("save-btn");

    const progressBar = document.getElementById("progress-bar");
    const scanStatus = document.getElementById("scan-status");

    const logContainer = document.getElementById("scan-log");
    const resultsContainer = document.getElementById("results");

    const statusIndicator = document.getElementById("status-indicator");
    const depCount = document.getElementById("dep-count");
    const riskCount = document.getElementById("risk-count");
    const inconclusiveCount = document.getElementById("inconclusive-count");
    const publishedCount = document.getElementById("published-count");
    const selectedEcoText = document.getElementById("selected-eco");
    const targetUrl = document.getElementById("target-url");

    let lastExport = null;
    let currentTarget = "";
    let completedScanId = null;

    function log(message) {
        logContainer.innerHTML += `> ${message}<br>`;
        logContainer.scrollTop = logContainer.scrollHeight;
    }

    function setStatus(text) {
        statusIndicator.innerText = text;
    }

    function setEcosystem(eco) {
        const radio = document.querySelector(`input[value="${eco}"]`);
        if (radio) {
            radio.checked = true;
            selectedEcoText.innerText = eco.toUpperCase();
        }
    }

    /* ================================
       RENDERING
    ================================== */

    function renderExport(exportData) {
        if (!exportData) return;
        if (exportData.scanId && completedScanId === exportData.scanId) return;
        completedScanId = exportData.scanId || null;
        lastExport = exportData;

        const counts = exportData.counts || {};
        depCount.innerText = exportData.totalDependencies != null ? exportData.totalDependencies : (counts.lookups || 0);
        inconclusiveCount.innerText = counts.inconclusive || 0;
        publishedCount.innerText = counts.published || 0;
        riskCount.innerText = exportData.totalFindings != null ? exportData.totalFindings : (exportData.findings || []).length;

        setStatus("COMPLETE");
        scanStatus.innerText = "Scan complete.";
        log("Scan finished.");
        if (exportData.errorLog && exportData.errorLog.length) {
            log(`${exportData.errorLog.length} error/inconclusive record(s) in export.`);
        }

        resultsContainer.innerHTML = "";
        const findings = exportData.findings || [];

        if (!findings.length) {
            resultsContainer.innerHTML = "No registry-absent, removed or inconclusive findings.";
            return;
        }

        findings.forEach(pkg => {
            const div = document.createElement("div");
            div.classList.add("finding");

            if (pkg.status === "Unpublished") {
                div.classList.add("high-risk");
            } else if (pkg.status === "Inconclusive") {
                div.classList.add("inconclusive");
            } else if (pkg.status === "Non-Registry") {
                div.classList.add("non-registry");
            } else {
                div.classList.add("medium-risk");
            }

            const hints = (pkg.contextHints && pkg.contextHints.length) ? ` [${pkg.contextHints.join(", ")}]` : "";
            div.innerText =
                `[${String(pkg.type || "").toUpperCase()}] ${pkg.name} → ${pkg.status}${hints}`;
            resultsContainer.appendChild(div);
        });
    }

    /* ================================
       START SCAN
    ================================== */

    scanBtn.addEventListener("click", () => {

        progressBar.value = 0;
        resultsContainer.innerHTML = "";
        logContainer.innerHTML = "";
        depCount.innerText = "0";
        riskCount.innerText = "0";
        inconclusiveCount.innerText = "0";
        publishedCount.innerText = "0";
        lastExport = null;
        completedScanId = null;

        setStatus("ACTIVE");
        scanStatus.innerText = "Detecting ecosystem...";
        log("Scan started (PACO v3.2).");

        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {

            if (!tabs || !tabs.length) return;

            try {
                currentTarget = tabs[0].url;
                targetUrl.innerText = new URL(tabs[0].url).hostname;
            } catch {
                targetUrl.innerText = "Unknown";
                currentTarget = "Unknown";
            }

            chrome.tabs.sendMessage(
                tabs[0].id,
                { action: "getFileLinks" },
                (response) => {

                    if (!response || !response.files) {
                        log("No dependency files detected.");
                        setStatus("IDLE");
                        return;
                    }

                    const files = response.files;
                    const lowerUrl = currentTarget.toLowerCase();

                    /* ================================
                       SMART URL-BASED DETECTION
                    ================================== */

                    let detectedEco = null;

                    // Priority 1: Detect based on current page URL
                    if (lowerUrl.includes("gemfile")) {
                        detectedEco = "ruby";
                    }
                    else if (lowerUrl.includes("package.json")) {
                        detectedEco = "npm";
                    }
                    else if (lowerUrl.includes("requirements") || lowerUrl.includes("pyproject.toml") || lowerUrl.includes("pipfile")) {
                        detectedEco = "python";
                    }

                    // Priority 2: Fallback to repository content
                    if (!detectedEco) {
                        if (files.ruby && files.ruby.length > 0) {
                            detectedEco = "ruby";
                        }
                        else if (files.npm && files.npm.length > 0) {
                            detectedEco = "npm";
                        }
                        else if (files.python && files.python.length > 0) {
                            detectedEco = "python";
                        }
                    }

                    if (!detectedEco) {
                        log("No supported ecosystem detected.");
                        setStatus("IDLE");
                        return;
                    }

                    setEcosystem(detectedEco);
                    log(`Detected ecosystem: ${detectedEco.toUpperCase()}`);
                    scanStatus.innerText = "Initializing scan...";

                    chrome.runtime.sendMessage({
                        action: "checkUnpublishedPackages",
                        selectedFiles: [detectedEco],
                        files: files,
                        target: currentTarget
                    }, (result) => {
                        if (chrome.runtime.lastError) {
                            log("Background worker unavailable.");
                            return;
                        }
                        if (result && result.error) {
                            log("Scan error: " + result.error);
                            setStatus("IDLE");
                            return;
                        }
                        if (result && result.export) renderExport(result.export);
                    });
                }
            );
        });
    });

    /* ================================
       RESUME PENDING SCAN
    ================================== */

    resumeBtn.addEventListener("click", () => {
        resumeBtn.style.display = "none";
        setStatus("ACTIVE");
        scanStatus.innerText = "Resuming scan...";
        log("Resuming interrupted scan from saved checkpoint.");
        chrome.runtime.sendMessage({ action: "resumeScan" }, (result) => {
            if (chrome.runtime.lastError) return;
            if (result && result.error) {
                log("Resume failed: " + result.error);
                setStatus("IDLE");
                return;
            }
            if (result && result.export) renderExport(result.export);
        });
    });

    /* ================================
       SAVE RESULTS
    ================================== */

    saveBtn.addEventListener("click", () => {

        if (!lastExport) {
            alert("No scan results to download.");
            return;
        }

        const exportData = Object.assign({
            timestamp: new Date().toISOString(),
            target: currentTarget,
            ecosystem: selectedEcoText.innerText
        }, lastExport);

        const blob = new Blob(
            [JSON.stringify(exportData, null, 2)],
            { type: "application/json" }
        );

        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `paco-scan-${Date.now()}.json`;
        a.click();

        URL.revokeObjectURL(url);
    });

    /* ================================
       MESSAGE LISTENER
    ================================== */

    chrome.runtime.onMessage.addListener((message) => {

        if (message.action === "updateProgress") {
            const percent = message.total === 0
                ? 0
                : Math.round((message.scanned / message.total) * 100);

            progressBar.value = percent;
            depCount.innerText = message.total;
            scanStatus.innerText =
                `Scanning ${message.scanned}/${message.total}`;
            if (message.counts) {
                inconclusiveCount.innerText = message.counts.inconclusive || 0;
                publishedCount.innerText = message.counts.published || 0;
            }
            log(`Checked ${message.scanned}/${message.total} dependencies...`);
        }

        if (message.action === "scanComplete") {
            if (message.export) {
                renderExport(message.export);
            } else {
                renderExport({
                    findings: message.results || [],
                    totalDependencies: 0,
                    totalFindings: (message.results || []).length,
                    counts: message.counts || {}
                });
            }
        }
    });

    /* ================================
       CHECK FOR RESUMABLE SCAN
    ================================== */

    chrome.runtime.sendMessage({ action: "getScanState" }, (state) => {
        if (chrome.runtime.lastError || !state) return;
        if (state.pending) {
            resumeBtn.style.display = "block";
            resumeBtn.innerText = `⟳ RESUME SCAN (${state.scanned}/${state.total})`;
            setStatus("PAUSED");
            scanStatus.innerText = `Interrupted scan found (${state.scanned}/${state.total}). Click Resume.`;
        }
    });

});
