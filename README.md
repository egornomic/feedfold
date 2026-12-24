# feedfold

feedfold is the feed reader I built for myself. Try demo at https://feedfold.com/demo/.

## See feedfold

| Reader | Filters |
| :---: | :---: |
| [![feedfold magazine view populated with demo feeds](docs/screenshots/reader-desktop.png)](docs/screenshots/reader-desktop.png) | [![A feedfold rule that hides matching articles](docs/screenshots/filters-desktop.png)](docs/screenshots/filters-desktop.png) |
| **YouTube article** | **X / Nitter post** |
| [![A YouTube video open in feedfold](docs/screenshots/article-youtube.png)](docs/screenshots/article-youtube.png) | [![An X post open in feedfold](docs/screenshots/article-nitter.png)](docs/screenshots/article-nitter.png) |

## Features

- Supports websites without RSS, Atom, or JSON feeds by extracting repeated entries from webpages, including pages rendered by JavaScript.
- Filters feeds by removing YouTube Shorts or matching words.
- Extracts full article text.
- Installs as a Progressive Web App with a standalone window, home-screen shortcuts, and an offline application shell.
- Supports OpenAI, Anthropic, and Gemini models for custom workflows such as summaries and article fact-checking.
- OPML import/export.
- YouTube account connection with daily subscription sync for the hosted app.
- Lets you read individual feeds and folders in different orders, even in the same queue.

## Set the reading order

Open the menu next to a feed and select **Feed settings → Article order**.
Choose **Oldest first** to follow a discussion from the start. Choose **Newest first**
to see recent posts first. The change applies immediately.

Choose **Use folder order** to follow the folder's setting again. Feeds outside
a folder default to newest first. In a combined queue, Feedfold takes one article
per turn from each folder and each feed with its own order. Saved always shows
the most recent saves first.

## Check why a feed stopped updating

Open **Manage feeds** and filter by **Needs attention**. If you see **Delivery
blocked**, check the account limit shown below the feed. A successful response
from the publisher can still leave your queue unchanged if your account is full.
After you free space, Feedfold retries delivery on the next refresh, even if the
publisher reports no changes.

## Run the macOS desktop app

The Electron app is fully local. It opens no HTTP port, needs no account or hosted backend, and sends application requests through a narrow IPC bridge. SQLite, background refreshes, article extraction, and the bundled headless browser all run inside the app. The hosted version remains available separately.

Install the Apple silicon build with Homebrew:

```sh
brew install --cask egornomic/tap/feedfold
```

For local development, use Node.js 24.18.0 and npm 12.1.0:

```sh
npm run install:profile -- desktop && npm run dev:desktop
```

To build and open the desktop app:

```sh
npm run install:profile -- desktop && npm run build:desktop && npm run desktop
```

To create distributable DMG and ZIP artifacts in `release/`:

```sh
npm run install:profile -- desktop && npm run build:desktop && npm run install:profile -- packaging && npm run desktop:package
```

Packaging consumes the built files in `dist/` and creates unsigned artifacts. macOS receives only an ad-hoc signature, which needs no signing key. Sign or deploy tested artifacts in a separate step; do not rebuild them with release credentials.

### Choose a dependency installation

Use Node.js 24.18.0 and npm 12.1.0. Run `node scripts/install-npm.mjs` once. The script checks the npm archive against its SHA-256 checksum before installation.

| Purpose | Clean install | Available commands |
| :--- | :--- | :--- |
| Server and browser development, tests | `npm run install:profile -- main` | `npm run check`, `npm run dev` |
| Server build | `npm run install:profile -- server` | `npm run build:server`, `npm start` |
| Browser and PWA build | `npm run install:profile -- web` | `npm run build:client`, `npm run build:demo` |
| Desktop development | `npm run install:profile -- desktop` | `npm run typecheck:desktop`, `npm run dev:desktop`, `npm run build:desktop` |
| Desktop packaging | `npm run install:profile -- packaging` | `npm run desktop:package`, `npm run desktop:smoke:packaged` |

To switch profiles, run the install command for the new profile. It uses the profile's committed lockfile and makes its dependencies available at the project root. It also checks the profile and direct dependency versions. To repeat the check, run `npm run verify:dependencies -- main`. Replace `main` with the active profile name.

The main, server, and web profiles exclude Electron tools. The desktop profile includes Electron. The packaging profile includes Electron and the packager. It uses the files built with the desktop profile. Docker installs server build, browser build, and production dependencies in separate stages. The production check rejects development dependencies.

Each profile blocks all known dependency install scripts. An unreviewed install script stops the installation. SQLite and esbuild use prebuilt binaries. The profile installer checks npm registry signatures before it runs the Electron installer. Electron checks its runtime against the checksums in the pinned package. The deployment workflow verifies the Linux packages before the Docker build.

For local browser tests and JavaScript web feeds, run `node scripts/prepare-browser.mjs` after you install the main or server profile. This command requires `unzip` and verifies the Chromium archive before extraction. Repeat it when the Playwright version changes. Docker and the macOS app prepare Chromium automatically.

Desktop data is stored at `~/Library/Application Support/feedfold/feedfold.db`. Provider API keys are encrypted using secure storage in macOS before they enter SQLite. Feed refreshes continue while the app is running; use **feedfold → Quit feedfold** or <kbd>⌘Q</kbd> to stop it completely.

## Check changes before pushing

On macOS, run `npm run hooks:install` once per clone and again after changes to
`scripts/pre-push.sh`. This installs the Git hook for all worktrees in that clone.

When you push a branch, the hook checks its latest commit in a temporary directory.
It audits dependencies, checks types and formatting, runs tests with coverage, and
builds the web app, server, and demo. If the branch changes desktop inputs since
it split from `origin/master`, the hook also builds and tests the development
and packaged Mac apps. A failed check stops the push.

Run `npm run ci` to check the current commit again. Git reuses a successful
result for the same commit. To check uncommitted changes, use `npm run check`.

## Run the web app locally

Use the main dependency installation. Copy `.env.example` to `.env` and run `npm run dev`.
Open `http://localhost:45173/` and choose **Create the first account**. The local
account limit closes registration after that account is created. The server stores
your data in `data/feedfold.db`.

To test YouTube locally, set all three YouTube values in `.env`. Use a separate
development client and key. Register `http://localhost:45173/api/youtube/callback`
as the redirect URI.

## Deploy feedfold.com

Each push to `master` starts a GitHub Actions deployment. GitHub builds, audits,
and tests the Docker image, then sends that image to the DigitalOcean Droplet
if the commit is still the latest on `master`. The deployment
script starts it with `compose.yaml` and checks the public service. Caddy forwards
requests to `127.0.0.1:3000`. The reader runs at `/` and the demo at `/demo/`.

To change registration, edit the mode and account limit in `compose.yaml`.
Use `open`, `invite`, or `closed`. A limit of zero closes registration in every
mode. The server applies the limits in `src/server/service-policy.ts`. The desktop
app runs without these limits.

To change the X feed servers, set `NITTER_BASE_URLS` to a comma-separated
list of Nitter origins before you start Compose. Leave the variable empty to
use the same defaults as the desktop app. Feedfold tries the servers in order.
Each server receives the public handles it fetches. If X does not provide a
playable video, Feedfold sends the public post ID to each server in turn until
one returns a video link. Magazine view also checks videos in nearby posts
before you open them.

Keep YouTube credentials in `/etc/feedfold/youtube.json` on the Droplet.
Compose mounts this file read-only. Use the following format.

```json
{"clientId":"YOUR_CLIENT_ID","clientSecret":"YOUR_CLIENT_SECRET","tokenKey":"YOUR_BASE64_KEY"}
```

Keep a separate protected copy of the 32-byte encryption key. Replacing it
prevents Feedfold from reading existing Google tokens. The encrypted recovery
archive contains the database, image, and Compose settings. It excludes the
credentials and stored YouTube tokens. After a restore, users must reconnect
their YouTube accounts.
