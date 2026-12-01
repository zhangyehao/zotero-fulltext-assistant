(function (root) {
  "use strict";
  function normalize(values, { home = "" } = {}) {
    const seen = new Set(), result = [];
    for (const value of values || []) {
      if (typeof value !== "string") continue;
      let trimmed = value.trim();
      // Expand only the current user's home. Never interpret shell variables,
      // ~other-user, file URLs, or escaped shell commands as filesystem paths.
      if (trimmed === "~" || trimmed.startsWith("~/")) {
        if (typeof home !== "string" || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(home)) continue;
        trimmed = trimmed === "~" ? home : home.replace(/[\\/]+$/, "") + trimmed.slice(1);
      }
      const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(trimmed);
      const path = /^(?:[a-z]:[\\/]|\/)$/i.test(trimmed) ? trimmed : trimmed.replace(windows ? /[\\/]+$/ : /\/+$/, "");
      if (!path || path.length > 4096 || /[\0\r\n]/.test(path) || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path)) continue;
      // macOS can use case-sensitive APFS; case-folding POSIX paths loses
      // distinct folders. Backslashes also remain literal in POSIX names.
      const key = windows ? path.replace(/\\/g, "/").toLowerCase() : path;
      if (!seen.has(key)) { seen.add(key); result.push(path); }
    }
    return result;
  }
  async function discover({ Services, IOUtils, PathUtils }) {
    const candidates = [];
    const special = key => { try { return Services.dirsvc.get(key, root.Ci?.nsIFile).path; } catch (_) { return ""; } };
    const downloads = special("DfltDwnld"), home = special("Home");
    if (downloads) candidates.push(downloads);
    else if (home) candidates.push(PathUtils.join(home, "Downloads"));
    const local = special("LocalAppData"), bases = [];
    if (Services.appinfo?.OS === "Darwin" && home) {
      const support = PathUtils.join(home, "Library", "Application Support");
      bases.push(PathUtils.join(support, "Microsoft Edge"), PathUtils.join(support, "Google", "Chrome"));
    } else if (local) {
      bases.push(PathUtils.join(local, "Microsoft", "Edge", "User Data"), PathUtils.join(local, "Google", "Chrome", "User Data"));
    }
    // Stable Chromium browser profiles only. Safari/Firefox still use the
    // system Downloads folder or a folder explicitly selected in settings.
    // Do not inspect their private plist, cookies, history, or login data.
    for (const base of bases) {
      let profiles;
      try { profiles = await IOUtils.getChildren(base); } catch (_) { continue; }
      for (const profile of profiles.filter(path => /^(?:Default|Profile \d+)$/.test(PathUtils.filename ? PathUtils.filename(path) : path.split(/[\\/]/).pop())).slice(0, 30)) {
        try {
          const file = PathUtils.join(profile, "Preferences"), info = await IOUtils.stat(file, { followSymlinks: false });
          if (info.type !== "regular" || info.size > 10 * 1024 * 1024) continue;
          // Read only the download-directory setting. No account, cookie,
          // history or credential data is copied, returned or persisted.
          const data = JSON.parse(await IOUtils.readUTF8(file));
          if (typeof data?.download?.default_directory === "string") candidates.push(data.download.default_directory);
        } catch (_) { /* Missing or changing profiles do not prevent setup. */ }
      }
    }
    const result = [];
    for (const path of normalize(candidates, { home })) {
      try { if ((await IOUtils.stat(path, { followSymlinks: false })).type === "directory") result.push(path); } catch (_) {}
    }
    return result;
  }
  root.FulltextDownloadFolders = { normalize, discover };
  if (typeof module !== "undefined" && module.exports) module.exports = root.FulltextDownloadFolders;
})(globalThis);
