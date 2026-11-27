"use strict";
// A small Markdown renderer for model replies. It only ever creates elements and
// text nodes (never innerHTML), so HTML in a reply shows up as literal text.
const renderMarkdown = (() => {
  const FENCE = /^ {0,3}(`{3,}|~{3,})/;
  const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
  const RULE = /^ {0,3}([-*_])( *\1){2,} *$/;
  const QUOTE = /^ {0,3}> ?/;
  const ITEM = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
  const DIVIDER = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;

  // Alternatives: escape, code, link, bold, strike, italic, bare URL.
  const INLINE = new RegExp([
    /\\([\\`*_{}[\]()#+\-.!|~>])/,
    /(`+)([\s\S]*?[^`])\2(?!`)/,
    /\[([^\]]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)/,
    /(\*\*|(?<![\p{L}\p{N}])__)(?=\S)([\s\S]*?\S)\6(?!\*)/,
    /~~(?=\S)([\s\S]*?\S)~~/,
    /(\*|(?<![\p{L}\p{N}])_)(?=[^\s*_])([\s\S]*?[^\s*_])\9(?![*_])/,
    /(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_`\]])/,
  ].map((r) => r.source).join("|"), "u");

  function node(tag, ...children) {
    const element = document.createElement(tag);
    element.append(...children);
    return element;
  }

  function link(url, children) {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return children;
    const a = node("a", ...children);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return [a];
  }

  function inline(text) {
    const out = [];
    let match;
    while ((match = INLINE.exec(text))) {
      const [all, escaped, , code, label, url, , bold, strike, , italic, bare] = match;
      out.push(text.slice(0, match.index));
      if (escaped !== undefined) out.push(escaped);
      else if (code !== undefined) out.push(node("code", code));
      else if (url !== undefined) out.push(...link(url, inline(label)));
      else if (bold !== undefined) out.push(node("strong", ...inline(bold)));
      else if (strike !== undefined) out.push(node("del", ...inline(strike)));
      else if (italic !== undefined) out.push(node("em", ...inline(italic)));
      else out.push(...link(bare, [bare]));
      text = text.slice(match.index + all.length);
    }
    out.push(text);
    return out;
  }

  const cells = (row) =>
    row.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());

  const startsTable = (lines, i) =>
    lines[i].includes("|") && lines[i + 1]?.includes("|") && DIVIDER.test(lines[i + 1]);

  const startsBlock = (lines, i) =>
    [FENCE, HEADING, RULE, QUOTE, ITEM].some((r) => r.test(lines[i])) || startsTable(lines, i);

  const indentOf = (line) => line.length - line.trimStart().length;

  function blocks(lines) {
    const out = [];
    let i = 0;
    let match;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
      } else if ((match = line.match(FENCE))) {
        const fence = match[1];
        const indent = indentOf(line);
        const code = [];
        // An unclosed fence (still streaming) runs to the end.
        for (i++; i < lines.length; i++) {
          const end = lines[i].trim();
          if (end.startsWith(fence) && end === end[0].repeat(end.length)) break;
          code.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
        }
        i++;
        out.push(node("pre", node("code", code.join("\n"))));
      } else if ((match = line.match(HEADING))) {
        out.push(node(`h${match[1].length}`, ...inline(match[2].replace(/\s+#+\s*$/, ""))));
        i++;
      } else if (RULE.test(line)) {
        out.push(node("hr"));
        i++;
      } else if (QUOTE.test(line)) {
        const quoted = [];
        while (i < lines.length && QUOTE.test(lines[i])) quoted.push(lines[i++].replace(QUOTE, ""));
        out.push(node("blockquote", ...blocks(quoted)));
      } else if ((match = line.match(ITEM))) {
        const base = match[1].length;
        const ordered = /\d/.test(match[2]);
        const list = node(ordered ? "ol" : "ul");
        if (ordered) list.start = parseInt(match[2], 10);
        while (i < lines.length) {
          const item = lines[i].match(ITEM);
          if (!item || item[1].length !== base || /\d/.test(item[2]) !== ordered ||
              RULE.test(lines[i])) break;
          const body = [item[4]];
          // Indented lines (and blank lines between them) belong to this item.
          for (i++; i < lines.length; i++) {
            if (lines[i].trim()) {
              if (indentOf(lines[i]) <= base) break;
              body.push(lines[i].slice(Math.min(indentOf(lines[i]), base + item[2].length + 1)));
            } else {
              const next = lines.slice(i + 1).find((l) => l.trim());
              if (next === undefined || indentOf(next) <= base) break;
              body.push("");
            }
          }
          const content = blocks(body);
          if (content[0]?.tagName === "P") content.splice(0, 1, ...content[0].childNodes);
          list.append(node("li", ...content));
          // Blank lines between items do not end the list.
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && ITEM.test(lines[j])) i = j;
        }
        out.push(list);
      } else if (startsTable(lines, i)) {
        const row = (tag, text) => node("tr", ...cells(text).map((c) => node(tag, ...inline(c))));
        const table = node("table", row("th", line));
        for (i += 2; i < lines.length && lines[i].includes("|"); i++) {
          table.append(row("td", lines[i]));
        }
        out.push(table);
      } else {
        const text = [line.trim()];
        for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines, i); i++) {
          text.push(lines[i].trim());
        }
        // Keep the model's own line breaks (see white-space in the stylesheet).
        const paragraph = node("p", ...inline(text.join("\n")));
        out.push(paragraph);
      }
    }
    return out;
  }

  return (text) => blocks(text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"));
})();
