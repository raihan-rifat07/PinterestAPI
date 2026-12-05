/* PinterestAPI v7 — Liquid Glass refraction for the Ask AI modal + pill.
 * v2: refraction is Chromium-only. v1 trusted CSS.supports() and that LIES:
 * Safari/Firefox parse backdrop-filter:url() fine, report support, then
 * draw nothing — and drop the blur in the same declaration too. So v1
 * killed even the blur on iPhone. v2 detects the engine instead; iOS and
 * Firefox get a polished frosted fallback (rim light, blur untouched).
 * Technique inspired by @zakisheriff/liquid-glass v4.0.3 (MIT, Zaki Sheriff):
 * a canvas ray-traces a per-element displacement map from the rounded-rect
 * bevel; the map feeds an SVG feDisplacementMap applied through
 * backdrop-filter: url(#...). The code below is written FRESH for this
 * vanilla-JS site (no React, no dependency, no build step, no copied code).
 * NO bounce/wobble: static refraction only. No press/drag spring animation,
 * no jelly wobble — the user asked for the bounce to stay off. */
(function () {
  "use strict";

  var SVGNS = "http://www.w3.org/2000/svg";
  var XLINKNS = "http://www.w3.org/1999/xlink";
  var MAX_GRID = 180; // long side of the displacement map, px (smooth field, cheap)
  var BEVEL = 30; // rim refraction width, css px
  var MAX_DISP = 20; // max backdrop shift at the rim, css px

  /* Refraction renders in Chromium ONLY. CSS.supports("backdrop-filter",
   * "url(#x)") LIES: Safari and Firefox parse the value fine, report
   * support, then draw nothing — and they drop the blur written in the
   * same declaration too. Detect the engine instead: every browser on iOS
   * is WebKit, so iPhone/iPad never refracts, whatever the browser is
   * called. Non-Chromium gets a polished frosted fallback (rim light via
   * CSS class) and its blur is left untouched. */
  function isChromium() {
    var ua = navigator.userAgent || "";
    if (/iPhone|iPad|iPod/.test(ua)) return false; // iOS = WebKit always
    try {
      var brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
      for (var i = 0; i < brands.length; i++) {
        if (brands[i].brand === "Chromium") return true;
      }
    } catch (e) { /* fall through to UA check */ }
    return /Chrom(e|ium)\//.test(ua);
  }
  var CHROMIUM = isChromium();

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }

  /* Signed distance to a rounded rect (negative inside, 0 at the edge). */
  function sdRoundRect(px, py, w, h, r) {
    var cx = w / 2, cy = h / 2;
    var qx = Math.abs(px - cx) - (w / 2 - r);
    var qy = Math.abs(py - cy) - (h / 2 - r);
    var ax = Math.max(qx, 0), ay = Math.max(qy, 0);
    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
  }

  /* Ray-trace the displacement map: for each grid pixel, the inward normal
   * (from the SDF gradient) times a bevel profile that peaks at the rim and
   * falls to zero past the bevel width. Encoded R = x-shift, G = y-shift. */
  function renderMap(w, h, radius) {
    var s = Math.min(1, MAX_GRID / Math.max(w, h));
    var gw = Math.max(2, Math.round(w * s));
    var gh = Math.max(2, Math.round(h * s));
    var r = radius * s;
    var bevel = Math.min(BEVEL * s, Math.min(gw, gh) * 0.45);
    var cv = document.createElement("canvas");
    cv.width = gw; cv.height = gh;
    var ctx = cv.getContext("2d");
    if (!ctx) return null;
    var img = ctx.createImageData(gw, gh);
    var data = img.data;
    var e = 1; // finite-difference step, grid px
    for (var y = 0; y < gh; y++) {
      for (var x = 0; x < gw; x++) {
        var px = (x + 0.5) / s, py = (y + 0.5) / s;
        var d = -sdRoundRect(px, py, w, h, radius); // depth from the rim, >= 0 inside
        var dx = 0, dy = 0;
        if (d >= 0 && d < bevel) {
          // inward normal = -gradient of the SDF (central differences)
          var gx = (sdRoundRect(px + e, py, w, h, radius) - sdRoundRect(px - e, py, w, h, radius)) / (2 * e);
          var gy = (sdRoundRect(px, py + e, w, h, radius) - sdRoundRect(px, py - e, w, h, radius)) / (2 * e);
          var len = Math.sqrt(gx * gx + gy * gy) || 1;
          var prof = Math.pow(1 - smoothstep(0, bevel, d), 1.4);
          dx = (-gx / len) * prof;
          dy = (-gy / len) * prof;
        }
        var o = (y * gw + x) * 4;
        data[o] = Math.round(128 + dx * 127);
        data[o + 1] = Math.round(128 + dy * 127);
        data[o + 2] = 128;
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { url: cv.toDataURL("image/png"), gw: gw, gh: gh };
  }

  var svgRoot = null;
  function getSvgRoot() {
    if (svgRoot) return svgRoot;
    svgRoot = document.createElementNS(SVGNS, "svg");
    svgRoot.setAttribute("width", "0");
    svgRoot.setAttribute("height", "0");
    svgRoot.setAttribute("aria-hidden", "true");
    svgRoot.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
    document.body.appendChild(svgRoot);
    return svgRoot;
  }

  function applyTo(el, id, blurPx) {
    var rect = el.getBoundingClientRect();
    var w = Math.max(2, Math.round(rect.width));
    var h = Math.max(2, Math.round(rect.height));
    var cs = getComputedStyle(el);
    var radius = parseFloat(cs.borderTopLeftRadius) || 20;
    radius = Math.min(radius, w / 2, h / 2);
    var map = renderMap(w, h, radius);
    if (!map) return;
    var root = getSvgRoot();
    var filter = document.getElementById(id);
    if (!filter) {
      filter = document.createElementNS(SVGNS, "filter");
      filter.setAttribute("id", id);
      root.appendChild(filter);
    }
    filter.setAttribute("filterUnits", "userSpaceOnUse");
    filter.setAttribute("x", "0");
    filter.setAttribute("y", "0");
    filter.setAttribute("width", String(w));
    filter.setAttribute("height", String(h));
    while (filter.firstChild) filter.removeChild(filter.firstChild);
    var feImage = document.createElementNS(SVGNS, "feImage");
    feImage.setAttribute("href", map.url);
    feImage.setAttributeNS(XLINKNS, "xlink:href", map.url);
    feImage.setAttribute("x", "0");
    feImage.setAttribute("y", "0");
    feImage.setAttribute("width", String(w));
    feImage.setAttribute("height", String(h));
    feImage.setAttribute("preserveAspectRatio", "none");
    feImage.setAttribute("result", "v7a-lg-map");
    var feDisp = document.createElementNS(SVGNS, "feDisplacementMap");
    feDisp.setAttribute("in", "SourceGraphic");
    feDisp.setAttribute("in2", "v7a-lg-map");
    feDisp.setAttribute("scale", String(MAX_DISP * 2));
    feDisp.setAttribute("xChannelSelector", "R");
    feDisp.setAttribute("yChannelSelector", "G");
    filter.appendChild(feImage);
    filter.appendChild(feDisp);
    var bf = "url(#" + id + ") blur(" + blurPx + "px) saturate(1.2)";
    el.style.backdropFilter = bf;
    el.style.webkitBackdropFilter = bf;
    el.setAttribute("data-liquid-glass", "1");
    el.classList.add("v7a-lg-frost"); // rim light on top of the refraction
  }

  var targets = [
    { sel: ".v7a-panel", id: "v7a-lg-panel", blur: 20 },
    { sel: ".v7a-fab", id: "v7a-lg-fab", blur: 16 }
  ];
  var observed = new WeakMap();
  var raf = 0;

  function applyAll() {
    targets.forEach(function (t) {
      var el = document.querySelector(t.sel);
      if (!el) return;
      applyTo(el, t.id, t.blur);
      if (!observed.get(el) && window.ResizeObserver) {
        observed.set(el, true);
        new ResizeObserver(function () {
          cancelAnimationFrame(raf);
          raf = requestAnimationFrame(function () { applyTo(el, t.id, t.blur); });
        }).observe(el);
      }
    });
  }

  /* Frosted fallback (non-Chromium): rim light only, blur untouched. */
  function addFrostClass() {
    targets.forEach(function (t) {
      var el = document.querySelector(t.sel);
      if (el) el.classList.add("v7a-lg-frost");
    });
  }

  function init() {
    if (!CHROMIUM) { addFrostClass(); } else { applyAll(); }
    // The panel is built by assistant.js at DOMContentLoaded; if it is not
    // there yet (script order), wait for it instead of failing silently.
    if (!document.querySelector(".v7a-panel") && window.MutationObserver) {
      var mo = new MutationObserver(function () {
        if (document.querySelector(".v7a-panel")) {
          mo.disconnect();
          if (!CHROMIUM) { addFrostClass(); } else { applyAll(); }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.V7LiquidGlass = { refresh: applyAll };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
