/* Test driver helper: synthetic isolated library only, never shipped in XPI. */
(function (root) {
  "use strict";
  async function run({ Zotero, Services, IOUtils, PathUtils, marker, app, addon, check, waitFor }) {
    if (!marker?.localAPI || !/^[a-f0-9]{32}$/.test(marker.localAPI.key || "")
        || !Number.isInteger(marker.localAPI.port) || marker.localAPI.port < 1
        || marker.localAPI.port > 65535 || Zotero.DataDirectory.dir !== marker.data
        || Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path !== marker.profile) {
      throw Object.assign(new Error("Invalid isolated API fixture"), { code: "LOCAL_API_ISOLATION_MISMATCH" });
    }
    const origin = "http://127.0.0.1:" + marker.localAPI.port;
    const route = "/api/users/0/fulltext-assistant/v1/";
    const registeredRoute = "/api/users/:userID/fulltext-assistant/v1/";
    const originalRequest = Zotero.HTTP.request;
    const originalResolvers = Zotero.Attachments.getFileResolvers;
    const originalPrompt = Zotero.Server.LocalAPI._promptForAuthorization;
    const originalCapture = app.captureItems;
    let prompts = 0, captures = 0, externalApp, externalOriginalCapture;
    const preferencesCount = () => [...Services.wm.getEnumerator("zotero:pref")].filter(win => !win.closed).length;
    const preferencesBefore = preferencesCount();
    const fixtureError = code => Object.assign(new Error(code), { code });
    // Prevent this synthetic retrieval from reaching a real literature service.
    Zotero.Attachments.getFileResolvers = async () => [];
    Zotero.HTTP.request = function (method, address, options) {
      if (typeof address !== "string" || !address.startsWith(origin + "/")) {
        return Promise.reject(fixtureError("SYNTHETIC_EXTERNAL_REQUEST_BLOCKED"));
      }
      return originalRequest.call(this, method, address, options);
    };
    Zotero.Server.LocalAPI._promptForAuthorization = async () => {
      prompts++;
      throw fixtureError("UNEXPECTED_AUTHORIZATION_PROMPT");
    };
    app.captureItems = function (...args) {
      captures++;
      return originalCapture.apply(this, args);
    };
    try {
      await waitFor(() => Zotero.Server.port === marker.localAPI.port
        && Zotero.Server.Endpoints[registeredRoute + "capture"], "LOCAL_API_REGISTRATION_TIMEOUT");
      const get = await Zotero.HTTP.request("GET", origin + "/api/", {
        headers: { "User-Agent": "FulltextAssistantNativeFixture/1" }, successCodes: false,
        timeout: 15000, debug: false, logBodyLength: 0
      });
      const serverID = get.getResponseHeader("Zotero-Server-ID");
      check("native_api_server_identity", get.status === 200 && serverID === Zotero.Server.LocalAPI.getServerID());
      const post = async (operation, data, overrides = {}) => {
        const headers = { "User-Agent": "FulltextAssistantNativeFixture/1", "Content-Type": "application/json",
          "Zotero-API-Key": marker.localAPI.key, "Zotero-Server-ID": serverID, ...overrides };
        for (const [name, value] of Object.entries(headers)) if (value === null) delete headers[name];
        const response = await Zotero.HTTP.request("POST", origin + route + operation, {
          headers, body: JSON.stringify(data), successCodes: false, timeout: 15000, debug: false, logBodyLength: 0
        });
        let body = null;
        try { body = JSON.parse(response.responseText); } catch (_) {}
        return { status: response.status, body, text: response.responseText || "" };
      };
      const requestId = "00000000-0000-4000-8000-000000000130";
      const input = { requestId, itemKeys: ["ABCDEFGH"] };
      check("native_api_missing_key_rejected", (await post("capture", input, { "Zotero-API-Key": null })).status === 401);
      check("native_api_missing_server_id_rejected", (await post("capture", input, { "Zotero-Server-ID": null })).status === 428);
      check("native_api_wrong_server_id_rejected", (await post("capture", input, { "Zotero-Server-ID": "wrong-fixture" })).status === 412);
      const browser = await post("capture", input, { Origin: "https://example.invalid", "Zotero-Allowed-Request": "1" });
      check("native_api_browser_origin_rejected", browser.status === 403 && browser.body?.error?.code === "BROWSER_REQUEST_REJECTED");
      const contentType = await post("capture", input, { "Content-Type": "text/plain" });
      check("native_api_non_json_rejected", [400, 415].includes(contentType.status));
      check("native_api_rejections_created_no_tasks", app.getSnapshot().tasks.length === 0 && captures === 0);

      const item = async title => {
        const value = new Zotero.Item("journalArticle");
        value.libraryID = Zotero.Libraries.userLibraryID;
        value.setField("title", title);
        await value.saveTx();
        return value;
      };
      const existing = await item(marker.pdfTitle);
      const missing = await item("Synthetic local API item without PDF");
      const unrelated = await item("Synthetic unrequested control item");
      const attachment = await Zotero.Attachments.importFromFile({
        file: PathUtils.join(marker.work, "synthetic-paper.pdf"), parentItemID: existing.id,
        contentType: "application/pdf"
      });
      check("native_api_fixture_pdf_exists", !!attachment && await IOUtils.exists(await attachment.getFilePathAsync()));
      const selected = { requestId, itemKeys: [existing.key, missing.key] };
      const accepted = await post("capture", selected);
      check("native_api_authenticated_capture_accepted", accepted.status === 202 && accepted.body?.requestId === requestId);
      let current;
      await waitFor(async () => {
        const result = await post("status", { requestId });
        if (result.status !== 200) return false;
        current = result.body;
        return current?.settled === true;
      }, "LOCAL_API_TASKS_SETTLE_TIMEOUT");
      check("native_api_status_has_exact_items", current.items.length === 2
        && new Set(current.items.map(value => value.itemKey)).size === 2
        && current.items.some(value => value.itemKey === existing.key)
        && current.items.some(value => value.itemKey === missing.key));
      check("native_api_existing_pdf_skipped", current.summary?.skippedExistingPDF === 1
        && current.items.find(value => value.itemKey === existing.key)?.status === "available");
      check("native_api_missing_pdf_queued", current.summary?.queued === 1 && captures === 1);
      const tasks = app.getSnapshot().tasks;
      check("native_api_no_unrequested_or_paid_tasks", tasks.length === 1 && tasks[0].itemID === missing.id
        && tasks.every(value => value.itemID !== unrelated.id && value.allowAssist === false && !value.requestID));
      check("native_api_synthetic_retrieval_not_found", tasks[0].state === "not_found");
      const batchID = app.getSnapshot().currentBatch.id;
      const replay = await post("capture", selected);
      check("native_api_request_replay_is_idempotent", replay.status === 202 && captures === 1
        && app.getSnapshot().tasks.length === 1 && app.getSnapshot().currentBatch.id === batchID);
      const conflict = await post("capture", { requestId, itemKeys: [unrelated.key] });
      check("native_api_conflicting_replay_rejected", conflict.status === 409 && conflict.body?.error?.code === "REQUEST_CONFLICT");
      const paid = await post("capture", { requestId: "00000000-0000-4000-8000-000000000131", itemKeys: [unrelated.key], allowAssist: true });
      check("native_api_assistance_not_authorized", paid.status === 403 && paid.body?.error?.code === "ASSIST_NOT_ALLOWED" && captures === 1);
      const serialized = JSON.stringify(current);
      check("native_api_response_contains_no_credentials_or_paths", !serialized.includes(marker.localAPI.key)
        && !serialized.includes(marker.profile) && !serialized.includes(marker.data)
        && !serialized.includes('"session"') && !serialized.includes('"messages"'));
      check("native_api_no_extra_preferences_or_authorization_prompt", preferencesCount() === preferencesBefore && prompts === 0);

      await addon.disable();
      await waitFor(() => !Zotero.FulltextAssistant && !Zotero.Server.Endpoints[registeredRoute + "capture"]
        && !Zotero.Server.Endpoints[registeredRoute + "status"], "LOCAL_API_UNREGISTER_TIMEOUT");
      check("native_api_routes_removed_on_disable", (await post("status", { requestId })).status === 404);
      await addon.enable();
      await waitFor(() => Zotero.FulltextAssistant && Zotero.Server.Endpoints[registeredRoute + "status"], "LOCAL_API_RELOAD_TIMEOUT");
      const restored = await post("status", { requestId });
      check("native_api_request_survives_plugin_reload", restored.status === 200 && restored.body?.requestId === requestId
        && restored.body?.summary?.skippedExistingPDF === 1 && Zotero.FulltextAssistant.getSnapshot().tasks.length === 1);
      check("native_api_persistent_authorization_reused", prompts === 0);

      // The internal XHR checks above do not reproduce Node/undici's automatic
      // Sec-Fetch-Mode header. Hand a new synthetic batch to a separate Node
      // process launched by the Python harness and wait for its real HTTP proof.
      const nodeExisting = await item(marker.pdfTitle);
      const nodeMissing = await item("Synthetic external Node item without PDF");
      await Zotero.Attachments.importFromFile({ file: PathUtils.join(marker.work, "synthetic-paper.pdf"),
        parentItemID: nodeExisting.id, contentType: "application/pdf" });
      externalApp = Zotero.FulltextAssistant;
      externalOriginalCapture = externalApp.captureItems;
      let nodeCaptures = 0;
      externalApp.captureItems = function (...args) {
        nodeCaptures++;
        return externalOriginalCapture.apply(this, args);
      };
      const nodeFixture = { kind: "fulltext-isolated-node-fetch-v1", origin, key: marker.localAPI.key,
        serverID, version: marker.version, xpiSHA256: marker.xpiSHA256,
        requestId: "00000000-0000-4000-8000-000000000132", itemKeys: [nodeExisting.key, nodeMissing.key] };
      const fixturePath = PathUtils.join(marker.work, "node-fixture.json");
      await IOUtils.writeUTF8(fixturePath, JSON.stringify(nodeFixture), { tmpPath: fixturePath + ".tmp" });
      const nodeReportPath = PathUtils.join(marker.work, "node-report.json");
      await waitFor(() => IOUtils.exists(nodeReportPath), "EXTERNAL_NODE_REPORT_TIMEOUT", 60000);
      const nodeReport = JSON.parse(await IOUtils.readUTF8(nodeReportPath));
      check("external_node_default_fetch_checks_passed", nodeReport.ok === true
        && nodeReport.version === marker.version && nodeReport.testedXPIsha256 === marker.xpiSHA256
        && nodeReport.checks.length >= 14 && nodeReport.checks.every(value => value.ok === true));
      const afterNode = externalApp.getSnapshot().tasks;
      check("external_node_precise_batch_and_replay", nodeCaptures === 1 && afterNode.length === tasks.length + 1
        && afterNode.filter(value => value.itemID === nodeMissing.id && value.allowAssist === false && !value.requestID).length === 1
        && afterNode.every(value => value.itemID === missing.id || value.itemID === nodeMissing.id));
      check("external_node_no_extra_preferences_or_authorization_prompt", preferencesCount() === preferencesBefore && prompts === 0);
    } finally {
      if (externalApp && externalOriginalCapture) externalApp.captureItems = externalOriginalCapture;
      app.captureItems = originalCapture;
      Zotero.HTTP.request = originalRequest;
      Zotero.Attachments.getFileResolvers = originalResolvers;
      Zotero.Server.LocalAPI._promptForAuthorization = originalPrompt;
    }
  }
  root.FulltextLocalAPINativeChecks = { run };
})(globalThis);
