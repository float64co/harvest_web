"use strict";
// Everything from feeds or the model goes in as text nodes, never innerHTML.
// Article HTML is only ever rendered inside the script-less sandboxed iframe.
const $ = (id) => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function getJSON(url) {
  const response = await fetch(url);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `HTTP ${response.status}`);
  }
  return response.json();
}

function select(container, button) {
  container.querySelectorAll(".selected").forEach((n) => n.classList.remove("selected"));
  button.classList.add("selected");
}

const when = (seconds) => new Date(seconds * 1000).toLocaleString("en-GB",
  { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/* what the list shows when not searching */
let source = {};

/* feeds */
function sourceButton(label, params) {
  const button = el("button", label);
  button.onclick = () => {
    select($("feeds"), button);
    source = params;
    resetSearch();
    showList(params);
  };
  return button;
}

async function showFeeds() {
  try {
    const groups = await getJSON("api/groups");
    const all = sourceButton("All articles", {});
    all.classList.add("selected");
    $("feeds").replaceChildren(all);
    for (const group of groups) {
      const details = el("details");
      details.append(el("summary", group.name),
                     sourceButton(`All in ${group.name}`, { group: group.name }));
      for (const feed of group.feeds || []) {
        details.append(sourceButton(feed.name, { group: group.name, feed: feed.name }));
      }
      $("feeds").append(details);
    }
  } catch (error) {
    $("feeds").replaceChildren(el("p", error.message, "note"));
  }
}

/* article list */
let listRequest = 0;

async function showList(params, page = 1) {
  const request = ++listRequest;
  const list = $("list");
  if (page === 1 && params.q) {
    // Typing: leave the last results up until the new ones arrive.
    list.querySelector(".older")?.remove();
    list.scrollTop = 0;
  } else if (page === 1) {
    list.replaceChildren(el("p", "Loading…", "note"));
    list.scrollTop = 0;
  }
  try {
    const data = await getJSON("api/articles?" + new URLSearchParams({ ...params, page }));
    if (request !== listRequest) return;
    if (page === 1) list.replaceChildren();
    list.querySelectorAll(".note, .older").forEach((n) => n.remove());
    // New arrivals shift the pages, so skip anything already listed.
    const seen = new Set([...list.children].map((n) => n.dataset.uid));
    for (const item of data.articles) {
      if (seen.has(item.uid)) continue;
      const button = el("button", item.title || "(untitled)", "item");
      button.dataset.uid = item.uid;
      button.append(el("small", `${item.feed} · ${when(item.created)}`));
      button.onclick = () => {
        select(list, button);
        showArticle(item.uid);
      };
      list.append(button);
    }
    if (data.more) {
      const older = el("button", "Load older", "older");
      older.onclick = () => {
        older.disabled = true;
        showList(params, page + 1);
      };
      list.append(older);
    } else if (!list.children.length) {
      list.append(el("p", params.q ? "No matches." : "No articles.", "note"));
    }
  } catch (error) {
    if (request !== listRequest) return;
    if (page === 1) list.replaceChildren(); // not the previous term's results
    list.querySelectorAll(".older").forEach((n) => (n.disabled = false));
    list.append(el("p", error.message, "note"));
  }
}

/* search: always across all articles */
const TYPING_PAUSE_MS = 250;
const LIVE_MIN_CHARS = 3; // shorter terms wait for Enter
let searching = false;
let searched = ""; // the term the list was last asked for
let typingTimer = null;

function resetSearch() {
  clearTimeout(typingTimer);
  searching = false;
  searched = "";
  $("terms").value = "";
  $("clear").hidden = true;
}

function endSearch() {
  const wasSearching = searching;
  resetSearch();
  if (wasSearching) showList(source);
}

function runSearch() {
  clearTimeout(typingTimer);
  const q = $("terms").value.trim();
  if (!q) {
    // Only spaces left: back to the normal list, but keep what is in the box.
    const typed = $("terms").value;
    endSearch();
    $("terms").value = typed;
    return;
  }
  if (q === searched) return;
  searching = true;
  searched = q;
  showList({ q });
}

// Enter searches at once, and runs the same term again to pick up new articles.
$("search").onsubmit = (event) => {
  event.preventDefault();
  searched = "";
  runSearch();
};
$("terms").oninput = () => {
  clearTimeout(typingTimer);
  if (!$("terms").value) return endSearch();
  $("clear").hidden = false;
  if ([...$("terms").value.trim()].length >= LIVE_MIN_CHARS) {
    typingTimer = setTimeout(runSearch, TYPING_PAUSE_MS);
  }
};
$("terms").onkeydown = (event) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  endSearch();
};
$("clear").onclick = () => {
  endSearch();
  $("terms").focus();
};

/* reader */
let articleRequest = 0;
let current = null;

const escapeHTML = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// An empty frame paints white, so "nothing yet" is a dark document too.
const BLANK_FRAME = `<!doctype html><meta name="color-scheme" content="dark">
<style>html,body{background:#111}</style>`;
$("content").srcdoc = BLANK_FRAME;

// The article frame has its own document, so it needs the fonts by full URL.
const FONT_DIR = new URL("static/fonts/", location.href).href;

function frameDocument(article) {
  const body = article.content || article.summary || "(no content)";
  const isHTML = /<\/?[a-z][^>]*>/i.test(body);
  return `<!doctype html><meta charset="utf-8">
<meta name="color-scheme" content="dark">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; img-src http: https: data:; style-src 'unsafe-inline' ${FONT_DIR}; font-src ${FONT_DIR}">
<link rel="stylesheet" href="${FONT_DIR}fonts.css">
<base href="${escapeHTML(article.url || "about:blank")}" target="_blank">
<style>:root{color-scheme:dark}*{scrollbar-width:thin;scrollbar-color:#444 #111}
body{background:#111;color:#ddd;font:20px/1.6 Newsreader,Georgia,serif;margin:16px;overflow-wrap:anywhere}
a{color:#fff}img{max-width:100%;height:auto}pre{white-space:pre-wrap}.plain{white-space:pre-line}
code,pre,kbd,samp{font-family:"Roboto Mono",ui-monospace,monospace}</style>
${isHTML ? body : `<div class="plain">${escapeHTML(body)}</div>`}`;
}

async function showArticle(uid) {
  const request = ++articleRequest;
  resetChat();
  current = null;
  $("ask").hidden = true;
  $("title").textContent = "Loading…";
  document.title = "harvest";
  $("meta").replaceChildren();
  $("content").srcdoc = BLANK_FRAME;
  try {
    const article = await getJSON(`api/articles/${encodeURIComponent(uid)}`);
    if (request !== articleRequest) return;
    current = article.uid;
    $("title").textContent = article.title || "(untitled)";
    document.title = article.title || "harvest";
    $("meta").textContent = `${article.feed} · ${when(article.created)} `;
    if (/^https?:\/\//i.test(article.url)) {
      const link = el("a", "Original");
      link.href = article.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      $("meta").append("· ", link);
    }
    $("content").srcdoc = frameDocument(article);
    $("ask").hidden = false;
    updateSend();
  } catch (error) {
    if (request === articleRequest) $("title").textContent = error.message;
  }
}

// Some models write their reasoning inline; keep only what follows it.
const visible = (text) => text.replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, "").trimStart();

/* chat: one conversation per article */
let history = [];
let running = null; // AbortController of the answer being streamed

function updateSend() {
  const busy = running !== null; // the send button becomes a stop button
  $("send").textContent = busy ? "■" : "▶";
  $("send").title = busy ? "Stop" : "Send";
  $("send").setAttribute("aria-label", $("send").title);
  $("send").disabled = !busy && !current;
  $("summarize").disabled = busy || !current;
  $("ask").classList.toggle("busy", busy);
}

function resetChat() {
  running?.abort();
  running = null;
  history = [];
  $("log").replaceChildren();
  updateSend();
}

function showChat(open) {
  $("chat").hidden = !open;
  document.querySelector("main").classList.toggle("chatting", open);
  if (open) $("input").focus();
}

$("ask").onclick = () => showChat(true);
$("close").onclick = () => showChat(false);

/* slide the panes down to show the map, or back up over it */
function showMap(show) {
  $("sheet").classList.toggle("down", show);
  $("toggle").textContent = show ? "▲ Map" : "▼ Map";
  $("toggle").setAttribute("aria-expanded", show);
  localStorage.showMap = show;
  if (!show) window.scrollTo(0, 0);
}
$("toggle").onclick = () => showMap(!$("sheet").classList.contains("down"));
showMap(localStorage.showMap === "true");

/* drag the chat pane's left edge to resize it; the width is remembered */
const setChatWidth = (px) =>
  document.querySelector("main").style.setProperty("--chat-width", `${px}px`);
if (localStorage.chatWidth) setChatWidth(Number(localStorage.chatWidth));

$("resize").onpointerdown = (down) => {
  if (down.button !== 0) return;
  down.preventDefault();
  const handle = $("resize");
  const startWidth = $("chat").offsetWidth;
  handle.setPointerCapture(down.pointerId);
  document.body.classList.add("resizing");
  handle.onpointermove = (move) => setChatWidth(startWidth + down.clientX - move.clientX);
  handle.onlostpointercapture = () => {
    handle.onpointermove = null;
    document.body.classList.remove("resizing");
    // Save what is on screen, after the CSS limits have applied.
    localStorage.chatWidth = $("chat").offsetWidth;
    setChatWidth($("chat").offsetWidth);
  };
};

async function askModel(question) {
  if (!question || !current || running) return;
  const controller = (running = new AbortController());
  updateSend();
  const asked = { role: "user", content: question };
  const answer = el("div", undefined, "msg md");
  const status = el("div", "Thinking…", "note");
  $("log").append(el("div", question, "msg user"), answer, status);
  $("log").scrollTop = $("log").scrollHeight;
  // The answer arrives in parts: text between tool calls gets its own block.
  let part = null;
  let text = "";
  const said = [];
  let remember = null;
  const handle = (message) => {
    if (message.history) {
      remember = message.history;
    } else if (message.tool) {
      answer.append(el("small", message.tool));
      if (visible(text)) said.push(visible(text));
      part = null;
      text = "";
    } else {
      addText(message.text);
    }
  };
  const addText = (more) => {
    if (!part) answer.append((part = el("div")));
    text += more;
    part.replaceChildren(...renderMarkdown(visible(text)));
    status.hidden = visible(text) !== "";
  };
  try {
    const response = await fetch("api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid: current, messages: [...history, asked] }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const log = $("log");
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
    if (!said.length) answer.append(el("p", "(no answer)"));
    // Includes any tool calls and their results.
    if (remember) history.push(asked, ...remember);
    status.remove();
  } catch (error) {
    status.remove();
    if (error.name === "AbortError" && running === controller) {
      // Stopped by the reader: keep what arrived, so follow-ups can refer to it.
      answer.append(el("small", "Stopped"));
      if (visible(text)) said.push(visible(text));
      if (said.length) history.push(asked, { role: "assistant", content: said.join("\n\n") });
    }
    if (error.name !== "AbortError") answer.append(el("p", `[${error.message}]`));
  } finally {
    if (running === controller) {
      running = null;
      updateSend();
    }
  }
}

function sendTyped() {
  const question = $("input").value.trim();
  if (!question || !current || running) return;
  $("input").value = "";
  askModel(question);
}
// Enter only ever sends; stopping takes the button.
/* slider for the size of chat messages; remembered like the pane width */
function setMessageSize(px) {
  $("log").style.setProperty("--msg-size", `${px}px`);
}
if (localStorage.messageSize) $("size").value = localStorage.messageSize;
setMessageSize($("size").value); // the slider keeps it within its range
$("size").oninput = () => {
  setMessageSize($("size").value);
  localStorage.messageSize = $("size").value;
};

$("form").onsubmit = (event) => {
  event.preventDefault();
  sendTyped();
};
$("input").onkeydown = (event) => {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    sendTyped();
  }
};
$("send").onclick = () => (running ? running.abort() : sendTyped());

// Leaves anything half-typed in the box alone.
$("summarize").onclick = () => askModel("Summarize to bulletpoints");


/* world clock, west to east */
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
].map(([city, timeZone]) => {
  const time = el("b");
  const item = el("li", city);
  item.prepend(time);
  $("clock").append(item);
  const format = new Intl.DateTimeFormat("en-GB",
    { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return { time, format };
});
function tick() {
  const now = new Date();
  for (const { time, format } of clocks) time.textContent = format.format(now);
}
tick();
setInterval(tick, 1000);

/* live map over a websocket */
const STALE_MS = 25000; // the server sends every 10s
let socket = null;
let heard = 0; // when the current socket last delivered, or was opened
let retryDelay = 1000;
let retryTimer = null;

function setStale(stale) {
  $("mapbox").classList.toggle("stale", stale);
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
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(url);
  heard = Date.now();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.svg) {
      const svg = new DOMParser().parseFromString(message.svg, "image/svg+xml");
      $("map").replaceChildren(document.adoptNode(svg.documentElement));
    } else {
      const paths = $("map").querySelectorAll(".shade");
      message.shades.forEach((d, i) => paths[i]?.setAttribute("d", d));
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
setInterval(checkMap, 5000);

// Don't wait out a retry delay when the page or the network comes back.
function wakeMap() {
  if (document.hidden) return;
  if (!socket) connectMap();
  else checkMap();
}
document.addEventListener("visibilitychange", wakeMap);
window.addEventListener("online", wakeMap);

setStale(true);
connectMap();
getJSON("api/info").then((info) => ($("model").textContent = info.model));
showFeeds();
showList({});
