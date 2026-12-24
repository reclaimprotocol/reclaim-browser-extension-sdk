import { createPageLogger } from "./log-bridge";
import { runProviderScript } from "./run-provider-script";

// The window.Reclaim surface is installed at module scope, before the IIFE
// below builds its own logger, so it needs one of its own.
const apiLogger = createPageLogger("injection", "injection.api");
const providerScriptLogger = createPageLogger("provider_script", "provider_script");

window.Reclaim = window.Reclaim || {};
let __reclaimParams = {};

window.Reclaim.log = function (...args) {
  providerScriptLogger.info(...args);
};

try {
  const ls = localStorage.getItem("reclaimBrowserExtensionParameters");
  if (ls) __reclaimParams = JSON.parse(ls) || {};
} catch {}

Object.defineProperty(window.Reclaim, "parameters", {
  get: () => {
    if (Object.keys(__reclaimParams).length > 0) return { ...__reclaimParams };
    try {
      const ls = localStorage.getItem("reclaimBrowserExtensionParameters");
      return ls ? JSON.parse(ls) : {};
    } catch {
      return {};
    }
  },
  set: () => {},
  enumerable: true,
  configurable: false,
});

window.Reclaim.updatePublicData = function (obj) {
  try {
    const publicData = JSON.stringify(obj ?? {});
    window.postMessage(
      {
        action: "RECLAIM_SET_PUBLIC_DATA",
        data: { publicData },
      },
      "*",
    );
  } catch (e) {
    apiLogger.error("Reclaim.updatePublicData error:", e);
  }
};

window.Reclaim.canExpectManyClaims = function (flag) {
  try {
    window.postMessage(
      { action: "RECLAIM_SET_EXPECT_MANY_CLAIMS", data: { expectMany: !!flag } },
      "*",
    );
  } catch {}
};

window.Reclaim.requiresUserInteraction = function (flag) {
  try {
    window.postMessage(
      { action: "RECLAIM_REQUIRES_USER_INTERACTION", data: { required: !!flag } },
      "*",
    );
  } catch {}
};

window.Reclaim.reportUserLoggedIn = function () {
  try {
    window.postMessage({ action: "RECLAIM_REPORT_USER_LOGGED_IN", data: {} }, "*");
  } catch {}
};

window.Reclaim.reportProviderError = function (msg) {
  try {
    window.postMessage(
      {
        action: "RECLAIM_REPORT_PROVIDER_ERROR",
        data: { message: String(msg || "Provider error") },
      },
      "*",
    );
  } catch (e) {
    apiLogger.error("Reclaim.reportProviderError error:", e);
  }
};

window.Reclaim.requestClaim = function (rdObject) {
  try {
    // Was a bare console.log of the whole rdObject. That is a provider-authored
    // request descriptor which routinely carries the response the claim is
    // being built from, printed into the *provider tab's* console — the one
    // place the user can read it — with no config gate and no route to the
    // endpoint. Through the bridge it obeys logLevel and gets redacted at INFO.
    apiLogger.info("Reclaim.requestClaim", { rdObject });
    window.postMessage({ action: "RECLAIM_REQUEST_CLAIM", data: { rdObject } }, "*");
  } catch (e) {
    apiLogger.error("Reclaim.requestClaim error:", e);
  }
};

window.Reclaim.getParametersSync = function () {
  try {
    const ls = localStorage.getItem("reclaimBrowserExtensionParameters");
    return ls ? JSON.parse(ls) : {};
  } catch {
    return {};
  }
};

window.addEventListener("message", (e) => {
  if (e.source !== window) return;
  const { action, data } = e.data || {};
  if (action === "RECLAIM_PARAMETERS_UPDATE" && data?.parameters) {
    const p = data.parameters || {};
    if (Object.keys(p).length === 0 && Object.keys(__reclaimParams).length > 0) return;
    __reclaimParams = p;
    try {
      localStorage.setItem("reclaimBrowserExtensionParameters", JSON.stringify(__reclaimParams));
    } catch {}
  }
});

try {
  window.postMessage({ action: "RECLAIM_PARAMETERS_GET" }, "*");
} catch {}

/**
 * Dynamic Injection Script Loader
 * Fetches provider-specific injection scripts from the backend and executes them
 * This script is injected into the main world of the website
 */

(function () {
  "use strict";

  // Backend API configuration
  const BACKEND_URL = "https://api.reclaimprotocol.org";
  const PROVIDER_API_ENDPOINT = (providerId) =>
    `${BACKEND_URL}/api/providers/${providerId}/custom-injection`;

  // Logging for the injection script. Routed through the page-world bridge so
  // provider-script failures land in the session's diagnostic dump instead of
  // only in the page console, where nobody sees them after the fact.
  const debug = createPageLogger("injection", "injection.script");

  /**
   * IMPORTANT: localStorage Context Isolation
   *
   * - background.js runs in extension context (chrome-extension://extension-id/)
   * - This injection script runs in website context (https://example.com/)
   * - These have SEPARATE localStorage spaces - they cannot share data directly
   *
   * Solutions:
   * 1. Content script acts as bridge (can access both contexts)
   * 2. Use chrome.storage API via content script
   * 3. Use postMessage communication between content script and injection script
   */

  /**
   * Safely retrieve provider ID from localStorage
   * Note: This only works if the provider ID was set by the website itself
   * or by a content script that has access to the website's localStorage
   */
  function getProviderIdFromStorage() {
    try {
      // Simplified to single key as per user's modification
      const keyValue = "reclaimBrowserExtensionProviderId";
      const value = localStorage.getItem(keyValue);
      if (value) {
        debug.info(`Found provider ID in localStorage[${keyValue}]: ${value}`);
        return value;
      }

      debug.error("Provider ID not found in local storage");
      return null;
    } catch (error) {
      debug.error("Error accessing localStorage:", error);
      return null;
    }
  }

  /**
   * Alternative: Get provider ID from extension via content script bridge
   * This method uses postMessage to communicate with content script
   */
  function getProviderIdFromExtension() {
    return new Promise((resolve) => {
      // Listen for response from content script
      const handleMessage = (event) => {
        if (event.source !== window) return;

        if (event.data.action === "RECLAIM_PROVIDER_ID_RESPONSE") {
          window.removeEventListener("message", handleMessage);
          resolve(event.data.providerId);
        }
      };

      window.addEventListener("message", handleMessage);

      // Request provider ID from content script
      window.postMessage(
        {
          action: "RECLAIM_GET_PROVIDER_ID",
          source: "injection-script",
        },
        "*",
      );

      // Timeout after 5 seconds
      setTimeout(() => {
        window.removeEventListener("message", handleMessage);
        resolve(null);
      }, 5000);
    });
  }

  /**
   * Fetch provider data including custom injection script from backend
   */
  async function fetchProviderInjectionScript(providerId) {
    try {
      debug.info(`Fetching injection script for provider: ${providerId}`);

      const response = await fetch(PROVIDER_API_ENDPOINT(providerId), {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          "ngrok-skip-browser-warning": "true",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const scriptContent = await response.text();

      if (!scriptContent || scriptContent.trim() === "") {
        debug.info(`No injection script content found for provider: ${providerId}`);
        return null;
      }

      debug.info(`Successfully fetched injection script for provider: ${providerId}`);
      return {
        script: scriptContent,
        providerData: {
          providerId: providerId,
          name: "Unknown Provider",
        },
      };
    } catch (error) {
      debug.error(`Failed to fetch injection script for provider ${providerId}:`, error);
      return null;
    }
  }

  /** Runs the provider script with the first strategy the page allows. */
  async function executeInjectionScriptNoEval(scriptContent) {
    const strategy = await runProviderScript(scriptContent, {
      onError: (error) => debug.error("Provider script threw:", error),
    });
    if (strategy) debug.info(`Provider script ran via ${strategy}`);
    else debug.error("Provider script blocked: the page's CSP allowed no injection strategy");
    return strategy;
  }

  // Once per document: the content script may announce the script after
  // DOMContentLoaded already found nothing, and both paths land here. A
  // signal that arrives mid-attempt is kept and retried once that attempt
  // ends without running the script, so it is never dropped.
  let injectionState = "idle";
  let retryPending = false;
  async function loadAndExecuteInjectionScript() {
    if (injectionState === "done") return;
    if (injectionState === "loading") {
      retryPending = true;
      return;
    }
    injectionState = "loading";
    retryPending = false;
    try {
      let providerId = getProviderIdFromStorage();
      if (!providerId) {
        debug.info("Provider ID not found in localStorage, requesting from extension...");
        providerId = await getProviderIdFromExtension();
      }
      if (!providerId) {
        debug.info("No provider ID yet; waiting for the content script");
        return;
      }

      const injectionScript = localStorage.getItem(
        `reclaimBrowserExtensionInjectionScript:${providerId}`,
      );
      if (!injectionScript) {
        debug.info("No injection script to execute");
        return;
      }

      injectionState = "done";
      await executeInjectionScriptNoEval(injectionScript);
    } catch (error) {
      debug.error("Error in loadAndExecuteInjectionScript:", error);
    } finally {
      if (injectionState === "loading") injectionState = "idle";
      if (retryPending && injectionState === "idle") loadAndExecuteInjectionScript();
    }
  }

  /**
   * Initialize the injection script loader
   * Waits for DOM to be ready before executing
   */
  function initializeInjectionLoader() {
    // The content script stores the script once the background answers, which
    // can be after DOMContentLoaded on the first page of a session.
    window.addEventListener("message", (event) => {
      if (event.source === window && event.data?.action === "RECLAIM_INJECTION_SCRIPT_READY") {
        loadAndExecuteInjectionScript();
      }
    });
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", loadAndExecuteInjectionScript);
    } else {
      // DOM is already ready
      loadAndExecuteInjectionScript();
    }
  }

  // Expose utilities globally for debugging and external access
  window.reclaimInjectionLoader = {
    loadAndExecuteInjectionScript,
    getProviderIdFromStorage,
    getProviderIdFromExtension,
    fetchProviderInjectionScript,
    executeInjectionScriptNoEval,
  };

  // Initialize the loader
  debug.info("Reclaim Injection Script Loader initialized and injected successfully");
  initializeInjectionLoader();
})();
