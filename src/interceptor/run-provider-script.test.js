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
import { runProviderScript, withSentinel } from "./run-provider-script.js";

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
    const win = page({ unsafeEval: true });
    assert.strictEqual(
      await runProviderScript("window.runs += 1; throw new Error('provider bug')", { window: win }),
      "eval",
    );
    assert.strictEqual(win.runs, 1);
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

  it("inserts the sentinel after the directive prologue, on the first code line", () => {
    assert.equal(withSentinel('"use strict";\nrun();', "S;"), '"use strict";\nS;run();');
    assert.equal(
      withSentinel("/* a */ 'use strict'\nrun();", "S;"),
      "/* a */ 'use strict'\nS;run();",
    );
    assert.equal(withSentinel("run();", "S;"), "S;run();");
    assert.equal(withSentinel('"not a directive" + x;', "S;"), 'S;"not a directive" + x;');
    assert.equal(
      withSentinel('"use strict" // why\nrun();', "S;"),
      '"use strict" // why\nS;run();',
    );
    assert.equal(
      withSentinel('"use strict" /* why */;run();', "S;"),
      '"use strict" /* why */;S;run();',
    );
    assert.equal(withSentinel('"use strict"', "S;"), '"use strict"\nS;');
    assert.equal(withSentinel('"use strict" // only', "S;"), '"use strict" // only\nS;');
  });

  it("scans the prologue in linear time on adversarial input", () => {
    const inputs = [
      "/**/".repeat(50000),
      "/*" + " /*".repeat(50000),
      '"' + '\\"'.repeat(50000),
      '"a"' + "*//*".repeat(50000),
      "'use strict'" + " /**/".repeat(50000) + "\nrun();",
    ];
    for (const input of inputs) {
      const started = performance.now();
      withSentinel(input, "S;");
      assert.ok(performance.now() - started < 200, `slow on ${input.slice(0, 12)}…`);
    }
    assert.equal(withSentinel("/* open", "S;"), "S;/* open");
    assert.equal(withSentinel("'a' /* open", "S;"), "S;'a' /* open");
    assert.equal(withSentinel("'it\\'s';\nrun();", "S;"), "'it\\'s';\nS;run();");
  });

  it("reports null when the CSP blocks every strategy", async () => {
    const win = page();
    assert.strictEqual(await runProviderScript(CODE, { window: win }), null);
    assert.strictEqual(win.runs, 0);
  });
});
