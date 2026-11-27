"use strict";
// Built on Vertex (static/vertex.js): templates in static/templates, V$ for the
// DOM and events, Vertex.Router for the address bar.
//
// Anything from feeds or the model reaches the page only through {{escaped}}
// template values, .text() or text nodes. Never pass it to V$(), .html() or
// .append() as a string: all three parse HTML. Article HTML is only ever
// rendered inside the script-less sandboxed iframe.

const TEMPLATES = ["layout", "feeds", "articles", "meta", "message", "clock",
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
  socket.onmessage = socket.onclose = null;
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
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.svg) {
      const svg = new DOMParser().parseFromString(message.svg, "image/svg+xml");
      node("#map").replaceChildren(document.adoptNode(svg.documentElement));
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
  bindEvents();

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
