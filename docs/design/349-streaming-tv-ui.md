# Design: streaming-style TV interface (#349)

> **Status (2026-12-02).** The owner approved the mockups on 2026-12-01 ("looks good"). The top navigation
> (§3.1, #353) and the My Reel tab (§3.8, #358) are built, and so are, as the default since #415 (`?next=0` brings back the previous Home), the TV row engine (#354, §3.4 and
> §4), the focus card (#355, §3.5 and the hover card in §5), the billboard (#171, §3.2), the category tiles and page (#356, §3.3 and §3.6), the Shows and Movies tabs (#357, §3.7), the server feed (§7.2, #175, which the new Home reads), the categories API (§7.3, #351) and badges with the Top 10 (§7.4, #352); the rest isn't yet. When a part ships, FEATURES.md and ARCHITECTURE.md describe it and this note keeps what's
> still open.

Epic #349 · sub-issues #350–#360, plus #171, #173 and #175 from the older browse epic (#176).

## 1. Goals

The owner photographed a streaming app on their TV and asked for that interface in Reel. This epic brings
Reel's TV experience to that look and behaviour, and adapts it to desktop and phones where it fits. Reel
keeps its own name, logo, palette (ARCHITECTURE A82) and content. The reference app's name, logo, fonts and
artwork appear nowhere in the product.

What changes, in the order a viewer meets it:

1. **Top navigation:** profile on the left, a search icon and pill tabs in the centre, the Reel logo on the right.
2. **Billboard:** a large rounded card with full-bleed artwork, the title's logo art, one metadata line and
   badge chips.
3. **Category tiles** under the billboard, and a **category page** behind each tile.
4. **Rows of portrait posters**, with a red progress bar in Continue watching.
5. **Every row takes the screen.** On TV the page isn't free scrolling: it snaps from row to row, and the
   focused card is always the first one in its row.
6. **The focused card is a landscape card** with the backdrop, logo art, a tagline and a badge. Its metadata
   line and synopsis sit under the row.

Not in this epic: the player, Live TV's own page (#278), Search, Discover, Requests and Settings pages. They
keep their layouts and only get the new top navigation.

## 2. What exists today

| Piece | Today | In this epic |
|---|---|---|
| Top bar (#281) | Logo left, links beside it, search / downloads / account on the right | Rebuilt (§3.1, #353) |
| Home hero (#281) | Full-bleed billboard under a see-through bar, text title, Play and More info | Becomes the billboard card (§3.2, #171) |
| Rows (#281) | Scroll containers; focus moves across the screen; Continue watching is landscape | TV row engine with snapping (§3.4, §4, #354); portrait everywhere |
| Preview card (#172, #281, #301) | Opens over the focused or hovered tile after 450 ms; neighbours slide aside (A87) | TV: the fixed landscape focus card (§3.5, #355). Desktop: same behaviour, new content |
| Home data | `GET /home` (continue watching, recently added, per-library rows) plus `browseLanes` for one film library; IPTV rows fetched apart | One server-built feed (§7.2, #175) |
| Continue watching / Next up (#135), My List (#139) | In review (PRs #334, #340) | Rows of the feed |
| Artwork | Posters, backdrops, trailers (#302). Logo art and taglines are in the API (#350) but no page shows them | §7.1, #350 |
| Genres | Library genres in `browse.rs` lanes; IPTV genres from the provider and TMDB (#239) | Merged categories (§7.3, #351) |
| Title details | A page change (`Item`, `VodMovie`, `VodSeries`) | Pop-over, unchanged plan (#173); on TV a two-column card (§3.9, #424) |

## 3. Screens (TV, 1920×1080)

Sizes are in rem. On TV 1 rem is 1.25 vw (24 px at 1080p), as in `app.css`. The mockups in
[`349-streaming-tv-ui/`](349-streaming-tv-ui/) are the reference for proportions; where a number here and a
mockup disagree, the mockup wins.

### 3.1 Top navigation (#353)

![Top navigation states](349-streaming-tv-ui/tv-nav-states.jpg)

- **Left:** the profile avatar with a caret. OK opens the account menu (profile, settings, admin, sign out).
- **Centre:** search icon, then pill tabs: **Home · Shows · Movies · Live TV · Discover · My Reel**.
  The count of active requests and downloads sits on My Reel (§3.8).
- **Right:** the Reel logo. It isn't a focus stop.
- **States.** Key focus on a tab: white pill, dark text. The current page's tab while focus is elsewhere: grey
  pill. Both can show at once, when focus has moved to another tab. With a mouse there is no focus, so the
  current tab is the white pill and hover is a light grey pill.
- **Keys.** Left / Right move along profile, search and tabs. OK opens the focused tab; moving focus alone
  doesn't navigate, because a page load per passed tab is too slow on a TV. Down returns to the page.
- On a category page the tabs give way to the category name (§3.6).
- On Shows and Movies (and their category pages and browsers) the **source switch** sits between My Reel and
  the logo (§3.7, #434). Right from My Reel enters it; each segment is a stop.
- Height `--topbar-h` (4.25 rem), side gutter `--gutter` (3 rem), pill height 2.3 rem.

### 3.2 Home billboard (#171)

![Home, focus in the navigation](349-streaming-tv-ui/tv-home-billboard.jpg)

- A rounded card (radius 1.1 rem) from gutter to gutter, 30 rem tall, directly under the navigation. The
  category tiles and the first row's title show below it.
- **Artwork:** the backdrop, full-bleed, with a bottom and left scrim for the text. The best one known: the library
  copy's image, then TMDB's (#416, ARCHITECTURE A135). A title with only the IPTV provider's picture is not
  featured (#436, A142); with no title to feature there is no billboard and the page starts with the tiles.
- **Bottom-left:** the title's logo art (at most 46% of the card's width, 9 rem tall), or the title in text
  when there is no logo. Under it one metadata line: `Movie · Drama · 2025 · 2h 8m · [PG-13]`
  (`Show · Drama · 2022 · 3 Seasons · [TV-MA]` for series).
- **Bottom-right:** up to three badge chips (§7.4): "Recently added", "#2 in Movies", "Because you watched …".
- **Rotation (#442):** up to five featured titles, a new one every 6 s, with pager dots top-right; the dot of
  the title on screen is a small bar that fills until the next one (a scaled bar, transform only; no fill
  with reduced motion). A key press on the billboard holds it about one interval and the bar stops; resting
  there with focus does not. Titles come from the feed (§7.2).
- **Focused:** a white outline, and Play / More info / My List buttons appear under the metadata line.
  Left / Right move between the buttons, OK activates. Left from Play and Right from My List go to the
  previous and next title (#442).

![Home, billboard focused](349-streaming-tv-ui/tv-home-billboard-focus.jpg)

- No trailer playback in the billboard on TV. Reel's trailers are YouTube embeds (A89), which are too heavy
  for webOS inside a browse page.

### 3.3 Category tiles (#356)

![Home, a category tile focused](349-streaming-tv-ui/tv-home-tiles.jpg)

- A row of rounded dark tiles, 10.4 × 5.6 rem, radius 0.9 rem, from `GET /categories` (§7.3): genres with
  enough titles across the library and IPTV, plus Quick watch, Top rated and New on Reel.
- **Lettering.** Each label is set in one of nine CSS styles (wide caps, condensed heavy, extended, stacked,
  script, two-line, italic, serif, mono). The server sends a style key per tile; the client owns the CSS.
  The styles use the Inter variable font already in the bundle plus system faces and `transform: scaleX()`.
  No tile images and no font downloads. The script style falls back to an italic serif where the device has
  no script face.
- **Fit (#435).** A label never runs past its tile: when it is too wide for one line, a label of several words
  goes on two ("SCIENCE / FICTION", "ACTION & / ADVENTURE") and a single word takes a smaller size step. The
  widths are estimated from the letters in `lettering` (`lib/tiles.ts`), not measured on the page.
- **Focus:** white outline. Like every horizontal list on TV, the focused tile sits in the first slot and the
  row slides under it.
- OK opens the category page.

### 3.4 Rows (#354)

- **Portrait posters** in every row: 12 rem wide, 2:3, radius 0.5 rem, 0.5 rem apart. Continue watching moves
  from landscape tiles to posters; an episode in progress shows its series poster.
- **Progress bar:** 0.26 rem, along the poster's bottom edge, `--accent` on a grey track.
- **Row title:** 1.15 rem bold above the row. The title of the row below the focused one is dimmed.
- **Source mark:** a small "IPTV" label on a poster only when the title isn't in the library.
- A row ends in a "See all" card when the feed gives it a destination.

![Home with rows, focus in the navigation](349-streaming-tv-ui/tv-home-rows-nav.jpg)

### 3.5 The focus card (#355)

![Home, a row focused](349-streaming-tv-ui/tv-home-row-focus.jpg)

- The first slot of the focused row is a **landscape card**: the posters' height (18 rem), 16:9 (32 rem wide),
  white focus border. A sliver of the previous poster shows at the left edge.
- **On the card:** the backdrop; the logo art bottom-left (title text when there is none); the TMDB tagline as
  a short quote; one badge bottom-right (rank, "Top rated", or the rating: "★ 7.9 on TMDB"). Reel has no
  awards data, so the badge is a rating or a rank. In Continue watching the progress bar runs along the bottom.
- **Under the row,** in a slot of fixed height (8.6 rem): the metadata line (with "1h 16m left" when in
  progress) and up to three lines of synopsis.
- **Keys:** OK opens the title (the pop-over from #173 once it exists, the title page until then); in Continue
  watching OK resumes. The Play key plays from any card. The yellow key adds to or removes from My List,
  registered in the colour-key legend (#134).

### 3.6 Category page (#356)

![Category page](349-streaming-tv-ui/tv-category.jpg)

- Route `/category/{slug}`. The header is the accent bar and the category name on the left, the logo on the
  right. No tabs.
- The page is rows from `GET /categories/{slug}/rows`, in the same row engine: the first row is focused on
  entry.
- Back returns to Home with focus on the tile it came from.

A series in the first slot, with a rank badge and a previous card peeking:

![Category page, a series focused](349-streaming-tv-ui/tv-category-show.jpg)

### 3.7 Shows and Movies tabs (#357)

The same structure as Home, filtered by type (`GET /home/feed?type=show|movie`): billboard, tiles, snapped rows,
library and IPTV titles together. Today's grids, filters and sorting stay reachable through "See all" cards and
an "All movies" / "All shows" tile.

As built (A131): the tabs are `/shows` and `/movies`; a tile opens the category page of the tab's type at
`/movies/category/{slug}`; the existing browsers moved to `/movies/all` and `/shows/all`, reached by the first
tile (one press Down from the billboard on TV) and by New on Reel's "See all" (sorted by date added). Genre
rows' "See all" opens the category page of the type, because merged genre names don't match the browsers'
genre filters.

![Source switch in the top bar](349-streaming-tv-ui/tv-source-switch.jpg)

**Source switch (#434, A143).** A three-segment pill, **All · My library · IPTV**, in the top bar between My
Reel and the logo, for people with both a library and IPTV titles of the tab's kind. It filters the whole
page (`source=library|iptv` on the feed and categories): billboard, tiles, rows, Top 10 and Continue watching,
and a title in both plays the chosen copy. One choice per tab, stored with the browsers' own (`/shows/all`),
which show it too; All there means the browser's default and All picked there returns to the tab.

- **Keys.** Up from the page reaches the current tab; Right past My Reel onto the switch; Left / Right move
  between segments and Left from All returns to My Reel. OK selects; moving across loads nothing. Down
  returns to the page, to the first stop when the source changed.
- **Look.** Segments 2 rem high in a dark pill with a thin border; the chosen one is white with dark text;
  key focus adds the white ring of the tabs. As built the pill is a little smaller than drawn so it fits a
  1920 bar beside My Reel's count.
- **Fit.** The pill's width is measured against the room between the tabs and the logo (on load, resize and
  when a category's name replaces the tabs). Where it doesn't fit it becomes one "All ▾" button with a
  menu, so the bar never wraps and the tabs stay centred.
- **Phone.** Full-width segments above the billboard (and above a category page's rows).
- **Empty.** A source with nothing of the kind, or a category with nothing from it, says so and offers
  "Show all".

### 3.8 My Reel (#358)

One personal tab with rows for My List (#139), Continue watching (#135), Requests and Downloads. Each row ends
in "See all", which opens the existing page.

### 3.9 Title card on TV (#424)

The title sheet scrolled as one column, so moving down to the buttons pushed the picture off screen. On TV
the title is a two-column card instead: **picture left, information right** (the owner's pick, mockup B).
Desktop and phones keep the sheet. As built (A141):

![A film as it opens](349-streaming-tv-ui/tv-title-film.jpg)

![A series after Right, Down, Down](349-streaming-tv-ui/tv-title-series.jpg)

- **The card:** 72.5 × 40.8 rem (1740 × 980 px, about 90 % × 91 % of the screen), centred over the dimmed
  page. The same card is used for the pop-over (#173) and for a title route opened directly on TV (then over
  the title's own art, covering the top bar). Sizes live in `TITLE_CARD` (`lib/titleCard.ts`) and reach the
  CSS as variables on the card, so the two never disagree.
- **Left column (29.2 rem, 700 px), never moves:** the picture, 16:9 across the column and fading into the
  card (its width step from `coverArtWidth`, A140, measured once on mount); a chip with the source
  (*Library* / *IPTV*) and the kind; the title in text, at most two lines, 2.5 / 2 / 1.6 rem by length; the
  metadata line (library titles add genres); the rating chips on one line (the ones that fit); **Play** or
  **Resume** across the column; then every other action as a labelled button in rows of three (From the
  beginning, Watch together, Trailer, Mark watched, My List, Report a problem, Add to library, See downloads,
  as the title has them). Icons show
  only on toggles (My List, Mark watched). With many actions the information starts higher over the
  picture's faded part instead of scrolling; the title with the most actions fits at 1920×1080.
- **Right column, full height, the one that moves:** the overview (with the director and writers, `dir="auto"`
  for Arabic) and the audio / subtitle / version choices; for a series the season chips and the episode list;
  Cast; then everything the sheet had below: About, File & streams, the IPTV notice and reviews. Nothing was
  dropped. *More like this* waits for #397.
- **Movement:** the right column moves by transform (`glide`, 220 ms) so the focused item is fully visible
  with a 1.6 rem margin, moving as little as possible; its first item brings it back to the very top. The
  cast strip moves sideways the same way. Positions are measured once per layout (after content changes,
  a resize or fonts loading), never on a key press. No scroll container, nothing behind the card moves, no
  blur. A season with more than 30 episodes mounts a window of 40 rows around focus (§8); rows have a fixed
  height (6.2 rem), so the list is placed without measuring.
- **Keys:** the card opens on Play. Up / Down move inside a column; Left / Right inside a row of buttons, the
  season chips or the cast. Right from the end of a left row enters the right column on the item it last
  focused (the overview the first time); Left from the first item of a right row returns to the left button
  last focused. A held arrow moves at most one step per 120 ms. OK on an episode plays it, OK on a cast
  member opens their page. Back closes the card and focus returns to the tile that opened it (A118).
- **Magic Remote:** the pointer focuses what it rests on without moving the column; the wheel moves it.


### 3.10 Search on TV (#483)

On the owner's photo of a streaming TV app's search: an **on-screen keyboard left, results right**. The old
page put a text box above the results, and Up from the results landed on it and opened the TV's system
keyboard. Phones and desktop keep the text box. Approved mockups first, then as built (A156, A157):

![Mockup: results, a card focused](349-streaming-tv-ui/tv-search-mockup.jpg)

![Mockup: the Arabic layout](349-streaming-tv-ui/tv-search-mockup-arabic.jpg)

![As built, mock data](349-streaming-tv-ui/tv-search-built.jpg)

- **Left column (17.6 rem), never moves:** the query line (the caret follows the text's direction), then
  space · delete · language, then six keys a row: a–z and 0–9, or the Arabic letters in alphabetical order
  right to left (28 letters + ء آ أ إ ؤ ئ ة ى). The language is remembered per device
  (`reel.search.kbLang`). Under it, recent searches (empty box) and genres, a list that scrolls on its own.
- **Right column:** *Recommended for you* (Home feed titles, without Continue watching and My List) while
  nothing is typed; then Titles (library and IPTV), People (first when they have library titles), Episodes and
  Not in your library, five posters a row, three episodes, six people. The grid scrolls on its own; the line
  under it names the focused title and its details, so the posters carry no captions.
- **Keys:** OK on a key types; results follow as you type (as before). Right from the keyboard's right edge
  enters the results on the card last focused there; Left from the first column returns to the last key
  (outlined while focus is in the results). Up/Down never cross between the two. Up from the top row of
  results, or from the keyboard's top row, goes to the top bar. Back from the results returns to the
  keyboard; Back from the keyboard leaves Search. A real keyboard and the remote's number keys type too;
  a real keyboard's Backspace deletes while there is text. OK on a result opens the title pop-over (#173).

## 4. Focus model and motion (TV)

The owner's description: "It's not free scrolling, every row takes the screen. The screen snaps to each row.
It takes the whole screen and the preview is always on the first item."

**Vertical: stops.** A page is a list of stops. On Home: billboard, tiles, row 0, row 1, … On a category page:
row 0, row 1, … Up and Down move one stop.

| Focus on | What the screen shows |
|---|---|
| Navigation or billboard | Navigation, billboard, tiles, the first row's title |
| Tiles | Navigation, tiles, the first row (no landscape card), the top of the second row |
| Row *k* | Navigation (or the category header), row *k* with its landscape card and detail slot, the dimmed title and poster tops of row *k + 1* |

The billboard and tiles leave the screen when focus enters the rows; the navigation stays. Up from row 0 goes
to the tiles, then the billboard, then the navigation.

**Horizontal: the first slot.** In a row, focus never moves across the screen. Left / Right change which title
is in the first slot, and the row slides under it. Each row remembers its position, so coming back to a row
shows the title it was left on. There is no wrap-around.

**Back.** From a row or the tiles: jump to the top of the page (billboard, focus on it). At the top: today's
behaviour. On a category page: back to Home, focus on the tile.

**One card, fixed in place.** Because the focused slot is always the same place on screen, the landscape card
is a single element that doesn't move: the rows slide under it and only its content changes. Nothing is
resized or re-laid-out when focus moves.

**Geometry is a pure function**, in the style of `lib/previewGeometry.ts` (A87), with unit tests:

```
cardX(i, f)  = i <  f : gutter − (f − i) · (posterW + gap) + peek      (previous cards, mostly off-screen)
               i == f : gutter                                         (hidden under the focus card)
               i >  f : gutter + cardW + gap + (i − f − 1) · (posterW + gap)
rowY(r, f)   = top + (r − f) · rowH + (r > f ? detailH : 0)            (focused row r == f sits at top)
```

All positions are applied with `transform: translate(…)`. There are no scroll containers on TV, and no
`getBoundingClientRect` while moving.

**Motion.**

| Movement | Animation |
|---|---|
| Row step (Left / Right) | Posters translate 220 ms `--ease-part`. The focus card's text swaps at once |
| Focus card artwork | The backdrop and logo are requested after focus rests 150 ms, decoded, then fade in over 150 ms. Until then: a plain `--bg-2` fill and the title in text |
| Snap (Up / Down) | The page translates 260 ms `--ease-part`; the detail slot fades in over 150 ms after it lands |
| Held arrow | At most one step per 120 ms; animations are cut short (the next step starts from the target position), and no artwork loads until the key is released |
| Tab pill | No movement; background and colour change at once |

Only `transform` and `opacity` animate. No blur, no animated shadows, no `backdrop-filter` (A7, A82).

## 5. Desktop

![Desktop Home](349-streaming-tv-ui/desktop-home.jpg)

- Same navigation, billboard, tiles and portrait rows. The page scrolls normally: no snapping.
- The billboard's buttons are always visible.
- Rows scroll sideways as today (arrows, wheel, drag). The **hover card** keeps the #301 behaviour: it opens in
  place after the dwell, neighbours slide aside, and a panel under it holds Play, My List, More info, the
  metadata line and two lines of synopsis. It gets the new content: logo art, tagline, badge.
- Keyboard users on desktop keep today's spatial navigation and the same card; snapping is for TV mode only.
- Below 1100 px the tabs collapse into the existing "Browse" menu.

![Desktop category page](349-streaming-tv-ui/desktop-category.jpg)

## 6. Phone (#359)

| Home | Category page |
|---|---|
| ![Phone Home](349-streaming-tv-ui/phone-home.jpg) | ![Phone category page](349-streaming-tv-ui/phone-category.jpg) |

- The bottom bar stays (A47). The top shows the logo, search and the profile.
- The billboard is a tall card: logo art centred at the bottom, metadata line, up to two chips, and Play and
  My List buttons across its width.
- Tiles are smaller and swipe sideways. Rows are portrait posters, three and a bit across. A tap opens the
  title; nothing expands.

## 7. Data and API

Everything a screen shows comes from one feed response plus image URLs. Focusing a title makes no request.

### 7.1 Artwork (#350)

- A shared table keyed by kind + TMDB id holds the **logo path**, **tagline** and a **backdrop path**, with a
  fetched-at time. The library, IPTV and Discover read the same row.
- Logo choice from TMDB images: the metadata language, then English, then no language; PNG before SVG; the
  best-voted; aspect ratio between about 1.2 and 7.
- Library titles get it during enrichment (`append_to_response=images`, no extra request). Titles enriched
  earlier and IPTV titles are filled by a paced worker, like the trailer backfill (A89): one request per
  second, only for titles the feed shows, asked again after 30 days when TMDB had nothing.
- `logo_url` and `tagline` are added to `ItemSummary` / `ItemDetail`, the VOD DTOs and Discover. Logos are
  served through the remote image cache (A33) as PNG with their transparency.

### 7.2 Feed (#175)

`GET /home/feed?type=all|movie|show` returns, for the signed-in user:

```
{ billboard: [Title × ≤5],
  tiles:     [{ slug, label, style }],
  rows:      [{ id, kind, title, items: [Title × ≤20], see_all? }],   // first 4 rows
  next?:     cursor }                                                  // the rest, paged
Title = { key, source: "library" | "iptv" | "both", item_id?, vod_id?, kind, title, year,
          genres (≤2), runtime_s | seasons, content_rating, rating, overview (≤240 chars), tagline?,
          poster_url, backdrop_url?, logo_url?, progress?, remaining_s?, in_list,
          badges: [{ kind, label }], play?, alt_play? }
Play  = { source: "library" | "iptv", id, vod_kind?: "movie" | "episode", series_id?,
          position_s?, season_no?, episode_no? }
```

- **Ids, not paths.** A title carries `item_id` / `vod_id` + `kind` for its page and a `play` target for the
  player, not server-built `href` / `play_href`. The web client already builds every link from ids
  (`itemHref`, `playHref`, `vodHref`, `vodPlayHref`), with hash routing on TVs and path routing elsewhere, and
  the rest of the API returns ids too. `play` resumes where the user left off (Continue watching), else starts
  the library copy (a show's first episode), else the IPTV one; `alt_play` is the other source's copy. An IPTV
  series whose episodes were never listed has no `play`: open the title. A row's `see_all` is
  `{ to: "category", slug }` or `{ to: "my_list" }`.

- Rows: Continue watching / Next up (#135), My List (#139), Because you watched …, Top 10 this week, New on
  Reel, then genre rows. Library and IPTV titles are mixed; a title in both shows once (`source: "both"`,
  matched with the title identity from #139) and plays the library copy.
- Built on the server and cached per user for 60 s; a watch-state or My List change drops that user's entry.
- The existing `GET /home` stays until the old Home is removed.

### 7.3 Categories (#351)

- `GET /categories`: tiles in order (the user's most-watched genres first, then by size). Library and IPTV
  genre names are merged ("Science Fiction" and "Sci-Fi" are one tile). Three computed collections: Quick
  watch (films up to 100 minutes), Top rated, New on Reel.
- `GET /categories/{slug}/rows`: for a genre, rows of films, series, top rated, new, by decade, and pairs with
  another genre that has at least 6 titles in common. Rows have 6 to 20 titles; a title appears in at most two
  rows of a page.

### 7.4 Badges and Top 10 (#352)

| Badge | Rule |
|---|---|
| `rank` "#2 in Movies" | Position in this server's Top 10 over 7 days (distinct viewers, then plays, library and IPTV together). With fewer than 10 watched titles, TMDB weekly trending titles that are in the catalog fill the list |
| `new` "Recently added" | Added in the last 14 days |
| `because` "Because you watched …" | Came from TMDB recommendations for a title the user finished |
| `top_rated` "Top rated" | Rating 8.0 or more with at least 50 votes |
| `rating` "★ 7.9 on TMDB" | The default badge of the focus card when nothing above applies (#138) |
| `new_episodes` "New episodes" | A series with unwatched episodes added in the last 14 days |

A title carries at most three, in this order. No provider calls; TMDB trending is cached for a day.

### 7.5 Migrations and decision rows

Only #350 needs a migration (the artwork table). Migration numbers and ARCHITECTURE decision-row numbers are
assigned when implementation starts, from `main` as it is after the PRs in review have merged, so parallel
branches don't collide. Decisions to record then: the TV snap focus model, the shared TMDB artwork table, the
server-built feed, and CSS lettering for tiles.

## 8. TV performance budget and browser floor

The floor is unchanged: Chromium 68 (webOS 5), Chromium 63 (Tizen), the `check:chromium68` guard, and the
rules in `ui.css`: no flex `gap`, no `aspect-ratio`, no `inset`, no `clamp()`, no `:focus-visible`.
The mockup CSS uses some of these for speed of drawing; production CSS must not.

| Measure | Budget | How |
|---|---|---|
| Row step and snap | 30 fps or better on the webOS TV | Transforms only; `will-change` only while moving |
| Input to movement | Under 100 ms | No request and no layout read on a key press |
| DOM | At most 3 rows mounted (previous, focused, next), about 10 cards per row | Windowed by the row engine |
| Images | Posters 342 px wide; focus-card backdrop 780 px; billboard 1920 px (the card is 1776 px on a 1920×1080 TV, #416); title card the step that covers its art as drawn (1920 px for today's 1390 px card, #429); logos up to 500 px | Sized URLs from the image cache; the billboard's step comes from `TV_METRICS` × `devicePixelRatio`, never the original; nothing larger is decoded |
| Artwork while a key is held | None requested | 150 ms rest before loading |
| Feed | First response under 300 ms on the server, under 60 KB compressed | Cached per user; rows after the fourth are paged |
| Home first paint on TV | Under 2 s after the app shell | Billboard and first row from the first feed page |
| Memory | No growth after 10 minutes of browsing | Rows unmount; image elements are reused |

#360 measures these on the webOS TV, the Google TV app and, if available, Tizen, and records the numbers in
STATUS.md.

## 9. Phasing

| Wave | Tickets | Notes |
|---|---|---|
| 1 (parallel) | #350 artwork · #175 feed, #351 categories, #352 badges · #353 navigation, #358 My Reel · #354 row engine | Server and client start together; the row engine is built against mock fixtures |
| 2 | #355 focus card · #171 billboard · #356 tiles and category page | Need the row engine and the feed shape |
| 3 | #357 Shows and Movies tabs · #359 phone · #173 details pop-over | |
| 4 | #360 device pass | Needs the TVs |

Each ticket is one PR with tests, Playwright checks in mock mode (desktop, phone, 1920×1080 with arrow keys),
the `check:chromium68` guard and its docs. The first PR that changes Home puts the new Home behind the route
until wave 2 is complete, so `main` is never half old and half new on the TV.

The new Home was built behind `?next=1` and became the default in #415, when the owner asked for it after
waves 1 to 3. `?next=0` keeps the previous Home reachable until wave 4 (#360); its code goes after that.

From the older browse epic (#176): #171 (billboard), #173 (pop-over) and #175 (feed) are now sub-issues of
#349 and are described here. #172 (preview card) is delivered by #281, #301 and #355. #135 and #139 are in
review. #278 (Live TV) is separate and unchanged.

## 10. Decisions

The owner approved the mockups as drawn on 2026-12-01. The points below were open questions; 1 to 6 are what
the mockups show, so they stand.

1. **Tabs:** Home · Shows · Movies · Live TV · Discover · My Reel. My Reel holds My List, Continue watching,
   Requests and Downloads (#358).
2. **Billboard on TV:** focusing it shows Play / More info / My List buttons.
3. **Tabs open on OK**, not when focus passes over them. A page load per passed tab is too slow on a TV.
4. **The focus card's quote and badge:** the TMDB tagline, and a rating or rank badge, because Reel has no
   awards data and no preview clips. No trailer playback inside browse pages on TV.
5. **Tile lettering:** CSS lettering in eight styles, no artwork per tile. The computed tiles are Quick watch,
   Top rated and New on Reel.
6. **Continue watching as posters:** posters in every row, the series poster for an episode.

7. **Older tickets.** #176 (the browse epic) and #172 (preview card) were closed on 2026-12-01 as superseded
   by #349 and #355.

## 11. Mockups

The pictures in [`349-streaming-tv-ui/`](349-streaming-tv-ui/) are rendered from
[`mockup/build.ts`](349-streaming-tv-ui/mockup/build.ts) and
[`mockup/mockup.css`](349-streaming-tv-ui/mockup/mockup.css). They load Reel's real tokens (`ui.css`) and
draw posters and backdrops with the mock-mode generators (`api/mock/art.ts`), so the titles are the sample
library's. Logo art in the pictures is lettering standing in for TMDB logos.

```sh
cd clients && bun install                                   # once, for the Inter font
cd ../docs/design/349-streaming-tv-ui/mockup && bun build.ts   # writes ./out/*.html (not committed)
# serve the repo root (python3 -m http.server) and open /docs/design/349-streaming-tv-ui/mockup/out/
```

| Picture | Viewport | Shows |
|---|---|---|
| `tv-home-billboard.jpg` | 1920×1080 | Home, focus in the navigation |
| `tv-home-billboard-focus.jpg` | 1920×1080 | Home, billboard focused, buttons shown |
| `tv-home-tiles.jpg` | 1920×1080 | Home, a category tile focused |
| `tv-home-rows-nav.jpg` | 1920×1080 | The same stop with focus in the navigation |
| `tv-home-row-focus.jpg` | 1920×1080 | Home, a row takes the screen, landscape focus card |
| `tv-category.jpg`, `tv-category-show.jpg` | 1920×1080 | Category pages |
| `tv-nav-states.jpg` | 1920×1080 | Every navigation state |
| `tv-source-switch.jpg` | 1920×1080 | The source switch in the top bar of Shows (§3.7, #434), the mockup the owner picked. Drawn for #434, not by `build.ts` |
| `tv-title-film.jpg`, `tv-title-series.jpg` | 1920×1080 | Title card on TV (§3.9, #424): a film as it opens, a series in its episode list. Drawn for #424, not by `build.ts` |
| `tv-search-mockup.jpg`, `tv-search-mockup-arabic.jpg`, `tv-search-built.jpg` | 1920×1080 | Search on TV (§3.10, #483): the approved mockups and the page as built in mock mode. Drawn for #483, not by `build.ts` |
| `desktop-home.jpg`, `desktop-category.jpg` | 1440 wide | Desktop, with the hover card |
| `phone-home.jpg`, `phone-category.jpg` | 390 wide | Phone |
