/* PinterestAPI v7 — Lens + in-pin visual search (frontend module).
 *
 * Fresh implementation from the v7 REA spec (01-lens.md). No Pinterest
 * site code copied. Fully self-contained: the main page script is an
 * IIFE, so NONE of its helpers ($, state, toast, doSearch, openModal)
 * are globals — everything here is defined locally.
 *
 * Honest limits (shown in the UI where they apply):
 * - Web Lens is upload-only; there is no live camera (app-only).
 * - There is no public Pinterest Lens/object-detection endpoint, so
 *   "visual search" here is an approximation: the crop box is a visual
 *   selection aid and results come from the existing keyword search
 *   (/api/pin/search) and related pins (/api/pin/related).
 * - Clicking a result opens it in this module's own lightbox, NOT the
 *   site's pin modal: openModal() lives inside the main IIFE and the
 *   ?pin= deep link only opens a pin that is already in the current
 *   feed/search list (mgMaybeOpenDeepPin), so navigating to ?pin=<id>
 *   would usually just reload the home feed and lose the Lens state.
 */
(function () {
  "use strict";

  if (window.__pinapiLens) return;
  window.__pinapiLens = { version: "7.0.0" };

  var API_BASE = ""; // same-origin relative paths, like the main script
  var RECENT_KEY = "pinapi_v7_lens_recent";
  var RECENT_MAX = 8;
  var CROP_MIN = 48; // px, per spec
  var GENERIC_CHIPS = ["similar style", "similar colour", "same pattern"];
  var STOPWORDS = { the: 1, a: 1, an: 1, and: 1, of: 1, to: 1, in: 1, on: 1, for: 1, with: 1, by: 1, is: 1, it: 1, this: 1, that: 1 };

  /* ── tiny helpers ─────────────────────────────────────────── */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  /* Toast: the main script's sileoToast is NOT global (IIFE), so try the
   * global sileo lib first, then the page's #toast node, then our own. */
  function toast(type, title, desc) {
    try {
      if (typeof window.sileoToast === "function") { window.sileoToast(type, title, desc); return; }
      if (window.sileo && typeof window.sileo[type] === "function") {
        window.sileo[type]({ title: title, description: desc, id: "lens-toast-" + Date.now(), duration: 4000 });
        return;
      }
    } catch (e) { /* fall through to own toast */ }
    var t = $("toast");
    if (t) {
      t.textContent = desc ? title + " — " + desc : title;
      t.classList.add("show");
      clearTimeout(t._lensT);
      t._lensT = setTimeout(function () { t.classList.remove("show"); }, 3200);
      return;
    }
    var own = $("lens-toast");
    if (!own) {
      own = el("div", "lens-toast");
      own.id = "lens-toast";
      own.setAttribute("role", "status");
      document.body.appendChild(own);
    }
    own.textContent = desc ? title + " — " + desc : title;
    own.classList.add("show");
    clearTimeout(own._t);
    own._t = setTimeout(function () { own.classList.remove("show"); }, 3200);
  }
  function toastInfo(title, desc) { toast("info", title, desc); }
  function toastError(title, desc) { toast("error", title, desc); }

  function keywordFromFilename(name) {
    return String(name || "")
      .replace(/\.[^.]+$/, "")          // strip extension
      .replace(/[_-]+/g, " ")           // leopard-print -> leopard print
      .replace(/[^a-z0-9 ]/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, 80);
  }

  function pinIdFromUrl() {
    try { return new URLSearchParams(location.search).get("pin") || ""; }
    catch (e) { return ""; }
  }
  function isNumericId(id) { return /^\d+$/.test(String(id || "")); }

  /* ── recent uploads (localStorage, thumbnails only) ───────── */
  function getRecent() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); }
    catch (e) { return []; }
  }
  function saveRecent(list) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); }
    catch (e) { /* storage full / private mode — recent strip just stays empty */ }
  }
  function thumbDataUrl(img, done) {
    try {
      var max = 160, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      if (!w || !h) return done(null);
      var s = Math.min(1, max / Math.max(w, h));
      var c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * s));
      c.height = Math.max(1, Math.round(h * s));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      done(c.toDataURL("image/jpeg", 0.8));
    } catch (e) { done(null); } // tainted canvas (no CORS) — no thumbnail stored
  }
  function pushRecent(thumb, kw) {
    if (!thumb) return;
    var list = getRecent().filter(function (r) { return r.t !== thumb; });
    list.unshift({ t: thumb, k: kw || "", ts: Date.now() });
    saveRecent(list);
    renderRecent();
  }

  /* ── shared crop box (draggable + resizable, mouse + touch) ──
   * host: position:relative element the box lives in. The box is kept
   * in px, clamped to the host rect; min side 48px. Keyboard: arrows
   * move, +/- resize (per spec §E.7). onChange fires (debounced by
   * the caller) with the box as fractions of the host. */
  function makeCropper(host, opts) {
    opts = opts || {};
    var box = el("div", "lens-crop");
    box.setAttribute("tabindex", "0");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Crop selection. Arrow keys move, plus and minus resize.");
    ["nw", "ne", "sw", "se"].forEach(function (pos) {
      var h = el("span", "lens-crop-handle lens-crop-" + pos);
      h.dataset.pos = pos;
      h.setAttribute("aria-label", "Resize " + pos);
      box.appendChild(h);
    });
    host.appendChild(box);

    var state = { x: 0, y: 0, w: 0, h: 0 };
    function hostRect() { return host.getBoundingClientRect(); }
    function apply() {
      box.style.left = state.x + "px";
      box.style.top = state.y + "px";
      box.style.width = state.w + "px";
      box.style.height = state.h + "px";
      if (opts.onChange) opts.onChange(boxFractions());
    }
    function boxFractions() {
      var r = hostRect();
      if (!r.width || !r.height) return { x: 0, y: 0, w: 0, h: 0 };
      return { x: state.x / r.width, y: state.y / r.height, w: state.w / r.width, h: state.h / r.height };
    }
    function initBox() {
      var r = hostRect();
      if (!r.width || !r.height) return;
      var w = Math.min(r.width * 0.7, r.height * 0.7);
      w = Math.max(CROP_MIN, w);
      var h = w;
      if (h > r.height * 0.9) { h = r.height * 0.9; w = h; }
      state = { x: (r.width - w) / 2, y: (r.height - h) / 2, w: w, h: h };
      apply();
    }
    function moveTo(cx, cy) { // centre the box on host-relative point (zone dots)
      var r = hostRect();
      var w = Math.max(CROP_MIN, Math.min(r.width * 0.45, r.height * 0.45));
      state = {
        x: clamp(cx - w / 2, 0, Math.max(0, r.width - w)),
        y: clamp(cy - w / 2, 0, Math.max(0, r.height - w)),
        w: w, h: w
      };
      apply();
    }
    initBox();

    var drag = null;
    function onPointerDown(e) {
      var handle = e.target.closest ? e.target.closest(".lens-crop-handle") : null;
      var r = hostRect();
      drag = {
        // Bare corner id ("nw"/"ne"/"sw"/"se") — NOT "resize-nw": the
        // word "resize" itself contains "e", which would falsely match
        // the east-branch check in onPointerMove.
        mode: handle ? handle.dataset.pos : "move",
        px: e.clientX, py: e.clientY,
        x: state.x, y: state.y, w: state.w, h: state.h,
        hw: r.width, hh: r.height
      };
      try { box.setPointerCapture(e.pointerId); } catch (err) { /* no capture */ }
      e.preventDefault();
      e.stopPropagation();
    }
    function onPointerMove(e) {
      if (!drag) return;
      var dx = e.clientX - drag.px, dy = e.clientY - drag.py;
      var s = { x: drag.x, y: drag.y, w: drag.w, h: drag.h };
      if (drag.mode === "move") {
        s.x = clamp(drag.x + dx, 0, Math.max(0, drag.hw - drag.w));
        s.y = clamp(drag.y + dy, 0, Math.max(0, drag.hh - drag.h));
      } else {
        if (drag.mode.indexOf("e") !== -1) s.w = clamp(drag.w + dx, CROP_MIN, drag.hw - drag.x);
        if (drag.mode.indexOf("s") !== -1) s.h = clamp(drag.h + dy, CROP_MIN, drag.hh - drag.y);
        if (drag.mode.indexOf("w") !== -1) {
          var nx = clamp(drag.x + dx, 0, drag.x + drag.w - CROP_MIN);
          s.w = drag.x + drag.w - nx; s.x = nx;
        }
        if (drag.mode.indexOf("n") !== -1) {
          var ny = clamp(drag.y + dy, 0, drag.y + drag.h - CROP_MIN);
          s.h = drag.y + drag.h - ny; s.y = ny;
        }
      }
      state = s;
      apply();
    }
    function onPointerUp() {
      if (!drag) return;
      drag = null;
      if (opts.onCommit) opts.onCommit(boxFractions());
    }
    box.addEventListener("pointerdown", onPointerDown);
    box.addEventListener("pointermove", onPointerMove);
    box.addEventListener("pointerup", onPointerUp);
    box.addEventListener("pointercancel", onPointerUp);
    box.addEventListener("keydown", function (e) {
      var step = e.shiftKey ? 1 : 8, used = true;
      if (e.key === "ArrowLeft") state.x = clamp(state.x - step, 0, Math.max(0, hostRect().width - state.w));
      else if (e.key === "ArrowRight") state.x = clamp(state.x + step, 0, Math.max(0, hostRect().width - state.w));
      else if (e.key === "ArrowUp") state.y = clamp(state.y - step, 0, Math.max(0, hostRect().height - state.h));
      else if (e.key === "ArrowDown") state.y = clamp(state.y + step, 0, Math.max(0, hostRect().height - state.h));
      else if (e.key === "+" || e.key === "=") {
        state.w = clamp(state.w + step, CROP_MIN, hostRect().width - state.x);
        state.h = clamp(state.h + step, CROP_MIN, hostRect().height - state.y);
      } else if (e.key === "-" || e.key === "_") {
        state.w = clamp(state.w - step, CROP_MIN, hostRect().width);
        state.h = clamp(state.h - step, CROP_MIN, hostRect().height);
      } else used = false;
      if (used) { e.preventDefault(); apply(); if (opts.onCommit) opts.onCommit(boxFractions()); }
    });
    window.addEventListener("resize", debounce(function () {
      var r = hostRect();
      state.x = clamp(state.x, 0, Math.max(0, r.width - state.w));
      state.y = clamp(state.y, 0, Math.max(0, r.height - state.h));
      state.w = Math.min(state.w, r.width);
      state.h = Math.min(state.h, r.height);
      apply();
    }, 150));

    return {
      el: box, init: initBox, moveTo: moveTo,
      fractions: boxFractions,
      destroy: function () { if (box.parentNode) box.parentNode.removeChild(box); }
    };
  }

  /* ── result cards + lightbox ──────────────────────────────────
   * Cards open this module's own lightbox (see header note — the
   * site modal is not reachable from here). */
  function cardHtml(p) {
    var img = p.medium || p.thumb || p.original || "";
    var title = p.title || p.description || "Untitled pin";
    return '<img loading="lazy" src="' + esc(img) + '" alt="' + esc(title) + '">' +
      '<span class="lens-card-title">' + esc(title) + "</span>";
  }
  function bindCards(grid, items) {
    grid.querySelectorAll(".lens-card").forEach(function (card) {
      card.addEventListener("click", function () {
        var p = items[parseInt(card.dataset.i, 10)];
        if (p) openLightbox(p);
      });
    });
  }
  function renderResultsInto(grid, items, emptyMsg) {
    grid.innerHTML = "";
    if (!items || !items.length) {
      grid.innerHTML = '<div class="lens-empty">' + esc(emptyMsg || "No similar pins found.") +
        '<span>Try a tighter crop or add different words.</span></div>';
      return;
    }
    items.forEach(function (p, i) {
      var c = el("button", "lens-card", cardHtml(p));
      c.type = "button";
      c.dataset.i = String(i);
      grid.appendChild(c);
    });
    bindCards(grid, items);
  }
  function skeletonInto(grid, n) {
    grid.innerHTML = "";
    for (var i = 0; i < (n || 6); i++) grid.appendChild(el("div", "lens-skel"));
  }

  var lightbox = null;
  function openLightbox(p) {
    closeLightbox();
    lightbox = el("div", "lens-lightbox");
    lightbox.setAttribute("role", "dialog");
    lightbox.setAttribute("aria-modal", "true");
    lightbox.setAttribute("aria-label", "Pin preview");
    var img = p.medium || p.original || p.thumb || "";
    var title = p.title || p.description || "Untitled pin";
    lightbox.innerHTML =
      '<div class="lens-lightbox-panel">' +
        '<button class="lens-lightbox-close" type="button" aria-label="Close"><i class="bi bi-x-lg"></i></button>' +
        '<img src="' + esc(img) + '" alt="' + esc(title) + '">' +
        '<div class="lens-lightbox-title">' + esc(title) + "</div>" +
        '<div class="lens-lightbox-actions">' +
          (p.original ? '<a class="lens-btn lens-btn-red" href="' + esc(p.original) + '" target="_blank" rel="noopener">Open original</a>' : "") +
          (p.download ? '<a class="lens-btn" href="' + esc(p.download) + '">Download</a>' : "") +
          (p.link ? '<a class="lens-btn" href="' + esc(p.link) + '" target="_blank" rel="noopener">Visit site</a>' : "") +
        "</div>" +
        '<div class="lens-lightbox-note">Opened from visual search — the site pin modal is not reachable from this module.</div>' +
      "</div>";
    lightbox.addEventListener("click", function (e) {
      if (e.target === lightbox || e.target.closest(".lens-lightbox-close")) closeLightbox();
    });
    document.body.appendChild(lightbox);
    document.body.style.overflow = "hidden";
  }
  function closeLightbox() {
    if (lightbox && lightbox.parentNode) lightbox.parentNode.removeChild(lightbox);
    lightbox = null;
    if (!$("lens-overlay") || !$("lens-overlay").classList.contains("open")) document.body.style.overflow = "";
  }

  /* ═══════════════════════════════════════════════════════════
   * 1. LENS MODAL
   * ═══════════════════════════════════════════════════════════ */
  var lensOverlay = null, lensEls = {}, lensCropper = null, lensImg = null, lensImgSrc = "";

  function buildLensModal() {
    if (lensOverlay) return lensOverlay;
    lensOverlay = el("div", "lens-overlay");
    lensOverlay.id = "lens-overlay";
    lensOverlay.innerHTML =
      '<div class="lens-panel" role="dialog" aria-modal="true" aria-label="Lens visual search">' +
        '<div class="lens-head">' +
          '<h2><i class="bi bi-camera"></i> Lens <span>visual search</span></h2>' +
          '<button class="lens-close" type="button" aria-label="Close Lens"><i class="bi bi-x-lg"></i></button>' +
        "</div>" +
        '<p class="lens-note"><i class="bi bi-info-circle"></i> Upload only on web — no live camera (Lens camera is app-only).</p>' +
        '<div class="lens-drop" tabindex="0" role="button" aria-label="Upload an image">' +
          '<i class="bi bi-cloud-arrow-up"></i>' +
          '<b>Drop an image here, or tap to choose one</b>' +
          '<span>JPG, PNG, WebP, GIF — stays in your browser; only the keyword is sent to search.</span>' +
        "</div>" +
        '<input class="lens-file" type="file" accept="image/*" hidden>' +
        '<div class="lens-url-row">' +
          '<input class="lens-url" type="url" placeholder="…or paste an image URL" aria-label="Paste an image URL">' +
          '<button class="lens-btn lens-btn-red lens-url-load" type="button">Load</button>' +
        "</div>" +
        '<div class="lens-error" hidden></div>' +
        '<div class="lens-preview" hidden>' +
          '<div class="lens-preview-wrap"><img alt="Lens upload preview"></div>' +
          '<p class="lens-crop-hint">Drag the box to move it, drag a corner to resize. The crop is a visual guide — results come from the keyword below.</p>' +
          '<label class="lens-kw-label">Refine with words' +
            '<input class="lens-kw" type="text" placeholder="e.g. leopard print dress" aria-label="Search keywords">' +
          "</label>" +
          '<button class="lens-btn lens-btn-red lens-find" type="button"><i class="bi bi-search"></i> Find similar</button>' +
        "</div>" +
        '<div class="lens-results" hidden>' +
          '<div class="lens-results-head"><h3>Ideas inspired by your image</h3><span class="lens-approx">Visual search (approx.)</span></div>' +
          '<div class="lens-grid"></div>' +
        "</div>" +
        '<div class="lens-recent"><h3>Recent Lens uploads</h3><div class="lens-recent-row"></div></div>' +
      "</div>";

    lensEls = {
      close: lensOverlay.querySelector(".lens-close"),
      drop: lensOverlay.querySelector(".lens-drop"),
      file: lensOverlay.querySelector(".lens-file"),
      url: lensOverlay.querySelector(".lens-url"),
      urlLoad: lensOverlay.querySelector(".lens-url-load"),
      error: lensOverlay.querySelector(".lens-error"),
      preview: lensOverlay.querySelector(".lens-preview"),
      previewWrap: lensOverlay.querySelector(".lens-preview-wrap"),
      previewImg: lensOverlay.querySelector(".lens-preview-wrap img"),
      kw: lensOverlay.querySelector(".lens-kw"),
      find: lensOverlay.querySelector(".lens-find"),
      results: lensOverlay.querySelector(".lens-results"),
      grid: lensOverlay.querySelector(".lens-grid"),
      recentRow: lensOverlay.querySelector(".lens-recent-row")
    };

    lensEls.close.addEventListener("click", closeLens);
    lensOverlay.addEventListener("click", function (e) { if (e.target === lensOverlay) closeLens(); });
    lensEls.drop.addEventListener("click", function () { lensEls.file.click(); });
    lensEls.drop.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); lensEls.file.click(); }
    });
    ["dragenter", "dragover"].forEach(function (ev) {
      lensEls.drop.addEventListener(ev, function (e) { e.preventDefault(); lensEls.drop.classList.add("drag"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      lensEls.drop.addEventListener(ev, function (e) { e.preventDefault(); lensEls.drop.classList.remove("drag"); });
    });
    lensEls.drop.addEventListener("drop", function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });
    lensEls.file.addEventListener("change", function () {
      if (lensEls.file.files && lensEls.file.files[0]) loadFile(lensEls.file.files[0]);
      lensEls.file.value = "";
    });
    lensEls.urlLoad.addEventListener("click", function () { loadFromUrl(lensEls.url.value.trim()); });
    lensEls.url.addEventListener("keydown", function (e) {
      if (e.key === "Enter") loadFromUrl(lensEls.url.value.trim());
    });
    lensEls.find.addEventListener("click", runLensSearch);
    lensEls.kw.addEventListener("keydown", function (e) { if (e.key === "Enter") runLensSearch(); });

    document.body.appendChild(lensOverlay);
    renderRecent();
    return lensOverlay;
  }

  function showLensError(msg) {
    lensEls.error.hidden = false;
    lensEls.error.textContent = msg;
  }
  function clearLensError() { lensEls.error.hidden = true; lensEls.error.textContent = ""; }

  function openLens() {
    buildLensModal();
    lensOverlay.classList.add("open");
    document.body.style.overflow = "hidden";
  }
  function closeLens() {
    if (!lensOverlay) return;
    lensOverlay.classList.remove("open");
    document.body.style.overflow = "";
  }

  function loadFile(file) {
    if (!file || !/^image\//.test(file.type || "")) {
      showLensError("That file is not an image. Choose a JPG, PNG, WebP or GIF.");
      return;
    }
    clearLensError();
    var reader = new FileReader();
    reader.onload = function () { setLensImage(String(reader.result), keywordFromFilename(file.name)); };
    reader.onerror = function () { showLensError("Could not read that file."); };
    reader.readAsDataURL(file);
  }

  function loadFromUrl(url) {
    if (!url) { showLensError("Paste an image URL first."); return; }
    if (!/^https?:\/\//i.test(url)) { showLensError("That does not look like an image URL (needs http:// or https://)."); return; }
    clearLensError();
    // Try direct first (crossOrigin so the canvas thumbnail stays clean);
    // fall back to the site's same-origin image proxy, which is also
    // canvas-clean. Either failure is reported honestly — no fake result.
    var img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = function () { setLensImage(url, keywordFromFilename(url.split("/").pop() || "")); };
    img.onerror = function () {
      var proxied = "/api/pin/proxy?url=" + encodeURIComponent(url);
      var img2 = new Image();
      img2.onload = function () { setLensImage(proxied, keywordFromFilename(url.split("/").pop() || "")); };
      img2.onerror = function () {
        showLensError("Could not load that image URL — the host may block hotlinking. Try downloading it and uploading the file instead.");
        toastError("Image URL failed", "The host may block hotlinking.");
      };
      img2.src = proxied;
    };
    img.src = url;
  }

  function setLensImage(src, kw) {
    lensImgSrc = src;
    lensImg = lensEls.previewImg;
    lensImg.onload = function () {
      lensEls.preview.hidden = false;
      if (lensCropper) lensCropper.destroy();
      lensCropper = makeCropper(lensEls.previewWrap, {
        onCommit: function () { /* crop is a visual guide only; no re-fetch */ }
      });
      lensEls.preview.scrollIntoView({ behavior: "smooth", block: "nearest" });
      thumbDataUrl(lensImg, function (t) { pushRecent(t, lensEls.kw.value.trim()); });
    };
    lensImg.onerror = function () { showLensError("Could not display that image."); };
    if (kw != null) lensEls.kw.value = kw;
    lensImg.src = src;
  }

  function runLensSearch() {
    var kw = lensEls.kw.value.trim();
    if (!kw) { toastError("Add a keyword", "Type a word or two describing the image."); lensEls.kw.focus(); return; }
    lensEls.results.hidden = false;
    skeletonInto(lensEls.grid, 6);
    lensEls.results.scrollIntoView({ behavior: "smooth", block: "nearest" });
    fetch(API_BASE + "/api/pin/search?query=" + encodeURIComponent(kw) + "&per_page=24&page=1")
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        renderResultsInto(lensEls.grid, (j && j.results) || [], "No similar pins found for “" + kw + "”.");
      })
      .catch(function () {
        lensEls.grid.innerHTML = '<div class="lens-empty">Search failed — check your connection and try again.<span></span></div>';
        toastError("Search failed", "Could not reach /api/pin/search.");
      });
  }

  function renderRecent() {
    if (!lensEls.recentRow) return;
    var list = getRecent();
    lensEls.recentRow.innerHTML = "";
    if (!list.length) {
      lensEls.recentRow.innerHTML = '<span class="lens-recent-empty">Nothing yet — uploads you search with will appear here.</span>';
      return;
    }
    list.forEach(function (r) {
      var b = el("button", "lens-recent-thumb", "");
      b.type = "button";
      b.title = r.k || "Recent upload";
      var im = document.createElement("img");
      im.src = r.t; im.alt = r.k || "Recent Lens upload";
      b.appendChild(im);
      b.addEventListener("click", function () {
        clearLensError();
        setLensImage(r.t, r.k || "");
        toastInfo("Recent upload loaded", r.k || "");
      });
      lensEls.recentRow.appendChild(b);
    });
  }

  /* Replace the camera buttons' behaviour by clone-replacing the nodes
   * (cloneNode drops the old listeners the main IIFE attached). Called
   * on init, on load, and once delayed — so even if the main script
   * attaches after us, its listener ends up on a discarded node. */
  function wireCamButtons() {
    ["header-search-cam", "pin-search-cam"].forEach(function (id) {
      var btn = $(id);
      if (!btn || btn.dataset.lensWired) return;
      var clone = btn.cloneNode(true);
      clone.dataset.lensWired = "1";
      btn.parentNode.replaceChild(clone, btn);
      clone.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        openLens();
      });
    });
  }

  /* ═══════════════════════════════════════════════════════════
   * 2. IN-PIN VISUAL SEARCH
   * ═══════════════════════════════════════════════════════════ */
  var vs = { btn: null, overlay: null, panel: null, cropper: null, active: false, lastPin: "", lastTitle: "" };

  function modalTitleText() {
    var t = $("detail-title-text");
    if (t && t.textContent.trim()) return t.textContent.trim();
    var num = $("modal-num");
    if (num && num.textContent.trim()) return num.textContent.replace(/^[^—]*—\s*/, "").trim();
    return "";
  }
  function chipsFromTitle() {
    var words = modalTitleText().toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/)
      .filter(function (w) { return w.length > 2 && !STOPWORDS[w]; });
    var out = [];
    words.forEach(function (w) { if (out.indexOf(w) === -1) out.push(w); });
    return out.slice(0, 5);
  }

  function ensureVsButton() {
    var wrap = document.querySelector(".pin-media-wrap");
    if (!wrap || $("lens-vs-btn")) return;
    var b = el("button", "lens-vs-btn", '<i class="bi bi-stars"></i>');
    b.id = "lens-vs-btn";
    b.type = "button";
    b.title = "Visual search";
    b.setAttribute("aria-label", "Visual search");
    b.addEventListener("click", function (e) { e.stopPropagation(); toggleVsMode(); });
    wrap.appendChild(b);
    vs.btn = b;
  }

  function cleanupVs() {
    if (vs.cropper) { vs.cropper.destroy(); vs.cropper = null; }
    if (vs.overlay && vs.overlay.parentNode) vs.overlay.parentNode.removeChild(vs.overlay);
    vs.overlay = null;
    if (vs.panel && vs.panel.parentNode) vs.panel.parentNode.removeChild(vs.panel);
    vs.panel = null;
    vs.active = false;
    if (vs.btn) vs.btn.classList.remove("active");
  }

  function toggleVsMode() {
    if (vs.active) { cleanupVs(); return; }
    var imgWrap = $("modal-img-wrap");
    var img = imgWrap && imgWrap.querySelector("img");
    if (!img || !imgWrap) {
      toastInfo("Visual search", "Needs an image pin — this one is a video or did not load.");
      return;
    }
    vs.active = true;
    if (vs.btn) vs.btn.classList.add("active");

    // Overlay cropper on the modal image.
    vs.overlay = el("div", "lens-vs-overlay");
    var readout = el("div", "lens-vs-readout", "Selection: full image");
    vs.overlay.appendChild(readout);
    imgWrap.appendChild(vs.overlay);
    var updateReadout = debounce(function (f) {
      readout.textContent = "Selection: " + Math.round(f.x * 100) + "%, " + Math.round(f.y * 100) + "% — " +
        Math.round(f.w * 100) + "% × " + Math.round(f.h * 100) + "% (visual guide only; results come from the pin below)";
    }, 200);
    vs.cropper = makeCropper(vs.overlay, {
      onChange: updateReadout,
      onCommit: function (f) { updateReadout(f); }
    });

    // Zone dots (approximation — labelled as such).
    var zones = el("div", "lens-vs-zones");
    zones.setAttribute("aria-label", "Tap a zone (approx. — no object detection)");
    for (var gy = 0; gy < 3; gy++) {
      for (var gx = 0; gx < 3; gx++) {
        (function (x, y) {
          var d = el("button", "lens-vs-zone", "");
          d.type = "button";
          d.style.left = (20 + x * 30) + "%";
          d.style.top = (20 + y * 30) + "%";
          d.title = "Zone " + (y * 3 + x + 1) + " (approx.)";
          d.setAttribute("aria-label", "Select zone " + (y * 3 + x + 1) + " (approx. — no object detection)");
          d.addEventListener("click", function (e) {
            e.stopPropagation();
            var r = vs.overlay.getBoundingClientRect();
            if (vs.cropper) vs.cropper.moveTo(r.width * (0.2 + x * 0.3), r.height * (0.2 + y * 0.3));
          });
          zones.appendChild(d);
        })(gx, gy);
      }
    }
    vs.overlay.appendChild(zones);

    // Panel: Search-with-this-Pin + keyword chips + results rail.
    var mediaWrap = document.querySelector(".pin-media-wrap");
    vs.panel = el("div", "lens-vs-panel");
    var chips = chipsFromTitle();
    if (!chips.length) chips = GENERIC_CHIPS.slice();
    vs.panel.innerHTML =
      '<div class="lens-vs-panel-head">' +
        '<button class="lens-btn lens-btn-red lens-vs-search" type="button"><i class="bi bi-stars"></i> Search with this Pin</button>' +
        '<span class="lens-vs-zone-note">tap a zone (approx. — no object detection)</span>' +
      "</div>" +
      '<div class="lens-vs-chips">' +
        chips.map(function (c, i) {
          return '<button class="lens-chip' + (i === 0 ? " active" : "") + '" type="button" data-kw="' + esc(c) + '">' + esc(c) + "</button>";
        }).join("") +
      "</div>" +
      '<div class="lens-vs-rail-head"><h3>Similar pins</h3><span class="lens-approx">Visual search (approx.)</span></div>' +
      '<div class="lens-vs-rail"><span class="lens-vs-rail-empty">Tap “Search with this Pin” or a keyword chip to see similar pins.</span></div>';
    mediaWrap.parentNode.insertBefore(vs.panel, mediaWrap.nextSibling);

    vs.panel.querySelector(".lens-vs-search").addEventListener("click", function () { runVsRelated(); });
    vs.panel.querySelectorAll(".lens-chip").forEach(function (chip) {
      chip.addEventListener("click", function () {
        vs.panel.querySelectorAll(".lens-chip").forEach(function (c) { c.classList.remove("active"); });
        chip.classList.add("active");
        runVsKeyword(chip.dataset.kw);
      });
    });
  }

  function vsRail() { return vs.panel ? vs.panel.querySelector(".lens-vs-rail") : null; }

  function runVsRelated() {
    var rail = vsRail();
    if (!rail) return;
    var id = pinIdFromUrl();
    if (!isNumericId(id)) {
      // No usable pin id (e.g. modal opened without ?pin=) — fall back
      // to the first keyword chip.
      var first = vs.panel.querySelector(".lens-chip");
      if (first) { runVsKeyword(first.dataset.kw); return; }
      rail.innerHTML = '<span class="lens-vs-rail-empty">No pin id to search from.</span>';
      return;
    }
    skeletonInto(rail, 4);
    fetch(API_BASE + "/api/pin/related?id=" + encodeURIComponent(id) + "&num=12")
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        if (!vs.panel) return;
        renderResultsInto(rail, (j && j.results) || [], "No similar pins found for this pin.");
        rail.classList.add("lens-grid");
      })
      .catch(function () {
        rail.innerHTML = '<span class="lens-vs-rail-empty">Could not load similar pins — try a keyword chip.</span>';
        toastError("Similar pins failed", "Could not reach /api/pin/related.");
      });
  }

  function runVsKeyword(kw) {
    var rail = vsRail();
    if (!rail || !kw) return;
    skeletonInto(rail, 4);
    fetch(API_BASE + "/api/pin/search?query=" + encodeURIComponent(kw) + "&per_page=12&page=1")
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        if (!vs.panel) return;
        renderResultsInto(rail, (j && j.results) || [], "No similar pins found for “" + kw + "”.");
        rail.classList.add("lens-grid");
      })
      .catch(function () {
        rail.innerHTML = '<span class="lens-vs-rail-empty">Search failed — check your connection and try again.</span>';
        toastError("Search failed", "Could not reach /api/pin/search.");
      });
  }

  /* Watch the pin modal: inject the Visual-search button when it opens,
   * clean up when it closes, and reset the cropper/panel when the pin
   * changes (openModal rebuilds #modal-img-wrap's contents). */
  function watchModal() {
    var backdrop = $("modal-backdrop");
    if (!backdrop) return;
    var imgWrap = $("modal-img-wrap");
    var onOpen = function () {
      setTimeout(ensureVsButton, 60); // let openModal finish rendering
    };
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        if (m.type === "attributes" && m.attributeName === "class") {
          if (backdrop.classList.contains("open")) onOpen();
          else cleanupVs();
        }
      });
    }).observe(backdrop, { attributes: true, attributeFilter: ["class"] });
    if (imgWrap) {
      new MutationObserver(function (muts) {
        // Pin stepped/changed: the overlay is wiped with the image, so
        // drop the stale panel + cropper state too.
        // NOTE: only react when the pin IMAGE itself is swapped — the VS
        // overlay is also a child of imgWrap, and reacting to its own
        // append would instantly clean up what toggleVsMode just built.
        var imgChanged = muts.some(function (m) {
          var nodes = Array.prototype.concat.call([], m.addedNodes, m.removedNodes);
          return nodes.some(function (n) { return n && n.tagName === "IMG"; });
        });
        if (imgChanged && backdrop.classList.contains("open") && vs.active) cleanupVs();
      }).observe(imgWrap, { childList: true });
    }
    if (backdrop.classList.contains("open")) onOpen();
  }

  /* ── init ─────────────────────────────────────────────────── */
  function init() {
    wireCamButtons();
    watchModal();
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (lightbox) closeLightbox();
        else if (lensOverlay && lensOverlay.classList.contains("open")) closeLens();
      }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
  window.addEventListener("load", function () { wireCamButtons(); });
  setTimeout(wireCamButtons, 600);
})();
