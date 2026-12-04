"""Run one packaged-plugin smoke in a new, empty macOS Zotero profile.

The workflow obtains official Zotero 10.0.8 from download.zotero.org. Runner
labels follow actions/runner-images: macos-15 is arm64, macos-15-intel is x64.
This tests native startup, embedded settings, a generated PDF via PDFWorker,
and authenticated loopback automation using synthetic items and a test key.
It does not test website login, real downloads, TCC permissions or cold sessions.
No user credentials, ordinary profile or library, or external website are used
by the driver. --prepare-only validates the harness on other operating systems.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import zipfile

ADDON_ID = "fulltext-assistant@local.invalid"
DRIVER_ID = "zz-fulltext-mac-smoke@local.invalid"
ZOTERO_VERSION = "10.0.8"
PDF_TITLE = "Synthetic macOS compatibility smoke paper"
PDF_DOI = "10.99999/macos.smoke.fixture"


def write_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def synthetic_pdf() -> bytes:
    """A valid one-page Helvetica PDF, with no external fonts or PDF dependency."""
    stream = (f"BT /F1 18 Tf 50 740 Td ({PDF_TITLE}) Tj "
              f"0 -30 Td /F1 12 Tf (DOI: {PDF_DOI}) Tj ET\n").encode("ascii")
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
               b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"endstream"]
    data = bytearray(b"%PDF-1.4\n% Synthetic fixture only\n" + b"% padding\n" * 70)
    offsets = [0]
    for number, content in enumerate(objects, 1):
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode() + content + b"\nendobj\n")
    xref = len(data)
    data.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        data.extend(f"{offset:010d} 00000 n \n".encode())
    data.extend(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(data)


def prepare(xpi: Path, work: Path) -> dict:
    if work.exists():
        raise ValueError("A new, nonexistent work directory is required")
    with zipfile.ZipFile(xpi) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    if manifest.get("applications", {}).get("zotero", {}).get("id") != ADDON_ID:
        raise ValueError("Unexpected add-on identity")
    work.mkdir(parents=True)
    profile, data, downloads, driver = [work / name for name in ("profile", "data", "Downloads", "driver")]
    for directory in (profile, data, downloads, driver, profile / "extensions"):
        directory.mkdir()
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        api_port = reservation.getsockname()[1]
    api_key = secrets.token_hex(16)
    marker = {"kind": "fulltext-macos-native-smoke-v1", "work": str(work), "profile": str(profile),
              "data": str(data), "downloads": str(downloads), "version": manifest["version"],
              "xpiSHA256": hashlib.sha256(xpi.read_bytes()).hexdigest(), "zoteroVersion": ZOTERO_VERSION,
              "machine": platform.machine(), "system": platform.system(), "pdfTitle": PDF_TITLE, "pdfDOI": PDF_DOI,
              "localAPI": {"port": api_port, "key": api_key}}
    write_json(work / "marker.json", marker)
    # A synthetic persistent authorization belongs only to this newly created
    # test profile. Never inspect or copy the user's authorization registry.
    write_json(profile / "localAPIKeys.json", {"keys": [{"key": api_key,
               "appName": "Synthetic Fulltext API Smoke", "remember": True,
               "createdAt": "2026-01-01T00:00:00.000Z"}]})
    (work / "synthetic-paper.pdf").write_bytes(synthetic_pdf())
    prefs = {"extensions.zotero.dataDir": str(data), "extensions.zotero.useDataDir": True,
             "extensions.zotero.firstRun": False, "extensions.zotero.firstRun2": False,
             "extensions.zotero.sync.autoSync": False, "extensions.autoDisableScopes": 0,
             "extensions.enabledScopes": 15, "extensions.update.enabled": False,
             "app.update.auto": False, "app.update.enabled": False,
             "extensions.zotero.httpServer.enabled": True,
             "extensions.zotero.httpServer.localAPI.enabled": True,
             "extensions.zotero.httpServer.port": api_port,
             "fulltext.macSmoke.marker": str(work / "marker.json"),
             "extensions.fulltext-assistant.checkInReminder": False,
             "extensions.fulltext-assistant.sourceSettings": json.dumps({"enabled": {
                 name: False for name in ("publisher", "openAccess", "openalex", "pmc", "core", "semanticScholar", "custom")}}),
             "extensions.fulltext-assistant.downloadDirectories": json.dumps([str(downloads)])}
    (profile / "user.js").write_text("".join(f"user_pref({json.dumps(key)}, {json.dumps(value)});\n" for key, value in prefs.items()), encoding="utf-8")
    shutil.copyfile(xpi, profile / "extensions" / (ADDON_ID + ".xpi"))
    driver_manifest = {"manifest_version": 2, "name": "Isolated macOS native smoke driver", "version": "1.0.0",
                       "applications": {"zotero": {"id": DRIVER_ID,
                         "update_url": "https://fulltext-assistant.invalid/native-smoke-updates.json",
                         "strict_min_version": "10.0.7", "strict_max_version": "10.0.*"}}}
    write_json(driver / "manifest.json", driver_manifest)
    shutil.copyfile(Path(__file__).with_name("mac-native-driver.js"), driver / "bootstrap.js")
    shutil.copyfile(Path(__file__).with_name("local-api-native-checks.js"), driver / "local-api-native-checks.js")
    # A packaged driver uses the same startup discovery as the candidate. External
    # directory pointer files are not consistently discovered by fresh profiles.
    with zipfile.ZipFile(profile / "extensions" / (DRIVER_ID + ".xpi"), "w", compression=zipfile.ZIP_STORED) as archive:
        for name in ("manifest.json", "bootstrap.js", "local-api-native-checks.js"):
            archive.write(driver / name, name)
    return marker


def run_external_node(work: Path, environment: dict) -> int:
    """Run the real external client; its fixture and key stay outside artifacts."""
    report_path = work / "node-report.json"
    node = shutil.which("node")
    try:
        if not node:
            raise RuntimeError("Node executable unavailable")
        result = subprocess.run([node, str(Path(__file__).with_name("local-api-node-client.mjs")),
                                 str(work / "node-fixture.json")], env=environment,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=55)
        (work / "node-client.log").write_bytes(result.stdout)
        if report_path.is_file():
            return result.returncode
    except Exception:
        pass
    write_json(report_path, {"ok": False, "error": "EXTERNAL_NODE_EXECUTION_FAILED", "checks": []})
    return 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--xpi", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--zotero", type=Path)
    parser.add_argument("--timeout", type=int, default=240)
    parser.add_argument("--prepare-only", action="store_true")
    args = parser.parse_args()
    if not 60 <= args.timeout <= 600:
        parser.error("timeout must be 60–600 seconds")
    if not args.prepare_only and (sys.platform != "darwin" or not args.zotero or not args.zotero.is_file()):
        parser.error("Native execution requires macOS and an explicit Zotero executable")
    work = args.work.resolve()
    marker = prepare(args.xpi.resolve(), work)
    summary = {"version": marker["version"], "testedXPIsha256": marker["xpiSHA256"],
               "machine": platform.machine(), "system": platform.system(), "prepared": True,
               "nativeExecuted": False, "ok": False}
    if args.prepare_only:
        summary["prepareOnly"] = True
        write_json(work / "report.json", summary)
        print(json.dumps(summary))
        return 0
    process = None
    node_started = False
    started = time.monotonic()
    try:
        environment = os.environ.copy()
        environment.pop("MOZ_HEADLESS", None)
        temporary = work / "temp"
        temporary.mkdir()
        environment["TMPDIR"] = str(temporary) + os.sep
        with (work / "native.log").open("wb") as log:
            process = subprocess.Popen([str(args.zotero.resolve()), "-no-remote", "-profile", marker["profile"], "-purgecaches"],
                                       stdout=log, stderr=subprocess.STDOUT, env=environment, start_new_session=True)
            summary["nativeExecuted"] = True
            try:
                while process.poll() is None:
                    if not node_started and (work / "node-fixture.json").is_file():
                        node_started = True
                        summary["externalNodeExitCode"] = run_external_node(work, environment)
                    if time.monotonic() - started >= args.timeout:
                        raise subprocess.TimeoutExpired(process.args, args.timeout)
                    time.sleep(0.1)
            except subprocess.TimeoutExpired:
                summary["error"] = "NATIVE_PROCESS_TIMEOUT"
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=10)
        summary["processExitCode"] = process.returncode
        report_path = work / "driver-report.json"
        if report_path.is_file():
            result = json.loads(report_path.read_text(encoding="utf-8"))
            summary["driver"] = result
            node_path = work / "node-report.json"
            if node_path.is_file():
                summary["externalNode"] = json.loads(node_path.read_text(encoding="utf-8"))
            summary["ok"] = (not summary.get("error") and process.returncode == 0 and result.get("ok") is True
                             and result.get("testedXPIsha256") == marker["xpiSHA256"] and result.get("version") == marker["version"]
                             and summary.get("externalNodeExitCode") == 0 and summary.get("externalNode", {}).get("ok") is True)
        else:
            summary.setdefault("error", "NATIVE_DRIVER_REPORT_MISSING")
    except Exception:
        summary.setdefault("error", "NATIVE_LAUNCH_OR_REPORT_FAILED")
    finally:
        if process and process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=10)
        summary["elapsedSeconds"] = round(time.monotonic() - started, 2)
        write_json(work / "report.json", summary)
        print(json.dumps(summary))
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
