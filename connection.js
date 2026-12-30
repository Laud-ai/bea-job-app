// Connection settings are stored separately from the app data.
import { AUTH_KEY, getAuth, DataError } from "./data.js";
import { createGitHubAdapter, isFineGrainedToken, isValidRepo } from "./sync.js";

export const DEFAULT_REPO = "Laud-ai/bea-job-data";
export const REPO_KEY = "job_search_repo_v1";
export const TOKEN_KEY = "job_search_token_v1";

export function createConnection({ local, session, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  // Move a token saved by the previous version out of sessionStorage.
  try {
    const previous = session().getItem(AUTH_KEY);
    if (previous !== null) {
      const auth = getAuth(session());
      if (isFineGrainedToken(auth.token) && isValidRepo(auth.repo)) {
        local().setItem(REPO_KEY, auth.repo);
        local().setItem(TOKEN_KEY, JSON.stringify({ repo: auth.repo, token: auth.token }));
      }
      session().removeItem(AUTH_KEY);
    }
  } catch {
    // If persistent storage is unavailable, leave the previous token for another attempt.
  }

  function read() {
    try {
      const auth = JSON.parse(local().getItem(TOKEN_KEY) || "null") || {};
      return typeof auth.token === "string" && auth.token && isValidRepo(auth.repo) ? auth : null;
    } catch {
      return null;
    }
  }

  function repo() {
    try {
      const value = read()?.repo || local().getItem(REPO_KEY);
      return isValidRepo(value) ? value : DEFAULT_REPO;
    } catch {
      return DEFAULT_REPO;
    }
  }

  let active = null;
  const adapter = {
    get enabled() { return Boolean(read()); },
    async pull() {
      const auth = read();
      if (!auth) throw new DataError("Introduz o token para sincronizar.");
      active = createGitHubAdapter({
        enabled: true,
        repo: auth.repo,
        fetchImpl,
        getToken: () => {
          const current = read();
          if (!current || current.token !== auth.token || current.repo !== auth.repo) {
            throw new DataError("A ligação foi alterada. Volta a sincronizar.");
          }
          return current.token;
        },
      });
      return active.pull();
    },
    async push(user, revision) {
      if (!active) throw new DataError("Introduz o token para sincronizar.");
      return active.push(user, revision);
    },
  };

  return {
    adapter,
    repo,
    connected: () => Boolean(read()),
    secrets: () => {
      const auth = read();
      return auth ? [auth.token] : [];
    },
    connect(nextRepo, token) {
      const name = String(nextRepo || "").trim();
      const current = read();
      let secret = String(token || "").trim();
      if (!isValidRepo(name) || /^(ghp_|github_pat_)/.test(name) || /gh[pousr]_|github_pat_/.test(name)) {
        throw new DataError("Indica o repositório no formato proprietário/nome.");
      }
      if (!secret && current && current.repo === name) secret = current.token;
      if (!isFineGrainedToken(secret)) {
        throw new DataError("Usa apenas um token de acesso restrito (fine-grained), começado por github_pat_.");
      }
      try {
        local().setItem(REPO_KEY, name);
        local().setItem(TOKEN_KEY, JSON.stringify({ repo: name, token: secret }));
      } catch {
        throw new DataError("Não foi possível guardar a ligação neste dispositivo.");
      }
    },
    disconnect() {
      local().removeItem(TOKEN_KEY);
      try { session().removeItem(AUTH_KEY); } catch {}
    },
  };
}

// Coalesce automatic sync requests. Local data remains saved if a request fails.
export function createSyncRunner({ store, connection, isOnline = () => true, onUpdate = () => {} }) {
  let pending = false;
  let running = null;
  let status = { state: "idle", error: null };

  async function loop() {
    try {
      while (pending) {
        pending = false;
        if (!connection.connected()) break;
        if (!isOnline()) {
          status = { state: "offline", error: null };
          break;
        }
        status = { state: "syncing", error: null };
        onUpdate(status);
        try {
          await store.sync();
          status = { state: "done", error: null };
        } catch (error) {
          status = { state: isOnline() ? "error" : "offline", error };
        }
      }
    } finally {
      running = null;
      onUpdate(status);
    }
  }

  return {
    get status() { return status; },
    stop() {
      pending = false;
      status = { state: "idle", error: null };
    },
    trigger() {
      if (!connection.connected()) return Promise.resolve();
      pending = true;
      if (!running) running = Promise.resolve().then(loop);
      return running;
    },
    reset() {
      if (!running) status = { state: "idle", error: null };
    },
  };
}
