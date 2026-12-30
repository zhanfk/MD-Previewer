(function() {
  var flags = window.__mdPreviewerFeatureFlags || { math: false, mermaid: false };
  var mermaidSeq = 0;
  var anchorNavigationBound = false;
  var mermaidThemeBound = false;

  function idle(fn) {
    return (window.requestIdleCallback || function(cb) { return setTimeout(cb, 0); })(fn);
  }

  function setFlags(needsMath, needsMermaid) {
    flags = { math: !!needsMath, mermaid: !!needsMermaid };
    window.__mdPreviewerFeatureFlags = flags;
  }

  function hasClassInTree(el, cls) {
    while (el && el !== document.body) {
      if (el.classList && el.classList.contains(cls)) return true;
      el = el.parentElement;
    }
    return false;
  }

  function shouldSkipTextNode(node) {
    var el = node.parentElement;
    if (!el) return true;
    var tag = el.tagName;
    if (tag === 'CODE' || tag === 'PRE' || tag === 'KBD' || tag === 'SAMP' ||
        tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA') return true;
    return hasClassInTree(el, 'katex') ||
      hasClassInTree(el, 'math') ||
      hasClassInTree(el, 'mdp-mark') ||
      hasClassInTree(el, 'mdp-mermaid') ||
      hasClassInTree(el, 'mdp-mermaid-error');
  }

  function isEscaped(text, index) {
    var count = 0;
    for (var i = index - 1; i >= 0 && text[i] === '\\'; i--) count++;
    return count % 2 === 1;
  }

  function findClosing(text, start, delim) {
    for (var i = start; i < text.length; i++) {
      if (delim === '$') {
        if (text[i] === '$' && !isEscaped(text, i) && text[i - 1] && !/\s/.test(text[i - 1])) {
          return i;
        }
      } else if (text.substr(i, delim.length) === delim && !isEscaped(text, i)) {
        return i;
      }
    }
    return -1;
  }

  function nextDelimiter(text, index) {
    if (text.substr(index, 2) === '$$' && !isEscaped(text, index)) {
      return { open: '$$', close: '$$', display: true };
    }
    if (text.substr(index, 2) === '\\[' && !isEscaped(text, index)) {
      return { open: '\\[', close: '\\]', display: true };
    }
    if (text.substr(index, 2) === '\\(' && !isEscaped(text, index)) {
      return { open: '\\(', close: '\\)', display: false };
    }
    if (text[index] === '$' && !isEscaped(text, index) && text[index + 1] &&
        text[index + 1] !== '$' && !/\s/.test(text[index + 1])) {
      return { open: '$', close: '$', display: false };
    }
    return null;
  }

  function mathParts(text) {
    var parts = [];
    var i = 0;
    var last = 0;
    while (i < text.length) {
      var delim = nextDelimiter(text, i);
      if (!delim) {
        i++;
        continue;
      }
      var bodyStart = i + delim.open.length;
      var closeAt = findClosing(text, bodyStart, delim.close);
      if (closeAt < 0) {
        i += delim.open.length;
        continue;
      }
      if (i > last) parts.push({ text: text.slice(last, i) });
      parts.push({
        math: text.slice(bodyStart, closeAt),
        display: delim.display
      });
      i = closeAt + delim.close.length;
      last = i;
    }
    if (!parts.length) return null;
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
  }

  function enhanceMath(root) {
    if (!flags.math || !window.katex) return;
    var mathNodes = root.querySelectorAll('.math.math-inline, .math.math-display');
    Array.prototype.forEach.call(mathNodes, function(el) {
      if (el.dataset.mdpMath === '1') return;
      var source = el.textContent;
      var display = el.classList.contains('math-display');
      el.dataset.mdpMath = '1';
      try {
        window.katex.render(source, el, {
          displayMode: display,
          throwOnError: false,
          strict: 'warn',
          trust: false
        });
      } catch (err) {
        el.className = 'mdp-math-error';
        el.textContent = source;
        el.title = err && err.message ? err.message : 'KaTeX render error';
      }
    });

    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function(node) {
        if (shouldSkipTextNode(node)) return NodeFilter.FILTER_REJECT;
        return /(\$|\\\(|\\\[)/.test(node.nodeValue) ?
          NodeFilter.FILTER_ACCEPT :
          NodeFilter.FILTER_REJECT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function(node) {
      var parts = mathParts(node.nodeValue);
      if (!parts) return;
      var frag = document.createDocumentFragment();
      parts.forEach(function(part) {
        if (part.text !== undefined) {
          frag.appendChild(document.createTextNode(part.text));
          return;
        }
        var span = document.createElement('span');
        try {
          window.katex.render(part.math, span, {
            displayMode: part.display,
            throwOnError: false,
            strict: 'warn',
            trust: false
          });
        } catch (err) {
          span.className = 'mdp-math-error';
          span.textContent = part.math;
          span.title = err && err.message ? err.message : 'KaTeX render error';
        }
        frag.appendChild(span);
      });
      node.parentNode.replaceChild(frag, node);
    });
  }

  function currentMermaidTheme() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ?
      'dark' :
      'default';
  }

  var DIAGRAM_ICONS = {
    code: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    fullscreen: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
  };
  var DIAGRAM_ACTION_FLASH_MS = 1200;

  function previewConfig() {
    return (window.__mdp && window.__mdp.CFG) || window.__mdPreviewerConfig || {};
  }

  function diagramToast(text) {
    if (!text) return;
    if (window.__mdp && window.__mdp.showToast) window.__mdp.showToast(text);
    else if (window.__showToast) window.__showToast(text);
  }

  function diagramBackgroundColor() {
    var style = window.getComputedStyle(document.body);
    var color = style ? style.backgroundColor : '';
    if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return '#ffffff';
    return color;
  }

  function svgDimensions(svg) {
    var box = svg.viewBox && svg.viewBox.baseVal;
    if (box && box.width > 0 && box.height > 0) {
      return { x: box.x || 0, y: box.y || 0, width: box.width, height: box.height };
    }
    var rect = svg.getBoundingClientRect();
    return {
      x: 0,
      y: 0,
      width: Math.max(1, Math.round(rect.width || svg.clientWidth || 320)),
      height: Math.max(1, Math.round(rect.height || svg.clientHeight || 180))
    };
  }

  function serializedDiagram(container) {
    var svg = container.querySelector('svg');
    if (!svg) return null;
    var dims = svgDimensions(svg);
    var background = diagramBackgroundColor();
    var clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    clone.setAttribute('width', String(dims.width));
    clone.setAttribute('height', String(dims.height));
    clone.style.maxWidth = 'none';
    var backdrop = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    backdrop.setAttribute('x', String(dims.x));
    backdrop.setAttribute('y', String(dims.y));
    backdrop.setAttribute('width', String(dims.width));
    backdrop.setAttribute('height', String(dims.height));
    backdrop.setAttribute('fill', background);
    clone.insertBefore(backdrop, clone.firstChild);
    return {
      xml: new XMLSerializer().serializeToString(clone),
      width: dims.width,
      height: dims.height,
      background: background
    };
  }

  function diagramImage(container) {
    var info = serializedDiagram(container);
    if (!info) return Promise.reject(new Error('diagram SVG is missing'));
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(info.xml);
    return new Promise(function(resolve, reject) {
      var img = new Image();
      img.onload = function() {
        try {
          var maxSide = 8192;
          var scale = Math.min(2, maxSide / Math.max(info.width, info.height));
          if (!(scale > 0)) scale = 1;
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(info.width * scale));
          canvas.height = Math.max(1, Math.round(info.height * scale));
          var ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('canvas is unavailable');
          ctx.fillStyle = info.background;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = function() { reject(new Error('diagram image failed to load')); };
      img.src = url;
    });
  }

  function canvasToPngBlob(canvas) {
    return new Promise(function(resolve) {
      canvas.toBlob(function(blob) { resolve(blob); }, 'image/png');
    });
  }

  function flashDiagramAction(button) {
    var original = button.innerHTML;
    button.innerHTML = DIAGRAM_ICONS.check;
    button.classList.add('copied');
    setTimeout(function() {
      button.innerHTML = original;
      button.classList.remove('copied');
    }, DIAGRAM_ACTION_FLASH_MS);
  }

  function copyDiagramCode(container, button) {
    var source = container.getAttribute('data-mermaid-source') || '';
    if (!source) return;
    var cfg = previewConfig();
    var done = function() {
      flashDiagramAction(button);
      diagramToast(cfg.diagramCodeCopiedJs || 'Code copied');
    };
    if (window.__mdp && window.__mdp.copyText) {
      window.__mdp.copyText(source, done);
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(source).then(done, function() {});
    }
  }

  function copyDiagramImage(container, button) {
    var cfg = previewConfig();
    var fail = function() {
      diagramToast(cfg.diagramImageCopyFailedJs || 'Could not copy image');
    };
    button.disabled = true;
    diagramImage(container).then(function(canvas) {
      if (window.ipc && window.ipc.postMessage) {
        // 桌面页不是安全上下文，写原生剪贴板交给 Rust；结果由 Rust 回传 toast
        var dataUrl = canvas.toDataURL('image/png');
        window.ipc.postMessage('copy-image\n' + dataUrl.replace(/^data:image\/png;base64,/, ''));
        return;
      }
      if (!navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem === 'undefined') {
        throw new Error('clipboard API unavailable');
      }
      return canvasToPngBlob(canvas).then(function(blob) {
        if (!blob) throw new Error('PNG encoding failed');
        return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }).then(function() {
        flashDiagramAction(button);
        diagramToast(cfg.diagramImageCopiedJs || 'Image copied');
      });
    }).catch(fail).then(function() {
      button.disabled = false;
    });
  }

  function openDiagramFullscreen(container) {
    var info = serializedDiagram(container);
    if (!info || !window.__mdp || !window.__mdp.openLightbox) return;
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(info.xml);
    window.__mdp.openLightbox(url, '', null, true);
  }

  function diagramActionButton(action, label, icon) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'mdp-mermaid-action';
    button.setAttribute('data-mermaid-action', action);
    button.setAttribute('aria-label', label);
    button.title = label;
    button.innerHTML = icon;
    return button;
  }

  function attachMermaidActions(container) {
    if (!container.querySelector('svg')) return;
    var stale = container.querySelectorAll('.mdp-mermaid-actions');
    Array.prototype.forEach.call(stale, function(bar) {
      if (bar.parentNode) bar.parentNode.removeChild(bar);
    });
    var cfg = previewConfig();
    var bar = document.createElement('div');
    bar.className = 'mdp-mermaid-actions';
    bar.setAttribute('role', 'group');
    var codeBtn = diagramActionButton('code', cfg.diagramCopyCodeJs || 'Copy code', DIAGRAM_ICONS.code);
    var imageBtn = diagramActionButton('copy-image', cfg.diagramCopyImageJs || 'Copy image', DIAGRAM_ICONS.copy);
    var fullBtn = diagramActionButton('fullscreen', cfg.diagramFullscreenJs || 'View fullscreen', DIAGRAM_ICONS.fullscreen);
    codeBtn.addEventListener('click', function(event) {
      event.preventDefault();
      event.stopPropagation();
      copyDiagramCode(container, codeBtn);
    });
    imageBtn.addEventListener('click', function(event) {
      event.preventDefault();
      event.stopPropagation();
      copyDiagramImage(container, imageBtn);
    });
    fullBtn.addEventListener('click', function(event) {
      event.preventDefault();
      event.stopPropagation();
      openDiagramFullscreen(container);
    });
    bar.appendChild(codeBtn);
    bar.appendChild(imageBtn);
    bar.appendChild(fullBtn);
    container.appendChild(bar);
  }

  function renderMermaid(container, source) {
    if (!window.mermaid || !window.mermaid.render) return;
    var id = 'mdp-mermaid-' + (++mermaidSeq);
    var theme = currentMermaidTheme();
    try {
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme
      });
      Promise.resolve(window.mermaid.render(id, source)).then(function(result) {
        container.className = 'mdp-mermaid';
        container.dataset.mermaidTheme = theme;
        container.innerHTML = result.svg || result;
        attachMermaidActions(container);
      }).catch(function(err) {
        container.className = 'mdp-mermaid-error';
        container.textContent = source;
        container.title = err && err.message ? err.message : 'Mermaid render error';
      });
    } catch (err) {
      container.className = 'mdp-mermaid-error';
      container.textContent = source;
      container.title = err && err.message ? err.message : 'Mermaid render error';
    }
  }

  function rerenderMermaid() {
    var root = document.getElementById('preview');
    if (!root || !window.mermaid) return;
    var nodes = root.querySelectorAll('.mdp-mermaid[data-mermaid-source]');
    Array.prototype.forEach.call(nodes, function(container) {
      var source = container.dataset.mermaidSource;
      if (source) renderMermaid(container, source);
    });
  }

  function bindMermaidThemeSync() {
    if (mermaidThemeBound || !window.matchMedia) return;
    mermaidThemeBound = true;
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function() { rerenderMermaid(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  function enhanceMermaid(root) {
    if (!flags.mermaid || !window.mermaid) return;
    bindMermaidThemeSync();
    var nodes = root.querySelectorAll('pre > code.language-mermaid, pre > code.mermaid');
    Array.prototype.forEach.call(nodes, function(code) {
      var pre = code.parentElement;
      if (!pre || pre.dataset.mdpMermaid === '1') return;
      pre.dataset.mdpMermaid = '1';
      var source = code.textContent;
      var container = document.createElement('div');
      container.className = 'mdp-mermaid';
      container.dataset.mermaidSource = source;
      container.textContent = source;
      pre.parentNode.replaceChild(container, pre);
      renderMermaid(container, source);
    });
  }

  function enhanceTables(root) {
    var tables = root.querySelectorAll('table');
    Array.prototype.forEach.call(tables, function(table) {
      if (hasClassInTree(table, 'mdp-table-wrap')) return;
      var firstRow = table.querySelector('tr');
      var cellCount = firstRow ? firstRow.children.length : 0;
      if (cellCount < 4) return;

      var wrap = document.createElement('div');
      wrap.className = 'mdp-table-wrap';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
  }

  function alertClassFor(value) {
    var type = String(value || '').toLowerCase();
    if (type === 'note' || type === 'tip' || type === 'important' ||
        type === 'warning' || type === 'caution') {
      return 'markdown-alert-' + type;
    }
    return '';
  }

  function alertTypeFromClass(node) {
    var match = String(node && node.className || '').match(/\bmarkdown-alert-(note|tip|important|warning|caution)\b/i);
    return match ? match[1].toLowerCase() : '';
  }

  function alertLabelFor(type) {
    var labels = {
      note: 'Note',
      tip: 'Tip',
      important: 'Important',
      warning: 'Warning',
      caution: 'Caution'
    };
    return labels[type] || '';
  }

  function ensureAlertTitle(quote, type) {
    if (!quote || !type) return;
    var existing = quote.firstElementChild;
    if (existing && existing.classList && existing.classList.contains('markdown-alert-title')) return;

    var title = document.createElement('p');
    title.className = 'markdown-alert-title';
    title.textContent = alertLabelFor(type);
    quote.insertBefore(title, quote.firstChild);
  }

  function trimAlertLead(node) {
    while (node && node.firstChild) {
      var child = node.firstChild;
      if (child.nodeType === Node.TEXT_NODE && !child.nodeValue.trim()) {
        node.removeChild(child);
        continue;
      }
      if (child.nodeName === 'BR') {
        node.removeChild(child);
        continue;
      }
      break;
    }
  }

  function enhanceAlerts(root) {
    var quotes = root.querySelectorAll('blockquote');
    Array.prototype.forEach.call(quotes, function(quote) {
      var type = alertTypeFromClass(quote);
      var first = quote.firstElementChild || quote;
      var match = null;

      if (!type && first && first.firstChild && first.firstChild.nodeType === Node.TEXT_NODE) {
        match = first.firstChild.nodeValue.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i);
        if (match) type = String(match[1]).toLowerCase();
      }

      if (!type) return;

      var cls = alertClassFor(type);
      if (!cls) return;

      quote.classList.add(cls);
      if (match) {
        first.firstChild.nodeValue = first.firstChild.nodeValue.slice(match[0].length);
        trimAlertLead(first);
        if (first !== quote && !first.children.length && !first.textContent.trim()) {
          quote.removeChild(first);
        }
        trimAlertLead(quote);
      }
      ensureAlertTitle(quote, type);
    });
  }

  function markParts(text) {
    var parts = [];
    var cursor = 0;
    while (cursor < text.length) {
      var open = text.indexOf('==', cursor);
      if (open < 0) break;
      var close = text.indexOf('==', open + 2);
      if (close < 0) break;
      var body = text.slice(open + 2, close);
      if (!body.trim()) break;
      if (open > cursor) parts.push({ text: text.slice(cursor, open) });
      parts.push({ mark: body });
      cursor = close + 2;
    }
    if (!parts.length) return null;
    if (cursor < text.length) parts.push({ text: text.slice(cursor) });
    return parts;
  }

  function enhanceMarks(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function(node) {
        if (shouldSkipTextNode(node)) return NodeFilter.FILTER_REJECT;
        return node.nodeValue.indexOf('==') >= 0 ?
          NodeFilter.FILTER_ACCEPT :
          NodeFilter.FILTER_REJECT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function(node) {
      var parts = markParts(node.nodeValue);
      if (!parts) return;
      var frag = document.createDocumentFragment();
      parts.forEach(function(part) {
        if (part.text !== undefined) {
          frag.appendChild(document.createTextNode(part.text));
          return;
        }
        var mark = document.createElement('mark');
        mark.className = 'mdp-mark';
        mark.textContent = part.mark;
        frag.appendChild(mark);
      });
      node.parentNode.replaceChild(frag, node);
    });
  }

  function decodeFragment(value) {
    try {
      return decodeURIComponent(value);
    } catch (_) {
      return value;
    }
  }

  function updateHash(fragment) {
    // 桌面页通过 data:text/html 载入，改 hash 会被 Chromium/WebView2 拦截为非法顶层导航
    if (window.location && window.location.protocol === 'data:') return;
    try {
      if (window.history && window.history.pushState) {
        window.history.pushState(null, '', '#' + fragment);
        return;
      }
    } catch (_) {}

    try {
      window.location.hash = fragment;
    } catch (_) {}
  }

  function bindAnchorNavigation() {
    if (anchorNavigationBound) return;
    anchorNavigationBound = true;

    document.addEventListener('click', function(event) {
      var link = event.target && event.target.closest ?
        event.target.closest('#preview a[href]') :
        null;
      if (!link) return;

      var href = link.getAttribute('href') || '';
      if (href.charAt(0) !== '#') {
        var resolved = link.href || '';
        if (resolved.indexOf('file:') === 0 && window.ipc && window.ipc.postMessage) {
          event.preventDefault();
          window.ipc.postMessage('open-local-link:' + resolved);
        }
        return;
      }

      event.preventDefault();

      var fragment = href.slice(1);
      if (fragment.indexOf('mdp-open-file:') === 0 && window.ipc && window.ipc.postMessage) {
        var fileTarget = decodeFragment(fragment.slice('mdp-open-file:'.length));
        if (fileTarget) {
          window.ipc.postMessage('plugin-open-ref:' + JSON.stringify({
            kind: 'file',
            target: fileTarget
          }));
        }
        return;
      }
      if (fragment.indexOf('mdp-goto-symbol:') === 0 && window.ipc && window.ipc.postMessage) {
        var symBody = fragment.slice('mdp-goto-symbol:'.length);
        var qIdx = symBody.indexOf('?');
        var symTarget = decodeFragment(qIdx >= 0 ? symBody.slice(0, qIdx) : symBody);
        var queryStr = qIdx >= 0 ? symBody.slice(qIdx + 1) : '';
        var params = new URLSearchParams(queryStr);
        var importsRaw = params.get('imports') || '';
        var importsList = importsRaw
          ? importsRaw.split(',').map(function(s) { return s.trim(); }).filter(Boolean)
          : [];
        var anchorVal = params.get('anchor') || '';
        if (symTarget) {
          window.ipc.postMessage('plugin-open-ref:' + JSON.stringify({
            kind: 'symbol',
            target: symTarget,
            imports: importsList,
            anchor: anchorVal || null
          }));
        }
        return;
      }
      if (!fragment) {
        window.scrollTo(0, 0);
        updateHash(fragment);
        return;
      }

      var decoded = decodeFragment(fragment);
      var target = document.getElementById(decoded) || document.getElementById(fragment);
      if (!target) return;

      if (window.__jumpToAnchor) {
        window.__jumpToAnchor(fragment);
      } else {
        target.scrollIntoView({ block: 'start' });
      }
      updateHash(fragment);
    });
  }

  window.__setFeatureFlags = setFlags;

  window.__setKatexCss = function(css) {
    if (document.getElementById('katex-css')) return;
    var style = document.createElement('style');
    style.id = 'katex-css';
    style.textContent = css;
    document.head.appendChild(style);
  };

  window.__rerenderMermaid = rerenderMermaid;

  window.__enhancePreview = function(options) {
    var root = document.getElementById('preview');
    if (!root) return;
    bindAnchorNavigation();
    if (options && options.immediate) {
      enhanceTables(root);
      enhanceAlerts(root);
      enhanceMarks(root);
      idle(function() {
        enhanceMath(root);
        enhanceMermaid(root);
      });
      return;
    }
    idle(function() {
      enhanceTables(root);
      enhanceAlerts(root);
      enhanceMarks(root);
      enhanceMath(root);
      enhanceMermaid(root);
    });
  };
})();
