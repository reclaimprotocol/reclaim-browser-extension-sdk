/**
 * Provider scripts must run under each page CSP the extension meets. Steam's
 * inventory page allows 'unsafe-inline' and 'unsafe-eval' but not blob:, and
 * has no nonce: the loader used to stop after blob + nonce and never ran the
 * script, so the session stalled after the interceptor was ready.
 *
 * A fake page applies a CSP policy: a blocked <script> neither throws nor runs.
 */

import { describe, it } from "node:test";
import assert from "node:assert";
import { runProviderScript } from "./run-provider-script.js";

function page({ blob = false, unsafeInline = false, unsafeEval = false, nonce = "" } = {}) {
  const win = { runs: 0 };
  const run = (code) => new Function("window", code)(win);
  const blobs = new Map();
  win.Blob = class {
    constructor(parts) {
      this.code = parts.join("");
    }
  };
  win.URL = {
    createObjectURL: (b) => {
      const url = `blob:${blobs.size}`;
      blobs.set(url, b.code);
      return url;
    },
    revokeObjectURL: (url) => blobs.delete(url),
  };
  win.eval = (code) => {
    if (!unsafeEval) throw new EvalError("Refused to evaluate a string as JavaScript");
    return run(code);
  };
  const scripts = nonce ? [{ nonce, getAttribute: () => nonce }] : [];
  const root = {
    appendChild(script) {
      if (script.src) {
        if (blob) {
          run(blobs.get(script.src));
          script.onload?.();
        } else script.onerror?.();
        return;
      }
      const allowed = unsafeInline || (nonce && script.attrs.nonce === nonce);
      if (allowed) run(script.textContent);
    },
  };
  win.document = {
    head: root,
    documentElement: root,
    querySelector: (selector) => (selector === "script[nonce]" ? scripts[0] || null : null),
    createElement: () => ({
      attrs: {},
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
      remove() {},
    }),
  };
  return win;
}

const CODE = "window.runs += 1;";

describe("runProviderScript", () => {
  it("runs on a page that allows inline scripts but not blob: and has no nonce (Steam)", async () => {
    const win = page({ unsafeInline: true, unsafeEval: true });
    assert.strictEqual(await runProviderScript(CODE, { window: win }), "inline");
    assert.strictEqual(win.runs, 1);
  });

  it("prefers blob: and runs the script once", async () => {
    const win = page({ blob: true, unsafeInline: true, unsafeEval: true });
    assert.strictEqual(await runProviderScript(CODE, { window: win }), "blob");
    assert.strictEqual(win.runs, 1);
  });

  it("uses the page nonce when that is all the CSP allows", async () => {
    const win = page({ nonce: "n1" });
    assert.strictEqual(await runProviderScript(CODE, { window: win }), "inline-nonce");
    assert.strictEqual(win.runs, 1);
  });

  it("falls back to eval when only 'unsafe-eval' is allowed", async () => {
    const win = page({ unsafeEval: true });
    assert.strictEqual(await runProviderScript(CODE, { window: win }), "eval");
    assert.strictEqual(win.runs, 1);
  });

  it("does not run a script twice when it throws after starting", async () => {
    const thrower = "window.runs += 1; throw new Error('provider bug')";
    for (const csp of [{ unsafeInline: true }, { nonce: "n1" }, { unsafeEval: true }]) {
      const win = page(csp);
      const errors = [];
      const strategy = await runProviderScript(thrower, {
        window: win,
        onError: (e) => errors.push(e.message),
      });
      assert.ok(strategy, JSON.stringify(csp));
      assert.strictEqual(win.runs, 1, JSON.stringify(csp));
      if (csp.unsafeEval) assert.deepStrictEqual(errors, ["provider bug"]);
    }
  });

  it("runs the provider source unmodified, whatever its prologue or top-level names", async () => {
    const sources = [
      '"use strict" /*\n*/\nwindow.strict = (function () { return this === undefined; })();',
      '"use strict" // why\nwindow.strict = (function () { return this === undefined; })();',
      '"use strict"; const document = 1; window.strict = (function () { return this === undefined; })();',
    ];
    for (const code of sources) {
      for (const csp of [{ unsafeInline: true }, { nonce: "n1" }, { unsafeEval: true }]) {
        const win = page(csp);
        let seen = "";
        const evalImpl = win.eval;
        win.eval = (c) => ((seen = c), evalImpl(c));
        const append = win.document.head.appendChild;
        win.document.head.appendChild = (s) => ((seen = s.textContent ?? seen), append(s));
        assert.ok(await runProviderScript(code, { window: win }), `${code} ${JSON.stringify(csp)}`);
        assert.strictEqual(seen, code);
        assert.strictEqual(win.strict, true, `${code} ${JSON.stringify(csp)}`);
      }
    }
  });

  it('keeps a leading "use strict" directive in force on the inline and eval paths', async () => {
    const body = `\nwindow.strict = (function () { return this === undefined; })();`;
    for (const directive of ['// provider\n"use strict";', '"use strict" // why']) {
      for (const csp of [{ unsafeInline: true }, { unsafeEval: true }]) {
        const win = page(csp);
        const code = directive + body;
        assert.ok(await runProviderScript(code, { window: win, document: win.document }));
        assert.equal(win.strict, true, `${directive} ${JSON.stringify(csp)}`);
      }
    }
  });

  it("reports null when the CSP blocks every strategy", async () => {
    const win = page();
    assert.strictEqual(await runProviderScript(CODE, { window: win }), null);
    assert.strictEqual(win.runs, 0);
  });
});
