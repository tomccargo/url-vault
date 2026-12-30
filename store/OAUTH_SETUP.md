# OAuth Setup Guide (dual-browser)

One-time setup required before the extension can use cloud sync, covering both
browser targets (Chrome and Firefox) and the Chromium browsers without
`getAuthToken` (Edge, Brave and others).
All client IDs go into `.env.local` (gitignored, never committed).

```bash
cp .env.example .env.local
# then edit .env.local
```

## Quick reference — pinned identities

| Item | Value |
|---|---|
| Chrome extension ID | from the public key in `CHROME_EXTENSION_KEY` — see Step 1 |
| Chromium redirect URL (Edge, Brave) | `https://<CHROME_EXTENSION_ID>.chromiumapp.org/` |
| Firefox extension ID (`gecko.id`) | `url-vault@tomccargo.github.io` |
| Firefox redirect URL | `https://ca0f8cffed2b4f0f85cbd6fa890cba509576e1f2.extensions.allizom.org/` |

The Firefox redirect hostname is the **hex-encoded SHA-1 of the extension ID**
(Firefox source: `toolkit/components/extensions/child/ext-identity.js`). Recompute
with:

```bash
node -e "console.log(require('crypto').createHash('sha1').update('url-vault@tomccargo.github.io','utf8').digest('hex'))"
# ca0f8cffed2b4f0f85cbd6fa890cba509576e1f2
```

⚠ The gecko ID is changeable until the first AMO submission; after that it is
permanent. If you change it, recompute the hash and update every redirect URI
registered below. Confirm the URL by running `browser.identity.getRedirectURL()`
in the extension console — that value is authoritative.

---

## Step 1 — Pin the Chrome extension ID

The extension ID must be stable before you register OAuth clients, because the
Chrome Extension client and the Chromium redirect URI are tied to it. The store
item owns the key; an unpacked build gets the same ID when its manifest carries
the item's public key.

Follow Chrome's documented way to keep a consistent ID
(https://developer.chrome.com/docs/extensions/reference/manifest/key):

- Run `npm run package` and upload `url-vault-chrome-<version>.zip` to the
  Chrome Web Store Developer Dashboard as a new item, without publishing it.
- In the item's **Package** tab, click **View public key**. Copy the text between
  the `BEGIN PUBLIC KEY` and `END PUBLIC KEY` lines and join it into one line.
- Put that line into `.env.local`:
  ```
  CHROME_EXTENSION_KEY=MIIBIjANBgkqhk...
  ```
  `manifestEnvPlugin` writes it into the Chrome manifest as `"key"`. The root
  `manifest.json` has no `"key"`, and `npm run package` leaves it out of the
  Chrome zip, because the store item already carries its key.
- Run `npm run build:chrome`, load `dist/chrome/` unpacked in `chrome://extensions`
  and check that the extension ID equals the dashboard's item ID.

The public key is not secret, but it stays in `.env.local` so that forks do not
build with this item's ID. Never commit a private key (`*.pem`); the build does
not need one.

---

## Step 2 — Pin the Firefox extension ID

Nothing to generate: the ID is declared in the manifest, not derived from a key.
The chosen ID is:

```json
"browser_specific_settings": {
  "gecko": { "id": "url-vault@tomccargo.github.io" }
}
```

`manifestEnvPlugin` adds this block to the Firefox build only. The derived
redirect URL is in the quick-reference table above; it is deterministic from the
ID alone, so OAuth registration can proceed **before** the Firefox build exists.

---

## Step 3 — Google Drive OAuth clients

One Google Cloud project, **two OAuth clients**: Chrome keeps
`chrome.identity.getAuthToken` (manifest `oauth2` block); Firefox, Edge, Brave
and other Chromium browsers without `getAuthToken` use an authorization code +
PKCE flow via `launchWebAuthFlow` with a Web application client.

### 3a. Project + API (once)

1. Go to https://console.cloud.google.com/
2. Create a project (e.g. "URL Vault") or use an existing one.
3. **APIs & Services → Library** → search "Google Drive API" → Enable it.
4. Make sure the OAuth consent screen is configured with the
   `https://www.googleapis.com/auth/drive.appdata` scope.

### 3b. Chrome client (getAuthToken)

1. **APIs & Services → Credentials → Create Credentials → OAuth 2.0 Client ID**
   - Application type: **Chrome Extension** (formerly "Chrome App")
   - Item ID: paste your extension ID from Step 1
2. Copy the generated **Client ID** (ends in `.apps.googleusercontent.com`).
3. Paste it into `.env.local`:
   ```
   VITE_GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com
   ```

This must be a Chrome Extension client, and a different client from the one in
3c. The scope `https://www.googleapis.com/auth/drive.appdata` is already declared
in `manifest.json`. The AppData folder is private to the extension — users cannot
see it in their Drive UI, and no other app can access it.

### 3c. Web client for Firefox (auth code + PKCE)

1. **Credentials → Create Credentials → OAuth 2.0 Client ID**
   - Application type: **Web application**
   - Name: "URL Vault Web auth"
   - Authorized redirect URI:
     ```
     https://ca0f8cffed2b4f0f85cbd6fa890cba509576e1f2.extensions.allizom.org/
     ```
2. Copy the Client ID into `.env.local`:
   ```
   VITE_GOOGLE_CLIENT_ID_FIREFOX=123456789-def.apps.googleusercontent.com
   ```
3. Do not copy the client secret anywhere. The token exchange at
   `https://oauth2.googleapis.com/token` sends the `code_verifier` and no
   `client_secret`. "Desktop app" type clients are not an option: they only allow
   loopback/`localhost` redirects, not the allizom URL.

> **Retest required (2026-12-30):** since the review fixes of 2026-12-30 the extension sends no client secret at all. A note of 2026-07-03 recorded that the Web application code exchange succeeds with PKCE and no secret, but the current build has not been tested against Google yet. Before release, sign in on Firefox and on Edge (Step 4) and check that the silent refresh works too. If Google refuses the code exchange for the "Web application" client type without a secret, the remedy is another client type that Google accepts as a public client for these redirect URIs, never a bundled secret: a secret in a shipped extension is public.

⚠ A client secret that was ever built into a package (any zip or `dist/` folder
that left your machine) is public. Rotate it in the Google console: open the Web
client under **Credentials**, add a new secret, then disable and delete the old
one. `npm run test:build` fails when a build contains a Google client secret
(`GOCSPX-`).

### 3d. Chromium redirect URI (Edge, Brave and others)

Edge and other Chromium browsers that do not implement `getAuthToken` use the
same Web application client as Firefox, through `launchWebAuthFlow`. Their
redirect URI is derived from the Chrome extension ID of Step 1.

1. Open the Web application client from 3c under **Credentials**.
2. Under **Authorized redirect URIs**, add:
   ```
   https://<CHROME_EXTENSION_ID>.chromiumapp.org/
   ```
   with the extension ID from Step 1. Save.
3. Confirm the value in the browser: in Edge, open the extension's service
   worker console and run `chrome.identity.getRedirectURL()`.

---

## Step 4 — Build and verify

```bash
npm run build
# should print no ⚠ warnings about missing client IDs
```

1. Load `dist/chrome/` as an unpacked extension in `chrome://extensions` (or `dist/firefox/` in `about:debugging`).
2. Open Options → Sync, and click **Test Connection** (or **Connect & Sync**).
3. A successful connection confirms both the OAuth credentials and the runtime permission grant are working.
4. Repeat in Edge with the unpacked Chrome build to check the Chromium redirect URI.

On Firefox and Edge, which sign in without a client secret, also restart the browser and sync again: the stored refresh token must give a new access token without a sign-in window. See the retest note in 3c.
