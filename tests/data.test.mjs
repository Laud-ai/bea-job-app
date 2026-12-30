import test from "node:test";
import assert from "node:assert/strict";
import {
  createStore, createLocalStorageAdapter, makeRemoteAdapter, emptyData,
  DATA_KEY, AUTH_KEY, getAuth, buildPrompt, duplicateKind, safeUrl,
} from "../data.js";
import { createGitHubAdapter, encodeUtf8Base64, decodeUtf8Base64 } from "../sync.js";

function memory(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}
async function setup(options = {}) {
  const storage = options.storage || memory();
  const store = createStore({ local: createLocalStorageAdapter(storage), ...options, });
  await store.load();
  return { storage, store };
}

test("starts with labelled examples and empty applications and notes", async () => {
  const { store } = await setup();
  assert.ok(store.list("jobs").length > 0);
  for (const j of store.list("jobs")) {
    assert.equal(j.example, true);
    assert.match(j.role, /Exemplo/);
  }
  assert.deepEqual(store.list("applications"), []);
  assert.deepEqual(store.list("notes"), []);
});

test("creates, reads, updates and deletes jobs, applications and notes", async () => {
  const { store, storage } = await setup();
  const samples = {
    jobs: [{ role: "Função A", company: "Empresa A" }, { pay: "Valor fictício" }],
    applications: [{ role: "Função B", company: "Empresa B", date: "dezembro" }, { status: "recusada" }],
    notes: [{ type: "critérios", text: "Nota fictícia" }, { text: "Nota alterada" }],
  };
  for (const [name, [input, patch]] of Object.entries(samples)) {
    const item = await store.add(name, input);
    assert.ok(store.list(name).some((r) => r.id === item.id));
    await store.update(name, item.id, patch);
    for (const [k, v] of Object.entries(patch)) assert.equal(store.list(name).find((r) => r.id === item.id)[k], v);
    await store.remove(name, item.id);
    assert.equal(store.list(name).some((r) => r.id === item.id), false);
  }
  const { store: reloaded } = await setup({ storage });
  assert.equal(reloaded.list("applications").length, 0);
  assert.equal(reloaded.list("notes").length, 0);
  assert.equal(reloaded.data.user.notes[0].deleted, true);
  assert.equal(reloaded.data.user.notes[0].text, "");
});

test("rejects invalid records and keeps previous data after a failed save", async () => {
  const storage = memory();
  const local = createLocalStorageAdapter(storage);
  const { store } = await setup({ local, storage });
  await assert.rejects(store.add("jobs", { role: "", company: "Empresa" }));
  await assert.rejects(store.add("applications", { role: "Função", company: "Empresa", status: "unknown" }));
  await assert.rejects(store.add("jobs", { role: "Função", company: "Empresa", link: "javascript:alert(1)" }));
  await assert.rejects(store.add("notes", { text: " " }));
  const before = store.data;
  const save = local.save;
  local.save = async () => { throw new Error("storage full"); };
  await assert.rejects(store.add("notes", { text: "Nota" }));
  assert.deepEqual(store.data, before);
  local.save = save;
  assert.equal(safeUrl("javascript:alert(1)"), "");
});

test("stores job choices and applications and clears only examples", async () => {
  const { store, storage } = await setup();
  const [a, b] = store.list("jobs");
  await store.choose(a.id, "saved");
  await store.choose(b.id, "dismissed", "Motivo fictício");
  assert.equal(store.list("choices").find((c) => c.id === b.id).reason, "Motivo fictício");
  await store.remove("jobs", "does-not-exist").then(() => assert.fail(), () => {});
  await assert.rejects(store.remove("jobs", a.id));
  await store.addApplication({ jobId: a.id, role: a.role, company: a.company });
  assert.equal(store.list("choices").find((c) => c.id === a.id).choice, "applied");
  const own = await store.add("jobs", { role: "Função", company: "Empresa" });
  await store.choose(own.id, "saved");
  await store.add("notes", { text: "Manter esta nota" });
  await store.clearExamples();
  const { store: reloaded } = await setup({ storage });
  assert.deepEqual(reloaded.list("jobs").map((j) => j.id), [own.id]);
  assert.equal(reloaded.list("applications").length, 0);
  assert.equal(reloaded.list("choices").length, 1);
  assert.equal(reloaded.list("notes")[0].text, "Manter esta nota");
});

test("stores answers and skipped bot questions separately", async () => {
  const { store } = await setup();
  const data = store.data;
  data.bot.question = { id: "q1", text: "Pergunta de exemplo?" };
  const note = await store.add("notes", { text: "Pedido" });
  const next = store.data;
  next.bot.question = data.bot.question;
  next.bot.replies = [{ id: note.id, status: "concluída", reply: "Resposta de exemplo" }];
  await store.importJSON(JSON.stringify({ app: "job-search", ...next }));
  await store.answerQuestion("A minha resposta");
  assert.equal(store.list("notes")[0].questionId, "q1");
  assert.equal(store.list("questions")[0].id, "q1");
  const again = store.data;
  again.bot.question = { id: "q2", text: "Outra pergunta?" };
  await store.importJSON(JSON.stringify({ app: "job-search", ...again }));
  await store.answerQuestion("", true);
  assert.equal(store.list("questions").length, 2);
  assert.equal(store.list("notes").length, 2);
  assert.equal(store.data.bot.replies[0].status, "concluída");
});

test("exports and imports a complete backup", async () => {
  const { store } = await setup();
  await store.add("jobs", { role: "Função com acentuação", company: "Empresa" });
  await store.add("applications", { role: "Função", company: "Empresa", status: "a aguardar resposta" });
  await store.add("notes", { text: "Exemplo de ação\nSegunda linha" });
  const backup = store.exportJSON();
  const other = await setup();
  await other.store.importJSON(backup);
  assert.deepEqual(other.store.data, store.data);
  assert.equal(other.store.exportJSON(), backup);
  const restored = await setup({ storage: other.storage });
  assert.equal(restored.store.exportJSON(), backup);
});

test("invalid imports leave existing data unchanged and corrupted storage is not overwritten", async () => {
  const { store } = await setup();
  const before = store.exportJSON();
  for (const text of ["not json", "{}", JSON.stringify({ app: "job-search", version: 1, user: {}, bot: {} })]) {
    await assert.rejects(store.importJSON(text));
    assert.equal(store.exportJSON(), before);
  }
  const storage = memory({ [DATA_KEY]: "broken" });
  await assert.rejects(setup({ storage }));
  assert.equal(storage.getItem(DATA_KEY), "broken");
});

test("tokens never appear in backups", async () => {
  const token = "github_pat_" + "x".repeat(30);
  const custom = "custom-secret-value";
  const storage = memory({ [AUTH_KEY]: JSON.stringify({ token: custom }) });
  const getSecrets = () => [getAuth(storage).token].filter(Boolean);
  const { store } = await setup({ storage, getSecrets });
  await store.add("notes", { text: "Nota fictícia", token });
  const data = store.data;
  const malicious = {
    app: "job-search", token, auth: { token },
    ...data,
    user: { ...data.user, token },
    bot: { ...data.bot, token },
  };
  malicious.user.notes[0].token = token;
  malicious.user.notes[0].text = "Texto " + token + " " + custom;
  await store.importJSON(JSON.stringify(malicious));
  const backup = store.exportJSON();
  assert.equal(backup.includes(token), false);
  assert.equal(backup.includes(custom), false);
  assert.equal(backup.includes('"token"'), false);
  assert.equal(backup.includes('"auth"'), false);
});

test("custom local and remote adapters can be plugged in", async () => {
  assert.throws(() => createStore({ local: {} }));
  let stored = emptyData();
  const local = {
    async load() { return structuredClone(stored); },
    async save(data) { stored = structuredClone(data); },
  };
  let sent = null;
  const remote = makeRemoteAdapter({
    enabled: true,
    async pull() {
      return {
        bot: { jobs: [{ id: "remote-job", role: "Função", company: "Empresa" }], replies: [], question: null },
        user: { notes: [{ id: "remote-note", text: "Nota remota", type: "pedido", updatedAt: "2026-01-01T00:00:00.000Z" }] },
        revision: "r1",
      };
    },
    async push(user, revision) { sent = { user, revision }; },
  });
  const store = createStore({ local, remote });
  await store.load();
  const note = await store.add("notes", { text: "Nota local" });
  await store.remove("notes", note.id);
  await store.sync();
  assert.equal(store.list("jobs")[0].id, "remote-job");
  assert.equal(store.list("notes")[0].id, "remote-note");
  assert.equal(sent.revision, "r1");
  assert.equal(sent.user.notes.find((n) => n.id === note.id).deleted, true);
});

test("remote adapters disabled by default make no requests", async () => {
  let calls = 0;
  const remote = createGitHubAdapter({ fetchImpl: async () => { calls++; throw new Error("unexpected"); } });
  assert.equal(remote.enabled, false);
  const { store } = await setup({ remote });
  assert.deepEqual(await store.sync(), { skipped: true });
  await assert.rejects(remote.pull());
  await assert.rejects(remote.push(emptyData().user, {}));
  assert.equal(calls, 0);
});

test("GitHub adapter uses separate files, excludes examples and refuses public repos", async () => {
  const token = "github_pat_" + "y".repeat(30);
  const files = new Map([
    ["sync/jobs.json", { version: 1, jobs: [{ id: "bot-1", role: "Função", company: "Empresa" }] }],
    ["sync/replies.json", { version: 1, replies: [], question: null }],
  ]);
  const writes = [];
  let isPrivate = true;
  let conflict = false;
  const fetchImpl = async (url, options) => {
    const marker = "/contents/";
    const index = url.indexOf(marker);
    if (index < 0) return Response.json({ private: isPrivate });
    const path = url.slice(index + marker.length);
    if (options.method === "PUT") {
      if (conflict) return new Response("", { status: 409 });
      const body = JSON.parse(options.body);
      writes.push({ path, body });
      files.set(path, JSON.parse(decodeUtf8Base64(body.content)));
      return Response.json({});
    }
    if (!files.has(path)) return new Response("", { status: 404 });
    return Response.json({ sha: "sha-" + path, encoding: "base64", content: encodeUtf8Base64(JSON.stringify(files.get(path))) });
  };
  const remote = createGitHubAdapter({ enabled: true, repo: "example/data", getToken: () => token, fetchImpl });
  const { store } = await setup();
  await store.add("notes", { text: "Nota local com acentuação" });
  await store.add("applications", { role: "Função", company: "Empresa" });
  await store.choose("example-job-1", "saved");
  const synced = createStore({ local: { load: async () => store.data, save: async () => {} }, remote });
  await synced.load();
  await synced.sync();
  assert.deepEqual(writes.map((w) => w.path).sort(), ["sync/user-applications.json", "sync/user-notes.json"]);
  assert.equal(JSON.stringify([...files]).includes(token), false);
  assert.equal(decodeUtf8Base64(encodeUtf8Base64("ação")), "ação");

  await synced.update("notes", synced.list("notes")[0].id, { text: "Nota editada" });
  await synced.sync();
  assert.equal(writes.at(-1).body.sha, "sha-sync/user-notes.json");

  conflict = true;
  await synced.add("notes", { text: "Nota sem enviar" });
  await assert.rejects(synced.sync(), /409/);
  assert.ok(synced.list("notes").some((n) => n.text === "Nota sem enviar"));

  conflict = false;
  isPrivate = false;
  const count = writes.length;
  await assert.rejects(synced.sync(), /privado/);
  assert.equal(writes.length, count);
  const classic = createGitHubAdapter({ enabled: true, repo: "example/data", getToken: () => "classic", fetchImpl });
  await assert.rejects(classic.pull());
});

test("sync excludes example records", async () => {
  let pushed;
  const remote = makeRemoteAdapter({
    enabled: true,
    pull: async () => ({ bot: null, user: null, revision: null }),
    push: async (user) => { pushed = user; },
  });
  const { store } = await setup({ remote });
  const job = store.list("jobs")[0];
  await store.choose(job.id, "saved");
  await store.addApplication({ jobId: job.id, company: job.company, role: job.role });
  await store.sync();
  for (const list of Object.values(pushed)) assert.deepEqual(list, []);
});

test("builds three prompts and detects duplicate vacancies without blocking a company", () => {
  const job = { id: "j1", mode: "", role: "Função A", company: "Empresa A", link: "https://example.com/1" };
  const prompts = [0, 1, 2].map((i) => buildPrompt(job, i));
  assert.match(prompts[0], /^Escreve uma carta de motivação curta, em português europeu, para Função A na Empresa A/);
  assert.match(prompts[0], /\[experiência\]/);
  assert.match(prompts[1], /^Ajuda-me a preparar a entrevista para Função A na Empresa A/);
  assert.match(prompts[2], /^Compara .* com os meus critérios: \[área, localização, horário, contrato, salário\]/);
  for (const p of prompts) assert.match(p, /https:\/\/example.com\/1/);
  assert.equal(duplicateKind(job, { role: "Outra", company: "Outra", link: "https://example.com/1" }), "same");
  assert.equal(duplicateKind(job, { role: "função a", company: "empresa a" }), "same");
  assert.equal(duplicateKind(job, { role: "Contabilista", company: "Empresa A" }), "");
  assert.equal(duplicateKind(job, { role: "Função A júnior", company: "Empresa A" }), "possible");
});
