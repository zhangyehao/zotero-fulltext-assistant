/* Isolated native smoke only. Never bundled in the production XPI. */
var smokeTimer, smokeRootURI;
function startup(data) { smokeRootURI = data.rootURI; smokeTimer = setTimeout(runSmoke, 1000); }
function shutdown() { clearTimeout(smokeTimer); }
function install() {}
function uninstall() {}

async function runSmoke() {
  const ID = "fulltext-assistant@local.invalid";
  const PANE = "fulltext-assistant-preferences";
  let marker, report, reportPath, isolated = false;
  const fail = code => Object.assign(new Error(code), { code });
  const save = async () => {
    if (reportPath) await IOUtils.writeUTF8(reportPath, JSON.stringify(report, null, 2), { tmpPath: reportPath + ".tmp" });
  };
  const check = (name, condition) => {
    report.checks.push({ name, ok: !!condition });
    if (!condition) throw fail(name.toUpperCase());
  };
  const waitFor = async (predicate, code, timeout = 45000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await predicate()) return;
      await Zotero.Promise.delay(100);
    }
    throw fail(code);
  };
  try {
    const markerPath = Services.prefs.getStringPref("fulltext.macSmoke.marker", "");
    if (!markerPath) throw fail("ISOLATION_MARKER_MISSING");
    marker = JSON.parse(await IOUtils.readUTF8(markerPath));
    const profile = Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path;
    if (profile !== marker.profile
        || markerPath !== PathUtils.join(marker.work, "marker.json")
        || marker.kind !== "fulltext-macos-native-smoke-v1"
        || !/^[a-f0-9]{64}$/.test(marker.xpiSHA256 || "")) throw fail("ISOLATION_MISMATCH");
    isolated = true;
    reportPath = PathUtils.join(marker.work, "driver-report.json");
    report = { version: marker.version, zoteroVersion: Zotero.version, os: Services.appinfo.OS,
      abi: Services.appinfo.XPCOMABI, testedXPIsha256: marker.xpiSHA256,
      startedAt: new Date().toISOString(), stage: "initialization", checks: [], ok: false,
      scope: { nativeZotero: true, syntheticPDF: true, initiallyEmptyIsolatedLibrary: true,
        syntheticLibraryItems: true, nativeLoopbackAPI: true, syntheticLocalAPIAuthorization: true,
        literatureWebsiteFlowsTested: false, websiteLoginTested: false, nativeFilePickerTested: false,
        macOSFolderPermissionsTested: false, sessionAcrossRestartTested: false } };
    await save();
    const expectedOS = marker.system === "Windows" ? "WINNT" : "Darwin";
    check(expectedOS === "Darwin" ? "native_macos" : "native_windows", Services.appinfo.OS === expectedOS);
    check("pinned_zotero_version", Zotero.version === marker.zoteroVersion);
    check("native_architecture", marker.machine === "arm64"
      ? /^(?:aarch64|arm64)-/.test(Services.appinfo.XPCOMABI)
      : ["x86_64", "AMD64"].includes(marker.machine) && /^x86_64-/.test(Services.appinfo.XPCOMABI));
    await Promise.race([Zotero.initializationPromise,
      Zotero.Promise.delay(45000).then(() => { throw fail("ZOTERO_INITIALIZATION_TIMEOUT"); })]);
    check("isolated_data_directory", Zotero.DataDirectory.dir === marker.data);
    report.stage = "plugin_start"; await save();
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    await waitFor(async () => {
      const addon = await AddonManager.getAddonByID(ID);
      return addon?.isActive && Zotero.FulltextAssistant
        && Zotero.PreferencePanes.pluginPanes.some(pane => pane.pluginID === ID && pane.id === PANE);
    }, "PACKAGED_PLUGIN_START_TIMEOUT");
    const addon = await AddonManager.getAddonByID(ID);
    check("packaged_addon_active", addon.isActive && addon.version === marker.version
      && addon.getResourceURI("manifest.json").scheme === "jar");
    const installed = await IOUtils.read(PathUtils.join(profile, "extensions", ID + ".xpi"));
    const hash = Components.classes["@mozilla.org/security/hash;1"].createInstance(Components.interfaces.nsICryptoHash);
    hash.init(hash.SHA256); hash.update(installed, installed.length);
    const actualHash = Array.from(hash.finish(false), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    check("exact_candidate_bytes", actualHash === marker.xpiSHA256);
    const app = Zotero.FulltextAssistant;
    check("single_preference_registration", Zotero.PreferencePanes.pluginPanes.filter(pane => pane.pluginID === ID).length === 1);
    check("empty_task_queue", app.getSnapshot().tasks.length === 0 && app.getSnapshot().messages.length === 0);
    check("signed_out_account", app.getSnapshot().session.status === "signed_out");
    check("local_download_folder", app.getSnapshot().settings.downloadDirectories.length === 1
      && app.getSnapshot().settings.downloadDirectories[0] === marker.downloads);
    report.stage = "preferences"; await save();
    await app.openPreferences();
    let pref;
    await waitFor(() => {
      for (const win of Services.wm.getEnumerator("zotero:pref")) {
        if (win.document.getElementById("fta-preferences")?.dataset.fulltextMounted === "true") { pref = win; return true; }
      }
      return false;
    }, "PREFERENCES_MOUNT_TIMEOUT");
    check("embedded_preferences_mounted", pref.document.querySelectorAll("#fta-preferences").length === 1);
    for (const page of ["tasks", "settings", "account", "messages"]) {
      const tab = pref.document.getElementById("fta-pref-tab-" + page);
      const panel = pref.document.getElementById("fta-pref-panel-" + page);
      check("preferences_tab_" + page, !!tab && !!panel);
      tab.click();
      check("preferences_tab_select_" + page, tab.getAttribute("aria-selected") === "true" && !panel.hidden);
    }
    report.stage = "native_pdf_worker"; await save();
    const pdfPath = PathUtils.join(marker.work, "synthetic-paper.pdf");
    const bytes = await IOUtils.read(pdfPath), buf = new Uint8Array(bytes).buffer;
    const extracted = await Zotero.PDFWorker._enqueue(
      () => Zotero.PDFWorker._query("pdf.getFulltext", { buf, maxPages: 1 }, [buf]), false);
    const text = typeof extracted === "string" ? extracted : extracted?.text;
    check("native_pdf_worker_text", typeof text === "string" && text.includes(marker.pdfTitle) && text.includes(marker.pdfDOI));
    report.stage = "installed_pdf_identity"; await save();
    const scope = { Zotero, IOUtils, Components, ChromeUtils, Uint8Array, ArrayBuffer, WeakMap, WeakRef };
    scope.globalThis = scope;
    Services.scriptloader.loadSubScriptWithOptions(addon.getResourceURI("src/pdf-identity.js").spec, { target: scope, ignoreCache: true });
    const identity = await scope.FulltextPDFIdentity.create({ Zotero, IOUtils }).inspect(pdfPath, { doi: marker.pdfDOI, title: marker.pdfTitle });
    check("installed_pdf_identity_match", identity.status === "match");
    check("no_tasks_created", app.getSnapshot().tasks.length === 0 && app.getSnapshot().messages.length === 0);
    pref.close();
    report.stage = "native_local_api"; await save();
    Services.scriptloader.loadSubScript(smokeRootURI + "local-api-native-checks.js", globalThis);
    await FulltextLocalAPINativeChecks.run({ Zotero, Services, IOUtils, PathUtils, marker, app, addon, check, waitFor });
    report.stage = "complete"; report.ok = true;
  } catch (error) {
    if (report) {
      report.error = /^[A-Z][A-Z0-9_]{1,100}$/.test(error?.code || "") ? error.code : "NATIVE_SMOKE_FAILED";
      report.errorType = /^[A-Za-z][A-Za-z0-9]{1,60}$/.test(error?.name || "") ? error.name : "Error";
    }
  } finally {
    if (report) report.finishedAt = new Date().toISOString();
    try { await save(); } finally {
      // The launcher verifies this exact child exits; a timeout is a failed test.
      if (isolated) Services.startup.quit(Components.interfaces.nsIAppStartup.eAttemptQuit);
    }
  }
}
