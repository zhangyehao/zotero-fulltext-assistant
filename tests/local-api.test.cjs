const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { create } = require('../src/local-api.js');

const prefix = '/api/users/:userID/fulltext-assistant/v1/';
function setup({ supported = true, currentUserID = 1234 } = {}) {
  const calls = [], nativeCalls = [], state = { enabled: true, beforeRun: null };
  // This fixture verifies delegation to the native base, not the native key
  // implementation. Packaged Zotero smoke tests exercise real authorization.
  class NativeRoot {
    supportedMethods = ['GET'];
    makeResponse(status, headers, body) {
      if (typeof headers === 'string') headers = { 'Content-Type': headers };
      return [status, { ...headers, 'Zotero-API-Version': '3', 'Zotero-Server-ID': 'test-server' }, body];
    }
    _validateServerID() {}
    _authenticateWriteRequest() {}
    async init(requestData) {
      nativeCalls.push(requestData);
      const headers = requestData.headers = new Headers(requestData.headers);
      if (!state.enabled) return this.makeResponse(403, 'text/plain', 'Local API is not enabled');
      if (!headers.get('Zotero-Server-ID')) return this.makeResponse(428, 'text/plain', 'Server ID required');
      if (headers.get('Zotero-Server-ID') !== 'test-server') return this.makeResponse(412, 'text/plain', 'Server ID mismatch');
      if (headers.get('Zotero-API-Key') !== 'fixture-key') return this.makeResponse(401, 'text/plain', 'Unauthorized');
      requestData.libraryID = 1;
      if (state.beforeRun) await state.beforeRun();
      const result = await this.run(requestData);
      return this.makeResponse(...result);
    }
  }
  const Zotero = {
    Server: { Endpoints: {}, LocalAPI: supported ? { Root: NativeRoot } : {} },
    Libraries: { userLibraryID: 1 }, Users: { getCurrentUserID: () => currentUserID },
  };
  const automation = {
    async capture(libraryID, data) { calls.push(['capture', libraryID, data]); return { requestId: data.requestId, accepted: true }; },
    async status(libraryID, data) { calls.push(['status', libraryID, data]); return { requestId: data.requestId, tasks: [] }; },
  };
  const api = create({ Zotero, Services: {}, automation, version: '1.3.0' });
  const request = (overrides = {}) => ({
    method: 'POST', pathname: '/api/users/0/fulltext-assistant/v1/capture',
    pathParams: { userID: '0' }, searchParams: new URLSearchParams(),
    headers: { Host: '127.0.0.1:23119', 'Content-Type': 'application/json', 'User-Agent': 'node',
      'Zotero-API-Key': 'fixture-key', 'Zotero-Server-ID': 'test-server' },
    data: { requestId: 'fixture-request', itemKeys: ['ABCDEFGH'] }, ...overrides,
  });
  const invoke = (operation, overrides) => new Zotero.Server.Endpoints[prefix + operation]().init(request(overrides));
  return { api, Zotero, automation, calls, nativeCalls, request, invoke, state, NativeRoot };
}
const body = response => JSON.parse(response[2]);
const error = response => body(response).error.code;

test('registers two native subclasses without starting the server or changing preferences', () => {
  const e = setup();
  assert.deepEqual(e.api.start(), { supported: true, registered: true });
  assert.deepEqual(Object.keys(e.Zotero.Server.Endpoints), [prefix + 'capture', prefix + 'status']);
  for (const Endpoint of Object.values(e.Zotero.Server.Endpoints)) {
    const instance = new Endpoint();
    assert.ok(instance instanceof e.NativeRoot);
    assert.deepEqual(instance.supportedMethods, ['POST']);
    assert.deepEqual(instance.supportedDataTypes, ['application/json']);
    assert.equal(instance.allowRequestsFromUnsafeWebContent, false);
    assert.equal(instance.init.length, 1);
  }
  const registered = { ...e.Zotero.Server.Endpoints };
  e.api.start();
  assert.deepEqual(e.Zotero.Server.Endpoints, registered);
  assert.equal(e.calls.length, 0);
  assert.equal(e.nativeCalls.length, 0);
});

test('capture and status both delegate to native auth and use its injected library', async () => {
  const e = setup(); e.api.start();
  const capture = await e.invoke('capture');
  const status = await e.invoke('status');
  assert.equal(capture[0], 202); assert.equal(status[0], 200);
  assert.equal(body(capture).accepted, true); assert.deepEqual(body(status).tasks, []);
  assert.deepEqual(e.calls.map(call => call.slice(0, 2)), [['capture', 1], ['status', 1]]);
  assert.equal(e.nativeCalls.length, 2);
  for (const result of [capture, status]) {
    assert.equal(result[1]['Zotero-Server-ID'], 'test-server');
    assert.equal(result[1]['Cache-Control'], 'no-store');
    assert.equal(result[1]['Fulltext-Assistant-API-Version'], '1');
    assert.equal(result[1]['Fulltext-Assistant-Version'], '1.3.0');
    assert.equal(result[1]['Access-Control-Allow-Origin'], undefined);
  }
});

test('native disabled, missing authorization and mismatched instance responses are preserved', async () => {
  const e = setup(); e.api.start();
  for (const operation of ['capture', 'status']) {
    for (const [field, value, expected] of [['Zotero-API-Key', '', 401], ['Zotero-API-Key', 'wrong', 401],
      ['Zotero-Server-ID', '', 428], ['Zotero-Server-ID', 'another-server', 412]]) {
      const headers = { ...e.request().headers, [field]: value };
      assert.equal((await e.invoke(operation, { headers }))[0], expected);
    }
    e.state.enabled = false;
    assert.equal((await e.invoke(operation))[0], 403);
    e.state.enabled = true;
  }
  assert.equal(e.calls.length, 0);
});

test('accepts exact current-user IDs and rejects parseInt aliases before native authorization', async () => {
  const e = setup(); e.api.start();
  for (const userID of ['0', '1234']) assert.equal((await e.invoke('capture', { pathParams: { userID } }))[0], 202);
  const count = e.nativeCalls.length;
  for (const userID of ['0abc', '1234abc', '00', '+0', '-1', '1235', '', undefined, 0]) {
    const result = await e.invoke('capture', { pathParams: { userID } });
    assert.equal(result[0], 400); assert.equal(error(result), 'INVALID_USER_ID');
  }
  assert.equal(e.nativeCalls.length, count);
});

test('user ID zero is available without a synced Zotero account', async () => {
  const e = setup({ currentUserID: null }); e.api.start();
  assert.equal((await e.invoke('capture'))[0], 202);
});

test('normalizes native object headers and standard Headers without trusting browser bypass headers', async () => {
  const e = setup(); e.api.start();
  const headers = new Headers(e.request().headers);
  assert.equal((await e.invoke('capture', { headers }))[0], 202);
  const mixed = { ...e.request().headers, HOST: 'localhost:23119' }; delete mixed.Host;
  assert.equal((await e.invoke('capture', { headers: mixed }))[0], 202);
  for (const extra of [{ Origin: 'https://example.test' }, { ORIGIN: 'null' }, { Origin: '' },
    { 'Sec-Fetch-Site': 'none' }, { 'Sec-Fetch-Mode': 'navigate' }, { 'User-Agent': 'Mozilla/5.0' },
    { Origin: 'https://example.test', 'X-Zotero-Connector-API-Version': '3', 'Zotero-Allowed-Request': 'true' }]) {
    const result = await e.invoke('capture', { headers: { ...e.request().headers, ...extra } });
    assert.equal(result[0], 403); assert.equal(error(result), 'BROWSER_REQUEST_REJECTED');
  }
  assert.equal(e.nativeCalls.length, 2);
});

test('Node fetch mode cors alone is accepted without weakening browser or native authorization checks', async () => {
  const e = setup(); e.api.start();
  const nodeHeaders = { ...e.request().headers, 'sec-fetch-mode': 'cors' };
  for (const operation of ['capture', 'status']) {
    assert.equal((await e.invoke(operation, { headers: nodeHeaders }))[0], operation === 'capture' ? 202 : 200);
    assert.equal((await e.invoke(operation, { headers: { ...nodeHeaders, 'Zotero-API-Key': '' } }))[0], 401);
    for (const extra of [{ Origin: 'https://example.test' }, { Origin: 'null' }, { 'User-Agent': 'Mozilla/5.0' },
      { 'Sec-Fetch-Site': 'none' }, { 'Sec-Fetch-Dest': 'empty' }, { 'Sec-Fetch-User': '?1' },
      { 'Sec-Fetch-Unknown': 'cors' }, { 'sec-fetch-mode': 'no-cors' }, { 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-mode': '' }, { 'sec-fetch-mode': 'same-origin' }]) {
      const response = await e.invoke(operation, { headers: { ...nodeHeaders, ...extra } });
      assert.equal(response[0], 403); assert.equal(error(response), 'BROWSER_REQUEST_REJECTED');
    }
  }
  assert.equal(e.calls.length, 2);
});

test('actual unmodified Node fetch headers remain usable by the local endpoint', async () => {
  const e = setup(); e.api.start();
  let observed;
  const server = http.createServer((request, response) => {
    observed = { ...request.headers };
    response.writeHead(200, { Connection: 'close', 'Content-Type': 'application/json' });
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const headers = { ...e.request().headers }; delete headers.Host; delete headers['User-Agent'];
    const request = await fetch(`http://127.0.0.1:${server.address().port}/fixture`, {
      method: 'POST', headers, body: JSON.stringify(e.request().data)
    });
    await request.text();
    assert.equal(observed['sec-fetch-mode'], 'cors');
    assert.equal(observed.origin, undefined);
    assert.equal((await e.invoke('capture', { headers: observed }))[0], 202);
    assert.equal((await e.invoke('status', { headers: observed }))[0], 200);
    assert.equal(e.calls.length, 2);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('restricts Host to native loopback names and never accepts URL credentials', async () => {
  const e = setup(); e.api.start();
  for (const Host of ['localhost', 'LOCALHOST:23119', '127.0.0.1:23119', '[::1]:23119']) {
    assert.equal((await e.invoke('capture', { headers: { ...e.request().headers, Host } }))[0], 202);
  }
  const count = e.nativeCalls.length;
  for (const Host of ['localhost.example.test', '192.168.1.2:23119', 'https://localhost:23119', 'localhost,example.test', '', undefined]) {
    const result = await e.invoke('capture', { headers: { ...e.request().headers, Host } });
    assert.equal(error(result), 'INVALID_HOST'); assert.equal(result[0], 400);
  }
  for (const searchParams of [new URLSearchParams('key=secret'), new URLSearchParams('Key=')]) {
    const result = await e.invoke('capture', { searchParams });
    assert.equal(result[0], 400); assert.equal(error(result), 'CREDENTIALS_IN_URL');
  }
  assert.equal(e.nativeCalls.length, count);
});

test('requires POST and JSON media type while passing body validation to automation', async () => {
  const e = setup(); e.api.start();
  assert.equal((await e.invoke('capture', { method: 'GET' }))[0], 405);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp', '', undefined]) {
    const result = await e.invoke('capture', { headers: { ...e.request().headers, 'Content-Type': type } });
    assert.equal(result[0], 415); assert.equal(error(result), 'INVALID_CONTENT_TYPE');
  }
  const data = { requestId: 'same', itemKeys: ['12345678'], allowAssist: false };
  assert.equal((await e.invoke('capture', { data, headers: { ...e.request().headers, 'Content-Type': 'application/json; charset=utf-8' } }))[0], 202);
  assert.equal(e.calls[0][2], data);
  assert.equal(e.nativeCalls.length, 1);
});

test('only exposes allowlisted errors and never private exception messages or unknown codes', async () => {
  const e = setup(); e.api.start();
  e.automation.capture = async () => { throw Object.assign(new Error('C:\\private\\token.json'), { code: 'REQUEST_CONFLICT', status: 409 }); };
  let result = await e.invoke('capture');
  assert.equal(result[0], 409); assert.deepEqual(body(result), { error: { code: 'REQUEST_CONFLICT' } });
  for (const failure of [new Error('https://private.test/?token=secret'),
    Object.assign(new Error('private'), { code: 'SECRET_TOKEN_VALUE', status: 400 }),
    Object.assign(new Error('private'), { code: 'REQUEST_CONFLICT', status: 200 })]) {
    e.automation.capture = async () => { throw failure; };
    result = await e.invoke('capture');
    assert.equal(result[0], 500); assert.deepEqual(body(result), { error: { code: 'INTERNAL_ERROR' } });
  }
});

test('missing native authentication support does not register unsafe endpoints', () => {
  const e = setup({ supported: false });
  assert.deepEqual(e.api.start(), { supported: false, registered: false, reason: 'native_local_api_unavailable' });
  e.Zotero.Server.LocalAPI.Root = class { init() {} makeResponse() {} };
  assert.equal(e.api.start().supported, false);
  assert.deepEqual(e.Zotero.Server.Endpoints, {});
  e.api.stop(); e.api.stop();
});

test('route collision does not overwrite either existing route or partially register', () => {
  const e = setup(), Existing = class {};
  e.Zotero.Server.Endpoints[prefix + 'status'] = Existing;
  assert.deepEqual(e.api.start(), { supported: true, registered: false, reason: 'endpoint_conflict' });
  assert.deepEqual(e.Zotero.Server.Endpoints, { [prefix + 'status']: Existing });
  e.api.stop();
  assert.equal(e.Zotero.Server.Endpoints[prefix + 'status'], Existing);
});

test('stop removes only owned registrations and invalidates handlers across restart', async () => {
  const e = setup(); e.api.start();
  const Old = e.Zotero.Server.Endpoints[prefix + 'capture'];
  const Foreign = class {};
  e.Zotero.Server.Endpoints[prefix + 'status'] = Foreign;
  e.api.stop();
  assert.equal(e.Zotero.Server.Endpoints[prefix + 'capture'], undefined);
  assert.equal(e.Zotero.Server.Endpoints[prefix + 'status'], Foreign);
  assert.equal(error(await new Old().init(e.request())), 'ENDPOINT_STOPPED');
  delete e.Zotero.Server.Endpoints[prefix + 'status'];
  e.api.start();
  assert.equal(error(await new Old().init(e.request())), 'ENDPOINT_STOPPED');
  assert.equal((await e.invoke('capture'))[0], 202);
});

test('a request awaiting native authorization cannot start acquisition after stop', async () => {
  const e = setup(); e.api.start();
  let release;
  e.state.beforeRun = () => new Promise(resolve => { release = resolve; });
  const pending = e.invoke('capture');
  assert.equal(typeof release, 'function');
  e.api.stop(); release();
  const result = await pending;
  assert.equal(result[0], 503); assert.equal(error(result), 'ENDPOINT_STOPPED');
  assert.equal(e.calls.length, 0);
});

test('unexpected native errors and non-object automation results have bounded responses', async () => {
  const e = setup(); e.api.start();
  e.state.beforeRun = () => { throw new Error('/private/authorization/file'); };
  assert.equal(error(await e.invoke('capture')), 'INTERNAL_ERROR');
  e.state.beforeRun = null;
  for (const value of [undefined, null, [], 'sensitive']) {
    e.automation.capture = async () => value;
    assert.equal(error(await e.invoke('capture')), 'INTERNAL_ERROR');
  }
});
