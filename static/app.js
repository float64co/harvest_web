"use strict";
// Built on Vertex (static/vertex.js): templates in static/templates, V$ for the
// DOM and events, Vertex.Router for the address bar.
//
// Anything from feeds or the model reaches the page only through {{escaped}}
// template values, .text() or text nodes. Never pass it to V$(), .html() or
// .append() as a string: all three parse HTML. Article HTML is only ever
// rendered inside the script-less sandboxed iframe.

const TEMPLATES = ["layout", "feeds", "articles", "meta", "message", "clock", "layers",
                   "frame", "blank-frame"];
const template = {}; // name -> source, loaded before anything is drawn
const view = {};     // name -> mounted Vertex.template

const mount = (name, el, data) =>
  new Vertex.template({ el, template: template[name], data });

const node = (selector) => V$(selector)[0];

const when = (seconds) => new Date(seconds * 1000).toLocaleString("en-GB",
  { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/* ── feeds ──────────────────────────────────────────────────────────────── */

let source = {}; // what the list shows when not searching

function chooseSource(button) {
  V$("#feeds .source").removeClass("selected");
  V$(button).addClass("selected");
  const { group, feed } = button.dataset;
  source = { ...(group && { group }), ...(feed && { feed }) };
  resetSearch();
  showList(source);
}

async function showFeeds() {
  try {
    view.feeds.update({ groups: await Vertex.get("api/groups"), error: "" });
  } catch (error) {
    view.feeds.update({ error: error.message });
  }
}

/* ── article list ───────────────────────────────────────────────────────── */

// appending: fetching a further page. failed: it errored, so wait for Retry.
const list = { items: [], note: "", more: false, appending: false, failed: false };
const SCROLL_AHEAD_PX = 600; // fetch the next page this far before the end
let listParams = {};
let listPage = 1;
let listRequest = 0;

function drawList(changes) {
  Object.assign(list, changes);
  const top = node("#list").scrollTop;
  view.articles.update(list);
  node("#list").scrollTop = top; // redrawing must not move the reader
  markSelected();
}

// Infinite scroll. Searches page the same way, since listParams holds the term.
function loadMoreIfNear() {
  const el = node("#list");
  if (!list.more || list.appending || list.failed || !el.clientHeight) return;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_AHEAD_PX) {
    showList(listParams, listPage + 1);
  }
}

function markSelected() {
  V$("#list .item").each((_, item) =>
    item.classList.toggle("selected", item.dataset.uid === shown));
}

async function showList(params, page = 1) {
  const request = ++listRequest;
  listParams = params;
  if (page === 1) {
    // While typing, leave the last results up until the new ones arrive.
    node("#list").scrollTop = 0;
    const reset = { more: false, appending: false, failed: false };
    drawList(params.q ? reset : { ...reset, items: [], note: "Loading…" });
  } else {
    drawList({ appending: true, failed: false, note: "" });
  }
  try {
    const data = await Vertex.get("api/articles", { ...params, page });
    if (request !== listRequest) return;
    listPage = page;
    const kept = page === 1 ? [] : list.items;
    // New arrivals shift the pages, so skip anything already listed.
    const seen = new Set(kept.map((item) => item.uid));
    const items = kept.concat(data.articles
      .filter((item) => !seen.has(item.uid))
      .map((item) => ({ uid: item.uid, feed: item.feed, date: when(item.created),
                        title: item.title || "(untitled)" })));
    const empty = params.q ? "No matches." : "No articles.";
    drawList({ items, more: data.more, appending: false,
               note: items.length || data.more ? "" : empty });
    loadMoreIfNear(); // a page of repeats may not have filled the pane
  } catch (error) {
    if (request !== listRequest) return;
    drawList({ items: page === 1 ? [] : list.items, note: error.message,
               appending: false, failed: page > 1 });
  }
}

/* ── search: always across all articles ─────────────────────────────────── */

const TYPING_PAUSE_MS = 250;
const LIVE_MIN_CHARS = 3; // shorter terms wait for Enter
let searching = false;
let searched = ""; // the term the list was last asked for
let typingTimer = null;

function resetSearch() {
  clearTimeout(typingTimer);
  searching = false;
  searched = "";
  V$("#terms").val("");
  V$("#clear").prop("hidden", true);
}

function endSearch() {
  const wasSearching = searching;
  resetSearch();
  if (wasSearching) showList(source);
}

function runSearch() {
  clearTimeout(typingTimer);
  const typed = V$("#terms").val();
  const q = typed.trim();
  if (!q) {
    // Only spaces left: back to the normal list, but keep what is in the box.
    endSearch();
    V$("#terms").val(typed);
    return;
  }
  if (q === searched) return;
  searching = true;
  searched = q;
  showList({ q });
}

function typedSearch() {
  clearTimeout(typingTimer);
  const typed = V$("#terms").val();
  if (!typed) return endSearch();
  V$("#clear").prop("hidden", false);
  if ([...typed.trim()].length >= LIVE_MIN_CHARS) {
    typingTimer = setTimeout(runSearch, TYPING_PAUSE_MS);
  }
}

/* ── reader ─────────────────────────────────────────────────────────────── */

// The article is kept in the address bar as #/article/<uuid>.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The article frame has its own document, so it needs the fonts by full URL.
const FONT_DIR = new URL("static/fonts/", location.href).href;
let shown = null;   // uid of the article on screen or being loaded
let current = null; // uid once it has loaded
let modelAvailable = false;
const MODEL_CHECK_MS = 30000;
let articleRequest = 0;

// Re-navigating a frame adds to the tab's history, which would make Back step
// through frame contents. A fresh frame does not.
function setFrame(html) {
  const frame = V$("#content").clone(false);
  frame.prop("srcdoc", html);
  node("#content").replaceWith(frame[0]);
}

// An empty frame paints white, so "nothing yet" is a dark document too.
const blankFrame = () => setFrame(Vertex.parseTemplate(template["blank-frame"], {}));

function articleFrame(article) {
  const body = article.content || article.summary || "(no content)";
  return Vertex.parseTemplate(template.frame, {
    body,
    isHTML: /<\/?[a-z][^>]*>/i.test(body),
    url: article.url || "about:blank",
    fontDir: FONT_DIR,
  });
}

function resetReader(title) {
  articleRequest++;
  current = null;
  resetChat();
  V$("#ask").prop("hidden", true);
  V$("#title").text(title).toggleClass("loading", title === "Loading…");
  V$("#meta").empty();
  document.title = "harvest";
  blankFrame();
  markSelected();
}

function clearArticle() {
  shown = null;
  resetReader("Select an article");
}

async function showArticle(uid) {
  shown = uid;
  resetReader("Loading…");
  const request = articleRequest;
  try {
    const article = await Vertex.get(`api/articles/${encodeURIComponent(uid)}`);
    if (request !== articleRequest) return;
    current = article.uid;
    V$("#title").text(article.title || "(untitled)").removeClass("loading");
    document.title = article.title || "harvest";
    mount("meta", node("#meta"), {
      feed: article.feed,
      date: when(article.created),
      link: /^https?:\/\//i.test(article.url) ? article.url : "",
    });
    setFrame(articleFrame(article));
    showAsk();
    updateSend();
  } catch (error) {
    if (request === articleRequest) V$("#title").text(error.message).removeClass("loading");
  }
}

// "Get more insight" needs both a loaded article and a model to ask.
function showAsk() {
  V$("#ask").prop("hidden", !(current && modelAvailable));
}

// Ollama can stop, start or lose the model while the page is open.
async function checkModel() {
  let model = null;
  try {
    ({ model } = await Vertex.get("api/info"));
  } catch {
    // the server cannot be reached, so neither can the model
  }
  modelAvailable = Boolean(model);
  if (model) V$("#model").text(model);
  showAsk();
}

function openArticle(uid) {
  if (uid === shown && current) return;
  if (uid === shown) showArticle(uid); // it failed to load: try again
  else Vertex.Router.navigate(`article/${uid}`);
}

function startRouter() {
  Vertex.Router
    .add("article/:uid", ({ uid }) => {
      if (!UUID.test(uid)) clearArticle();
      else if (uid !== shown) showArticle(uid);
    })
    .add("*rest", () => {
      if (shown) clearArticle();
    })
    .start();
}

/* ── chat: one conversation per article ─────────────────────────────────── */

// Some models write their reasoning inline; keep only what follows it.
const visible = (text) => text.replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, "").trimStart();

let conversation = [];
let running = null; // AbortController of the answer being streamed

function updateSend() {
  const busy = running !== null; // the send button becomes a stop button
  const label = busy ? "Stop" : "Send";
  V$("#send").text(busy ? "■" : "▶").attr("title", label).attr("aria-label", label)
    .prop("disabled", !busy && !current);
  V$("#summarize").prop("disabled", busy || !current);
  V$("#ask").toggleClass("busy", busy);
}

function resetChat() {
  running?.abort();
  running = null;
  conversation = [];
  V$("#log").empty();
  updateSend();
}

function showChat(open) {
  V$("#chat").prop("hidden", !open);
  V$("main").toggleClass("chatting", open);
  if (open) V$("#input").focus();
}

async function askModel(question) {
  if (!question || !current || running) return;
  const controller = (running = new AbortController());
  updateSend();
  const asked = { role: "user", content: question };
  const turn = V$("<div></div>")[0];
  mount("message", turn, { question });
  V$("#log").append(turn);
  const answer = V$(turn).find(".answer")[0];
  const status = V$(turn).find(".status")[0];
  node("#log").scrollTop = node("#log").scrollHeight;
  // The answer arrives in parts: text between tool calls gets its own block.
  let part = null;
  let text = "";
  const said = [];
  let remember = null;
  const add = (tag, content) => {
    const added = document.createElement(tag);
    V$(added).text(content);
    answer.append(added);
  };
  const addText = (more) => {
    if (!part) answer.append((part = V$("<div></div>")[0]));
    text += more;
    part.replaceChildren(...renderMarkdown(visible(text)));
    status.hidden = visible(text) !== "";
  };
  const handle = (message) => {
    if (message.history) {
      remember = message.history;
    } else if (message.tool) {
      add("small", message.tool);
      if (visible(text)) said.push(visible(text));
      part = null;
      text = "";
    } else {
      addText(message.text);
    }
  };
  try {
    // fetch rather than Vertex.ajax: the reply has to be read as it streams.
    const response = await fetch("api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid: current, messages: [...conversation, asked] }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const log = node("#log");
      const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      const lines = (pending + value).split("\n");
      pending = lines.pop();
      for (const line of lines) {
        status.hidden = false;
        handle(JSON.parse(line));
      }
      if (atBottom) log.scrollTop = log.scrollHeight;
    }
    if (visible(text)) said.push(visible(text));
    if (!said.length) add("p", "(no answer)");
    // Includes any tool calls and their results.
    if (remember) conversation.push(asked, ...remember);
    status.remove();
  } catch (error) {
    status.remove();
    if (error.name === "AbortError" && running === controller) {
      // Stopped by the reader: keep what arrived, so follow-ups can refer to it.
      add("small", "Stopped");
      if (visible(text)) said.push(visible(text));
      if (said.length) {
        conversation.push(asked, { role: "assistant", content: said.join("\n\n") });
      }
    }
    if (error.name !== "AbortError") add("p", `[${error.message}]`);
  } finally {
    if (running === controller) {
      running = null;
      updateSend();
    }
  }
}

function sendTyped() {
  const question = V$("#input").val().trim();
  if (!question || !current || running) return;
  V$("#input").val("");
  askModel(question);
}

/* ── map toggle, pane width, message size ───────────────────────────────── */

// Slide the panes down to show the map, or back up over it.
function showMap(show) {
  V$("#sheet").toggleClass("down", show);
  V$("#toggle").text(show ? "▲ Map" : "▼ Map").attr("aria-expanded", show);
  localStorage.showMap = show;
  if (!show) window.scrollTo(0, 0);
  sendWatch();
}

const setChatWidth = (px) =>
  node("main").style.setProperty("--chat-width", `${px}px`);

// Drag the chat pane's left edge to resize it; the width is remembered.
function startResize(down) {
  if (down.button !== 0) return;
  down.preventDefault();
  const handle = V$(this);
  const startWidth = node("#chat").offsetWidth;
  this.setPointerCapture(down.pointerId);
  V$(document.body).addClass("resizing");
  const move = (event) => setChatWidth(startWidth + down.clientX - event.clientX);
  const end = () => {
    handle.off("pointermove", move).off("lostpointercapture", end);
    V$(document.body).removeClass("resizing");
    // Save what is on screen, after the CSS limits have applied.
    localStorage.chatWidth = node("#chat").offsetWidth;
    setChatWidth(node("#chat").offsetWidth);
  };
  handle.on("pointermove", move).on("lostpointercapture", end);
}

function setMessageSize() {
  node("#log").style.setProperty("--msg-size", `${V$("#size").val()}px`);
}

/* ── world clock, west to east ──────────────────────────────────────────── */

const clocks = [
  ["Los Angeles", "America/Los_Angeles"],
  ["New York", "America/New_York"],
  ["UTC", "UTC"],
  ["London", "Europe/London"],
  ["Berlin", "Europe/Berlin"],
  ["Dubai", "Asia/Dubai"],
  ["Delhi", "Asia/Kolkata"],
  ["Shanghai", "Asia/Shanghai"],
  ["Tokyo", "Asia/Tokyo"],
  ["Sydney", "Australia/Sydney"],
].map(([city, timeZone]) => ({
  city,
  format: new Intl.DateTimeFormat("en-GB",
    { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
}));

function tick() {
  const now = new Date();
  view.clock.update({
    clocks: clocks.map(({ city, format }) => ({ city, time: format.format(now) })),
  });
}

/* ── satellite layers ───────────────────────────────────────────────────── */

const ISS = 25544;
const SVG = "http://www.w3.org/2000/svg";
// What the reader has chosen; remembered. Amateur satellites start switched off.
const layers = { iss: true, issTrack: true, issRange: true, amateur: false,
                 labels: false, hidden: [], tracks: [], ranges: [] };
const EARTH_KM = 6371;
const footprints = new Map(); // id -> its <g> on the overlay
let hovered = null; // a satellite whose range shows while the pointer is on it
let catalog = { satellites: [], fetched: null, error: "" };
let positions = {};
let tracks = {};
const markers = new Map(); // id -> its <g> on the overlay

const mapShown = () => V$("#sheet").hasClass("down");
const visibleSatellite = (id) =>
  id === ISS ? layers.iss : layers.amateur && !layers.hidden.includes(id);
const trackedSatellite = (id) =>
  visibleSatellite(id) && (id === ISS ? layers.issTrack : layers.tracks.includes(id));

const rangedSatellite = (id) => visibleSatellite(id) &&
  (id === hovered || (id === ISS ? layers.issRange : layers.ranges.includes(id)));

// Tell the server what is on screen. Nothing, while the panes cover the map.
function sendWatch() {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const shown = mapShown();
  const wanted = (layers.issTrack ? [ISS] : []).concat(layers.tracks);
  socket.send(JSON.stringify({ watch: {
    iss: shown && layers.iss,
    amateur: shown && layers.amateur,
    tracks: shown ? wanted.filter(trackedSatellite) : [],
  } }));
}

function drawLayerControl() {
  const age = catalog.fetched
    ? `Orbital elements from AMSAT, fetched ${when(Date.parse(catalog.fetched) / 1000)}.`
    : "";
  const panel = node("#layers");
  const top = panel.scrollTop;
  const focused = document.activeElement;
  const refocus = panel.contains(focused) && focused.value
    ? `input.${focused.className}[value="${focused.value}"]` : null;
  view.layers.update({
    ...layers,
    satellites: catalog.satellites.filter((s) => s.id !== ISS).map((s) => ({
      ...s, on: !layers.hidden.includes(s.id), tracked: layers.tracks.includes(s.id),
      ranged: layers.ranges.includes(s.id),
    })),
    status: catalog.error || age,
  });
  panel.scrollTop = top;
  if (refocus) V$(refocus, panel).focus();
}

function svgNode(tag, attributes, parent) {
  const made = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value);
  parent.append(made);
  return made;
}

// A track breaks where it crosses the date line.
function trackPath(points) {
  let path = "";
  let previous = null;
  for (const [lon, lat] of points) {
    const jump = previous === null || Math.abs(lon - previous) > 180;
    path += `${jump ? "M" : "L"}${(lon + 180).toFixed(2)},${(90 - lat).toFixed(2)}`;
    previous = lon;
  }
  return path;
}

function drawTracks() {
  const group = node("#tracks");
  group.replaceChildren();
  for (const [id, points] of Object.entries(tracks)) {
    if (!trackedSatellite(Number(id))) continue;
    const d = trackPath(points);
    svgNode("path", { class: "halo", d }, group);
    svgNode("path", { class: "path", d }, group);
  }
}

// Where a satellite is above the horizon, and so can be heard: a circle on the
// globe around the point beneath it. Returns the SVG paths to fill and outline.
function footprint([lon, lat, altitude]) {
  const rad = Math.PI / 180;
  const r = Math.acos(EARTH_KM / (EARTH_KM + altitude)); // angle at Earth's centre
  const lat0 = lat * rad;
  let points = [];
  for (let i = 0; i < 180; i++) {
    const bearing = i * 2 * rad;
    const s = Math.sin(lat0) * Math.cos(r) + Math.cos(lat0) * Math.sin(r) * Math.cos(bearing);
    const dlon = Math.atan2(Math.sin(bearing) * Math.sin(r) * Math.cos(lat0),
                            Math.cos(r) - Math.sin(lat0) * s);
    points.push([lon + dlon / rad, Math.asin(Math.max(-1, Math.min(1, s))) / rad]);
  }
  const path = (list, shift = 0) => "M" + list
    .map(([x, y]) => `${(x + shift + 180).toFixed(2)},${(90 - y).toFixed(2)}`).join("L");

  if (r / rad > 90 - Math.abs(lat)) {
    // It reaches over a pole: the edge crosses the whole map, filled up to it.
    points = points.map(([x, y]) => [((x + 540) % 360) - 180, y]).sort((a, b) => a[0] - b[0]);
    const first = points[0];
    const last = points[points.length - 1];
    points = [[last[0] - 360, last[1]], ...points, [first[0] + 360, first[1]]];
    const pole = lat < 0 ? -90 : 90;
    const closed = [...points, [points[points.length - 1][0], pole], [points[0][0], pole]];
    return { area: path(closed) + "Z", edge: path(points) };
  }
  // Otherwise a loop, repeated so that it wraps across the date line.
  const loops = [-360, 0, 360].map((shift) => path(points, shift) + "Z").join("");
  return { area: loops, edge: loops };
}

function drawFootprints() {
  for (const [key, point] of Object.entries(positions)) {
    const id = Number(key);
    if (!rangedSatellite(id)) continue;
    let group = footprints.get(id);
    if (!group) {
      group = svgNode("g", {}, node("#footprints"));
      for (const part of ["area", "halo", "edge"]) svgNode("path", { class: part }, group);
      footprints.set(id, group);
    }
    const { area, edge } = footprint(point);
    const [areaPath, halo, edgePath] = group.children;
    areaPath.setAttribute("d", area);
    halo.setAttribute("d", edge);
    edgePath.setAttribute("d", edge);
  }
  for (const [id, group] of footprints) {
    if (!rangedSatellite(id) || !(id in positions)) {
      group.remove();
      footprints.delete(id);
    }
  }
}

function hover(id) {
  hovered = id;
  drawFootprints();
}

// Clicking a dot turns its track and range on together, or both off.
function toggleOrbit(id) {
  const station = id === ISS;
  const on = station
    ? !(layers.issTrack && layers.issRange)
    : !(layers.tracks.includes(id) && layers.ranges.includes(id));
  hovered = null; // otherwise the hover range would hide that it went off
  changeLayers(station ? { issTrack: on, issRange: on } : {
    tracks: withOrWithout(layers.tracks, id, on),
    ranges: withOrWithout(layers.ranges, id, on),
  });
}

// Markers are moved rather than rebuilt, so a hovered name stays put.
function drawSatellites() {
  const names = new Map(catalog.satellites.map((s) => [s.id, s.name]));
  for (const [key, [lon, lat, altitude]] of Object.entries(positions)) {
    const id = Number(key);
    if (!visibleSatellite(id)) continue;
    let marker = markers.get(id);
    if (!marker) {
      marker = svgNode("g", id === ISS ? { class: "iss" } : {}, node("#satellites"));
      const dot = svgNode("circle", { r: id === ISS ? 1.7 : 1 }, marker);
      svgNode("title", {}, dot);
      V$(dot).on("mouseenter", () => hover(id)).on("mouseleave", () => hover(null))
        .on("click", () => toggleOrbit(id));
      svgNode("text", { x: 2.2, y: 0.8 }, marker);
      markers.set(id, marker);
    }
    const name = names.get(id) || String(id);
    marker.setAttribute("transform", `translate(${lon + 180} ${90 - lat})`);
    V$(marker).find("title").text(`${name} · ${altitude} km`);
    V$(marker).find("text").text(id === ISS || layers.labels ? name : "");
  }
  for (const [id, marker] of markers) {
    if (!visibleSatellite(id) || !(id in positions)) {
      marker.remove();
      markers.delete(id);
    }
  }
}

function satelliteMessage(message) {
  if (message.catalog) {
    catalog = message.catalog;
    drawLayerControl();
  }
  positions = message.positions;
  if (message.tracks) tracks = message.tracks;
  drawFootprints();
  drawSatellites();
  drawTracks();
}

// The panel opens and closes from the tab on its edge; remembered.
function showLayers(open) {
  V$("#mapbox").toggleClass("layers-closed", !open);
  const label = open ? "Close layers" : "Open layers";
  V$("#layers-handle").text(open ? "▶" : "◀").attr("title", label)
    .attr("aria-label", label).attr("aria-expanded", open);
  localStorage.showLayers = open;
}

function changeLayers(changes) {
  Object.assign(layers, changes);
  localStorage.layers = JSON.stringify(layers);
  drawLayerControl();
  drawFootprints();
  drawSatellites();
  drawTracks();
  sendWatch();
}

function restoreLayers() {
  try {
    const saved = JSON.parse(localStorage.layers);
    for (const key of Object.keys(layers)) {
      if (typeof saved[key] === typeof layers[key]) layers[key] = saved[key];
    }
  } catch {
    // nothing saved yet
  }
}

const withOrWithout = (list, id, include) =>
  include ? [...new Set([...list, id])] : list.filter((other) => other !== id);

function bindLayerControl() {
  V$("#layers-handle").on("click", () =>
    showLayers(V$("#mapbox").hasClass("layers-closed")));
  V$("#layers")
    .on("change", "input.key", function () { changeLayers({ [this.value]: this.checked }); })
    .on("change", "input.show", function () {
      changeLayers({ hidden: withOrWithout(layers.hidden, Number(this.value), !this.checked) });
    })
    .on("change", "input.track", function () {
      changeLayers({ tracks: withOrWithout(layers.tracks, Number(this.value), this.checked) });
    })
    .on("change", "input.range", function () {
      changeLayers({ ranges: withOrWithout(layers.ranges, Number(this.value), this.checked) });
    })
    .on("click", "button.all", () => changeLayers({ hidden: [] }))
    .on("click", "button.none", () =>
      changeLayers({ hidden: catalog.satellites.map((s) => s.id) }));
}

/* ── live map over a websocket ──────────────────────────────────────────── */

const STALE_MS = 25000; // the server sends every 10s
let socket = null;
let heard = 0; // when the current socket last delivered, or was opened
let retryDelay = 1000;
let retryTimer = null;

function setStale(stale) {
  V$("#mapbox").toggleClass("stale", stale);
}

function dropSocket() {
  if (!socket) return;
  socket.onopen = socket.onmessage = socket.onclose = null;
  socket.close();
  socket = null;
}

function connectMap() {
  clearTimeout(retryTimer);
  retryTimer = null;
  dropSocket();
  const url = new URL("ws/map", location.href);
  url.hash = ""; // WebSocket addresses may not carry the article route
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(url);
  heard = Date.now();
  socket.onopen = sendWatch;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.svg) {
      const svg = new DOMParser().parseFromString(message.svg, "image/svg+xml");
      node("#map").replaceChildren(document.adoptNode(svg.documentElement));
    } else if (message.positions) {
      satelliteMessage(message);
    } else {
      const paths = V$("#map .shade");
      message.shades.forEach((d, i) => paths.eq(i).attr("d", d));
    }
    heard = Date.now();
    retryDelay = 1000;
    setStale(false);
  };
  socket.onclose = () => {
    socket = null;
    retryMap();
  };
}

function retryMap() {
  setStale(true);
  retryTimer = setTimeout(connectMap, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 15000);
}

// A connection can die without closing (sleep, network change).
function checkMap() {
  if (socket && Date.now() - heard > STALE_MS) {
    setStale(true);
    connectMap();
  }
}

// Don't wait out a retry delay when the page or the network comes back.
function wakeMap() {
  if (document.hidden) return;
  checkModel();
  if (!socket) connectMap();
  else checkMap();
}

/* ── start ──────────────────────────────────────────────────────────────── */

function bindEvents() {
  V$("#feeds").on("click", ".source", function () { chooseSource(this); });
  V$("#list")
    .on("click", ".item", function () { openArticle(this.dataset.uid); })
    .on("click", ".retry", () => showList(listParams, listPage + 1))
    .on("scroll", loadMoreIfNear);

  // Enter searches at once, and runs the same term again to pick up new articles.
  V$("#search").on("submit", (event) => {
    event.preventDefault();
    searched = "";
    runSearch();
  });
  V$("#terms").on("input", typedSearch).on("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    endSearch();
  });
  V$("#clear").on("click", () => {
    endSearch();
    V$("#terms").focus();
  });

  V$("#ask").on("click", () => showChat(true));
  V$("#close").on("click", () => showChat(false));
  // Enter only ever sends; stopping takes the button.
  V$("#form").on("submit", (event) => {
    event.preventDefault();
    sendTyped();
  });
  V$("#input").on("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      sendTyped();
    }
  });
  V$("#send").on("click", () => (running ? running.abort() : sendTyped()));
  // Leaves anything half-typed in the box alone.
  V$("#summarize").on("click", () => askModel("Summarize to bulletpoints"));

  V$("#toggle").on("click", () => showMap(!V$("#sheet").hasClass("down")));
  V$("#resize").on("pointerdown", startResize);
  V$("#size").on("input", () => {
    setMessageSize();
    localStorage.messageSize = V$("#size").val();
  });

  V$(document).on("visibilitychange", wakeMap);
  V$(window).on("online", wakeMap);
}

async function start() {
  const sources = await Promise.all(TEMPLATES.map((name) =>
    Vertex.ajax({ url: `static/templates/${name}.html`, dataType: "text" })));
  TEMPLATES.forEach((name, i) => (template[name] = sources[i]));

  mount("layout", node("#app"), {});
  view.feeds = mount("feeds", node("#feeds"), { groups: [], error: "" });
  view.articles = mount("articles", node("#list"), list);
  view.clock = mount("clock", node("#clock"), { clocks: [] });
  view.layers = mount("layers", node("#layers"), {});
  svgNode("g", { id: "footprints" }, node("#overlay"));
  svgNode("g", { id: "tracks" }, node("#overlay"));
  svgNode("g", { id: "satellites" }, node("#overlay"));
  restoreLayers();
  drawLayerControl();
  bindEvents();
  bindLayerControl();
  showLayers(localStorage.showLayers !== "false");
  // The clock wraps to more rows on narrow windows; the sidebar makes room.
  if (window.ResizeObserver) {
    new ResizeObserver(() => node("#mapbox").style.setProperty(
      "--clock-height", `${node("#clock").offsetHeight}px`)).observe(node("#clock"));
  }

  // Remembered settings. The slider keeps its value within range.
  showMap(localStorage.showMap === "true");
  if (localStorage.chatWidth) setChatWidth(Number(localStorage.chatWidth));
  if (localStorage.messageSize) V$("#size").val(localStorage.messageSize);
  setMessageSize();
  updateSend();
  blankFrame();

  tick();
  setInterval(tick, 1000);
  setStale(true);
  connectMap();
  setInterval(checkMap, 5000);

  checkModel();
  setInterval(checkModel, MODEL_CHECK_MS);
  showFeeds();
  showList({});
  startRouter();
}

start().catch((error) => V$("#app").text(`The page could not start: ${error.message}`));
