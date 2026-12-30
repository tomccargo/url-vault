# Chrome Web Store — Listing Copy

Copy-paste ready for the CWS Developer Dashboard.

---

## Extension name

```
URL Vault
```

---

## Short description (≤ 132 characters)

```
Private encrypted bookmarks with hierarchical folders and optional Google Drive sync.
```

*(85 characters)*

---

## Detailed description

```
URL Vault is a private bookmark manager that keeps your URLs encrypted and organized.

🔒 AES-256-GCM encryption — your bookmarks are encrypted with a password you control. Your bookmarks are never stored or transmitted unencrypted. The encryption key is derived locally using PBKDF2-SHA256 (600,000 iterations) and never leaves your device.

📁 Hierarchical folders — organize bookmarks into nested folders with drag-and-drop reordering. Set an active folder for quick capture. Open all bookmarks in a folder as tabs in your open browser window with a single click.

⚡ Instant capture — right-click any page to add it to your vault, or use the toolbar button. Bookmarks queued while the vault is locked are added automatically on next unlock.

☁️ Optional cloud sync — sync your encrypted vault snapshot to your own Google Drive account. Only you can decrypt it. Sync uses Last-Write-Wins merge so your bookmarks stay consistent across devices.

🔑 Auto-lock — the vault locks automatically after a configurable idle timeout. No plaintext is retained in memory after lock.

✨ Features:
• AES-256-GCM + PBKDF2-SHA256 (600k iterations) encryption
• Nested folder hierarchy with drag-and-drop
• Multi-select with Ctrl-click and Shift-click: open, move or delete many items at once
• Instant tab capture (active tab URL + title)
• Right-click context menu support
• Open folder as tabs (with optional inter-tab delay)
• Google Drive AppData sync (your data, your account)
• Auto-logout timer
• Side panel or popup window mode
• Export / import encrypted snapshot
• Password change with automatic cloud re-sync

Your bookmarks never leave your device unencrypted. The developer has no access to your data. When sync is on, the Google sign-in tokens are kept in the browser's extension storage; see the privacy policy.
```

---

## Category

**Productivity**

---

## Language

English

---

## Single-purpose statement

*(Required by CWS policy — paste into the "single purpose" field if prompted)*

```
URL Vault's single purpose is to store and organize bookmarks in an encrypted
private vault. Cloud sync is a supporting capability that serves the same
purpose on multiple devices.
```

---

## Permission justifications

*(Paste each justification into the corresponding field during submission)*

| Permission | Justification |
|-----------|---------------|
| `storage` | Uses chrome.storage.local for the app window geometry and the side-panel preference and, when Google Drive sync is on in browsers without `getAuthToken` (Firefox, Edge, Brave), the Google refresh token. Uses chrome.storage.session (memory only) to cache the session key, the locked-capture queue and the Google access token across service worker restarts. Preferences and the encrypted vault live in IndexedDB. |
| `tabs` | Required to (1) query the currently active tab to capture its URL and title when adding a bookmark, (2) open bookmarks in new tabs, and (3) open all bookmarks in a folder as tabs, in an open browser window whose private-browsing state matches (a new window only when none is open). |
| `activeTab` | Captures the active tab's URL and title for instant bookmark creation when the user clicks the toolbar button or the "+" button inside the vault. |
| `contextMenus` | Adds an "Add to Private Bookmarks" right-click context menu item on pages and links. This is opt-in and can be disabled in Preferences. |
| `alarms` | Drives the auto-logout timer by running a periodic check for inactivity, and schedules the background sync 30 seconds after a change when Google Drive sync is on. Necessary because background scripts can be suspended by the browser. |
| `notifications` | Displays a browser notification when a bookmark is queued because the vault is locked (e.g. after a right-click save while the vault is not yet unlocked). |
| `sidePanel` | Allows the vault to open in the browser's side panel as an alternative to the popup window. Opt-in in Preferences (the extension requires Chrome 116 or later). `chrome.sidePanel.setPanelBehavior` is called on startup to configure the toolbar icon behavior. |
| `identity` (optional) | Required for the Google Drive sign-in. Chrome uses `chrome.identity.getAuthToken`; Chromium browsers without it (such as Edge and Brave) use `chrome.identity.launchWebAuthFlow` with an authorization code + PKCE flow and `chrome.identity.getRedirectURL`. Requested at runtime only when the user explicitly enables cloud sync in Options. |
| `https://www.googleapis.com/*` (optional host) | Allows the extension to call the Google Drive API to upload and download the encrypted sync file stored in the user's private AppData folder. Requested at runtime only when the user enables Google Drive sync. |

---

## Screenshots (to capture)

Minimum 1, up to 5. Required size: **1280×800** or **640×400** px. PNG or JPEG.

| # | Scene | Why it matters |
|---|-------|----------------|
| 1 | Vault unlocked — folders and bookmarks visible | Core value proposition |
| 2 | Lock screen / first-run password setup | Highlights privacy focus |
| 3 | Folder row with hover actions visible | Shows feature richness |
| 4 | Options page — Sync section with provider picker | Demonstrates cloud sync |
| 5 | Several rows selected, with the selection bar and context menu | Power user feature |

Tip: Use Chrome DevTools device mode (Ctrl+Shift+M) and set dimensions to 1280×800,
then screenshot the full page.

---

## Promotional tile

**440×280 px** PNG — shown in CWS search results.

Suggested content:
- Extension name "URL Vault" in large type
- A lock or vault icon
- Tagline: "Private encrypted bookmarks"
- Dark or neutral branded background

Tools: Figma, Canva, or any image editor.

---

## Store icon

**128×128 px** — `public/icons/icon-128.png` ✅ already exists.
