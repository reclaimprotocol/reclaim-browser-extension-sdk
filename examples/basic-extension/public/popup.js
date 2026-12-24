import { reclaimExtensionSDK } from "./reclaim-browser-extension-sdk/ReclaimExtensionSDK.bundle.js";

const $ = (id) => document.getElementById(id);
let request = null;

function show(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = kind;
  el.setAttribute("role", kind === "err" ? "alert" : "status");
}

$("startBtn").addEventListener("click", async () => {
  const url = $("url").value.trim();
  if (!url.includes("api=2")) {
    show("That isn't a Builder link (it must contain api=2).", "err");
    return;
  }
  try {
    show("Starting…");
    request = reclaimExtensionSDK.fromVerificationUrl(url, {
      logConfig: { logLevel: "DEBUG", consoleEnabled: true },
    });
    request.on("started", ({ sessionId }) => show(`Started session ${sessionId}. Finish in the Steam tab.`));
    request.on("error", (err) => show(`Error: ${err?.message || String(err)}`, "err"));
    const proofs = await request.startVerification();
    console.log("[demo] proofs", proofs);
    show(`Verified. ${Array.isArray(proofs) ? proofs.length : 1} proof(s) submitted to Builder.`, "ok");
  } catch (e) {
    console.error(e);
    show(`Error: ${e?.message || String(e)}`, "err");
  }
});

$("cancelBtn").addEventListener("click", async () => {
  try {
    if (request) await request.cancel();
    show("Cancelled.");
  } catch (e) {
    show(`Cancel failed: ${e?.message || String(e)}`, "err");
  }
});
