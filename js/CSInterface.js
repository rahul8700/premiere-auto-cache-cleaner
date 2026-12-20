/**
 * CSInterface.js - Minimal Adobe CEP Bridge
 */
"use strict";

var SystemPath = {
  APPLICATION: "application",
  EXTENSION: "extension",
  DOCUMENT: "document",
  HOME: "home",
  TEMP: "tmp",
  HOST_APPLICATION: "hostApplication"
};

var CSEvent = function (type, scope, appId, extensionId) {
  this.type = type;
  this.scope = scope || "APPLICATION";
  this.appId = appId || "";
  this.extensionId = extensionId || "";
  this.data = "";
};

var CSInterface = (function () {
  function CSInterface() {
    this._hostEnvironment = null;
    this._hostEnvironmentStr = "";

    if (typeof window !== "undefined" && window.__adobe_cep__) {
      try {
        this._hostEnvironmentStr = window.__adobe_cep__.getHostEnvironment();
        this._hostEnvironment = JSON.parse(this._hostEnvironmentStr);
      } catch (_e) {
        this._hostEnvironment = {
          appId: "PPRO",
          appVersion: "24.0",
          appLocale: "en_US",
          appName: "Premiere Pro"
        };
      }
    } else {
      this._hostEnvironment = {
        appId: "PPRO",
        appVersion: "24.0",
        appLocale: "en_US",
        appName: "Premiere Pro"
      };
    }

    this.hostEnvironment = this._hostEnvironment;
  }

  CSInterface.prototype.getHostEnvironment = function () {
    return this._hostEnvironment;
  };

  CSInterface.prototype.evalScript = function (script, callback) {
    if (!callback) callback = function () {};
    if (typeof window !== "undefined" && window.__adobe_cep__) {
      window.__adobe_cep__.evalScript(script, callback);
    } else {
      callback('{"error":"Not in CEP context"}');
    }
  };

  CSInterface.prototype.getSystemPath = function (pathType) {
    if (typeof window === "undefined" || !window.__adobe_cep__) return "";
    var p = decodeURIComponent(window.__adobe_cep__.getSystemPath(pathType));
    if (this.getOSInformation().indexOf("Windows") >= 0) {
      p = p.replace(/^file:\/\/\//, "");
    } else {
      p = p.replace(/^file:\/\//, "");
    }
    return p;
  };

  CSInterface.prototype.getOSInformation = function () {
    if (typeof navigator !== "undefined") {
      if (navigator.userAgent.indexOf("Windows") >= 0) return "Windows";
      if (navigator.userAgent.indexOf("Mac") >= 0) return "macOS";
    }
    return "Unknown";
  };

  CSInterface.prototype.addEventListener = function (type, listener) {
    if (typeof window !== "undefined" && window.__adobe_cep__) {
      window.__adobe_cep__.addEventListener(type, listener);
    }
  };

  CSInterface.prototype.dispatchEvent = function (event) {
    if (typeof window !== "undefined" && window.__adobe_cep__) {
      window.__adobe_cep__.dispatchEvent(event);
    }
  };

  CSInterface.prototype.openURLInDefaultBrowser = function (url) {
    if (typeof window !== "undefined" && window.cep && window.cep.util) {
      window.cep.util.openURLInDefaultBrowser(url);
    } else if (typeof window !== "undefined" && window.__adobe_cep__) {
      window.__adobe_cep__.openURLInDefaultBrowser(url);
    } else if (typeof window !== "undefined") {
      window.open(url, "_blank");
    }
  };

  return CSInterface;
})();
