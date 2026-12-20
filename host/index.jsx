/**
 * ExtendScript host helpers for Auto Cache Cleaner CEP panel.
 */

function getHostAppInfo() {
  try {
    var projectPath = "";
    if (app && app.project && app.project.path) {
      projectPath = String(app.project.path);
    }
    return JSON.stringify({
      name: (app && app.appName) ? String(app.appName) : "Premiere Pro",
      version: (app && app.version) ? String(app.version) : "unknown",
      projectPath: projectPath
    });
  } catch (err) {
    return JSON.stringify({
      name: "Premiere Pro",
      version: "unknown",
      projectPath: "",
      error: String(err)
    });
  }
}

function _extractBaseName(fullPath) {
  if (!fullPath) return "";
  var s = String(fullPath);
  var idx1 = s.lastIndexOf("\\");
  var idx2 = s.lastIndexOf("/");
  var idx = idx1 > idx2 ? idx1 : idx2;
  return idx >= 0 ? s.substring(idx + 1) : s;
}

function _collectProjectMedia(proj, seenMap, outList) {
  if (!proj) return false;
  var active = false;
  var MAX_ITEMS = 8000;
  var visited = 0;

  try {
    if (proj.path && String(proj.path).length > 0) {
      active = true;
    }
  } catch (_e1) {}

  function addName(rawName) {
    if (!rawName) return;
    var clean = String(rawName).replace(/^\s+|\s+$/g, "");
    if (!clean) return;
    var key = clean.toLowerCase();
    if (!seenMap[key]) {
      seenMap[key] = true;
      outList.push(clean);
    }
  }

  function addProjectItem(item) {
    if (!item) return;
    try {
      if (typeof item.getMediaPath === "function") {
        var mp = item.getMediaPath();
        if (mp) {
          addName(_extractBaseName(mp));
        }
      }
    } catch (_e2) {}
    try {
      if (item.name) {
        addName(item.name);
      }
    } catch (_e3) {}
  }

  try {
    if (proj.rootItem) {
      var stack = [proj.rootItem];
      while (stack.length > 0 && visited < MAX_ITEMS) {
        var current = stack.pop();
        visited++;
        if (!current) continue;

        var isBin = false;
        try {
          isBin = (typeof ProjectItemType !== "undefined" && current.type === ProjectItemType.BIN) ||
                  (current.children && current.children.numItems > 0 && current === proj.rootItem);
        } catch (_e4) {}

        if (isBin && current.children) {
          var count = current.children.numItems || 0;
          if (count > 0) active = true;
          for (var i = 0; i < count; i++) {
            stack.push(current.children[i]);
          }
        } else {
          active = true;
          addProjectItem(current);
        }
      }
    }
  } catch (_e5) {}

  try {
    if (proj.sequences && proj.sequences.numSequences > 0) {
      active = true;
      var seqCount = proj.sequences.numSequences;
      for (var s = 0; s < seqCount; s++) {
        var seq = proj.sequences[s];
        if (!seq) continue;

        if (seq.audioTracks) {
          for (var at = 0; at < seq.audioTracks.numTracks; at++) {
            var aTrack = seq.audioTracks[at];
            if (!aTrack || !aTrack.clips) continue;
            for (var ac = 0; ac < aTrack.clips.numClips; ac++) {
              var aClip = aTrack.clips[ac];
              if (aClip && aClip.projectItem) {
                addProjectItem(aClip.projectItem);
              }
            }
          }
        }

        if (seq.videoTracks) {
          for (var vt = 0; vt < seq.videoTracks.numTracks; vt++) {
            var vTrack = seq.videoTracks[vt];
            if (!vTrack || !vTrack.clips) continue;
            for (var vc = 0; vc < vTrack.clips.numClips; vc++) {
              var vClip = vTrack.clips[vc];
              if (vClip && vClip.projectItem) {
                addProjectItem(vClip.projectItem);
              }
            }
          }
        }
      }
    }
  } catch (_e6) {}

  return active;
}

function getActiveProjectMedia() {
  try {
    if (typeof app === "undefined") {
      return JSON.stringify({ contextVerified: false, hasOpenProject: false, mediaNames: [] });
    }

    var seen = {};
    var mediaNames = [];
    var hasOpenProject = false;

    if (app.projects && app.projects.numProjects > 0) {
      for (var p = 0; p < app.projects.numProjects; p++) {
        if (_collectProjectMedia(app.projects[p], seen, mediaNames)) {
          hasOpenProject = true;
        }
      }
    } else if (app.project) {
      if (_collectProjectMedia(app.project, seen, mediaNames)) {
        hasOpenProject = true;
      }
    }

    return JSON.stringify({
      contextVerified: true,
      hasOpenProject: hasOpenProject,
      mediaNames: mediaNames
    });
  } catch (err) {
    return JSON.stringify({
      contextVerified: false,
      hasOpenProject: true,
      mediaNames: [],
      error: String(err)
    });
  }
}

function notifyPremiere(message, level) {
  try {
    if (typeof app !== "undefined" && typeof app.setSDKEventMessage === "function") {
      app.setSDKEventMessage(String(message || ""), String(level || "info"));
      return "ok";
    }
    return "unsupported";
  } catch (err) {
    return "error:" + String(err);
  }
}

function pickFolderDialog(promptText) {
  try {
    var folder = Folder.selectDialog(promptText || "Select Cache Folder");
    if (folder) {
      return String(folder.fsName);
    }
    return "";
  } catch (err) {
    return "";
  }
}
