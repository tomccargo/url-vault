# Chrome Web Store — Submission Checklist

Work through this top to bottom before uploading the ZIP.

---

## 1. One-time setup (do once, before registering OAuth apps)

- [ ] Upload a first draft of `url-vault-chrome-<version>.zip` to the dashboard (unpublished), copy its public key into `CHROME_EXTENSION_KEY` in `.env.local`
      (see `store/OAUTH_SETUP.md` Step 1)
- [ ] Note the stable extension ID from `chrome://extensions` (it must equal the dashboard item ID)

---

## 2. OAuth credentials (requires pinned extension ID)

- [ ] Google Cloud project created, Google Drive API enabled
- [ ] OAuth 2.0 client created (Chrome Extension type, extension ID entered)
- [ ] `VITE_GOOGLE_CLIENT_ID` set in `.env.local`
- [ ] OAuth 2.0 Web application client created with the allizom (Firefox) and chromiumapp.org (Edge, Brave) redirect URIs
- [ ] `VITE_GOOGLE_CLIENT_ID_FIREFOX` set in `.env.local` (no client secret anywhere)
- [ ] `npm run build` completes with no ⚠ warnings about missing client IDs
- [ ] Options → Sync → Test Connection succeeds for Google Drive
- [ ] Google sign-in retested on Firefox and on Edge without a client secret, including the silent refresh after a browser restart (`store/OAUTH_SETUP.md` 3c and Step 4). If Google refuses the exchange for the "Web application" client type, switch to another client type; never bundle a secret

---

## 3. Build verification

- [ ] `npm run type-check` — zero errors
- [ ] `npm run lint` — zero warnings
- [ ] `npm test` — all unit tests pass
- [ ] `npm run test:build` — builds both targets and checks them: no source maps, no client secret (`GOCSPX-`), valid manifests
- [ ] `dist/chrome/manifest.json` contains a real Google client ID (not a placeholder); this prints `true` without showing the ID
      ```bash
      node -e "const m=require('./dist/chrome/manifest.json'); console.log(!!m.oauth2 && m.oauth2.client_id.endsWith('.apps.googleusercontent.com'))"
      ```

---

## 4. Package

- [ ] `npm run package` — builds and creates `url-vault-chrome-<version>.zip` and `url-vault-firefox-<version>.zip` (version from `manifest.json`)
- [ ] Verify ZIP structure:
      ```bash
      unzip -l url-vault-chrome-<version>.zip | head -20
      ```
      Must have `manifest.json` at the root (not inside a `dist/` folder)
- [ ] ZIP contains no `.map` files, no `node_modules/`, no `src/`, no `.git/`

---

## 5. Privacy policy

- [ ] GitHub Pages enabled: repo Settings → Pages → Source: `main` branch, `/docs` folder → Save
- [ ] Replace `EXTENSION_ID` in `docs/index.html` with the real CWS extension ID (available after first upload)
- [ ] Replace the AMO link in `docs/index.html` once the AMO listing exists
- [ ] Verify privacy policy is live: `https://tomccargo.github.io/url-vault/privacy/`
- [ ] Test URL in a private browser window (no login required)

---

## 6. Store listing assets

- [ ] Store icon: `public/icons/icon-128.png` (128×128) ✅
- [ ] At least 1 screenshot captured at 1280×800 or 640×400 px
- [ ] Promotional tile created at 440×280 px (optional but recommended)

---

## 7. CWS Developer Dashboard

- [ ] Developer account created at https://chrome.google.com/webstore/devconsole
- [ ] One-time $5 registration fee paid
- [ ] New item → upload `url-vault-chrome-<version>.zip`
- [ ] All automatic validation errors resolved
- [ ] **Store listing tab** — paste from `store/LISTING.md`:
  - [ ] Name: URL Vault
  - [ ] Short description
  - [ ] Detailed description
  - [ ] Category: Productivity
  - [ ] Screenshots uploaded
  - [ ] Promotional tile uploaded (440×280)
- [ ] **Privacy tab**:
  - [ ] Privacy policy URL entered
  - [ ] "Does not collect or use user data" — answer accurately per `store/PRIVACY.md`
  - [ ] Sync data use justification: encrypted file stored in user's own cloud account
  - [ ] Limited Use certification checked; the privacy policy carries the Limited Use statement
- [ ] **Permissions tab** — paste justifications from `store/LISTING.md`
- [ ] Distribution: All regions, Public listing
- [ ] Submit for review

---

## 8. After submission

- Review takes 1–3 business days (sometimes longer for new accounts).
- Common rejection reasons for this type of extension:
  - Missing or inaccessible privacy policy URL
  - `tabs` permission flagged — use the justification in `store/LISTING.md`
  - Unclear sync data use — reference the encrypted AppData folder explanation
- Every update requires incrementing `"version"` in `manifest.json` and uploading a new ZIP.
- The first release with the review fixes of 2026-12-30 writes snapshot envelope format 2, which older versions cannot read. Say in the release notes that every browser that syncs the vault needs this version, and that a backup exported by it cannot be restored by an older one.
