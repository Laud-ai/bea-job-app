// Local data and the replaceable storage and sync interfaces.

export const DATA_KEY = "job_search_data_v1";
export const AUTH_KEY = "job_search_auth_v1";
export const STATUSES = ["candidatura enviada", "a aguardar resposta", "recusada"];
export const USER_COLLECTIONS = ["jobs", "choices", "applications", "notes", "questions"];

const base = { id: "", example: false, createdAt: "", updatedAt: "", deleted: false };
const jobFields = {
  ...base, role: "", company: "", location: "", mode: "", hours: "", contract: "",
  pay: "", requirements: "", deadline: "", link: "", checkedAt: "", fit: "",
};
export const JOB_FIELDS = ["role", "company", "location", "mode", "hours", "contract", "pay", "requirements", "deadline", "link", "checkedAt", "fit"];

const shapes = {
  jobs: jobFields,
  choices: { ...base, choice: "", reason: "" },
  applications: { ...base, jobId: "", company: "", role: "", date: "", status: STATUSES[0], link: "" },
  notes: { ...base, type: "pedido", text: "", questionId: "", question: "" },
  questions: { ...base },
};
const replyShape = { ...base, status: "recebida", reply: "" };

export class DataError extends Error { constructor(message) { super(message); this.name = "DataError"; } }
const fail = (message) => { throw new DataError(message); };
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const SECRET_PATTERN = /(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/;

function stripSecrets(s, secrets = []) {
  let result = s.replace(new RegExp(SECRET_PATTERN.source, "g"), "[oculto]");
  for (const secret of secrets) if (secret) result = result.split(secret).join("[oculto]");
  return result;
}

function cleanRecord(value, shape, secrets = []) {
  if (!isObject(value) || typeof value.id !== "string" || !value.id.trim()) fail("Registo inválido.");
  const out = {};
  for (const [key, def] of Object.entries(shape)) {
    const v = value[key] === undefined ? def : value[key];
    if (typeof def === "boolean") {
      if (typeof v !== "boolean") fail("Registo inválido.");
      out[key] = v;
    } else {
      if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[key] = v.join("\n");
      else if (typeof v === "string") out[key] = v;
      else fail("Registo inválido.");
      out[key] = stripSecrets(out[key], secrets);
    }
  }
  return out;
}

function cleanList(list, shape, secrets) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) fail("Lista de dados inválida.");
  const ids = new Set();
  return list.map((item) => {
    const out = cleanRecord(item, shape, secrets);
    if (ids.has(out.id)) fail("Registos com identificadores repetidos.");
    ids.add(out.id);
    return out;
  });
}

export function cleanUser(user = {}, secrets = []) {
  if (!isObject(user)) fail("Dados inválidos.");
  const out = {};
  for (const name of USER_COLLECTIONS) out[name] = cleanList(user[name], shapes[name], secrets);
  for (const a of out.applications) if (!STATUSES.includes(a.status)) fail("Estado de candidatura inválido.");
  for (const c of out.choices) if (!["", "saved", "dismissed", "applied"].includes(c.choice)) fail("Escolha inválida.");
  for (const n of out.notes) if (!["pedido", "critérios", "resposta"].includes(n.type)) fail("Tipo de nota inválido.");
  return out;
}

export function cleanBot(bot = {}, secrets = []) {
  if (!isObject(bot)) fail("Dados inválidos.");
  const replies = cleanList(bot.replies, replyShape, secrets);
  for (const r of replies) if (!["recebida", "concluída"].includes(r.status)) fail("Estado de nota inválido.");
  let question = null;
  if (bot.question != null) {
    const q = cleanRecord(bot.question, { id: "", text: "" }, secrets);
    question = { id: q.id, text: q.text };
  }
  return { jobs: cleanList(bot.jobs, jobFields, secrets), replies, question };
}

export function cleanData(data, secrets = []) {
  if (!isObject(data) || data.version !== 1 || !isObject(data.user) || !isObject(data.bot)) fail("Ficheiro de dados inválido.");
  for (const name of USER_COLLECTIONS) if (!Array.isArray(data.user[name])) fail("Ficheiro de dados incompleto.");
  if (!Array.isArray(data.bot.jobs) || !Array.isArray(data.bot.replies)) fail("Ficheiro de dados incompleto.");
  const out = { version: 1, user: cleanUser(data.user, secrets), bot: cleanBot(data.bot, secrets) };
  const botIds = new Set(out.bot.jobs.map((j) => j.id));
  if (out.user.jobs.some((j) => botIds.has(j.id))) fail("Vagas com identificadores repetidos.");
  return out;
}

export function emptyData() {
  return { version: 1, user: cleanUser(), bot: cleanBot() };
}

export function initialData() {
  const data = emptyData();
  const time = "2026-01-01T00:00:00.000Z";
  data.bot.jobs = [
    cleanRecord({
      id: "example-job-1", example: true, createdAt: time, updatedAt: time,
      role: "Exemplo: Assistente administrativo", company: "Exemplo: Empresa Alfa",
      location: "Exemplo: Cidade", mode: "Híbrido", hours: "Segunda a sexta, 9h às 18h",
      contract: "Sem termo", requirements: "Exemplo: organização de documentos e folha de cálculo",
      link: "https://example.com/vaga-1", fit: "Exemplo: corresponde ao horário indicado.",
    }, jobFields),
    cleanRecord({
      id: "example-job-2", example: true, createdAt: time, updatedAt: time,
      role: "Exemplo: Apoio ao cliente", company: "Exemplo: Empresa Beta", mode: "Remoto",
    }, jobFields),
  ];
  return data;
}

// Local adapters implement load() and save(data).
export function createLocalStorageAdapter(storage) {
  return {
    async load() {
      const text = storage.getItem(DATA_KEY);
      return text === null ? null : JSON.parse(text);
    },
    async save(data) {
      storage.setItem(DATA_KEY, JSON.stringify(data));
    },
  };
}

export function getAuth(storage) {
  try {
    const value = JSON.parse(storage.getItem(AUTH_KEY) || "null");
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

export function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

const normalize = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function normalizeLink(s) {
  try {
    const u = new URL(s);
    u.hash = "";
    return u.origin.toLowerCase() + u.pathname.replace(/\/+$/, "") + u.search;
  } catch {
    return String(s || "").trim();
  }
}

// Returns "same", "possible" or "". A rejection never hides a whole company.
export function duplicateKind(a, b) {
  if (a.deleted || b.deleted) return "";
  if (a.link && b.link && normalizeLink(a.link) === normalizeLink(b.link)) return "same";
  const aJob = a.jobId || (a.mode !== undefined ? a.id : "");
  const bJob = b.jobId || (b.mode !== undefined ? b.id : "");
  if (aJob && bJob && aJob === bJob) return "same";
  const company = normalize(a.company);
  if (!company || company !== normalize(b.company)) return "";
  const ar = normalize(a.role);
  const br = normalize(b.role);
  if (ar && ar === br) return "same";
  if (!ar || !br || ar.includes(br) || br.includes(ar)) return "possible";
  const aw = new Set(ar.split(" ").filter((w) => w.length > 3));
  if (br.split(" ").some((w) => w.length > 3 && aw.has(w))) return "possible";
  return "";
}

export function buildPrompt(job, index) {
  const show = (v) => v || "não indicado";
  const labels = {
    role: "Função", company: "Empresa", location: "Localização", mode: "Regime",
    hours: "Horário e fins de semana", contract: "Contrato", pay: "Remuneração",
    requirements: "Requisitos", deadline: "Prazo", link: "Ligação", checkedAt: "Data de verificação",
  };
  const ad = Object.entries(labels).map(([k, label]) => label + ": " + show(job[k])).join("; ");
  const role = job.role || "[função]";
  const company = job.company || "[empresa]";
  const prompts = [
    "Escreve uma carta de motivação curta, em português europeu, para " + role + " na " + company + ", com base em [" + ad + "]. Usa só a minha experiência: [experiência].",
    "Ajuda-me a preparar a entrevista para " + role + " na " + company + ", a partir de [" + ad + "]. Faz uma pergunta de cada vez e comenta cada resposta.",
    "Compara [" + ad + "] com os meus critérios: [área, localização, horário, contrato, salário]. Indica coincidências, diferenças e informação em falta.",
  ];
  if (!prompts[index]) fail("Modelo desconhecido.");
  return prompts[index];
}

// Remote adapters: { enabled, pull() -> { bot, user, revision }, push(user, revision) }.
// A null bot or collection means the remote file does not exist.
// The GitHub adapter below and a future login-based adapter implement this same interface.
export function makeRemoteAdapter({ enabled = false, pull, push } = {}) {
  return {
    enabled,
    async pull() {
      if (!enabled) fail("A sincronização está desativada.");
      return pull();
    },
    async push(user, revision) {
      if (!enabled) fail("A sincronização está desativada.");
      return push(user, revision);
    },
  };
}

function mergeRecords(local, remote) {
  const map = new Map(remote.map((r) => [r.id, r]));
  for (const item of local) {
    const other = map.get(item.id);
    if (!other) {
      map.set(item.id, item);
      continue;
    }
    if (JSON.stringify(item) === JSON.stringify(other)) continue;
    // Timestamps are generated as ISO strings. On a tie, keep the local version.
    map.set(item.id, item.updatedAt >= other.updatedAt ? item : other);
  }
  return [...map.values()];
}

function shareableUser(user) {
  const out = cleanUser(user);
  for (const name of USER_COLLECTIONS) {
    out[name] = out[name].filter((r) => !r.example);
  }
  return out;
}

export function createStore({ local, remote = makeRemoteAdapter(), getSecrets = () => [], onChange = () => {} } = {}) {
  if (!local || typeof local.load !== "function" || typeof local.save !== "function") fail("Adaptador de armazenamento inválido.");
  if (!remote || typeof remote.pull !== "function" || typeof remote.push !== "function") fail("Adaptador de sincronização inválido.");
  let state = null;
  let queue = Promise.resolve();

  function serial(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }
  const snapshot = () => structuredClone(state);

  async function persist(next) {
    const clean = cleanData(next, getSecrets());
    await local.save(clean);
    state = clean;
    return snapshot();
  }

  function change(fn) {
    return serial(async () => {
      if (!state) fail("Os dados ainda não foram carregados.");
      const next = snapshot();
      const result = fn(next);
      const saved = await persist(next);
      onChange();
      return { data: saved, result };
    });
  }

  function time() {
    return new Date().toISOString();
  }
  function later(previous) {
    const now = Date.now();
    const prev = Date.parse(previous || "") || 0;
    return new Date(Math.max(now, prev + 1)).toISOString();
  }
  function findJob(data, id) {
    return [...data.bot.jobs, ...data.user.jobs].find((j) => j.id === id && !j.deleted);
  }
  function requireFields(name, record) {
    if ((name === "jobs" || name === "applications") && (!record.role.trim() || !record.company.trim())) fail("Indica a função e a empresa.");
    if (name === "notes" && !record.text.trim()) fail("Escreve uma nota.");
    if (record.link && !safeUrl(record.link)) fail("Indica uma ligação válida, começada por https:// ou http://.");
  }

  async function mutate(fn) {
    return (await change(fn)).result;
  }

  return {
    get data() { return state ? snapshot() : null; },
    get syncEnabled() { return Boolean(remote.enabled); },

    load() {
      return serial(async () => {
        const stored = await local.load();
        if (stored === null) return persist(initialData());
        state = cleanData(stored, getSecrets());
        return snapshot();
      });
    },

    list(name) {
      if (!state) return [];
      if (name === "jobs") return [...state.bot.jobs, ...state.user.jobs].filter((r) => !r.deleted).map((r) => structuredClone(r));
      if (!USER_COLLECTIONS.includes(name)) fail("Coleção desconhecida.");
      return structuredClone(state.user[name].filter((r) => !r.deleted));
    },

    add(name, fields) {
      return mutate((data) => {
        if (!["jobs", "applications", "notes"].includes(name)) fail("Coleção desconhecida.");
        const now = time();
        const record = cleanRecord({
          ...fields, id: globalThis.crypto.randomUUID(), createdAt: now, updatedAt: now, deleted: false,
        }, shapes[name]);
        requireFields(name, record);
        data.user[name].unshift(record);
        return record;
      });
    },

    update(name, id, fields) {
      return mutate((data) => {
        if (!["jobs", "applications", "notes"].includes(name)) fail("Coleção desconhecida.");
        const record = data.user[name].find((r) => r.id === id && !r.deleted);
        if (!record) fail("Registo não encontrado.");
        const patch = { ...fields };
        for (const k of ["id", "createdAt", "updatedAt", "deleted"]) delete patch[k];
        const next = cleanRecord({ ...record, ...patch, updatedAt: later(record.updatedAt) }, shapes[name]);
        requireFields(name, next);
        Object.assign(record, next);
        return structuredClone(record);
      });
    },

    // Keep only a deletion marker so a later sync does not restore the record.
    remove(name, id) {
      return mutate((data) => {
        if (!["jobs", "applications", "notes"].includes(name)) fail("Coleção desconhecida.");
        if (name === "jobs") {
          const botJob = data.bot.jobs.find((j) => j.id === id && !j.deleted);
          // Bot records remain owned by the bot.
          if (botJob) fail("As vagas recebidas só podem ser dispensadas.");
        }
        const record = data.user[name].find((r) => r.id === id && !r.deleted);
        if (!record) fail("Registo não encontrado.");
        data.user[name] = data.user[name].map((r) => r.id === id
          ? cleanRecord({ id, example: r.example, createdAt: r.createdAt, updatedAt: later(r.updatedAt), deleted: true }, shapes[name])
          : r);
      });
    },

    choose(id, choice, reason = "") {
      return mutate((data) => {
        const job = findJob(data, id);
        if (!job) fail("Vaga não encontrada.");
        setChoice(data, job, choice, reason);
      });
    },

    // Creates the application and marks the job in one save.
    addApplication(fields) {
      return mutate((data) => {
        const now = time();
        const job = fields.jobId ? findJob(data, fields.jobId) : null;
        if (fields.jobId && !job) fail("Vaga não encontrada.");
        const record = cleanRecord({
          ...fields, id: globalThis.crypto.randomUUID(), createdAt: now, updatedAt: now,
          deleted: false, example: Boolean(job?.example),
        }, shapes.applications);
        requireFields("applications", record);
        data.user.applications.unshift(record);
        if (job) setChoice(data, job, "applied", "");
        return record;
      });
    },

    answerQuestion(text, skip = false) {
      return mutate((data) => {
        const q = data.bot.question;
        if (!q) fail("Não há nenhuma pergunta.");
        const now = time();
        data.user.questions = data.user.questions.filter((r) => r.id !== q.id);
        data.user.questions.push(cleanRecord({ id: q.id, createdAt: now, updatedAt: now }, shapes.questions));
        if (!skip) {
          if (!String(text || "").trim()) fail("Escreve uma resposta.");
          data.user.notes.unshift(cleanRecord({
            id: globalThis.crypto.randomUUID(), createdAt: now, updatedAt: now,
            type: "resposta", text: String(text).trim(), questionId: q.id, question: q.text,
          }, shapes.notes));
        }
      });
    },

    clearExamples() {
      return mutate((data) => {
        const ids = new Set([...data.bot.jobs, ...data.user.jobs].filter((j) => j.example).map((j) => j.id));
        data.bot.jobs = data.bot.jobs.filter((j) => !j.example);
        for (const name of USER_COLLECTIONS) {
          data.user[name] = data.user[name].filter((r) => !r.example && !(name === "choices" && ids.has(r.id)) && !(name === "applications" && ids.has(r.jobId)));
        }
      });
    },

    exportJSON() {
      if (!state) fail("Os dados ainda não foram carregados.");
      return JSON.stringify({ app: "job-search", ...cleanData(state, getSecrets()) }, null, 2);
    },

    importJSON(text) {
      return serial(async () => {
        let parsed;
        try { parsed = JSON.parse(text); } catch { fail("O ficheiro não contém JSON válido. Nada foi alterado."); }
        if (!isObject(parsed) || parsed.app !== "job-search") fail("Este ficheiro não é uma cópia desta aplicação. Nada foi alterado.");
        const saved = await persist(cleanData(parsed, getSecrets()));
        onChange();
        return saved;
      });
    },

    sync() {
      return serial(async () => {
        if (!remote.enabled) return { skipped: true };
        if (!state) fail("Os dados ainda não foram carregados.");
        const pulled = await remote.pull();
        const next = snapshot();
        if (pulled.bot) next.bot = cleanBot(pulled.bot, getSecrets());
        const remoteUser = pulled.user || {};
        for (const name of USER_COLLECTIONS) {
          if (!Array.isArray(remoteUser[name])) continue;
          const incoming = cleanList(remoteUser[name], shapes[name], getSecrets());
          next.user[name] = mergeRecords(next.user[name], incoming);
        }
        const saved = await persist(next);
        await remote.push(shareableUser(saved.user), pulled.revision);
        return { skipped: false };
      });
    },
  };

  function setChoice(data, job, choice, reason) {
    const old = data.user.choices.find((c) => c.id === job.id);
    const now = old ? later(old.updatedAt) : time();
    const record = cleanRecord({
      id: job.id, example: Boolean(job.example), createdAt: old?.createdAt || now,
      updatedAt: now, choice, reason: choice === "dismissed" ? reason : "",
    }, shapes.choices);
    data.user.choices = [record, ...data.user.choices.filter((c) => c.id !== job.id)];
  }
}
