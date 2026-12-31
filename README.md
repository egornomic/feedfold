# feedfold

An RSS reader for blogs, YouTube, X, Telegram, and websites without feeds.

[Try the demo](https://feedfold.com/demo/) · [Use feedfold.com](https://feedfold.com/) · [Self-host with Docker](#self-host-with-docker)

<a href="https://feedfold.com/demo/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.webp">
    <img src="docs/screenshots/reader-light.webp" alt="Try feedfold in magazine view with a photo gallery, a YouTube video and a newsletter">
  </picture>
</a>

## Start reading

On [feedfold.com](https://feedfold.com/), choose **Sign in → Create account**. Paste a link or import an OPML file to start reading.

- Add RSS, Atom, or JSON feeds. On sites without feeds, select a list of posts to follow.
- Add an **X profile** to follow original posts, threads, and quotes with commentary. You can also include replies to others and retweets without commentary. Changes in **Feed settings** apply to future posts.
- To follow one **YouTube channel**, enter its handle or URL. You can do this without signing in to YouTube. Turn on **Include Shorts** to see Shorts in the preview and in your feed. Later changes in **Feed settings** apply to future uploads.
- To sync your subscriptions daily, select **Connect YouTube**. Choose **Hide Shorts** to add a filter to the YouTube folder. You can edit the filter in **Rules**.
- Filter headlines by keyword or skip just the sponsor paragraph.
- In **Settings → Reading**, choose **Balanced** to mix sources or **Chronological** to read by date within each folder.
- **Group related articles** is on by default. Turn it off to read articles, videos, X posts, and commits individually while keeping Balanced order.
- Use **Magazine** for previews or **Grouped** for up to two stories per feed. In **Grouped**, expand **+N related** to see the other headlines or select the feed name to see the full list.
- Open an article and swipe or press <kbd>J</kbd> or <kbd>K</kbd> to read each item in order. Grouped X posts open oldest first. Select the post count to see all titles.
- Press <kbd>Shift</kbd>+<kbd>J</kbd> to mark the rest of the group as read and skip to the next story. Press <kbd>W</kbd> for full text or <kbd>S</kbd> to save.

<details>
<summary>See feedfold on a phone</summary>

<p>
  <a href="https://feedfold.com/demo/articles/9"><img width="32%" src="docs/screenshots/math-mobile.webp" alt="Compare an equation with its LaTeX source"></a>
  <a href="https://feedfold.com/demo/articles/1"><img width="32%" src="docs/screenshots/article-mobile.webp" alt="Zoom in on two photos of the Southern Ring Nebula"></a>
  <a href="https://feedfold.com/demo/articles/6"><img width="32%" src="docs/screenshots/filter-mobile.webp" alt="Reveal a sponsor paragraph hidden by a rule"></a>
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

<!-- macOS release build on Apple silicon with the Node.js and npm versions in package.json
npm run install:profile -- desktop && npm run build:desktop && npm run install:profile -- packaging && npm run desktop:package
-->
