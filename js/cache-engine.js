/**
 * cache-engine.js
 * Pure Node.js cache scanning, 1 GB threshold monitoring, active-timeline audio protection,
 * and safe deletion engine for Adobe Premiere Pro.
 */
"use strict";

var fs = require("fs");
var path = require("path");
var os = require("os");
var childProcess = require("child_process");

var ONE_MB = 1024 * 1024;
var ONE_GB = 1024 * 1024 * 1024; // 1,073,741,824 bytes
var RECENT_ACTIVE_GRACE_MS = 5 * 60 * 1000; // 5 minutes

var DEFAULT_CACHE_FOLDER_SPECS = [
  { id: "media-cache-files", name: "Media Cache Files", subDir: "Media Cache Files", defaultEnabled: true },
  { id: "analyzer-cache", name: "Analyzer Cache Files", subDir: "Analyzer Cache Files", defaultEnabled: true },
  { id: "peak-files", name: "Peak Files", subDir: "Peak Files", defaultEnabled: true },
  { id: "metadata-cache", name: "Metadata Cache", subDir: "Metadata Cache", defaultEnabled: true },
  { id: "media-cache-db", name: "Media Cache Database", subDir: "Media Cache", defaultEnabled: true }
];

var PROTECTED_FOLDER_NAMES = [
  "motion graphics templates",
  "essential graphics",
  "essential sound",
  "luts",
  "exportsettings",
  "content authenticity",
  "team projects local hub"
];

function getAdobeCommonDir() {
  if (process.platform === "win32") {
    var appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Adobe", "Common");
  }
  return path.join(os.homedir(), "Library", "Application Support", "Adobe", "Common");
}

function getDefaultCacheFolders(baseCommonDir) {
  var commonDir = baseCommonDir || getAdobeCommonDir();
  return DEFAULT_CACHE_FOLDER_SPECS.map(function (spec) {
    return {
      id: spec.id,
      name: spec.name,
      path: path.join(commonDir, spec.subDir),
      isDefault: true,
      enabled: spec.defaultEnabled
    };
  });
}

function normalizePathForCompare(p) {
  var resolved = path.resolve(String(p || ""));
  if (process.platform === "win32") {
    resolved = resolved.toLowerCase();
  }
  return resolved.replace(/[\\/]+$/, "");
}

function isSafeCachePath(targetPath) {
  if (!targetPath || typeof targetPath !== "string") return false;
  var trimmed = targetPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return false;

  var resolved = path.resolve(trimmed);
  var parsed = path.parse(resolved);
  if (normalizePathForCompare(resolved) === normalizePathForCompare(parsed.root)) {
    return false;
  }

  var norm = normalizePathForCompare(resolved);
  var forbiddenExact = [
    os.homedir(),
    process.env.APPDATA || "",
    process.env.LOCALAPPDATA || "",
    process.env.USERPROFILE || "",
    process.env.SystemRoot || "C:\\Windows",
    process.env.ProgramFiles || "C:\\Program Files",
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    getAdobeCommonDir(),
    path.dirname(getAdobeCommonDir())
  ].filter(Boolean).map(normalizePathForCompare);

  if (forbiddenExact.indexOf(norm) !== -1) {
    return false;
  }

  var rel = resolved.slice(parsed.root.length);
  var segments = rel.split(/[\\/]+/).filter(Boolean);
  if (segments.length < 2) {
    return false;
  }

  var baseName = path.basename(resolved).toLowerCase();
  if (PROTECTED_FOLDER_NAMES.indexOf(baseName) !== -1) {
    return false;
  }

  return true;
}

function prepareProtectionState(protectionContext) {
  if (!protectionContext || !protectionContext.protectOpenTimeline) {
    return { active: false };
  }

  var names = Array.isArray(protectionContext.activeMediaNames)
    ? protectionContext.activeMediaNames
    : [];

  var normalizedNames = [];
  var stems = [];
  for (var i = 0; i < names.length; i++) {
    var raw = String(names[i] || "").trim().toLowerCase();
    if (!raw) continue;
    normalizedNames.push(raw);
    var dotIdx = raw.lastIndexOf(".");
    var stem = dotIdx > 0 ? raw.slice(0, dotIdx) : raw;
    if (stem.length >= 20) {
      stems.push(stem.slice(0, 20));
    }
  }

  return {
    active: true,
    contextVerified: protectionContext.contextVerified !== false,
    hasOpenProject: Boolean(protectionContext.hasOpenProject),
    protectAllPeaks: Boolean(protectionContext.protectAllPeaks),
    now: typeof protectionContext.now === "number" ? protectionContext.now : Date.now(),
    names: normalizedNames,
    longStems: stems
  };
}

function isProtectedCacheFile(filePath, fileStat, protectionState) {
  if (!protectionState || !protectionState.active) {
    return false;
  }

  var base = path.basename(filePath).toLowerCase();
  var ext = path.extname(base);

  if (protectionState.protectAllPeaks && (ext === ".pek" || ext === ".cfa" || ext === ".mcdb")) {
    return true;
  }

  // Fail-safe: if ExtendScript could not verify open project state, protect audio/peak/db cache
  if (!protectionState.contextVerified) {
    return ext === ".pek" || ext === ".cfa" || ext === ".mcdb";
  }

  if (!protectionState.hasOpenProject) {
    return false;
  }

  // Keep Media Cache Database (.mcdb) intact while a project is open so Premiere keeps track of conformed/peak files
  if (ext === ".mcdb") {
    return true;
  }

  if (ext !== ".pek" && ext !== ".cfa") {
    return false;
  }

  // Protect recently created/modified peak or conformed audio files while editing
  if (fileStat && typeof fileStat.mtimeMs === "number") {
    if (protectionState.now - fileStat.mtimeMs < RECENT_ACTIVE_GRACE_MS) {
      return true;
    }
  }

  for (var i = 0; i < protectionState.names.length; i++) {
    var mediaName = protectionState.names[i];
    if (
      base === mediaName ||
      base.indexOf(mediaName + " ") === 0 ||
      base.indexOf(mediaName + "~") === 0 ||
      base.indexOf(mediaName + ".") === 0
    ) {
      return true;
    }
  }

  for (var j = 0; j < protectionState.longStems.length; j++) {
    if (base.indexOf(protectionState.longStems[j]) === 0) {
      return true;
    }
  }

  return false;
}

async function pathExists(p) {
  try {
    await fs.promises.access(p, fs.constants.F_OK);
    return true;
  } catch (_e) {
    return false;
  }
}

async function scanDirectory(dirPath, protectionContext) {
  var protectionState = prepareProtectionState(protectionContext);
  var result = {
    path: dirPath,
    exists: false,
    totalBytes: 0,
    fileCount: 0,
    protectedBytes: 0,
    protectedFiles: 0,
    largestFileBytes: 0,
    largestFilePath: null,
    error: null
  };

  if (!dirPath) return result;

  try {
    var rootStat = await fs.promises.lstat(dirPath);
    if (!rootStat.isDirectory()) {
      return result;
    }
    result.exists = true;
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return result;
    }
    result.error = err ? err.message : String(err);
    return result;
  }

  var stack = [dirPath];
  while (stack.length > 0) {
    var currentDir = stack.pop();
    var entries;
    try {
      entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
    } catch (_err) {
      continue;
    }

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (entry.isSymbolicLink()) continue;

      var fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          var st = await fs.promises.stat(fullPath);
          if (isProtectedCacheFile(fullPath, st, protectionState)) {
            result.protectedBytes += st.size;
            result.protectedFiles += 1;
          } else {
            result.totalBytes += st.size;
            result.fileCount += 1;
            if (st.size > result.largestFileBytes) {
              result.largestFileBytes = st.size;
              result.largestFilePath = fullPath;
            }
          }
        } catch (_statErr) {
          // File may have been removed or locked mid-scan
        }
      }
    }
  }

  return result;
}

async function scanAllCaches(folders, protectionContext) {
  var list = Array.isArray(folders) ? folders : [];
  var folderResults = [];
  var totalBytes = 0;
  var totalFiles = 0;
  var protectedBytes = 0;
  var protectedFiles = 0;
  var largestFileBytes = 0;
  var largestFilePath = null;

  for (var i = 0; i < list.length; i++) {
    var folder = list[i];
    if (!folder || !folder.path) continue;
    var scan = await scanDirectory(folder.path, protectionContext);
    var item = {
      id: folder.id || folder.path,
      name: folder.name || path.basename(folder.path),
      path: folder.path,
      isDefault: Boolean(folder.isDefault),
      enabled: folder.enabled !== false,
      exists: scan.exists,
      totalBytes: scan.totalBytes,
      fileCount: scan.fileCount,
      protectedBytes: scan.protectedBytes,
      protectedFiles: scan.protectedFiles,
      largestFileBytes: scan.largestFileBytes,
      largestFilePath: scan.largestFilePath,
      error: scan.error
    };
    folderResults.push(item);

    if (item.enabled) {
      totalBytes += item.totalBytes;
      totalFiles += item.fileCount;
      protectedBytes += item.protectedBytes;
      protectedFiles += item.protectedFiles;
      if (item.largestFileBytes > largestFileBytes) {
        largestFileBytes = item.largestFileBytes;
        largestFilePath = item.largestFilePath;
      }
    }
  }

  return {
    scannedAt: Date.now(),
    totalBytes: totalBytes,
    totalFiles: totalFiles,
    protectedBytes: protectedBytes,
    protectedFiles: protectedFiles,
    largestFileBytes: largestFileBytes,
    largestFilePath: largestFilePath,
    folders: folderResults
  };
}

function isLockOrPermissionError(err) {
  if (!err || !err.code) return false;
  return err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES";
}

async function cleanFolderContents(dirPath, protectionContext) {
  var protectionState = prepareProtectionState(protectionContext);
  var summary = {
    path: dirPath,
    deletedBytes: 0,
    deletedFiles: 0,
    deletedDirs: 0,
    protectedBytes: 0,
    protectedFiles: 0,
    skippedBytes: 0,
    skippedFiles: 0,
    errors: []
  };

  if (!isSafeCachePath(dirPath)) {
    summary.errors.push("Unsafe path rejected: " + String(dirPath));
    return summary;
  }

  var exists = await pathExists(dirPath);
  if (!exists) {
    return summary;
  }

  var dirsToCheck = [];
  var stack = [dirPath];

  while (stack.length > 0) {
    var currentDir = stack.pop();
    var entries;
    try {
      entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
    } catch (readErr) {
      if (readErr && readErr.code !== "ENOENT") {
        summary.errors.push(readErr.message || String(readErr));
      }
      continue;
    }

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (entry.isSymbolicLink()) continue;

      var fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        dirsToCheck.push(fullPath);
        stack.push(fullPath);
      } else if (entry.isFile()) {
        var st = null;
        var fileSize = 0;
        try {
          st = await fs.promises.stat(fullPath);
          fileSize = st.size;
        } catch (_sErr) {
          fileSize = 0;
        }

        if (isProtectedCacheFile(fullPath, st, protectionState)) {
          summary.protectedFiles += 1;
          summary.protectedBytes += fileSize;
          continue;
        }

        try {
          await fs.promises.unlink(fullPath);
          summary.deletedBytes += fileSize;
          summary.deletedFiles += 1;
        } catch (delErr) {
          if (delErr && delErr.code === "ENOENT") {
            continue;
          }
          if (isLockOrPermissionError(delErr)) {
            summary.skippedFiles += 1;
            summary.skippedBytes += fileSize;
          } else {
            summary.errors.push((delErr && delErr.message) || String(delErr));
          }
        }
      }
    }
  }

  // Remove empty subdirectories bottom-up (deepest first), preserving root dirPath
  dirsToCheck.sort(function (a, b) {
    return b.length - a.length;
  });

  for (var j = 0; j < dirsToCheck.length; j++) {
    try {
      var remaining = await fs.promises.readdir(dirsToCheck[j]);
      if (remaining.length === 0) {
        await fs.promises.rmdir(dirsToCheck[j]);
        summary.deletedDirs += 1;
      }
    } catch (_rmErr) {
      // Directory not empty or locked
    }
  }

  return summary;
}

async function cleanAllCaches(folders, protectionContext) {
  var startedAt = Date.now();
  var list = Array.isArray(folders) ? folders : [];
  var folderSummaries = [];
  var deletedBytes = 0;
  var deletedFiles = 0;
  var deletedDirs = 0;
  var protectedBytes = 0;
  var protectedFiles = 0;
  var skippedBytes = 0;
  var skippedFiles = 0;
  var errors = [];

  for (var i = 0; i < list.length; i++) {
    var folder = list[i];
    if (!folder || folder.enabled === false || !folder.path) continue;
    var res = await cleanFolderContents(folder.path, protectionContext);
    folderSummaries.push(res);
    deletedBytes += res.deletedBytes;
    deletedFiles += res.deletedFiles;
    deletedDirs += res.deletedDirs;
    protectedBytes += res.protectedBytes;
    protectedFiles += res.protectedFiles;
    skippedBytes += res.skippedBytes;
    skippedFiles += res.skippedFiles;
    if (res.errors.length > 0) {
      errors = errors.concat(res.errors);
    }
  }

  return {
    timestamp: Date.now(),
    durationMs: Date.now() - startedAt,
    deletedBytes: deletedBytes,
    deletedFiles: deletedFiles,
    deletedDirs: deletedDirs,
    protectedBytes: protectedBytes,
    protectedFiles: protectedFiles,
    skippedBytes: skippedBytes,
    skippedFiles: skippedFiles,
    errors: errors,
    folderSummaries: folderSummaries
  };
}

function shouldAutoClean(scanResult, thresholdBytes, state) {
  var limit = typeof thresholdBytes === "number" && thresholdBytes > 0 ? thresholdBytes : ONE_GB;
  var st = state || {};
  var now = typeof st.now === "number" ? st.now : Date.now();

  if (!scanResult || scanResult.totalFiles === 0) {
    return { trigger: false, reason: null };
  }

  var triggerReason = null;
  if (scanResult.largestFileBytes >= limit) {
    triggerReason = "single_file";
  } else if (scanResult.totalBytes >= limit) {
    triggerReason = "total_size";
  }

  if (!triggerReason) {
    return { trigger: false, reason: null };
  }

  var lastCleanAt = st.lastCleanAt || 0;
  var lastSkippedBytes = st.lastSkippedBytes || 0;
  var elapsed = now - lastCleanAt;

  if (lastCleanAt > 0) {
    if (lastSkippedBytes > 0 && elapsed < 30000) {
      return { trigger: false, reason: null, cooldown: true };
    }
    if (elapsed < 3000) {
      return { trigger: false, reason: null, cooldown: true };
    }
  }

  return { trigger: true, reason: triggerReason };
}

function formatBytes(bytes) {
  var num = Number(bytes) || 0;
  if (num <= 0) return "0 B";
  if (num < 1024) return num + " B";
  if (num < ONE_MB) return (num / 1024).toFixed(1) + " KB";
  if (num < ONE_GB) return (num / ONE_MB).toFixed(1) + " MB";
  return (num / ONE_GB).toFixed(2) + " GB";
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function showWindowsNotification(title, message) {
  if (process.platform !== "win32") return Promise.resolve(false);

  return new Promise(function (resolve) {
    var safeTitle = escapeXml(title || "Auto Cache Cleaner");
    var safeMsg = escapeXml(message || "Premiere Pro cache deleted.");

    var psScript = [
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;",
      "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;",
      "$xmlStr = '<toast><visual><binding template=\"ToastGeneric\"><text>" + safeTitle.replace(/'/g, "''") + "</text><text>" + safeMsg.replace(/'/g, "''") + "</text></binding></visual></toast>';",
      "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument;",
      "$xml.LoadXml($xmlStr);",
      "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml);",
      "$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';",
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast);"
    ].join(" ");

    var encoded = Buffer.from(psScript, "utf16le").toString("base64");

    try {
      childProcess.execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
        { windowsHide: true, timeout: 6000 },
        function (err) {
          resolve(!err);
        }
      );
    } catch (_err) {
      resolve(false);
    }
  });
}

module.exports = {
  ONE_MB: ONE_MB,
  ONE_GB: ONE_GB,
  RECENT_ACTIVE_GRACE_MS: RECENT_ACTIVE_GRACE_MS,
  DEFAULT_CACHE_FOLDER_SPECS: DEFAULT_CACHE_FOLDER_SPECS,
  getAdobeCommonDir: getAdobeCommonDir,
  getDefaultCacheFolders: getDefaultCacheFolders,
  isSafeCachePath: isSafeCachePath,
  isProtectedCacheFile: isProtectedCacheFile,
  prepareProtectionState: prepareProtectionState,
  scanDirectory: scanDirectory,
  scanAllCaches: scanAllCaches,
  cleanFolderContents: cleanFolderContents,
  cleanAllCaches: cleanAllCaches,
  shouldAutoClean: shouldAutoClean,
  formatBytes: formatBytes,
  showWindowsNotification: showWindowsNotification
};
