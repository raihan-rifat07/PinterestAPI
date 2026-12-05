/* PinterestAPI v7 Tier 1 — Search upgrades + Boards (frontend module).
 *
 * FULLY SELF-CONTAINED. The main script in public/index.html is an IIFE, so
 * none of its functions/vars are globals. This module therefore uses only
 * document.querySelector, fetch() to same-origin relative API paths, and
 * localStorage directly. It never touches the main script's state.
 *
 * Hooks (all read from the live DOM, verified against index.html):
 *  - Search submit: the gooey bar owns its input (#gooey-search input);
 *    Enter on it fires onSearch -> doSearch. setValue() is a SILENT setter.
 *    So runSearch() sets the value, then dispatches a real Enter keydown on
 *    the gooey input. Fallbacks: #pin-search-input / #header-search-input
 *    (their Enter handlers also call doSearch), then a self-fetched render.
 *  - Current query: #topbar-query-text text (set by showResultsTopbar).
 *  - Video card marker: .video-badge (bi-play-circle-fill) and/or
 *    .card-duration — see renderResults() in index.html.
 *  - Results grid: #grid (figure.card children, CSS multi-column masonry).
 *  - Boards: localStorage "pinapi_boards", shape {id,name,pins,createdAt}.
 *    Board detail: #board-detail (hidden attr) > #board-detail-grid.
 *    Board cards in the grid: .board-card[data-bid].
 *  - Toasts: window.sileoToast if it exists, else window.sileo, else own.
 *
 * Honest limits (see report): secret boards are tagged + badged, NOT hidden
 * from the owner's own boards grid (in this local-only app the owner is the
 * only viewer; hiding them there would lock the owner out). Pin sort is
 * view-only DOM reordering — stored board.pins order is never mutated.
 */
(function () {
  "use strict";

  var BOARDS_KEY = "pinapi_boards";
  var RED = "#E60023";

  /* ---------- tiny helpers ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c;
    });
  }
  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, ms);
    };
  }
  function uid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function toast(msg, kind) {
    try {
      if (typeof window.sileoToast === "function") { window.sileoToast(kind || "success", msg); return; }
      if (window.sileo) {
        var fn = (kind && window.sileo[kind]) || window.sileo.success;
        if (typeof fn === "function") {
          fn.call(window.sileo, { title: msg, id: "discover-toast-" + Date.now(), duration: 4000 });
          return;
        }
      }
    } catch (e) { /* fall through to own toast */ }
    var t = $("#discover-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "discover-toast";
      t.setAttribute("role", "status");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._t);
    t._t = setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  /* ---------- boards storage (own copy; main IIFE's getBoards is private) ---------- */
  function getBoards() {
    try { return JSON.parse(localStorage.getItem(BOARDS_KEY) || "[]") || []; }
    catch (e) { return []; }
  }
  function saveBoards(boards) {
    try { localStorage.setItem(BOARDS_KEY, JSON.stringify(boards)); } catch (e) { /* storage full/blocked */ }
  }
  function pinImg(p) { return (p && (p.medium || p.thumb || p.original)) || ""; }
  function pinTitle(p) { return (p && (p.title || p.description || "")) || ""; }
  function pinKey(p, i) { return String((p && p.id != null ? p.id : "idx-" + i)); }

  /* Normalise optional v7 fields without ever breaking {id,name,pins,createdAt}. */
  function ensureBoardExtras(board) {
    if (!board) return board;
    if (!Array.isArray(board.sections)) board.sections = [];
    if (typeof board.secret !== "boolean") board.secret = false;
    if (typeof board.header !== "string") board.header = "";
    var validIds = {};
    board.pins.forEach(function (p, i) { validIds[pinKey(p, i)] = true; });
    var seen = {};
    board.sections = board.sections.filter(function (s) {
      return s && typeof s.name === "string" && s.name.trim();
    }).map(function (s) {
      if (!s.id) s.id = uid("sec-");
      if (!Array.isArray(s.pinIds)) s.pinIds = [];
      s.pinIds = s.pinIds.map(String).filter(function (id) {
        if (!validIds[id] || seen[id]) return false;
        seen[id] = true; return true;
      });
      return s;
    });
    return board;
  }
  function loadBoard(id) {
    var boards = getBoards();
    var b = boards.find(function (x) { return String(x.id) === String(id); });
    return b ? ensureBoardExtras(b) : null;
  }
  function persistBoard(board) {
    var boards = getBoards();
    var i = boards.findIndex(function (x) { return String(x.id) === String(board.id); });
    if (i === -1) return false;
    boards[i] = board;
    saveBoards(boards);
    return true;
  }

  /* =====================================================================
     1. GUIDES + RELATED-SEARCH BUBBLES
     ===================================================================== */
  var guidesAbort = null;
  var lastGuideQuery = "";
  var suggestionsCache = []; /* normalised strings for the current query */
  var fallbackTimer = null;

  function currentQuery() {
    var t = $("#topbar-query-text");
    if (t && t.textContent.trim()) return t.textContent.trim();
    var g = $("#gooey-search input");
    if (g && g.value.trim()) return g.value.trim();
    var p = $("#pin-search-input");
    if (p && p.value.trim()) return p.value.trim();
    return "";
  }

  function normaliseSuggestions(j) {
    if (!j || !Array.isArray(j.suggestions)) return [];
    var out = [], seen = {};
    j.suggestions.forEach(function (s) {
      var text = typeof s === "string" ? s : (s && (s.text || s.query || s.label)) || "";
      text = String(text).trim();
      if (text && !seen[text.toLowerCase()]) { seen[text.toLowerCase()] = true; out.push(text); }
    });
    return out;
  }

  function fetchGuides(query) {
    if (!query) return;
    if (guidesAbort) { try { guidesAbort.abort(); } catch (e) {} }
    var ctrl = new AbortController();
    guidesAbort = ctrl;
    var to = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 10000);
    fetch("/api/pin/autocomplete?term=" + encodeURIComponent(query), { signal: ctrl.signal })
      .then(function (r) { clearTimeout(to); return r.json(); })
      .then(function (j) {
        if (ctrl !== guidesAbort) return; /* stale */
        var list = normaliseSuggestions(j).filter(function (s) {
          return s.toLowerCase() !== query.toLowerCase();
        }).slice(0, 8);
        suggestionsCache = list;
        renderGuides(list, query);
        ensureRelatedRail();
      })
      .catch(function () { /* aborted or offline: keep previous chips, never error UI */ });
  }
  var fetchGuidesDebounced = debounce(fetchGuides, 300);

  function ensureGuidesRail() {
    var topbar = $("#results-topbar");
    if (!topbar) return null;
    var rail = $("#discover-guides");
    if (rail) return rail;
    rail = document.createElement("div");
    rail.id = "discover-guides";
    rail.className = "discover-guides";
    rail.setAttribute("aria-label", "Search guides");
    rail.innerHTML =
      '<div class="discover-guides-row" role="group" aria-label="Guides">' +
        '<span class="discover-guides-label"><i class="bi bi-compass"></i> Guides</span>' +
        '<span class="discover-guides-chips" id="discover-guides-chips"></span>' +
      "</div>" +
      '<div class="discover-filter-row">' +
        '<div class="discover-seg" role="group" aria-label="Content type">' +
          '<button type="button" data-dfilter="all" class="on" aria-pressed="true">All</button>' +
          '<button type="button" data-dfilter="images" aria-pressed="false"><i class="bi bi-image"></i> Images</button>' +
          '<button type="button" data-dfilter="videos" aria-pressed="false"><i class="bi bi-play-circle-fill"></i> Videos</button>' +
        "</div>" +
        '<span class="discover-filter-count" id="discover-filter-count" aria-live="polite"></span>' +
      "</div>";
    topbar.insertAdjacentElement("afterend", rail);
    $all("[data-dfilter]", rail).forEach(function (btn) {
      btn.addEventListener("click", function () { setFilter(btn.dataset.dfilter); });
    });
    return rail;
  }

  function renderGuides(list, query) {
    var rail = ensureGuidesRail();
    if (!rail) return;
    var chips = $("#discover-guides-chips");
    if (!chips) return;
    if (!list.length) {
      rail.classList.add("discover-empty");
      chips.innerHTML = "";
      return;
    }
    rail.classList.remove("discover-empty");
    chips.innerHTML = "";
    list.forEach(function (term) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "discover-chip";
      b.textContent = term;
      b.title = "Search “" + term + "”";
      b.addEventListener("click", function () { runSearch(term); });
      chips.appendChild(b);
    });
  }

  function ensureRelatedRail() {
    var grid = $("#grid");
    if (!grid) return;
    var old = $(".discover-related", grid);
    var cards = $all(":scope > figure.card", grid);
    if (old) old.remove();
    if (cards.length < 12 || !suggestionsCache.length) return;
    var terms = suggestionsCache.slice(0, 6);
    var rail = document.createElement("div");
    rail.className = "discover-related";
    rail.innerHTML = '<h3><i class="bi bi-search"></i> Related searches</h3><div class="discover-related-chips"></div>';
    var box = $(".discover-related-chips", rail);
    terms.forEach(function (term) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "discover-chip";
      b.textContent = term;
      b.addEventListener("click", function () { runSearch(term); });
      box.appendChild(b);
    });
    cards[11].insertAdjacentElement("afterend", rail);
  }

  /* --- drive the site's own search (preferred); self-fetch render = fallback --- */
  function runSearch(q) {
    q = String(q || "").trim();
    if (!q) return;
    clearTimeout(fallbackTimer);
    var gooeyInput = $("#gooey-search input");
    var pinInput = $("#pin-search-input");
    var headerInput = $("#header-search-input");
    if (window.__gooeySearch && typeof window.__gooeySearch.setValue === "function") {
      try { window.__gooeySearch.setValue(q); } catch (e) {}
      try { if (typeof window.__gooeySearch.expand === "function") window.__gooeySearch.expand(); } catch (e) {}
    }
    [gooeyInput, pinInput, headerInput].forEach(function (inp) { if (inp) inp.value = q; });
    var fired = false;
    /* Gooey: Enter on its input fires onSearch -> doSearch (vendor file). */
    if (gooeyInput) {
      gooeyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      fired = true;
    }
    if (!fired && pinInput) {
      pinInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      fired = true;
    }
    if (!fired && headerInput) {
      headerInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      fired = true;
    }
    /* Verify the site's own search actually ran; if not, render ourselves. */
    fallbackTimer = setTimeout(function () {
      var shown = $("#topbar-query-text");
      if (!shown || shown.textContent.trim() !== q) fallbackSearch(q);
    }, 1500);
  }

  function perPage() {
    var active = $(".per-page-option.active");
    var n = active ? parseInt(active.dataset.value, 10) : NaN;
    return Number.isFinite(n) && n > 0 ? n : 50;
  }

  function fallbackSearch(q) {
    var grid = $("#grid");
    var meta = $("#results-meta");
    var topbar = $("#results-topbar");
    if (!grid) return;
    fetch("/api/pin/search?query=" + encodeURIComponent(q) + "&page=1&per_page=" + perPage())
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.status || !Array.isArray(j.results)) throw new Error("bad response");
        if (topbar) topbar.hidden = false;
        var qt = $("#topbar-query-text");
        if (qt) qt.textContent = q;
        if (meta) meta.innerHTML = "<strong>" + esc(j.total || j.results.length) + " results</strong><span class=\"stat\">fallback render</span>";
        grid.dataset.discoverFallback = "1";
        grid.innerHTML = j.results.map(function (item, i) {
          var isVideo = item.type === "video";
          var src = isVideo ? item.thumb : (item.medium || item.thumb || item.original);
          return '<figure class="card" data-dfb="' + i + '">' +
            (isVideo ? '<span class="video-badge"><i class="bi bi-play-circle-fill"></i></span>' : "") +
            (isVideo && item.duration ? '<span class="card-duration">' + esc(fmtDur(item.duration)) + "</span>" : "") +
            (src ? '<img loading="lazy" src="' + esc(src) + '" alt="" />' : '<div class="video-placeholder"><i class="bi bi-film"></i></div>') +
            "</figure>";
        }).join("");
        grid._discoverFallbackItems = j.results;
        $all("[data-dfb]", grid).forEach(function (card) {
          card.addEventListener("click", function () {
            var it = grid._discoverFallbackItems[parseInt(card.dataset.dfb, 10)];
            if (it && it.original) window.open(it.original, "_blank", "noopener");
          });
        });
        applyFilter();
        toast("Search restored (fallback render)");
      })
      .catch(function () { toast("Search failed — try again"); });
  }

  function fmtDur(s) {
    s = Math.round(Number(s) || 0);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  /* =====================================================================
     2. CONTENT-TYPE FILTERS (client-side, reversible, MutationObserver)
     ===================================================================== */
  var filterMode = "all";

  function isVideoCard(card) {
    return !!card.querySelector(".video-badge, .card-duration");
  }
  function gridCards() {
    var grid = $("#grid");
    return grid ? $all(":scope > figure.card", grid) : [];
  }
  function setFilter(mode) {
    filterMode = mode;
    $all("[data-dfilter]").forEach(function (btn) {
      var on = btn.dataset.dfilter === mode;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    applyFilter();
  }
  function applyFilter() {
    var cards = gridCards();
    if (!cards.length) { updateFilterCount(0, 0); return; }
    var videos = 0;
    cards.forEach(function (card) {
      var v = isVideoCard(card);
      if (v) videos++;
      var hide = (filterMode === "videos" && !v) || (filterMode === "images" && v);
      card.style.display = hide ? "none" : "";
    });
    updateFilterCount(videos, cards.length - videos);
  }
  function updateFilterCount(videos, images) {
    var el = $("#discover-filter-count");
    if (!el) return;
    el.textContent = filterMode === "videos" ? videos + (videos === 1 ? " video" : " videos")
      : filterMode === "images" ? images + (images === 1 ? " image" : " images")
      : videos + (videos === 1 ? " video" : " videos") + " · " + images + " images";
  }

  /* =====================================================================
     3 + 4. BOARDS — header, secret, sections, sort, More ideas / All saves
     ===================================================================== */
  var currentBoardId = null;   /* captured from .board-card click (capture phase) */
  var boardUiBoardId = null;   /* board the injected UI currently shows */
  var boardTab = "saves";      /* 'saves' | 'ideas' */
  var boardSort = "newest";    /* 'newest' | 'oldest' | 'az' — VIEW ONLY */
  var ideasLoadedFor = "";     /* boardId that the ideas grid was built for */
  var ideasLoading = false;
  var regroupGuard = false;    /* true while regroupBoardGrid mutates the grid:
                                  the #board-detail-grid observer must not
                                  re-enter regroup for its own appends, or the
                                  observer <-> regroup pair loops forever and
                                  freezes the tab (appendChild always fires a
                                  childList mutation, even in sorted order). */

  function sectionOf(board, pin, idx) {
    var key = pinKey(pin, idx);
    var sec = board.sections.find(function (s) { return s.pinIds.indexOf(key) !== -1; });
    return sec || null;
  }
  function boardPinIndex(board, pin, idx) {
    return board.pins.findIndex(function (p, i) { return pinKey(p, i) === pinKey(pin, idx); });
  }

  /* --- boards-grid: tag secret cards (class + lock badge) --- */
  function tagSecretCards() {
    var grid = $("#boards-grid");
    if (!grid) return;
    $all(".board-card[data-bid]", grid).forEach(function (card) {
      var b = loadBoard(card.dataset.bid);
      if (!b) return;
      card.classList.toggle("discover-secret", !!b.secret);
      var badge = $(".discover-lock-badge", card);
      if (b.secret && !badge) {
        badge = document.createElement("span");
        badge.className = "discover-lock-badge";
        badge.innerHTML = '<i class="bi bi-lock-fill"></i> Secret';
        var name = $(".board-sugg-name", card) || card;
        name.insertAdjacentElement("afterend", badge);
      } else if (!b.secret && badge) {
        badge.remove();
      }
    });
  }

  function resolveBoard() {
    var nameEl = $("#board-detail-name");
    var name = nameEl ? nameEl.textContent.trim() : "";
    var gridCount = $all(":scope > figure.card", $("#board-detail-grid") || document).length;
    if (currentBoardId) {
      var byId = loadBoard(currentBoardId);
      if (byId) return byId;
    }
    var boards = getBoards().map(ensureBoardExtras);
    var match = boards.filter(function (b) { return b.name === name; });
    if (match.length === 1) return match[0];
    var byCount = match.find(function (b) { return b.pins.length === gridCount; });
    return byCount || match[0] || null;
  }

  function ensureBoardUi() {
    var detail = $("#board-detail");
    if (!detail) return null;
    var ui = $("#discover-board-ui");
    if (ui) return ui;
    ui = document.createElement("div");
    ui.id = "discover-board-ui";
    ui.innerHTML =
      '<div class="discover-banner" id="discover-banner">' +
        '<div class="discover-banner-img" id="discover-banner-img"></div>' +
        '<div class="discover-banner-body">' +
          '<h2 id="discover-banner-title"></h2>' +
          '<p id="discover-banner-meta"></p>' +
          '<span class="discover-secret-pill" id="discover-secret-pill" hidden><i class="bi bi-lock-fill"></i> Secret — only you can see this board</span>' +
        "</div>" +
        '<button type="button" class="discover-cover-btn" id="discover-cover-btn"><i class="bi bi-image"></i> Change cover</button>' +
        '<div class="discover-cover-picker" id="discover-cover-picker" hidden></div>' +
      "</div>" +
      '<div class="discover-board-bar">' +
        '<button type="button" class="discover-secret-toggle" id="discover-secret-toggle" aria-pressed="false"><i class="bi bi-lock"></i> <span>Secret off</span></button>' +
        '<label class="discover-sort">Sort ' +
          '<select id="discover-sort" aria-label="Sort pins in this board">' +
            '<option value="newest">Newest</option>' +
            '<option value="oldest">Oldest</option>' +
            '<option value="az">A–Z (title)</option>' +
          "</select></label>" +
      "</div>" +
      '<div class="discover-tabs" role="tablist" aria-label="Board views">' +
        '<button type="button" id="discover-tab-saves" role="tab" aria-selected="true" class="on">All saves</button>' +
        '<button type="button" id="discover-tab-ideas" role="tab" aria-selected="false">More ideas</button>' +
      "</div>" +
      '<div class="discover-sections" id="discover-sections"></div>' +
      '<div class="discover-ideas" id="discover-ideas" hidden>' +
        '<p class="discover-ideas-note">More ideas (from your saves) — related pins for this board. Save any you like.</p>' +
        '<div class="discover-ideas-grid" id="discover-ideas-grid"></div>' +
      "</div>";
    var back = $("#board-back", detail);
    detail.insertBefore(ui, back || detail.firstChild);
    $("#discover-cover-btn", ui).addEventListener("click", function (e) {
      e.stopPropagation();
      toggleCoverPicker();
    });
    $("#discover-secret-toggle", ui).addEventListener("click", toggleSecret);
    $("#discover-sort", ui).addEventListener("change", function (e) {
      boardSort = e.target.value;
      regroupBoardGrid();
    });
    $("#discover-tab-saves", ui).addEventListener("click", function () { setBoardTab("saves"); });
    $("#discover-tab-ideas", ui).addEventListener("click", function () { setBoardTab("ideas"); });
    document.addEventListener("click", function (e) {
      var picker = $("#discover-cover-picker");
      if (picker && !picker.hidden && !e.target.closest("#discover-cover-picker") && !e.target.closest("#discover-cover-btn")) picker.hidden = true;
      var openMenu = $(".discover-move-menu:not([hidden])");
      if (openMenu && !e.target.closest(".discover-move-menu") && !e.target.closest(".discover-move-btn")) openMenu.hidden = true;
    });
    return ui;
  }

  function refreshBoardUi(board) {
    var ui = ensureBoardUi();
    if (!ui || !board) return;
    boardUiBoardId = board.id;
    $("#discover-banner-title", ui).textContent = board.name;
    $("#discover-banner-meta", ui).textContent = board.pins.length + (board.pins.length === 1 ? " Pin" : " Pins");
    var imgBox = $("#discover-banner-img", ui);
    var cover = board.header || (board.pins[0] ? pinImg(board.pins[0]) : "");
    imgBox.innerHTML = cover
      ? '<img src="' + esc(cover) + '" alt="" loading="lazy" />'
      : '<div class="discover-banner-empty"><i class="bi bi-images"></i></div>';
    var pill = $("#discover-secret-pill", ui);
    if (pill) pill.hidden = !board.secret;
    var tog = $("#discover-secret-toggle", ui);
    if (tog) {
      tog.setAttribute("aria-pressed", String(!!board.secret));
      tog.innerHTML = board.secret
        ? '<i class="bi bi-lock-fill"></i> <span>Secret on</span>'
        : '<i class="bi bi-lock"></i> <span>Secret off</span>';
      tog.classList.toggle("on", !!board.secret);
    }
    var sortSel = $("#discover-sort", ui);
    if (sortSel) sortSel.value = boardSort;
    renderSectionsRow(board);
    if (boardTab === "ideas" && ideasLoadedFor !== String(board.id)) loadMoreIdeas(board);
    if (boardTab === "saves") { var g = $("#board-detail-grid"); if (g) g.style.display = ""; }
  }

  function toggleSecret() {
    var board = loadBoard(boardUiBoardId);
    if (!board) return;
    board.secret = !board.secret;
    persistBoard(board);
    refreshBoardUi(board);
    tagSecretCards();
    toast(board.secret ? "Board is now secret — only you can see it" : "Board is public again");
  }

  function toggleCoverPicker() {
    var board = loadBoard(boardUiBoardId);
    var picker = $("#discover-cover-picker");
    if (!board || !picker) return;
    if (!picker.hidden) { picker.hidden = true; return; }
    var html = "";
    if (board.header) html += '<button type="button" class="discover-cover-opt" data-cover=""><i class="bi bi-x-circle"></i> Remove header (use first pin)</button>';
    html += board.pins.slice(0, 24).map(function (p) {
      var u = pinImg(p);
      return u ? '<button type="button" class="discover-cover-opt" data-cover="' + esc(u) + '" title="' + esc(pinTitle(p)) + '"><img src="' + esc(u) + '" alt="" loading="lazy" /></button>' : "";
    }).join("");
    picker.innerHTML = html || '<p class="discover-cover-none">No pins in this board yet.</p>';
    picker.hidden = false;
    $all("[data-cover]", picker).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var b = loadBoard(boardUiBoardId);
        if (!b) return;
        b.header = btn.dataset.cover || "";
        persistBoard(b);
        picker.hidden = true;
        refreshBoardUi(b);
        toast(b.header ? "Board cover updated" : "Board header removed");
      });
    });
  }

  /* --- sections --- */
  function renderSectionsRow(board) {
    var box = $("#discover-sections");
    if (!box) return;
    box.innerHTML = "";
    if (!board.sections.length) {
      var add = document.createElement("button");
      add.type = "button";
      add.className = "discover-sec-add";
      add.innerHTML = '<i class="bi bi-plus-lg"></i> Add section';
      add.addEventListener("click", function () { createSection(board); });
      box.appendChild(add);
      return;
    }
    board.sections.forEach(function (sec) {
      var chip = document.createElement("span");
      chip.className = "discover-sec-chip";
      chip.innerHTML = '<i class="bi bi-folder"></i> <span class="discover-sec-name"></span>' +
        ' <span class="discover-sec-count">(' + sec.pinIds.length + ")</span>" +
        ' <button type="button" class="discover-sec-rename" title="Rename section" aria-label="Rename section"><i class="bi bi-pencil"></i></button>' +
        ' <button type="button" class="discover-sec-del" title="Delete section" aria-label="Delete section"><i class="bi bi-x-lg"></i></button>';
      $(".discover-sec-name", chip).textContent = sec.name;
      $(".discover-sec-rename", chip).addEventListener("click", function () {
        var name = window.prompt("Rename section", sec.name);
        if (name && name.trim()) {
          var b = loadBoard(boardUiBoardId);
          if (!b) return;
          var s = b.sections.find(function (x) { return x.id === sec.id; });
          if (s) { s.name = name.trim(); persistBoard(b); refreshBoardUi(b); regroupBoardGrid(); }
        }
      });
      $(".discover-sec-del", chip).addEventListener("click", function () {
        if (!window.confirm('Delete section "' + sec.name + '"? Its pins move to Unsorted.')) return;
        var b = loadBoard(boardUiBoardId);
        if (!b) return;
        b.sections = b.sections.filter(function (x) { return x.id !== sec.id; });
        persistBoard(b);
        refreshBoardUi(b);
        regroupBoardGrid();
        toast("Section deleted — pins moved to Unsorted");
      });
      box.appendChild(chip);
    });
    var addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "discover-sec-add";
    addBtn.innerHTML = '<i class="bi bi-plus-lg"></i> Add section';
    addBtn.addEventListener("click", function () { createSection(board); });
    box.appendChild(addBtn);
  }

  function createSection(board) {
    var name = window.prompt("Section name", "");
    if (!name || !name.trim()) return;
    var b = loadBoard(boardUiBoardId) || board;
    if (!b) return;
    b.sections.push({ id: uid("sec-"), name: name.trim().slice(0, 60), pinIds: [] });
    persistBoard(b);
    refreshBoardUi(b);
    regroupBoardGrid();
    toast('Section "' + name.trim() + '" created');
  }

  function movePinToSection(pinIdx, sectionId) {
    var board = loadBoard(boardUiBoardId);
    if (!board) return;
    var pin = board.pins[pinIdx];
    if (!pin) return;
    var key = pinKey(pin, pinIdx);
    board.sections.forEach(function (s) {
      s.pinIds = s.pinIds.filter(function (id) { return id !== key; });
    });
    if (sectionId) {
      var sec = board.sections.find(function (s) { return s.id === sectionId; });
      if (sec && sec.pinIds.indexOf(key) === -1) sec.pinIds.push(key);
    }
    persistBoard(board);
    refreshBoardUi(board);
    regroupBoardGrid();
  }

  /* Per-pin "Move to section" button on board-detail cards. The main code
     owns the card click (openModal via data-bidx), so we only ADD a button
     node — never rebuild cards, so main handlers survive. */
  function attachMoveButtons() {
    var grid = $("#board-detail-grid");
    var board = loadBoard(boardUiBoardId) || resolveBoard();
    if (!grid || !board) return;
    $all(":scope > figure.card", grid).forEach(function (card) {
      if ($(".discover-move-btn", card)) return;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "discover-move-btn";
      btn.title = "Move to section";
      btn.setAttribute("aria-label", "Move pin to section");
      btn.innerHTML = '<i class="bi bi-folder-symlink"></i>';
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        openMoveMenu(card, board);
      });
      card.appendChild(btn);
    });
  }

  function openMoveMenu(card, board) {
    var old = $(".discover-move-menu", card);
    if (old) { old.hidden = !old.hidden; return; }
    $all(".discover-move-menu").forEach(function (m) { m.hidden = true; });
    var idx = parseInt(card.dataset.bidx, 10);
    if (!Number.isFinite(idx)) idx = Array.prototype.indexOf.call(card.parentNode.children, card);
    var menu = document.createElement("div");
    menu.className = "discover-move-menu";
    menu.setAttribute("role", "menu");
    var html = '<button type="button" data-sec="">Unsorted</button>';
    html += board.sections.map(function (s) {
      return '<button type="button" data-sec="' + esc(s.id) + '">' + esc(s.name) + "</button>";
    }).join("");
    html += '<button type="button" data-sec="__new"><i class="bi bi-plus-lg"></i> New section…</button>';
    menu.innerHTML = html;
    card.appendChild(menu);
    $all("button", menu).forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        menu.hidden = true;
        if (b.dataset.sec === "__new") {
          createSection(board);
          return;
        }
        movePinToSection(idx, b.dataset.sec || null);
        var secName = b.dataset.sec
          ? (board.sections.find(function (s) { return s.id === b.dataset.sec; }) || {}).name
          : "Unsorted";
        toast("Moved to " + (secName || "Unsorted"));
      });
    });
  }

  /* Group + sort the board-detail grid by moving existing DOM nodes only.
     SORT IS VIEW-ONLY: board.pins order in localStorage is never changed.
     Newest = reverse stored order (pins are appended when saved);
     Oldest = stored order; A–Z = by title/description. */
  function regroupBoardGrid() {
    var grid = $("#board-detail-grid");
    if (!grid) return;
    var board = loadBoard(boardUiBoardId) || resolveBoard();
    if (!board || boardTab !== "saves") return;
    // Guard the grid observer (below) while we reorder: our own appends
    // must not re-trigger onBoardDetailMaybeOpen -> regroup -> appends...
    regroupGuard = true;
    setTimeout(function () { regroupGuard = false; }, 0);
    $all(".discover-sec-head", grid).forEach(function (h) { h.remove(); });
    var cards = $all(":scope > figure.card", grid);
    if (!cards.length) return;
    var cardByKey = {};
    cards.forEach(function (card) {
      var idx = parseInt(card.dataset.bidx, 10);
      var pin = Number.isFinite(idx) ? board.pins[idx] : null;
      cardByKey[pin ? pinKey(pin, idx) : "dom-" + cards.indexOf(card)] = card;
      card._discoverPinIdx = Number.isFinite(idx) ? idx : -1;
      card._discoverTitle = pin ? pinTitle(pin).toLowerCase() : "";
    });
    function sortCards(list) {
      return list.slice().sort(function (a, b) {
        if (boardSort === "az") return (a._discoverTitle || "").localeCompare(b._discoverTitle || "");
        if (boardSort === "newest") return (b._discoverPinIdx || 0) - (a._discoverPinIdx || 0);
        return (a._discoverPinIdx || 0) - (b._discoverPinIdx || 0);
      });
    }
    if (!board.sections.length) {
      sortCards(cards).forEach(function (c) { grid.appendChild(c); });
      return;
    }
    var groups = board.sections.map(function (sec) {
      return {
        name: sec.name,
        cards: cards.filter(function (c) {
          var idx = c._discoverPinIdx;
          var pin = idx >= 0 ? board.pins[idx] : null;
          return pin && sec.pinIds.indexOf(pinKey(pin, idx)) !== -1;
        })
      };
    });
    var inSection = {};
    groups.forEach(function (g) { g.cards.forEach(function (c) { inSection[cards.indexOf(c)] = true; }); });
    var unsorted = cards.filter(function (c, i) { return !inSection[i]; });
    groups.push({ name: "Unsorted", cards: unsorted });
    groups.forEach(function (g) {
      if (!g.cards.length) return;
      var head = document.createElement("div");
      head.className = "discover-sec-head";
      head.innerHTML = '<i class="bi bi-folder"></i> <span></span> <span class="discover-sec-head-count"></span>';
      head.querySelector("span").textContent = g.name;
      head.querySelector(".discover-sec-head-count").textContent = g.cards.length + (g.cards.length === 1 ? " Pin" : " Pins");
      grid.appendChild(head);
      sortCards(g.cards).forEach(function (c) { grid.appendChild(c); });
    });
  }

  /* --- tabs: All saves / More ideas --- */
  function setBoardTab(tab) {
    boardTab = tab;
    var savesBtn = $("#discover-tab-saves");
    var ideasBtn = $("#discover-tab-ideas");
    if (savesBtn) { savesBtn.classList.toggle("on", tab === "saves"); savesBtn.setAttribute("aria-selected", String(tab === "saves")); }
    if (ideasBtn) { ideasBtn.classList.toggle("on", tab === "ideas"); ideasBtn.setAttribute("aria-selected", String(tab === "ideas")); }
    var grid = $("#board-detail-grid");
    var ideas = $("#discover-ideas");
    if (grid) grid.style.display = tab === "saves" ? "" : "none";
    if (ideas) ideas.hidden = tab !== "ideas";
    if (tab === "ideas") {
      var board = loadBoard(boardUiBoardId) || resolveBoard();
      if (board) loadMoreIdeas(board);
    } else {
      regroupBoardGrid();
    }
  }

  function loadMoreIdeas(board) {
    var box = $("#discover-ideas-grid");
    if (!box || ideasLoading) return;
    if (ideasLoadedFor === String(board.id) && box.children.length) return;
    ideasLoading = true;
    ideasLoadedFor = String(board.id);
    box.innerHTML = '<p class="discover-ideas-loading"><span class="discover-spinner"></span> Finding ideas from your saves…</p>';
    var seeds = board.pins.filter(function (p) { return p && p.id; }).slice(0, 3);
    var jobs;
    if (seeds.length) {
      jobs = seeds.map(function (p) {
        return fetch("/api/pin/related?id=" + encodeURIComponent(p.id) + "&num=8")
          .then(function (r) { return r.json(); })
          .then(function (j) { return (j && j.status && Array.isArray(j.results)) ? j.results : []; })
          .catch(function () { return []; });
      });
    } else {
      jobs = [fetch("/api/pin/search?query=" + encodeURIComponent(board.name) + "&per_page=8&page=1")
        .then(function (r) { return r.json(); })
        .then(function (j) { return (j && j.status && Array.isArray(j.results)) ? j.results : []; })
        .catch(function () { return []; })];
    }
    Promise.all(jobs).then(function (lists) {
      ideasLoading = false;
      var seen = {};
      var have = {};
      board.pins.forEach(function (p, i) { have[pinKey(p, i)] = true; });
      var items = [];
      lists.forEach(function (list) {
        list.forEach(function (it) {
          if (!it || !it.id) return;
          var k = String(it.id);
          if (seen[k] || have[k]) return;
          seen[k] = true;
          items.push(it);
        });
      });
      renderIdeas(board, items.slice(0, 24));
    }).catch(function () {
      ideasLoading = false;
      box.innerHTML = '<p class="discover-ideas-empty">Couldn’t load ideas right now — try again.</p>';
    });
  }

  function renderIdeas(board, items) {
    var box = $("#discover-ideas-grid");
    if (!box) return;
    if (!items.length) {
      box.innerHTML = '<p class="discover-ideas-empty">No more ideas found for this board yet.</p>';
      return;
    }
    box.innerHTML = "";
    items.forEach(function (it) {
      var card = document.createElement("figure");
      card.className = "card discover-idea-card";
      var isVideo = it.type === "video";
      var src = isVideo ? it.thumb : (it.medium || it.thumb || it.original);
      card.innerHTML =
        (isVideo ? '<span class="video-badge"><i class="bi bi-play-circle-fill"></i></span>' : "") +
        (isVideo && it.duration ? '<span class="card-duration">' + esc(fmtDur(it.duration)) + "</span>" : "") +
        (src ? '<img loading="lazy" src="' + esc(src) + '" alt="" />' : '<div class="video-placeholder"><i class="bi bi-film"></i></div>') +
        '<button type="button" class="discover-idea-save"><i class="bi bi-plus-lg"></i> Save</button>';
      $(".discover-idea-save", card).addEventListener("click", function (e) {
        e.stopPropagation();
        var b = loadBoard(board.id);
        if (!b) return;
        if (b.pins.some(function (p, i) { return pinKey(p, i) === String(it.id); })) {
          toast("Already in this board");
          return;
        }
        b.pins.push(it);
        persistBoard(b);
        refreshBoardUi(b);
        e.target.closest("button").disabled = true;
        e.target.closest("button").innerHTML = '<i class="bi bi-check-lg"></i> Saved';
        toast('Saved to "' + b.name + '"');
      });
      box.appendChild(card);
    });
  }

  /* --- board-detail open detection --- */
  function onBoardDetailMaybeOpen() {
    var detail = $("#board-detail");
    if (!detail || detail.hidden) return;
    var board = resolveBoard();
    if (!board) return;
    var firstOpen = boardUiBoardId !== String(board.id);
    if (firstOpen) { boardTab = "saves"; ideasLoadedFor = ""; }
    refreshBoardUi(board);
    attachMoveButtons();
    regroupBoardGrid();
  }

  /* =====================================================================
     INIT + OBSERVERS
     ===================================================================== */
  function onSearchChanged() {
    var q = currentQuery();
    var topbar = $("#results-topbar");
    if (!topbar || topbar.hidden || !q) return;
    ensureGuidesRail();
    if (q !== lastGuideQuery) {
      lastGuideQuery = q;
      suggestionsCache = [];
      fetchGuidesDebounced(q);
    }
    applyFilter();
  }

  function init() {
    /* Search: react to a search running (topbar text / visibility). */
    var topbarText = $("#topbar-query-text");
    if (topbarText) {
      new MutationObserver(debounce(onSearchChanged, 120)).observe(topbarText, { childList: true, characterData: true, subtree: true });
    }
    var topbar = $("#results-topbar");
    if (topbar) {
      new MutationObserver(function () { onSearchChanged(); }).observe(topbar, { attributes: true, attributeFilter: ["hidden"] });
    }
    /* Results grid: re-apply filter + re-insert related rail on every render. */
    var grid = $("#grid");
    if (grid) {
      var gridTimer = null;
      new MutationObserver(function () {
        clearTimeout(gridTimer);
        gridTimer = setTimeout(function () {
          delete grid.dataset.discoverFallback;
          applyFilter();
          ensureRelatedRail();
        }, 60);
      }).observe(grid, { childList: true });
    }
    /* Boards grid: tag secret cards whenever it re-renders. */
    var boardsGrid = $("#boards-grid");
    if (boardsGrid) {
      boardsGrid.addEventListener("click", function (e) {
        var card = e.target.closest ? e.target.closest(".board-card[data-bid]") : null;
        if (card) currentBoardId = card.dataset.bid;
      }, true);
      new MutationObserver(function () { tagSecretCards(); }).observe(boardsGrid, { childList: true, subtree: true });
      tagSecretCards();
    }
    /* Board detail: open detection + grid re-render handling. */
    var detail = $("#board-detail");
    if (detail) {
      new MutationObserver(function () { onBoardDetailMaybeOpen(); }).observe(detail, { attributes: true, attributeFilter: ["hidden"] });
    }
    var detailGrid = $("#board-detail-grid");
    if (detailGrid) {
      new MutationObserver(function () {
        if (regroupGuard) return; // our own regroup appends — not a real change
        if (!detail || detail.hidden) return;
        onBoardDetailMaybeOpen();
      }).observe(detailGrid, { childList: true });
    }
    /* If a search/board is already on screen when this module loads. */
    onSearchChanged();
    onBoardDetailMaybeOpen();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  /* Small debug surface (read-only state, no main-script access). */
  window.PinDiscoverV7 = {
    version: "7.0.0-tier1",
    currentQuery: currentQuery,
    runSearch: runSearch,
    setFilter: setFilter
  };
})();
