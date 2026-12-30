# Releasing URL Vault

This is the procedure for a release: a version number, a git tag, a GitHub release with the two packages, and the upload to the Chrome Web Store and Firefox AMO. The store forms themselves are described in `store/CHECKLIST.md` (Chrome) and `store/AMO_SUBMISSION.md` (Firefox); this file says when to use them and in which order.

A release is made by hand, from a local checkout. CI only checks; it does not build or publish packages, because the packages need the OAuth client IDs from `.env.local`, which is not in the repository.

## Version numbers

The version has three parts, `MAJOR.MINOR.PATCH`, numbers only, with no leading zeros. Both stores accept this form; Chrome allows each part up to 65535.

- Raise MAJOR when an older build cannot read what the new one writes (a new snapshot format or schema), so every synced device must update together.
- Raise MINOR for new features and for a higher minimum browser version.
- Raise PATCH for fixes.

The version is in three files, which must agree: `manifest.json` (the packages take theirs from it), `package.json` and `package-lock.json`.

Every upload to a store needs a number higher than all earlier uploads to that store. Never reuse a number, also not after a rejected or withdrawn submission: take the next PATCH. A number that was tagged in git is used up too.

## Before a release

Release only from `main`, with a clean working tree, at a commit that is pushed and green in CI.

- All sections of `store/CHECKLIST.md` up to and including "Build verification" are ticked. Sections 1 and 2 (extension key, OAuth clients) are one-time work.
- The manual Firefox checklist in `TESTING.md` section 3 passes on the minimum Firefox version and on a current Firefox, with the package built for this release. Playwright covers Chromium only.
- Google sign-in works on Firefox and Edge without a client secret (`store/OAUTH_SETUP.md` 3c), when sync code or OAuth settings changed since the last release.
- `store/PRIVACY.md` and `docs/privacy/index.html` say the same, and `store/LISTING.md` matches the permissions in the built manifests.
- An update from the last released version keeps an existing vault: install the old package, create a vault, load the new package over it, unlock.

## Release commit

Set the new version in the three files. `npm version` changes `package.json` and `package-lock.json`; `manifest.json` is changed by hand.

```bash
npm version 2.0.1 --no-git-tag-version
```

Write the release notes in a file outside the repository, for the GitHub release and the store forms. They list what users notice, and state clearly when a release cannot be undone or needs all devices to update (see "A bad release").

Run the full check, then commit and push:

```bash
npm run type-check:all
npm run lint
npm test
npm run test:build
npm run test:integration
npm run lint:ff
```

```bash
git commit -am "chore: release 2.0.1"
git push origin main
```

Wait until CI is green on that commit.

## Tag and packages

Tag the release commit and push the tag. The tag name is `v` plus the version.

```bash
git tag -a v2.0.1 -m "URL Vault 2.0.1"
git push origin v2.0.1
```

Build the packages from the tagged commit, with a clean tree and the release client IDs in `.env.local`:

```bash
npm ci
npm run package
```

This writes `url-vault-chrome-<version>.zip` and `url-vault-firefox-<version>.zip` in the repository root (ignored by git). Check both as in `store/CHECKLIST.md` sections 3 and 4: `manifest.json` at the root of the zip with the new version, a real client ID in the Chrome manifest, no `.map` files and no client secret.

Make the source archive for AMO from the same tag:

```bash
git archive --format=zip --output=url-vault-source-2.0.1.zip v2.0.1
```

Build with Node 26, the version CI uses. Note the exact Node and npm versions of the build (`node --version`, `npm --version`); the AMO reviewer needs them, because the reviewer's default environment has an older Node.

## GitHub release

Create the release from the tag, with the two packages attached and the release notes as its text:

```bash
gh release create v2.0.1 url-vault-chrome-2.0.1.zip url-vault-firefox-2.0.1.zip --title "URL Vault 2.0.1" --notes-file path/to/notes.md
```

The packages attached here are the ones uploaded to the stores. Do not rebuild between this step and the uploads.

## Chrome Web Store

Follow `store/CHECKLIST.md` section 7: upload `url-vault-chrome-<version>.zip` to the existing item and submit it for review. For the first release, sections 5 and 6 (privacy policy page, listing assets) come first.

To choose the publishing moment yourself, untick automatic publishing when submitting; after approval there are 30 days to publish, after which the submission needs a new review. A staged rollout is offered only for items with more than 10,000 weekly users.

## Firefox AMO

Follow `store/AMO_SUBMISSION.md`: upload `url-vault-firefox-<version>.zip` as a new version on the add-on's existing page, attach `url-vault-source-<version>.zip`, and paste the build instructions with the release client ID and the Node and npm versions. AMO requires the source for every version, because the code is bundled, and the reviewer's build must give the same files as the package.

## After the release

- When both stores have approved, check that the installed store versions show the new number and unlock an existing vault.
- After the first release: replace `EXTENSION_ID` and the AMO link in `docs/index.html` (`store/CHECKLIST.md` section 5).
- Add a dated entry to `PLAN.md` when the release closes planned work.

## A bad release

Fix forward: release the next PATCH with the fix. That is always possible and is the normal answer.

Both stores can also roll back to the previously approved version, published again under a new, higher number. On Chrome this needs no review and discards pending submissions; on AMO a version can also be disabled, which stops new installs but does not downgrade users who already have it.

A rollback is safe only when the older build can read what the newer one stored. Version 2 writes snapshot envelope format 2, which older builds cannot read, so never roll back across that change: users would be locked out of their vault and their cloud copy. The same holds for any later release that raises the snapshot format or the schema version. State this in the release notes of such a release.

Delete a pushed tag or a GitHub release only when nothing was uploaded to a store under that number.
