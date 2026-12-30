// GitHub Contents API adapter. The app connects it only for the current browser session.
// Bot files: sync/jobs.json and sync/replies.json (read only).
// App files: sync/user-<collection>.json (one separate file per user collection).
import { USER_COLLECTIONS, cleanUser, cleanBot, makeRemoteAdapter, DataError } from "./data.js";

export function isFineGrainedToken(token) {
  return typeof token === "string" && /^github_pat_[A-Za-z0-9_]+$/.test(token);
}

export function isValidRepo(repo) {
  return typeof repo === "string" && /^[A-Za-z0-9._-]+[/][A-Za-z0-9._-]+$/.test(repo)
    && !repo.split("/").some((p) => p === "." || p === "..");
}

export function encodeUtf8Base64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function decodeUtf8Base64(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function createGitHubAdapter({ enabled = false, repo = "", getToken = () => "", fetchImpl = globalThis.fetch } = {}) {
  const base = "https://api.github.com/repos/" + String(repo).split("/").map(encodeURIComponent).join("/");

  async function request(path, options = {}) {
    const token = await getToken();
    if (!isValidRepo(repo)) {
      throw new DataError("Indica o repositório no formato proprietário/nome.");
    }
    if (!isFineGrainedToken(token)) {
      throw new DataError("Usa apenas um token de acesso restrito (fine-grained), começado por github_pat_.");
    }
    return fetchImpl(base + path, {
      ...options,
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
    });
  }

  async function requirePrivate() {
    const res = await request("");
    if (!res.ok) throw new Error("Erro de sincronização (" + res.status + ").");
    const info = await res.json();
    if (info.private !== true || (info.visibility && info.visibility !== "private")) {
      throw new DataError("O repositório de dados tem de ser privado.");
    }
  }

  async function getFile(path) {
    const res = await request("/contents/" + path);
    if (res.status === 404) return { sha: null, doc: null };
    if (!res.ok) throw new Error("Erro de sincronização (" + res.status + ").");
    const body = await res.json();
    if (typeof body.content !== "string" || body.encoding !== "base64") throw new Error("Ficheiro remoto não suportado.");
    const doc = JSON.parse(decodeUtf8Base64(body.content));
    if (!doc || doc.version !== 1) throw new Error("Ficheiro remoto inválido.");
    return { sha: body.sha, doc };
  }

  const revisions = new Map();

  return makeRemoteAdapter({
    enabled,
    async pull() {
      await requirePrivate();
      revisions.clear();
      const jobs = await getFile("sync/jobs.json");
      const replies = await getFile("sync/replies.json");
      let bot = null;
      // Both bot files are read independently. Require both before replacing cached bot data.
      if (jobs.doc && replies.doc) {
        if (!Array.isArray(jobs.doc.jobs) || !Array.isArray(replies.doc.replies)) throw new Error("Ficheiro remoto inválido.");
        bot = cleanBot({ jobs: jobs.doc.jobs, replies: replies.doc.replies, question: replies.doc.question ?? null });
      }
      const user = {};
      const revision = {};
      for (const name of USER_COLLECTIONS) {
        const path = "sync/user-" + name + ".json";
        const file = await getFile(path);
        revision[path] = file.sha;
        revisions.set(path, file.doc ? JSON.stringify(file.doc) : null);
        if (file.doc) {
          if (!Array.isArray(file.doc.items)) throw new Error("Ficheiro remoto inválido.");
          user[name] = cleanUser({ [name]: file.doc.items })[name];
        }
      }
      return { bot, user, revision };
    },
    async push(user, revision) {
      if (!revision || typeof revision !== "object") throw new Error("É necessário ler os dados remotos primeiro.");
      await requirePrivate();
      const clean = cleanUser(user);
      for (const name of USER_COLLECTIONS) {
        const path = "sync/user-" + name + ".json";
        if (!Object.prototype.hasOwnProperty.call(revision, path)) throw new Error("Versão remota em falta.");
        const text = JSON.stringify({ version: 1, items: clean[name] });
        if (revisions.get(path) === text) continue;
        if (!revision[path] && clean[name].length === 0) continue;
        const payload = { message: "Update " + path, content: encodeUtf8Base64(text) };
        if (revision[path]) payload.sha = revision[path];
        const res = await request("/contents/" + path, { method: "PUT", body: JSON.stringify(payload) });
        // A conflict stops the write. Local data remains available for the next attempt.
        if (!res.ok) throw new Error("Erro de sincronização (" + res.status + "). Os dados ficam neste dispositivo.");
        revisions.set(path, text);
      }
    },
  });
}
