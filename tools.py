"""search_articles, web_search and fetch_page, for models that support tools.

A model reads untrusted text (articles, web pages) that may try to steer it, so
fetch_page only ever connects to public internet addresses.
"""
import gzip
import http.client
import ipaddress
import socket
import time
import urllib.parse
import zlib
from datetime import datetime, timezone

import lxml.html
from ddgs import DDGS

SEARCH_RESULTS = 5
ARTICLE_RESULTS = 15
PAGE_CHARS = 8000
PAGE_BYTES = 2_000_000
TIMEOUT = 15
REDIRECTS = 5


def _function(name, description, parameter, parameter_description):
    return {"type": "function", "function": {
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "properties": {parameter: {"type": "string",
                                       "description": parameter_description}},
            "required": [parameter],
        },
    }}


DEFINITIONS = [
    _function("search_articles",
              "Search the headlines of the articles collected from the reader's "
              "own news feeds. The query is matched as one exact phrase against "
              "titles, so use a single name or word. Returns titles, feeds, dates "
              "and URLs.",
              "query", "One name, word or exact phrase"),
    _function("web_search", "Search the web. Returns titles, URLs and snippets.",
              "query", "What to search for"),
    _function("fetch_page", "Read the text of a public web page.",
              "url", "Full http or https URL"),
]


# Set by the app: takes a query, returns harvest's matching articles.
find_articles = None


def search_articles(query):
    results = find_articles(query)[:ARTICLE_RESULTS]
    return "\n\n".join(
        f"{a.get('title')}\n{a.get('feed')}, "
        f"{datetime.fromtimestamp(a.get('created', 0), timezone.utc):%d/%m/%Y}\n"
        f"{a.get('url')}"
        for a in results
    ) or "No article titles contain that phrase. Try a single, shorter word."


def web_search(query):
    results = DDGS(timeout=TIMEOUT).text(query, max_results=SEARCH_RESULTS)
    return "\n\n".join(
        f"{r.get('title')}\n{r.get('href')}\n{r.get('body')}" for r in results
    ) or "No results."


def _public_socket(host, port):
    """Connect to `host`, refusing anything that is not a public address.

    The address that was checked is the one connected to, so a DNS answer cannot
    change in between.
    """
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    for *_, address in infos:
        ip = ipaddress.ip_address(address[0].split("%")[0])
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if not ip.is_global or ip.is_multicast:
            raise ValueError(f"{host} is not a public internet address")
    error = None
    for family, kind, protocol, _, address in infos:
        sock = socket.socket(family, kind, protocol)
        sock.settimeout(TIMEOUT)
        try:
            sock.connect(address)
            return sock
        except OSError as failed:
            sock.close()
            error = failed
    raise error or OSError(f"cannot resolve {host}")


class _HTTPConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = _public_socket(self.host, self.port)


class _HTTPSConnection(http.client.HTTPSConnection):
    def connect(self):
        sock = _public_socket(self.host, self.port)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def _download(url):
    """(final URL, content type, body), following redirects with the same checks."""
    for _ in range(REDIRECTS + 1):
        parts = urllib.parse.urlsplit(url)
        kinds = {"http": _HTTPConnection, "https": _HTTPSConnection}
        if parts.scheme not in kinds or not parts.hostname:
            raise ValueError("only http and https URLs can be fetched")
        if parts.port not in (None, 80, 443):
            raise ValueError("only the standard web ports can be fetched")
        # An explicit port keeps http.client from misreading IPv6 addresses.
        port = parts.port or (443 if parts.scheme == "https" else 80)
        connection = kinds[parts.scheme](parts.hostname, port, timeout=TIMEOUT)
        try:
            target = urllib.parse.quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~")
            if parts.query:
                target += "?" + urllib.parse.quote(parts.query, safe="/%:@!$&'()*+,;=?-._~[]")
            connection.request("GET", target, headers={
                "User-Agent": "Mozilla/5.0 (compatible; page-reader)",
                "Accept": "text/html,text/plain;q=0.9,*/*;q=0.1",
                "Accept-Encoding": "gzip",
            })
            response = connection.getresponse()
            location = response.getheader("Location")
            if response.status in (301, 302, 303, 307, 308) and location:
                url = urllib.parse.urljoin(url, location)
                continue
            if response.status != 200:
                raise ValueError(f"the server answered HTTP {response.status}")
            kind = response.headers.get_content_type()
            if not (kind.startswith("text/") or kind.endswith(("json", "xml"))):
                raise ValueError(f"cannot read {kind} content")
            body, deadline = bytearray(), time.monotonic() + TIMEOUT
            while len(body) < PAGE_BYTES and time.monotonic() < deadline:
                chunk = response.read1(65536)
                if not chunk:
                    break
                body += chunk
            body = bytes(body)
            if response.getheader("Content-Encoding", "").lower() == "gzip":
                # Tolerates a cut-off stream, and caps what it expands to.
                body = zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(body, PAGE_BYTES)
            return url, kind, body, response.headers.get_content_charset()
        finally:
            connection.close()
    raise ValueError("too many redirects")


def fetch_page(url):
    url, kind, body, charset = _download(url)
    try:
        text = body.decode(charset or "utf-8", errors="replace")
    except LookupError:
        text = body.decode("utf-8", errors="replace")
    if kind in ("text/html", "application/xhtml+xml"):
        parser = lxml.html.HTMLParser(encoding="utf-8")
        page = lxml.html.document_fromstring(text.encode(), parser=parser)
        for node in page.xpath("//script|//style|//noscript|//svg|//nav|//header"
                               "|//footer|//aside|//form|//comment()"):
            node.drop_tree()
        text = " ".join(page.itertext())
    text = " ".join(text.split())
    if len(text) > PAGE_CHARS:
        text = text[:PAGE_CHARS] + " [cut off]"
    return f"{url}\n\n{text}"


_TOOLS = {"search_articles": (search_articles, "query"),
          "web_search": (web_search, "query"), "fetch_page": (fetch_page, "url")}


def describe(name, arguments):
    """One line telling the reader what the model is doing."""
    value = str(arguments.get(_TOOLS.get(name, (None, ""))[1], ""))[:200]
    return {"search_articles": f"Searching your feeds: {value}",
            "web_search": f"Searching: {value}",
            "fetch_page": f"Reading: {value}"}.get(name, f"Unknown tool: {name}")


def run(name, arguments):
    """Run a tool call. Failures come back as text so the model can carry on."""
    if name not in _TOOLS:
        return f"Error: there is no tool called {name}"
    function, parameter = _TOOLS[name]
    value = arguments.get(parameter)
    if not isinstance(value, str) or not value.strip():
        return f"Error: {name} needs a '{parameter}' string"
    try:
        return function(value.strip())
    except Exception as error:
        return f"Error: {error}"
