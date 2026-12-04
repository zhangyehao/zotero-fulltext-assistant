// Isolated synthetic fixture only. Deliberately uses Node fetch's default headers.
import { readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const fixturePath = resolve(process.argv[2] || '');
const reportPath = join(dirname(fixturePath), 'node-report.json');
const report = { transport: 'external Node.js built-in fetch; default headers', nodeVersion: process.version,
  startedAt: new Date().toISOString(), checks: [], ok: false };
const check = (name, ok) => {
  report.checks.push({ name, ok: !!ok });
  if (!ok) throw Object.assign(new Error(name), { code: 'EXTERNAL_NODE_CHECK_FAILED' });
};
try {
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
  if (fixture.kind !== 'fulltext-isolated-node-fetch-v1'
      || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(fixture.origin || '')
      || !/^[a-f0-9]{32}$/.test(fixture.key || '')
      || !/^[a-f0-9]{64}$/.test(fixture.xpiSHA256 || '')
      || !Array.isArray(fixture.itemKeys) || fixture.itemKeys.length !== 2
      || fixture.itemKeys.some(key => !/^[A-Z0-9]{8}$/.test(key))) {
    throw Object.assign(new Error('Invalid synthetic fixture'), { code: 'EXTERNAL_NODE_FIXTURE_INVALID' });
  }
  report.version = fixture.version;
  report.testedXPIsha256 = fixture.xpiSHA256;
  const root = await fetch(fixture.origin + '/api/', { signal: AbortSignal.timeout(15000) });
  await root.text();
  check('external_node_server_identity', root.status === 200 && root.headers.get('Zotero-Server-ID') === fixture.serverID);
  const post = async (operation, body, overrides = {}) => {
    const headers = { 'Content-Type': 'application/json', 'Zotero-API-Key': fixture.key,
      'Zotero-Server-ID': fixture.serverID, ...overrides };
    for (const [key, value] of Object.entries(headers)) if (value === null) delete headers[key];
    const response = await fetch(fixture.origin + '/api/users/0/fulltext-assistant/v1/' + operation, {
      method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
    });
    const text = await response.text();
    let value = null;
    try { value = JSON.parse(text); } catch {}
    return { status: response.status, body: value };
  };
  const selected = { requestId: fixture.requestId, itemKeys: fixture.itemKeys };
  const absent = await post('status', { requestId: fixture.requestId });
  check('external_node_default_fetch_reaches_authenticated_status', absent.status === 404 && absent.body?.error?.code === 'REQUEST_NOT_FOUND');
  check('external_node_missing_key_rejected', (await post('capture', selected, { 'Zotero-API-Key': null })).status === 401);
  check('external_node_missing_server_id_rejected', (await post('capture', selected, { 'Zotero-Server-ID': null })).status === 428);
  check('external_node_wrong_server_id_rejected', (await post('capture', selected, { 'Zotero-Server-ID': 'another-fixture' })).status === 412);
  const browser = await post('capture', selected, { Origin: 'https://example.invalid', 'Zotero-Allowed-Request': '1' });
  check('external_node_origin_rejected', browser.status === 403 && browser.body?.error?.code === 'BROWSER_REQUEST_REJECTED');
  const accepted = await post('capture', selected);
  check('external_node_default_fetch_capture_accepted', accepted.status === 202 && accepted.body?.pluginVersion === fixture.version);
  let current, statusesAuthorized = true;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const response = await post('status', { requestId: fixture.requestId });
    if (response.status !== 200) { statusesAuthorized = false; break; }
    current = response.body;
    if (current?.settled) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  check('external_node_authenticated_status', statusesAuthorized && !!current);
  check('external_node_status_settled', current?.settled === true);
  check('external_node_exact_items', current.items.length === 2
    && new Set(current.items.map(item => item.itemKey)).size === 2
    && fixture.itemKeys.every(key => current.items.some(item => item.itemKey === key)));
  check('external_node_existing_pdf_skipped', current.summary?.skippedExistingPDF === 1
    && current.items.find(item => item.itemKey === fixture.itemKeys[0])?.status === 'available');
  check('external_node_missing_pdf_queued', current.summary?.queued === 1
    && current.items.find(item => item.itemKey === fixture.itemKeys[1])?.state === 'not_found');
  const previousTasks = current.items.map(item => item.taskID);
  const replay = await post('capture', selected);
  check('external_node_idempotent_replay', replay.status === 202
    && replay.body?.submittedAt === current.submittedAt
    && JSON.stringify(replay.body.items.map(item => item.taskID)) === JSON.stringify(previousTasks));
  const serialized = JSON.stringify(current);
  check('external_node_response_no_key_or_session', !serialized.includes(fixture.key)
    && !serialized.includes('"session"') && !serialized.includes('"messages"'));
  report.ok = true;
} catch (error) {
  report.error = ['EXTERNAL_NODE_CHECK_FAILED', 'EXTERNAL_NODE_FIXTURE_INVALID'].includes(error?.code)
    ? error.code : 'EXTERNAL_NODE_REQUEST_FAILED';
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(reportPath + '.tmp', JSON.stringify(report, null, 2) + '\n', 'utf8');
  await rename(reportPath + '.tmp', reportPath);
  console.log(JSON.stringify({ ok: report.ok, checksPassed: report.checks.filter(check => check.ok).length,
    checksTotal: report.checks.length, error: report.error || null, nodeVersion: report.nodeVersion }));
  process.exitCode = report.ok ? 0 : 1;
}
