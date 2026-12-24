/**
 * Runs a provider's custom injection script in the page's main world.
 *
 * Pages differ in what their Content-Security-Policy lets through, so each
 * strategy is tried in turn. A blocked `<script>` neither throws nor runs, so
 * the inline and eval strategies first run a one-line probe that sets a
 * sentinel; only if the probe ran does the provider script run, once and
 * unmodified. Leaving the source untouched keeps its directive prologue
 * ("use strict"), its line numbers and its own top-level names as written.
 *
 * 1. `blob:` URL (`onload` fires only if it ran).
 * 2. Inline with the page's nonce.
 * 3. Inline without a nonce (`'unsafe-inline'`, e.g. Steam's inventory page,
 *    which allows neither `blob:` nor has a nonce).
 * 4. Indirect `eval` (`'unsafe-eval'`).
 *
 * @param {string} code - provider script source
 * @param {{ window?: Window, document?: Document, onError?: (error: unknown) => void }} [env]
 *   `onError` receives an error the provider script threw on the eval path,
 *   where it would otherwise be swallowed; on the other paths the page
 *   reports it like any script error.
 * @returns {Promise<string|null>} the strategy that ran it, or null if none could
 */
export async function runProviderScript(code, env = {}) {
  const win = env.window || window;
  const doc = env.document || win.document;
  const source = String(code);
  const sentinel = `__reclaimProviderScriptProbe_${Math.random().toString(36).slice(2)}`;
  const probe = `window[${JSON.stringify(sentinel)}] = true;`;
  const parent = () => doc.head || doc.documentElement;
  const pageNonce = () => {
    const el = doc.querySelector("script[nonce]");
    return el?.nonce || el?.getAttribute?.("nonce") || "";
  };

  try {
    if (await viaBlob()) return "blob";
    const nonce = pageNonce();
    if (nonce && inline(nonce)) return "inline-nonce";
    if (inline("")) return "inline";
    if (viaEval()) return "eval";
    return null;
  } finally {
    try {
      delete win[sentinel];
    } catch {
      // nothing to clean up
    }
  }

  function viaBlob() {
    return new Promise((resolve) => {
      let url = "";
      try {
        url = win.URL.createObjectURL(new win.Blob([source], { type: "text/javascript" }));
        const script = doc.createElement("script");
        script.src = url;
        script.async = false;
        const nonce = pageNonce();
        if (nonce) script.setAttribute("nonce", nonce);
        script.onload = () => done(true);
        script.onerror = () => done(false);
        parent().appendChild(script);
      } catch {
        done(false);
      }
      function done(ran) {
        if (url) win.URL.revokeObjectURL(url);
        resolve(ran);
      }
    });
  }

  function inline(nonce) {
    appendInline(probe, nonce);
    if (!win[sentinel]) return false;
    // The probe ran under this nonce, so the provider script will too.
    appendInline(source, nonce);
    return true;
  }

  function appendInline(text, nonce) {
    try {
      const script = doc.createElement("script");
      if (nonce) script.setAttribute("nonce", nonce);
      script.textContent = text;
      // Inline scripts run synchronously on insertion, or not at all.
      parent().appendChild(script);
      script.remove();
    } catch {
      // A blocked script leaves the sentinel unset; a provider error is the page's.
    }
  }

  function viaEval() {
    try {
      (0, win.eval)(probe);
    } catch {
      return false;
    }
    try {
      (0, win.eval)(source);
    } catch (error) {
      // The script started: report its error rather than run it again.
      env.onError?.(error);
    }
    return true;
  }
}
