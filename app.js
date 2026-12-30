import { createStore, createLocalStorageAdapter, AUTH_KEY, safeUrl, buildPrompt, duplicateKind, STATUSES } from "./data.js";
import { createConnection, createSyncRunner } from "./connection.js";

const $ = (id) => document.getElementById(id);
const content = $("content");
const dialog = $("dialog");
let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error("storage"); }, setItem() { throw new Error("storage"); } }; }

// The sync token is stored separately from app data.
try { storage.removeItem(AUTH_KEY); } catch {}
const connection = createConnection({ local: () => storage, session: () => window.sessionStorage });
let runner;
const store = createStore({
  local: createLocalStorageAdapter(storage),
  remote: connection.adapter,
  getSecrets: () => connection.secrets(),
  onChange: () => { setTimeout(() => runner?.trigger(), 0); },
});
runner = createSyncRunner({
  store,
  connection,
  isOnline: () => navigator.onLine,
  onUpdate: ({ state }) => {
    const status = $("sync-status");
    if (status) status.textContent = syncText();
    const disconnect = $("sync-disconnect");
    if (disconnect) disconnect.hidden = !connection.connected();
    if (state === "done" && store.data) {
      const active = document.activeElement;
      const typing = active && content.contains(active) && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName);
      if (!typing) render();
    }
  },
});

function syncText() {
  if (!connection.connected()) return "Sem ligação. Os dados ficam neste dispositivo até introduzires o token.";
  switch (runner?.status.state) {
    case "syncing": return "A sincronizar…";
    case "done": return "Sincronização concluída.";
    case "offline": return "Sem Internet. Os dados ficam neste dispositivo e serão sincronizados quando a ligação voltar.";
    case "error": {
      const err = runner.status.error;
      return (err?.name === "DataError" ? err.message : "Não foi possível sincronizar. Verifica o token e a ligação à Internet.") + " Os dados ficam neste dispositivo.";
    }
    default: return "A aguardar sincronização.";
  }
}

let tab = "jobs";
let filter = "current";
let toastTimer;
const noteDraft = { type: "pedido", text: "" };
let answerDraft = "";

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "value") node.value = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function message(err) {
  if (err?.name === "QuotaExceededError") return "Não foi possível guardar. Liberta espaço ou exporta uma cópia de segurança.";
  return err?.name === "DataError" ? err.message : "Não foi possível concluir a operação. Os dados guardados não foram apagados.";
}

function toast(text) {
  $("toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").textContent = ""; }, 3500);
}

async function run(fn, success = "") {
  try {
    const result = await fn();
    render();
    if (success) toast(success);
    return result ?? true;
  } catch (err) {
    const target = dialog.open ? dialog.querySelector(".form-error") : null;
    if (target) {
      target.textContent = message(err);
      target.hidden = false;
    } else toast(message(err));
    return false;
  }
}

const button = (text, onclick, cls = "", attrs = {}) => el("button", { type: "button", class: cls, onclick, ...attrs, text });
const shown = (v) => v && String(v).trim() ? v : el("span", { class: "muted", text: "não indicado" });
const heading = (tag, text) => el(tag, { text });

function linkNode(value) {
  const url = safeUrl(value);
  return url ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: "Ver anúncio" }) : shown("");
}

function openDialog(title, ...children) {
  $("dialog-content").replaceChildren(heading("h2", title), ...children);
  dialog.setAttribute("aria-label", title);
  if (!dialog.open) dialog.showModal();
}
function closeDialog() { dialog.close(); }

function field(def, value = "") {
  const id = "field-" + globalThis.crypto.randomUUID();
  let input;
  if (def.options) {
    input = el("select", { id, name: def.name }, def.options.map((o) => {
      const [v, label] = Array.isArray(o) ? o : [o, o];
      return el("option", { value: v, text: label });
    }));
  } else if (def.type === "textarea") {
    input = el("textarea", { id, name: def.name, required: def.required, rows: 3 });
  } else {
    input = el("input", { id, name: def.name, type: def.type || "text", required: def.required, placeholder: def.placeholder });
  }
  input.value = value || (def.options ? (Array.isArray(def.options[0]) ? def.options[0][0] : def.options[0]) : "");
  return el("label", { for: id }, def.label + (def.optional ? " (opcional)" : ""), input);
}

const jobForm = [
  { name: "role", label: "Função", required: true },
  { name: "company", label: "Empresa", required: true },
  { name: "location", label: "Localização", optional: true },
  { name: "mode", label: "Regime", options: [["", "não indicado"], "Presencial", "Híbrido", "Remoto", "Presencial ou remoto"] },
  { name: "hours", label: "Horário e fins de semana", optional: true },
  { name: "contract", label: "Contrato", optional: true },
  { name: "pay", label: "Remuneração", optional: true },
  { name: "requirements", label: "Principais requisitos", type: "textarea", optional: true },
  { name: "deadline", label: "Prazo de candidatura", optional: true, placeholder: "Por exemplo, 15/01/2027" },
  { name: "link", label: "Ligação para o anúncio", type: "url", optional: true },
  { name: "checkedAt", label: "Data de verificação", optional: true },
  { name: "fit", label: "Porque corresponde ao que procuras", type: "textarea", optional: true },
];

function formDialog(title, defs, values, onSave, { submit = "Guardar", extra = [] } = {}) {
  const error = el("p", { class: "form-error error", role: "alert", hidden: true });
  const modeDef = defs.find((d) => d.name === "mode");
  if (modeDef && values.mode && !modeDef.options.includes(values.mode)) {
    defs = defs.map((d) => d === modeDef ? { ...d, options: [...d.options, values.mode] } : d);
  }
  const save = el("button", { type: "submit", class: "primary", text: submit });
  const form = el("form", {}, defs.map((d) => field(d, values[d.name])), ...extra, error,
    el("div", { class: "actions spread" }, button("Cancelar", closeDialog), save));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    const out = {};
    for (const d of defs) out[d.name] = String(new FormData(form).get(d.name) || "").trim();
    try {
      const result = await onSave(out);
      if (result !== false) {
        closeDialog();
        render();
      }
    } catch (err) {
      error.textContent = message(err);
      error.hidden = false;
    } finally {
      save.disabled = false;
    }
  });
  
  openDialog(title, form);
}

function editJob(job = null) {
  formDialog(job ? "Editar vaga" : "Adicionar vaga", jobForm, job || {}, async (values) => {
    if (job) await store.update("jobs", job.id, values);
    else {
      await store.add("jobs", values);
      filter = "current";
    }
    toast("Vaga guardada.");
  });
}

const applicationForm = [
  { name: "company", label: "Empresa", required: true },
  { name: "role", label: "Função", required: true },
  { name: "date", label: "Data aproximada", optional: true, placeholder: "Por exemplo, meados de dezembro" },
  { name: "status", label: "Estado", options: STATUSES },
  { name: "link", label: "Ligação", type: "url", optional: true },
];

function editApplication(application = null, job = null) {
  const values = application || (job ? {
    company: job.company, role: job.role,
    date: new Intl.DateTimeFormat("pt-PT").format(new Date()),
    status: STATUSES[0], link: safeUrl(job.link),
  } : {});
  formDialog(application ? "Editar candidatura" : "Registar candidatura", applicationForm, values, async (out) => {
    const candidate = { ...out, jobId: application?.jobId || job?.id || "" };
    const duplicates = store.list("applications").filter((a) => a.id !== application?.id && duplicateKind(candidate, a));
    if (duplicates.length && !window.confirm("Já existe uma candidatura igual ou semelhante. Queres guardar esta candidatura mesmo assim?")) return false;
    if (application) await store.update("applications", application.id, out);
    else await store.addApplication(candidate);
    toast("Candidatura registada.");
  });
}


function duplicateNotice(record, others) {
  let kind = "";
  for (const other of others) {
    const k = duplicateKind(record, other);
    if (k === "same") { kind = "same"; break; }
    if (k === "possible") kind = "possible";
  }
  if (!kind) return null;
  return el("p", { class: "warning", text: kind === "same"
    ? "Já tens uma candidatura para esta vaga."
    : "Possível candidatura repetida: há uma candidatura semelhante nesta empresa." });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function promptDialog(job) {
  const names = ["Carta de motivação", "Preparar a entrevista", "Comparar com os meus critérios"];
  const preview = el("textarea", { readonly: true, rows: 9, "aria-label": "Texto para o ChatGPT" });
  const status = el("p", { class: "muted", role: "status" });
  const choices = names.map((name, index) => button(name, async () => {
    preview.value = buildPrompt(job, index);
    preview.hidden = false;
    status.textContent = "A copiar…";
    const copied = await copyText(preview.value);
    if (copied) status.textContent = "Texto copiado. Cola-o no teu ChatGPT e completa o que ficou entre parênteses retos.";
    else {
      status.textContent = "Não foi possível copiar automaticamente. Seleciona o texto abaixo e copia-o.";
      preview.focus();
      preview.select();
    }
  }, "wide", { "data-prompt": String(index) }));
  preview.hidden = true;
  openDialog("Copiar para o ChatGPT",
    el("p", { class: "muted", text: "Escolhe um modelo. A aplicação não envia nada para o ChatGPT." }),
    el("div", { class: "stack" }, choices), preview, status,
    el("div", { class: "actions spread" }, button("Fechar", closeDialog)));
}

function dismissDialog(job) {
  formDialog("Dispensar vaga", [{ name: "reason", label: "Motivo", type: "textarea", optional: true }], {}, async ({ reason }) => {
    await store.choose(job.id, "dismissed", reason);
    toast("Vaga dispensada.");
  }, { submit: "Dispensar" });
}

async function removeRecord(name, record, title) {
  if (!window.confirm(title)) return;
  await run(() => store.remove(name, record.id), "Registo apagado.");
}

function jobCard(job) {
  const choice = store.list("choices").find((c) => c.id === job.id);
  const manual = store.data.user.jobs.some((j) => j.id === job.id);
  const rows = [
    ["Localização", shown(job.location)],
    ["Regime", shown(job.mode)],
    ["Horário e fins de semana", shown(job.hours)],
    ["Contrato", shown(job.contract)],
    ["Remuneração", shown(job.pay)],
    ["Principais requisitos", shown(job.requirements)],
    ["Prazo de candidatura", shown(job.deadline)],
    ["Anúncio", linkNode(job.link)],
    ["Data de verificação", shown(job.checkedAt)],
    ["Porque corresponde", shown(job.fit)],
  ];
  const choiceLabel = { saved: "Guardada", dismissed: "Dispensada", applied: "Candidatura registada" }[choice?.choice];
  return el("article", { class: "card", "data-job": job.id },
    job.example ? el("span", { class: "badge example", text: "Exemplo" }) : null,
    choiceLabel ? el("span", { class: "badge", text: choiceLabel }) : null,
    heading("h3", job.role || "não indicado"),
    el("div", { class: "company" }, shown(job.company)),
    duplicateNotice(job, store.list("applications")),
    el("dl", {}, rows.map(([label, value]) => [el("dt", { text: label }), el("dd", {}, value)])),
    choice?.reason ? el("p", { class: "muted pre", text: "Motivo: " + choice.reason }) : null,
    el("div", { class: "actions" },
      choice?.choice === "saved"
        ? button("Guardada", () => run(() => store.choose(job.id, "")), "", { "aria-pressed": "true", title: "Retirar das vagas guardadas" })
        : button("Guardar", () => run(() => store.choose(job.id, "saved"), "Vaga guardada.")),
      choice?.choice === "dismissed"
        ? button("Repor", () => run(() => store.choose(job.id, "")))
        : button("Dispensar", () => dismissDialog(job)),
      button("Candidatei-me", () => editApplication(null, job), "primary"),
      button("Copiar para o ChatGPT", () => promptDialog(job), "wide")),
    manual ? el("div", { class: "actions" },
      button("Editar", () => editJob(job), "small"),
      button("Apagar", () => removeRecord("jobs", job, "Apagar esta vaga?"), "small")) : null);
}

function renderJobs() {
  const choices = new Map(store.list("choices").map((c) => [c.id, c.choice]));
  const filters = [["current", "Vagas"], ["saved", "Guardadas"], ["dismissed", "Dispensadas"]];
  const jobs = store.list("jobs").filter((j) => {
    const c = choices.get(j.id) || "";
    if (filter === "saved") return c === "saved";
    if (filter === "dismissed") return c === "dismissed";
    return c !== "dismissed";
  });
  return [
    el("div", { class: "toolbar" }, heading("h2", "Vagas"), button("Adicionar vaga", () => editJob(), "primary")),
    el("div", { class: "filters", role: "group", "aria-label": "Mostrar vagas" },
      filters.map(([key, label]) => button(label, () => { filter = key; render(); }, "", { "aria-pressed": String(filter === key) }))),
    jobs.length ? jobs.map(jobCard) : el("p", { class: "muted", text: "Não há vagas para mostrar." }),
  ];
}

function renderApplications() {
  const applications = store.list("applications");
  return [
    el("div", { class: "toolbar" }, heading("h2", "Candidaturas"), button("Adicionar candidatura", () => editApplication(), "primary")),
    applications.length ? applications.map((a) => {
      const status = el("select", { "aria-label": "Estado da candidatura", onchange: (e) => run(() => store.update("applications", a.id, { status: e.target.value })) },
        STATUSES.map((s) => el("option", { value: s, text: s })));
      status.value = a.status;
      return el("article", { class: "card", "data-application": a.id },
        a.example ? el("span", { class: "badge example", text: "Exemplo" }) : null,
        heading("h3", a.role),
        el("div", { class: "company", text: a.company }),
        el("p", {}, "Data aproximada: ", shown(a.date)),
        safeUrl(a.link) ? el("p", {}, linkNode(a.link)) : null,
        duplicateNotice(a, applications.filter((other) => other.id !== a.id)),
        el("label", {}, "Estado", status),
        el("div", { class: "actions" },
          button("Editar", () => editApplication(a), "small"),
          button("Apagar", () => removeRecord("applications", a, "Apagar esta candidatura?"), "small")));
    }) : el("p", { class: "muted", text: "Ainda não há candidaturas. Podes registar aqui as candidaturas que já enviaste." }),
  ];
}

const noteTypes = [["pedido", "Pedido"], ["critérios", "Alteração de critérios"]];

function downloadBackup() {
  const blob = new Blob([store.exportJSON()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: "emprego-copia-" + new Date().toISOString().slice(0, 10) + ".json" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function backupControls() {
  const file = el("input", { type: "file", accept: "application/json,.json", id: "import-file" });
  const error = el("p", { class: "form-error error", role: "alert", hidden: true });
  file.addEventListener("change", async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    if (!window.confirm("Importar esta cópia substitui todos os dados guardados neste dispositivo. Continuar?")) {
      file.value = "";
      return;
    }
    try {
      await store.importJSON(await selected.text());
      $("error").hidden = true;
      closeDialog();
      render();
      toast("Cópia importada.");
    } catch (err) {
      error.textContent = message(err);
      error.hidden = false;
      file.value = "";
    }
  });
  return [
    el("p", {}, "Guarda uma cópia de segurança de vez em quando. A cópia não inclui o token de acesso."),
    el("div", { class: "actions" }, button("Exportar cópia", () => {
      try { downloadBackup(); } catch (err) { error.textContent = message(err); error.hidden = false; }
    }, "primary", { disabled: !store.data })),
    el("label", { for: "import-file" }, "Importar cópia", file),
    error,
    el("div", { class: "actions spread" }, button("Fechar", closeDialog)),
  ];
}

function syncDialog() {
  const repo = el("input", { id: "sync-repo", name: "repo", type: "text", required: true,
    autocomplete: "off", autocapitalize: "none", spellcheck: "false", value: connection.repo() });
  const token = el("input", { id: "sync-token", type: "password", autocomplete: "off",
    autocapitalize: "none", spellcheck: "false", required: !connection.connected() });
  const error = el("p", { class: "form-error error", role: "alert", hidden: true });
  const disconnect = button("Remover token", () => {
    if (!window.confirm("Remover o token e parar a sincronização?")) return;
    try {
      connection.disconnect();
      runner.stop();
      token.value = "";
      token.required = true;
      $("sync-status").textContent = syncText();
      disconnect.hidden = true;
    } catch (err) {
      error.textContent = message(err);
      error.hidden = false;
    }
  }, "", { id: "sync-disconnect", hidden: !connection.connected() });
  const form = el("form", { id: "sync-form" },
    el("label", { for: "sync-repo" }, "Repositório de dados (proprietário/nome)", repo),
    el("label", { for: "sync-token" }, "Token de acesso restrito (fine-grained)", token),
    el("p", { class: "muted", text: "O token fica guardado neste dispositivo até tocares em Remover token. Ao sincronizar, o assistente e quem tiver acesso ao repositório privado podem ler os dados enviados." }),
    el("p", { id: "sync-status", role: "status", text: syncText() }),
    error,
    el("div", { class: "actions" },
      el("button", { type: "submit", class: "primary", text: "Sincronizar" }),
      disconnect));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      connection.connect(repo.value, token.value);
      token.value = "";
      token.required = false;
      runner.trigger();
    } catch (err) {
      token.value = "";
      token.required = !connection.connected();
      error.textContent = message(err);
      error.hidden = false;
    }
  });
  // Bind the close handler only through openDialog's content.
  openDialog("Sincronização",
    el("p", { id: "sync-help", text: "Os teus dados ficam guardados no teu repositório privado do GitHub Laud-ai/bea-job-data e neste dispositivo. Podes revogar o token no GitHub, em Settings, Developer settings, Personal access tokens, Fine-grained tokens." }),
    form,
    el("div", { class: "actions spread" }, button("Fechar", closeDialog)));
}

function renderNotes() {
  const data = store.data;
  const replies = new Map(data.bot.replies.map((r) => [r.id, r]));
  const type = field({ name: "type", label: "Tipo", options: noteTypes }, noteDraft.type);
  const text = field({ name: "text", label: "Nota", type: "textarea", required: true }, noteDraft.text);
  type.querySelector("select").addEventListener("change", (e) => { noteDraft.type = e.target.value; });
  text.querySelector("textarea").addEventListener("input", (e) => { noteDraft.text = e.target.value; });
  text.querySelector("textarea").placeholder = "Escreve um pedido ou uma alteração ao que procuras";
  const save = el("button", { type: "submit", class: "primary", text: "Guardar nota" });
  const form = el("form", { class: "card", id: "note-form" }, type, text,
    el("p", { class: "muted", text: "Se quiseres partilhar algo de outra conversa, cola apenas os excertos sobre emprego que escolheres." }), save);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    const result = await run(async () => {
      const added = await store.add("notes", { type: noteDraft.type, text: noteDraft.text.trim() });
      noteDraft.text = "";
      noteDraft.type = "pedido";
      return added;
    }, "Nota guardada.");
    save.disabled = false;
    return result;
  });

  const nodes = [
    el("div", { class: "toolbar" }, heading("h2", "Notas")),
    el("p", { class: "muted", text: "As notas são enviadas para o repositório privado quando a sincronização está ativa." }),
  ];

  const q = data.bot.question;
  if (q && !data.user.questions.some((item) => item.id === q.id)) {
    const answer = field({ name: "answer", label: q.text, type: "textarea", required: true }, answerDraft);
    answer.querySelector("textarea").addEventListener("input", (e) => { answerDraft = e.target.value; });
    const qform = el("form", { class: "card" }, answer,
      el("div", { class: "actions" },
        el("button", { type: "submit", class: "primary", text: "Responder" }),
        button("Ignorar", () => run(async () => { await store.answerQuestion("", true); answerDraft = ""; }))));
    qform.addEventListener("submit", (e) => {
      e.preventDefault();
      run(async () => { await store.answerQuestion(answerDraft); answerDraft = ""; }, "Resposta guardada.");
    });
    nodes.push(qform);
  }

  nodes.push(form);
  const labels = { pedido: "Pedido", "critérios": "Alteração de critérios", resposta: "Resposta" };
  for (const n of store.list("notes")) {
    const reply = replies.get(n.id);
    nodes.push(el("article", { class: "card", "data-note": n.id },
      el("span", { class: "badge", text: reply ? reply.status : "Guardada neste dispositivo" }),
      el("p", { class: "muted", text: labels[n.type] + " · " + new Intl.DateTimeFormat("pt-PT", { dateStyle: "medium" }).format(new Date(n.createdAt)) }),
      n.question ? el("p", { class: "muted pre", text: n.question }) : null,
      el("p", { class: "pre", text: n.text }),
      reply?.reply ? el("div", { class: "reply" }, el("strong", { text: "Resposta do assistente" }), el("p", { class: "pre", text: reply.reply })) : null,
      el("div", { class: "actions" },
        button("Editar", () => formDialog("Editar nota", [{ name: "text", label: "Nota", type: "textarea", required: true }], n,
          (out) => store.update("notes", n.id, out)), "small"),
        button("Apagar", () => removeRecord("notes", n, "Apagar esta nota?"), "small"))));
  }
  return nodes;
}

function render() {
  for (const b of document.querySelectorAll("nav button")) {
    if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  if (!store.data) {
    $("examples").hidden = true;
    content.replaceChildren();
    return;
  }
  const d = store.data;
  $("examples").hidden = ![...d.bot.jobs, ...Object.values(d.user).flat()].some((r) => r.example && !r.deleted);
  const renderer = { jobs: renderJobs, applications: renderApplications, notes: renderNotes }[tab];
  content.replaceChildren(...renderer().flat());
}




for (const b of document.querySelectorAll("nav button")) {
  b.addEventListener("click", () => {
    tab = b.dataset.tab;
    render();
    window.scrollTo(0, 0);
  });
}
$("sync-button").addEventListener("click", syncDialog);
$("backup-button").addEventListener("click", () => openDialog("Cópia de segurança", ...backupControls()));
$("clear-examples").addEventListener("click", () => run(() => store.clearExamples(), "Exemplos apagados."));

try {
  await store.load();
} catch {
  $("error").textContent = "Não foi possível abrir os dados guardados neste dispositivo. Nada foi apagado. Podes importar uma cópia de segurança.";
  $("error").hidden = false;
}
render();

window.addEventListener("online", () => runner.trigger());
if (store.data) runner.trigger();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
