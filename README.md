# Vellum

**End-to-end encrypted, Obsidian-style Markdown notes.** Cloud-first sync, zero-knowledge server, works offline, installs as an app on desktop and mobile.

Runs on **Cloudflare Workers** (D1 + R2, free tier is plenty) or **self-hosted with Docker** (SQLite + disk). Both use the same code.

## Features

**Writing**
- Markdown editor (CodeMirror 6) with **live preview**: syntax hides on lines you're not editing, plus clickable checkboxes, inline images and callouts
- Reading view and side-by-side split view
- `[[Wikilinks]]` with autocomplete, `[[note#heading]]`, `[[note|alias]]` and `![[image.png]]` embeds
- Clicking a link to a missing note creates it. Renaming a note **rewrites every link** to it.
- `#tags` (including nested `#a/b`) with a tag browser and autocomplete
- Callouts (`> [!warning]`), tables, task lists, `==highlights==` and frontmatter properties
- Paste or drop images and files. They are encrypted before upload.

**Organising**
- Folder tree with drag-and-drop, pinning, rename/move/delete, and sort by name or recently modified
- Backlinks, outgoing links, outline and word count panel
- Interactive **graph view**: force-directed, filterable, pinch and zoom
- Quick switcher (`Ctrl/⌘ O`), command palette (`Ctrl/⌘ P`), daily notes (`Ctrl/⌘ Alt D`)
- Full-text search with `tag:` and `path:` filters. It runs **locally**, so queries never leave the device.
- Import Markdown files, `.zip` archives or a whole **Obsidian vault** folder. Export everything as a plain Markdown `.zip`.

**Platforms**
- Responsive: three-pane desktop layout, plus a native-feeling phone UI with bottom nav and a formatting toolbar that sits above the keyboard
- Installable PWA that opens offline. Edits made offline sync when you reconnect.
- Light and dark themes, accent colours, font choices

## Security model

```
password ─PBKDF2-SHA256 (600k rounds, in browser)─► 512 bits
                                                    ├─ wrapKey  (never leaves the device)
                                                    └─ authHash (sent to server, re-hashed with PBKDF2 + per-user salt)

vaultKey = random 256-bit AES key, stored on the server only as AES-GCM(wrapKey, vaultKey)
each note / folder / attachment = AES-256-GCM(vaultKey, random IV, AAD = item id)
```

- **Zero knowledge.** The server stores only ciphertext. Titles, folder names, tags, links and attachments are all encrypted. Payloads are padded to 256-byte buckets to hide exact note sizes. The AAD binds each ciphertext to its item id, so the server can't swap items.
- **No password recovery.** Nobody can reset your password, including the operator. Export backups.
- **Password change** re-wraps the vault key only. Notes are not re-uploaded, and other sessions are revoked.
- **Sessions** use `HttpOnly; Secure; SameSite=Strict` cookies. Only the token's SHA-256 is stored server-side. A custom-header check on every mutation adds CSRF protection on top of the cookie settings.
- **Hardening:** strict CSP (no inline scripts, no third-party origins), `frame-ancestors 'none'` and HSTS. Remote images in notes are **blocked** so they can't track you. Prelogin returns enumeration-resistant fake salts for unknown emails. Login and registration are rate limited.
- **On the device:** the vault key is a non-extractable WebCrypto key. Auto-lock (default 15 min) clears it from memory. "Stay unlocked on this device" is opt-in. Local IndexedDB holds only ciphertext.

## Deploy to Cloudflare

```bash
npm install
npx wrangler login
npm run cf:db:create                 # copy the printed database_id into wrangler.toml
npx wrangler r2 bucket create vellum-blobs
npm run deploy                       # builds, applies D1 migrations, deploys
```

Then open `https://vellum.<your-subdomain>.workers.dev` and create your account.

Configure in `wrangler.toml` → `[vars]`:

| Var | Default | Meaning |
| --- | --- | --- |
| `REGISTRATION` | `first` | `first` = only the first account can sign up (personal vault). `open` = anyone (multi-user service). `closed` = nobody. |
| `MAX_STORAGE_MB` | `1024` | Per-user quota (encrypted bytes) |

Add a custom domain in the Cloudflare dashboard under Workers → your worker → Domains & Routes.

## Self-host with Docker

```bash
docker compose up -d --build         # serves on 127.0.0.1:8787
```

WebCrypto only works over **HTTPS** (or `localhost`), so put it behind TLS. To use the bundled Caddy for automatic certificates, set your domain in `Caddyfile`, then run:

```bash
docker compose --profile https up -d --build
```

Cloudflare Tunnel and Tailscale Serve also work. Data lives in the `vellum-data` volume (`/data/vellum.db` plus encrypted blobs). Back up that volume. It contains only ciphertext.

Environment variables: `REGISTRATION`, `MAX_STORAGE_MB`, `PORT` (8787), `DATA_DIR` (/data), `TRUST_PROXY` (use `X-Forwarded-For` for rate limiting), `COOKIE_SECURE` (set `false` only for plain-http localhost testing).

## Develop

```bash
npm install
npm run dev            # Vite on :5173 + Node API on :8788 (SQLite in ./data)
npm run dev:worker     # build + run the real Workers runtime locally (wrangler dev, local D1/R2)
npm run typecheck
node scripts/api-test.mjs http://localhost:8788   # API integration test
```

Layout:

```
server/src/app.ts      Hono API (shared by both runtimes)
server/src/worker.ts   Cloudflare entry (D1 + R2)
server/src/node.ts     Docker/Node entry (node:sqlite + filesystem)
migrations/            SQL schema (used by wrangler and by the Node server)
web/src/lib/crypto.ts  All client-side cryptography
web/src/lib/vault.ts   Auth, unlock, offline-first store and sync engine
web/src/lib/editor-ext.ts  Live preview, wikilink/tag completion
web/src/components/    React UI
```

### Sync protocol

Every item has a server `version` and a per-user monotonic `seq`. Clients push changes as `{id, baseVersion, data}`. The server applies a change only if `baseVersion` matches, using a conditional `UPDATE`. Otherwise it returns the current server copy. On a conflict the server copy wins the id, and the local edit is kept as a `… (conflict <time>)` note, so nothing is lost. Clients pull with `GET /api/sync?since=<seq>`.
