// 模块 1：复刻 Chrome Page Content Agent（结构化页面语义提取器）
// 原则：加载时不主动抓取，仅在用户发消息瞬间调用 window.__GlicPageContentAgent.captureSnapshot() 实时快照
(function () {
  "use strict";
  if (window.__GlicPageContentAgent) return;

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH", "CANVAS",
    "TEMPLATE", "HEAD", "META", "LINK", "OBJECT", "EMBED", "AUDIO", "VIDEO"
  ]);

  const SENSITIVE_RE = /(passw|pwd|secret|token|csrf|credit|card.?num|cvv|cvc|otp|pin|ssn|auth.?code)/i;

  function cleanText(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  function isSensitiveField(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "INPUT") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "password" || type === "hidden") return true;
    }
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      const attrs = [
        el.getAttribute("name"),
        el.getAttribute("id"),
        el.getAttribute("autocomplete"),
        el.getAttribute("placeholder"),
        el.getAttribute("aria-label")
      ].join(" ");
      if (SENSITIVE_RE.test(attrs)) return true;
    }
    return false;
  }

  function isElementVisible(el, win) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    try {
      const style = win.getComputedStyle(el);
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function isInViewport(el, win) {
    try {
      const r = el.getBoundingClientRect();
      const vh = win.innerHeight || 0;
      const vw = win.innerWidth || 0;
      return r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
    } catch (_) {
      return false;
    }
  }

  function extractTableMarkdown(tableEl, win) {
    const rows = [];
    const trs = tableEl.querySelectorAll("tr");
    for (let i = 0; i < trs.length && rows.length < 30; i++) {
      if (!isElementVisible(trs[i], win)) continue;
      const cells = [];
      const tds = trs[i].querySelectorAll("th, td");
      for (let j = 0; j < tds.length && cells.length < 12; j++) {
        cells.push(cleanText(tds[j].innerText).replace(/\|/g, "\\|").slice(0, 120));
      }
      if (cells.some(Boolean)) {
        rows.push("| " + cells.join(" | ") + " |");
        if (rows.length === 1) {
          rows.push("| " + cells.map(() => "---").join(" | ") + " |");
        }
      }
    }
    return rows.join("\n");
  }

  function getDirectOwnText(el) {
    let buf = "";
    for (let i = 0; i < el.childNodes.length; i++) {
      const child = el.childNodes[i];
      if (child.nodeType === 3) {
        buf += child.nodeValue || "";
      }
    }
    return cleanText(buf);
  }

  function captureSnapshot() {
    const blocks = [];
    const seenTexts = new Set();
    let totalChars = 0;
    const MAX_CHARS = 22000;
    let frameCounter = 0;

    function pushBlock(frameIdx, blockSeqRef, text, inView) {
      const t = cleanText(text);
      if (!t || t.length < 2) return;
      if (seenTexts.has(t)) return;
      if (totalChars >= MAX_CHARS) return;
      seenTexts.add(t);
      blockSeqRef.n += 1;
      const prefix = `[${frameIdx}.${blockSeqRef.n}]${inView ? " [可视区]" : ""}`;
      const line = `${prefix} ${t}`;
      blocks.push(line);
      totalChars += line.length + 1;
    }

    function walkDocument(doc, win, frameIdx) {
      if (!doc || !doc.body || totalChars >= MAX_CHARS) return;
      const seq = { n: 0 };

      function walkNode(node) {
        if (!node || totalChars >= MAX_CHARS) return;
        if (node.nodeType !== 1) return;

        const tag = node.tagName;
        if (SKIP_TAGS.has(tag)) return;
        if (isSensitiveField(node)) return;

        // 同源 iframe 递归遍历
        if (tag === "IFRAME") {
          if (!isElementVisible(node, win)) return;
          try {
            if (node.contentDocument && node.contentWindow) {
              frameCounter += 1;
              walkDocument(node.contentDocument, node.contentWindow, frameCounter);
            }
          } catch (_) {
            // 跨域 iframe 静默跳过
          }
          return;
        }

        if (!isElementVisible(node, win)) return;
        const inView = isInViewport(node, win);

        // 1. 语义标题 h1-h6
        if (/^H[1-6]$/.test(tag)) {
          const level = Number(tag[1]);
          const txt = cleanText(node.innerText);
          if (txt) {
            pushBlock(frameIdx, seq, `${"#".repeat(level)} ${txt}`, inView);
          }
          return;
        }

        // 2. 语义表格
        if (tag === "TABLE") {
          const mdTable = extractTableMarkdown(node, win);
          if (mdTable) {
            seq.n += 1;
            const header = `[${frameIdx}.${seq.n}]${inView ? " [可视区]" : ""} 表格：\n${mdTable}`;
            blocks.push(header);
            totalChars += header.length + 1;
          }
          return;
        }

        // 3. 代码块
        if (tag === "PRE") {
          const codeTxt = (node.innerText || "").trim().slice(0, 1800);
          if (codeTxt) {
            seq.n += 1;
            const block = `[${frameIdx}.${seq.n}]${inView ? " [可视区]" : ""}\n\`\`\`\n${codeTxt}\n\`\`\``;
            blocks.push(block);
            totalChars += block.length + 1;
          }
          return;
        }

        // 4. 列表项与段落
        if (tag === "LI" || tag === "P" || tag === "BLOCKQUOTE") {
          // 如果内部不包含块级子结构则直接作为一个语义块输出，避免重复拆分
          const hasNestedComplex = node.querySelector("table, pre, ul, ol, h1, h2, h3, h4, h5, h6");
          if (!hasNestedComplex) {
            const txt = cleanText(node.innerText);
            if (txt) {
              const formatted = tag === "LI" ? `- ${txt}` : tag === "BLOCKQUOTE" ? `> ${txt}` : txt;
              pushBlock(frameIdx, seq, formatted, inView);
            }
            return;
          }
        }

        // 5. 带文本的链接或按钮（过滤纯图标无文本外壳）
        if (tag === "A" || tag === "BUTTON") {
          const txt = cleanText(node.innerText);
          if (txt && txt.length >= 2 && txt.length <= 160) {
            const label = tag === "A" ? `[链接: ${txt}]` : `[按钮: ${txt}]`;
            pushBlock(frameIdx, seq, label, inView);
          }
          return;
        }

        // 6. 非敏感的普通文本输入框只读占位符或非敏感公开搜索值
        if (tag === "INPUT" || tag === "TEXTAREA") {
          return;
        }

        // 7. 若有开放的 Shadow DOM，先递归 Shadow Root
        if (node.shadowRoot) {
          for (let i = 0; i < node.shadowRoot.children.length; i++) {
            walkNode(node.shadowRoot.children[i]);
          }
        }

        // 8. 纯容器外壳：如果节点本身包含直接文本节点则收集，再递归子节点
        const ownText = getDirectOwnText(node);
        if (ownText && ownText.length >= 2) {
          pushBlock(frameIdx, seq, ownText, inView);
        }

        for (let i = 0; i < node.children.length; i++) {
          walkNode(node.children[i]);
        }
      }

      walkNode(doc.body);
    }

    walkDocument(document, window, 0);

    const headerLines = [
      `# 页面结构化上下文`,
      `- **页面标题**：${cleanText(document.title) || "无标题"}`,
      `- **当前 URL**：${location.href}`,
      `- **快照时间**：${new Date().toISOString()}`,
      "",
      "## 结构化内容块（[文档.块号]）"
    ];

    return {
      title: cleanText(document.title),
      url: location.href,
      blockCount: blocks.length,
      markdown: headerLines.join("\n") + "\n" + blocks.join("\n")
    };
  }

  window.__GlicPageContentAgent = {
    captureSnapshot: captureSnapshot
  };
})();
