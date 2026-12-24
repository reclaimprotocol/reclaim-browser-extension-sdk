import {
  VerificationEvent as BUILDER_EVENTS,
  bootstrapVerificationClient as bootstrapBuilderSession,
  resolveVerificationRuntimeConfig as resolveBuilderRuntimeConfig,
  client as generatedBuilderBridgeClient,
  createVerificationAttestorAuth as createBuilderAttestorAuth,
  patchVerificationClaimant as patchBuilderClaimant,
  reportVerificationEvent as reportBuilderEvent,
  submitVerificationClientResult as submitBuilderResults,
} from "../generated/builder-bridge.gen.js";
import { CLIENT_SOURCE_HEADER, getClientSource } from "./logger/client-source.js";

export { BUILDER_EVENTS };

// Builder owns the api=2 verification API. Keep legacy provider/session traffic on the
// existing API origin, but default Builder verification to the Builder origin.
export const BUILDER_BACKEND_URL = "https://build.reclaimprotocol.org";

/**
 * Fixed, deployment-independent id for the browser-extension Verification
 * Client.
 *
 * This value mirrors the `reclaim-browser-extension` entry in Builder's
 * `BUILTIN_CLIENT_IDS` registry (`builder` repo,
 * `packages/app/src/verification/builtin-clients.ts`). The two copies are
 * necessarily duplicated across repos; changing one without the other breaks
 * every caller that relies on the default.
 *
 * The extension knows which Verification Client it is, so a caller no longer
 * supplies this. Taking an arbitrary id from the page would let the extension
 * run a session recorded against a different client, leaving the dashboard
 * naming a codebase that never ran.
 */
export const BROWSER_EXTENSION_VERIFICATION_CLIENT_ID = "00000000-0000-4000-8000-000000000005";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validate and canonicalize a Builder Verification Client UUID. Builder
 * compares this identifier in both request headers and session-bound payloads;
 * keeping one representation avoids a casing mismatch between the two.
 */
export function normalizeVerificationClientId(value) {
  if (typeof value !== "string" || !UUID_PATTERN.test(value.trim())) {
    throw new Error("verificationClientId must be a registered Verification Client UUID");
  }
  return value.trim().toLowerCase();
}

/**
 * Merge parameters discovered while observing a request with Builder's
 * explicit values. Session parameters intentionally outrank URL/body/response
 * captures; a provider script's requestClaim values are the most specific and
 * therefore have final precedence.
 */
export function mergeBuilderParameterSources({
  url = {},
  body = {},
  response = {},
  template = {},
  extracted = {},
} = {}) {
  return {
    ...url,
    ...body,
    ...response,
    ...template,
    ...extracted,
  };
}

/**
 * Return the Builder contract's required extracted parameter map from a raw
 * attestor proof. The attestor has emitted claim.context as either JSON text
 * or an object in different client versions, so accept both representations
 * and always provide the required object field to Builder.
 */
export function builderExtractedParameterValues(proof) {
  if (proof && typeof proof === "object" && !Array.isArray(proof)) {
    const explicit = proof.extractedParameterValues;
    if (explicit && typeof explicit === "object" && !Array.isArray(explicit)) return explicit;

    const context = proof.claim?.context;
    if (context && typeof context === "object" && !Array.isArray(context)) {
      const extracted = context.extractedParameters;
      if (extracted && typeof extracted === "object" && !Array.isArray(extracted)) return extracted;
    }

    if (typeof context === "string") {
      try {
        const parsed = JSON.parse(context);
        const extracted = parsed?.extractedParameters;
        if (extracted && typeof extracted === "object" && !Array.isArray(extracted))
          return extracted;
      } catch {
        // Older attestors can return a non-JSON context; the contract still
        // requires a map, so fall back to the empty map below.
      }
    }
  }
  return {};
}

/**
 * Return the canonical ReclaimRequestProof fields for Builder submission.
 * Engine-only state stays local. TEE attestation remains optional and is
 * passed through without interpreting its client-specific representation.
 */
export function canonicalBuilderProof(formatted, source) {
  return {
    identifier: formatted.identifier,
    claimData: formatted.claimData,
    signatures: formatted.signatures,
    witnesses: Array.isArray(source?.witnesses) ? source.witnesses : formatted.witnesses,
    extractedParameterValues: builderExtractedParameterValues(source),
    ...(source && Object.prototype.hasOwnProperty.call(source, "publicData")
      ? { publicData: source.publicData }
      : {}),
    ...(source?.taskId != null ? { taskId: source.taskId } : {}),
    ...(source && Object.prototype.hasOwnProperty.call(source, "teeAttestation")
      ? { teeAttestation: source.teeAttestation }
      : {}),
  };
}

export function interpolateBuilderTemplate(value, parameters = {}) {
  if (typeof value !== "string" || !value.includes("{{")) return value;
  return value.replace(/\{\{([^{}]+)\}\}/g, (placeholder, parameter) =>
    Object.prototype.hasOwnProperty.call(parameters, parameter)
      ? String(parameters[parameter])
      : placeholder,
  );
}

/**
 * Resolve values in a Builder request-header map. Header values are not passed
 * through the attestor's normal URL/body substitution path, so static recipe
 * headers need to be materialized before the claim is sent.
 */
export function interpolateBuilderHeaders(headers, parameters = {}) {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return {};
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      interpolateBuilderTemplate(value, parameters),
    ]),
  );
}

/**
 * Adds only the Builder context parameters selected by the recipe. Explicit
 * parameters keep precedence. Context aliases resolve in this order:
 * context.foo, context_foo, then foo.
 */
export function builderTemplateParameters(explicitParameters, context, recipe) {
  const parameters =
    explicitParameters &&
    typeof explicitParameters === "object" &&
    !Array.isArray(explicitParameters)
      ? { ...explicitParameters }
      : {};
  if (!context || typeof context !== "object" || Array.isArray(context)) return parameters;
  const requestedNames = builderRecipeParameterNames(recipe);
  for (const [key, value] of Object.entries(context)) {
    if (!["string", "number", "boolean"].includes(typeof value)) continue;
    const stringValue = String(value);
    const contextKey = `context.${key}`;
    const underscoreKey = `context_${key}`;
    const selectedName = selectBuilderContextParameterName(
      key,
      contextKey,
      underscoreKey,
      requestedNames,
    );
    if (selectedName && !Object.prototype.hasOwnProperty.call(parameters, selectedName)) {
      parameters[selectedName] = stringValue;
    }
  }
  return parameters;
}

/**
 * Resolve one provider's parameters while retaining the values supplied at
 * session start when the next provider transition has no new request object.
 */
export function builderProviderParameters(
  templateParameters,
  persistedParameters,
  context,
  recipe,
) {
  return builderTemplateParameters(templateParameters ?? persistedParameters, context, recipe);
}

function selectBuilderContextParameterName(key, contextKey, underscoreKey, requestedNames) {
  if (requestedNames.has(contextKey)) return contextKey;
  if (key === "reclaimSessionId" || key === "attestationNonce") return null;
  if (requestedNames.has(underscoreKey)) return underscoreKey;
  if (requestedNames.has(key)) return key;
  return null;
}

function builderRecipeParameterNames(recipe) {
  const names = new Set();
  if (!recipe || typeof recipe !== "object" || Array.isArray(recipe)) return names;

  const collectTemplateNames = (value) => {
    if (typeof value !== "string") return;
    for (const match of value.matchAll(/\{\{([^{}]+)\}\}/g)) names.add(match[1]);
  };
  collectTemplateNames(recipe.initialUrl);
  collectTemplateNames(recipe.geoLocation);
  // The provider script reads `Reclaim.parameters.<name>` directly; without
  // these names a script-only recipe gets none of the session context it needs.
  if (typeof recipe.jsUserScripts === "string") {
    const script = recipe.jsUserScripts;
    for (const match of script.matchAll(/\bparameters\??\.\s*([A-Za-z_$][\w$]*)/g))
      names.add(match[1]);
    for (const match of script.matchAll(/\bparameters\??\.?\[\s*["'`]([^"'`]+)["'`]\s*\]/g)) {
      names.add(match[1]);
    }
  }
  const requests = [
    ...(Array.isArray(recipe.requests) ? recipe.requests : []),
    ...(Array.isArray(recipe.allowedJsRequests) ? recipe.allowedJsRequests : []),
  ];
  for (const request of requests) {
    if (!request || typeof request !== "object" || Array.isArray(request)) continue;
    collectTemplateNames(request.url);
    collectTemplateNames(request.requestBodyTemplate);
    if (request.headers && typeof request.headers === "object" && !Array.isArray(request.headers)) {
      for (const value of Object.values(request.headers)) collectTemplateNames(value);
    }
    for (const match of Array.isArray(request.responseMatches) ? request.responseMatches : []) {
      collectTemplateNames(match?.value);
    }
    for (const redaction of Array.isArray(request.responseRedactions)
      ? request.responseRedactions
      : []) {
      if (!redaction || typeof redaction !== "object" || Array.isArray(redaction)) continue;
      for (const value of Object.values(redaction)) {
        collectTemplateNames(value);
        if (typeof value !== "string") continue;
        for (const match of value.matchAll(/\(\?<([A-Za-z_$][A-Za-z0-9_$]*)>/g)) {
          names.add(match[1]);
        }
      }
    }
  }
  return names;
}

/**
 * Parses an incoming verification URL without interpreting legacy fields.
 * Only the exact `api=2` form opts into Builder; every other URL remains
 * legacy so existing integrations retain their current behaviour.
 */
export function parseVerificationUrl(value) {
  const baseUrl = typeof location === "undefined" ? "https://reclaim.local" : location.href;
  const url = value instanceof URL ? value : new URL(value, baseUrl);
  if (url.searchParams.get("api") !== "2") {
    return { mode: "legacy", url };
  }

  const sessionId = url.searchParams.get("sessionId")?.trim();
  if (!sessionId) {
    throw new Error("Builder verification URLs require a non-empty sessionId");
  }

  return { mode: "builder", sessionId, diagnosticMode: url.searchParams.get("diag") === "1", url };
}

/**
 * Collapses a session's feature configuration down to one provider's view.
 *
 * Builder scopes a provider rule to that provider's turn and reports the
 * differences under `providerValues`, so a rule aimed at one provider does
 * not govern another's. Consumers read `builder.runtimeConfig.values`, so
 * fold the current provider's overrides in before handing it over rather than
 * making every consumer learn this shape.
 */
export function builderRuntimeConfigForProvider(runtimeConfig, providerId) {
  const overrides = providerId ? runtimeConfig?.providerValues?.[providerId] : undefined;
  if (!runtimeConfig || !overrides) return runtimeConfig ?? null;
  return { ...runtimeConfig, values: { ...runtimeConfig.values, ...overrides } };
}

export function createBuilderBridgeClient({
  backendUrl = BUILDER_BACKEND_URL,
  verificationClientId,
}) {
  const baseUrl = normalizeBackendUrl(backendUrl);
  const vcId = normalizeVerificationClientId(verificationClientId);

  return {
    async bootstrap(sessionId) {
      const { data } = await bootstrapBuilderSession(requestOptions(sessionId));
      return data;
    },

    /**
     * Report what only this client knows — the claimant it is serving — and
     * read back the session's feature configuration.
     *
     * Bootstrap carries a configuration resolved when the session was created,
     * before any claimant existed, so a rule rolling out to a share of
     * claimants could not have applied yet. This is where that gets decided.
     * The client's own version rides in on the `reclaim-api-client` header
     * every request already sends, so it needs no argument here.
     */
    async resolveRuntimeConfig(sessionId, { claimantClientId } = {}) {
      const { data } = await resolveBuilderRuntimeConfig({
        ...requestOptions(sessionId),
        body: { ...(claimantClientId ? { claimantClientId } : {}) },
      });
      return data ?? null;
    },

    async getAttestorAuth(sessionId) {
      const response = await createBuilderAttestorAuth({
        ...requestOptions(sessionId),
        body: {},
      });
      if (
        response.response.status === 204 ||
        response.response.headers.get("Content-Length") === "0"
      ) {
        return null;
      }
      const body = response.data;
      if (!body) return null;

      const encoded = decodeAuthorizationEnvelope(body);
      const decoded = JSON.parse(decodeBase64(encoded));
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
        throw new Error("Builder attestor authorization must decode to an object");
      }
      if (typeof decoded.signature === "string") {
        decoded.signature = decodeBase64Bytes(decoded.signature);
      }
      return decoded;
    },

    async reportEvent(sessionId, event, eventData) {
      const { data } = await reportBuilderEvent({
        ...requestOptions(sessionId),
        body: {
          event,
          ...(eventData ? { eventData } : {}),
          occurredAt: new Date().toISOString(),
        },
      });
      return data;
    },

    async reportEventBestEffort(sessionId, event, eventData) {
      try {
        await this.reportEvent(sessionId, event, eventData);
        return true;
      } catch {
        return false;
      }
    },

    async patchClaimant(sessionId, details) {
      const { data } = await patchBuilderClaimant({
        ...requestOptions(sessionId),
        body: details,
      });
      return data;
    },

    async submitResult(sessionId, result) {
      const { data } = await submitBuilderResults({
        ...requestOptions(sessionId),
        body: result,
      });
      return data;
    },
  };

  function requestOptions(sessionId) {
    const normalized = String(sessionId || "").trim();
    if (!normalized) throw new Error("Builder sessionId must be a non-empty string");
    const generatedBaseUrl = generatedBuilderBridgeClient.getConfig().baseUrl;
    if (!generatedBaseUrl) throw new Error("Generated Builder client has no server URL");
    let generatedPath = "";
    try {
      generatedPath = new URL(generatedBaseUrl).pathname;
    } catch {
      generatedPath = generatedBaseUrl;
    }
    return {
      baseUrl: new URL(generatedPath || "/", `${baseUrl}/`).toString().replace(/\/+$/, ""),
      path: { sessionId: normalized },
      // Builder stores `reclaim-api-client` / `reclaim-locale` from these headers (and
      // overwrites the body copies), and derives browser/OS from the request's User-Agent
      // and country from its CDN header, so every Builder request must carry them.
      headers: builderIdentityHeaders(vcId),
      throwOnError: true,
    };
  }
}

function builderIdentityHeaders(vcId) {
  const locale = globalThis.navigator?.language;
  return {
    "x-reclaim-vc-id": vcId,
    [CLIENT_SOURCE_HEADER]: getClientSource(),
    ...(locale ? { "reclaim-locale": locale } : {}),
  };
}

/** Converts a resolved Builder recipe into the extension's existing provider shape. */
export function builderRecipeToProviderData(recipe, providerOrdinal) {
  if (!recipe || typeof recipe !== "object") {
    throw new Error("Builder recipe must be an object");
  }
  const providerId = requiredString(recipe.providerId, "providerId");
  const resolvedVersion = requiredString(recipe.resolvedVersion, "resolvedVersion");
  const initialUrl = requiredString(recipe.initialUrl, "initialUrl");
  // A provider may verify only through `Reclaim.requestClaim()` from its
  // user script, so `allowedJsRequests` alone is a valid mechanism.
  const requests = Array.isArray(recipe.requests) ? recipe.requests : [];
  const hasJsRequests =
    Array.isArray(recipe.allowedJsRequests) && recipe.allowedJsRequests.length > 0;
  if (requests.length === 0 && !hasJsRequests) {
    throw new Error(
      `Builder recipe ${providerId} must include at least one request or allowed JS request`,
    );
  }

  return {
    builderMode: true,
    // Display name from the bootstrap's provider summary. The id is never
    // shown to the user; the overlay falls back to the sign-in site.
    name: typeof recipe.provider?.name === "string" ? recipe.provider.name : "",
    logoUrl: typeof recipe.provider?.logoUrl === "string" ? recipe.provider.logoUrl : "",
    loginUrl: initialUrl,
    resolvedVersion,
    geoLocation: typeof recipe.geoLocation === "string" ? recipe.geoLocation : "",
    customInjection: typeof recipe.jsUserScripts === "string" ? recipe.jsUserScripts : "",
    injectionType: recipe.injectionType || "HAWKEYE",
    extensionConfig:
      recipe.clientOptions?.extension && typeof recipe.clientOptions.extension === "object"
        ? recipe.clientOptions.extension
        : {},
    requestData: requests.map((request, requestOrdinal) => {
      if (!request || typeof request !== "object" || Array.isArray(request)) {
        throw new Error(`Builder recipe ${providerId} request ${requestOrdinal} is invalid`);
      }
      const url = requiredString(request.url, `requests[${requestOrdinal}].url`);
      const method = typeof request.method === "string" ? request.method.toUpperCase() : "GET";
      const requestBodyTemplate = request.requestBodyTemplate;
      if (requestBodyTemplate != null && typeof requestBodyTemplate !== "string") {
        throw new Error(
          `Builder recipe ${providerId} request ${requestOrdinal} has an invalid requestBodyTemplate`,
        );
      }

      return {
        url,
        expectedPageUrl: initialUrl,
        urlType: url.includes("{{") ? "TEMPLATE" : "CONSTANT",
        method,
        responseMatches: Array.isArray(request.responseMatches) ? request.responseMatches : [],
        builderMode: true,
        responseRedactions: Array.isArray(request.responseRedactions)
          ? request.responseRedactions
          : [],
        ...(requestBodyTemplate
          ? { bodySniff: { enabled: true, template: requestBodyTemplate } }
          : {}),
        ...(request.headers && typeof request.headers === "object"
          ? { headers: request.headers }
          : {}),
        ...(request.credentials ? { credentials: request.credentials } : {}),
        ...(request.writeRedactionMode ? { writeRedactionMode: request.writeRedactionMode } : {}),
        ...(request.additionalClientOptions
          ? { additionalClientOptions: request.additionalClientOptions }
          : {}),
        ...(typeof request.requestId === "string" && request.requestId
          ? { builderRequestId: request.requestId }
          : {}),
        requestHash: `builder:${providerOrdinal}:${requestOrdinal}`,
      };
    }),
  };
}

export function builderProblem(reasonCode, title, retryable) {
  return {
    type: `https://build.reclaimprotocol.org/problems/${reasonCode.toLowerCase().replaceAll("_", "-")}`,
    title,
    reasonCode,
    retryable,
  };
}

function normalizeBackendUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new Error("Builder backendUrl must use HTTPS");
  }
  if (url.hostname.toLowerCase() === "api.reclaimprotocol.org") {
    throw new Error("Builder backendUrl cannot use the legacy Reclaim API");
  }
  return url.toString().replace(/\/+$/, "");
}

function requiredString(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Builder recipe ${name} must be a non-empty string`);
  }
  return value;
}

function decodeAuthorizationEnvelope(body) {
  try {
    const decoded = JSON.parse(body);
    if (typeof decoded === "string") return decoded;
    if (decoded && typeof decoded.authorization === "string") return decoded.authorization;
  } catch {
    // Builder returns the legacy base64 body directly.
  }
  return body;
}

function decodeBase64(value) {
  return new TextDecoder().decode(decodeBase64Bytes(value));
}

function decodeBase64Bytes(value) {
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized + padding);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
