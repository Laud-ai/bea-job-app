import test from "node:test";
import assert from "node:assert/strict";
import { createStore, createLocalStorageAdapter, AUTH_KEY, DATA_KEY } from "../data.js";
import { createConnection, createSyncRunner, DEFAULT_REPO, REPO_KEY, TOKEN_KEY } from "../connection.js";
import { createGitHubAdapter, encodeUtf8Base64, decodeUtf8Base64 } from "../sync.js";


function memory() {
  const map = new Map();
  return {
    getItem: (k) => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => JSON.stringify([...map]),
  };
}

const token = "github_pat_" + "t".repeat(30);

function mockAPI() {
  const files = new Map([
    ["sync/jobs.json", { version: 1, jobs: [{ id: "job-1", role: "Função fictícia", company: "Empresa fictícia" }] }],
    ["sync/replies.json", { version: 1, replies: [], question: null }],
    ...["jobs", "choices", "applications", "notes", "questions"].map((n) => ["sync/user-" + n + ".json", { version: 1, items: [] }]),
  ]);
  const api = { files, calls: [], private: true, missingVisibility: false, writes: 0 };
  api.fetch = async (url, options = {}) => {
    api.calls.push({ url, method: options.method || "GET" });
    const base = "https://api.github.com/repos/" + DEFAULT_REPO;
    if (url === base) return Response.json(api.missingVisibility ? {} : { private: api.private });
    assert.ok(url.startsWith(base + "/contents/"));
    const path = url.slice((base + "/contents/").length);
    if (options.method === "PUT") {
      const body = JSON.parse(options.body);
      assert.equal(body.sha, "sha-" + path);
      files.set(path, JSON.parse(decodeUtf8Base64(body.content)));
      api.writes++;
      return Response.json({});
    }
    if (!files.has(path)) return new Response("", { status: 404 });
    return Response.json({ sha: "sha-" + path, encoding: "base64", content: encodeUtf8Base64(JSON.stringify(files.get(path))) });
  };
  return api;
}

async function setup() {
  const local = memory();
  const session = memory();
  const api = mockAPI();
  const connection = createConnection({ local: () => local, session: () => session, fetchImpl: api.fetch });
  let runner;
  let changes = 0;
  const store = createStore({
    local: createLocalStorageAdapter(local),
    remote: connection.adapter,
    getSecrets: connection.secrets,
    onChange: () => { changes++; setTimeout(() => runner.trigger(), 0); },
  });
  let online = true;
  runner = createSyncRunner({ store, connection, isOnline: () => online });
  await store.load();
  return { local, session, api, connection, store, runner, setOnline: (v) => { online = v; }, changes: () => changes };
}

test("token persists across reload in its own key and never appears in backups or sync", async () => {
  const t = await setup();
  assert.equal(t.connection.repo(), "Laud-ai/bea-job-data");
  await t.runner.trigger();
  assert.equal(t.api.calls.length, 0);
  // Save the token without triggering a sync first.
  t.setOnline(false);
  await t.store.add("notes", { text: "Nota anterior" });
  await new Promise((r) => setTimeout(r, 5));
  t.connection.connect(DEFAULT_REPO, token);
  assert.equal(TOKEN_KEY, "job_search_token_v1");
  assert.notEqual(TOKEN_KEY, DATA_KEY);
  assert.equal(JSON.parse(t.local.getItem(TOKEN_KEY)).token, token);
  assert.equal(t.local.getItem(REPO_KEY), DEFAULT_REPO);
  t.setOnline(true);
  await t.runner.trigger();
  assert.equal(t.runner.status.state, "done");
  await t.store.add("notes", { text: "Nota com " + token });
  await new Promise((r) => setTimeout(r, 5));
  await t.runner.trigger();

  const reloaded = createConnection({ local: () => t.local, session: () => memory(), fetchImpl: t.api.fetch });
  assert.equal(reloaded.connected(), true);
  assert.deepEqual(reloaded.secrets(), [token]);
  const restored = createStore({ local: createLocalStorageAdapter(t.local), remote: reloaded.adapter, getSecrets: reloaded.secrets });
  await restored.load();

  for (const text of [
    t.local.getItem(DATA_KEY),
    t.store.exportJSON(),
    restored.exportJSON(),
    JSON.stringify([...t.api.files]),
  ]) assert.equal(text.includes(token), false);
  assert.ok(t.api.writes > 0);

  await restored.importJSON(JSON.stringify({ ...JSON.parse(restored.exportJSON()), token }));
  assert.equal(t.local.getItem(DATA_KEY).includes(token), false);
  assert.equal(restored.exportJSON().includes(token), false);
  assert.deepEqual(reloaded.secrets(), [token]);
});

test("migrates a token from previous sessionStorage and clears the old entry", async () => {
  const local = memory();
  const session = memory();
  session.setItem(AUTH_KEY, JSON.stringify({ repo: DEFAULT_REPO, token }));
  const api = mockAPI();
  const connection = createConnection({ local: () => local, session: () => session, fetchImpl: api.fetch });
  assert.equal(connection.connected(), true);
  assert.deepEqual(JSON.parse(local.getItem(TOKEN_KEY)), { repo: DEFAULT_REPO, token });
  assert.equal(local.getItem(REPO_KEY), DEFAULT_REPO);
  assert.equal(session.getItem(AUTH_KEY), null);
  assert.equal(local.getItem(DATA_KEY), null);
});

test("Remover token clears the saved token and stops syncing", async () => {
  const t = await setup();
  t.connection.connect(DEFAULT_REPO, token);
  await t.store.add("notes", { text: "Manter esta nota" });
  t.connection.disconnect();
  t.runner.stop();
  assert.equal(t.local.getItem(TOKEN_KEY), null);
  assert.equal(t.connection.connected(), false);
  await new Promise((r) => setTimeout(r, 10));
  await t.runner.trigger();
  assert.deepEqual(await t.store.sync(), { skipped: true });
  assert.equal(t.api.calls.length, 0);
  assert.equal(t.store.list("notes")[0].text, "Manter esta nota");
  const reloaded = createConnection({ local: () => t.local, session: () => t.session, fetchImpl: t.api.fetch });
  assert.equal(reloaded.connected(), false);
  assert.equal(reloaded.repo(), DEFAULT_REPO);
});

test("classic tokens and tokens placed in the repository field are refused", async () => {
  const t = await setup();
  const classic = "ghp_" + "c".repeat(36);
  for (const bad of [classic, "gho_" + "c".repeat(36), "github_pat_", ""]) {
    assert.throws(() => t.connection.connect(DEFAULT_REPO, bad));
    const adapter = createGitHubAdapter({ enabled: true, repo: DEFAULT_REPO, getToken: () => bad, fetchImpl: t.api.fetch });
    await assert.rejects(adapter.pull());
    await assert.rejects(adapter.push({}, {}));
  }
  assert.throws(() => t.connection.connect(token + "/data", token));
  assert.equal(t.connection.connected(), false);
  assert.equal(t.api.calls.length, 0);
  assert.equal(t.local.dump().includes(classic), false);
  assert.equal(t.local.dump().includes(token), false);
});

test("public repositories and unknown visibility prevent every sync read and write", async () => {
  for (const missing of [false, true]) {
    const t = await setup();
    t.api.private = false;
    t.api.missingVisibility = missing;
    t.connection.connect(DEFAULT_REPO, token);
    await t.runner.trigger();
    assert.equal(t.runner.status.state, "error");
    assert.match(t.runner.status.error.message, /privado/);
    assert.equal(t.api.calls.length, 1);
    assert.equal(t.api.writes, 0);
    const adapter = createGitHubAdapter({ enabled: true, repo: DEFAULT_REPO, getToken: () => token, fetchImpl: t.api.fetch });
    await assert.rejects(adapter.push({}, {}), /privado/);
    assert.equal(t.api.writes, 0);
  }
});

test("automatic sync sends local changes and keeps offline changes for later", async () => {
  const t = await setup();
  t.connection.connect(DEFAULT_REPO, token);
  await t.runner.trigger();
  assert.equal(t.store.list("jobs")[0].id, "job-1");

  t.setOnline(false);
  await t.store.add("notes", { text: "Nota offline" });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(t.runner.status.state, "offline");
  assert.equal(t.api.files.get("sync/user-notes.json").items.length, 0);

  t.setOnline(true);
  await t.runner.trigger();
  assert.equal(t.api.files.get("sync/user-notes.json").items[0].text, "Nota offline");

  await t.store.add("applications", { role: "Função fictícia", company: "Empresa fictícia" });
  await new Promise((r) => setTimeout(r, 10));
  while (t.runner.status.state === "syncing") await new Promise((r) => setTimeout(r, 5));
  assert.equal(t.api.files.get("sync/user-applications.json").items.length, 1);
  assert.equal(t.changes(), 2);
});
