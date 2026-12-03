/* PinterestAPI v7 — Assistant chat panel (Tier 1, item 7).
 * Self-contained IIFE. No reliance on the main inline script (it is IIFE-scoped):
 * own helpers, document.querySelector, same-origin fetch(), in-memory history.
 * Backend: POST /api/assistant/chat (Groq -> Gemini, env keys only, never hardcoded).
 * Without a key the endpoint returns 503 with needsKey — the panel shows the honest
 * key box instead of inventing an answer. Pins shown are REAL scraper results only.
 * Layout is the Scalar Ask AI structure, ported from our own ApiHub
 * AskAiAssistant (header mark + title/subtitle, one centered greeting line,
 * key box only on needsKey, plain composer + text Send, one-line footer). */
(function () {
  "use strict";

  var API = "/api/assistant/chat";
  var history = []; // {role, content} — in-memory only, max 10 turns
  var busy = false;
  var recog = null;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function toast(msg) {
    try {
      if (window.sileoToast) { window.sileoToast("info", msg); return; }
    } catch (e) {}
    var t = document.querySelector(".v7a-toast");
    if (!t) {
      t = el("div", "v7a-toast");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove("show"); }, 3200);
  }
  function pinImg(p) {
    return p.medium || p.thumb || p.original || p.image || "";
  }
  function pinTitle(p) {
    return p.title || p.description || ("Pin #" + (p.number || ""));
  }

  /* ---------- lightbox (own — ?pin= only opens pins already in the feed list) ---------- */
  var lb = null;
  function openLightbox(p) {
    closeLightbox();
    lb = el("div", "v7a-lightbox");
    var img = pinImg(p);
    var link = p.link || p.url || "";
    lb.innerHTML =
      '<div class="v7a-lb-backdrop"></div>' +
      '<div class="v7a-lb-card" role="dialog" aria-label="Pin preview">' +
      '<button type="button" class="v7a-lb-close" aria-label="Close"><i class="bi bi-x-lg"></i></button>' +
      (img ? '<img src="' + esc(img) + '" alt="" />' : '<div class="v7a-lb-noimg"><i class="bi bi-image"></i></div>') +
      '<div class="v7a-lb-title">' + esc(pinTitle(p)) + "</div>" +
      (link ? '<a class="v7a-lb-visit" href="' + esc(link) + '" target="_blank" rel="noopener">Visit site <i class="bi bi-box-arrow-up-right"></i></a>' : "") +
      "</div>";
    lb.querySelector(".v7a-lb-close").addEventListener("click", closeLightbox);
    lb.querySelector(".v7a-lb-backdrop").addEventListener("click", closeLightbox);
    document.body.appendChild(lb);
    document.body.style.overflow = "hidden";
  }
  function closeLightbox() {
    if (lb) { lb.remove(); lb = null; document.body.style.overflow = ""; }
  }

  /* ---------- panel (Scalar Ask AI pattern: bottom-center pill + glass overlay + centered modal) ---------- */
  var panel, overlay, msgs, input, sendBtn, micBtn, greet, suggest;
  function build() {
    if (panel) return panel;
    // Floating entry button
    var fab = el("button", "v7a-fab", '<i class="bi bi-stars"></i><span>Ask AI</span>');
    fab.type = "button";
    fab.setAttribute("aria-label", "Open Ask AI chat");
    fab.addEventListener("click", openPanel);
    document.body.appendChild(fab);

    // Glass overlay behind the panel (click closes)
    overlay = el("div", "v7a-overlay");
    overlay.addEventListener("click", closePanel);
    document.body.appendChild(overlay);

    panel = el("div", "v7a-panel");
    panel.setAttribute("aria-hidden", "true");
    panel.innerHTML =
      '<div class="v7a-head">' +
      '<div class="v7a-mark"><i class="bi bi-stars"></i></div>' +
      '<div class="v7a-head-t"><b>Ask AI</b><div class="v7a-head-sub">Real pins from plain words</div></div>' +
      '<button type="button" class="v7a-close" aria-label="Close"><i class="bi bi-x-lg"></i></button>' +
      "</div>" +
      '<div class="v7a-msgs"></div>' +
      '<div class="v7a-suggest">' +
      '<button type="button" data-q="Cozy bedroom ideas">Cozy bedroom ideas</button>' +
      '<button type="button" data-q="Summer outfit inspiration">Summer outfits</button>' +
      '<button type="button" data-q="Easy weeknight dinner recipes">Weeknight dinners</button>' +
      "</div>" +
      '<form class="v7a-form">' +
      '<button type="button" class="v7a-mic" aria-label="Voice input" title="Voice input"><i class="bi bi-mic"></i></button>' +
      '<input type="text" class="v7a-input" placeholder="Ask for ideas…" autocomplete="off" maxlength="500" />' +
      '<button type="submit" class="v7a-send">Send</button>' +
      "</form>" +
      '<p class="v7a-tos">Shows real pins only — no Taste Graph, no personalisation.</p>';
    document.body.appendChild(panel);

    msgs = panel.querySelector(".v7a-msgs");
    input = panel.querySelector(".v7a-input");
    sendBtn = panel.querySelector(".v7a-send");
    micBtn = panel.querySelector(".v7a-mic");
    suggest = panel.querySelector(".v7a-suggest");
    // Scalar greeting: one centered line, empty state only.
    greet = el("p", "v7a-greeting", "Hi — tell me what you're planning (a room, an outfit, a meal…) and I'll find real pins for it.");
    msgs.appendChild(greet);
    panel.querySelector(".v7a-close").addEventListener("click", closePanel);
    panel.querySelector(".v7a-form").addEventListener("submit", function (e) {
      e.preventDefault();
      send(input.value);
    });
    panel.querySelectorAll(".v7a-suggest button").forEach(function (b) {
      b.addEventListener("click", function () { send(b.getAttribute("data-q")); });
    });
    // Voice input (browser SpeechRecognition where available; hidden otherwise)
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      micBtn.style.display = "none";
    } else {
      micBtn.addEventListener("click", function () {
        if (recog) { try { recog.stop(); } catch (e) {} recog = null; micBtn.classList.remove("on"); return; }
        try {
          recog = new SR();
          recog.lang = "en-US";
          recog.interimResults = false;
          recog.maxAlternatives = 1;
          micBtn.classList.add("on");
          recog.onresult = function (ev) {
            var t = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : "";
            if (t) { input.value = t; send(t); }
          };
          recog.onerror = function () { toast("Voice input didn't work — type instead"); };
          recog.onend = function () { recog = null; micBtn.classList.remove("on"); };
          recog.start();
        } catch (e) { toast("Voice input isn't available here"); }
      });
    }
    return panel;
  }

  function openPanel() {
    build();
    panel.classList.add("open");
    if (overlay) overlay.classList.add("open");
    panel.setAttribute("aria-hidden", "false");
    // Don't steal focus on touch devices: focusing the input would pop the
    // virtual keyboard the moment the modal opens (and the page jumps).
    // Desktop (fine pointer, physical keyboard) still gets autofocus.
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      setTimeout(function () { input.focus(); }, 80);
    }
  }
  function closePanel() {
    if (panel) { panel.classList.remove("open"); panel.setAttribute("aria-hidden", "true"); }
    if (overlay) overlay.classList.remove("open");
    // Dismiss the virtual keyboard on close — otherwise it stays up over
    // the feed after the modal is gone (same bug PippoChat's chat had).
    if (input) input.blur();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  function addMsg(role, text) {
    var row = el("div", "v7a-msg " + (role === "user" ? "user" : "asst"));
    row.innerHTML = '<div class="v7a-bubble">' + esc(text) + "</div>";
    msgs.appendChild(row);
    msgs.scrollTop = msgs.scrollHeight;
    return row;
  }
  // Scalar key box: shown only when the backend says needsKey, never as a
  // permanent paragraph. One line, muted, no jargon beyond the env names.
  function addKeyBox() {
    if (panel.querySelector(".v7a-keybox")) return;
    var box = el("div", "v7a-keybox", "Ask AI needs a free LLM key — set GROQ_API_KEY (free, console.groq.com) or GEMINI_API_KEY in the Render env, then redeploy.");
    msgs.appendChild(box);
    msgs.scrollTop = msgs.scrollHeight;
  }
  function addTyping() {
    var row = el("div", "v7a-msg asst");
    row.innerHTML = '<div class="v7a-bubble v7a-typing"><span></span><span></span><span></span></div>';
    msgs.appendChild(row);
    msgs.scrollTop = msgs.scrollHeight;
    return row;
  }
  function addResults(queries, results) {
    var wrap = el("div", "v7a-results");
    if (queries && queries.length) {
      var chips = el("div", "v7a-queries");
      queries.forEach(function (q) {
        var c = el("button", "v7a-qchip", esc(q));
        c.type = "button";
        c.addEventListener("click", function () { send(q); });
        chips.appendChild(c);
      });
      wrap.appendChild(chips);
    }
    if (results && results.length) {
      var grid = el("div", "v7a-grid");
      results.slice(0, 12).forEach(function (p) {
        var img = pinImg(p);
        var card = el("figure", "v7a-card");
        card.innerHTML =
          (img ? '<img loading="lazy" src="' + esc(img) + '" alt="" />' : '<div class="v7a-noimg"><i class="bi bi-image"></i></div>') +
          "<figcaption>" + esc(pinTitle(p)) + "</figcaption>";
        card.addEventListener("click", function () { openLightbox(p); });
        grid.appendChild(card);
      });
      wrap.appendChild(grid);
      var more = el("div", "v7a-more", esc(results.length) + " pins found — tap one to preview");
      wrap.appendChild(more);
    }
    msgs.appendChild(wrap);
    msgs.scrollTop = msgs.scrollHeight;
  }

  async function send(text) {
    text = String(text || "").trim();
    if (!text || busy) return;
    build();
    openPanel();
    input.value = "";
    // First message ends the empty state: greeting line + starter chips go away.
    if (greet) { greet.remove(); greet = null; }
    if (suggest) { suggest.style.display = "none"; }
    addMsg("user", text);
    history.push({ role: "user", content: text });
    if (history.length > 10) history = history.slice(-10);
    busy = true;
    sendBtn.disabled = true;
    var typing = addTyping();
    try {
      var res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, history: history.slice(0, -1) })
      });
      var data = null;
      try { data = await res.json(); } catch (e) {}
      typing.remove();
      if (res.status === 503 && data && data.needsKey) {
        addKeyBox();
        addMsg("assistant", "I can't answer without a model, so I won't guess.");
        history.pop();
      } else if (!res.ok || !data || data.status !== true) {
        addMsg("assistant", "Sorry — the assistant is unavailable right now (" + esc((data && data.error) || ("HTTP " + res.status)) + "). Try the search bar instead.");
        history.pop();
      } else {
        var reply = String(data.reply || "Here are some pins for that:").slice(0, 400);
        addMsg("assistant", reply);
        history.push({ role: "assistant", content: reply });
        if (history.length > 10) history = history.slice(-10);
        addResults(data.queries || [], data.results || []);
      }
    } catch (e) {
      typing.remove();
      addMsg("assistant", "Network error — couldn't reach the assistant. Check your connection and try again.");
      history.pop();
    } finally {
      busy = false;
      sendBtn.disabled = false;
      msgs.scrollTop = msgs.scrollHeight;
    }
  }

  function init() {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", build);
    } else {
      build();
    }
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closePanel(); closeLightbox(); }
    });
  }

  window.V7Assistant = { init: init, open: openPanel, close: closePanel, send: send };
  init();
})();
