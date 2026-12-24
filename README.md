# feedfold

An RSS reader for blogs, YouTube, X, Telegram, and websites without feeds.

[Try the demo](https://feedfold.com/demo/) · [Use feedfold.com](https://feedfold.com/) · [Self-host with Docker](#self-host-with-docker)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.webp">
  <img src="docs/screenshots/reader-light.webp" alt="Five unread stories in magazine view, with subscriptions organized into folders">
</picture>

*The Palace burned down in 1974. [What’s playing there on Friday?](https://feedfold.com/demo/articles/all?q=Palace)*

## Start reading

On [feedfold.com](https://feedfold.com/), choose **Sign in → Create account**. Paste a link, import an OPML file, or connect YouTube to sync your subscriptions daily.

- Add RSS, Atom, or JSON feeds. On sites without feeds, select a list of posts to follow.
- Hide YouTube Shorts, filter headlines by keyword, or skip just the sponsor paragraph.
- Press <kbd>J</kbd> or <kbd>K</kbd> to move between articles, <kbd>W</kbd> for full text, and <kbd>S</kbd> to save.

<details>
<summary>See feedfold on a phone</summary>

<p>
  <img width="32%" src="docs/screenshots/search-mobile.webp" alt="Search results for Palace grouped by publication">
  <img width="32%" src="docs/screenshots/article-mobile.webp" alt="An article in dark mode">
  <img width="32%" src="docs/screenshots/filter-mobile.webp" alt="A rule to hide sponsored posts">
</p>
</details>

## Self-host with Docker

This setup keeps registration closed. The included Compose file is for feedfold.com.

For remote access, replace `http://localhost:3000` with your HTTPS address and point your reverse proxy at `127.0.0.1:3000`.

```sh
git clone https://github.com/egornomic/feedfold.git && cd feedfold
docker build -t feedfold .
docker run -d --name feedfold --init --restart unless-stopped -p 127.0.0.1:3000:3000 -v feedfold-data:/data --security-opt seccomp=./.docker/playwright-seccomp.json -e FEEDFOLD_PUBLIC_ORIGIN=http://localhost:3000 feedfold
docker exec feedfold node dist/server/manage-accounts.js create-owner reader
```

Open [localhost:3000](http://localhost:3000/) or your domain. Sign in as `reader` with the printed password, then change it in **Settings → Account**.

Back up the `feedfold-data` volume before upgrading. It contains your SQLite database.

---

On Apple silicon, the [macOS app](https://github.com/egornomic/feedfold/releases/latest) runs locally without a server or account.

<!-- macOS release build on Apple silicon with Node.js 24.18.0 and npm 12.1.0
npm run install:profile -- desktop && npm run build:desktop && npm run install:profile -- packaging && npm run desktop:package
-->
