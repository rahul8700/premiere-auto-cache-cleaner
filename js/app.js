/**
 * app.js - Premiere Pro Auto Cache Cleaner CEP Panel Controller
 */
(function () {
  "use strict";

  var STORAGE_KEY = "ppro_auto_cache_cleaner_v1";
  var SCAN_INTERVAL_MS = 5000;

  function getNodeRequire() {
    if (typeof window.cep_node !== "undefined" && typeof window.cep_node.require === "function") {
      return window.cep_node.require;
    }
    if (typeof window.require === "function") {
      return window.require;
    }
    return null;
  }

  var nodeRequire = getNodeRequire();
  var path = nodeRequire ? nodeRequire("path") : null;
  var engine = null;

  if (nodeRequire && path) {
    try {
      var enginePath = path.join(getExtensionRootPath(), "js", "cache-engine.js");
      engine = nodeRequire(enginePath);
    } catch (err) {
      console.error("Failed to load cache-engine:", err);
    }
  }

  var csInterface = typeof CSInterface !== "undefined" ? new CSInterface() : null;

  function getExtensionRootPath() {
    if (typeof window.__adobe_cep__ !== "undefined" && typeof window.__adobe_cep__.getSystemPath === "function") {
      var p = decodeURIComponent(window.__adobe_cep__.getSystemPath("extension"));
      return p.replace(/^file:\/\/\//, "").replace(/^file:\/\//, "");
    }
    if (typeof __dirname !== "undefined") {
      return path ? path.resolve(__dirname, "..") : ".";
    }
    return ".";
  }

  var els = {
    statusDot: document.getElementById("statusDot"),
    statusText: document.getElementById("statusText"),
    refreshBtn: document.getElementById("refreshBtn"),
    noticeBanner: document.getElementById("noticeBanner"),
    noticeTitle: document.getElementById("noticeTitle"),
    noticeMsg: document.getElementById("noticeMsg"),
    noticeCloseBtn: document.getElementById("noticeCloseBtn"),
    totalFilesText: document.getElementById("totalFilesText"),
    totalSizeText: document.getElementById("totalSizeText"),
    thresholdLabel: document.getElementById("thresholdLabel"),
    progressFill: document.getElementById("progressFill"),
    largestFileText: document.getElementById("largestFileText"),
    protectedRow: document.getElementById("protectedRow"),
    protectedText: document.getElementById("protectedText"),
    cleanNowBtn: document.getElementById("cleanNowBtn"),
    cleanNowBtnText: document.getElementById("cleanNowBtnText"),
    autoCleanToggle: document.getElementById("autoCleanToggle"),
    thresholdSelect: document.getElementById("thresholdSelect"),
    protectAudioToggle: document.getElementById("protectAudioToggle"),
    notifyToggle: document.getElementById("notifyToggle"),
    addFolderBtn: document.getElementById("addFolderBtn"),
    folderList: document.getElementById("folderList"),
    historyList: document.getElementById("historyList"),
    clearHistoryBtn: document.getElementById("clearHistoryBtn")
  };

  var runtime = {
    scanning: false,
    cleaning: false,
    lastCleanAt: 0,
    lastSkippedBytes: 0,
    lastScan: null,
    timerId: null
  };

  function loadSettings() {
    var defaults = {
      autoCleanEnabled: true,
      thresholdMB: 1024,
      protectOpenTimeline: true,
      notifyEnabled: true,
      disabledFolderIds: [],
      customFolders: [],
      history: []
    };

    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaults;
      var parsed = JSON.parse(raw);
      return {
        autoCleanEnabled: parsed.autoCleanEnabled !== false,
        thresholdMB: Number(parsed.thresholdMB) || 1024,
        protectOpenTimeline: parsed.protectOpenTimeline !== false,
        notifyEnabled: parsed.notifyEnabled !== false,
        disabledFolderIds: Array.isArray(parsed.disabledFolderIds) ? parsed.disabledFolderIds : [],
        customFolders: Array.isArray(parsed.customFolders) ? parsed.customFolders : [],
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 20) : []
      };
    } catch (_e) {
      return defaults;
    }
  }

  var settings = loadSettings();

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (_e) {
      // Ignore storage quota errors
    }
  }

  function applyThemeFromHost() {
    if (!csInterface) return;
    var env = csInterface.getHostEnvironment();
    if (!env || !env.appSkinInfo || !env.appSkinInfo.panelBackgroundColor) return;
    var color = env.appSkinInfo.panelBackgroundColor.color;
    if (!color) return;
    var r = Math.round(color.red || 31);
    var g = Math.round(color.green || 31);
    var b = Math.round(color.blue || 31);
    document.documentElement.style.setProperty("--bg-panel", "rgb(" + r + "," + g + "," + b + ")");
    var luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luminance > 140) {
      document.body.classList.add("theme-light");
    } else {
      document.body.classList.remove("theme-light");
    }
  }

  function getConfiguredFolders() {
    if (!engine) return [];
    var base = engine.getDefaultCacheFolders();
    var all = base.concat(
      settings.customFolders.map(function (cf) {
        return {
          id: cf.id || cf.path,
          name: cf.name || (path ? path.basename(cf.path) : cf.path),
          path: cf.path,
          isDefault: false,
          enabled: true
        };
      })
    );

    return all.map(function (folder) {
      folder.enabled = settings.disabledFolderIds.indexOf(folder.id) === -1;
      return folder;
    });
  }

  function getProtectionContext() {
    if (!settings.protectOpenTimeline) {
      return Promise.resolve({
        protectOpenTimeline: false,
        contextVerified: true,
        hasOpenProject: false,
        activeMediaNames: []
      });
    }

    if (!csInterface || typeof window.__adobe_cep__ === "undefined") {
      return Promise.resolve({
        protectOpenTimeline: true,
        contextVerified: false,
        hasOpenProject: true,
        activeMediaNames: []
      });
    }

    return new Promise(function (resolve) {
      var settled = false;
      var timeoutId = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve({
          protectOpenTimeline: true,
          contextVerified: false,
          hasOpenProject: true,
          activeMediaNames: []
        });
      }, 1500);

      csInterface.evalScript("getActiveProjectMedia()", function (raw) {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        try {
          var parsed = JSON.parse(raw);
          resolve({
            protectOpenTimeline: true,
            contextVerified: parsed.contextVerified === true,
            hasOpenProject: Boolean(parsed.hasOpenProject),
            activeMediaNames: Array.isArray(parsed.mediaNames) ? parsed.mediaNames : []
          });
        } catch (_err) {
          resolve({
            protectOpenTimeline: true,
            contextVerified: false,
            hasOpenProject: true,
            activeMediaNames: []
          });
        }
      });
    });
  }

  function getThresholdBytes() {
    return settings.thresholdMB * (engine ? engine.ONE_MB : 1024 * 1024);
  }

  function formatSize(bytes) {
    if (engine) return engine.formatBytes(bytes);
    return bytes + " B";
  }

  function showInPanelNotice(title, message, isWarning) {
    els.noticeTitle.textContent = title;
    els.noticeMsg.textContent = message;
    els.noticeBanner.classList.remove("hidden", "warning");
    if (isWarning) {
      els.noticeBanner.classList.add("warning");
    }
  }

  function sendNotification(title, message, isWarning) {
    showInPanelNotice(title, message, isWarning);

    if (!settings.notifyEnabled) return;

    if (csInterface) {
      var safeMsg = JSON.stringify(title + ": " + message);
      var level = isWarning ? '"warning"' : '"info"';
      csInterface.evalScript("notifyPremiere(" + safeMsg + ", " + level + ")");
    }

    if (engine && typeof engine.showWindowsNotification === "function") {
      engine.showWindowsNotification(title, message);
    }
  }

  function updateStatusUI() {
    if (runtime.cleaning) {
      els.statusDot.className = "logo-dot cleaning";
      els.statusText.textContent = "Deleting cache...";
      return;
    }
    if (settings.autoCleanEnabled) {
      els.statusDot.className = "logo-dot";
      els.statusText.textContent = "Auto-clean ON (" + formatSize(getThresholdBytes()) + " limit)";
    } else {
      els.statusDot.className = "logo-dot paused";
      els.statusText.textContent = "Auto-clean paused (manual mode)";
    }
  }

  function renderFolders(scanResult) {
    var folders = scanResult ? scanResult.folders : getConfiguredFolders();
    els.folderList.innerHTML = "";

    folders.forEach(function (f) {
      var row = document.createElement("div");
      row.className = "folder-item";

      var left = document.createElement("label");
      left.className = "folder-left";
      left.title = f.path;

      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = f.enabled !== false;
      cb.addEventListener("change", function () {
        if (cb.checked) {
          settings.disabledFolderIds = settings.disabledFolderIds.filter(function (id) {
            return id !== f.id;
          });
        } else if (settings.disabledFolderIds.indexOf(f.id) === -1) {
          settings.disabledFolderIds.push(f.id);
        }
        saveSettings();
        runScan(true);
      });

      var nameSpan = document.createElement("span");
      nameSpan.className = "folder-name";
      nameSpan.textContent = f.name;

      left.appendChild(cb);
      left.appendChild(nameSpan);

      var right = document.createElement("div");
      right.className = "folder-right";

      var sizeSpan = document.createElement("span");
      sizeSpan.className = "folder-size";
      sizeSpan.textContent = f.exists === false ? "Empty" : formatSize(f.totalBytes || 0);
      right.appendChild(sizeSpan);

      if (!f.isDefault) {
        var removeBtn = document.createElement("button");
        removeBtn.className = "remove-btn";
        removeBtn.textContent = "×";
        removeBtn.title = "Remove custom folder";
        removeBtn.addEventListener("click", function () {
          settings.customFolders = settings.customFolders.filter(function (cf) {
            return (cf.id || cf.path) !== f.id;
          });
          saveSettings();
          runScan(true);
        });
        right.appendChild(removeBtn);
      }

      row.appendChild(left);
      row.appendChild(right);
      els.folderList.appendChild(row);
    });
  }

  function renderHistory() {
    els.historyList.innerHTML = "";
    if (!settings.history || settings.history.length === 0) {
      var empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No cache deletions recorded yet.";
      els.historyList.appendChild(empty);
      return;
    }

    settings.history.slice(0, 8).forEach(function (entry) {
      var item = document.createElement("div");
      item.className = "history-item";

      var main = document.createElement("span");
      main.className = "history-main";
      main.textContent = (entry.mode === "auto" ? "Auto: " : "Manual: ") + formatSize(entry.deletedBytes) + " (" + entry.deletedFiles + " files)";

      var time = document.createElement("span");
      time.className = "history-time";
      time.textContent = entry.timeLabel || "";

      item.appendChild(main);
      item.appendChild(time);
      els.historyList.appendChild(item);
    });
  }

  function renderScanResult(scanResult) {
    var thresholdBytes = getThresholdBytes();
    els.thresholdLabel.textContent = "/ " + formatSize(thresholdBytes) + " limit";
    els.totalSizeText.textContent = formatSize(scanResult.totalBytes);
    els.totalFilesText.textContent = scanResult.totalFiles + (scanResult.totalFiles === 1 ? " file" : " files");
    els.largestFileText.textContent = formatSize(scanResult.largestFileBytes);

    if (scanResult.protectedFiles > 0) {
      els.protectedText.textContent =
        formatSize(scanResult.protectedBytes) +
        " (" +
        scanResult.protectedFiles +
        (scanResult.protectedFiles === 1 ? " file" : " files") +
        " kept safe)";
      els.protectedRow.classList.remove("hidden");
    } else {
      els.protectedRow.classList.add("hidden");
    }

    var pct = thresholdBytes > 0 ? Math.min(100, (scanResult.totalBytes / thresholdBytes) * 100) : 0;
    els.progressFill.style.width = pct.toFixed(1) + "%";
    els.progressFill.classList.remove("warn", "danger");
    if (pct >= 95) {
      els.progressFill.classList.add("danger");
    } else if (pct >= 75) {
      els.progressFill.classList.add("warn");
    }

    renderFolders(scanResult);
  }

  function formatClockTime(ts) {
    var d = new Date(ts);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  async function performClean(mode, triggerReason) {
    if (!engine || runtime.cleaning) return;

    runtime.cleaning = true;
    els.cleanNowBtn.disabled = true;
    els.cleanNowBtnText.textContent = "Deleting Cache...";
    updateStatusUI();

    try {
      var folders = getConfiguredFolders();
      var protectionContext = await getProtectionContext();
      var summary = await engine.cleanAllCaches(folders, protectionContext);
      runtime.lastCleanAt = Date.now();
      runtime.lastSkippedBytes = summary.skippedBytes;

      if (summary.deletedBytes > 0 || summary.deletedFiles > 0) {
        var freedLabel = formatSize(summary.deletedBytes);
        var title = mode === "auto" ? "1 GB Cache Limit Reached" : "Cache Deleted";
        if (mode === "auto" && settings.thresholdMB !== 1024) {
          title = formatSize(getThresholdBytes()) + " Cache Limit Reached";
        }
        var reasonNote = triggerReason === "single_file" ? " (a cache file hit limit)" : "";
        var msg = freedLabel + " cache deleted" + reasonNote + " — " + summary.deletedFiles + " files removed.";
        if (summary.protectedFiles > 0) {
          msg += " (" + summary.protectedFiles + " active audio/waveform files kept safe)";
        }
        if (summary.skippedFiles > 0) {
          msg += " (" + summary.skippedFiles + " in-use files skipped)";
        }

        settings.history.unshift({
          timestamp: summary.timestamp,
          timeLabel: formatClockTime(summary.timestamp),
          mode: mode,
          deletedBytes: summary.deletedBytes,
          deletedFiles: summary.deletedFiles
        });
        settings.history = settings.history.slice(0, 20);
        saveSettings();
        renderHistory();

        sendNotification(title, msg, false);
      } else if (mode === "manual") {
        if (summary.skippedFiles > 0) {
          showInPanelNotice(
            "Cache In Use",
            summary.skippedFiles + " cache files are currently locked by Premiere Pro.",
            true
          );
        } else if (summary.protectedFiles > 0) {
          showInPanelNotice(
            "Timeline Audio Protected",
            "Only active project audio/waveform files (" + formatSize(summary.protectedBytes) + ") remain, kept safe so waveforms don't vanish.",
            false
          );
        } else {
          showInPanelNotice("Already Clean", "No Premiere Pro cache files to delete.", false);
        }
      }
    } catch (err) {
      showInPanelNotice("Clean Error", err && err.message ? err.message : String(err), true);
    } finally {
      runtime.cleaning = false;
      els.cleanNowBtn.disabled = false;
      els.cleanNowBtnText.textContent = "Delete All Cache Now";
      updateStatusUI();
      await runScan(false);
    }
  }

  async function runScan(allowAutoTrigger) {
    if (!engine || runtime.scanning || runtime.cleaning) return;
    runtime.scanning = true;

    try {
      var folders = getConfiguredFolders();
      var protectionContext = await getProtectionContext();
      var scanResult = await engine.scanAllCaches(folders, protectionContext);
      runtime.lastScan = scanResult;
      renderScanResult(scanResult);

      if (allowAutoTrigger && settings.autoCleanEnabled) {
        var decision = engine.shouldAutoClean(scanResult, getThresholdBytes(), {
          lastCleanAt: runtime.lastCleanAt,
          lastSkippedBytes: runtime.lastSkippedBytes
        });
        if (decision.trigger) {
          runtime.scanning = false;
          await performClean("auto", decision.reason);
          return;
        }
      }
    } catch (err) {
      console.error("Scan error:", err);
    } finally {
      runtime.scanning = false;
    }
  }

  function bindEvents() {
    els.autoCleanToggle.checked = settings.autoCleanEnabled;
    els.thresholdSelect.value = String(settings.thresholdMB);
    els.protectAudioToggle.checked = settings.protectOpenTimeline;
    els.notifyToggle.checked = settings.notifyEnabled;

    els.autoCleanToggle.addEventListener("change", function () {
      settings.autoCleanEnabled = els.autoCleanToggle.checked;
      saveSettings();
      updateStatusUI();
      if (settings.autoCleanEnabled) {
        runScan(true);
      }
    });

    els.thresholdSelect.addEventListener("change", function () {
      settings.thresholdMB = Number(els.thresholdSelect.value) || 1024;
      saveSettings();
      updateStatusUI();
      runScan(true);
    });

    els.protectAudioToggle.addEventListener("change", function () {
      settings.protectOpenTimeline = els.protectAudioToggle.checked;
      saveSettings();
      runScan(false);
    });

    els.notifyToggle.addEventListener("change", function () {
      settings.notifyEnabled = els.notifyToggle.checked;
      saveSettings();
    });

    els.cleanNowBtn.addEventListener("click", function () {
      performClean("manual", null);
    });

    els.refreshBtn.addEventListener("click", function () {
      runScan(true);
    });

    els.noticeCloseBtn.addEventListener("click", function () {
      els.noticeBanner.classList.add("hidden");
    });

    els.clearHistoryBtn.addEventListener("click", function () {
      settings.history = [];
      saveSettings();
      renderHistory();
    });

    els.addFolderBtn.addEventListener("click", function () {
      if (!csInterface) return;
      csInterface.evalScript('pickFolderDialog("Select Premiere Pro Cache Folder")', function (selectedPath) {
        if (!selectedPath || selectedPath === "null" || selectedPath === "undefined" || selectedPath.indexOf("error") === 0) {
          return;
        }
        var cleanPath = selectedPath.trim();
        if (!cleanPath) return;

        if (engine && !engine.isSafeCachePath(cleanPath)) {
          showInPanelNotice("Unsafe Folder Rejected", "Please choose a specific cache subfolder, not a root or system directory.", true);
          return;
        }

        var exists = settings.customFolders.some(function (f) {
          return f.path.toLowerCase() === cleanPath.toLowerCase();
        });
        if (!exists) {
          settings.customFolders.push({
            id: "custom:" + cleanPath,
            name: path ? path.basename(cleanPath) : cleanPath,
            path: cleanPath
          });
          saveSettings();
          runScan(true);
        }
      });
    });

    window.addEventListener("focus", function () {
      runScan(true);
    });
  }

  function init() {
    applyThemeFromHost();
    if (csInterface) {
      csInterface.addEventListener("com.adobe.csxs.events.ThemeColorChanged", applyThemeFromHost);
    }

    bindEvents();
    updateStatusUI();
    renderHistory();

    if (!engine) {
      showInPanelNotice(
        "Node.js Disabled",
        "Could not load cache engine. Make sure CEP Node.js is enabled.",
        true
      );
      return;
    }

    runScan(false).then(function () {
      setTimeout(function () {
        runScan(true);
      }, 2000);
    });

    runtime.timerId = setInterval(function () {
      runScan(true);
    }, SCAN_INTERVAL_MS);
  }

  init();
})();
