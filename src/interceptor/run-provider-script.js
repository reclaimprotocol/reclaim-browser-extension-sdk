/**
 * Runs a provider's custom injection script in the page's main world.
 *
 * Pages differ in what their Content-Security-Policy lets through, so each
 * strategy is tried in turn and checked: a blocked `<script>` neither throws
 * nor runs. Inline strategies set a sentinel before the provider code, so a
 * script that ran and then threw is not run a second time. The sentinel goes
 * after the script's directive prologue (e.g. "use strict"), which only counts
 * at the very start of a script, and without a newline of its own, so line
 * numbers in provider stack traces don't shift.
 *
 * 1. `blob:` URL (`onload` fires only if it ran).
 * 2. Inline with the page's nonce.
 * 3. Inline without a nonce (`'unsafe-inline'`, e.g. Steam's inventory page,
 *    which allows neither `blob:` nor has a nonce).
 * 4. Indirect `eval` (`'unsafe-eval'`).
 *
 * @param {string} code - provider script source
 * @param {{ window?: Window, document?: Document }} [env]
 * @returns {Promise<string|null>} the strategy that ran it, or null if none could
 */
export async function runProviderScript(code, env = {}) {
  const win = env.window || window;
  const doc = env.document || win.document;
  const source = String(code);
  const sentinel = `__reclaimProviderScriptRan_${Math.random().toString(36).slice(2)}`;
  const marked = withSentinel(source, `window[${JSON.stringify(sentinel)}] = true;`);
  const parent = () => doc.head || doc.documentElement;
  const pageNonce = () => {
    const el = doc.querySelector("script[nonce]");
    return el?.nonce || el?.getAttribute?.("nonce") || "";
  };

  if (await viaBlob()) return "blob";
  const nonce = pageNonce();
  if (nonce && inline(nonce)) return "inline-nonce";
  if (inline("")) return "inline";
  try {
    (0, win.eval)(marked);
    return "eval";
  } catch {
    // A script that started and then threw must not be reported as unrun.
    return win[sentinel] ? "eval" : null;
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
    try {
      const script = doc.createElement("script");
      if (nonce) script.setAttribute("nonce", nonce);
      script.textContent = marked;
      // Inline scripts run synchronously on insertion, or not at all.
      parent().appendChild(script);
      script.remove();
    } catch {
      // fall through to the sentinel check
    }
    return !!win[sentinel];
  }
}

/**
 * Inserts `statement` after the leading directive prologue of `source`: the
 * comments, whitespace and string-literal directives (`"use strict";`) that
 * precede the first real statement. Prepending it would turn the directives
 * into plain expressions and silently drop strict mode.
 *
 * A directive ends at `;`, a line break or the end of the script, and may be
 * followed on its line by a comment. A prologue that runs to the end of the
 * script gets the statement on a new line, so a trailing `//` comment or an
 * unterminated directive cannot swallow it.
 */
export function withSentinel(source, statement) {
  // A single forward scan rather than a regex: provider scripts are
  // third-party input, and an alternation of comments and strings backtracks
  // badly on inputs like many repeated "/**/" (CodeQL js/redos).
  const n = source.length;
  const isSpace = (c) => c === " " || c === "\t" || c === "\n" || c === "\r" || /\s/.test(c);
  const lineEnd = (from) => {
    const at = source.indexOf("\n", from);
    return at === -1 ? n : at;
  };
  // Index past whitespace and comments from `from`, or -1 at an unterminated
  // block comment. With `sameLine`, stops at a line break.
  const skipTrivia = (from, sameLine) => {
    let i = from;
    while (i < n) {
      const c = source[i];
      if (sameLine ? c === " " || c === "\t" : isSpace(c)) i++;
      else if (source.startsWith("/*", i)) {
        const close = source.indexOf("*/", i + 2);
        if (close === -1) return -1;
        i = close + 2;
      } else if (!sameLine && source.startsWith("//", i)) i = lineEnd(i);
      else break;
    }
    return i;
  };
  // Index past a string-literal directive starting at `from`, or -1.
  const directiveEnd = (from) => {
    const quote = source[from];
    let i = from + 1;
    while (i < n && source[i] !== quote) {
      if (source[i] === "\n") return -1;
      i += source[i] === "\\" ? 2 : 1;
    }
    if (i >= n) return -1;
    i = skipTrivia(i + 1, true);
    if (i === -1) return -1;
    if (source[i] === ";") return i + 1;
    if (source.startsWith("//", i)) return lineEnd(i);
    if (i === n || source[i] === "\n" || source[i] === "\r") return i;
    return -1;
  };

  let end = 0;
  for (;;) {
    const next = skipTrivia(end, false);
    if (next === -1) break;
    end = next;
    if (source[end] !== '"' && source[end] !== "'") break;
    const after = directiveEnd(end);
    if (after === -1) break;
    end = after;
  }
  if (end > 0 && end === n) return source + "\n" + statement;
  return source.slice(0, end) + statement + source.slice(end);
}
