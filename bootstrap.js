var { classes: Cc, interfaces: Ci } = Components;
var chromeHandle;
var fulltextApp;
var fulltextAutomation;
var fulltextLocalAPI;

async function startup(data) {
  const aom = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup);
  chromeHandle = aom.registerChrome(Services.io.newURI(data.rootURI + "manifest.json"), [
    ["content", "fulltext-assistant", "./"]
  ]);
  for (const file of ["src/i18n-backend-data.js", "src/i18n.js", "src/cnki.js", "src/cnki-references.js", "src/task-model.js", "src/access-history.js", "src/credentials.js", "src/session.js", "src/ablesci.js", "src/publisher-session.js", "src/source-usage.js", "src/fulltext-sources.js", "src/update.js", "src/publisher.js", "src/publisher-window.js", "src/cnki-controller.js", "src/pdf-identity.js", "src/download-folders.js", "src/download-watch.js", "src/app.js"]) {
    Services.scriptloader.loadSubScript(data.rootURI + file, globalThis);
  }
  try {
    for (const file of ["src/automation.js", "src/local-api.js"]) {
      Services.scriptloader.loadSubScript(data.rootURI + file, globalThis);
    }
    fulltextApp = FulltextApp.create({ Zotero, Services, IOUtils, PathUtils, rootURI: data.rootURI, pluginID: data.id, version: data.version });
    Zotero.FulltextAssistant = fulltextApp;
    await fulltextApp.start();
    fulltextAutomation = FulltextAutomation.create({ Zotero, IOUtils, PathUtils, app: fulltextApp, version: data.version });
    const automationStatus = await fulltextAutomation.initialize();
    fulltextLocalAPI = FulltextLocalAPI.create({ Zotero, Services, automation: fulltextAutomation, version: data.version });
    fulltextLocalAPI.start();
    if (!automationStatus.available) Zotero.logError(new Error("Fulltext Assistant local automation unavailable; saved request records preserved."));
  } catch (error) {
    await shutdown();
    throw error;
  }
}

async function shutdown() {
  fulltextLocalAPI?.stop();
  const automationStopping = fulltextAutomation?.stop();
  try { if (fulltextApp) await fulltextApp.stop(); }
  finally {
    try { await automationStopping; }
    finally {
      if (Zotero.FulltextAssistant === fulltextApp) delete Zotero.FulltextAssistant;
      fulltextApp = null;
      fulltextAutomation = null;
      fulltextLocalAPI = null;
      if (chromeHandle) chromeHandle.destruct();
      chromeHandle = null;
    }
  }
}

function install() {}
function uninstall() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}
