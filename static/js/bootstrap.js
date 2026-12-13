// Watchlivo synchronous early bootstrap (ES2020 polyfills + zero-iframe GA4 native beacon).
// Externalized from index.html so script-src CSP runs strictly without 'unsafe-inline'.
(function () {
  if (!Element.prototype.replaceChildren) {
    Element.prototype.replaceChildren = function () {
      while (this.firstChild) this.removeChild(this.firstChild);
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        if (n === null || n === undefined || n === false) continue;
        this.appendChild(typeof n === 'string' || typeof n === 'number' ? document.createTextNode(String(n)) : n);
      }
    };
  }
  if (!Element.prototype.append) {
    Element.prototype.append = function () {
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        if (n === null || n === undefined || n === false) continue;
        this.appendChild(typeof n === 'string' || typeof n === 'number' ? document.createTextNode(String(n)) : n);
      }
    };
  }
  if (!String.prototype.replaceAll) {
    String.prototype.replaceAll = function (s, r) {
      return s instanceof RegExp ? this.replace(s, r) : this.split(s).join(r);
    };
  }
  if (!Array.prototype.at) {
    Array.prototype.at = function (n) {
      n = Math.trunc(n) || 0;
      if (n < 0) n += this.length;
      return (n < 0 || n >= this.length) ? undefined : this[n];
    };
  }
  if (!Array.prototype.flat) {
    Array.prototype.flat = function (d) {
      var depth = d === undefined ? 1 : Number(d);
      var res = [];
      (function fl(arr, dp) {
        for (var i = 0; i < arr.length; i++) {
          if (Array.isArray(arr[i]) && dp > 0) fl(arr[i], dp - 1);
          else res.push(arr[i]);
        }
      })(this, depth);
      return res;
    };
  }
  if (!Array.prototype.flatMap) {
    Array.prototype.flatMap = function (fn, thisArg) {
      return this.map(fn, thisArg).flat(1);
    };
  }
  if (!Object.fromEntries) {
    Object.fromEntries = function (iter) {
      var obj = {};
      if (!iter) return obj;
      var arr = Array.from ? Array.from(iter) : [];
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].length >= 2) obj[arr[i][0]] = arr[i][1];
      }
      return obj;
    };
  }
  if (!Object.hasOwn) {
    Object.hasOwn = function (o, p) {
      return Object.prototype.hasOwnProperty.call(o, p);
    };
  }
})();

(function () {
  var origAppend = Element.prototype.appendChild;
  Element.prototype.appendChild = function (node) {
    try {
      if (node && node.tagName === 'IFRAME' && /sw_iframe|service_worker|googletagmanager/i.test(String(node.src || ''))) {
        return node;
      }
    } catch (_) {}
    return origAppend.call(this, node);
  };
  window.__WL_GA_ID = 'G-HQXSREQV3R';
  window.__wlGaLoadedId = 'G-HQXSREQV3R';
  window.dataLayer = window.dataLayer || [];
  var cidKey = 'wl_ga_cid_v1';
  var cid = '';
  try { cid = localStorage.getItem(cidKey) || ''; } catch (_) {}
  if (!cid) {
    cid = Math.floor(100000000 + Math.random() * 900000000) + '.' + Math.floor(Date.now() / 1000);
    try { localStorage.setItem(cidKey, cid); } catch (_) {}
  }
  var sid = String(Math.floor(Date.now() / 1000));
  var gaDisabled = false;
  function sendGaHit(tid, evName, params) {
    try {
      if (gaDisabled || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
      var p = params || {};
      var qs = new URLSearchParams({
        v: '2',
        tid: tid,
        cid: cid,
        sid: sid,
        sct: '1',
        seg: '1',
        _s: '1',
        _p: String(Date.now()),
        ul: (navigator.language || 'tr-tr').toLowerCase(),
        sr: (window.screen ? window.screen.width + 'x' + window.screen.height : '1920x1080'),
        dl: location.origin + location.pathname + (location.hash ? location.hash.split('?')[0] : ''),
        dt: p.page_title || document.title || 'Watchlivo',
        en: evName || 'page_view',
        _et: '15000',
        _ee: '1'
      }).toString();
      fetch('/api/rave/ga-collect/g/collect?' + qs, { method: 'POST', keepalive: true })
        .then(function (r) {
          if (r && (r.status === 404 || r.status === 410 || r.status === 501)) {
            gaDisabled = true;
          }
        })
        .catch(function () {});
    } catch (_) {}
  }
  function gtag(cmd, target, params) {
    window.dataLayer.push(arguments);
    if (cmd === 'config' && target) {
      if (!params || params.send_page_view !== false) {
        sendGaHit(target, 'page_view', params);
      }
    } else if (cmd === 'event' && target) {
      sendGaHit(window.__wlGaLoadedId || 'G-HQXSREQV3R', target, params);
    }
  }
  window.gtag = gtag;
  window.__initWatchlivoGA4 = function (gaId) {
    if (!gaId || !/^G-[A-Z0-9]{4,20}$/i.test(gaId)) return;
    window.__wlGaLoadedId = gaId;
    try { localStorage.setItem('wl_ga_id', gaId); } catch (_) {}
    sendGaHit(gaId, 'page_view', { page_title: document.title });
  };

  var _telSent = 0;
  function reportTelemetry(type, data) {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      var payload = Object.assign({ type: String(type || '') }, data || {});
      var json = JSON.stringify(payload);
      if (json.length > 2000) return;
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        if (navigator.sendBeacon('/api/telemetry', new Blob([json], { type: 'application/json' }))) return;
      }
      fetch('/api/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: json,
        keepalive: true,
      }).catch(function () {});
    } catch (_) {}
  }
  window.__wlReportTelemetry = reportTelemetry;

  var _lcpMs = 0;
  var _clsVal = 0;
  var _vitalsFlushed = false;
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        var last = entries[entries.length - 1];
        if (last && last.startTime) _lcpMs = Math.round(last.startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    } catch (_) {}
    try {
      new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].hadRecentInput) _clsVal += entries[i].value || 0;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch (_) {}
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && !_vitalsFlushed && (_lcpMs > 0 || _clsVal > 0)) {
      _vitalsFlushed = true;
      reportTelemetry('web_vitals', { lcp: _lcpMs, cls: Number(_clsVal.toFixed(4)) });
    }
  });
  window.addEventListener('error', function (ev) {
    if (_telSent >= 3) return;
    _telSent += 1;
    reportTelemetry('js_error', {
      msg: String(ev && ev.message || 'error').slice(0, 140),
      src: String(ev && ev.filename || '').slice(0, 140),
    });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    if (_telSent >= 3) return;
    _telSent += 1;
    var r = ev && ev.reason;
    reportTelemetry('js_error', {
      msg: String((r && r.message) || r || 'unhandledrejection').slice(0, 140),
      src: 'promise',
    });
  });
})();

(function () {
  function initSiteSplash() {
    var el = document.getElementById('wl-site-splash');
    if (!el) return;
    var hash = String(location.hash || '');
    var navType = '';
    try {
      var navEntries = performance.getEntriesByType && performance.getEntriesByType('navigation');
      navType = (navEntries && navEntries[0] && navEntries[0].type) || '';
    } catch (_) {}
    if (hash.indexOf('#/mesh/') === 0 || navType === 'back_forward') {
      if (el.parentNode) el.parentNode.removeChild(el);
      return;
    }

    var reduced = false;
    try {
      reduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {}

    el.removeAttribute('hidden');
    var startedAt = Date.now();
    var done = false;
    var maxTimer = 0;
    var fallbackProbeTimer = 0;
    var fallbackHoldTimer = 0;

    function dismiss() {
      if (done) return;
      done = true;
      if (maxTimer) clearTimeout(maxTimer);
      if (fallbackProbeTimer) clearTimeout(fallbackProbeTimer);
      if (fallbackHoldTimer) clearTimeout(fallbackHoldTimer);
      document.removeEventListener('keydown', onKey);
      el.classList.add('is-leaving');
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 500);
    }
    function onUserSkip() {
      if (Date.now() - startedAt < 350) return;
      dismiss();
    }
    function onKey(ev) {
      if (ev && ev.key === 'Escape') onUserSkip();
    }
    function startFallbackSheen(holdMs) {
      if (done || el.classList.contains('is-video-playing')) return;
      el.classList.add('is-fallback');
      fallbackHoldTimer = setTimeout(dismiss, holdMs || 2500);
    }

    el.addEventListener('click', onUserSkip);
    document.addEventListener('keydown', onKey);
    maxTimer = setTimeout(dismiss, 4800);

    if (reduced) {
      startFallbackSheen(1600);
      return;
    }

    var vid = el.querySelector('video');
    if (!vid) {
      startFallbackSheen(2500);
      return;
    }
    vid.muted = true;
    vid.defaultMuted = true;
    vid.playsInline = true;
    vid.setAttribute('playsinline', '');
    vid.setAttribute('webkit-playsinline', '');

    function markVideoPlaying() {
      if (done || el.classList.contains('is-video-playing')) return;
      if (fallbackProbeTimer) clearTimeout(fallbackProbeTimer);
      el.classList.remove('is-fallback');
      el.classList.add('is-video-playing');
    }

    vid.addEventListener('playing', function () {
      if (vid.readyState >= 2) markVideoPlaying();
    }, { once: true });
    vid.addEventListener('timeupdate', function onTimeUpdate() {
      if (vid.currentTime > 0.03) {
        vid.removeEventListener('timeupdate', onTimeUpdate);
        markVideoPlaying();
      }
    });

    vid.addEventListener('ended', function () {
      setTimeout(dismiss, 350);
    }, { once: true });

    fallbackProbeTimer = setTimeout(function () {
      startFallbackSheen(2500);
    }, 750);

    try {
      var p = vid.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          startFallbackSheen(2500);
        });
      }
    } catch (_) {
      startFallbackSheen(2500);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSiteSplash, { once: true });
  } else {
    initSiteSplash();
  }
})();
