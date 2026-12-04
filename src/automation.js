/* Durable receipts for explicitly authorized local batch requests. No credentials. */
(function (root) {
  "use strict";
  const MAX_ITEMS = 100, MAX_REQUESTS = 500, RETENTION_MS = 30 * 86400000;
  const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{15,79}$/;
  const ITEM_KEY = /^[A-Z0-9]{8}$/;
  const OUTCOMES = new Set(["pending", "queued", "retained", "existing_pdf", "failed"]);
  const COUNTERS = ["selected", "eligible", "queued", "skippedExistingPDF", "retained", "ignored", "duplicates", "failed", "unprocessed"];
  const error = (code, status = 400) => Object.assign(new Error(code), { code, status });
  const plain = value => !!value && typeof value === "object" && !Array.isArray(value);
  const integer = value => Number.isSafeInteger(value) && value > 0;
  const validID = value => typeof value === "string" && REQUEST_ID.test(value);
  function keys(value) {
    if (!Array.isArray(value) || !value.length || value.some(key => typeof key !== "string" || !ITEM_KEY.test(key))) throw error("INVALID_ITEM_KEYS");
    if (value.length > MAX_ITEMS) throw error("TOO_MANY_ITEMS");
    if (new Set(value).size !== value.length) throw error("INVALID_ITEM_KEYS");
    return [...value];
  }
  function validate(data, capture) {
    if (!plain(data) || Object.keys(data).some(key => !(capture ? ["requestId", "itemKeys", "allowAssist"] : ["requestId"]).includes(key))) throw error("INVALID_REQUEST");
    if (!validID(data.requestId)) throw error("INVALID_REQUEST_ID");
    if (capture && data.allowAssist !== undefined && data.allowAssist !== false) throw error("ASSIST_NOT_ALLOWED", 403);
    return { requestId: data.requestId, ...(capture ? { itemKeys: keys(data.itemKeys) } : {}) };
  }
  function summary(value) {
    if (!value) return null;
    return Object.fromEntries(COUNTERS.map(key => [key, Number.isSafeInteger(value[key]) && value[key] >= 0 ? value[key] : 0]));
  }
  function stored(record) {
    if (!plain(record) || !validID(record.requestId) || !integer(record.libraryID)
        || !["starting", "submitted", "interrupted", "error"].includes(record.phase)
        || typeof record.submittedAt !== "string" || !Number.isFinite(Date.parse(record.submittedAt))) throw error("AUTOMATION_UNAVAILABLE", 503);
    const itemKeys = keys(record.itemKeys);
    if (!Array.isArray(record.items) || record.items.length !== itemKeys.length) throw error("AUTOMATION_UNAVAILABLE", 503);
    const items = record.items.map((item, index) => {
      if (!plain(item) || item.itemKey !== itemKeys[index] || !integer(item.itemID) || !OUTCOMES.has(item.outcome)
          || !(item.taskID === null || typeof item.taskID === "string" && item.taskID.length > 0 && item.taskID.length <= 100)) throw error("AUTOMATION_UNAVAILABLE", 503);
      return { itemKey: item.itemKey, itemID: item.itemID, taskID: item.taskID, outcome: item.outcome };
    });
    return { requestId: record.requestId, libraryID: record.libraryID, itemKeys, items, phase: record.phase,
      submittedAt: record.submittedAt, finishedSubmittingAt: typeof record.finishedSubmittingAt === "string" && Number.isFinite(Date.parse(record.finishedSubmittingAt)) ? record.finishedSubmittingAt : null,
      summary: summary(record.summary) };
  }
  function create({ Zotero, IOUtils, PathUtils, app, version, findExistingPDF, now = () => Date.now() }) {
    const directory = PathUtils.join(Zotero.DataDirectory.dir, "fulltext-assistant");
    const path = PathUtils.join(directory, "automation-requests.json");
    const findPDF = findExistingPDF || (item => root.FulltextPublisher.findExistingPDF(item, { Zotero, IOUtils }));
    const records = new Map(), runs = new Set();
    let initialized = false, unavailable = false, stopped = false, claimChain = Promise.resolve(), writeChain = Promise.resolve();
    const current = () => { if (!initialized || unavailable || stopped) throw error("AUTOMATION_UNAVAILABLE", 503); };
    const stamp = () => new Date(now()).toISOString();
    async function save() {
      const content = JSON.stringify({ schemaVersion: 1, requests: [...records.values()] });
      const operation = writeChain.catch(() => {}).then(async () => {
        await IOUtils.makeDirectory(directory, { ignoreExisting: true });
        await IOUtils.writeUTF8(path, content, { tmpPath: path + ".tmp" });
      });
      writeChain = operation;
      try { await operation; } catch (_) { unavailable = true; throw error("AUTOMATION_UNAVAILABLE", 503); }
    }
    async function itemFor(libraryID, key) {
      const item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
      return item && item.libraryID === libraryID && item.key === key && !item.deleted && item.isRegularItem?.() ? item : null;
    }
    function recover(record) {
      // Only startup/interrupted submission needs this bounded reconciliation.
      // Do not expose or persist the rest of the application snapshot.
      const tasks = app.getSnapshot().tasks;
      record.items = record.items.map(item => {
        if (item.outcome !== "pending") return item;
        const task = tasks.find(task => task.libraryID === record.libraryID && task.itemID === item.itemID && task.itemKey === item.itemKey);
        return task ? { ...item, taskID: task.id, outcome: "retained" } : item;
      });
      record.phase = "interrupted";
    }
    async function initialize() {
      try {
        if (await IOUtils.exists(path)) {
          const text = await IOUtils.readUTF8(path);
          if (text.length > 12 * 1024 * 1024) throw error("AUTOMATION_UNAVAILABLE", 503);
          const value = JSON.parse(text);
          if (value.schemaVersion !== 1 || !Array.isArray(value.requests) || value.requests.length > MAX_REQUESTS) throw error("AUTOMATION_UNAVAILABLE", 503);
          for (const input of value.requests) {
            const record = stored(input);
            if (records.has(record.requestId)) throw error("AUTOMATION_UNAVAILABLE", 503);
            records.set(record.requestId, record);
          }
        }
        let recovered = false;
        for (const record of records.values()) if (record.phase === "starting") { recover(record); recovered = true; }
        initialized = true;
        if (recovered) await save();
        return { available: true };
      } catch (_) {
        unavailable = true;
        // Preserve unreadable data, and leave the ordinary plugin operational.
        return { available: false, reason: "AUTOMATION_UNAVAILABLE" };
      }
    }
    async function view(currentRecord) {
      // Submission can finish while asynchronous PDF inspection is pending.
      // Keep phase, item mappings and counters from one consistent observation.
      const record = stored(currentRecord);
      const taskMap = new Map(app.getTaskStatuses(record.items.map(item => item.taskID).filter(Boolean)).map(task => [task.id, task]));
      const items = [];
      for (const entry of record.items) {
        const result = { itemKey: entry.itemKey, taskID: entry.taskID, outcome: entry.outcome, status: "pending", state: null,
          attachmentID: null, source: "", discoveryProvider: "", pdfHost: "" };
        try {
          const item = await itemFor(record.libraryID, entry.itemKey);
          if (!item || item.id !== entry.itemID) { result.status = "missing_item"; items.push(result); continue; }
          const candidate = taskMap.get(entry.taskID);
          const task = candidate && candidate.libraryID === record.libraryID && candidate.itemID === entry.itemID && candidate.itemKey === entry.itemKey ? candidate : null;
          result.state = task?.state || null;
          // A recorded imported state alone does not prove the file still exists.
          const pdf = await findPDF(item);
          if (pdf) {
            result.status = "available"; result.attachmentID = pdf;
            if (task?.attachmentID === pdf) {
              for (const key of ["source", "discoveryProvider", "pdfHost"]) {
                const allowed = key === "pdfHost" ? /^[a-z0-9.-]{1,253}$/i : /^[a-z][a-z0-9_-]{0,63}$/i;
                result[key] = typeof task[key] === "string" && allowed.test(task[key]) ? task[key] : "";
              }
            } else result.source = "local";
          } else if (!task) {
            result.status = entry.outcome === "failed" ? "error" : record.phase === "starting" ? "pending" : entry.outcome === "existing_pdf" ? "needs_review" : "interrupted";
          } else if (task.active || ["queued", "resolving", "downloading", "browser_scanning", "browser_downloading", "submitting"].includes(task.state)) result.status = "running";
          else if (task.state === "imported") result.status = "needs_review";
          else if (["needs_review", "manual_review", "submission_unknown"].includes(task.state)) result.status = "needs_review";
          else if (["needs_login", "pending_login", "browser_waiting", "manual_waiting"].includes(task.state)) result.status = "needs_login";
          else if (["waiting", "available", "ready_to_check"].includes(task.state)) result.status = "waiting_assistance";
          else if (task.state === "paused") result.status = "paused";
          else if (["not_found", "closed"].includes(task.state)) result.status = "not_found";
          else result.status = "error";
        } catch (_) { result.status = "error"; }
        items.push(result);
      }
      const counts = { total: items.length, available: 0, running: 0, needsAction: 0, failed: 0 };
      for (const item of items) {
        if (item.status === "available") counts.available++;
        else if (["running", "pending"].includes(item.status)) counts.running++;
        else if (["error", "missing_item", "interrupted"].includes(item.status)) counts.failed++;
        else counts.needsAction++;
      }
      const status = record.phase === "starting" ? "starting" : counts.running ? "running"
        : counts.available === counts.total ? "completed" : record.phase === "interrupted" ? "interrupted"
        : counts.needsAction ? "needs_action" : "error";
      return { apiVersion: 1, pluginVersion: version, requestId: record.requestId, libraryID: record.libraryID,
        status, settled: !["starting", "running"].includes(status), submittedAt: record.submittedAt,
        finishedSubmittingAt: record.finishedSubmittingAt, summary: summary(record.summary), items, counts };
    }
    async function execute(record, items) {
      try {
        current();
        const result = await app.captureItems(items, { allowAssist: false, openPreferences: false, reuseExisting: true });
        const outcomes = new Map((result.itemResults || []).map(value => [value.itemKey, value]));
        record.items = record.items.map(item => {
          const value = outcomes.get(item.itemKey);
          return value && value.libraryID === record.libraryID && value.itemID === item.itemID && OUTCOMES.has(value.outcome)
            ? { ...item, taskID: value.taskID || null, outcome: value.outcome } : item;
        });
        record.summary = summary(result); record.finishedSubmittingAt = stamp();
        record.phase = result.cancelled || stopped || record.items.some(item => item.outcome === "pending") ? "interrupted" : "submitted";
        await save();
      } catch (_) {
        if (!unavailable) {
          try { recover(record); record.finishedSubmittingAt = stamp(); await save(); } catch (_) { unavailable = true; }
        }
      }
    }
    function capture(libraryID, input) {
      const operation = claimChain.catch(() => {}).then(async () => {
        current();
        if (!integer(libraryID) || libraryID !== Zotero.Libraries.userLibraryID) throw error("INVALID_REQUEST");
        const data = validate(input, true), previous = records.get(data.requestId);
        if (previous) {
          if (previous.libraryID !== libraryID || JSON.stringify(previous.itemKeys) !== JSON.stringify(data.itemKeys)) throw error("REQUEST_CONFLICT", 409);
          return view(previous);
        }
        const library = Zotero.Libraries.get(libraryID);
        if (!library?.editable || !library.filesEditable) throw error("ITEM_NOT_ELIGIBLE", 403);
        const items = [];
        for (const key of data.itemKeys) {
          const item = await itemFor(libraryID, key);
          if (!item) throw error("ITEM_NOT_FOUND", 404);
          items.push(item);
        }
        current();
        for (const [id, record] of records) if (record.phase !== "starting" && now() - Date.parse(record.submittedAt) > RETENTION_MS) records.delete(id);
        if (records.size >= MAX_REQUESTS) throw error("REQUEST_LIMIT_REACHED", 429);
        const record = { requestId: data.requestId, libraryID, itemKeys: data.itemKeys, submittedAt: stamp(), finishedSubmittingAt: null,
          phase: "starting", summary: null, items: items.map(item => ({ itemKey: item.key, itemID: item.id, taskID: null, outcome: "pending" })) };
        records.set(record.requestId, record);
        // Claim is durable before any task can be created or network work queued.
        await save(); current();
        const execution = Promise.resolve().then(() => execute(record, items));
        runs.add(execution); execution.finally(() => runs.delete(execution)).catch(() => {});
        return view(record);
      });
      claimChain = operation;
      return operation;
    }
    async function status(libraryID, input) {
      current(); const data = validate(input, false), record = records.get(data.requestId);
      if (!record || record.libraryID !== libraryID || libraryID !== Zotero.Libraries.userLibraryID) throw error("REQUEST_NOT_FOUND", 404);
      return view(record);
    }
    async function stop() {
      stopped = true;
      await claimChain.catch(() => {});
      await Promise.allSettled([...runs]);
      await writeChain.catch(() => {});
    }
    return { initialize, capture, status, stop };
  }
  root.FulltextAutomation = { create, MAX_ITEMS, MAX_REQUESTS };
  if (typeof module !== "undefined" && module.exports) module.exports = root.FulltextAutomation;
})(globalThis);
