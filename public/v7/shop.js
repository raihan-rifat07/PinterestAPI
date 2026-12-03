/* PinterestAPI v7 Tier 1 — SHOP + WISHLIST/COMPARE + COLLAGE EDITOR.
 *
 * Self-contained module (the site's main script is an IIFE — nothing from it
 * is global). Only depends on DOM already on the page + same-origin API.
 * No Pinterest site code copied; fresh implementation from the v7 REA spec.
 *
 * Honesty notes baked in:
 *  - Prices come from pin metadata (price/currency) — "as seen on Pinterest",
 *    may be stale; no live stock data exists in the API, so availability is
 *    shown as "Unknown" unless the pin data says otherwise.
 *  - ?pin= deep-linking only opens a pin already in the site's current list
 *    (see index.html mgMaybeOpenDeepPin), so Shop cards open our own
 *    lightbox instead of pretending the site modal can open them.
 *  - Collage crop is a MANUAL rectangular crop with a feathered edge —
 *    no AI auto-cutout.
 *  - "Publish as local pin" is on this device only (localStorage board).
 */
(function () {
  "use strict";

  /* ── Constants ─────────────────────────────────────────── */
  var WISH_KEY = "pinapi_v7_wishlist";
  var DRAFT_KEY = "pinapi_v7_collage_drafts";
  var BOARDS_KEY = "pinapi_boards";
  var FAV_KEY = "pinapi_favs"; // verified in public/index.html
  var MAX_WISH = 100;
  var MAX_COMPARE = 3;
  var MAX_DRAFTS = 10;
  var RED = "#E60023";

  /* ── Helpers ───────────────────────────────────────────── */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function el(html) {
    var t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstChild;
  }
  function toast(msg, kind) {
    try {
      if (typeof window.sileoToast === "function") {
        window.sileoToast(kind === "error" ? "error" : kind === "info" ? "info" : "success", msg);
        return;
      }
    } catch (e) { /* fall through to own toast */ }
    var old = document.querySelector(".v7-toast");
    if (old) old.remove();
    var d = el('<div class="v7-toast" role="status"></div>');
    d.textContent = msg;
    document.body.appendChild(d);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 2800);
  }
  function readJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || "null");
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch (e) { return false; }
  }
  var CUR_SYM = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", INR: "₹", CAD: "$", AUD: "$", BRL: "R$" };
  function fmtPrice(pin) {
    if (pin == null || pin.price == null || pin.price === "") return null;
    var n = Number(pin.price);
    var num = isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(pin.price);
    var cur = pin.currency || "";
    var sym = CUR_SYM[cur] || "";
    return sym ? sym + num : (cur ? num + " " + cur : num);
  }
  function imgSrc(pin) { return (pin && (pin.medium || pin.thumb || pin.original)) || ""; }
  function pinTitle(pin) { return (pin && (pin.title || pin.description)) || "Untitled pin"; }
  function pinDomain(pin) { return (pin && pin.domain) || ""; }
  function buyUrl(pin) {
    if (!pin) return null;
    if (pin.link) return pin.link;
    if (pin.domain) return "https://" + pin.domain;
    return null;
  }
  function availability(pin) {
    // The API has no stock field (formatItem: is_shopping/price/currency only).
    if (pin && typeof pin.availability === "string" && pin.availability) return pin.availability;
    if (pin && pin.in_stock === true) return "In stock";
    if (pin && pin.in_stock === false) return "Out of stock";
    return "Unknown";
  }
  function pinKey(pin) { return String(pin.id != null ? pin.id : (pin.link || pin.original || "")); }
  function slimPin(pin) {
    return {
      id: pin.id, type: pin.type || "image", title: pin.title || null,
      description: pin.description || null, link: pin.link || null,
      domain: pin.domain || null, thumb: pin.thumb || null,
      medium: pin.medium || null, original: pin.original || null,
      is_shopping: !!pin.is_shopping, price: pin.price != null ? pin.price : null,
      currency: pin.currency || null, width: pin.width || null, height: pin.height || null
    };
  }
  function currentSiteQuery() {
    var a = $("pin-search-input"), b = $("header-search-input");
    var v = (a && a.value) || (b && b.value) || "";
    return v.trim();
  }

  /* ── Wishlist (localStorage) ───────────────────────────── */
  function getWishlist() {
    var w = readJSON(WISH_KEY, []);
    return Array.isArray(w) ? w : [];
  }
  function saveWishlist(w) { return writeJSON(WISH_KEY, w); }
  function isWishlisted(pin) {
    var k = pinKey(pin);
    return getWishlist().some(function (p) { return pinKey(p) === k; });
  }
  function toggleWishlist(pin) {
    var w = getWishlist();
    var k = pinKey(pin);
    var i = -1;
    for (var j = 0; j < w.length; j++) if (pinKey(w[j]) === k) { i = j; break; }
    if (i >= 0) { w.splice(i, 1); saveWishlist(w); return false; }
    if (w.length >= MAX_WISH) { toast("Wishlist is full (max " + MAX_WISH + ")", "error"); return null; }
    w.unshift(slimPin(pin));
    if (!saveWishlist(w)) { toast("Could not save — browser storage is full", "error"); return null; }
    return true;
  }
  function removeFromWishlist(pin) {
    var w = getWishlist(), k = pinKey(pin);
    var out = w.filter(function (p) { return pinKey(p) !== k; });
    saveWishlist(out);
    return out;
  }

  /* ── Overlay factory ───────────────────────────────────── */
  var openOverlays = [];
  function makeOverlay(title, sub) {
    var ov = el(
      '<div class="v7-overlay" role="dialog" aria-modal="true">' +
        '<div class="v7-head"><h2></h2>' +
        '<button type="button" class="v7-close" aria-label="Close"><i class="bi bi-x-lg"></i></button></div>' +
        '<div class="v7-body"></div>' +
      "</div>"
    );
    ov.querySelector("h2").textContent = title;
    if (sub) {
      var s = document.createElement("span");
      s.className = "v7-sub";
      s.textContent = sub;
      ov.querySelector("h2").appendChild(document.createTextNode(" "));
      ov.querySelector("h2").appendChild(s);
    }
    ov.querySelector(".v7-close").addEventListener("click", function () { closeOverlay(ov); });
    document.body.appendChild(ov);
    openOverlays.push(ov);
    document.body.style.overflow = "hidden";
    return { root: ov, body: ov.querySelector(".v7-body") };
  }
  function closeOverlay(ov) {
    if (!ov || !ov.parentNode) return;
    ov.parentNode.removeChild(ov);
    var i = openOverlays.indexOf(ov);
    if (i >= 0) openOverlays.splice(i, 1);
    if (!openOverlays.length) document.body.style.overflow = "";
  }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && openOverlays.length) {
      closeOverlay(openOverlays[openOverlays.length - 1]);
      e.stopPropagation();
    }
  });

  /* ══════════════════════════════════════════════════════════
     1. SHOP VIEW
     ══════════════════════════════════════════════════════════ */
  var shop = { products: [], compare: [], query: "", loading: false, sort: "relevance", overlay: null, body: null };

  function shopFetch(query) {
    var url = "/api/pin/search?query=" + encodeURIComponent(query) + "&per_page=50&page=1";
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (j) {
      if (!j || j.status === false) return [];
      return Array.isArray(j.results) ? j.results : [];
    });
  }

  function loadShopProducts(query) {
    shop.loading = true;
    shop.query = query;
    renderShopGrid();
    var seen = {};
    var merged = [];
    function take(items) {
      items.forEach(function (it) {
        if (!it || it.is_shopping !== true) return; // field verified in src/app.js formatItem
        var k = pinKey(it);
        if (seen[k]) return;
        seen[k] = true;
        merged.push(it);
      });
    }
    return shopFetch(query).then(function (first) {
      take(first);
      var fallbacks = [];
      if (merged.length < 6 && query.toLowerCase() !== "home decor") fallbacks.push("home decor");
      if (merged.length < 6 && query.toLowerCase() !== "fashion") fallbacks.push("fashion");
      return fallbacks.reduce(function (p, q) {
        return p.then(function () {
          if (merged.length >= 6) return null;
          return shopFetch(q).then(take).catch(function () {});
        });
      }, Promise.resolve());
    }).then(function () {
      shop.products = merged;
      shop.loading = false;
      renderShopGrid();
      renderShopWishlist();
    }).catch(function () {
      shop.loading = false;
      shop.products = [];
      renderShopGrid();
      toast("Could not load products — check your connection", "error");
    });
  }

  function sortedProducts() {
    var list = shop.products.slice();
    if (shop.sort === "low") list.sort(function (a, b) { return (Number(a.price) || Infinity) - (Number(b.price) || Infinity); });
    if (shop.sort === "high") list.sort(function (a, b) { return (Number(b.price) || -Infinity) - (Number(a.price) || -Infinity); });
    return list;
  }

  function productCard(pin) {
    var price = fmtPrice(pin);
    var wished = isWishlisted(pin);
    var inCompare = shop.compare.some(function (p) { return pinKey(p) === pinKey(pin); });
    var url = buyUrl(pin);
    var avail = availability(pin);
    var card = el(
      '<article class="v7-card" tabindex="0">' +
        '<img class="v7-card-img" loading="lazy" alt="" />' +
        '<div class="v7-card-body">' +
          '<div class="v7-card-title"></div>' +
          '<div class="v7-card-price"></div>' +
          '<div class="v7-card-domain"><i class="bi bi-shop"></i><span></span></div>' +
          '<div class="v7-card-avail"></div>' +
          '<div class="v7-card-actions">' +
            '<button type="button" class="v7-icon-btn v7-wish-btn" title="Save to wishlist" aria-label="Save to wishlist"><i class="bi"></i></button>' +
            '<label class="v7-compare-check"><input type="checkbox" /> Compare</label>' +
            (url ? '<a class="v7-btn" target="_blank" rel="noopener"><i class="bi bi-bag"></i>Buy</a>' : "") +
          "</div>" +
        "</div>" +
      "</article>"
    );
    var img = card.querySelector(".v7-card-img");
    img.src = imgSrc(pin);
    img.alt = pinTitle(pin);
    card.querySelector(".v7-card-title").textContent = pinTitle(pin);
    card.querySelector(".v7-card-price").textContent = price != null ? price : "Price not shown";
    card.querySelector(".v7-card-domain span").textContent = pinDomain(pin) || "Merchant site";
    var avEl = card.querySelector(".v7-card-avail");
    avEl.innerHTML = avail === "In stock"
      ? '<span class="in">● In stock</span> · as seen on Pinterest'
      : "Availability: " + esc(avail) + " · as seen on Pinterest";
    var wishBtn = card.querySelector(".v7-wish-btn");
    wishBtn.classList.toggle("on", wished);
    wishBtn.querySelector("i").className = wished ? "bi bi-heart-fill" : "bi bi-heart";
    wishBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      var added = toggleWishlist(pin);
      if (added === null) return;
      wishBtn.classList.toggle("on", added);
      wishBtn.querySelector("i").className = added ? "bi bi-heart-fill" : "bi bi-heart";
      toast(added ? "Saved to wishlist" : "Removed from wishlist");
      renderShopWishlist();
      syncModalWishButton();
    });
    var cb = card.querySelector(".v7-compare-check input");
    cb.checked = inCompare;
    cb.addEventListener("click", function (e) { e.stopPropagation(); });
    cb.addEventListener("change", function () {
      if (cb.checked) {
        if (shop.compare.length >= MAX_COMPARE) {
          cb.checked = false;
          toast("Compare holds max " + MAX_COMPARE + " products", "info");
          return;
        }
        shop.compare.push(pin);
      } else {
        shop.compare = shop.compare.filter(function (p) { return pinKey(p) !== pinKey(pin); });
      }
      renderCompareBar();
    });
    var buy = card.querySelector(".v7-card-actions a.v7-btn");
    if (buy) {
      buy.href = url;
      buy.title = "Buy on " + (pinDomain(pin) || "merchant site") + " — no checkout here";
      buy.addEventListener("click", function (e) { e.stopPropagation(); });
    }
    card.addEventListener("click", function () { openProductLightbox(pin); });
    card.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); openProductLightbox(pin); }
    });
    return card;
  }

  function renderShopGrid() {
    if (!shop.body) return;
    var grid = shop.body.querySelector(".v7-grid");
    var status = shop.body.querySelector(".v7-shop-status");
    if (!grid || !status) return;
    grid.innerHTML = "";
    if (shop.loading) {
      status.innerHTML = "";
      grid.innerHTML = '<div class="v7-loading" style="grid-column:1/-1"><div class="spin"></div>Finding product pins…</div>';
      return;
    }
    var list = sortedProducts();
    if (!list.length) {
      status.innerHTML = "";
      grid.innerHTML = '<div class="v7-empty" style="grid-column:1/-1"><i class="bi bi-bag-x"></i>' +
        "<b>No shoppable pins here yet</b><br>Try a product search — e.g. “gift ideas”, “home decor” or “fashion”.</div>";
      return;
    }
    status.textContent = list.length + " product pin" + (list.length === 1 ? "" : "s") +
      ' for “' + shop.query + '”';
    list.forEach(function (p) { grid.appendChild(productCard(p)); });
    renderCompareBar();
  }

  function renderShopWishlist() {
    if (!shop.body) return;
    var wrap = shop.body.querySelector(".v7-wish-strip");
    var sec = shop.body.querySelector(".v7-wish-sec");
    if (!wrap || !sec) return;
    var w = getWishlist();
    sec.style.display = w.length ? "" : "none";
    wrap.innerHTML = "";
    w.forEach(function (pin) {
      var price = fmtPrice(pin);
      var item = el(
        '<div class="v7-wish-item" tabindex="0"><img loading="lazy" alt="" />' +
          '<button type="button" class="v7-icon-btn v7-wish-x" title="Remove from wishlist" aria-label="Remove"><i class="bi bi-x"></i></button>' +
          '<div class="t"></div><div class="p"></div></div>'
      );
      item.querySelector("img").src = imgSrc(pin);
      item.querySelector("img").alt = pinTitle(pin);
      item.querySelector(".t").textContent = pinTitle(pin);
      item.querySelector(".p").textContent = price != null ? price : "Price not shown";
      item.querySelector(".v7-wish-x").addEventListener("click", function (e) {
        e.stopPropagation();
        removeFromWishlist(pin);
        renderShopWishlist();
        renderShopGrid();
        syncModalWishButton();
        toast("Removed from wishlist");
      });
      item.addEventListener("click", function () { openProductLightbox(pin); });
      wrap.appendChild(item);
    });
  }

  function renderCompareBar() {
    if (!shop.body) return;
    var bar = shop.body.querySelector(".v7-compare-bar");
    if (!bar) return;
    if (!shop.compare.length) { bar.style.display = "none"; return; }
    bar.style.display = "";
    bar.querySelector(".lbl").textContent = shop.compare.length + " selected — compare up to " + MAX_COMPARE;
    var thumbs = bar.querySelector(".thumbs");
    thumbs.innerHTML = "";
    shop.compare.forEach(function (p) {
      var im = document.createElement("img");
      im.src = imgSrc(p);
      im.alt = "";
      thumbs.appendChild(im);
    });
    bar.querySelector(".v7-compare-clear").disabled = false;
  }

  function openShop() {
    if (shop.overlay) { closeOverlay(shop.overlay); shop.overlay = null; shop.body = null; }
    var o = makeOverlay("Shop", "products on Pinterest");
    shop.overlay = o.root;
    shop.body = o.body;
    o.body.innerHTML =
      '<p class="v7-note"><b>Prices as seen on Pinterest — may be stale.</b> Pinterest is a discovery ' +
      "channel, not a store: buying happens on the merchant's own site. Stock status is not provided " +
      "by the API, so availability shows as “Unknown” unless the pin data says otherwise.</p>" +
      '<div class="v7-shop-search"><input class="v7-input" type="search" placeholder="Search products…" aria-label="Search products" />' +
      '<button type="button" class="v7-btn v7-shop-go"><i class="bi bi-search"></i>Search</button></div>' +
      '<div class="v7-shop-tools"><label>Sort <select class="v7-select v7-shop-sort">' +
      '<option value="relevance">Relevance</option><option value="low">Price: low to high</option>' +
      '<option value="high">Price: high to low</option></select></label>' +
      '<span class="v7-shop-status" style="font-size:13px;color:var(--v7-muted)"></span></div>' +
      '<div class="v7-wish-sec"><h3 class="v7-sec-title"><i class="bi bi-heart-fill" style="color:var(--v7-red)"></i>Wishlist</h3>' +
      '<div class="v7-wish-strip"></div></div>' +
      '<h3 class="v7-sec-title"><i class="bi bi-bag"></i>Products</h3>' +
      '<div class="v7-grid"></div>' +
      '<div class="v7-compare-bar" style="display:none"><div class="thumbs"></div>' +
      '<span class="lbl"></span>' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-compare-clear">Clear</button>' +
      '<button type="button" class="v7-btn v7-compare-now">Compare now</button></div>';
    var input = o.body.querySelector(".v7-input");
    var go = function () {
      var q = input.value.trim() || "gift ideas";
      loadShopProducts(q);
    };
    o.body.querySelector(".v7-shop-go").addEventListener("click", go);
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
    o.body.querySelector(".v7-shop-sort").addEventListener("change", function (e) {
      shop.sort = e.target.value;
      renderShopGrid();
    });
    o.body.querySelector(".v7-compare-clear").addEventListener("click", function () {
      shop.compare = [];
      renderCompareBar();
      renderShopGrid();
    });
    o.body.querySelector(".v7-compare-now").addEventListener("click", openCompare);
    renderShopWishlist();
    var q0 = currentSiteQuery() || "gift ideas";
    input.value = q0;
    loadShopProducts(q0);
    o.root.addEventListener("v7-closed", function () { shop.overlay = null; shop.body = null; });
    // clear shop refs when this overlay closes
    var obs = new MutationObserver(function () {
      if (!document.body.contains(o.root)) { shop.overlay = null; shop.body = null; obs.disconnect(); }
    });
    obs.observe(document.body, { childList: true });
  }

  /* ── Product lightbox (own — see header note on ?pin=) ── */
  function openProductLightbox(pin) {
    var price = fmtPrice(pin);
    var url = buyUrl(pin);
    var o = makeOverlay("Product", "");
    o.body.innerHTML =
      '<div class="v7-lightbox"><img alt="" />' +
      "<h3></h3>" +
      '<div class="v7-lb-price"></div>' +
      '<div class="v7-lb-meta"></div>' +
      '<div class="v7-lb-meta v7-lb-avail"></div>' +
      '<p class="v7-note" style="margin-top:10px">Buy on merchant site — no checkout here. ' +
      "Price as seen on Pinterest, may be stale.</p>" +
      '<div class="v7-lb-row">' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-lb-wish"><i class="bi bi-heart"></i><span>Save to wishlist</span></button>' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-lb-compare"><i class="bi bi-columns-gap"></i>Compare</button>' +
      (url ? '<a class="v7-btn" target="_blank" rel="noopener"><i class="bi bi-bag"></i>Buy on merchant site</a>' : "") +
      "</div></div>";
    var box = o.body.querySelector(".v7-lightbox");
    box.querySelector("img").src = imgSrc(pin);
    box.querySelector("img").alt = pinTitle(pin);
    box.querySelector("h3").textContent = pinTitle(pin);
    box.querySelector(".v7-lb-price").textContent = price != null ? price : "Price not shown";
    box.querySelector(".v7-lb-meta").textContent = (pinDomain(pin) ? "Sold by " + pinDomain(pin) : "Merchant site") +
      (pin.saves != null ? " · " + pin.saves + " saves" : "");
    box.querySelector(".v7-lb-avail").textContent = "Availability: " + availability(pin) + " (as seen on Pinterest)";
    var buy = box.querySelector("a.v7-btn");
    if (buy) buy.href = url;
    var wishBtn = box.querySelector(".v7-lb-wish");
    function syncWish() {
      var on = isWishlisted(pin);
      wishBtn.querySelector("span").textContent = on ? "Saved in wishlist" : "Save to wishlist";
      wishBtn.querySelector("i").className = on ? "bi bi-heart-fill" : "bi bi-heart";
    }
    syncWish();
    wishBtn.addEventListener("click", function () {
      var added = toggleWishlist(pin);
      if (added === null) return;
      syncWish();
      toast(added ? "Saved to wishlist" : "Removed from wishlist");
      renderShopWishlist();
      syncModalWishButton();
    });
    box.querySelector(".v7-lb-compare").addEventListener("click", function () {
      if (shop.compare.some(function (p) { return pinKey(p) === pinKey(pin); })) {
        toast("Already in compare", "info");
        return;
      }
      if (shop.compare.length >= MAX_COMPARE) { toast("Compare holds max " + MAX_COMPARE + " products", "info"); return; }
      shop.compare.push(pin);
      renderCompareBar();
      toast("Added to compare (" + shop.compare.length + "/" + MAX_COMPARE + ")");
    });
  }

  /* ── Compare table overlay ─────────────────────────────── */
  function openCompare() {
    if (shop.compare.length < 2) {
      toast("Pick at least 2 products to compare", "info");
      return;
    }
    var pins = shop.compare.slice(0, MAX_COMPARE);
    var o = makeOverlay("Compare", pins.length + " products side by side");
    function cell(pin, fn) { return "<td>" + fn(pin) + "</td>"; }
    var rows = "";
    rows += "<tr><th>Product</th>" + pins.map(function (p) {
      return cell(p, function (x) { return '<img src="' + esc(imgSrc(x)) + '" alt="" />'; });
    }).join("") + "</tr>";
    rows += "<tr><th>Title</th>" + pins.map(function (p) {
      return cell(p, function (x) { return esc(pinTitle(x)); });
    }).join("") + "</tr>";
    rows += "<tr><th>Price</th>" + pins.map(function (p) {
      return cell(p, function (x) {
        var pr = fmtPrice(x);
        return '<span class="price">' + (pr != null ? esc(pr) : "—") + "</span><br>" +
          '<span style="font-size:11.5px;color:var(--v7-muted)">as seen on Pinterest — may be stale</span>';
      });
    }).join("") + "</tr>";
    rows += "<tr><th>Availability</th>" + pins.map(function (p) {
      return cell(p, function (x) { return esc(availability(x)); });
    }).join("") + "</tr>";
    rows += "<tr><th>Merchant</th>" + pins.map(function (p) {
      return cell(p, function (x) { return esc(pinDomain(x) || "—"); });
    }).join("") + "</tr>";
    rows += "<tr><th>Where to buy</th>" + pins.map(function (p) {
      return cell(p, function (x) {
        var u = buyUrl(x);
        return u ? '<a class="v7-btn v7-btn-sm" href="' + esc(u) + '" target="_blank" rel="noopener">Buy on merchant site</a>' : "—";
      });
    }).join("") + "</tr>";
    o.body.innerHTML = '<div class="v7-compare-scroll"><table class="v7-compare-table">' + rows + "</table></div>" +
      '<p class="v7-note" style="margin-top:12px">No checkout here — each “Buy” link opens the merchant’s own site. Ratings are not shown: the API provides no review data, so nothing is invented.</p>';
  }

  /* ── Wishlist toggle inside the site's pin modal ───────── */
  function currentModalPin() {
    var backdrop = $("modal-backdrop");
    if (!backdrop || !backdrop.classList.contains("open")) return null;
    var pinId = null;
    try { pinId = new URLSearchParams(location.search).get("pin"); } catch (e) {}
    var imgEl = document.querySelector("#modal-img-wrap img");
    var titleEl = $("detail-title-text");
    var priceEl = document.querySelector(".detail-price");
    var visit = $("modal-visit");
    var price = null, currency = null;
    if (priceEl) {
      var m = priceEl.textContent.match(/([$\u20AC\u00A3\u00A5\u20B9])\s?([\d,.]+)|([\d,.]+)\s?([A-Z]{3})/);
      if (m) {
        if (m[1]) { price = parseFloat(m[2].replace(/,/g, "")); currency = { "$": "USD", "\u20AC": "EUR", "\u00A3": "GBP", "\u00A5": "JPY", "\u20B9": "INR" }[m[1]] || null; }
        else { price = parseFloat(m[3].replace(/,/g, "")); currency = m[4]; }
      }
    }
    var link = visit && visit.style.display !== "none" ? visit.href : null;
    var domain = null;
    if (link) { try { domain = new URL(link).hostname.replace(/^www\./, ""); } catch (e) {} }
    return {
      id: pinId || (link || (imgEl && imgEl.src) || ""),
      title: titleEl ? titleEl.textContent.trim() : null,
      description: null,
      link: link,
      domain: domain,
      medium: imgEl ? imgEl.src : null,
      thumb: imgEl ? imgEl.src : null,
      original: imgEl ? imgEl.src : null,
      is_shopping: !!priceEl,
      price: price,
      currency: currency
    };
  }
  function syncModalWishButton() {
    var btn = document.querySelector(".v7-modal-wish");
    if (!btn) return;
    var pin = currentModalPin();
    if (!pin) return;
    var on = isWishlisted(pin);
    btn.classList.toggle("on", on);
    btn.querySelector("i").className = on ? "bi bi-heart-fill" : "bi bi-heart";
    btn.title = on ? "Saved in wishlist — tap to remove" : "Save to wishlist";
  }
  function injectModalWishButton() {
    var actions = document.querySelector("#modal-backdrop .pin-actions");
    if (!actions || actions.querySelector(".v7-modal-wish")) return;
    var btn = el('<button type="button" class="pin-act v7-modal-wish" title="Save to wishlist"><i class="bi bi-heart"></i></button>');
    var saveBtn = actions.querySelector("#modal-save");
    if (saveBtn) actions.insertBefore(btn, saveBtn);
    else actions.appendChild(btn);
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      var pin = currentModalPin();
      if (!pin || !pin.id) { toast("Could not read this pin — try from Shop", "error"); return; }
      var added = toggleWishlist(pin);
      if (added === null) return;
      syncModalWishButton();
      renderShopWishlist();
      toast(added ? "Saved to wishlist" : "Removed from wishlist");
    });
    syncModalWishButton();
  }
  function watchModal() {
    var backdrop = $("modal-backdrop");
    if (!backdrop) return;
    injectModalWishButton();
    new MutationObserver(function () {
      if (backdrop.classList.contains("open")) {
        injectModalWishButton();
        // detail panel renders async — re-sync once it lands
        setTimeout(syncModalWishButton, 400);
        setTimeout(syncModalWishButton, 1200);
      }
    }).observe(backdrop, { attributes: true, attributeFilter: ["class"] });
    // also watch the detail panel for price/title changes
    var panel = $("detail-panel");
    if (panel) new MutationObserver(function () { syncModalWishButton(); }).observe(panel, { childList: true, subtree: true });
  }

  /* ══════════════════════════════════════════════════════════
     2. COLLAGE CANVAS EDITOR v1
     ══════════════════════════════════════════════════════════ */
  var PRESETS = [
    { name: "Square", w: 1080, h: 1080 },
    { name: "Portrait", w: 1080, h: 1350 },
    { name: "Story", w: 1080, h: 1920 }
  ];
  var collage = null; // per-open state

  function loadImageForLayer(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = function () { resolve(img); };
      img.onerror = function () {
        // Fallback: same-origin proxy (only pinimg/v.pinimg URLs — see src/app.js /api/pin/proxy)
        if (/^https?:\/\/i\.pinimg\.com\//.test(src) || /^https?:\/\/v\.pinimg\.com\//.test(src)) {
          var img2 = new Image();
          img2.crossOrigin = "anonymous";
          img2.onload = function () { resolve(img2); };
          img2.onerror = function () { reject(new Error("image failed to load (CORS/proxy)")); };
          img2.src = "/api/pin/proxy?url=" + encodeURIComponent(src);
        } else {
          reject(new Error("image failed to load (CORS)"));
        }
      };
      img.src = src;
    });
  }

  function newLayerId() { return "L" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36); }

  function openCollageEditor() {
    if (collage && collage.overlay) { closeOverlay(collage.overlay); collage = null; }
    var o = makeOverlay("Collage editor", "canvas v1 — manual crop, no AI cutout");
    var st = {
      overlay: o.root, body: o.body, canvas: null, ctx: null,
      layers: [], selectedId: null, bg: "#ffffff",
      preset: PRESETS[0], drag: null, pickerTab: "boards"
    };
    collage = st;
    o.body.innerHTML =
      '<p class="v7-note"><b>Manual crop — no AI auto-cutout.</b> Layers are whole pins or a rectangle you ' +
      "crop by hand (feathered edge). Images that refuse to load (CORS) are skipped with an honest error — " +
      "nothing is faked in. Drafts store image URLs, not image data.</p>" +
      '<div class="v7-toolbar">' +
      '<label>Size <select class="v7-select v7-preset">' +
      PRESETS.map(function (p, i) { return '<option value="' + i + '">' + p.name + " " + p.w + "×" + p.h + "</option>"; }).join("") +
      "</select></label>" +
      '<span class="sep"></span>' +
      '<label>Background <input type="color" class="v7-bg" value="#ffffff" title="Background colour" /></label>' +
      '<span class="sep"></span>' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-add-text"><i class="bi bi-type"></i>Text</button>' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-crop-btn"><i class="bi bi-scissors"></i>Crop layer</button>' +
      '<span class="sep"></span>' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-drafts-btn"><i class="bi bi-folder"></i>Drafts</button>' +
      '<button type="button" class="v7-btn v7-btn-ghost v7-export"><i class="bi bi-cloud-arrow-down"></i>Export PNG</button>' +
      '<button type="button" class="v7-btn v7-publish"><i class="bi bi-send"></i>Publish as local pin</button>' +
      "</div>" +
      '<div class="v7-toolbar v7-text-tools" style="display:none">' +
      '<input class="v7-input v7-text-input" type="text" placeholder="Type text, then Add" style="max-width:260px" />' +
      '<button type="button" class="v7-btn v7-btn-sm v7-text-add">Add text</button>' +
      '<span class="sep"></span>' +
      '<label>Size <input type="number" class="v7-input v7-font-size" min="12" max="240" value="64" /></label>' +
      '<label>Colour <input type="color" class="v7-font-color" value="#111111" /></label>' +
      "</div>" +
      '<div class="v7-collage-wrap">' +
      '<div class="v7-canvas-col"><div class="v7-canvas-stage"><canvas></canvas></div>' +
      '<p class="v7-note" style="margin-top:10px">Drag to move · corner handles resize · top handle rotates · ' +
      "click a layer in the list to select it. Pinch is not supported in v1 — use the handles.</p></div>" +
      '<div class="v7-side">' +
      '<div class="v7-panel-box"><h4><i class="bi bi-plus-square"></i> Add pins</h4>' +
      '<div class="v7-tabs">' +
      '<button type="button" class="v7-tab active" data-tab="boards">Boards</button>' +
      '<button type="button" class="v7-tab" data-tab="favs">Favourites</button>' +
      '<button type="button" class="v7-tab" data-tab="wishlist">Wishlist</button></div>' +
      '<div class="v7-picker-grid"></div>' +
      '<div class="v7-url-row"><input class="v7-input v7-paste-url" type="url" placeholder="Paste image URL…" />' +
      '<button type="button" class="v7-btn v7-btn-sm v7-paste-add">Add</button></div></div>' +
      '<div class="v7-panel-box"><h4><i class="bi bi-layers"></i> Layers</h4><div class="v7-layer-list">' +
      '<p style="font-size:13px;color:var(--v7-muted);margin:0">No layers yet — add a pin or text.</p></div></div>' +
      '<div class="v7-panel-box v7-drafts-box" style="display:none"><h4><i class="bi bi-folder"></i> Drafts</h4><div class="v7-draft-list"></div></div>' +
      "</div></div>";

    st.canvas = o.body.querySelector("canvas");
    st.ctx = st.canvas.getContext("2d");
    applyPreset(st, 0);
    o.body.querySelector(".v7-preset").addEventListener("change", function (e) {
      applyPreset(st, Number(e.target.value));
      toast("Canvas size: " + st.preset.name + " " + st.preset.w + "×" + st.preset.h);
    });
    o.body.querySelector(".v7-bg").addEventListener("input", function (e) { st.bg = e.target.value; drawCanvas(st); });
    o.body.querySelector(".v7-add-text").addEventListener("click", function () {
      var row = o.body.querySelector(".v7-text-tools");
      row.style.display = row.style.display === "none" ? "" : "none";
      if (row.style.display !== "none") o.body.querySelector(".v7-text-input").focus();
    });
    o.body.querySelector(".v7-text-add").addEventListener("click", function () {
      var inp = o.body.querySelector(".v7-text-input");
      var txt = inp.value.trim();
      if (!txt) { toast("Type some text first", "info"); return; }
      var size = Number(o.body.querySelector(".v7-font-size").value) || 64;
      var color = o.body.querySelector(".v7-font-color").value || "#111111";
      st.layers.push({
        id: newLayerId(), type: "text", text: txt, fontSize: size, color: color,
        x: st.canvas.width / 2, y: st.canvas.height / 2,
        w: Math.min(st.canvas.width * 0.8, size * txt.length * 0.6 + 40), h: size * 1.4,
        rotation: 0, visible: true
      });
      inp.value = "";
      selectLayer(st, st.layers[st.layers.length - 1].id);
      renderLayerList(st);
      drawCanvas(st);
    });
    o.body.querySelector(".v7-font-size").addEventListener("input", function (e) {
      var l = selectedLayer(st);
      if (l && l.type === "text") { l.fontSize = Number(e.target.value) || 48; l.h = l.fontSize * 1.4; drawCanvas(st); }
    });
    o.body.querySelector(".v7-font-color").addEventListener("input", function (e) {
      var l = selectedLayer(st);
      if (l && l.type === "text") { l.color = e.target.value; drawCanvas(st); }
    });
    o.body.querySelector(".v7-crop-btn").addEventListener("click", function () { openCropUI(st); });
    o.body.querySelector(".v7-drafts-btn").addEventListener("click", function () {
      var box = o.body.querySelector(".v7-drafts-box");
      box.style.display = box.style.display === "none" ? "" : "none";
      if (box.style.display !== "none") renderDraftList(st);
    });
    o.body.querySelector(".v7-export").addEventListener("click", function () { exportPNG(st, false); });
    o.body.querySelector(".v7-publish").addEventListener("click", function () { publishLocalPin(st); });
    o.body.querySelectorAll(".v7-tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        o.body.querySelectorAll(".v7-tab").forEach(function (t) { t.classList.remove("active"); });
        tab.classList.add("active");
        st.pickerTab = tab.dataset.tab;
        renderPicker(st);
      });
    });
    o.body.querySelector(".v7-paste-add").addEventListener("click", function () {
      var inp = o.body.querySelector(".v7-paste-url");
      var url = inp.value.trim();
      if (!url) return;
      if (!/^https?:\/\//i.test(url)) { toast("Paste a full http(s) image URL", "error"); return; }
      addImageLayer(st, url, "Pasted image");
      inp.value = "";
    });
    wireCanvasPointer(st);
    renderPicker(st);
    renderLayerList(st);
    drawCanvas(st);
    var obs = new MutationObserver(function () {
      if (!document.body.contains(o.root)) { if (collage === st) collage = null; obs.disconnect(); }
    });
    obs.observe(document.body, { childList: true });
  }

  function applyPreset(st, idx) {
    st.preset = PRESETS[idx];
    st.canvas.width = st.preset.w;
    st.canvas.height = st.preset.h;
    drawCanvas(st);
  }

  function selectedLayer(st) {
    for (var i = 0; i < st.layers.length; i++) if (st.layers[i].id === st.selectedId) return st.layers[i];
    return null;
  }
  function selectLayer(st, id) {
    st.selectedId = id;
    var l = selectedLayer(st);
    if (l && l.type === "text") {
      st.body.querySelector(".v7-text-tools").style.display = "";
      st.body.querySelector(".v7-font-size").value = l.fontSize;
      st.body.querySelector(".v7-font-color").value = l.color;
    }
    renderLayerList(st);
    drawCanvas(st);
  }

  function addImageLayer(st, src, name) {
    toast("Loading image…", "info");
    loadImageForLayer(src).then(function (img) {
      var maxW = st.canvas.width * 0.6;
      var scale = Math.min(1, maxW / img.naturalWidth);
      var w = Math.round(img.naturalWidth * scale);
      var h = Math.round(img.naturalHeight * scale);
      var layer = {
        id: newLayerId(), type: "image", src: src, name: name || "Image",
        img: img, x: st.canvas.width / 2, y: st.canvas.height / 2,
        w: w, h: h, rotation: 0, crop: null, feather: false, visible: true
      };
      st.layers.push(layer);
      selectLayer(st, layer.id);
      renderLayerList(st);
      drawCanvas(st);
    }).catch(function (err) {
      toast("Skipped — that image could not be loaded (" + (err && err.message ? err.message : "CORS") + "). Try another source.", "error");
    });
  }

  /* ── Picker: boards / favourites / wishlist ─────────────── */
  function pickerPins(st) {
    if (st.pickerTab === "favs") return Object.values(readJSON(FAV_KEY, {}));
    if (st.pickerTab === "wishlist") return getWishlist();
    var boards = readJSON(BOARDS_KEY, []);
    var out = [];
    boards.forEach(function (b) { (b.pins || []).forEach(function (p) { out.push(p); }); });
    return out;
  }
  function renderPicker(st) {
    var grid = st.body.querySelector(".v7-picker-grid");
    if (!grid) return;
    grid.innerHTML = "";
    if (st.pickerTab === "boards") {
      var boards = readJSON(BOARDS_KEY, []);
      if (!boards.length) {
        grid.innerHTML = '<p style="grid-column:1/-1;font-size:13px;color:var(--v7-muted);margin:0">No boards yet — save pins to a board from the main site first.</p>';
        return;
      }
      boards.forEach(function (b) {
        var head = el('<div class="v7-pick-name"></div>');
        head.textContent = b.name + " (" + (b.pins || []).length + ")";
        grid.appendChild(head);
        (b.pins || []).slice(0, 12).forEach(function (p) { grid.appendChild(pickerThumb(st, p)); });
      });
      return;
    }
    var pins = pickerPins(st);
    if (!pins.length) {
      grid.innerHTML = '<p style="grid-column:1/-1;font-size:13px;color:var(--v7-muted);margin:0">' +
        (st.pickerTab === "favs" ? "No favourites yet." : "Wishlist is empty — heart a product in Shop first.") + "</p>";
      return;
    }
    pins.slice(0, 60).forEach(function (p) { grid.appendChild(pickerThumb(st, p)); });
  }
  function pickerThumb(st, pin) {
    var im = document.createElement("img");
    im.src = imgSrc(pin);
    im.alt = pinTitle(pin);
    im.loading = "lazy";
    im.title = pinTitle(pin) + " — tap to add";
    im.addEventListener("click", function () { addImageLayer(st, imgSrc(pin), pinTitle(pin)); });
    return im;
  }

  /* ── Layer list ─────────────────────────────────────────── */
  function renderLayerList(st) {
    var list = st.body.querySelector(".v7-layer-list");
    if (!list) return;
    list.innerHTML = "";
    if (!st.layers.length) {
      list.innerHTML = '<p style="font-size:13px;color:var(--v7-muted);margin:0">No layers yet — add a pin or text.</p>';
      return;
    }
    // topmost first
    for (var i = st.layers.length - 1; i >= 0; i--) {
      (function (layer, idx) {
        var row = el(
          '<div class="v7-layer-row"><span class="thumb"></span><span class="nm"></span>' +
            '<button type="button" class="v7-icon-btn" title="Bring forward"><i class="bi bi-arrow-up"></i></button>' +
            '<button type="button" class="v7-icon-btn" title="Send back"><i class="bi bi-arrow-down"></i></button>' +
            '<button type="button" class="v7-icon-btn" title="Duplicate"><i class="bi bi-copy"></i></button>' +
            '<button type="button" class="v7-icon-btn" title="Delete"><i class="bi bi-trash"></i></button></div>'
        );
        if (layer.id === st.selectedId) row.classList.add("sel");
        var thumb = row.querySelector(".thumb");
        if (layer.type === "image") {
          var im = document.createElement("img");
          im.src = layer.src;
          im.alt = "";
          im.style.cssText = "width:34px;height:34px;border-radius:8px;object-fit:cover";
          thumb.appendChild(im);
        } else {
          thumb.textContent = "T";
        }
        row.querySelector(".nm").textContent = layer.type === "text"
          ? "Text: " + layer.text.slice(0, 24)
          : (layer.name || "Image") + (layer.crop ? " (cropped)" : "");
        row.style.opacity = layer.visible === false ? ".45" : "";
        row.addEventListener("click", function (e) {
          if (e.target.closest("button")) return;
          selectLayer(st, layer.id);
        });
        var btns = row.querySelectorAll("button");
        btns[0].addEventListener("click", function () { moveLayer(st, idx, 1); });
        btns[1].addEventListener("click", function () { moveLayer(st, idx, -1); });
        btns[2].addEventListener("click", function () {
          var copy = JSON.parse(JSON.stringify(layer, function (k, v) { return k === "img" ? undefined : v; }));
          copy.id = newLayerId();
          copy.x += 30; copy.y += 30;
          if (copy.type === "image") {
            loadImageForLayer(copy.src).then(function (img) {
              copy.img = img;
              st.layers.push(copy);
              selectLayer(st, copy.id);
              renderLayerList(st);
              drawCanvas(st);
            }).catch(function () { toast("Could not duplicate — image failed to reload", "error"); });
          } else {
            st.layers.push(copy);
            selectLayer(st, copy.id);
            renderLayerList(st);
            drawCanvas(st);
          }
        });
        btns[3].addEventListener("click", function () {
          st.layers.splice(idx, 1);
          if (st.selectedId === layer.id) st.selectedId = null;
          renderLayerList(st);
          drawCanvas(st);
        });
        list.appendChild(row);
      })(st.layers[i], i);
    }
  }
  function moveLayer(st, idx, dir) {
    var j = idx + dir;
    if (j < 0 || j >= st.layers.length) return;
    var tmp = st.layers[idx];
    st.layers[idx] = st.layers[j];
    st.layers[j] = tmp;
    renderLayerList(st);
    drawCanvas(st);
  }

  /* ── Canvas render ──────────────────────────────────────── */
  function drawCanvas(st) {
    if (!st.canvas || !st.ctx) return;
    var ctx = st.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = st.bg || "#ffffff";
    ctx.fillRect(0, 0, st.canvas.width, st.canvas.height);
    ctx.restore();
    st.layers.forEach(function (layer) {
      if (layer.visible === false) return;
      ctx.save();
      ctx.translate(layer.x, layer.y);
      ctx.rotate((layer.rotation || 0) * Math.PI / 180);
      if (layer.type === "image" && layer.img) drawImageLayer(ctx, layer);
      else if (layer.type === "text") drawTextLayer(ctx, layer);
      ctx.restore();
    });
    var sel = selectedLayer(st);
    if (sel) drawSelection(st, sel);
  }
  function drawImageLayer(ctx, layer) {
    var w = layer.w, h = layer.h;
    if (layer.crop) {
      var c = layer.crop;
      var off = document.createElement("canvas");
      off.width = Math.max(2, Math.round(w));
      off.height = Math.max(2, Math.round(h));
      var octx = off.getContext("2d");
      octx.drawImage(layer.img, c.sx, c.sy, c.sw, c.sh, 0, 0, off.width, off.height);
      if (layer.feather) {
        // soft edge: blurred rect as an alpha mask
        octx.globalCompositeOperation = "destination-in";
        try { octx.filter = "blur(8px)"; } catch (e) {}
        octx.fillStyle = "#fff";
        octx.fillRect(0, 0, off.width, off.height);
        try { octx.filter = "none"; } catch (e) {}
        octx.globalCompositeOperation = "source-over";
      }
      ctx.drawImage(off, -w / 2, -h / 2, w, h);
    } else {
      ctx.drawImage(layer.img, -w / 2, -h / 2, w, h);
    }
  }
  function wrapText(ctx, text, maxW) {
    var words = String(text).split(/\s+/);
    var lines = [], cur = "";
    words.forEach(function (word) {
      var t = cur ? cur + " " + word : word;
      if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = word; }
      else cur = t;
    });
    if (cur) lines.push(cur);
    return lines;
  }
  function drawTextLayer(ctx, layer) {
    ctx.font = "600 " + layer.fontSize + "px system-ui, -apple-system, sans-serif";
    ctx.fillStyle = layer.color || "#111";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    var lines = wrapText(ctx, layer.text, layer.w);
    var lh = layer.fontSize * 1.25;
    var y0 = -((lines.length - 1) * lh) / 2;
    lines.forEach(function (line, i) { ctx.fillText(line, 0, y0 + i * lh); });
  }
  function drawSelection(st, layer) {
    var ctx = st.ctx;
    var hw = layer.w / 2, hh = layer.h / 2;
    ctx.save();
    ctx.translate(layer.x, layer.y);
    ctx.rotate((layer.rotation || 0) * Math.PI / 180);
    ctx.strokeStyle = RED;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 6]);
    ctx.strokeRect(-hw, -hh, layer.w, layer.h);
    ctx.setLineDash([]);
    // rotate handle (above top edge)
    var ry = -hh - 46;
    ctx.beginPath();
    ctx.moveTo(0, -hh);
    ctx.lineTo(0, ry);
    ctx.stroke();
    ctx.fillStyle = RED;
    ctx.beginPath(); ctx.arc(0, ry, 11, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("↻", 0, ry);
    // corner handles
    [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]].forEach(function (pt) {
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = RED;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(pt[0], pt[1], 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    });
    ctx.restore();
  }

  /* ── Canvas pointer interaction ─────────────────────────── */
  function canvasPoint(st, e) {
    var r = st.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (st.canvas.width / r.width),
      y: (e.clientY - r.top) * (st.canvas.height / r.height)
    };
  }
  function hitLayer(st, p) {
    for (var i = st.layers.length - 1; i >= 0; i--) {
      var l = st.layers[i];
      if (l.visible === false) continue;
      var rad = -(l.rotation || 0) * Math.PI / 180;
      var dx = p.x - l.x, dy = p.y - l.y;
      var lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      var ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      if (Math.abs(lx) <= l.w / 2 + 6 && Math.abs(ly) <= l.h / 2 + 6) return { layer: l, lx: lx, ly: ly };
    }
    return null;
  }
  function handleAt(st, layer, p) {
    var rad = -(layer.rotation || 0) * Math.PI / 180;
    var dx = p.x - layer.x, dy = p.y - layer.y;
    var lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    var ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    var hw = layer.w / 2, hh = layer.h / 2;
    var tol = 22 * (st.canvas.width / st.canvas.getBoundingClientRect().width);
    function near(x, y) { return Math.abs(lx - x) < tol && Math.abs(ly - y) < tol; }
    if (near(0, -hh - 46)) return "rotate";
    if (near(-hw, -hh)) return "nw";
    if (near(hw, -hh)) return "ne";
    if (near(-hw, hh)) return "sw";
    if (near(hw, hh)) return "se";
    return null;
  }
  function wireCanvasPointer(st) {
    var cv = st.canvas;
    cv.addEventListener("pointerdown", function (e) {
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      var p = canvasPoint(st, e);
      var sel = selectedLayer(st);
      if (sel) {
        var h = handleAt(st, sel, p);
        if (h) {
          st.drag = { mode: h, layer: sel, start: p, orig: { x: sel.x, y: sel.y, w: sel.w, h: sel.h, rotation: sel.rotation || 0 } };
          return;
        }
      }
      var hit = hitLayer(st, p);
      if (hit) {
        selectLayer(st, hit.layer.id);
        st.drag = { mode: "move", layer: hit.layer, start: p, orig: { x: hit.layer.x, y: hit.layer.y, w: hit.layer.w, h: hit.layer.h, rotation: hit.layer.rotation || 0 } };
      } else {
        selectLayer(st, null);
        st.drag = null;
      }
    });
    cv.addEventListener("pointermove", function (e) {
      if (!st.drag) return;
      e.preventDefault();
      var p = canvasPoint(st, e);
      var d = st.drag, l = d.layer, o = d.orig;
      if (d.mode === "move") {
        l.x = o.x + (p.x - d.start.x);
        l.y = o.y + (p.y - d.start.y);
      } else if (d.mode === "rotate") {
        var ang = Math.atan2(p.y - l.y, p.x - l.x) * 180 / Math.PI + 90;
        l.rotation = Math.round(ang);
      } else {
        // resize from a corner, keeping centre-ish behaviour: scale by drag delta
        var rad = -(o.rotation || 0) * Math.PI / 180;
        var dx = p.x - d.start.x, dy = p.y - d.start.y;
        var lx = dx * Math.cos(rad) - dy * Math.sin(rad);
        var ly = dx * Math.sin(rad) + dy * Math.cos(rad);
        var sx = d.mode.indexOf("e") >= 0 ? 1 : -1;
        var sy = d.mode.indexOf("s") >= 0 ? 1 : -1;
        var nw = Math.max(30, o.w + sx * lx * 2);
        var nh = Math.max(30, o.h + sy * ly * 2);
        if (l.type === "image") { // keep aspect for images
          var k = Math.max(nw / o.w, nh / o.h);
          l.w = o.w * k;
          l.h = o.h * k;
        } else {
          l.w = nw;
          l.h = nh;
        }
      }
      drawCanvas(st);
    });
    function endDrag() {
      if (st.drag) { st.drag = null; renderLayerList(st); }
    }
    cv.addEventListener("pointerup", endDrag);
    cv.addEventListener("pointercancel", endDrag);
  }

  /* ── Manual crop UI ─────────────────────────────────────── */
  function openCropUI(st) {
    var layer = selectedLayer(st);
    if (!layer) { toast("Select an image layer first", "info"); return; }
    if (layer.type !== "image") { toast("Crop works on image layers, not text", "info"); return; }
    if (!layer.img) { toast("That image has not loaded yet", "error"); return; }
    var o = makeOverlay("Crop layer", "manual rectangular crop — feathered edge, no AI cutout");
    var iw = layer.img.naturalWidth, ih = layer.img.naturalHeight;
    o.body.innerHTML =
      '<p class="v7-note">Drag the box to move it, drag a corner to resize. ' +
      "The crop is a plain rectangle with a slightly feathered edge — it does not cut out the subject.</p>" +
      '<div style="text-align:center"><div class="v7-crop-stage"><img alt="Source image" />' +
      '<div class="v7-crop-box"><span class="v7-crop-handle nw" data-c="nw"></span>' +
      '<span class="v7-crop-handle ne" data-c="ne"></span>' +
      '<span class="v7-crop-handle sw" data-c="sw"></span>' +
      '<span class="v7-crop-handle se" data-c="se"></span></div></div></div>' +
      '<div class="v7-lb-row"><button type="button" class="v7-btn v7-btn-ghost v7-crop-cancel">Cancel</button>' +
      '<button type="button" class="v7-btn v7-crop-apply"><i class="bi bi-scissors"></i>Apply crop</button></div>';
    var img = o.body.querySelector(".v7-crop-stage img");
    var box = o.body.querySelector(".v7-crop-box");
    img.src = layer.src;
    var rect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }; // fractions of displayed image
    function paint() {
      var r = img.getBoundingClientRect();
      box.style.left = rect.x * r.width + "px";
      box.style.top = rect.y * r.height + "px";
      box.style.width = rect.w * r.width + "px";
      box.style.height = rect.h * r.height + "px";
    }
    img.addEventListener("load", paint);
    window.addEventListener("resize", paint);
    setTimeout(paint, 50);
    var drag = null;
    function pt(e) {
      var r = img.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    }
    box.addEventListener("pointerdown", function (e) {
      e.preventDefault();
      try { box.setPointerCapture(e.pointerId); } catch (err) {}
      var p = pt(e);
      var corner = e.target.dataset && e.target.dataset.c;
      drag = { mode: corner || "move", start: p, orig: { x: rect.x, y: rect.y, w: rect.w, h: rect.h } };
    });
    box.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var p = pt(e);
      var dx = p.x - drag.start.x, dy = p.y - drag.start.y, o2 = drag.orig;
      if (drag.mode === "move") {
        rect.x = Math.min(1 - o2.w, Math.max(0, o2.x + dx));
        rect.y = Math.min(1 - o2.h, Math.max(0, o2.y + dy));
      } else {
        var nx = o2.x, ny = o2.y, nw = o2.w, nh = o2.h;
        if (drag.mode.indexOf("w") >= 0) { nx = Math.min(o2.x + o2.w - 0.05, Math.max(0, o2.x + dx)); nw = o2.w + (o2.x - nx); }
        if (drag.mode.indexOf("e") >= 0) { nw = Math.min(1 - o2.x, Math.max(0.05, o2.w + dx)); }
        if (drag.mode.indexOf("n") >= 0) { ny = Math.min(o2.y + o2.h - 0.05, Math.max(0, o2.y + dy)); nh = o2.h + (o2.y - ny); }
        if (drag.mode.indexOf("s") >= 0) { nh = Math.min(1 - o2.y, Math.max(0.05, o2.h + dy)); }
        rect = { x: nx, y: ny, w: nw, h: nh };
      }
      paint();
    });
    box.addEventListener("pointerup", function () { drag = null; });
    o.body.querySelector(".v7-crop-cancel").addEventListener("click", function () { closeOverlay(o.root); });
    o.body.querySelector(".v7-crop-apply").addEventListener("click", function () {
      layer.crop = {
        sx: Math.round(rect.x * iw), sy: Math.round(rect.y * ih),
        sw: Math.max(2, Math.round(rect.w * iw)), sh: Math.max(2, Math.round(rect.h * ih))
      };
      layer.feather = true;
      closeOverlay(o.root);
      renderLayerList(st);
      drawCanvas(st);
      toast("Crop applied — manual rectangle, feathered edge");
    });
  }

  /* ── Drafts ─────────────────────────────────────────────── */
  function getDrafts() { return readJSON(DRAFT_KEY, []); }
  function serializeLayers(st) {
    return st.layers.map(function (l) {
      var d = {
        id: l.id, type: l.type, x: l.x, y: l.y, w: l.w, h: l.h,
        rotation: l.rotation || 0, visible: l.visible !== false
      };
      if (l.type === "image") { d.src = l.src; d.name = l.name; d.crop = l.crop || null; d.feather = !!l.feather; }
      else { d.text = l.text; d.fontSize = l.fontSize; d.color = l.color; }
      return d;
    });
  }
  function saveDraft(st) {
    var drafts = getDrafts();
    var name = "Collage " + new Date().toLocaleString();
    drafts.unshift({ id: "d" + Date.now(), name: name, bg: st.bg, preset: st.preset, layers: serializeLayers(st), savedAt: Date.now() });
    if (drafts.length > MAX_DRAFTS) drafts = drafts.slice(0, MAX_DRAFTS);
    if (!writeJSON(DRAFT_KEY, drafts)) { toast("Could not save draft — browser storage is full", "error"); return; }
    toast("Draft saved (" + drafts.length + "/" + MAX_DRAFTS + ")");
    renderDraftList(st);
  }
  function renderDraftList(st) {
    var list = st.body.querySelector(".v7-draft-list");
    if (!list) return;
    var drafts = getDrafts();
    list.innerHTML = "";
    var saveBtn = el('<button type="button" class="v7-btn v7-btn-sm" style="margin-bottom:8px"><i class="bi bi-save"></i>Save current as draft</button>');
    saveBtn.addEventListener("click", function () { saveDraft(st); });
    list.appendChild(saveBtn);
    if (!drafts.length) {
      list.appendChild(el('<p style="font-size:13px;color:var(--v7-muted);margin:0">No drafts yet.</p>'));
      return;
    }
    drafts.forEach(function (d) {
      var row = el('<div class="v7-draft-row"><span class="nm"></span>' +
        '<button type="button" class="v7-btn v7-btn-ghost v7-btn-sm">Load</button>' +
        '<button type="button" class="v7-icon-btn" title="Delete draft"><i class="bi bi-trash"></i></button></div>');
      row.querySelector(".nm").textContent = d.name + " · " + (d.layers || []).length + " layers";
      row.querySelector(".v7-btn").addEventListener("click", function () { loadDraft(st, d); });
      row.querySelector(".v7-icon-btn").addEventListener("click", function () {
        writeJSON(DRAFT_KEY, getDrafts().filter(function (x) { return x.id !== d.id; }));
        renderDraftList(st);
        toast("Draft deleted");
      });
      list.appendChild(row);
    });
  }
  function loadDraft(st, d) {
    st.bg = d.bg || "#ffffff";
    var bgInput = st.body.querySelector(".v7-bg");
    if (bgInput) bgInput.value = st.bg;
    var pi = PRESETS.findIndex(function (p) { return d.preset && p.w === d.preset.w && p.h === d.preset.h; });
    if (pi >= 0) {
      st.body.querySelector(".v7-preset").value = String(pi);
      applyPreset(st, pi);
    }
    st.layers = [];
    st.selectedId = null;
    var jobs = (d.layers || []).map(function (dl) {
      if (dl.type === "text") { st.layers.push(dl); return Promise.resolve(); }
      return loadImageForLayer(dl.src).then(function (img) {
        dl.img = img;
        st.layers.push(dl);
      }).catch(function () {
        toast("Draft layer skipped — image failed to load: " + (dl.name || dl.src), "error");
      });
    });
    Promise.all(jobs).then(function () {
      renderLayerList(st);
      drawCanvas(st);
      toast("Draft loaded");
    });
  }

  /* ── Export + publish ───────────────────────────────────── */
  function exportPNG(st, forPublish) {
    return new Promise(function (resolve) {
      var prevSel = st.selectedId;
      st.selectedId = null;
      drawCanvas(st); // export without selection handles
      st.canvas.toBlob(function (blob) {
        st.selectedId = prevSel;
        drawCanvas(st);
        if (!blob) { toast("Export failed — canvas is empty or tainted", "error"); resolve(null); return; }
        if (!forPublish) {
          var a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = "collage-" + Date.now() + ".png";
          document.body.appendChild(a);
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
          toast("PNG exported");
        }
        resolve(blob);
      }, "image/png");
    });
  }
  function publishLocalPin(st) {
    if (!st.layers.length) { toast("Add at least one layer first", "info"); return; }
    toast("Exporting collage…", "info");
    exportPNG(st, true).then(function (blob) {
      if (!blob) return;
      var reader = new FileReader();
      reader.onload = function () {
        var dataUrl = reader.result;
        var boards = readJSON(BOARDS_KEY, []);
        var board = boards.find(function (b) { return b.name === "My collages"; });
        if (!board) {
          board = { id: "b" + Date.now(), name: "My collages", pins: [], createdAt: Date.now() };
          boards.push(board);
        }
        var pin = {
          id: "local-" + Date.now(), type: "image",
          title: "My collage", description: "Made in the collage editor — on this device only.",
          link: null, domain: null,
          thumb: dataUrl, medium: dataUrl, original: dataUrl,
          is_shopping: false, price: null, currency: null,
          localOnly: true, createdAt: Date.now()
        };
        board.pins.unshift(pin);
        if (!writeJSON(BOARDS_KEY, boards)) {
          toast("Could not publish — browser storage is full (try Export PNG instead)", "error");
          return;
        }
        toast("Published to board “My collages” — on this device only");
      };
      reader.onerror = function () { toast("Export failed — could not read the image", "error"); };
      reader.readAsDataURL(blob);
    });
  }

  /* ── Entry points (DOM injection — main script is an IIFE) ── */
  function injectNavButtons() {
    var nav = document.querySelector(".pin-pill");
    if (nav && !nav.querySelector(".v7-pill-btn")) {
      var shopBtn = el('<button type="button" class="v7-pill-btn" id="v7-pill-shop" aria-label="Shop" title="Shop"><i class="bi bi-bag"></i></button>');
      var collageBtn = el('<button type="button" class="v7-pill-btn" id="v7-pill-collage" aria-label="Collage editor" title="Collage editor"><i class="bi bi-grid-3x3-gap"></i></button>');
      shopBtn.addEventListener("click", openShop);
      collageBtn.addEventListener("click", openCollageEditor);
      nav.appendChild(shopBtn);
      nav.appendChild(collageBtn);
    }
    // Desktop: .pin-pill is display:none above ~900px, so also add header links.
    var links = document.querySelector(".nav-links");
    if (links && !links.querySelector(".v7-nav-link")) {
      var shopA = el('<a href="#" class="v7-nav-link" id="v7-nav-shop"><i class="bi bi-bag"></i> Shop</a>');
      var collageA = el('<a href="#" class="v7-nav-link" id="v7-nav-collage"><i class="bi bi-grid-3x3-gap"></i> Collage</a>');
      shopA.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); openShop(); });
      collageA.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); openCollageEditor(); });
      links.appendChild(shopA);
      links.appendChild(collageA);
    }
  }

  function init() {
    injectNavButtons();
    watchModal();
    // pill nav may render late — retry once shortly after load
    setTimeout(injectNavButtons, 800);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
