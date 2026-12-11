# Security

## Reporting a vulnerability

Email the maintainer via the address on the [GitHub profile](https://github.com/SigurdVilstrup), or open a **private** GitHub security advisory on [SigurdVilstrup/plenum](https://github.com/SigurdVilstrup/plenum/security/advisories/new).

Please do **not** file ordinary public issues for undisclosed vulnerabilities, and do not put secrets, tokens, or private keys in issues or pull requests.

## What this project is

Plenum is a local Mac desktop app. It runs git and lane processes on your machine. Packaged builds pull updates from the public feed at `https://plenum.sh/updates/`.

## Feedback

Plenum has no feedback server. In-app feedback becomes a public GitHub issue on `SigurdVilstrup/plenum`, filed one of two ways:

- If the GitHub CLI (`gh`) is signed in, Plenum runs `gh api` as that user.
- Otherwise, Plenum opens a prefilled new-issue page in your browser, and nothing is sent until you submit it there.

The issue holds your comment, the label of the element you pointed at, and app version, OS, architecture, Electron version, locale and window size. A screenshot is never uploaded. It stays in `~/.plenum/feedback/` for you to attach by hand, and Plenum deletes it after a week. Do not paste credentials or private keys into feedback.

## Local secrets

- Copy `.env.example` to `.env` for local overrides. `.env` is gitignored.
- Never commit signing certificates, FTP credentials, or API keys. CI uses GitHub Actions secrets (see [`docs/updates-feed.md`](docs/updates-feed.md)).
