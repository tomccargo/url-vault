# Privacy Policy — URL Vault

*Last updated: 2026-12-30*

This Privacy Policy describes how URL Vault ("the Extension") handles your
information. URL Vault is a browser extension for Google Chrome, Mozilla Firefox
and other Chromium-based browsers that stores bookmarks in an encrypted private
vault.

---

## What data the Extension collects

The Extension stores the following data that you explicitly provide:

- **Bookmark URLs and titles** — the web addresses and page titles you save to
  your vault.
- **Folder names and structure** — the folder hierarchy you create to organize
  your bookmarks.

No other personal data is collected. The Extension does not collect your
browsing history, identity, location, or any data beyond what you actively add
to the vault.

---

## How data is stored

All vault data is encrypted on your device before being saved anywhere.

- **Encryption algorithm:** AES-256-GCM (authenticated encryption).
- **Key derivation:** PBKDF2-SHA256 with 600,000 iterations (OWASP 2024
  recommendation). The encryption key is derived from your password and exists
  only in the Extension's memory while the vault is unlocked.
- **Local storage:** The encrypted vault is stored in your browser's IndexedDB.
  It is never written to disk in plaintext.
- **Memory & Caching:** For session persistence across background context suspensions,
  the raw key bytes are cached in the browser's `chrome.storage.session` (which
  is memory-backed, never written to disk, and automatically cleared when the
  browser is closed). All plaintext data, cached key bytes, and in-memory keys
  are cleared immediately when you lock the vault or the auto-logout timer expires.
- **Google sign-in tokens (only when cloud sync is on):** On Google Chrome, the
  browser's own identity service manages the Google token; the Extension does
  not store it. On Firefox, Microsoft Edge and other browsers where the Extension
  signs in to Google itself, the short-lived access token is kept in
  `chrome.storage.session` (memory-backed, cleared when the browser closes), and
  the refresh token that keeps the connection alive is stored on disk in the
  browser's extension storage (`chrome.storage.local`). The refresh token is not
  encrypted with your vault password. It grants access only to the Extension's
  private AppData folder in your Google Drive, which holds only the encrypted
  vault.

**If you forget your password, your data cannot be recovered.** There is no
password reset mechanism and no copy of your key on any server.

---

## Cloud sync (optional)

Cloud sync is entirely optional and disabled by default.

When you enable sync, the Extension:

1. Compresses the vault data (gzip) and re-encrypts it with your password.
2. Uploads the encrypted binary blob to your personal cloud storage:
   - **Google Drive:** stored in your account's private AppData folder, which
     is accessible only to this Extension — it does not appear in your Drive
     file list and no other app can access it.

The developer has **no access** to your cloud storage and cannot read your data.
The encrypted blob cannot be decrypted without your password.

---

## Data sharing and third parties

The Extension does **not** share your data with any third parties.

When sync is enabled, the Extension communicates only with these Google hosts:

- `www.googleapis.com` (Google Drive API) — to store and retrieve your encrypted
  file in your own Google Drive account.
- `accounts.google.com` — the Google sign-in and consent page, where you allow the
  Extension to use its AppData folder.
- `oauth2.googleapis.com` — to obtain, refresh and revoke the sign-in tokens.

These communications occur only when you explicitly trigger a sync, auto-sync runs, you sign in, or you test a connection. No data is sent to any developer-controlled server at any time.

---

## Use of Google user data (Limited Use)

The Extension requests only the `drive.appdata` scope, which gives access to its
own AppData folder in your Google Drive and to nothing else in your Drive. It
uses that access only to store and retrieve your encrypted vault. The data is
not transferred to anyone, is not used for advertising, and is not read by any
person.

URL Vault's use of information received from Google APIs will adhere to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies),
including the [Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use)
requirements.

---

## Analytics and telemetry

The Extension collects **no analytics, no telemetry, and no crash reports.**
It makes no network requests except to the Google hosts above when you enable the sync feature.

---

## Data deletion

- **Local data:** Uninstalling the Extension removes all data stored in
  IndexedDB. You can also use Options → Reset to wipe the vault before
  uninstalling.
- **Cloud data:** Disconnect sync in Options → Sync to remove the Google tokens
  the Extension stores and revoke them with Google. To delete the remote copy,
  you can clear the extension's data from Google Drive settings (Manage Apps →
  URL Vault → Delete hidden app data).

---

## Changes to this policy

If this policy changes materially, the updated version will be published at the
same URL and the "Last updated" date will be revised. Continued use of the
Extension after a policy change constitutes acceptance of the new policy.

---

## Contact

For questions about this privacy policy, open an issue at the project's
[GitHub repository](https://github.com/tomccargo/url-vault).
