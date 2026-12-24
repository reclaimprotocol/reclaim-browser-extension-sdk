import { overlayModel } from "../../utils/overlay-model.js";
import { shortSessionId } from "../../utils/session-display.js";

/**
 * The in-page verification overlay.
 *
 * `overlay` is the model the background builds (`utils/overlay-model.js`):
 * provider name and logo, per-stage copy and theme colours. Without it
 * (an older background) the overlay builds one from `providerName`. All values
 * reach the DOM through textContent or element properties.
 *
 * The footer shows a short session id for support; clicking it copies the
 * full id. `description` and `dataRequired` stay in the signature for
 * existing callers.
 */
export function createProviderVerificationPopup(
  providerName,
  description,
  dataRequired,
  sessionId,
  overlay,
) {
  const model = overlay || overlayModel({ providerName });
  loadCSS();

  const popup = document.createElement("div");
  popup.id = "reclaim-protocol-popup";
  popup.className = "reclaim-popup";
  applyPalette(model.palette);

  const state = {
    totalClaims: 0,
    completedClaims: 0,
    proofSubmitted: false,
  };
  let isDragging = false;
  const dragOffset = { x: 0, y: 0 };
  const slot = (name) => popup.querySelector(`[data-slot="${name}"]`);

  const ready = renderInitialContent().then(() => initializeDragFunctionality());

  return {
    element: popup,
    showLoader,
    showSignIn,
    showChecking,
    updateStatusMessage,
    showSuccess,
    showError,
    incrementTotalClaims,
    incrementCompletedClaims,

    handleClaimCreationRequested: (requestHash, progress) => {
      applyProgress(progress, incrementTotalClaims);
      showLoader();
    },
    handleClaimCreationSuccess: () => {
      updateStatusMessage(model.stages.validating.subtitle);
    },
    handleClaimCreationFailed: () => {
      showError("We couldn't read the information we need. Close this tab and try again.");
    },
    handleProofGenerationStarted: () => {
      updateStatusMessage(model.stages.validating.subtitle);
    },
    handleProofGenerationSuccess: (requestHash, progress) => {
      applyProgress(progress, incrementCompletedClaims);
    },
    // `userMessage` is the provider script's own reportProviderError text.
    handleProofGenerationFailed: (requestHash, userMessage) => {
      showError(userMessage || "We couldn't create your proof. Close this tab and try again.");
    },
    handleProofSubmitted: () => {
      state.proofSubmitted = true;
      showSuccess();
    },
    handleProofSubmissionFailed: () => {
      showError("We couldn't send your proof. Close this tab and try again.");
    },
  };

  function applyPalette(palette) {
    if (!palette) return;
    const vars = {
      panel: palette.panel,
      text: palette.text,
      muted: palette.muted,
      border: palette.border,
      accent: palette.accent,
      "on-accent": palette.onAccent,
      success: palette.success,
      danger: palette.danger,
      chip: palette.chip,
      "on-chip": palette.onChip,
    };
    for (const [name, value] of Object.entries(vars)) {
      if (typeof value === "string" && value) popup.style.setProperty(`--rcx-${name}`, value);
    }
    popup.dataset.mode = palette.mode || "light";
  }

  async function renderInitialContent() {
    const template = await loadHTMLTemplate();
    if (!template) return;
    popup.innerHTML = template;

    slot("title").textContent = model.title;
    const logo = slot("logo");
    if (model.logoUrl) {
      logo.src = model.logoUrl;
      logo.hidden = false;
      logo.addEventListener("error", () => (logo.hidden = true), { once: true });
    }
    renderSessionId();
    // No steps list: the overlay starts by checking, and asks the user to
    // sign in only when the page actually shows a sign-in form (showSignIn).
    applyStatus({
      title: model.stages.looking.title,
      subtitle: model.stages.looking.subtitle,
      indicator: "working",
      bar: "working",
    });
  }

  function renderSessionId() {
    const button = slot("session");
    const short = shortSessionId(sessionId);
    if (!button || !short || sessionId === "unknown") return;
    slot("session-short").textContent = short;
    button.hidden = false;
    button.addEventListener("click", async () => {
      const label = slot("session-short");
      try {
        await navigator.clipboard.writeText(sessionId);
        label.textContent = "copied";
      } catch {
        // Clipboard blocked: keep the chip on one line; the full id shows on hover.
        button.title = sessionId;
        label.textContent = "copy blocked";
      }
      setTimeout(() => (label.textContent = short), 1500);
    });
  }

  function applyStatus({ title, subtitle, indicator, bar }) {
    const section = slot("status-section");
    if (!section) return;
    section.hidden = false;
    slot("status-title").textContent = title;
    if (subtitle !== undefined) slot("status-subtitle").textContent = subtitle;
    slot("indicator").dataset.state = indicator;
    const barEl = slot("bar");
    barEl.dataset.state = bar;
    updateProgressBar();
  }

  function setStatus(status) {
    ready.then(() => applyStatus(status));
  }

  // Sign-in prompt and the "checking" state swap back and forth with the
  // login probe; once a claim is underway (or done) neither may override it.
  let phase = "looking";

  function showSignIn() {
    if (phase !== "looking" && phase !== "sign-in") return;
    phase = "sign-in";
    setStatus({
      title: model.stages.gettingStarted.title,
      subtitle: model.stages.gettingStarted.subtitle,
      indicator: "sign-in",
      bar: "idle",
    });
  }

  function showChecking() {
    if (phase !== "sign-in") return;
    phase = "looking";
    setStatus({
      title: model.stages.looking.title,
      subtitle: model.stages.looking.subtitle,
      indicator: "working",
      bar: "working",
    });
  }

  function showLoader(message) {
    phase = "working";
    setStatus({
      title: model.stages.validating.title,
      subtitle: message || model.stages.validating.subtitle,
      indicator: "working",
      bar: "working",
    });
  }

  function showSuccess() {
    phase = "done";
    state.completedClaims = Math.max(state.completedClaims, state.totalClaims);
    setStatus({
      title: model.stages.complete.title,
      subtitle: model.stages.complete.subtitle,
      indicator: "success",
      bar: "success",
    });
  }

  function showError(message) {
    phase = "done";
    setStatus({
      title: model.stages.failed.title,
      subtitle: message || model.stages.failed.subtitle,
      indicator: "error",
      bar: "error",
    });
  }

  function updateStatusMessage(message) {
    ready.then(() => {
      const subtitle = slot("status-subtitle");
      if (subtitle) subtitle.textContent = message;
    });
  }

  function updateProgressBar() {
    const bar = slot("bar");
    const counter = slot("counter");
    if (!bar || !counter) return;
    const done = bar.dataset.state === "success" || bar.dataset.state === "error";
    if (state.totalClaims > 0) {
      const completed = Math.min(state.completedClaims, state.totalClaims);
      bar.dataset.indeterminate = "false";
      bar.style.width = done ? "100%" : `${Math.max(8, (completed / state.totalClaims) * 100)}%`;
      counter.textContent = state.totalClaims > 1 ? `${completed}/${state.totalClaims}` : "";
    } else if (bar.dataset.state === "idle") {
      // Waiting for the user to sign in: nothing is in progress yet.
      bar.dataset.indeterminate = "false";
      bar.style.width = "0";
      counter.textContent = "";
    } else {
      bar.dataset.indeterminate = done ? "false" : "true";
      bar.style.width = done ? "100%" : "";
      counter.textContent = "";
    }
  }

  function incrementTotalClaims() {
    state.totalClaims += 1;
    ready.then(updateProgressBar);
  }

  function incrementCompletedClaims() {
    state.completedClaims += 1;
    ready.then(updateProgressBar);
  }

  /**
   * Adopt the background's session-wide counts when it sends them: this popup
   * is rebuilt on every navigation, so local counters describe one page only.
   * Falls back to the local increment for an older message shape.
   */
  function applyProgress(progress, fallback) {
    if (!progress || typeof progress.total !== "number") {
      fallback();
      return;
    }
    state.totalClaims = progress.total;
    state.completedClaims = Math.min(progress.completed ?? 0, progress.total);
    ready.then(updateProgressBar);
  }

  function initializeDragFunctionality() {
    const header = popup.querySelector(".reclaim-popup-header");
    if (!header) return;

    header.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      isDragging = true;
      popup.classList.add("dragging");
      const rect = popup.getBoundingClientRect();
      dragOffset.x = e.clientX - rect.left;
      dragOffset.y = e.clientY - rect.top;
      e.preventDefault();
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    });
    header.addEventListener("contextmenu", (e) => e.preventDefault());

    function handleMouseMove(e) {
      if (!isDragging) return;
      e.preventDefault();
      const x = Math.max(
        0,
        Math.min(e.clientX - dragOffset.x, window.innerWidth - popup.offsetWidth),
      );
      const y = Math.max(
        0,
        Math.min(e.clientY - dragOffset.y, window.innerHeight - popup.offsetHeight),
      );
      popup.style.left = `${x}px`;
      popup.style.top = `${y}px`;
      popup.style.right = "auto";
      popup.style.bottom = "auto";
    }

    function handleMouseUp() {
      isDragging = false;
      popup.classList.remove("dragging");
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    }
  }
}

async function loadCSS() {
  if (document.getElementById("reclaim-popup-styles")) return;
  try {
    const response = await fetch(
      chrome.runtime.getURL(
        "reclaim-browser-extension-sdk/content/components/reclaim-provider-verification-popup.css",
      ),
    );
    const styleEl = document.createElement("style");
    styleEl.id = "reclaim-popup-styles";
    styleEl.textContent = await response.text();
    const append = () => {
      const parent = document.head || document.body;
      if (parent) parent.appendChild(styleEl);
      else setTimeout(append, 10);
    };
    append();
  } catch (error) {
    console.error("Failed to load Reclaim popup CSS:", error);
  }
}

async function loadHTMLTemplate() {
  try {
    const response = await fetch(
      chrome.runtime.getURL(
        "reclaim-browser-extension-sdk/content/components/reclaim-provider-verification-popup.html",
      ),
    );
    return await response.text();
  } catch (error) {
    console.error("Failed to load Reclaim popup HTML template:", error);
    return "";
  }
}
