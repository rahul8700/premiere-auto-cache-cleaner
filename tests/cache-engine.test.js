"use strict";

var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");
var engine = require("../js/cache-engine");

async function runTests() {
  var tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ppro-cache-test-"));
  var cacheA = path.join(tmpRoot, "Media Cache Files");
  var cacheB = path.join(tmpRoot, "Peak Files");
  var cacheDb = path.join(tmpRoot, "Media Cache");
  var nestedDir = path.join(cacheB, "2026-11-30");

  try {
    fs.mkdirSync(cacheA, { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.mkdirSync(cacheDb, { recursive: true });

    // 1. Safety checks
    assert.strictEqual(engine.isSafeCachePath("C:\\"), false, "Must reject drive root");
    assert.strictEqual(engine.isSafeCachePath(os.homedir()), false, "Must reject home directory");
    assert.strictEqual(engine.isSafeCachePath(engine.getAdobeCommonDir()), false, "Must reject Adobe Common root");
    assert.strictEqual(
      engine.isSafeCachePath(path.join(engine.getAdobeCommonDir(), "Motion Graphics Templates")),
      false,
      "Must protect Motion Graphics Templates"
    );
    assert.strictEqual(
      engine.isSafeCachePath(path.join(engine.getAdobeCommonDir(), "LUTs")),
      false,
      "Must protect LUTs"
    );
    assert.strictEqual(engine.isSafeCachePath(cacheA), true, "Should accept valid cache folder");

    var folders = [
      { id: "a", name: "Media Cache Files", path: cacheA, enabled: true, isDefault: true },
      { id: "b", name: "Peak Files", path: cacheB, enabled: true, isDefault: true },
      { id: "db", name: "Media Cache Database", path: cacheDb, enabled: true, isDefault: true }
    ];

    // 2. Active timeline protection test (old mtime so grace window doesn't mask filename matching)
    var oldDate = new Date(Date.now() - 60 * 60 * 1000); // 1 hour ago
    var activePek = path.join(nestedDir, "1.mp3 48000~a4cfb5be.pek");
    var activeCfa = path.join(cacheA, "1.mp3 48000~a4cfb5be.cfa");
    var dbFile = path.join(cacheDb, "index.mcdb");
    var unusedPek = path.join(nestedDir, "old_project.mp3 48000.pek");
    var unusedCfa = path.join(cacheA, "old_project.mp3 48000~deadbeef.cfa");
    var analyzerFile = path.join(cacheA, "scene.prmdc2");

    [activePek, activeCfa, dbFile, unusedPek, unusedCfa, analyzerFile].forEach(function (f) {
      fs.writeFileSync(f, Buffer.alloc(1024 * 100));
      fs.utimesSync(f, oldDate, oldDate);
    });

    var openProjectCtx = {
      protectOpenTimeline: true,
      contextVerified: true,
      hasOpenProject: true,
      activeMediaNames: ["1.mp3"]
    };

    var scanProtected = await engine.scanAllCaches(folders, openProjectCtx);
    assert.strictEqual(scanProtected.protectedFiles, 3, "Active .pek, .cfa, and .mcdb must be protected");
    assert.strictEqual(scanProtected.totalFiles, 3, "Unused .pek, .cfa, and .prmdc2 should be cleanable");

    var cleanProtected = await engine.cleanAllCaches(folders, openProjectCtx);
    assert.strictEqual(cleanProtected.deletedFiles, 3, "Only unused cache files should be deleted");
    assert.strictEqual(cleanProtected.protectedFiles, 3, "Active timeline files should be preserved");
    assert.strictEqual(fs.existsSync(activePek), true, "Active .pek waveform must stay on disk");
    assert.strictEqual(fs.existsSync(activeCfa), true, "Active .cfa audio must stay on disk");
    assert.strictEqual(fs.existsSync(dbFile), true, "Active .mcdb index must stay on disk");
    assert.strictEqual(fs.existsSync(unusedPek), false, "Unused .pek must be deleted");
    assert.strictEqual(fs.existsSync(unusedCfa), false, "Unused .cfa must be deleted");
    assert.strictEqual(fs.existsSync(analyzerFile), false, "Analyzer .prmdc2 must be deleted");

    // 3. Fail-safe mode when ExtendScript context could not be verified
    var unverifiedCtx = {
      protectOpenTimeline: true,
      contextVerified: false,
      hasOpenProject: true,
      activeMediaNames: []
    };
    var scanFailSafe = await engine.scanAllCaches(folders, unverifiedCtx);
    assert.strictEqual(scanFailSafe.protectedFiles, 3, "Fail-safe must protect .pek/.cfa/.mcdb");
    assert.strictEqual(scanFailSafe.totalFiles, 0);

    // 4. Real sparse 1 GB cleanable file scan + clean test on NTFS while active audio stays safe
    var bigFile = path.join(cacheA, "huge_analyzer.ims");
    var fd = fs.openSync(bigFile, "w");
    fs.ftruncateSync(fd, engine.ONE_GB);
    fs.closeSync(fd);

    var scanBig = await engine.scanAllCaches(folders, openProjectCtx);
    assert.ok(scanBig.totalBytes >= engine.ONE_GB, "Scan should detect >= 1 GB cleanable");
    var bigDecision = engine.shouldAutoClean(scanBig, engine.ONE_GB, {});
    assert.strictEqual(bigDecision.trigger, true);
    assert.strictEqual(bigDecision.reason, "single_file");

    var cleanBig = await engine.cleanAllCaches(folders, openProjectCtx);
    assert.strictEqual(cleanBig.deletedFiles, 1);
    assert.ok(cleanBig.deletedBytes >= engine.ONE_GB);
    assert.strictEqual(fs.existsSync(activePek), true, "Active .pek still safe after 1 GB clean");
    assert.strictEqual(fs.existsSync(activeCfa), true, "Active .cfa still safe after 1 GB clean");

    // 5. When NO project is open, remaining cache can be cleaned completely
    var closedProjectCtx = {
      protectOpenTimeline: true,
      contextVerified: true,
      hasOpenProject: false,
      activeMediaNames: []
    };
    var cleanClosed = await engine.cleanAllCaches(folders, closedProjectCtx);
    assert.strictEqual(cleanClosed.deletedFiles, 3, "All remaining cache deleted when no project is open");
    assert.strictEqual(fs.existsSync(cacheA), true, "Root cacheA folder must remain");
    assert.strictEqual(fs.existsSync(cacheB), true, "Root cacheB folder must remain");
    assert.strictEqual(fs.existsSync(nestedDir), false, "Empty nested subdir should be removed");

    // 6. Cooldown check
    var cooldownDecision = engine.shouldAutoClean(
      { totalFiles: 4, totalBytes: engine.ONE_GB, largestFileBytes: 300 * engine.ONE_MB },
      engine.ONE_GB,
      { lastCleanAt: Date.now() - 5000, lastSkippedBytes: engine.ONE_GB }
    );
    assert.strictEqual(cooldownDecision.trigger, false);
    assert.strictEqual(cooldownDecision.cooldown, true);

    console.log("ALL CACHE ENGINE + TIMELINE AUDIO PROTECTION TESTS PASSED");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch(function (err) {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
