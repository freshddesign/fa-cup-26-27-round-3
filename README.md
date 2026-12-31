# sportmapz: FA Cup third round 2026/27

## Publish (about 10 minutes)
1. On GitHub create a new public repository, e.g. `fa-cup-26-27-round-3`, with the main branch called `main`.
2. In the repository open **Settings > Pages** and set **Source** to **GitHub Actions** (not "Deploy from a branch").
3. Upload everything in this folder, including the hidden `.github` folder.
   If `.github` does not upload, choose **Add file > Create new file**, type `.github/workflows/deploy.yml` as the name and paste the file's content.
4. Open the **Actions** tab. The first run fetches the current tables and publishes the map at
   `https://freshddesign.github.io/fa-cup-26-27-round-3/`.
5. In WordPress add a Custom HTML block:

```html
<iframe src="https://freshddesign.github.io/fa-cup-26-27-round-3/" title="FA Cup third round map"
  style="width:100%;height:80vh;min-height:560px;border:0;border-radius:12px"
  allow="fullscreen" allowfullscreen loading="lazy"></iframe>
```

## Daily table positions
`.github/workflows/deploy.yml` runs once a day (06:17 UTC, 1 to 11 January). It reads the five league tables from ESPN's public feed,
saves `data/standings.json` and republishes the map. Each club's position freezes at the kick-off of its own tie.
To update at any other time: **Actions > Update table positions and publish the map > Run workflow**.
If the feed fails, the last good positions stay on the map and GitHub e-mails you.
The feed is free and needs no key, but it is not an officially documented service, so it can change without notice.

## Driving distance and time
`drive` in `data/fa-cup-r3.json` holds the km and minutes by car from the away club's stadium to the match stadium, without traffic.
The first publish run also downloads the road line for each trip into `data/routes.json` (32 requests, once, to the OSRM demo server run by FOSSGIS).
Visitors never call that server. Until a line is there, the map draws a simple arc. To refresh a line, delete it from `routes.json`.

## Adding facts and links
Open `data/facts.txt` on GitHub, click the pencil, add a line under the tie and press **Commit changes**. The map republishes itself in a minute or two.

```
[lei-wig]
- A plain fact.
- A fact with a [link](https://www.example.com) in it.
- LEI: A fact with the Leicester badge next to it.
```

The same `[text](https://...)` links also work in `tie` and in the story texts in `data/fa-cup-r3.json`.

## Editing the rest
Fixtures, TV and stories are in `data/fa-cup-r3.json`:
- `matches`: `kickoff` (UK time in January is `+00:00`), `tv` (TV channels and streaming platforms; empty = "Not live in the UK"), `free` (1 = free to air), `headline`, `tie`, `stories`
- `teams`: division, colours, stadium, coordinates, `route` (previous rounds). `feed` is the club's name in the ESPN tables.

`focusZoomIn` (how far a selected tie zooms in) and the speeds for the flights and the tour are at the top of `js/app.js`.
