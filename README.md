# Procurar emprego

An iPhone-first, offline-first job search PWA in European Portuguese (pt-PT). It has three tabs: Vagas, Candidaturas and Notas. Plain HTML, CSS and JavaScript, with no build step and no dependencies. Optional sync uses a fine-grained GitHub token saved on the device until it is removed.

## Run

Serve the folder over HTTP (service workers and modules do not work from a file URL):

```sh
python3 -m http.server 8000
node --test tests/*.test.mjs
```

Open http://localhost:8000. On an iPhone, open the HTTPS site in Safari and choose Partilhar, then Adicionar ao ecrã principal.

Hosted on GitHub Pages from the main branch, root folder. Before publishing a change, increase CACHE_VERSION in sw.js.

## Data

Everything is stored in the browser under the localStorage key job_search_data_v1. The Cópia de segurança dialog exports and imports a JSON backup. Importing replaces the current data.

```json
{
  "version": 1,
  "user": {
    "jobs": [],
    "choices": [],
    "applications": [],
    "notes": [],
    "questions": []
  },
  "bot": {
    "jobs": [],
    "replies": [],
    "question": null
  }
}
```

- Jobs have id, role, company, location, mode, hours (including weekends), contract, pay, requirements, deadline, link, checkedAt and fit. All are strings. Empty values display as "não indicado".
- user.jobs contains jobs added in the app. bot.jobs contains jobs supplied by the bot.
- choices use the job id, with choice set to saved, dismissed, applied or an empty string, and an optional reason.
- applications have id, optional jobId, company, role, approximate date, status and optional link. Status is candidatura enviada, a aguardar resposta or recusada.
- notes have id, type (pedido, critérios or resposta), text, and questionId and question when answering the bot.
- bot.replies contain id (the matching note id), status (recebida or concluída) and reply.
- bot.question is null or one object with id and text. user.questions records answered or skipped question ids.
- Records also have example, createdAt, updatedAt and deleted. Deleted user records remain as empty deletion markers for future sync.

The first visit adds fictional jobs marked Exemplo. Apagar exemplos removes them and keeps other data. Examples are never sent to remote storage. Applications and notes start empty.

## Storage and sync adapters

data.js exports createStore({ local, remote, getSecrets }).

A local storage adapter implements:
- load(): returns the saved data object, or null on first use.
- save(data): saves the complete data object.

The default is createLocalStorageAdapter(window.localStorage).

A remote sync adapter implements:
- enabled: boolean.
- pull(): returns { bot, user, revision }. bot is the complete bot object or null to keep the local copy. user contains any of the user collections. Each present collection is an array.
- push(user, revision): writes user collections. Use revision to prevent overwriting concurrent changes.

Both pull and push may be asynchronous. createStore merges user records by id, keeping the most recently updated record, and replaces bot data with remote bot data. Sync is not triggered by the UI yet.

Open Sincronização in the app and enter the private repository (default: Laud-ai/bea-job-data) and a fine-grained token. The app syncs on startup when the device has a saved token, after local changes, and when the device comes back online. Without a token, it works locally.

The token is kept in localStorage under the dedicated key job_search_token_v1, separate from app data. A token from the previous version is moved from sessionStorage to this key. The repository name is kept in localStorage under job_search_repo_v1. Remover token removes the saved token and stops sync. The token is excluded from backups, exports and sync payloads. Create tokens for only the private data repository, with Contents read and write and an expiration of 90 days or less.

The GitHub adapter reads sync/jobs.json ({ version: 1, jobs: [] }) and sync/replies.json ({ version: 1, replies: [], question: null }). It writes only sync/user-jobs.json, sync/user-choices.json, sync/user-applications.json, sync/user-notes.json and sync/user-questions.json, each shaped as { version: 1, items: [] }. It refuses public repositories. It accepts only fine-grained GitHub tokens, but cannot itself verify which repositories a token can access.

Another remote adapter can implement the same pull and push interface and be passed to createStore. Backups export only known data fields and redact known credentials and GitHub-style tokens. The authentication data is never exported.
