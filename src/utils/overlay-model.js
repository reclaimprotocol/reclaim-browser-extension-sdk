/**
 * What the in-page verification overlay shows: provider identity,
 * per-stage copy and colours. Pure, so the background can build it once and
 * the content script only renders it.
 *
 * Colours start from Builder's design tokens (`@reclaimprotocol/design`) and
 * take the session theme's colours where it sets them. Stage copy takes the
 * theme's `portalInfo.verificationReviewInfo` titles where it sets them.
 */

/** Builder design tokens, light and dark. */
const BUILDER_PALETTES = {
  light: {
    panel: "#FFFFFF",
    text: "#121212",
    muted: "rgba(18,18,18,0.59)",
    border: "#E6E6EE",
    accent: "#0000EE",
    onAccent: "#FFFFFF",
    success: "#2C5F18",
    danger: "#8A0F4A",
  },
  dark: {
    panel: "#08102E",
    text: "#FFFFFF",
    muted: "rgba(204,204,255,0.57)",
    border: "rgba(204,204,255,0.14)",
    accent: "#6666FF",
    onAccent: "#FFFFFF",
    success: "#9BE38A",
    danger: "#FF9EC4",
  },
};

/**
 * @param {object} input
 * @param {string} [input.providerName] - display name; never a raw id
 * @param {string} [input.logoUrl]
 * @param {string} [input.loginUrl] - where the user signs in
 * @param {object|null} [input.theme] - Builder session theme snapshot
 */
export function overlayModel({ providerName, logoUrl, loginUrl, theme } = {}) {
  const host = hostOf(loginUrl);
  const site = host || "the website";
  const clientTheme = theme?.clientTheme || {};
  const review = clientTheme.portalInfo?.verificationReviewInfo || {};
  const stage = (key, title, subtitle) => ({
    title: text(review[key]?.title) || title,
    subtitle: text(review[key]?.subtitle) || subtitle,
  });

  return {
    title: text(providerName) || `Verify your ${site} account`,
    logoUrl: httpsUrl(logoUrl),
    host,
    stages: {
      gettingStarted: stage("gettingStarted", "Sign in to continue", `Sign in to ${site}.`),
      looking: stage("lookingForInformation", "Checking your account", "Keep this tab open."),
      validating: stage(
        "validatingInformation",
        "Creating your proof",
        "This takes a few seconds.",
      ),
      complete: stage("validationComplete", "Verification complete", "You can close this tab."),
      failed: stage("validatingFailed", "Verification failed", "Close this tab and try again."),
    },
    palette: palette(clientTheme),
  };
}

function palette(clientTheme) {
  const mode = clientTheme.themeMode === "dark" ? "dark" : "light";
  const base = BUILDER_PALETTES[mode];
  // Builder's VerificationClientTheme keeps the light (default) colours under
  // `theme` and the dark variant under `darkTheme`; there is no `lightTheme`.
  const colors =
    (mode === "dark" ? clientTheme.darkTheme || clientTheme.theme : clientTheme.theme) || {};
  const pick = (value, fallback) => argbToCss(value) || fallback;
  return {
    mode,
    panel: pick(colors.cardColor, base.panel),
    text: pick(colors.onCardColor, base.text),
    // Secondary text is the theme's text colour, dimmed as Builder dims its own.
    muted: argbToCss(colors.onCardColor, 0.6) || base.muted,
    border: pick(colors.parameterStyle?.dividerColor, base.border),
    accent: pick(colors.colorScheme?.themeColor, base.accent),
    onAccent: pick(colors.consentContinueButtonTheme?.foregroundColor, base.onAccent),
    success: base.success,
    danger: base.danger,
    chip: argbToCss(colors.sessionChipSurfaceColor) || "",
    onChip: argbToCss(colors.sessionChipOnSurfaceColor) || "",
  };
}

/** Flutter-style 0xAARRGGBB integers, as Builder themes store colours. */
export function argbToCss(value, opacity = 1) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return null;
  const alpha = Math.round((((value >>> 24) & 0xff) / 255) * opacity * 1000) / 1000;
  const r = (value >>> 16) & 0xff;
  const g = (value >>> 8) & 0xff;
  const b = value & 0xff;
  return `rgba(${r},${g},${b},${alpha})`;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function httpsUrl(url) {
  try {
    return new URL(url).protocol === "https:" ? url : "";
  } catch {
    return "";
  }
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}
