/* Local automation endpoints. Authorization remains owned by Zotero. */
(function (root) {
  "use strict";
  const PREFIX = "/api/users/:userID/fulltext-assistant/v1/";
  const ERROR_CODES = new Set([
    "INVALID_REQUEST", "INVALID_REQUEST_ID", "INVALID_ITEM_KEYS", "TOO_MANY_ITEMS",
    "ITEM_NOT_FOUND", "ITEM_NOT_ELIGIBLE", "ASSIST_NOT_ALLOWED", "REQUEST_CONFLICT",
    "REQUEST_NOT_FOUND", "AUTOMATION_UNAVAILABLE", "QUEUE_UNAVAILABLE",
    "REQUEST_LIMIT_REACHED", "RATE_LIMITED"
  ]);
  const ERROR_STATUSES = new Set([400, 403, 404, 409, 413, 429, 503]);

  function headersOf(value) {
    const headers = new Map();
    if (value && typeof value.entries === "function") {
      for (const [name, data] of value.entries()) headers.set(String(name).toLowerCase(), data);
    } else {
      for (const [name, data] of Object.entries(value || {})) headers.set(name.toLowerCase(), data);
    }
    return headers;
  }

  function create({ Zotero, Services, automation, version }) {
    let generation = 0, active = null;
    const pluginVersion = /^\d+\.\d+\.\d+$/.test(String(version || "")) ? String(version) : "unknown";
    const response = (endpoint, status, body) => endpoint.makeResponse(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Fulltext-Assistant-API-Version": "1",
      "Fulltext-Assistant-Version": pluginVersion
    }, JSON.stringify(body));
    const reject = (endpoint, status, code) => response(endpoint, status, { error: { code } });

    function start() {
      if (active) return { supported: true, registered: true };
      const endpoints = Zotero?.Server?.Endpoints, Base = Zotero?.Server?.LocalAPI?.Root;
      // Root inherits Zotero's version, server-identity, API-key and library
      // checks. Never replace those checks with a plugin-owned key registry.
      if (!endpoints || typeof Base !== "function"
          || ["init", "makeResponse", "_validateServerID", "_authenticateWriteRequest"]
            .some(name => typeof Base.prototype[name] !== "function")) {
        return { supported: false, registered: false, reason: "native_local_api_unavailable" };
      }
      if (!automation || ["capture", "status"].some(name => typeof automation[name] !== "function")) {
        return { supported: false, registered: false, reason: "automation_unavailable" };
      }
      const paths = [PREFIX + "capture", PREFIX + "status"];
      if (paths.some(path => Object.prototype.hasOwnProperty.call(endpoints, path))) {
        return { supported: true, registered: false, reason: "endpoint_conflict" };
      }
      const epoch = ++generation, registrations = [];
      for (const operation of ["capture", "status"]) {
        const path = PREFIX + operation;
        class Endpoint extends Base {
          supportedMethods = ["POST"];
          supportedDataTypes = ["application/json"];
          allowRequestsFromUnsafeWebContent = false;

          async init(requestData) {
            if (!active || generation !== epoch) return reject(this, 503, "ENDPOINT_STOPPED");
            const headers = headersOf(requestData?.headers);
            // The native server already restricts Host and browser requests.
            // Keep this surface stricter: connector headers are not permission
            // for a webpage to start background acquisition.
            const host = headers.get("host");
            if (typeof host !== "string" || !/^(?:127\.0\.0\.1|\[::1\]|localhost)(?::[0-9]+)?$/i.test(host)) {
              return reject(this, 400, "INVALID_HOST");
            }
            // Node's built-in fetch sends Sec-Fetch-Mode: cors too. That header
            // alone is not browser evidence; retain the native key and server-ID
            // checks and reject the remaining browser fetch metadata.
            const browserMetadata = [...headers.entries()].some(([name, value]) => name.startsWith("sec-fetch-")
              && (name !== "sec-fetch-mode" || value !== "cors"));
            if (headers.has("origin") || browserMetadata
                || /^\s*Mozilla\//i.test(String(headers.get("user-agent") || ""))) {
              return reject(this, 403, "BROWSER_REQUEST_REJECTED");
            }
            if (requestData.method !== "POST") return reject(this, 405, "METHOD_NOT_ALLOWED");
            const contentType = headers.get("content-type");
            if (typeof contentType !== "string" || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
              return reject(this, 415, "INVALID_CONTENT_TYPE");
            }
            if ([...(requestData.searchParams?.keys?.() || [])].some(name => name.toLowerCase() === "key")) {
              return reject(this, 400, "CREDENTIALS_IN_URL");
            }
            const userID = requestData.pathParams?.userID;
            const currentUserID = Zotero.Users?.getCurrentUserID?.();
            if (typeof userID !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(userID)
                || (userID !== "0" && userID !== String(currentUserID))) {
              return reject(this, 400, "INVALID_USER_ID");
            }
            try {
              // Both operations intentionally use POST, so status polling also
              // requires the caller's existing native write authorization.
              return await super.init(requestData);
            } catch (_) {
              return reject(this, 500, "INTERNAL_ERROR");
            }
          }

          async run(requestData) {
            if (!active || generation !== epoch) return reject(this, 503, "ENDPOINT_STOPPED");
            if (requestData.libraryID !== Zotero.Libraries.userLibraryID) {
              return reject(this, 403, "INVALID_USER_ID");
            }
            try {
              const value = await automation[operation](requestData.libraryID, requestData.data);
              if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid response");
              return response(this, operation === "capture" ? 202 : 200, value);
            } catch (error) {
              const controlled = ERROR_CODES.has(error?.code) && ERROR_STATUSES.has(error?.status);
              return reject(this, controlled ? error.status : 500, controlled ? error.code : "INTERNAL_ERROR");
            }
          }
        }
        registrations.push({ path, endpoint: Endpoint });
      }
      active = { endpoints, registrations };
      for (const { path, endpoint } of registrations) endpoints[path] = endpoint;
      return { supported: true, registered: true };
    }

    function stop() {
      const previous = active;
      active = null;
      generation++;
      if (!previous) return;
      for (const { path, endpoint } of previous.registrations) {
        if (previous.endpoints[path] === endpoint) delete previous.endpoints[path];
      }
    }

    return { start, stop };
  }

  root.FulltextLocalAPI = { create };
  if (typeof module !== "undefined" && module.exports) module.exports = root.FulltextLocalAPI;
})(globalThis);
