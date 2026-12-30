# Firefox AMO Submission Guide

This document describes the requirements and steps for submitting URL Vault to the Mozilla Add-ons (AMO) directory. 

Because URL Vault is built using TypeScript, React, and Vite, its production code is transpiled and minified. Mozilla policies require developers to submit the original source code alongside the compiled package for review.

---

## 1. Submission Overview

1. **Format**: Firefox MV3 event page background + React options page + React sidebar UI.
2. **Distribution**: Upload the packaged extension zip (`url-vault-firefox-<version>.zip`, made by `npm run package`) as the main file.
3. **Source Code**: Upload a separate zip containing the source code (`url-vault-source-<version>.zip`) in the "Source code submission" section of the developer dashboard.

Run `npm run lint:ff` (Mozilla's `web-ext lint` on `dist/firefox/`) before every upload. One warning is expected, see "Data collection permissions" below.

---

## 2. Data collection permissions

New AMO listings must declare their data collection in
`browser_specific_settings.gecko.data_collection_permissions`
(https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/).
`manifestEnvPlugin` in `vite.config.ts` writes this into the Firefox manifest:

```json
"data_collection_permissions": {
  "required": ["none"],
  "optional": ["bookmarksInfo"]
}
```

`required: ["none"]` because the extension transmits nothing by default: the vault stays in IndexedDB on the device, and there are no analytics, telemetry or crash reports.

`optional: ["bookmarksInfo"]` because of the optional Google Drive sync. When the user turns sync on in Options, the extension uploads the vault (bookmark URLs, titles and folder names) to the AppData folder of the user's own Google Drive. The upload is encrypted with the user's password before it leaves the device, and the developer receives nothing, but the data does leave the extension, so it is declared. `bookmarksInfo` is Mozilla's category for bookmark URLs, names and folder names. The Google OAuth tokens are not listed: they are exchanged only with Google to authorize access to the user's own Drive, and are not collected by the extension.

Firefox 140 and later (desktop) shows the built-in consent. An optional data type is not granted by default; the extension must request it with `permissions.request({ data_collection: ['bookmarksInfo'] })` from the user's action that turns sync on, and must not sync without the grant.

The build keeps `strict_min_version` at 128 (Tailwind CSS 4 needs Firefox 128). Firefox 128 to 139 does not know the key: it shows the manifest warning "An unexpected property was found" and installs the extension, and `web-ext lint` reports `KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION` as a warning. On those versions the built-in consent does not exist, and Mozilla asks for a consent experience of the extension's own. URL Vault's is the sync opt-in: sync is off after install and starts only after the user picks Google Drive in Options, which also asks for the Google Drive host permission. The extension requests `data_collection` only on Firefox 140 and later, decided from the user agent, because `permissions.request()` must be the first await of the user action; a Firefox that rejects the key gets the request again without it. Before every sync, restore from cloud and key recovery it checks the grant with `browser.permissions.getAll()`: when the result has a `data_collection` key, `bookmarksInfo` must be in it, otherwise the sync stops with `DATA_CONSENT_REQUIRED` (`src/platform/data-consent.ts`). If AMO review asks for more, the alternative is to raise `strict_min_version` to 140.0.

---

## 3. Generating the Source Archive

Package the source files from a clean checkout of the release commit, so the archive holds only tracked files. `git archive` leaves out everything that is not committed, including `.env.local`, `node_modules/`, `dist/`, zips and keys:

```bash
git archive --format=zip --output=url-vault-source-<version>.zip HEAD
```

This works the same on Windows, macOS and Linux. Before uploading, list the archive and check that `.env.local` is not in it:

```bash
unzip -l url-vault-source-<version>.zip | grep -i "env"   # only .env.example may appear
```

---

## 4. Reproducible Build Instructions (for Reviewers)

The Google OAuth client ID of the Web application client (`VITE_GOOGLE_CLIENT_ID_FIREFOX`) is injected into the code at build time from `.env.local`, which is not in the source archive. A build from `.env.example` therefore differs from the uploaded package in exactly that string. The client ID is not a secret (it is visible in any installed copy), so give it to the reviewer in the notes below, and they get an identical build.

Provide the following text in the **"Information for Reviewers"** field on the AMO submission form, with the client ID filled in:

```
This extension is built using Vite, TypeScript, and React. Below are the steps to reproduce the build from the uploaded source archive:

1. System Prerequisites:
   - Node.js 26 (the release was built with <output of node --version>)
   - npm 11 (the release was built with <output of npm --version>)

2. Unpack the Source Archive:
   unzip url-vault-source-<version>.zip -d url-vault-source
   cd url-vault-source

3. Install Dependencies:
   npm ci

4. Environment Setup:
   cp .env.example .env.local
   Then set this line in .env.local (the public OAuth client ID of the release build):
   VITE_GOOGLE_CLIENT_ID_FIREFOX=<the release client ID>

5. Build the Firefox Extension:
   npm run build:ff

6. Verification:
   The build outputs to the 'dist/firefox/' directory. Its files are identical to the uploaded package. Without step 4's client ID, the build differs only in that string inside the JavaScript bundles, and Google Drive sync does not work.
```

## 5. Environment Variables Note

Vite replaces environment variables at build time. For production, the Web application client ID (`VITE_GOOGLE_CLIENT_ID_FIREFOX`) is embedded in the code. No client secret is used or embedded: the sign-in is authorization code + PKCE (see `store/OAUTH_SETUP.md`). Reviewers do not need valid OAuth credentials to compile the extension; the placeholder values from `.env.example` are enough to verify the build process.
