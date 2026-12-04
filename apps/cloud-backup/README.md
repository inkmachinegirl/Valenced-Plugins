# Satou's Cloud Backup

The server behind Plugin Exporter's **Authorize with Discord** / **Back up to cloud** /
**Restore from cloud**. A free Cloudflare Worker (`worker.js`) with one KV namespace. Each Discord
account gets one backup, replaced on every upload.

- Sign-in is Discord's own Authorize screen (as in CloudSync and Decor), `identify` scope only:
  the server learns your Discord ID and username, nothing else, and throws Discord's access
  token away right after.
- The plugin gets its own random sign-in token; the server keeps only its SHA-256 hash.
- Whoever runs the server can read the backups in its KV (they hold plugins' settings). Plugin
  Exporter leaves its own settings, which hold the sign-in token, out of every backup.

## One-time setup (all in the browser, about 10 minutes)

### 1. The Discord app

1. Open <https://discord.com/developers/applications>, **New Application**, name it
   `Satou's Cloud Backup` (this name is what people see when they authorize).
2. **OAuth2** page: copy the **Client ID**. Press **Reset Secret** and copy the **Client Secret**
   (keep it private, it only goes into Cloudflare in step 3).
3. Leave this tab open: the redirect is added in step 4, once the worker has an address.

### 2. The worker

1. Sign up at <https://dash.cloudflare.com/sign-up> (the free plan is enough).
2. **Workers & Pages** → **Create** → **Start with Hello World** → name it `satou-cloud-backup` →
   **Deploy**. Its address looks like `https://satou-cloud-backup.<you>.workers.dev`.
3. **Edit code**, replace everything with the contents of `worker.js`, **Deploy**.

### 3. Storage and settings

1. **Storage & Databases** → **KV** → **Create** a namespace called `BACKUPS`.
2. Back on the worker: **Settings** → **Bindings** → **Add** → **KV namespace**: variable name
   `BACKUPS`, namespace `BACKUPS`.
3. **Settings** → **Variables and Secrets** → **Add**:
   - `DISCORD_CLIENT_ID`, type **Text**: the Client ID.
   - `DISCORD_CLIENT_SECRET`, type **Secret**: the Client Secret.
4. **Deploy** if it asks.

### 4. Connect them

1. In the Discord app's **OAuth2** page, **Redirects** → **Add Redirect**:
   `https://satou-cloud-backup.<you>.workers.dev/callback` (your worker's address + `/callback`),
   then **Save Changes**.
2. Open the worker's address in a browser. It should show `{"service":…,"clientId":"<your Client
   ID>"}`.
3. Put that address (no `/` at the end) in `CLOUD_URL` in
   `plugins/plugin-exporter/js/cloud.ts`, bump the plugin's version and publish.

## Deploying with Wrangler instead

`wrangler.toml` is here too: `npx wrangler kv namespace create BACKUPS`, put the printed id and
the Client ID in `wrangler.toml`, `npx wrangler secret put DISCORD_CLIENT_SECRET`,
`npx wrangler deploy`.

## Limits

- Backups up to 5 MB; one upload a minute per account (Cloudflare's free KV allows 1,000 writes a
  day in total).
- Sign-ins last a year.

## API

| Request | Answer |
|---|---|
| `GET /` | `{ service, clientId }` |
| `GET /callback?code=…` | `{ token, user: { id, username } }` |
| `GET /backup` (Bearer token) | the backup, `X-Updated-At` header; 404 if none |
| `PUT /backup` (Bearer token) | `{ ok, updatedAt, size }` |
| `DELETE /backup` (Bearer token) | `{ ok }` |
| `POST /logout` (Bearer token) | `{ ok }` |
