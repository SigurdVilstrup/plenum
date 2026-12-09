# Public update feed (plenum.sh)

Anyone should be able to update Plenum without a GitHub account. The desktop app
reads a **generic** electron-updater feed:

**Base URL:** `https://plenum.sh/updates/`

## Release automation

On each `v*` tag, [`.github/workflows/release.yml`](../.github/workflows/release.yml):

1. **Mac** (`macos-latest`): signed + notarized `.dmg` + updater `.zip` / `.blockmap` + `latest-mac.yml`
2. OTA survival smoke — packaged launch, updater in asar, Mac feed + payload + blockmap — fails the job before publish if self-heal would break
3. A **publish** job collects Mac artifacts, creates the GitHub Release, and FTPs the public feed into `FTP_UPDATES_DIR`

Public releases are **macOS-only**. Windows and Linux are build-from-source (see README). Tag CI no longer runs a Windows pack job; full `npm test` still runs on `release-mac`. Do not restore `release-win` by habit.

Local preflight (required before tagging): `npm run release:check` — see [`.agents/skills/plenum-release/SKILL.md`](../.agents/skills/plenum-release/SKILL.md). The point is not “asar looks fine”; it is **never ship a build that cannot update itself**.

### GitHub Actions secrets

| Secret | Example | Notes |
| --- | --- | --- |
| `FTP_SERVER` | `ftp.example.com` | Host only |
| `FTP_USERNAME` | `…` | |
| `FTP_PASSWORD` | `…` | |
| `FTP_UPDATES_DIR` | `public_html/updates/` | Remote folder served as `https://plenum.sh/updates/` (trailing slash) |
| `CSC_LINK` / `CSC_KEY_PASSWORD` | Mac Developer ID | Mac job only |
| `APPLE_API_*` / `APPLE_TEAM_ID` | Notarization | Mac job only |

Add secrets under **Repo → Settings → Secrets and variables → Actions**.

### Files landed on the server

| File | Role |
| --- | --- |
| `latest-mac.yml` | Mac manifest electron-updater reads |
| `Plenum-*-mac.zip` (+ `*.blockmap`) | Mac in-app update payload |
| `Plenum.dmg` | Stable first-install link for the landing page |
| `Plenum-<ver>*.dmg` | Versioned DMG copy |

### Frozen leftovers (not published)

Older Windows feed files may still exist on the server (`latest.yml`, `Plenum-Setup.exe`, blockmaps). FTP uses `dangerous-clean-slate: false`, so publish does **not** scrub them. Product surfaces no longer link to them; they will not advance. Deleting them is a manual ops step outside normal release.

## Landing page vs updates

The landing page is `site/index.html`. [`.github/workflows/site.yml`](../.github/workflows/site.yml) FTPs `site/` to the web root whenever `site/**` changes on `main`. It needs one more secret, `FTP_SITE_DIR` (e.g. `public_html/`, the parent of `updates/`, trailing slash). It only syncs files it uploaded, so `updates/` is never touched.

- **plenum.sh/** — marketing + Download → `Plenum.dmg` (macOS). Windows/Linux point at README from-source sections.
- **plenum.sh/updates/** — feed the app polls (`latest-mac.yml` + payloads)

## What’s new (release notes)

In-app notes come from `releaseNotes` inside `latest-mac.yml` (not from GitHub’s
`generate_release_notes` body). On each tag, CI runs `git log` subjects through
[`electron/release-notes.mjs`](../electron/release-notes.mjs): keep only
`feat` / `fix` / `perf` (prefixes kept in the feed), drop version-only and
other commits. The desktop app’s `notesText` keeps those prefixes in updater
state; Settings / Close & update strip to plain descriptions at display time.
After a real Close & update, a one-shot sticky toast lists **feat** items only
(“New features in …”) so people can try what shipped — not fixes or perf.

## App config

Default in `electron/updates.mjs`:

```js
{ provider: 'generic', url: 'https://plenum.sh/updates/' }
```

`package.json` → `build.publish` uses the same generic URL so feed paths resolve correctly.

Override with `PLENUM_UPDATE_FEED_URL` if needed.
