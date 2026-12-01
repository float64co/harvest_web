# harvest_web

A web interface for [harvest-go](https://github.com/float64co/harvest-go): read
your feeds, search them, and ask a local [Ollama](https://ollama.com) model
about what you are reading, with a live day/night map behind it all. Built with
Flask, served by Tornado.

![The article list, an article and the chat pane with a summary from the model](screenshot.png)

![The day/night map with satellites, ground tracks, reception ranges and the world clock](screenshot2.png)

## Features

- Feed groups and feeds, article list and article, side by side. The list and
  search results load more as you scroll.
- Search across all articles, live from three characters or on Enter.
- Chat about the open article, with streaming Markdown replies, a **Summarize**
  button and a Play/Stop button. The pane can be dragged wider or narrower.
- `search_articles` (your own feeds), `web_search` and `fetch_page` tools for
  models that support tool calling.
- The open article is in the address bar, so reload, bookmarks, Back and
  Forward work.
- A monochrome day/night map with country borders, twilight bands and a world clock, behind the
  **Map** toggle and kept current over a websocket.

The panel on the map's right side (open and close it with the tab on its edge)
controls the satellite layers: the space station, its ground track and reception
range, and other amateur satellites, each of which can be shown, hidden, tracked
or given a range circle (also shown on hover). Click a satellite's dot to turn
its track and range on or off together. The range is everywhere the satellite is
above the horizon. Orbital elements come from AMSAT, fetched only while a layer
is on screen and cached in `~/.cache/harvest_web/`.

## Requirements

- Python 3.12 (the version it was developed on).
- A running harvest-go, serving HTTPS on port 6362 of the same machine.
- For chat, Ollama on port 11434 with at least one model pulled. Without it the
  reader still works and the chat button is hidden.
- These Python packages:

```bash
pip install flask tornado ddgs lxml sgp4
```

## Running

```bash
python3 app.py
```

You are asked which model to use, with each one's size on disk and whether it
supports tools:

```
Which Ollama model do you want to use?
     MODEL             SIZE  TOOLS
  1) ministral-3:3b  3.0 GB  yes
  2) qwen3.5:4b      3.4 GB  yes
Model [1-2]:
```

Then open <http://127.0.0.1:5000/>. The prompt needs an interactive terminal (or
the answer piped in). To change model, restart.

| Option   | Default          | Meaning                                  |
|----------|------------------|------------------------------------------|
| `--host` | `127.0.0.1`      | Address to listen on                     |
| `--port` | `5000`           | Port to listen on                        |
| `--db`   | `~/.harvest.db`  | harvest's database, for its API key      |
| `--cert` | `~/cert`         | The certificate harvest was started with |

The addresses of harvest and Ollama are `HARVEST_URL` and `OLLAMA_URL` at the
top of `app.py`.

## Security

**There is no login.** Anyone who can reach the port can read your articles and
use your model, so think twice before changing `--host`.

- The active `Primary` API key is read from harvest's database (opened
  read-only). It stays on the server and is not given to the browser or model.
- harvest's self-signed certificate is the only one trusted for that
  connection. The hostname is not checked, as the certificate names none.
- Article HTML is shown in a sandboxed frame with scripts blocked. Remote images
  still load.
- `fetch_page` only connects to public internet addresses on ports 80 and 443,
  including after redirects.
- Search queries leave your machine for the search engines used by `ddgs`.
- Articles and web pages are untrusted and may try to steer the model, for
  instance into putting parts of your conversation into a search or URL. Do not
  type secrets into the chat.

## Limitations

- The model sees the text harvest stored for an article, up to 16,000
  characters.
- Conversations are per article and are lost on reload.
- Small models may answer as though they had used a tool when they had not.
  Trust a lookup only if a "Searching:" or "Reading:" line appears.
- Search matches the whole phrase and appears to cover titles only. `%` and `_`
  act as wildcards, and `/` is treated as `_`.
- A feed with `/` in its name cannot be listed.
- The map uses the server's clock, and the world clock uses the browser's. The
  world clock's cities are listed in `static/app.js`.
- The map keeps its 2:1 shape (`50vw` tall), so on most screens you have to
  scroll to reach the panes while it is open.

## Layout

| Path            | Contents                                           |
|-----------------|----------------------------------------------------|
| `app.py`        | Server: startup, harvest proxy, chat, map socket   |
| `tools.py`      | The model's search and page-reading tools          |
| `daymap.py`     | Sun position and the map as SVG                    |
| `satellites.py` | Satellite positions and ground tracks              |
| `land.geojson`  | Natural Earth 1:110m land outlines (public domain) |
| `borders.geojson` | Natural Earth 1:110m country borders (public domain) |
| `static/`       | Page, styles, script and Markdown renderer         |
| `static/templates/` | Mustache templates for each part of the page   |
| `static/vertex.js`  | Vertex, the single-page app framework (vendored, from <http://float64.com/vertex.js>) |
| `static/fonts/` | Inter, Newsreader, Roboto Mono, Google Sans Flex (SIL OFL) |
