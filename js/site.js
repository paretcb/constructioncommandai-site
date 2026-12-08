/* Construction Command AI website behaviour. Plain JavaScript, no libraries, no requests to any other site.
   Contact details live in site-config.js, not here. */
(function () {
  "use strict";
  var C = window.SITE_CONFIG || {};
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var val = function (k) { return typeof C[k] === "string" ? C[k].trim() : ""; };
  // a web address or a path inside this site; anything else (for example "javascript:") is ignored
  var okUrl = function (v) { return /^https?:\/\//i.test(v) || (/^[\w.\/-]/.test(v) && !/^[a-z][a-z0-9+.-]*:/i.test(v)); };
  var okMail = function (v) { return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v); };

  var booking = okUrl(val("bookingUrl")) ? val("bookingUrl") : "";
  var demo = okUrl(val("demoUrl")) ? val("demoUrl") : "";
  var email = okMail(val("contactEmail")) ? val("contactEmail") : "";
  var links = { booking: booking, demo: demo, instagram: okUrl(val("instagramUrl")) ? val("instagramUrl") : "", linkedin: okUrl(val("linkedinUrl")) ? val("linkedinUrl") : "" };

  /* ---------- buttons: go to the real place when it exists, otherwise to the Contact card ---------- */
  var card = $("#contact-card");
  function toCard(e) {
    if (!card) return;
    e.preventDefault();
    card.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    try { card.focus({ preventScroll: true }); } catch (x) { card.focus(); }
    card.classList.remove("is-flash"); void card.offsetWidth; card.classList.add("is-flash");
    if (history.replaceState) history.replaceState(null, "", "#contact");
  }
  $$("[data-link]").forEach(function (a) {
    var url = links[a.getAttribute("data-link")];
    if (url) {
      a.setAttribute("href", url);
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener");
    } else {
      a.setAttribute("href", "#contact-card");
      a.removeAttribute("target");
      a.removeAttribute("rel");
      a.addEventListener("click", toCard);
    }
  });

  /* ---------- the Contact card ---------- */
  (function () {
    var body = $("#contact-body");
    if (!body || (!booking && !email)) return;   // nothing set yet: the "being set up" lines stay
    var el = function (tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
    var list = el("div", "contact-list");
    if (booking) {
      var b = el("a", "btn btn-solid", "Book a 20-minute walkthrough");
      b.href = booking; b.target = "_blank"; b.rel = "noopener";
      list.appendChild(b);
    }
    if (email) {
      var wrap = el("div");
      wrap.appendChild(el("p", "contact-label", "Email"));
      var m = el("a", "contact-email", email);
      m.href = "mailto:" + email;
      wrap.appendChild(m);
      list.appendChild(wrap);
    }
    if (!booking) list.appendChild(el("p", "contact-pending-2", "A booking link is being set up. Until then, email is the way to ask for a walkthrough."));
    body.textContent = "";
    body.appendChild(list);
  })();

  /* ---------- founder slot ---------- */
  (function () {
    var slot = $("#founder-slot"), lines = val("founderLines");
    if (!slot || !lines) return;                 // empty: the marked placeholder stays
    var cardEl = document.createElement("div");
    var photo = okUrl(val("founderPhoto")) ? val("founderPhoto") : "";
    cardEl.className = "founder-card" + (photo ? "" : " no-photo");
    if (photo) {
      var im = document.createElement("img");
      im.src = photo; im.width = 96; im.height = 96; im.loading = "lazy";
      im.alt = val("founderName") ? "Portrait of " + val("founderName") : "Portrait of the founder";
      cardEl.appendChild(im);
    }
    var q = document.createElement("blockquote");
    q.textContent = lines;
    var who = document.createElement("cite");
    who.textContent = (val("founderName") ? val("founderName") + ", " : "") + "founder, Construction Command AI";
    q.appendChild(who);
    cardEl.appendChild(q);
    slot.parentNode.replaceChild(cardEl, slot);
  })();

  /* ---------- header: shadow once scrolled, phone menu ---------- */
  var head = $(".site-head"), menuBtn = $("#menu-btn");
  var onScroll = function () { if (head) head.classList.toggle("is-stuck", window.scrollY > 8); };
  window.addEventListener("scroll", onScroll, { passive: true }); onScroll();
  function menu(open) { head.classList.toggle("is-open", open); menuBtn.setAttribute("aria-expanded", open ? "true" : "false"); }
  if (menuBtn && head) {
    menuBtn.addEventListener("click", function () { menu(!head.classList.contains("is-open")); });
    $$("#nav a").forEach(function (a) { a.addEventListener("click", function () { menu(false); }); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && head.classList.contains("is-open")) { menu(false); menuBtn.focus(); } });
    document.addEventListener("click", function (e) { if (head.classList.contains("is-open") && !head.contains(e.target)) menu(false); });
  }

  /* ---------- screen under the hero: three screens, the visitor can pause it or pick one ---------- */
  (function () {
    var box = $("#loop"); if (!box) return;
    var imgs = $$(".loop-img", box), tabs = $$(".loop-tab", box), pause = $("#loop-pause");
    var cur = 0, timer = null, paused = false, inView = false, held = false, loaded = false;
    function load() {
      if (loaded) return; loaded = true;
      imgs.forEach(function (im) {
        if (im.getAttribute("data-src")) { im.srcset = im.getAttribute("data-srcset"); im.src = im.getAttribute("data-src"); im.removeAttribute("data-src"); }
        im.hidden = false;
      });
    }
    function show(i) {
      load();
      cur = (i + imgs.length) % imgs.length;
      imgs.forEach(function (im, k) { im.classList.toggle("is-on", k === cur); im.setAttribute("aria-hidden", k === cur ? "false" : "true"); });
      tabs.forEach(function (t, k) { t.classList.toggle("is-on", k === cur); t.setAttribute("aria-pressed", k === cur ? "true" : "false"); });
    }
    function tick() { if (!paused && inView && !held && !document.hidden) show(cur + 1); }
    function setPaused(p) {
      paused = p;
      if (pause) { pause.setAttribute("aria-pressed", p ? "true" : "false"); $(".loop-pause-t", pause).textContent = p ? "Play" : "Pause"; }
    }
    tabs.forEach(function (t, k) { t.addEventListener("click", function () { show(k); setPaused(true); }); });
    imgs.forEach(function (im, k) { im.setAttribute("aria-hidden", k === 0 ? "false" : "true"); });
    if (reduce || !("IntersectionObserver" in window)) { return; }    // no automatic movement; the three buttons still work
    if (pause) { pause.hidden = false; pause.addEventListener("click", function () { setPaused(!paused); }); }
    // on a phone the screens wait for the visitor: nothing moves until they press Play or pick a screen
    if (window.matchMedia && window.matchMedia("(max-width: 700px)").matches) setPaused(true);
    box.addEventListener("mouseenter", function () { held = true; });
    box.addEventListener("mouseleave", function () { held = false; });
    box.addEventListener("focusin", function () { held = true; });
    box.addEventListener("focusout", function () { held = false; });
    new IntersectionObserver(function (en) { inView = en[0].isIntersecting; }, { threshold: 0.35 }).observe(box);
    var start = function () { load(); timer = window.setInterval(tick, 5200); };
    if (document.readyState === "complete") window.setTimeout(start, 1200); else window.addEventListener("load", function () { window.setTimeout(start, 1200); });
  })();

  /* ---------- before and after ---------- */
  (function () {
    var ba = $("#ba"); if (!ba) return;
    var btns = $$(".ba-btn", ba);
    btns.forEach(function (b) {
      b.addEventListener("click", function () {
        var s = b.getAttribute("data-ba");
        ba.setAttribute("data-state", s);
        btns.forEach(function (x) { var on = x === b; x.classList.toggle("is-on", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
      });
    });
  })();

  /* ---------- the tour: role tabs, and steps inside each role ---------- */
  (function () {
    var tour = $("#tour"); if (!tour) return;
    var tabs = $$(".role-tab", tour), panels = $$(".tour-panel", tour);
    function pick(i, focus) {
      tabs.forEach(function (t, k) {
        var on = k === i;
        t.classList.toggle("is-on", on); t.setAttribute("aria-selected", on ? "true" : "false"); t.tabIndex = on ? 0 : -1;
        panels[k].classList.toggle("is-on", on);
      });
      if (focus) tabs[i].focus();
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { pick(i); });
      t.addEventListener("keydown", function (e) {
        var n = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
        if (n === null) return;
        e.preventDefault(); pick((n + tabs.length) % tabs.length, true);
      });
    });

    panels.forEach(function (panel) {
      var steps = $$(".step", panel), img = $(".tour-img", panel), list = $(".steps", panel);
      var capH = $(".tour-cap-h", panel), capC = $(".tour-cap-c", panel), count = $(".tour-count", panel), zoom = $(".tour-zoom", panel);
      var cur = 0, token = 0;
      function show(i, user) {
        cur = (i + steps.length) % steps.length;
        var s = steps[cur];
        steps.forEach(function (x, k) { x.classList.toggle("is-on", k === cur); if (k === cur) x.setAttribute("aria-current", "step"); else x.removeAttribute("aria-current"); });
        capH.textContent = $(".step-h", s).textContent;
        capC.textContent = $(".step-c", s).textContent;
        count.textContent = (cur + 1) + " / " + steps.length;
        var base = "assets/screens/" + s.getAttribute("data-shot");
        var src = base + "-800.webp", set = base + "-800.webp 800w, " + base + "-1600.webp 1600w";
        if (zoom) { zoom.href = base + "-1600.webp"; zoom.setAttribute("aria-label", "Enlarge this screen: " + $(".step-h", s).textContent); }
        if (img.getAttribute("src") !== src) {
          var mine = ++token, pre = new Image();
          img.classList.add("is-swapping");
          var done = function () { if (mine !== token) return; img.srcset = set; img.src = src; img.alt = s.getAttribute("data-alt") || ""; img.classList.remove("is-swapping"); };
          pre.onload = done; pre.onerror = done;
          pre.sizes = img.sizes; pre.srcset = set; pre.src = src;
        }
        // on phones the steps are a sideways strip: keep the chosen one in view without moving the page
        if (user && list && list.scrollWidth > list.clientWidth + 4) {
          var li = s.parentNode, left = li.offsetLeft - list.offsetLeft - 12;
          if (list.scrollTo) list.scrollTo({ left: left, behavior: reduce ? "auto" : "smooth" }); else list.scrollLeft = left;
        }
      }
      steps.forEach(function (s, k) { s.addEventListener("click", function () { show(k, true); }); });
      $(".tour-prev", panel).addEventListener("click", function () { show(cur - 1, true); });
      $(".tour-next", panel).addEventListener("click", function () { show(cur + 1, true); });
      show(0, false);
    });
  })();

  /* ---------- calculator: the visitor's own three numbers, worked out here and nowhere else ---------- */
  (function () {
    var f = $("#calc"); if (!f) return;
    var p = $("#c-people"), h = $("#c-hours"), r = $("#c-rate");
    var res = $("#calc-res"), empty = $("#calc-empty"), oh = $("#calc-hrs"), ou = $("#calc-usd");
    var n = function (el) { var v = parseFloat(el.value); return isFinite(v) && v > 0 ? v : 0; };
    var fmt = function (v) { return Math.round(v).toLocaleString("en-US"); };
    function run() {
      var people = n(p), hours = n(h), rate = n(r);
      if (!(people && hours && rate)) { res.hidden = true; empty.hidden = false; return; }
      var hrs = people * hours * 50;
      oh.textContent = fmt(hrs);
      ou.textContent = "$" + fmt(hrs * rate);
      res.hidden = false; empty.hidden = true;
    }
    [p, h, r].forEach(function (el) { el.addEventListener("input", run); });
  })();

  /* ---------- sticky call to action: after the hero, and out of the way at the contact section ---------- */
  (function () {
    var bar = $("#sticky-cta"), hero = $(".hero"), end = $("#contact");
    if (!bar || !hero || !("IntersectionObserver" in window)) return;
    bar.hidden = false;
    var pastHero = false, atEnd = false;
    var set = function () { var on = pastHero && !atEnd; bar.classList.toggle("is-on", on); bar.setAttribute("aria-hidden", on ? "false" : "true"); $$("a", bar).forEach(function (a) { a.tabIndex = on ? 0 : -1; }); };
    new IntersectionObserver(function (en) { pastHero = !en[0].isIntersecting; set(); }, { threshold: 0 }).observe(hero);
    if (end) new IntersectionObserver(function (en) { atEnd = en[0].isIntersecting; set(); }, { threshold: 0.12 }).observe(end);
    set();
  })();

  /* ---------- reveal on scroll (the stylesheet limits it to wide screens and to visitors who allow motion) ---------- */
  (function () {
    var els = $$(".reveal");
    if (!("IntersectionObserver" in window)) { els.forEach(function (e) { e.classList.add("in"); }); return; }
    var io = new IntersectionObserver(function (en) {
      en.forEach(function (x) { if (x.isIntersecting) { x.target.classList.add("in"); io.unobserve(x.target); } });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    els.forEach(function (e) { io.observe(e); });
  })();

  var y = $("#year"); if (y) y.textContent = String(new Date().getFullYear());
})();
