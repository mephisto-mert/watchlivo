using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;

namespace WatchlivoDesktop;

public partial class MainWindow : Window
{
    private const string UiHost = "app.watchlivo.local";
    private const string PlayerHost = "player.watchlivo.local";
    private const string UiOrigin = "https://" + UiHost + "/";
    private const string PlayerOrigin = "https://" + PlayerHost + "/";
    private const string WatchlivoOrigin = "https://watchlivo.online";

    private CoreWebView2Environment? _env;
    private bool _stageVisible;
    private bool _chatVisible;
    private bool _theaterMode;
    private bool _urlBarExpanded;
    private bool _modalOverlayActive;
    private bool _preciseSync = true;
    private double _mediaVolume = 1.0;
    private string _activePlatform = "netflix";
    private string _activeFilter = "none";
    private bool _activeCrop;
    private string _lastAutoRoomUrl = "";
    private string _activeTheme = "obsidian";
    private string _wlAuthToken = "";
    private string _wlUserName = "İzleyici";
    private string _wlUserUid = "";
    private string _wlEdgeToken = "";
    private DateTime _wlTokenFetchedUtc = DateTime.MinValue;
    private readonly SemaphoreSlim _edgeTokenLock = new(1, 1);
    private readonly SemaphoreSlim _tenorKeyLock = new(1, 1);
    private readonly CancellationTokenSource _pipeCts = new();
    private string _lastPrefsJson = "";
    private bool _uiReady;
    private string _pendingDeepLinkRoom = "";
    private DevConsoleWindow? _devConsoleWindow;

    // Single-file GUID local media isolation (never exposes parent folder!)
    private string? _localMediaGuid;
    private string? _localMediaFilePath;
    private string _activeExternalStreamUrl = "";
    private static readonly HashSet<string> AllowedLocalMediaExts = new(StringComparer.OrdinalIgnoreCase)
        { ".mp4", ".mkv", ".webm", ".mov", ".m4v", ".mp3", ".wav", ".ogg", ".m3u8" };

    // Active Real-Time Room Sync state
    private string _roomId = "";
    private string _roomTitle = "";
    private string _roomClientId = "";
    private string _roomClientToken = "";
    private string _roomSyncToken = "";
    private string _lastSyncedRoomMediaUrl = "";
    private readonly HashSet<string> _seenReactionIds = new(StringComparer.Ordinal);
    private readonly Queue<string> _seenReactionOrder = new();
    private bool _roomIsHost;
    private bool _roomIsCoHost;
    private string _roomPlayMode = "leader";
    private string _roomVoipMode = "all";
    private string _roomHostId = "";
    private JsonElement? _lastRoomSnapshot;
    private string _lastPlatformBrowseUrl = "";
    private int _roomRev;
    private int _roomEpoch;
    private bool _lobbyPendingNotified;
    private int _lastParticipantCount = -1;
    private string _lastReportedTitle = "";
    private string _lastReportedPoster = "";
    private bool _isSyncingRoom;
    private bool _isApplyingDrift;
    private bool _isPollingVideo;
    private bool _isCheckingUpdates;
    private DateTime _lastCookiePushUtc = DateTime.MinValue;
    private DateTime _lastRemoteApplyUtc = DateTime.MinValue;
    private DateTime _lastHeartbeatUtc = DateTime.MinValue;
    private DateTime _lastHardSeekUtc = DateTime.MinValue;
    private DateTime _lastLockToastUtc = DateTime.MinValue;
    private double _clockOffsetSec;
    private double _bestClockRttSec = double.PositiveInfinity;
    private int _clockSamples;

    // Catalog Studio playback state
    private CatalogResolution? _activeCatalogRes;
    private string _activeCatalogUrl = "";
    private int _catalogLoadSeq;
    private DateTime _skipCatalogInterceptUntilUtc = DateTime.MinValue;
    private bool _isJoinWatchLaunch;

    // Live Camera Relay state
    private bool _camActive;
    private bool _chatMicActive;
    private int _camRelaySeq;
    private double _camRelaySinceTs;
    private bool _hasRemoteCamPeers;
    private bool _isPollingCamRelay;
    private volatile bool _isPostingCamFrame;
    private string _selfCamDataUri = "";
    private readonly Dictionary<string, string> _activeCamPeers = new(StringComparer.Ordinal);

    private WindowState _prevWindowState = WindowState.Normal;
    private ResizeMode _prevResizeMode = ResizeMode.CanResize;
    private System.Windows.Shell.WindowChrome? _prevWindowChrome;
    private int _prevWinStyle;
    private RECT _prevWinRect;
    private bool _hasSavedFullscreenRestore;
    private bool _prevChatVisibleBeforeTheater = true;
    private string _tenorApiKey = "";
    private DateTime _tenorKeyFetchedUtc = DateTime.MinValue;

    private readonly DispatcherTimer _videoPollTimer;
    private readonly DispatcherTimer _roomSyncTimer;
    private readonly DispatcherTimer _camPollTimer;
    private readonly DispatcherTimer _remoteUpdateTimer;
    private FileSystemWatcher? _uiWatcher;
    private DateTime _lastWatcherReloadUtc = DateTime.MinValue;
    private DateTime _lastVideoPollErrLogUtc = DateTime.MinValue;
    private DateTime _lastCamPollErrLogUtc = DateTime.MinValue;

    private static readonly HttpClient _cdnHttp = new(new SocketsHttpHandler
    {
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        AutomaticDecompression = DecompressionMethods.All,
        MaxConnectionsPerServer = 24
    })
    { Timeout = TimeSpan.FromSeconds(10) };

    private static readonly HttpClient _subHttp = new(new SocketsHttpHandler
    {
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        AutomaticDecompression = DecompressionMethods.All,
        MaxConnectionsPerServer = 12
    })
    { Timeout = TimeSpan.FromSeconds(28) };

    private static readonly HttpClient _apiHttp = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        AutomaticDecompression = DecompressionMethods.All,
        MaxConnectionsPerServer = 16
    })
    { Timeout = TimeSpan.FromSeconds(10) };

    private static readonly HttpClient _safeFetchHttp = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(3),
        AutomaticDecompression = DecompressionMethods.All
    })
    { Timeout = TimeSpan.FromSeconds(10) };

    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr handle, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
    [DllImport("user32.dll", EntryPoint = "GetWindowLong")] private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLong")] private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    private const int WM_NCLBUTTONDOWN = 0xA1;
    private const int HT_CAPTION = 0x2;
    private const int WM_GETMINMAXINFO = 0x0024;
    private const uint MONITOR_DEFAULTTONEAREST = 0x00000002;
    private const int GWL_STYLE = -16;
    private const int WS_CAPTION = 0x00C00000;
    private const int WS_THICKFRAME = 0x00040000;
    private const int WS_MAXIMIZE = 0x01000000;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private const uint SWP_SHOWWINDOW = 0x0040;
    private const uint SWP_NOOWNERZORDER = 0x0200;

    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] private struct MINMAXINFO { public POINT ptReserved, ptMaxSize, ptMaxPosition, ptMinTrackSize, ptMaxTrackSize; }
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }

    private record PlatformSpec(string Name, string LoginUrl, string HomeUrl, string[] Domains, string[] AuthCookies, bool Drm, string Note);

    private static readonly Dictionary<string, PlatformSpec> PlatformSpecs = new(StringComparer.OrdinalIgnoreCase)
    {
        ["netflix"]     = new("Netflix", "https://www.netflix.com/login", "https://www.netflix.com/browse", ["netflix.com"], ["NetflixId", "SecureNetflixId"], true, "PlayReady + Widevine DRM · Uygulama içi giriş"),
        ["disney"]      = new("Disney+", "https://www.disneyplus.com/login", "https://www.disneyplus.com/home", ["disneyplus.com", "bamgrid.com"], ["blueId", "dss-auth", "access_token", "refresh_token"], true, "PlayReady + Widevine DRM"),
        ["prime"]       = new("Prime Video", "https://www.primevideo.com/", "https://www.primevideo.com/", ["primevideo.com", "amazon.com", "amazon.com.tr", "amazon.co.uk", "amazon.de", "amazon.fr", "amazon.es"], ["at-main", "at-acbtr", "at-acbuk", "at-acbde", "sess-at-main", "x-main"], true, "PlayReady + Widevine DRM"),
        ["max"]         = new("Max", "https://play.max.com/", "https://play.max.com/", ["max.com", "hbomax.com"], ["wbd_session", "auth_token", "access_token"], true, "PlayReady + Widevine DRM"),
        ["hbo"]         = new("HBO", "https://play.max.com/", "https://play.max.com/", ["max.com", "hbomax.com"], ["wbd_session", "auth_token", "access_token"], true, "PlayReady + Widevine DRM"),
        ["crunchyroll"] = new("Crunchyroll", "https://sso.crunchyroll.com/login", "https://www.crunchyroll.com/", ["crunchyroll.com"], ["etp_rt", "c_userid"], true, "Anime · Widevine DRM"),
        ["youtube"]     = new("YouTube", "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F", "https://www.youtube.com/", ["youtube.com", "google.com"], ["SAPISID", "SID", "LOGIN_INFO"], false, "4K video & canlı yayın"),
        ["twitch"]      = new("Twitch", "https://www.twitch.tv/login", "https://www.twitch.tv/", ["twitch.tv"], ["auth-token", "twilight-user", "login"], false, "Canlı yayın & sohbet"),
        ["drive"]       = new("Google Drive", "https://accounts.google.com/ServiceLogin?service=wise&continue=https%3A%2F%2Fdrive.google.com%2F", "https://drive.google.com/", ["drive.google.com", "google.com"], ["SAPISID", "SID", "HSID"], false, "Kendi video arşivin"),
        ["gphotos"]     = new("Google Photos", "https://accounts.google.com/ServiceLogin?service=lh2&continue=https%3A%2F%2Fphotos.google.com%2F", "https://photos.google.com/", ["photos.google.com", "google.com"], ["SAPISID", "SID", "HSID"], false, "Albüm videoların"),
        ["pluto"]       = new("Pluto TV", "https://pluto.tv/live-tv", "https://pluto.tv/live-tv", ["pluto.tv"], ["pluto_session", "auth_token"], false, "Ücretsiz canlı TV & filmler"),
        ["tubi"]        = new("Tubi", "https://tubitv.com/login", "https://tubitv.com/home", ["tubitv.com"], ["at", "user_id", "tubi_user"], false, "Ücretsiz yasal filmler"),
        ["karaoke"]     = new("Karaoke", "https://www.youtube.com/results?search_query=karaoke+lyrics", "https://www.youtube.com/results?search_query=karaoke+lyrics", ["youtube.com", "google.com"], ["SAPISID", "SID", "LOGIN_INFO"], false, "Sözlü şarkı odaları"),
        ["soundcloud"]  = new("SoundCloud", "https://soundcloud.com/signin", "https://soundcloud.com/", ["soundcloud.com"], ["oauth_token"], false, "Müzik & DJ setleri"),
        ["vimeo"]       = new("Vimeo", "https://vimeo.com/log_in", "https://vimeo.com/watch", ["vimeo.com"], ["vimeo", "is_logged_in"], false, "4K bağımsız sinema"),
        ["vk"]          = new("VK Video", "https://vk.com/video", "https://vk.com/video", ["vk.com", "vkvideo.ru"], ["remixsid", "remixnsid"], false, "Hesap girişi & videolar"),
        ["rutube"]      = new("Rutube", "https://rutube.ru/", "https://rutube.ru/", ["rutube.ru"], ["rtb_auth", "user_id"], false, "Videolar & canlı yayın"),
        ["x"]           = new("X (Twitter)", "https://x.com/i/flow/login", "https://x.com/home", ["x.com", "twitter.com"], ["auth_token", "twid"], false, "Videolar & canlı yayın"),
        ["web"]         = new("Web Tarayıcı", "https://www.google.com/", "https://www.google.com/", [], [], false, "Yasal web siteleri"),
        ["local"]       = new("Yerel / M3U", PlayerOrigin + "local_player.html", PlayerOrigin + "local_player.html", [], [], false, "Yerel medya & M3U oynatıcı"),
        ["watchlivo"]   = new("Watchlivo Sinema", PlayerOrigin + "local_player.html", PlayerOrigin + "local_player.html", ["watchlivo.online"], [], false, "Watchlivo Sinema & Dizi Yayını"),
    };

    // Persistent CSS-sheet + MutationObserver hook so Cinema filters & 21:9 crop survive SPA <video> swaps!
    private const string PlatformHookScript = """
(() => {
  if (window.__wlHookReady) return;
  window.__wlHookReady = true;
  const __isLocalPlayer = location.hostname === 'player.watchlivo.local';
  window.__wlFilter = 'none';
  window.__wlCrop = false;
  window.__wlViewerLocked = false;
  window.__wlCamMap = window.__wlCamMap || {};

  // Live draggable floating camera PiP bubbles (works across external platforms & local_player.html)
  function ensureCamHost() {
    const mount = document.fullscreenElement || document.body || document.documentElement;
    let host = document.getElementById('__wl-cam-layer');
    if (!host) {
      host = document.createElement('div');
      host.id = '__wl-cam-layer';
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;overflow:hidden;';
    }
    if (mount && host.parentNode !== mount) mount.appendChild(host);
    return host;
  }
  function makeCamDraggable(card) {
    let dragging = false, sx = 0, sy = 0, sl = 0, st = 0;
    card.addEventListener('mousedown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.__wl-cam-x')) return;
      dragging = true;
      const r = card.getBoundingClientRect();
      card.style.right = 'auto'; card.style.bottom = 'auto';
      card.style.left = r.left + 'px'; card.style.top = r.top + 'px';
      sx = e.clientX; sy = e.clientY; sl = r.left; st = r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const maxX = Math.max(8, window.innerWidth - card.offsetWidth - 8);
      const maxY = Math.max(8, window.innerHeight - card.offsetHeight - 8);
      card.style.left = Math.max(8, Math.min(maxX, sl + (e.clientX - sx))) + 'px';
      card.style.top = Math.max(8, Math.min(maxY, st + (e.clientY - sy))) + 'px';
    });
    window.addEventListener('mouseup', () => { dragging = false; });
  }
  window.__wlUpdateCamBubble = (peerId, name, dataUri, isSelf) => {
    try {
      const host = ensureCamHost();
      const id = String(peerId || '__self__');
      let card = window.__wlCamMap[id];
      if (!card) {
        card = document.createElement('div');
        const idx = Object.keys(window.__wlCamMap).length;
        const leftPx = isSelf ? 16 : Math.min(window.innerWidth - 132, 16 + idx * 124);
        card.style.cssText = `position:fixed;left:${leftPx}px;top:64px;width:112px;height:148px;border-radius:14px;overflow:hidden;background:#0b0e17;border:1.5px solid ${isSelf ? '#00f5d4' : 'rgba(255,255,255,0.22)'};box-shadow:0 12px 30px rgba(0,0,0,0.72);pointer-events:auto;cursor:grab;user-select:none;`;
        const img = document.createElement('img');
        img.className = '__wl-cam-img';
        img.style.cssText = `width:100%;height:100%;object-fit:cover;display:block;${isSelf ? 'transform:scaleX(-1);' : ''}`;
        card.appendChild(img);
        const lbl = document.createElement('div');
        lbl.className = '__wl-cam-lbl';
        lbl.style.cssText = 'position:absolute;left:6px;bottom:6px;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border-radius:99px;background:rgba(5,7,12,0.8);color:#fff;font:700 10.5px/1.25 system-ui,sans-serif;';
        card.appendChild(lbl);
        if (isSelf) {
          const swb = document.createElement('button');
          swb.type = 'button';
          swb.className = '__wl-cam-x __wl-cam-sw';
          swb.textContent = '↻';
          swb.title = 'Kamerayı Değiştir';
          swb.style.cssText = 'position:absolute;left:5px;top:5px;width:22px;height:22px;border-radius:50%;border:0;background:rgba(0,0,0,0.7);color:#fff;font-size:12px;font-weight:800;cursor:pointer;';
          swb.addEventListener('click', (ev) => {
            ev.stopPropagation();
            try { window.chrome?.webview?.postMessage({ cmd: 'platform_cam_switch' }); } catch (_) {}
          });
          card.appendChild(swb);
          const xb = document.createElement('button');
          xb.type = 'button';
          xb.className = '__wl-cam-x';
          xb.textContent = '✕';
          xb.title = 'Kamerayı Kapat';
          xb.style.cssText = 'position:absolute;right:5px;top:5px;width:22px;height:22px;border-radius:50%;border:0;background:rgba(0,0,0,0.7);color:#fff;font-size:11px;font-weight:800;cursor:pointer;';
          xb.addEventListener('click', (ev) => {
            ev.stopPropagation();
            try { window.chrome?.webview?.postMessage({ cmd: 'platform_cam_close' }); } catch (_) {}
          });
          card.appendChild(xb);
        }
        makeCamDraggable(card);
        host.appendChild(card);
        window.__wlCamMap[id] = card;
      }
      const img = card.querySelector('.__wl-cam-img');
      if (img && dataUri) img.src = dataUri;
      const lbl = card.querySelector('.__wl-cam-lbl');
      if (lbl) lbl.textContent = String(name || (isSelf ? 'Sen' : 'Katılımcı'));
    } catch (_) {}
  };
  window.__wlRemoveCamBubble = (peerId) => {
    const id = String(peerId || '');
    const card = window.__wlCamMap[id];
    if (card) {
      try { card.remove(); } catch (_) {}
      delete window.__wlCamMap[id];
    }
  };
  window.__wlSyncCamPeers = (activeIds) => {
    try {
      const keep = new Set(Array.isArray(activeIds) ? activeIds.map(String) : []);
      Object.keys(window.__wlCamMap).forEach(k => {
        if (k !== '__self__' && !keep.has(k)) window.__wlRemoveCamBubble(k);
      });
    } catch (_) {}
  };
  try {
    window.chrome?.webview?.addEventListener('message', (ev) => {
      try {
        const m = ev?.data;
        if (m && m.type === 'cam_self_preview' && m.dataUri) {
          window.__wlUpdateCamBubble && window.__wlUpdateCamBubble('__self__', m.name || 'Sen', m.dataUri, true);
        }
      } catch (_) {}
    });
  } catch (_) {}
  document.addEventListener('fullscreenchange', () => {
    try {
      if (Object.keys(window.__wlCamMap).length) ensureCamHost();
    } catch (_) {}
  });

  window.__wlSetViewerLocked = (locked) => {
    window.__wlViewerLocked = Boolean(locked);
    try {
      let badge = document.getElementById('__wl-viewer-guard');
      if (__isLocalPlayer || !window.__wlViewerLocked) {
        if (badge) badge.remove();
        return;
      }
      if (!badge) {
        badge = document.createElement('div');
        badge.id = '__wl-viewer-guard';
        badge.style.cssText = 'position:fixed;inset:0;z-index:2147483640;background:transparent;';
        const notify = (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          try { window.chrome?.webview?.postMessage({ cmd: 'player_locked_attempt' }); } catch (_) {}
        };
        badge.addEventListener('click', notify, true);
        badge.addEventListener('dblclick', notify, true);
        (document.body || document.documentElement).appendChild(badge);
      }
    } catch (_) {}
  };

  if (__isLocalPlayer) return;
  const WL_FILTERS = {
    none: 'none',
    hdr: 'contrast(1.14) saturate(1.24) brightness(1.03)',
    anime: 'contrast(1.12) saturate(1.38) brightness(1.04)',
    night: 'sepia(0.18) brightness(0.86) contrast(0.96)',
    noir: 'grayscale(0.85) contrast(1.24) brightness(0.96)'
  };
  function ensureStyleTag() {
    let s = document.getElementById('__wl-cinema-style');
    const active = window.__wlFilter !== 'none' || window.__wlCrop;
    if (!active) { if (s) s.textContent = ''; return; }
    if (!s) {
      s = document.createElement('style');
      s.id = '__wl-cinema-style';
      (document.head || document.documentElement).appendChild(s);
    }
    const f = WL_FILTERS[window.__wlFilter] || 'none';
    const css = `video { filter: ${f} !important; ${window.__wlCrop ? 'object-fit: cover !important; transform: scale(1.18) !important;' : ''} transition: filter 0.25s ease, transform 0.25s ease !important; }`;
    if (s.textContent !== css) s.textContent = css;
  }
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      try { window.chrome?.webview?.postMessage({ cmd: 'platform_cmdk' }); } catch (_) {}
    } else if (e.key === 'F11') {
      e.preventDefault();
      try { window.chrome?.webview?.postMessage({ cmd: 'platform_theater' }); } catch (_) {}
    } else if (e.key === 'Escape' && !document.fullscreenElement) {
      try { window.chrome?.webview?.postMessage({ cmd: 'platform_escape' }); } catch (_) {}
    }
  }, true);

  function extractTitle() {
    const nf = document.querySelector('[data-uia="video-title"]');
    if (nf) {
      const parts = Array.from(nf.querySelectorAll('h4, span')).map(x => (x.textContent || '').trim()).filter(Boolean);
      const joined = [...new Set(parts)].join(' · ') || (nf.textContent || '').trim();
      if (joined) return joined;
    }
    const ytFlexy = document.querySelector('ytd-watch-flexy:not([hidden])');
    const yt = ytFlexy ? ytFlexy.querySelector('h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string') : null;
    if (yt && yt.textContent && yt.textContent.trim()) return yt.textContent.trim();
    const oth = document.querySelector('.title-field, .atvwebplayersdk-title-text, h1.heading');
    if (oth && oth.textContent && oth.textContent.trim()) return oth.textContent.trim();
    return document.title || '';
  }
  function isYouTubeAd() {
    return Boolean(document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting'));
  }
  function getNetflixPlayer() {
    try {
      if (!/(^|\.)netflix\.com$/i.test(location.hostname || '')) return null;
      if (!location.pathname.startsWith('/watch')) return null;
      const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      if (!vp) return null;
      const ids = vp.getAllPlayerSessionIds?.() || [];
      const watchId = ids.find(id => String(id).startsWith('watch-'));
      return watchId ? vp.getVideoPlayerBySessionId(watchId) : null;
    } catch (_) { return null; }
  }
  function collectMediaDeep(root, out) {
    try {
      root.querySelectorAll('video, audio').forEach(el => out.push(el));
      root.querySelectorAll('*').forEach(el => {
        if (el.shadowRoot) collectMediaDeep(el.shadowRoot, out);
      });
    } catch (_) {}
  }
  function scoreVideos(vids) {
    return vids.map(v => {
      const r = v.getBoundingClientRect();
      const area = Math.max(0, r.width) * Math.max(0, r.height);
      const vis = area > 4000 ? 1 : 0;
      const playing = !v.paused && v.readyState > 0 ? 1 : 0;
      const longDur = (!Number.isFinite(v.duration) || v.duration > 10) ? 1 : 0;
      return { v, vis, score: vis * 1000000 + playing * 500000 + longDur * 100000 + Math.min(99999, area) };
    }).sort((a, b) => b.score - a.score);
  }
  function findPrimaryVideo() {
    // Fast-path light DOM first (avoids O(DOM) querySelectorAll('*') every 900ms on YouTube/Netflix/Twitch)
    const lightVids = Array.from(document.querySelectorAll('video'));
    const lightScored = scoreVideos(lightVids);
    if (lightScored.length && lightScored[0].vis) return lightScored[0].v;
    const all = [];
    collectMediaDeep(document, all);
    const vids = all.filter(el => el.tagName === 'VIDEO');
    const scored = scoreVideos(vids);
    if (scored.length) return scored[0].v;
    const auds = all.filter(el => el.tagName === 'AUDIO');
    return auds.find(a => !a.paused && a.readyState > 0) || auds[0];
  }
  const __wlBoundMedia = new WeakSet();
  const __wlLastEvByKind = {};
  function bindMediaEvents(v) {
    if (!v || __wlBoundMedia.has(v)) return;
    __wlBoundMedia.add(v);
    ['play', 'pause', 'seeked'].forEach(evName => {
      v.addEventListener(evName, () => {
        if (isYouTubeAd() || v !== findPrimaryVideo() || window.__wlViewerLocked) return;
        const now = Date.now();
        if (now - (__wlLastEvByKind[evName] || 0) < 220) return;
        __wlLastEvByKind[evName] = now;
        try {
          const st = window.__wlGetVideoState();
          if (st && st.hasVideo) {
            window.chrome?.webview?.postMessage({ cmd: 'platform_video_event', event: evName, currentTime: st.currentTime, paused: st.paused, rate: st.playbackRate });
          }
        } catch (_) {}
      }, { passive: true });
    });
  }
  window.__wlFloatReaction = (emoji, sender) => {
    try {
      const mount = document.fullscreenElement || document.body || document.documentElement;
      let host = document.getElementById('__wl-react-layer');
      if (!host) {
        host = document.createElement('div');
        host.id = '__wl-react-layer';
        host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;';
        const st = document.createElement('style');
        st.textContent = '@keyframes __wlRxFloat{0%{opacity:0;transform:translate(0,0) scale(0.65)}14%{opacity:1;transform:translate(var(--dx1),-36px) scale(1.18)}82%{opacity:0.95;transform:translate(var(--dx2),-230px) scale(1.05)}100%{opacity:0;transform:translate(var(--dx3),-310px) scale(0.92)}}';
        host.appendChild(st);
      }
      if (host.parentNode !== mount) mount.appendChild(host);
      const el = document.createElement('div');
      const rightPct = 6 + Math.random() * 18;
      const dx1 = (Math.random() * 34 - 17).toFixed(1) + 'px';
      const dx2 = (Math.random() * 68 - 34).toFixed(1) + 'px';
      const dx3 = (Math.random() * 88 - 44).toFixed(1) + 'px';
      el.style.cssText = `position:absolute;bottom:78px;right:${rightPct.toFixed(1)}%;display:flex;flex-direction:column;align-items:center;gap:2px;--dx1:${dx1};--dx2:${dx2};--dx3:${dx3};animation:__wlRxFloat 2.15s cubic-bezier(0.22,1,0.36,1) forwards;filter:drop-shadow(0 6px 14px rgba(0,0,0,0.6));`;
      const emSpan = document.createElement('span');
      emSpan.textContent = String(emoji || '🔥');
      emSpan.style.fontSize = '38px';
      emSpan.style.lineHeight = '1';
      el.appendChild(emSpan);
      if (sender) {
        const lbl = document.createElement('span');
        lbl.textContent = String(sender).slice(0, 16);
        lbl.style.cssText = 'font:700 10.5px/1.2 system-ui,sans-serif;color:#fff;background:rgba(10,12,20,0.72);border:1px solid rgba(0,245,212,0.38);padding:2px 7px;border-radius:99px;';
        el.appendChild(lbl);
      }
      host.appendChild(el);
      setTimeout(() => el.remove(), 2250);
    } catch (_) {}
  };
  function extractPoster() {
    try {
      const u = location.href || '';
      const ytm = u.match(/(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (ytm) return `https://i.ytimg.com/vi/${ytm[1]}/hqdefault.jpg`;
      const twm = u.match(/twitch\.tv\/([a-zA-Z0-9_]{2,32})\/?(?:\?|$)/);
      if (twm && !/^(directory|videos|login|settings|search)$/i.test(twm[1])) {
        return `https://static-cdn.jtvnw.net/previews-ttv/live_user_${twm[1].toLowerCase()}-440x248.jpg`;
      }
      const nfm = u.match(/netflix\.com\/watch\/(\d+)/);
      if (nfm && window.netflix?.falcorCache?.videos?.[nfm[1]]) {
        const vv = window.netflix.falcorCache.videos[nfm[1]];
        const art = vv?.storyArt?.value?.url || vv?.boxarts?.['_342x192']?.jpg?.value?.url || vv?.interestingMoment?.['_342x192']?.jpg?.value?.url || '';
        if (art) return art.replace(/^https?:\/\/occ-[^/]+\.nflxso\.net/i, 'https://occ.a.nflxso.net');
      }
      const og = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute('content') || '';
      if (/^https?:\/\//i.test(og)) return og.replace(/^https?:\/\/occ-[^/]+\.nflxso\.net/i, 'https://occ.a.nflxso.net');
      const v = findPrimaryVideo();
      if (v && v.poster && /^https?:\/\//i.test(v.poster)) return v.poster;
      if (/(^|\.)netflix\.com$/i.test(location.hostname || '')) {
        const im = Array.from(document.querySelectorAll('img[src*="nflxso.net"]')).find(x => x.naturalWidth >= 240 && !/avatar|profile/i.test(x.src));
        if (im) return im.src.replace(/^https?:\/\/occ-[^/]+\.nflxso\.net/i, 'https://occ.a.nflxso.net');
      }
    } catch (_) {}
    return '';
  }
  window.__wlGetVideoState = () => {
    const v = findPrimaryVideo();
    if (v) bindMediaEvents(v);
    const nf = getNetflixPlayer();
    const title = extractTitle();
    const poster = extractPoster();
    if (!v && !nf) return { hasVideo: false, title, poster, url: location.href };
    const isAd = isYouTubeAd();
    const cur = nf && typeof nf.getCurrentTime === 'function' ? Number(nf.getCurrentTime() || 0) / 1000 : Number(v?.currentTime || 0);
    const rawDur = nf && typeof nf.getDuration === 'function' ? Number(nf.getDuration() || 0) / 1000 : Number(v?.duration);
    const live = !nf && v && !Number.isFinite(rawDur);
    const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
    const paused = nf && typeof nf.isPaused === 'function' ? Boolean(nf.isPaused()) : Boolean(v?.paused);
    const muted = nf && typeof nf.isMuted === 'function' ? Boolean(nf.isMuted()) : Boolean(v?.muted);
    return {
      hasVideo: true,
      isAd,
      live,
      paused,
      currentTime: cur,
      duration: dur,
      playbackRate: Number(v?.playbackRate || 1),
      muted,
      title,
      poster,
      url: location.href
    };
  };
  window.__wlControlVideo = (action, value) => {
    const v = findPrimaryVideo();
    const nf = getNetflixPlayer();
    if (action === 'filter' && typeof value === 'string') {
      window.__wlFilter = WL_FILTERS[value] ? value : 'none';
      ensureStyleTag();
      return { ok: true, filter: window.__wlFilter, crop: window.__wlCrop };
    }
    if (action === 'crop') {
      window.__wlCrop = typeof value === 'boolean' ? value : !window.__wlCrop;
      ensureStyleTag();
      return { ok: true, filter: window.__wlFilter, crop: window.__wlCrop };
    }
    if (!v && !nf) return { ok: false };
    const isNetflix = /(^|\.)netflix\.com$/i.test(location.hostname || '');
    if (nf) {
      try {
        const durMs = typeof nf.getDuration === 'function' ? Number(nf.getDuration() || 0) : 0;
        const clampMs = (ms) => durMs > 1000 ? Math.max(0, Math.min(durMs - 500, Math.round(ms))) : Math.max(0, Math.round(ms));
        if (action === 'play') nf.play?.();
        else if (action === 'pause') nf.pause?.();
        else if (action === 'toggle') { if (nf.isPaused?.()) nf.play?.(); else nf.pause?.(); }
        else if (action === 'seek' && typeof value === 'number') nf.seek?.(clampMs(value * 1000));
        else if (action === 'skip' && typeof value === 'number') {
          const curMs = Number(nf.getCurrentTime?.() || ((v?.currentTime || 0) * 1000));
          nf.seek?.(clampMs(curMs + value * 1000));
        }
        else if (action === 'rate' && typeof value === 'number') {
          const r = Math.max(0.25, Math.min(4, value));
          if (typeof nf.setPlaybackRate === 'function') nf.setPlaybackRate(r);
          else if (v) v.playbackRate = r;
        }
        else if (action === 'mute') {
          const curMuted = Boolean(typeof nf.isMuted === 'function' ? nf.isMuted() : (v ? v.muted : false));
          if (typeof nf.setMuted === 'function') nf.setMuted(!curMuted);
          else if (v) v.muted = !curMuted;
        }
        else if (action === 'volume' && typeof value === 'number') {
          const vol = Math.max(0, Math.min(1, value));
          if (typeof nf.setVolume === 'function') nf.setVolume(vol);
          else if (v) v.volume = vol;
        }
      } catch (_) {}
      return { ok: true, filter: window.__wlFilter, crop: window.__wlCrop, ...window.__wlGetVideoState() };
    }
    if (isNetflix) {
      // Never mutate HTMLVideoElement.currentTime directly on Netflix (causes Cadmium D7375)!
      try {
        const target = document.querySelector('.watch-video') || document.body || document;
        if (action === 'skip' && typeof value === 'number') {
          const key = value >= 0 ? 'ArrowRight' : 'ArrowLeft';
          target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
        } else if (action === 'toggle' || action === 'play' || action === 'pause') {
          const wantPause = action === 'pause' || (action === 'toggle' && v && !v.paused);
          const wantPlay = action === 'play' || (action === 'toggle' && v && v.paused);
          if ((wantPause && v && !v.paused) || (wantPlay && v && v.paused)) {
            target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
          }
        } else if (action === 'mute' && v) {
          v.muted = !v.muted;
        } else if (action === 'rate' && typeof value === 'number' && v) {
          v.playbackRate = Math.max(0.25, Math.min(4, value));
        } else if (action === 'volume' && typeof value === 'number' && v) {
          v.volume = Math.max(0, Math.min(1, value));
        }
      } catch (_) {}
      return { ok: true, filter: window.__wlFilter, crop: window.__wlCrop, ...window.__wlGetVideoState() };
    }
    const maxD = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1e9;
    if (action === 'play') v.play().catch(()=>{});
    else if (action === 'pause') v.pause();
    else if (action === 'toggle') { if (v.paused) v.play().catch(()=>{}); else v.pause(); }
    else if (action === 'seek' && typeof value === 'number') v.currentTime = Math.max(0, Math.min(maxD, value));
    else if (action === 'skip' && typeof value === 'number') v.currentTime = Math.max(0, Math.min(maxD, (v.currentTime || 0) + value));
    else if (action === 'rate' && typeof value === 'number') v.playbackRate = Math.max(0.25, Math.min(4, value));
    else if (action === 'mute') v.muted = !v.muted;
    else if (action === 'volume' && typeof value === 'number') v.volume = Math.max(0, Math.min(1, value));
    return { ok: true, filter: window.__wlFilter, crop: window.__wlCrop, ...window.__wlGetVideoState() };
  };

  // Native catalog interception for Netflix / Disney+ / Prime Video / Max / Crunchyroll
  const h = (location.hostname || '').toLowerCase();
  if (/(^|\.)netflix\.com$/i.test(h)) {
    const extractNfMeta = (id, el) => {
      let t = '', mt = '', s = 0, e = 0, y = '', p = '';
      try {
        const vids = window.netflix?.falcorCache?.videos;
        const fc = vids?.[id];
        if (fc) {
          const ancId = fc?.ancestor?.value?.[1] || fc?.summary?.value?.ancestorId || '';
          const anc = (ancId && vids?.[ancId]) ? vids[ancId] : null;
          t = anc?.title?.value || anc?.summary?.value?.title || fc?.title?.value || fc?.summary?.value?.title || '';
          const typ = (fc?.summary?.value?.type || anc?.summary?.value?.type || '').toLowerCase();
          if (typ === 'show' || typ === 'episode' || anc) mt = 'tv';
          else if (typ === 'movie') mt = 'movie';
          s = Number(fc?.episodeInfo?.season?.value || fc?.seasonNumber?.value || fc?.summary?.value?.season || 0) || 0;
          e = Number(fc?.episodeInfo?.episode?.value || fc?.episodeNumber?.value || fc?.summary?.value?.episode || 0) || 0;
          y = String(anc?.releaseYear?.value || fc?.releaseYear?.value || '');
          p = anc?.storyArt?.value?.url || fc?.storyArt?.value?.url || anc?.boxarts?.['_342x192']?.jpg?.value?.url || fc?.boxarts?.['_342x192']?.jpg?.value?.url || fc?.interestingMoment?.['_342x192']?.jpg?.value?.url || '';
        }
      } catch (_) {}
      if (el) {
        const card = el.closest('[data-uia*="title"],.title-card,.previewModal--container,.episodeSelector-container');
        const modalTitle = document.querySelector('.previewModal--player-titleTreatment-logo,.previewModal--section-header,.titleModal-title');
        const mtTxt = modalTitle?.getAttribute('alt') || modalTitle?.textContent?.trim() || '';
        if (!t && mtTxt) t = mtTxt;
        if (!t) {
          const hd = card?.querySelector('img[alt],[aria-label],.titleCard-title_text,h3,h4');
          t = hd?.getAttribute('alt') || hd?.getAttribute('aria-label') || hd?.textContent?.trim() || '';
        }
        if (!e) {
          const idxEl = card?.querySelector('.titleCard-title_index');
          const epN = parseInt((idxEl?.textContent || '').trim(), 10);
          if (epN > 0) { e = epN; mt = 'tv'; }
        }
        if (!s) {
          const sEl = document.querySelector('.episodeSelector-dropdown button,.season-label');
          const sm = (sEl?.textContent || '').match(/(\d+)/);
          if (sm) s = parseInt(sm[1], 10) || 0;
        }
        if (!p) {
          const im = card?.querySelector('img[src*="nflxso.net"]');
          if (im) p = im.src;
        }
      }
      if (!t) {
        const m = document.querySelector('.previewModal--player-titleTreatment-logo,.titleCard-title_text');
        t = m?.getAttribute('alt') || m?.textContent?.trim() || '';
      }
      if (p) p = p.replace(/^https?:\/\/occ-[^/]+\.nflxso\.net/i, 'https://occ.a.nflxso.net');
      return { t: String(t || '').trim(), mt, s, e, y, p: String(p || '').trim() };
    };
    document.addEventListener('click', (ev) => {
      try {
        const a = ev.target?.closest?.('a[href*="/watch/"]');
        if (!a) return;
        const m = (a.href || a.getAttribute('href') || '').match(/\/watch\/(\d+)/);
        if (!m) return;
        ev.preventDefault(); ev.stopImmediatePropagation();
        const meta = extractNfMeta(m[1], a);
        window.chrome?.webview?.postMessage({ cmd: 'catalog_watch', provider: 'netflix', watchId: m[1], url: 'https://www.netflix.com/watch/' + m[1], title: meta.t, mediaType: meta.mt, season: meta.s, episode: meta.e, year: meta.y, poster: meta.p });
      } catch (_) {}
    }, true);
    const wrapHist = (fn) => function (st, ti, u) {
      try {
        if (u) {
          const m = String(u).match(/\/watch\/(\d+)/);
          if (m) {
            const meta = extractNfMeta(m[1], null);
            window.chrome?.webview?.postMessage({ cmd: 'catalog_watch', provider: 'netflix', watchId: m[1], url: 'https://www.netflix.com/watch/' + m[1], title: meta.t, mediaType: meta.mt, season: meta.s, episode: meta.e, year: meta.y, poster: meta.p });
            return;
          }
        }
      } catch (_) {}
      return fn.apply(this, arguments);
    };
    try { history.pushState = wrapHist(history.pushState); history.replaceState = wrapHist(history.replaceState); } catch (_) {}
  } else if (/(^|\.)(disneyplus\.com|primevideo\.com|amazon\.com|amazon\.com\.tr|max\.com|hbomax\.com|crunchyroll\.com)$/i.test(h)) {
    const detectCatProv = () => {
      if (h.includes('disneyplus.')) return 'disney';
      if (h.includes('primevideo.') || h.includes('amazon.')) return 'prime';
      if (h.includes('max.')) return 'max';
      if (h.includes('crunchyroll.')) return 'crunchyroll';
      return 'web';
    };
    const isCatWatch = (u) => /disneyplus\.com\/(?:[a-z-]+\/)?(?:video|play)\/|primevideo\.com\/(?:.*\/)?watch|amazon\.[^/]+\/(?:gp\/video\/)?watch|(?:play\.)?(?:hbo)?max\.com\/video\/watch\/|crunchyroll\.com\/(?:[a-z-]+\/)?watch\//i.test(String(u || ''));
    const extractCatMeta = (el) => {
      const card = el?.closest?.('[data-testid],article,section,.dv-dp-node-playback,.playback-header');
      const hd = card?.querySelector('h1,h2,[data-testid*="title"]') || document.querySelector('h1,[data-testid*="hero-title"],meta[property="og:title"]');
      let t = hd?.getAttribute ? (hd.getAttribute('content') || hd.textContent || '') : (hd?.textContent || '');
      if (!t) t = document.title || '';
      const p = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
      return { t: String(t || '').trim(), p: String(p || '').trim() };
    };
    document.addEventListener('click', (ev) => {
      try {
        const a = ev.target?.closest?.('a[href]');
        if (!a || !isCatWatch(a.href || '')) return;
        ev.preventDefault(); ev.stopImmediatePropagation();
        const meta = extractCatMeta(a);
        window.chrome?.webview?.postMessage({ cmd: 'catalog_watch', provider: detectCatProv(), watchId: '', url: a.href, title: meta.t, mediaType: '', season: 0, episode: 0, year: '', poster: meta.p });
      } catch (_) {}
    }, true);
    const wrapCatHist = (fn) => function (st, ti, u) {
      try {
        if (u) {
          const abs = new URL(String(u), location.href).href;
          if (isCatWatch(abs)) {
            const meta = extractCatMeta(null);
            window.chrome?.webview?.postMessage({ cmd: 'catalog_watch', provider: detectCatProv(), watchId: '', url: abs, title: meta.t, mediaType: '', season: 0, episode: 0, year: '', poster: meta.p });
            return;
          }
        }
      } catch (_) {}
      return fn.apply(this, arguments);
    };
    try { history.pushState = wrapCatHist(history.pushState); history.replaceState = wrapCatHist(history.replaceState); } catch (_) {}
  }
})();
""";

    public MainWindow()
    {
        InitializeComponent();
        RestoreWindowPlacement();
        LoadSavedAuthToken();

        SourceInitialized += (_, _) =>
        {
            if (PresentationSource.FromVisual(this) is HwndSource src)
                src.AddHook(WindowProc);
        };

        _videoPollTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(900) };
        _videoPollTimer.Tick += async (_, _) => await PollPlatformVideoAsync();

        _roomSyncTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1600) };
        _roomSyncTimer.Tick += async (_, _) => await PollActiveRoomSyncAsync();

        _camPollTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(65) };
        _camPollTimer.Tick += async (_, _) => await PollCameraRelayFramesAsync();

        _remoteUpdateTimer = new DispatcherTimer { Interval = TimeSpan.FromMinutes(30) };
        _remoteUpdateTimer.Tick += async (_, _) => await RunAutoUpdateCheckAsync(false, true);

        Loaded += async (_, _) =>
        {
            try
            {
                _pendingDeepLinkRoom = App.InitialDeepLinkRoom;
                StartDeepLinkPipeListener();
                await InitAllWebViewsAsync();
            }
            catch (Exception ex)
            {
                App.LogError("MainWindow.Loaded", ex);
                MessageBox.Show($"Watchlivo başlatılırken hata oluştu:\n{ex.Message}", "Watchlivo", MessageBoxButton.OK, MessageBoxImage.Error);
            }
        };
        PreviewKeyDown += (_, e) =>
        {
            var mods = System.Windows.Input.Keyboard.Modifiers;
            var key = e.Key == System.Windows.Input.Key.System ? e.SystemKey : e.Key;
            if ((key == System.Windows.Input.Key.D && mods == (System.Windows.Input.ModifierKeys.Control | System.Windows.Input.ModifierKeys.Shift | System.Windows.Input.ModifierKeys.Alt))
                || (key == System.Windows.Input.Key.F12 && mods == (System.Windows.Input.ModifierKeys.Control | System.Windows.Input.ModifierKeys.Shift)))
            {
                e.Handled = true;
                ToggleDevConsole();
                return;
            }
            if (key == System.Windows.Input.Key.F11 && _stageVisible)
            {
                e.Handled = true;
                SetTheaterMode(!_theaterMode);
            }
            else if (key == System.Windows.Input.Key.Escape && _stageVisible && _theaterMode && !_modalOverlayActive)
            {
                e.Handled = true;
                SetTheaterMode(false);
            }
        };
        StateChanged += (_, _) =>
        {
            if (WindowState == WindowState.Minimized)
            {
                _camPollTimer.Stop();
                _videoPollTimer.Interval = TimeSpan.FromMilliseconds(3500);
            }
            else
            {
                _videoPollTimer.Interval = TimeSpan.FromMilliseconds(900);
                if (_hasRemoteCamPeers && !string.IsNullOrEmpty(_roomId) && !_camPollTimer.IsEnabled)
                    _camPollTimer.Start();
            }
        };
        Closing += (_, _) =>
        {
            SaveWindowPlacement();
            if (!string.IsNullOrEmpty(_roomId) && !string.IsNullOrEmpty(_roomClientId))
            {
                var leaveBody = JsonSerializer.Serialize(new { type = "leave", clientId = _roomClientId, clientToken = _roomClientToken, username = _wlUserName });
                try { Task.Run(() => CallWatchlivoApiAsync("POST", $"/api/rooms/{Uri.EscapeDataString(_roomId)}/sync", leaveBody)).Wait(600); } catch { }
            }
        };
        Closed += (_, _) =>
        {
            try { _devConsoleWindow?.ForceClose(); } catch { }
            try { _pipeCts.Cancel(); } catch { }
            StopRoomWebSocket();
            _videoPollTimer.Stop();
            _roomSyncTimer.Stop();
            _camPollTimer.Stop();
            _remoteUpdateTimer.Stop();
            _uiWatcher?.Dispose();
        };
    }

    private void SetTheaterMode(bool nextTheater)
    {
        if (nextTheater != _theaterMode)
        {
            _theaterMode = nextTheater;
            var hwnd = new WindowInteropHelper(this).Handle;
            if (_theaterMode)
            {
                _prevWindowState = WindowState;
                _prevResizeMode = ResizeMode;
                _prevChatVisibleBeforeTheater = _chatVisible;
                _prevWindowChrome = System.Windows.Shell.WindowChrome.GetWindowChrome(this);
                _chatVisible = false;
                _urlBarExpanded = false;
                if (hwnd != IntPtr.Zero)
                {
                    _prevWinStyle = GetWindowLong(hwnd, GWL_STYLE) & ~WS_MAXIMIZE;
                    GetWindowRect(hwnd, out _prevWinRect);
                    _hasSavedFullscreenRestore = true;
                }
                WindowState = WindowState.Normal;
                System.Windows.Shell.WindowChrome.SetWindowChrome(this, null);
                ResizeMode = ResizeMode.NoResize;
                if (hwnd != IntPtr.Zero)
                {
                    SetWindowLong(hwnd, GWL_STYLE, _prevWinStyle & ~(WS_CAPTION | WS_THICKFRAME));
                    var monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    if (monitor != IntPtr.Zero)
                    {
                        var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
                        if (GetMonitorInfo(monitor, ref mi))
                        {
                            SetWindowPos(
                                hwnd,
                                IntPtr.Zero,
                                mi.rcMonitor.left,
                                mi.rcMonitor.top,
                                mi.rcMonitor.right - mi.rcMonitor.left,
                                mi.rcMonitor.bottom - mi.rcMonitor.top,
                                SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
                        }
                    }
                }
                PostToChat(new { type = "switch_tab", tab = "chat" });
            }
            else
            {
                _chatVisible = _prevChatVisibleBeforeTheater;
                if (hwnd != IntPtr.Zero && _hasSavedFullscreenRestore)
                {
                    SetWindowLong(hwnd, GWL_STYLE, _prevWinStyle & ~WS_MAXIMIZE);
                    if (_prevWindowChrome != null)
                        System.Windows.Shell.WindowChrome.SetWindowChrome(this, _prevWindowChrome);
                    ResizeMode = _prevResizeMode;
                    var monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
                    bool hasMi = monitor != IntPtr.Zero && GetMonitorInfo(monitor, ref mi);
                    if (_prevWindowState == WindowState.Maximized)
                    {
                        WindowState = WindowState.Normal;
                        if (hasMi)
                        {
                            int workW = Math.Max(820, mi.rcWork.right - mi.rcWork.left);
                            int workH = Math.Max(560, mi.rcWork.bottom - mi.rcWork.top);
                            SetWindowPos(
                                hwnd, IntPtr.Zero,
                                mi.rcWork.left + 40, mi.rcWork.top + 30,
                                Math.Max(820, workW - 80), Math.Max(560, workH - 60),
                                SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                        }
                        WindowState = WindowState.Maximized;
                        if (hasMi)
                        {
                            SetWindowPos(
                                hwnd, IntPtr.Zero,
                                mi.rcWork.left, mi.rcWork.top,
                                mi.rcWork.right - mi.rcWork.left, mi.rcWork.bottom - mi.rcWork.top,
                                SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                        }
                    }
                    else
                    {
                        int rw = Math.Max(820, _prevWinRect.right - _prevWinRect.left);
                        int rh = Math.Max(560, _prevWinRect.bottom - _prevWinRect.top);
                        int rl = _prevWinRect.left;
                        int rt = _prevWinRect.top;
                        if (hasMi)
                        {
                            int workW = mi.rcWork.right - mi.rcWork.left;
                            int workH = mi.rcWork.bottom - mi.rcWork.top;
                            rw = Math.Min(rw, workW);
                            rh = Math.Min(rh, workH);
                            rl = Math.Max(mi.rcWork.left, Math.Min(rl, mi.rcWork.right - rw));
                            rt = Math.Max(mi.rcWork.top, Math.Min(rt, mi.rcWork.bottom - rh));
                        }
                        SetWindowPos(hwnd, IntPtr.Zero, rl, rt, rw, rh, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
                    }
                    _hasSavedFullscreenRestore = false;
                }
                else
                {
                    if (_prevWindowChrome != null)
                        System.Windows.Shell.WindowChrome.SetWindowChrome(this, _prevWindowChrome);
                    ResizeMode = _prevResizeMode;
                    WindowState = _prevWindowState;
                }
                if (PlatformWebView.CoreWebView2?.ContainsFullScreenElement == true)
                    _ = PlatformWebView.CoreWebView2.ExecuteScriptAsync("document.fullscreenElement && document.exitFullscreen().catch(()=>{})");
                Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Render, () =>
                {
                    InvalidateMeasure();
                    UpdateLayout();
                    UpdateLayoutState();
                });
            }
        }
        UpdateLayoutState();
        PostToUi(new { type = "urlbar_state", open = _urlBarExpanded });
        PostToUi(new { type = "chat_state", open = _chatVisible });
        PostToUi(new { type = "theater_state", theater = _theaterMode });
        PostToUi(new { type = "toast", text = _theaterMode ? "Tam ekran sinema modu açık" : "Normal görünüm" });
    }

    private IntPtr WindowProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_GETMINMAXINFO)
        {
            var mmi = Marshal.PtrToStructure<MINMAXINFO>(lParam);
            var monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if (monitor != IntPtr.Zero)
            {
                var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
                if (GetMonitorInfo(monitor, ref mi))
                {
                    var boundsRect = _theaterMode ? mi.rcMonitor : mi.rcWork;
                    mmi.ptMaxPosition.x = Math.Abs(boundsRect.left - mi.rcMonitor.left);
                    mmi.ptMaxPosition.y = Math.Abs(boundsRect.top - mi.rcMonitor.top);
                    mmi.ptMaxSize.x = Math.Abs(boundsRect.right - boundsRect.left);
                    mmi.ptMaxSize.y = Math.Abs(boundsRect.bottom - boundsRect.top);
                    mmi.ptMaxTrackSize = mmi.ptMaxSize;
                    var dpi = System.Windows.Media.VisualTreeHelper.GetDpi(this);
                    mmi.ptMinTrackSize.x = (int)Math.Round(MinWidth * dpi.DpiScaleX);
                    mmi.ptMinTrackSize.y = (int)Math.Round(MinHeight * dpi.DpiScaleY);
                    Marshal.StructureToPtr(mmi, lParam, true);
                    handled = true;
                }
            }
        }
        return IntPtr.Zero;
    }

    private static string WindowStatePath => Path.Combine(App.DataDir, "window.json");
    private static string AuthTokenPath => Path.Combine(App.DataDir, "session.dat");

    private void RestoreWindowPlacement()
    {
        try
        {
            if (!File.Exists(WindowStatePath)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(WindowStatePath));
            var r = doc.RootElement;
            double w = r.TryGetProperty("width", out var we) ? we.GetDouble() : 1400;
            double h = r.TryGetProperty("height", out var he) ? he.GetDouble() : 870;
            double l = r.TryGetProperty("left", out var le) ? le.GetDouble() : double.NaN;
            double t = r.TryGetProperty("top", out var te) ? te.GetDouble() : double.NaN;
            bool max = r.TryGetProperty("maximized", out var me) && me.GetBoolean();
            if (w >= 820 && w <= SystemParameters.VirtualScreenWidth) Width = w;
            if (h >= 560 && h <= SystemParameters.VirtualScreenHeight) Height = h;
            if (!double.IsNaN(l) && !double.IsNaN(t)
                && l >= SystemParameters.VirtualScreenLeft - 50 && l < SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - 100
                && t >= SystemParameters.VirtualScreenTop - 50 && t < SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - 100)
            {
                WindowStartupLocation = WindowStartupLocation.Manual;
                Left = l; Top = t;
            }
            if (max) WindowState = WindowState.Maximized;
        }
        catch { }
    }

    private void SaveWindowPlacement()
    {
        try
        {
            Directory.CreateDirectory(App.DataDir);
            var b = WindowState == WindowState.Normal ? new Rect(Left, Top, Width, Height) : RestoreBounds;
            if (b.IsEmpty || !double.IsFinite(b.Width) || !double.IsFinite(b.Height) || b.Width < 300 || b.Height < 200)
                b = new Rect(Left, Top, 1400, 870);
            var obj = new { width = b.Width, height = b.Height, left = double.IsFinite(b.Left) ? b.Left : 120, top = double.IsFinite(b.Top) ? b.Top : 80, maximized = WindowState == WindowState.Maximized };
            File.WriteAllText(WindowStatePath, JsonSerializer.Serialize(obj));
        }
        catch { }
    }

    // DPAPI-encrypted session token storage (never leaves plaintext token in localStorage!)
    private void LoadSavedAuthToken()
    {
        try
        {
            if (!File.Exists(AuthTokenPath)) return;
            var enc = File.ReadAllBytes(AuthTokenPath);
            var plain = ProtectedData.Unprotect(enc, null, DataProtectionScope.CurrentUser);
            _wlAuthToken = Encoding.UTF8.GetString(plain);
        }
        catch { _wlAuthToken = ""; }
    }

    private void SaveAuthToken(string token)
    {
        _wlAuthToken = token ?? "";
        try
        {
            Directory.CreateDirectory(App.DataDir);
            if (string.IsNullOrEmpty(_wlAuthToken))
            {
                if (File.Exists(AuthTokenPath)) File.Delete(AuthTokenPath);
                return;
            }
            var enc = ProtectedData.Protect(Encoding.UTF8.GetBytes(_wlAuthToken), null, DataProtectionScope.CurrentUser);
            var tmpPath = AuthTokenPath + ".tmp";
            File.WriteAllBytes(tmpPath, enc);
            File.Move(tmpPath, AuthTokenPath, overwrite: true);
        }
        catch (Exception ex) { App.LogError("SaveAuthToken", ex); }
    }

    private static string ResolveUserDataDir()
    {
        var overrideDir = Environment.GetEnvironmentVariable("WATCHLIVO_WV2_PROFILE")
                          ?? Environment.GetEnvironmentVariable("RAVE_WV2_PROFILE");
        if (!string.IsNullOrWhiteSpace(overrideDir))
        {
            Directory.CreateDirectory(overrideDir);
            return overrideDir;
        }
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var wlDir = Path.Combine(appData, "WatchlivoDesktopWV2");
        var legacyDir = Path.Combine(appData, "RaveDesktopWV2");
        // Preserve already-logged-in Netflix/Disney+/platform sessions cleanly on first upgrade!
        if (!Directory.Exists(wlDir) && Directory.Exists(legacyDir))
        {
            try { CopyDirectory(legacyDir, wlDir); }
            catch { return legacyDir; }
        }
        Directory.CreateDirectory(wlDir);
        return wlDir;
    }

    private static void CopyDirectory(string src, string dst)
    {
        Directory.CreateDirectory(dst);
        foreach (var file in Directory.GetFiles(src))
        {
            try { File.Copy(file, Path.Combine(dst, Path.GetFileName(file)), true); } catch { }
        }
        foreach (var dir in Directory.GetDirectories(src))
        {
            CopyDirectory(dir, Path.Combine(dst, Path.GetFileName(dir)));
        }
    }

    private async Task InitAllWebViewsAsync()
    {
        var userDataDir = ResolveUserDataDir();
        // Only allow extra args when explicitly in test/debug mode (WATCHLIVO_WV2_PROFILE or RAVE_WV2_PROFILE set)
        var extraArgs = (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("WATCHLIVO_WV2_PROFILE"))
                         || !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("RAVE_WV2_PROFILE")))
            ? (Environment.GetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") ?? "")
            : "";
        var opts = new CoreWebView2EnvironmentOptions($"--autoplay-policy=no-user-gesture-required {extraArgs}".Trim());
        _env = await CoreWebView2Environment.CreateAsync(null, userDataDir, opts);

        await UiWebView.EnsureCoreWebView2Async(_env);
        await PlatformWebView.EnsureCoreWebView2Async(_env);
        await ChatWebView.EnsureCoreWebView2Async(_env);

        ConfigureShellWebView(UiWebView.CoreWebView2, allowMedia: true);
        ConfigureShellWebView(ChatWebView.CoreWebView2, allowMedia: true);
        await ConfigurePlatformWebViewAsync(PlatformWebView.CoreWebView2);

        var uiDir = UpdateChecker.UiDir;
        var playerDir = Path.Combine(uiDir, "player");
        Directory.CreateDirectory(uiDir);
        Directory.CreateDirectory(playerDir);

        // Separate origins: app.watchlivo.local (UI + Chat) vs player.watchlivo.local (isolated local player)
        UiWebView.CoreWebView2.SetVirtualHostNameToFolderMapping(UiHost, uiDir, CoreWebView2HostResourceAccessKind.DenyCors);
        ChatWebView.CoreWebView2.SetVirtualHostNameToFolderMapping(UiHost, uiDir, CoreWebView2HostResourceAccessKind.DenyCors);
        PlatformWebView.CoreWebView2.SetVirtualHostNameToFolderMapping(PlayerHost, playerDir, CoreWebView2HostResourceAccessKind.DenyCors);

        UiWebView.CoreWebView2.WebMessageReceived += OnUiMessageReceived;
        ChatWebView.CoreWebView2.WebMessageReceived += OnChatMessageReceived;

        UiWebView.CoreWebView2.NavigationCompleted += (_, _) => ResyncUiAfterLoad();
        ChatWebView.CoreWebView2.NavigationCompleted += (_, _) => ResyncChatAfterLoad();

        UiWebView.Source = new Uri(UiOrigin + "index.html");
        ChatWebView.Source = new Uri(UiOrigin + "chat.html");

        UpdateChecker.InitBaseline();
        StartLiveAutoUpdater();
        _remoteUpdateTimer.Start();
    }

    private void ResyncUiAfterLoad()
    {
        PostToUi(new
        {
            type = "host_state_sync",
            stageOpen = _stageVisible,
            chatOpen = _chatVisible,
            theater = _theaterMode,
            pinned = Topmost,
            provider = _activePlatform,
            url = PlatformWebView.CoreWebView2?.Source ?? "",
            roomId = _roomId,
            roomTitle = _roomTitle,
            hasAuthToken = !string.IsNullOrEmpty(_wlAuthToken)
        });
    }

    private void ResyncChatAfterLoad()
    {
        PostToChat(new { type = "theme_sync", theme = _activeTheme });
        PostToChat(new { type = "user_sync", user = new { name = _wlUserName, uid = _wlUserUid } });
        if (!string.IsNullOrEmpty(_lastPrefsJson))
        {
            try
            {
                using var pdoc = JsonDocument.Parse(_lastPrefsJson);
                PostToChat(new { type = "prefs_sync", prefs = pdoc.RootElement.Clone() });
            }
            catch { }
        }
        if (!string.IsNullOrEmpty(_roomId))
        {
            PostToChat(new { type = "room_sync_meta", roomId = _roomId, title = _roomTitle, isHost = _roomIsHost, isCoHost = _roomIsCoHost, playMode = _roomPlayMode, canControl = CanControlPlayback(), connected = true });
            PostToChat(new { type = "cam_state", active = _camActive });
        }
    }

    private void ConfigureShellWebView(CoreWebView2 wv, bool allowMedia)
    {
        wv.Settings.AreDefaultContextMenusEnabled = false;
        wv.Settings.IsStatusBarEnabled = false;
        wv.Settings.IsZoomControlEnabled = false;
        wv.Settings.AreDevToolsEnabled = false;
        wv.Settings.AreBrowserAcceleratorKeysEnabled = false;

        // Strict origin lock on shell WebViews
        wv.NavigationStarting += (_, e) =>
        {
            if (!e.Uri.StartsWith(UiOrigin, StringComparison.OrdinalIgnoreCase))
                e.Cancel = true;
        };

        // Strict least-privilege permissions (allow Microphone & Camera ONLY on trusted UiOrigin)
        wv.PermissionRequested += (_, e) =>
        {
            if (allowMedia
                && (e.PermissionKind == CoreWebView2PermissionKind.Microphone || e.PermissionKind == CoreWebView2PermissionKind.Camera)
                && e.Uri.StartsWith(UiOrigin, StringComparison.OrdinalIgnoreCase))
                e.State = CoreWebView2PermissionState.Allow;
            else
                e.State = CoreWebView2PermissionState.Deny;
        };

        wv.ProcessFailed += (_, e) =>
        {
            App.LogError("ShellWebView.ProcessFailed", new Exception(e.ProcessFailedKind.ToString()));
            Dispatcher.InvokeAsync(() => { try { wv.Reload(); } catch { } });
        };
    }

    private async Task ConfigurePlatformWebViewAsync(CoreWebView2 wv)
    {
        wv.Settings.AreDefaultContextMenusEnabled = true;
        wv.Settings.IsStatusBarEnabled = false;

        // Strict least-privilege permissions: NEVER auto-allow Camera/Mic/Geolocation/Clipboard/FileReadWrite on arbitrary websites!
        wv.PermissionRequested += (_, e) =>
        {
            e.State = e.PermissionKind == CoreWebView2PermissionKind.Autoplay
                ? CoreWebView2PermissionState.Allow
                : CoreWebView2PermissionState.Default;
        };

        // Block unsafe schemes (javascript:, file://, edge://, internal app.watchlivo.local) & clean local media mapping on leave
        wv.NavigationStarting += (_, e) =>
        {
            if (string.Equals(e.Uri, "about:blank", StringComparison.OrdinalIgnoreCase))
            {
                _localMediaGuid = null; _localMediaFilePath = null; _activeExternalStreamUrl = "";
                return;
            }
            if (e.Uri.StartsWith(PlayerOrigin, StringComparison.OrdinalIgnoreCase)) return;
            _localMediaGuid = null; _localMediaFilePath = null; _activeExternalStreamUrl = "";
            if (!IsSafeExternalHttpUrl(e.Uri)) { e.Cancel = true; return; }
            if (DateTime.UtcNow > _skipCatalogInterceptUntilUtc && IsCatalogWatchUrl(e.Uri))
            {
                e.Cancel = true;
                var req = new CatalogRequest
                {
                    Provider = DetectProviderFromUrl(e.Uri, _activePlatform),
                    NetflixMovieId = ParseNetflixMovieId(e.Uri),
                    WatchUrl = e.Uri,
                    TitleHint = e.Uri == _lastPlatformBrowseUrl ? "" : _lastReportedTitle
                };
                _ = StartCatalogPlaybackAsync(req);
            }
        };

        // Support real OAuth popups (Google, Apple, SSO, about:blank) in a shared-session child window; block ad popunders
        wv.NewWindowRequested += async (_, e) =>
        {
            if (!e.IsUserInitiated) { e.Handled = true; return; }
            var reqUri = e.Uri ?? "";
            bool isBlank = string.IsNullOrEmpty(reqUri) || string.Equals(reqUri, "about:blank", StringComparison.OrdinalIgnoreCase);
            if (!isBlank && !IsSafeExternalHttpUrl(reqUri)) { e.Handled = true; return; }
            bool isAuthPopup = isBlank || Regex.IsMatch(reqUri, @"(accounts\.google\.com|appleid\.apple\.com|sso\.|oauth|login|signin|auth)", RegexOptions.IgnoreCase);
            if (!isAuthPopup)
            {
                e.Handled = true;
                wv.Navigate(reqUri);
                return;
            }
            var deferral = e.GetDeferral();
            Window? popWin = null;
            try
            {
                popWin = new Window
                {
                    Title = "Watchlivo — Oturum Aç",
                    Width = 540,
                    Height = 680,
                    Owner = this,
                    WindowStartupLocation = WindowStartupLocation.CenterOwner,
                    Background = System.Windows.Media.Brushes.Black
                };
                var popWv = new Microsoft.Web.WebView2.Wpf.WebView2();
                bool closed = false;
                popWin.Content = popWv;
                popWin.Closed += (_, _) =>
                {
                    closed = true;
                    try { popWv.Dispose(); } catch { }
                    _ = PushAccountsToUiAsync(force: true);
                };
                popWin.Show();
                await popWv.EnsureCoreWebView2Async(_env);
                if (closed || popWv.CoreWebView2 == null)
                {
                    e.Handled = true;
                    return;
                }
                popWv.CoreWebView2.PermissionRequested += (_, pe) =>
                {
                    pe.State = pe.PermissionKind == CoreWebView2PermissionKind.Autoplay
                        ? CoreWebView2PermissionState.Allow
                        : CoreWebView2PermissionState.Default;
                };
                popWv.CoreWebView2.NavigationStarting += (_, ne) =>
                {
                    if (!string.Equals(ne.Uri, "about:blank", StringComparison.OrdinalIgnoreCase) && !IsSafeExternalHttpUrl(ne.Uri))
                        ne.Cancel = true;
                };
                popWv.CoreWebView2.NewWindowRequested += (_, nwe) =>
                {
                    nwe.Handled = true;
                    if (!string.IsNullOrEmpty(nwe.Uri) && IsSafeExternalHttpUrl(nwe.Uri))
                        popWv.CoreWebView2.Navigate(nwe.Uri);
                };
                popWv.CoreWebView2.WindowCloseRequested += (_, _) => Dispatcher.InvokeAsync(() => { try { popWin.Close(); } catch { } });
                e.NewWindow = popWv.CoreWebView2;
                e.Handled = true;
            }
            catch
            {
                try { popWin?.Close(); } catch { }
                e.Handled = true;
                if (!isBlank) wv.Navigate(reqUri);
            }
            finally { deferral.Complete(); }
        };

        wv.ContainsFullScreenElementChanged += (_, _) =>
        {
            if (!_stageVisible) return;
            SetTheaterMode(wv.ContainsFullScreenElement);
        };

        // Strictly scoped commands from PlatformWebView & isolated PlayerOrigin
        wv.WebMessageReceived += async (_, e) =>
        {
            string? pReqId = null;
            try
            {
                using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                var root = doc.RootElement;
                var pCmd = root.TryGetProperty("cmd", out var c) ? (c.GetString() ?? "") : "";
                pReqId = root.TryGetProperty("reqId", out var rEl) ? rEl.GetString() : null;
                bool fromPlayerOrigin = (e.Source ?? "").StartsWith(PlayerOrigin, StringComparison.OrdinalIgnoreCase);

                if (pCmd == "platform_cmdk")
                {
                    PostToUi(new { type = "open_cmdk" });
                    UiWebView.Focus();
                }
                else if (pCmd == "platform_theater" && _stageVisible)
                {
                    SetTheaterMode(!_theaterMode);
                }
                else if (pCmd == "platform_escape" && _stageVisible && _theaterMode)
                {
                    if (_theaterMode) SetTheaterMode(false);
                    else UpdateLayoutState();
                }
                else if (pCmd == "platform_cam_close")
                {
                    if (_camActive) await ToggleCameraAsync();
                }
                else if (pCmd == "platform_cam_switch")
                {
                    if (_camActive) PostToUi(new { type = "cam_switch_device" });
                }
                else if (pCmd == "catalog_watch" && !fromPlayerOrigin)
                {
                    if (!CanControlPlayback())
                    {
                        NotifyViewerLocked();
                        return;
                    }
                    var wUrl = root.TryGetProperty("url", out var wu) ? (wu.GetString() ?? "") : "";
                    if (!IsSafeExternalHttpUrl(wUrl)) return;
                    var req = new CatalogRequest
                    {
                        Provider = root.TryGetProperty("provider", out var pr) ? (pr.GetString() ?? "netflix") : "netflix",
                        NetflixMovieId = long.TryParse(root.TryGetProperty("watchId", out var wid) ? wid.GetString() : "", out var mId) ? mId : ParseNetflixMovieId(wUrl),
                        WatchUrl = wUrl,
                        TitleHint = root.TryGetProperty("title", out var ti) ? (ti.GetString() ?? "") : "",
                        MediaTypeHint = root.TryGetProperty("mediaType", out var mt) ? (mt.GetString() ?? "") : "",
                        SeasonHint = root.TryGetProperty("season", out var sn) && sn.TryGetInt32(out var sVal) ? sVal : 0,
                        EpisodeHint = root.TryGetProperty("episode", out var ep) && ep.TryGetInt32(out var eVal) ? eVal : 0,
                        YearHint = root.TryGetProperty("year", out var yr) ? (yr.GetString() ?? "") : "",
                        PosterHint = root.TryGetProperty("poster", out var po) ? (po.GetString() ?? "") : "",
                        FromRoomSync = false
                    };
                    await StartCatalogPlaybackAsync(req);
                }
                else if (pCmd == "platform_video_event" && !string.IsNullOrEmpty(_roomId)
                         && (DateTime.UtcNow - _lastRemoteApplyUtc).TotalMilliseconds > 1100)
                {
                    if (!CanControlPlayback()) return;
                    if (!IsPlayableRoomStageUrl(PlatformWebView.CoreWebView2?.Source)) return;
                    var evKind = root.TryGetProperty("event", out var ek) ? (ek.GetString() ?? "") : "";
                    double ct = root.TryGetProperty("currentTime", out var ctP) && ctP.TryGetDouble(out var ctv) ? ctv : 0;
                    bool pausedP = root.TryGetProperty("paused", out var paP) && paP.ValueKind == JsonValueKind.True;
                    double rateP = root.TryGetProperty("rate", out var rP) && rP.TryGetDouble(out var rv) ? Math.Clamp(rv, 0.25, 4.0) : 1.0;
                    string srvType = evKind == "seeked" ? "seek" : (pausedP ? "pause" : "play");
                    await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = srvType, ["currentTime"] = ct, ["rate"] = rateP });
                }
                else if (pCmd == "player_locked_attempt")
                {
                    NotifyViewerLocked();
                }
                else if (fromPlayerOrigin)
                {
                    switch (pCmd)
                    {
                        case "player_close":
                            await CloseCatalogPlayerAsync();
                            break;
                        case "player_retry":
                            if (_activeCatalogRes != null && !string.IsNullOrEmpty(_activeCatalogRes.OriginalWatchUrl))
                            {
                                await StartCatalogPlaybackAsync(new CatalogRequest
                                {
                                    Provider = _activeCatalogRes.Provider,
                                    NetflixMovieId = ParseNetflixMovieId(_activeCatalogRes.OriginalWatchUrl),
                                    WatchUrl = _activeCatalogRes.OriginalWatchUrl,
                                    TitleHint = _activeCatalogRes.OriginalTitle,
                                    MediaTypeHint = _activeCatalogRes.MediaType,
                                    SeasonHint = _activeCatalogRes.Season,
                                    EpisodeHint = _activeCatalogRes.Episode,
                                    YearHint = _activeCatalogRes.Year,
                                    PosterHint = _activeCatalogRes.Poster,
                                    FromRoomSync = false
                                });
                            }
                            break;
                        case "player_ready":
                            if (!string.IsNullOrEmpty(_roomId))
                            {
                                if (_lastRoomSnapshot is JsonElement snap && snap.ValueKind == JsonValueKind.Object
                                    && snap.TryGetProperty("media", out var snapMedia) && snapMedia.ValueKind == JsonValueKind.Object)
                                {
                                    _lastRemoteApplyUtc = DateTime.MinValue;
                                    await ApplyRemotePlaybackDriftAsync(snapMedia, forceImmediateSeek: true);
                                }
                                await PollActiveRoomSyncAsync();
                            }
                            break;
                        case "player_toggle_cam":
                            await ToggleCameraAsync();
                            break;
                        case "player_open_room_tools":
                            PostToUi(new { type = "open_room_tools" });
                            break;
                        case "player_speed":
                            if (!CanControlPlayback()) { NotifyViewerLocked(); break; }
                            double spRate = root.TryGetProperty("rate", out var srEl) && srEl.TryGetDouble(out var srV) ? Math.Clamp(srV, 0.25, 4.0) : 1.0;
                            if (!string.IsNullOrEmpty(_roomId))
                                await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "rate", ["rate"] = spRate });
                            break;
                        case "player_switch_episode":
                            if (!CanControlPlayback()) { NotifyViewerLocked(); break; }
                            if (_activeCatalogRes != null)
                            {
                                int sN = root.TryGetProperty("season", out var sEl2) && sEl2.TryGetInt32(out var sV2) ? Math.Max(1, sV2) : _activeCatalogRes.Season;
                                int eN = root.TryGetProperty("episode", out var eEl2) && eEl2.TryGetInt32(out var eV2) ? Math.Max(1, eV2) : (_activeCatalogRes.Episode + 1);
                                await StartCatalogPlaybackAsync(new CatalogRequest
                                {
                                    Provider = _activeCatalogRes.Provider,
                                    WatchUrl = _activeCatalogRes.OriginalWatchUrl,
                                    TitleHint = !string.IsNullOrEmpty(_activeCatalogRes.OriginalTitle) ? _activeCatalogRes.OriginalTitle : (!string.IsNullOrEmpty(_activeCatalogRes.SeriesTitle) ? _activeCatalogRes.SeriesTitle : _activeCatalogRes.Title),
                                    MediaTypeHint = "tv",
                                    SeasonHint = sN,
                                    EpisodeHint = eN,
                                    YearHint = _activeCatalogRes.Year,
                                    PosterHint = _activeCatalogRes.Poster,
                                    FromRoomSync = false
                                });
                            }
                            break;
                        case "player_fetch_seasons":
                            var tmdbId = root.TryGetProperty("tmdbId", out var tEl) ? (tEl.GetString() ?? "") : "";
                            var sTitle = root.TryGetProperty("title", out var stEl2) ? (stEl2.GetString() ?? "") : "";
                            var sProv = root.TryGetProperty("provider", out var spEl2) ? (spEl2.GetString() ?? "netflix") : "netflix";
                            int sNum = root.TryGetProperty("season", out var snEl2) && snEl2.TryGetInt32(out var snV2) ? snV2 : 1;
                            var sData = await WatchlivoCatalogResolver.FetchSeasonsAsync(tmdbId, sTitle, sProv, sNum, WlGetJsonAsync);
                            if (pReqId != null) PostToPlatform(new { type = "rpc_reply", reqId = pReqId, data = sData });
                            break;
                        case "player_fetch_sub":
                            var subUrl = root.TryGetProperty("url", out var suEl2) ? (suEl2.GetString() ?? "") : "";
                            var subPayload = await FetchSubtitleTextAsync(subUrl);
                            if (pReqId != null) PostToPlatform(new { type = "rpc_reply", reqId = pReqId, data = subPayload });
                            break;
                        case "toggle_dev_console":
                            ToggleDevConsole();
                            break;
                        case "dev_telemetry":
                            DevConsoleService.Instance.Record(
                                root.TryGetProperty("level", out var dlEl) ? (dlEl.GetString() ?? "BİLGİ") : "BİLGİ",
                                root.TryGetProperty("category", out var dcEl) ? (dcEl.GetString() ?? "Oynatıcı") : "Oynatıcı",
                                root.TryGetProperty("title", out var dtEl) ? (dtEl.GetString() ?? "") : "",
                                root.TryGetProperty("details", out var ddEl) ? (ddEl.GetString() ?? "") : "");
                            break;
                        case "player_prev_episode":
                            if (!CanControlPlayback()) { NotifyViewerLocked(); break; }
                            if (_activeCatalogRes != null)
                            {
                                int curS = Math.Max(1, _activeCatalogRes.Season);
                                int curE = Math.Max(1, _activeCatalogRes.Episode);
                                if (curS <= 1 && curE <= 1) break;
                                int prevS = curE > 1 ? curS : Math.Max(1, curS - 1);
                                int prevE = curE > 1 ? curE - 1 : 1;
                                if (curE <= 1)
                                {
                                    var prevMeta = await WatchlivoCatalogResolver.FetchSeasonsAsync(_activeCatalogRes.TmdbId, _activeCatalogRes.OriginalTitle, _activeCatalogRes.Provider, prevS, WlGetJsonAsync);
                                    if (prevMeta is JsonElement pm && pm.TryGetProperty("episodes", out var peArr) && peArr.ValueKind == JsonValueKind.Array && peArr.GetArrayLength() > 0)
                                    {
                                        var lastEp = peArr[peArr.GetArrayLength() - 1];
                                        if (lastEp.TryGetProperty("episode", out var epNumEl) && epNumEl.TryGetInt32(out var epNumVal) && epNumVal > 0)
                                            prevE = epNumVal;
                                        else
                                            prevE = peArr.GetArrayLength();
                                    }
                                }
                                await StartCatalogPlaybackAsync(new CatalogRequest
                                {
                                    Provider = _activeCatalogRes.Provider,
                                    WatchUrl = _activeCatalogRes.OriginalWatchUrl,
                                    TitleHint = !string.IsNullOrEmpty(_activeCatalogRes.OriginalTitle) ? _activeCatalogRes.OriginalTitle : (!string.IsNullOrEmpty(_activeCatalogRes.SeriesTitle) ? _activeCatalogRes.SeriesTitle : _activeCatalogRes.Title),
                                    MediaTypeHint = "tv",
                                    SeasonHint = prevS,
                                    EpisodeHint = prevE,
                                    YearHint = _activeCatalogRes.Year,
                                    PosterHint = _activeCatalogRes.Poster,
                                    FromRoomSync = false
                                });
                            }
                            break;
                        case "player_audio_changed":
                            var newAudUrl = root.TryGetProperty("url", out var auEl2) ? (auEl2.GetString() ?? "") : "";
                            if (_activeCatalogRes != null && !string.IsNullOrEmpty(newAudUrl))
                            {
                                _activeCatalogUrl = newAudUrl;
                                if (!string.IsNullOrEmpty(_roomId) && CanControlPlayback())
                                {
                                    _lastSyncedRoomMediaUrl = newAudUrl;
                                    _ = SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "change_media", ["media"] = _activeCatalogRes.ToMediaPayload(newAudUrl) });
                                }
                            }
                            break;
                    }
                }
            }
            catch (Exception ex)
            {
                App.LogError("PlatformWebMessage", ex);
                if (pReqId != null) PostToPlatform(new { type = "rpc_reply", reqId = pReqId, data = new { ok = false } });
            }
        };

        wv.ProcessFailed += (_, e) =>
        {
            App.LogError("PlatformWebView.ProcessFailed", new Exception(e.ProcessFailedKind.ToString()));
            Dispatcher.InvokeAsync(() => { try { wv.Reload(); } catch { } });
        };

        // 1. Netflix ISP poster CDN fix (*://occ-*.nflxso.net/* -> https://occ.a.nflxso.net)
        // 2. Single-file GUID local media streamer (https://player.watchlivo.local/localmedia/<guid>)
        wv.AddWebResourceRequestedFilter("*://occ-*.nflxso.net/*", CoreWebView2WebResourceContext.All);
        wv.AddWebResourceRequestedFilter(PlayerOrigin + "localmedia/*", CoreWebView2WebResourceContext.All);
        wv.WebResourceRequested += async (_, e) =>
        {
            var deferral = e.GetDeferral();
            try
            {
                if (e.Request.Uri.StartsWith(PlayerOrigin + "localmedia/", StringComparison.OrdinalIgnoreCase))
                {
                    ServeSingleLocalMediaFile(e);
                    return;
                }
                if (e.Request.Uri.Contains(".nflxso.net/", StringComparison.OrdinalIgnoreCase))
                {
                    var orig = new Uri(e.Request.Uri);
                    if (!orig.Host.StartsWith("occ-", StringComparison.OrdinalIgnoreCase) || !orig.Host.EndsWith(".nflxso.net", StringComparison.OrdinalIgnoreCase))
                        return;
                    if (string.Equals(e.Request.Method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
                    {
                        e.Response = _env!.CreateWebResourceResponse(
                            new MemoryStream(), 204, "No Content",
                            "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Max-Age: 86400"
                        );
                        return;
                    }
                    var fixedUrl = "https://occ.a.nflxso.net" + orig.PathAndQuery;
                    var method = string.Equals(e.Request.Method, "HEAD", StringComparison.OrdinalIgnoreCase) ? HttpMethod.Head : HttpMethod.Get;
                    using var req = new HttpRequestMessage(method, fixedUrl);
                    using var resp = await _cdnHttp.SendAsync(req, HttpCompletionOption.ResponseHeadersRead);
                    if (resp.IsSuccessStatusCode)
                    {
                        var ct = resp.Content.Headers.ContentType?.ToString() ?? "image/webp";
                        var ms = new MemoryStream();
                        if (method != HttpMethod.Head)
                        {
                            using var netStream = await resp.Content.ReadAsStreamAsync();
                            await CopyLimitedAsync(netStream, ms, 12 * 1024 * 1024);
                            ms.Position = 0;
                        }
                        e.Response = _env!.CreateWebResourceResponse(
                            ms, 200, "OK",
                            $"Content-Type: {ct}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: public, max-age=86400"
                        );
                    }
                }
            }
            catch (Exception ex) { App.LogError("WebResourceRequested", ex); }
            finally { deferral.Complete(); }
        };

        await wv.AddScriptToExecuteOnDocumentCreatedAsync(PlatformHookScript);

        wv.SourceChanged += async (_, _) => await SafeNotifyPlatformNavAsync();
        wv.NavigationCompleted += async (_, _) =>
        {
            await SafeNotifyPlatformNavAsync();
            await ReapplyActiveCinemaStyleAsync();
            await PushOverlayStateToPlatformAsync();
        };
        wv.DocumentTitleChanged += async (_, _) => await SafeNotifyPlatformNavAsync();
    }

    private void ServeSingleLocalMediaFile(CoreWebView2WebResourceRequestedEventArgs e)
    {
        if (string.IsNullOrEmpty(_localMediaGuid) || string.IsNullOrEmpty(_localMediaFilePath) || !File.Exists(_localMediaFilePath))
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 404, "Not Found", "Content-Type: text/plain");
            return;
        }
        var fi = new FileInfo(_localMediaFilePath);
        var expectedExact = PlayerOrigin + "localmedia/" + _localMediaGuid + fi.Extension;
        var reqNoQuery = e.Request.Uri.Split('?')[0];
        if (!string.Equals(reqNoQuery, expectedExact, StringComparison.OrdinalIgnoreCase))
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 403, "Forbidden", "Content-Type: text/plain");
            return;
        }

        long total = fi.Length;
        string mime = GetMediaMimeType(fi.Extension);
        if (string.Equals(e.Request.Method, "HEAD", StringComparison.OrdinalIgnoreCase))
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 200, "OK", $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {total}");
            return;
        }
        if (total <= 0)
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", "Content-Range: bytes */0");
            return;
        }

        string? rangeHdr = null;
        try { rangeHdr = e.Request.Headers.GetHeader("Range"); } catch { }

        if (string.IsNullOrEmpty(rangeHdr) || !rangeHdr.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
        {
            var fullStream = new FileStream(_localMediaFilePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536);
            e.Response = _env!.CreateWebResourceResponse(fullStream, 200, "OK", $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {total}");
            return;
        }

        const long MaxChunkBytes = 6 * 1024 * 1024;
        var rangeSpec = rangeHdr[6..].Split(',')[0].Trim();
        var parts = rangeSpec.Split('-');
        long start;
        long end;
        if (parts.Length != 2)
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", $"Content-Range: bytes */{total}");
            return;
        }
        if (string.IsNullOrEmpty(parts[0]))
        {
            if (!long.TryParse(parts[1], out var suffixLen) || suffixLen <= 0)
            {
                e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", $"Content-Range: bytes */{total}");
                return;
            }
            start = Math.Max(0, total - Math.Min(suffixLen, MaxChunkBytes));
            end = Math.Min(total - 1, start + MaxChunkBytes - 1);
        }
        else if (long.TryParse(parts[0], out var s) && s >= 0 && s < total)
        {
            start = s;
            if (string.IsNullOrEmpty(parts[1]))
            {
                end = Math.Min(total - 1, start + (4 * 1024 * 1024) - 1);
            }
            else if (long.TryParse(parts[1], out var en) && en >= start)
            {
                end = Math.Min(en, Math.Min(total - 1, start + MaxChunkBytes - 1));
            }
            else
            {
                e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", $"Content-Range: bytes */{total}");
                return;
            }
        }
        else
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", $"Content-Range: bytes */{total}");
            return;
        }

        long len = Math.Min(MaxChunkBytes, Math.Max(0, end - start + 1));
        if (len <= 0)
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", $"Content-Range: bytes */{total}");
            return;
        }
        var buf = new byte[len];
        using (var fs = new FileStream(_localMediaFilePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            fs.Seek(start, SeekOrigin.Begin);
            int read = 0;
            while (read < len)
            {
                int n = fs.Read(buf, read, (int)(len - read));
                if (n <= 0) break;
                read += n;
            }
            len = read;
        }
        if (len <= 0)
        {
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(), 416, "Range Not Satisfiable", $"Content-Range: bytes */{total}");
            return;
        }
        var headers = $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {len}\r\nContent-Range: bytes {start}-{start + len - 1}/{total}";
        e.Response = _env!.CreateWebResourceResponse(new MemoryStream(buf, 0, (int)len), 206, "Partial Content", headers);
    }

    private static string GetMediaMimeType(string ext) => ext.ToLowerInvariant() switch
    {
        ".mp4" or ".m4v" => "video/mp4",
        ".webm" => "video/webm",
        ".mkv" => "video/x-matroska",
        ".mov" => "video/quicktime",
        ".m3u8" => "application/vnd.apple.mpegurl",
        ".mp3" => "audio/mpeg",
        ".wav" => "audio/wav",
        ".ogg" => "audio/ogg",
        _ => "application/octet-stream"
    };

    private static async Task CopyLimitedAsync(Stream src, Stream dst, long maxBytes)
    {
        var buffer = new byte[32768];
        long total = 0;
        int n;
        while ((n = await src.ReadAsync(buffer)) > 0)
        {
            total += n;
            if (total > maxBytes) break;
            await dst.WriteAsync(buffer.AsMemory(0, n));
        }
    }

    private static bool IsSafeExternalHttpUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        if (!Uri.TryCreate(url.Trim(), UriKind.Absolute, out var uri)) return false;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;
        var host = uri.Host.Trim('[', ']').ToLowerInvariant();
        if (host == UiHost || host == PlayerHost || host.EndsWith(".watchlivo.local")) return false;
        if (host == "localhost" || host.EndsWith(".localhost") || host.EndsWith(".local")) return false;
        if (IPAddress.TryParse(host, out var ip) && IsPrivateOrLoopbackIp(ip)) return false;
        return true;
    }

    private static bool IsPrivateOrLoopbackIp(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            return b[0] == 10 || b[0] == 127 || b[0] == 0
                || (b[0] == 100 && b[1] >= 64 && b[1] <= 127)
                || (b[0] == 172 && b[1] >= 16 && b[1] <= 31)
                || (b[0] == 192 && b[1] == 168)
                || (b[0] == 198 && (b[1] == 18 || b[1] == 19))
                || (b[0] == 169 && b[1] == 254)
                || b[0] >= 224;
        }
        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            var b = ip.GetAddressBytes();
            bool isNat64 = b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b;
            bool is6to4 = b[0] == 0x20 && b[1] == 0x02;
            return ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast || (b[0] & 0xFE) == 0xFC || isNat64 || is6to4;
        }
        return true;
    }

    private async Task ReapplyActiveCinemaStyleAsync()
    {
        if (PlatformWebView.CoreWebView2 == null) return;
        try
        {
            if (_activeFilter != "none" || _activeCrop)
            {
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('filter', {JsonSerializer.Serialize(_activeFilter)})");
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('crop', {(_activeCrop ? "true" : "false")})");
            }
            if (_mediaVolume < 0.999)
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('volume', {_mediaVolume.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
        }
        catch { }
    }

    private void StartLiveAutoUpdater()
    {
        try
        {
            _uiWatcher = new FileSystemWatcher(UpdateChecker.UiDir)
            {
                NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size,
                IncludeSubdirectories = true,
                EnableRaisingEvents = true
            };
            FileSystemEventHandler onChange = (_, e) =>
            {
                if (e.Name != null && UpdateChecker.IsWatchedUiFile(e.Name))
                {
                    Dispatcher.InvokeAsync(async () =>
                    {
                        if ((DateTime.UtcNow - _lastWatcherReloadUtc).TotalMilliseconds < 900) return;
                        _lastWatcherReloadUtc = DateTime.UtcNow;
                        await Task.Delay(300);
                        await RunAutoUpdateCheckAsync(false, false);
                    });
                }
            };
            _uiWatcher.Changed += onChange;
            _uiWatcher.Created += onChange;
        }
        catch (Exception ex) { App.LogError("StartLiveAutoUpdater", ex); }
    }

    private async Task RunAutoUpdateCheckAsync(bool manual, bool checkRemote)
    {
        if (_isCheckingUpdates) return;
        _isCheckingUpdates = true;
        try
        {
            var res = await UpdateChecker.CheckAsync(checkRemote);
            if (res.HasBinaryUpdate)
            {
                PostToUi(new { type = "toast", text = res.Message });
                await Task.Delay(900);
                UpdateChecker.ApplyStagedBinaryUpdateAndRestart();
                return;
            }
            if (res.HasUiUpdate)
            {
                UiWebView.CoreWebView2?.Reload();
                ChatWebView.CoreWebView2?.Reload();
                await Task.Delay(650);
                PostToUi(new { type = "update_status", version = res.LatestVersion, message = res.Message, hotReloaded = true });
                return;
            }
            if (manual || res.HasRemoteUpdate)
                PostToUi(new { type = "update_status", version = res.LatestVersion, message = res.Message, hotReloaded = false });
        }
        catch (Exception ex) { App.LogError("RunAutoUpdateCheckAsync", ex); }
        finally { _isCheckingUpdates = false; }
    }

    private void StartDeepLinkPipeListener()
    {
        var ct = _pipeCts.Token;
        _ = Task.Run(async () =>
        {
            int failCount = 0;
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    using var server = new NamedPipeServerStream(App.DeepLinkPipeName, PipeDirection.In, 4, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                    await server.WaitForConnectionAsync(ct);
                    failCount = 0;
                    using var readCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    readCts.CancelAfter(2000);
                    var rbuf = new byte[512];
                    int rlen = await server.ReadAsync(rbuf.AsMemory(0, rbuf.Length), readCts.Token);
                    var raw = Encoding.UTF8.GetString(rbuf, 0, Math.Max(0, rlen)).Trim();
                    var code = App.ExtractRoomCodeFromArg(raw, allowBareCode: true);
                    if (!string.IsNullOrEmpty(code))
                    {
                        await Dispatcher.InvokeAsync(() =>
                        {
                            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                            Activate();
                            if (!Topmost) { Topmost = true; Topmost = false; }
                            if (_uiReady)
                                PostToUi(new { type = "deep_link_join", roomId = code });
                            else
                                _pendingDeepLinkRoom = code;
                        });
                    }
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex)
                {
                    App.LogError("DeepLinkPipe", ex);
                    failCount++;
                    if (failCount > 8) break;
                    try { await Task.Delay(Math.Min(5000, 400 * failCount), ct); } catch { break; }
                }
            }
        }, ct);
    }

    private void UpdateLayoutState()
    {
        if (_stageVisible && !_modalOverlayActive)
        {
            double topH = _theaterMode ? 0 : (_urlBarExpanded ? 92 : 56);
            UiRow.Height = new GridLength(topH);
            UiWebView.Visibility = _theaterMode ? Visibility.Collapsed : Visibility.Visible;
            StageRow.Height = new GridLength(1, GridUnitType.Star);
            StageGrid.Visibility = Visibility.Visible;
            ChatCol.Width = (_chatVisible && !_theaterMode) ? new GridLength(356) : new GridLength(0);
            ChatWebView.Visibility = (_chatVisible && !_theaterMode) ? Visibility.Visible : Visibility.Collapsed;
            if (!_videoPollTimer.IsEnabled) _videoPollTimer.Start();
        }
        else
        {
            if (_videoPollTimer.IsEnabled) _videoPollTimer.Stop();
            UiRow.Height = new GridLength(1, GridUnitType.Star);
            UiWebView.Visibility = Visibility.Visible;
            StageRow.Height = new GridLength(0);
            StageGrid.Visibility = Visibility.Collapsed;
        }
    }

    private void PostToUi(object payload)
    {
        try { UiWebView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(payload)); } catch { }
    }

    private void PostToChat(object payload)
    {
        try { ChatWebView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(payload)); } catch { }
    }

    private void PostToPlatform(object payload)
    {
        try { PlatformWebView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(payload)); } catch { }
    }

    // Strict scoped handler for ChatWebView ONLY (cannot access cookies, M3U SSRF, or local file picker!)
    private async void OnChatMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string? reqId = null;
        try
        {
            if (!e.Source.StartsWith(UiOrigin, StringComparison.OrdinalIgnoreCase)) return;
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            var cmd = root.TryGetProperty("cmd", out var c) ? (c.GetString() ?? "") : "";
            reqId = root.TryGetProperty("reqId", out var r) ? r.GetString() : null;

            switch (cmd)
            {
                case "copy_text":
                    var txt = root.TryGetProperty("text", out var ct) ? (ct.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(txt))
                    {
                        try { Clipboard.SetText(txt); } catch { }
                        PostToUi(new { type = "toast", text = $"Kopyalandı: {txt}" });
                    }
                    break;

                case "video_control":
                    var vAct = root.TryGetProperty("action", out var va) ? (va.GetString() ?? "") : "";
                    var vVal = root.TryGetProperty("value", out var vv) ? vv.GetRawText() : "null";
                    if (vAct is "play" or "pause" or "toggle" or "seek" or "skip" or "rate" && !CanControlPlayback())
                    {
                        NotifyViewerLocked();
                        break;
                    }
                    if (vAct == "filter" && root.TryGetProperty("value", out var fv)) _activeFilter = fv.GetString() ?? "none";
                    if (vAct == "crop" && root.TryGetProperty("value", out var cv) && (cv.ValueKind == JsonValueKind.True || cv.ValueKind == JsonValueKind.False)) _activeCrop = cv.GetBoolean();
                    if (PlatformWebView.CoreWebView2 != null)
                        await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo({JsonSerializer.Serialize(vAct)}, {vVal})");
                    // Propagate play/pause/seek/rate changes to active server room!
                    if (!string.IsNullOrEmpty(_roomId) && vAct is "play" or "pause" or "toggle" or "seek" or "skip" or "rate")
                        await SyncLocalPlaybackActionToRoomAsync(vAct);
                    break;

                case "queue_play_url":
                    if (!CanControlPlayback()) { NotifyViewerLocked(); break; }
                    var qUrl = root.TryGetProperty("url", out var qu) ? (qu.GetString() ?? "") : "";
                    if (IsSafeExternalHttpUrl(qUrl))
                    {
                        if (IsCatalogWatchUrl(qUrl))
                        {
                            await StartCatalogPlaybackAsync(new CatalogRequest
                            {
                                Provider = DetectProviderFromUrl(qUrl, _activePlatform),
                                NetflixMovieId = ParseNetflixMovieId(qUrl),
                                WatchUrl = qUrl
                            });
                        }
                        else
                        {
                            PlatformWebView.CoreWebView2?.Navigate(qUrl);
                            if (!string.IsNullOrEmpty(_roomId))
                                await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "change_media", ["media"] = new { url = qUrl, title = qUrl } });
                        }
                    }
                    break;

                case "room_sync_action":
                    if (root.TryGetProperty("payload", out var plEl) && plEl.ValueKind == JsonValueKind.Object)
                    {
                        var dict = JsonSerializer.Deserialize<Dictionary<string, object?>>(plEl.GetRawText()) ?? [];
                        if (plEl.TryGetProperty("type", out var ptEl) && ptEl.GetString() == "voice_state")
                        {
                            bool nextMic = !(plEl.TryGetProperty("muted", out var mEl) && mEl.ValueKind == JsonValueKind.True)
                                           && (!plEl.TryGetProperty("inCall", out var icEl) || icEl.ValueKind != JsonValueKind.False);
                            _chatMicActive = nextMic;
                            if (_camActive) dict["inCall"] = true;
                        }
                        var resp = await SendRoomSyncActionAsync(dict);
                        if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = resp });
                    }
                    else if (reqId != null)
                    {
                        PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false, error = "Geçersiz istek." } });
                    }
                    break;

                case "request_create_room":
                    PostToUi(new { type = "open_create_room_modal" });
                    break;

                case "float_reaction":
                    var rxEmoji = root.TryGetProperty("emoji", out var rxEl) ? (rxEl.GetString() ?? "🔥") : "🔥";
                    await TriggerVideoReactionAsync(rxEmoji, _wlUserName);
                    if (!string.IsNullOrEmpty(_roomId))
                        await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "reaction", ["emoji"] = rxEmoji });
                    break;

                case "room_update_settings":
                    if (!string.IsNullOrEmpty(_roomId))
                    {
                        var settingsPayload = new Dictionary<string, object?> { ["type"] = "host_action", ["subAction"] = "set_privacy" };
                        if (root.TryGetProperty("privacy", out var pEl) && pEl.ValueKind == JsonValueKind.String)
                            settingsPayload["privacy"] = pEl.GetString();
                        if (root.TryGetProperty("locked", out var lEl) && (lEl.ValueKind == JsonValueKind.True || lEl.ValueKind == JsonValueKind.False))
                            settingsPayload["locked"] = lEl.GetBoolean();
                        if (root.TryGetProperty("playMode", out var pmEl) && pmEl.ValueKind == JsonValueKind.String)
                            settingsPayload["playMode"] = pmEl.GetString();
                        var rs = await SendRoomSyncActionAsync(settingsPayload);
                        if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = rs });
                    }
                    else if (reqId != null)
                    {
                        PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false, error = "Aktif oda yok." } });
                    }
                    break;

                case "chat_invite_search":
                    var sq = root.TryGetProperty("q", out var sqEl) ? (sqEl.GetString() ?? "").Trim() : "";
                    var sr = string.IsNullOrEmpty(sq)
                        ? await CallWatchlivoApiAsync("GET", "/api/rave/social/state", null)
                        : await CallWatchlivoApiAsync("GET", "/api/rave/social/search?q=" + Uri.EscapeDataString(sq), null);
                    if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = sr.Ok, data = sr.Data } });
                    break;

                case "chat_invite_send":
                    var peerUid = root.TryGetProperty("peerId", out var puEl) ? (puEl.GetString() ?? "") : "";
                    var inviteText = root.TryGetProperty("text", out var itEl) ? (itEl.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(peerUid) && !string.IsNullOrEmpty(_roomId))
                    {
                        var invBody = JsonSerializer.Serialize(new
                        {
                            targetUid = peerUid,
                            targetUids = new[] { peerUid },
                            roomId = _roomId,
                            roomName = _roomTitle,
                            clientId = _roomClientId,
                            clientToken = _roomClientToken,
                            syncToken = _roomSyncToken,
                            text = inviteText,
                            name = _wlUserName
                        });
                        var invRes = await CallWatchlivoApiAsync("POST", "/api/rave/social/invite", invBody);
                        bool invDelivered = invRes.Ok && (!invRes.Data.TryGetProperty("sentCount", out var scEl) || !scEl.TryGetInt32(out var sc) || sc > 0);
                        if (!invDelivered && !string.IsNullOrEmpty(inviteText))
                            invRes = await CallWatchlivoApiAsync("POST", "/api/rave/social/dm", JsonSerializer.Serialize(new { peerId = peerUid, text = inviteText, name = _wlUserName }));
                        var invErr = invRes.Data.ValueKind == JsonValueKind.Object && invRes.Data.TryGetProperty("error", out var ie) ? (ie.GetString() ?? "") : "";
                        bool finalOk = invDelivered || (invRes.Ok && string.IsNullOrEmpty(invErr));
                        if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = finalOk, error = invErr } });
                        PostToUi(new { type = "toast", text = finalOk ? "Oda daveti gönderildi" : (!string.IsNullOrEmpty(invErr) ? invErr : "Davet gönderilemedi (önce arkadaş ekleyin)") });
                    }
                    else if (reqId != null)
                    {
                        PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false, error = "Aktif oda veya kullanıcı yok." } });
                    }
                    break;

                case "request_resync":
                    if (!string.IsNullOrEmpty(_roomId)) await PollActiveRoomSyncAsync();
                    break;

                case "voice_relay_send":
                    if (!string.IsNullOrEmpty(_roomId) && !string.IsNullOrEmpty(_roomClientId) && !string.IsNullOrEmpty(_roomClientToken))
                    {
                        var b64 = root.TryGetProperty("b64", out var b64El) ? (b64El.GetString() ?? "") : "";
                        var mime = root.TryGetProperty("mime", out var mEl) ? (mEl.GetString() ?? "audio/webm") : "audio/webm";
                        var seq = root.TryGetProperty("seq", out var vrSeqEl) && vrSeqEl.TryGetInt32(out var vrSeq) ? vrSeq : 0;
                        if (!string.IsNullOrEmpty(b64) && b64.Length <= 80000)
                        {
                            var body = JsonSerializer.Serialize(new { clientId = _roomClientId, clientToken = _roomClientToken, b64, mime, seq });
                            var vs = await CallWatchlivoApiAsync("POST", $"/api/rave/voice-relay/{Uri.EscapeDataString(_roomId)}", body);
                            if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = vs.Ok } });
                        }
                        else if (reqId != null)
                        {
                            PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false } });
                        }
                    }
                    else if (reqId != null)
                    {
                        PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false } });
                    }
                    break;

                case "voice_relay_poll":
                    if (!string.IsNullOrEmpty(_roomId) && !string.IsNullOrEmpty(_roomClientId) && !string.IsNullOrEmpty(_roomClientToken))
                    {
                        var sinceTs = root.TryGetProperty("sinceTs", out var tsEl) && tsEl.ValueKind != JsonValueKind.Null ? tsEl.GetRawText() : "0";
                        var vr = await CallWatchlivoApiAsync("GET", $"/api/rave/voice-relay/{Uri.EscapeDataString(_roomId)}?clientId={Uri.EscapeDataString(_roomClientId)}&clientToken={Uri.EscapeDataString(_roomClientToken)}&sinceTs={Uri.EscapeDataString(sinceTs)}", null);
                        if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = vr.Ok, data = vr.Data } });
                    }
                    else if (reqId != null)
                    {
                        PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false } });
                    }
                    break;

                case "voice_note_upload":
                    if (root.TryGetProperty("body", out var vnBodyEl) && vnBodyEl.ValueKind == JsonValueKind.Object)
                    {
                        var vnRes = await CallWatchlivoApiAsync("POST", "/api/rave/voice-note", vnBodyEl.GetRawText());
                        if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = vnRes.Ok, data = vnRes.Data } });
                    }
                    else if (reqId != null)
                    {
                        PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false } });
                    }
                    break;

                case "gif_search":
                    var gq = root.TryGetProperty("q", out var gqEl) ? (gqEl.GetString() ?? "").Trim() : "";
                    var gMode = root.TryGetProperty("mode", out var gmEl) ? (gmEl.GetString() ?? "gif").Trim().ToLowerInvariant() : "gif";
                    var gifItems = await SearchGifsAsync(gq, gMode);
                    if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = gifItems.Count > 0, items = gifItems } });
                    break;

                case "people_popover_state":
                    var popOpen = root.TryGetProperty("open", out var poEl) && poEl.ValueKind == JsonValueKind.True;
                    PostToUi(new { type = "people_popover_state", open = popOpen });
                    break;

                case "chat_join_room":
                    var joinRid = root.TryGetProperty("roomId", out var jriEl) ? (jriEl.GetString() ?? "").Trim() : "";
                    if (!string.IsNullOrEmpty(joinRid)) PostToUi(new { type = "deep_link_join", roomId = joinRid });
                    break;

                case "chat_add_friend":
                    var fUid = root.TryGetProperty("targetUid", out var fuEl) ? (fuEl.GetString() ?? "") : "";
                    var fHandle = root.TryGetProperty("targetHandle", out var fhEl) ? (fhEl.GetString() ?? "") : "";
                    var frRes = await CallWatchlivoApiAsync("POST", "/api/rave/social/friends", JsonSerializer.Serialize(new { action = "request", targetUid = fUid, targetHandle = fHandle, name = _wlUserName }));
                    var frErr = frRes.Data.ValueKind == JsonValueKind.Object && frRes.Data.TryGetProperty("error", out var fre) ? (fre.GetString() ?? "") : "";
                    if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = frRes.Ok, error = frErr } });
                    PostToUi(new { type = "toast", text = frRes.Ok ? "Arkadaşlık isteği gönderildi" : (!string.IsNullOrEmpty(frErr) ? frErr : "İstek gönderilemedi") });
                    break;

                case "capture_scene":
                    var snapDataUrl = await CapturePlatformSceneSnapshotAsync();
                    bool snapOk = !string.IsNullOrEmpty(snapDataUrl);
                    if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = snapOk, snapshot = snapDataUrl, error = snapOk ? "" : "Sahne görüntüsü alınamadı" } });
                    break;
            }
        }
        catch (Exception ex)
        {
            App.LogError("OnChatMessageReceived", ex);
            if (reqId != null) PostToChat(new { type = "rpc_reply", reqId, data = new { ok = false, error = ex.Message } });
        }
    }

    // Main UI shell handler (origin verified!)
    private async void OnUiMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string? reqId = null;
        try
        {
            if (!e.Source.StartsWith(UiOrigin, StringComparison.OrdinalIgnoreCase)) return;
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            var cmd = root.TryGetProperty("cmd", out var c) ? (c.GetString() ?? "") : "";
            reqId = root.TryGetProperty("reqId", out var r) ? r.GetString() : null;

            switch (cmd)
            {
                case "drag_window":
                    ReleaseCapture();
                    SendMessage(new WindowInteropHelper(this).Handle, WM_NCLBUTTONDOWN, (IntPtr)HT_CAPTION, IntPtr.Zero);
                    break;

                case "window_control":
                    var act = root.TryGetProperty("action", out var aEl) ? aEl.GetString() : "";
                    if (act == "minimize") WindowState = WindowState.Minimized;
                    else if (act == "maximize") WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
                    else if (act == "close") Close();
                    break;

                case "toggle_pin":
                    Topmost = root.TryGetProperty("pinned", out var pinEl) ? pinEl.GetBoolean() : !Topmost;
                    // True Mini-PiP unlock when pinned!
                    MinWidth = Topmost ? 340 : 820;
                    MinHeight = Topmost ? 200 : 560;
                    PostToUi(new { type = "pin_state", pinned = Topmost });
                    break;

                case "ui_ready":
                    _uiReady = true;
                    if (!string.IsNullOrEmpty(_pendingDeepLinkRoom))
                    {
                        var pendingCode = _pendingDeepLinkRoom;
                        _pendingDeepLinkRoom = "";
                        PostToUi(new { type = "deep_link_join", roomId = pendingCode });
                    }
                    break;

                case "toggle_theater":
                    var nextTheater = root.TryGetProperty("theater", out var thEl) ? thEl.GetBoolean() : !_theaterMode;
                    SetTheaterMode(nextTheater);
                    break;

                case "toggle_urlbar":
                    _urlBarExpanded = root.TryGetProperty("open", out var ubEl) ? ubEl.GetBoolean() : !_urlBarExpanded;
                    UpdateLayoutState();
                    PostToUi(new { type = "urlbar_state", open = _urlBarExpanded });
                    break;

                case "sync_preferences":
                    _lastPrefsJson = root.GetRawText();
                    if (root.TryGetProperty("preciseSync", out var psEl) && (psEl.ValueKind == JsonValueKind.True || psEl.ValueKind == JsonValueKind.False))
                        _preciseSync = psEl.GetBoolean();
                    if (root.TryGetProperty("mediaVolume", out var mvEl) && mvEl.TryGetDouble(out var mv))
                    {
                        _mediaVolume = Math.Clamp(mv, 0.0, 1.0);
                        if (PlatformWebView.CoreWebView2 != null)
                            await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('volume', {_mediaVolume.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
                    }
                    PostToChat(new { type = "prefs_sync", prefs = root.Clone() });
                    break;

                case "open_chat_tab":
                    var targetTab = root.TryGetProperty("tab", out var tbEl) ? (tbEl.GetString() ?? "chat") : "chat";
                    bool wasClosed = !_chatVisible;
                    if (wasClosed)
                    {
                        _chatVisible = true;
                        UpdateLayoutState();
                        PostToUi(new { type = "chat_state", open = true });
                    }
                    if (targetTab == "people") PostToChat(new { type = "toggle_people_popover", forceOpen = wasClosed });
                    else if (targetTab == "invite") PostToChat(new { type = "focus_invite" });
                    else PostToChat(new { type = "switch_tab", tab = targetTab });
                    break;

                case "toggle_camera":
                    await ToggleCameraAsync();
                    break;

                case "cam_self_preview":
                    var prevB64 = root.TryGetProperty("b64", out var pbEl) ? (pbEl.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(prevB64) && prevB64.Length <= 60000 && _camActive)
                    {
                        _selfCamDataUri = "data:image/jpeg;base64," + prevB64;
                        PostToPlatform(new { type = "cam_self_preview", name = _wlUserName, dataUri = _selfCamDataUri });
                    }
                    break;

                case "cam_frame":
                    var camB64 = root.TryGetProperty("b64", out var cbEl) ? (cbEl.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(camB64) && camB64.Length <= 48000 && _camActive)
                    {
                        _selfCamDataUri = "data:image/jpeg;base64," + camB64;
                        PostToPlatform(new { type = "cam_self_preview", name = _wlUserName, dataUri = _selfCamDataUri });
                        if (!_isPostingCamFrame && !string.IsNullOrEmpty(_roomId) && !string.IsNullOrEmpty(_roomClientId) && !string.IsNullOrEmpty(_roomClientToken))
                        {
                            _isPostingCamFrame = true;
                            var seq = ++_camRelaySeq;
                            var ridCapture = _roomId;
                            var body = JsonSerializer.Serialize(new { clientId = _roomClientId, clientToken = _roomClientToken, seq, kind = "cam", mime = "image/jpeg", b64 = camB64 });
                            _ = Task.Run(async () =>
                            {
                                try { await CallWatchlivoApiAsync("POST", $"/api/rave/voice-relay/{Uri.EscapeDataString(ridCapture)}", body); }
                                catch { }
                                finally { _isPostingCamFrame = false; }
                            });
                        }
                    }
                    break;

                case "cam_error":
                    var camErr = root.TryGetProperty("message", out var ceEl) ? (ceEl.GetString() ?? "Kamera başlatılamadı.") : "Kamera başlatılamadı.";
                    _camActive = false;
                    _selfCamDataUri = "";
                    PostToUi(new { type = "cam_state", active = false });
                    PostToPlatform(new { type = "cam_state", active = false });
                    if (PlatformWebView.CoreWebView2 != null)
                        await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlRemoveCamBubble && window.__wlRemoveCamBubble('__self__')");
                    PostToUi(new { type = "toast", text = camErr });
                    if (!string.IsNullOrEmpty(_roomId))
                        _ = SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "voice_state", ["cam"] = false });
                    break;

                case "room_sync_action":
                    if (root.TryGetProperty("payload", out var uiPlEl) && uiPlEl.ValueKind == JsonValueKind.Object)
                    {
                        var dict = JsonSerializer.Deserialize<Dictionary<string, object?>>(uiPlEl.GetRawText()) ?? [];
                        var actType = dict.TryGetValue("type", out var atObj) ? (atObj?.ToString() ?? "") : "";
                        if (actType is "play" or "pause" or "seek" or "rate" or "change_media" && !CanControlPlayback())
                        {
                            NotifyViewerLocked();
                            if (reqId != null) PostToUi(new { type = "rpc_reply", reqId, data = new { ok = false, status = 403, error = "viewer_locked" } });
                            break;
                        }
                        var sResp = await SendRoomSyncActionAsync(dict);
                        if (reqId != null) PostToUi(new { type = "rpc_reply", reqId, data = sResp });
                    }
                    else if (reqId != null)
                    {
                        PostToUi(new { type = "rpc_reply", reqId, data = new { ok = false, error = "Geçersiz istek." } });
                    }
                    break;

                case "float_reaction":
                    var uiRxEmoji = root.TryGetProperty("emoji", out var uiRxEl) ? (uiRxEl.GetString() ?? "🔥") : "🔥";
                    await TriggerVideoReactionAsync(uiRxEmoji, _wlUserName);
                    if (!string.IsNullOrEmpty(_roomId))
                        await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "reaction", ["emoji"] = uiRxEmoji });
                    break;

                case "resync_room":
                    if (string.IsNullOrEmpty(_roomId))
                    {
                        PostToUi(new { type = "open_create_room_modal" });
                    }
                    else
                    {
                        _lastRemoteApplyUtc = DateTime.MinValue;
                        if (CanControlPlayback() && PlatformWebView.CoreWebView2 != null)
                        {
                            try
                            {
                                var rawV = await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlGetVideoState && window.__wlGetVideoState()");
                                if (!string.IsNullOrWhiteSpace(rawV) && rawV != "null")
                                {
                                    using var vDoc = JsonDocument.Parse(rawV);
                                    var vr = vDoc.RootElement;
                                    if (vr.TryGetProperty("hasVideo", out var hv) && hv.GetBoolean())
                                    {
                                        double curT = vr.TryGetProperty("currentTime", out var rsCtEl) ? rsCtEl.GetDouble() : 0;
                                        bool isPaused = vr.TryGetProperty("paused", out var rsPaEl) && rsPaEl.GetBoolean();
                                        double rateV = vr.TryGetProperty("playbackRate", out var rsRtEl) ? rsRtEl.GetDouble() : 1;
                                        await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "heartbeat", ["currentTime"] = curT, ["playing"] = !isPaused, ["rate"] = rateV });
                                    }
                                }
                            }
                            catch { }
                        }
                        await PollActiveRoomSyncAsync();
                    }
                    break;

                case "set_theme":
                    _activeTheme = root.TryGetProperty("theme", out var tmEl) ? (tmEl.GetString() ?? "obsidian") : "obsidian";
                    PostToChat(new { type = "theme_sync", theme = _activeTheme });
                    break;

                case "set_auth_session":
                    var tok = root.TryGetProperty("token", out var tkEl) ? (tkEl.GetString() ?? "") : "";
                    _wlUserName = root.TryGetProperty("name", out var nmEl) ? (nmEl.GetString() ?? "İzleyici") : "İzleyici";
                    _wlUserUid = root.TryGetProperty("uid", out var uiEl) ? (uiEl.GetString() ?? "") : "";
                    if (root.TryGetProperty("updateToken", out var utEl) && utEl.GetBoolean())
                        SaveAuthToken(tok);
                    PostToChat(new { type = "user_sync", user = new { name = _wlUserName, uid = _wlUserUid } });
                    break;

                case "logout_session":
                    await LeaveActiveRoomAsync();
                    SaveAuthToken("");
                    _wlUserName = "İzleyici";
                    _wlUserUid = "";
                    PostToChat(new { type = "user_reset" });
                    break;

                case "open_platform":
                    _activePlatform = root.TryGetProperty("provider", out var pr) ? (pr.GetString() ?? "watchlivo") : "watchlivo";
                    var url = root.TryGetProperty("url", out var u) ? (u.GetString() ?? "") : "";
                    var openChat = root.TryGetProperty("openChat", out var oc) && oc.GetBoolean();
                    if (string.IsNullOrWhiteSpace(url))
                    {
                        var sp = PlatformSpecs.GetValueOrDefault(_activePlatform, PlatformSpecs["watchlivo"]);
                        url = sp.HomeUrl;
                    }
                    if (!IsSafeExternalHttpUrl(url))
                    {
                        PostToUi(new { type = "toast", text = "Geçersiz veya güvensiz adres engellendi." });
                        break;
                    }
                    _localMediaGuid = null;
                    _localMediaFilePath = null;
                    _activeExternalStreamUrl = "";
                    _stageVisible = true;
                    _modalOverlayActive = false;
                    _theaterMode = false;
                    _urlBarExpanded = false;
                    _chatVisible = openChat;
                    _isJoinWatchLaunch = openChat;
                    if (!IsCatalogWatchUrl(url) && !IsDirectCatalogStreamUrl(url))
                        _lastPlatformBrowseUrl = url;
                    UpdateLayoutState();
                    if (IsCatalogWatchUrl(url) || IsDirectCatalogStreamUrl(url))
                    {
                        var catReq = new CatalogRequest
                        {
                            Provider = DetectProviderFromUrl(url, _activePlatform),
                            NetflixMovieId = ParseNetflixMovieId(url),
                            WatchUrl = url,
                            FromRoomSync = openChat
                        };
                        await StartCatalogPlaybackAsync(catReq);
                    }
                    else
                    {
                        _catalogLoadSeq++;
                        _activeCatalogRes = null;
                        _activeCatalogUrl = "";
                        var curPlatUrl = PlatformWebView.CoreWebView2?.Source ?? "";
                        bool alreadyOnSameUrl = string.Equals(curPlatUrl, url, StringComparison.OrdinalIgnoreCase);
                        if (!alreadyOnSameUrl) _lastAutoRoomUrl = "";
                        if (!alreadyOnSameUrl) PlatformWebView.CoreWebView2?.Navigate(url);
                    }
                    break;

                case "close_stage":
                    _catalogLoadSeq++;
                    _activeCatalogRes = null;
                    _activeCatalogUrl = "";
                    _stageVisible = false;
                    _chatVisible = false;
                    _urlBarExpanded = false;
                    _modalOverlayActive = false;
                    _localMediaGuid = null;
                    _localMediaFilePath = null;
                    _activeExternalStreamUrl = "";
                    _lastAutoRoomUrl = "";
                    _lastReportedTitle = "";
                    if (_theaterMode) SetTheaterMode(false);
                    else UpdateLayoutState();
                    PlatformWebView.CoreWebView2?.Navigate("about:blank");
                    _ = LeaveActiveRoomAsync();
                    await PushAccountsToUiAsync(force: true);
                    break;

                case "set_modal_overlay":
                    _modalOverlayActive = root.TryGetProperty("active", out var actEl) && actEl.GetBoolean();
                    UpdateLayoutState();
                    break;

                case "toggle_chat":
                    _chatVisible = root.TryGetProperty("open", out var op) ? op.GetBoolean() : !_chatVisible;
                    UpdateLayoutState();
                    if (!_chatVisible) PostToChat(new { type = "switch_tab", tab = "chat" });
                    PostToUi(new { type = "chat_state", open = _chatVisible });
                    break;

                case "wv_nav":
                    var dir = root.TryGetProperty("dir", out var dEl) ? dEl.GetString() : "";
                    var pw = PlatformWebView.CoreWebView2;
                    if (pw != null)
                    {
                        if (dir == "back")
                        {
                            _ = pw.ExecuteScriptAsync("document.querySelectorAll('video').forEach(v=>{try{v.pause();}catch(_){}})");
                            if (pw.CanGoBack) pw.GoBack();
                            else if (string.Equals(_activePlatform, "watchlivo", StringComparison.OrdinalIgnoreCase)) await CloseCatalogPlayerAsync();
                            else
                            {
                                var spNav = PlatformSpecs.GetValueOrDefault(_activePlatform, PlatformSpecs["watchlivo"]);
                                if (!string.IsNullOrEmpty(spNav.HomeUrl)) pw.Navigate(spNav.HomeUrl);
                            }
                        }
                        else if (dir == "forward" && pw.CanGoForward) pw.GoForward();
                        else if (dir == "reload") pw.Reload();
                    }
                    break;

                case "wv_go":
                    var target = root.TryGetProperty("url", out var tEl) ? (tEl.GetString() ?? "").Trim() : "";
                    if (!target.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !target.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                        target = "https://" + target;
                    else if (target.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                        && !target.StartsWith("http://localhost", StringComparison.OrdinalIgnoreCase)
                        && !target.StartsWith("http://127.0.0.1", StringComparison.OrdinalIgnoreCase))
                        target = "https://" + target.Substring(7);
                    if (IsSafeExternalHttpUrl(target)) PlatformWebView.CoreWebView2?.Navigate(target);
                    else PostToUi(new { type = "toast", text = "Sadece geçerli http/https adresleri açılabilir." });
                    break;

                case "get_accounts_status":
                    PostToUi(new { type = "rpc_reply", reqId, data = await BuildAccountsStatusPayloadAsync() });
                    break;

                case "get_cookies":
                    var cProv = root.TryGetProperty("provider", out var cpEl) ? (cpEl.GetString() ?? "netflix") : "netflix";
                    PostToUi(new { type = "rpc_reply", reqId, data = await GetCookiesForProviderAsync(cProv) });
                    break;

                case "remove_cookies":
                    var rProv = root.TryGetProperty("provider", out var rpEl) ? (rpEl.GetString() ?? "netflix") : "netflix";
                    var removed = await RemoveCookiesForProviderAsync(rProv);
                    PostToUi(new { type = "rpc_reply", reqId, data = new { ok = true, provider = rProv, removed } });
                    await PushAccountsToUiAsync(force: true);
                    break;

                case "check_updates":
                    await RunAutoUpdateCheckAsync(manual: true, checkRemote: true);
                    break;

                case "copy_text":
                    var txtToCopy = root.TryGetProperty("text", out var ctEl) ? (ctEl.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(txtToCopy))
                    {
                        try { Clipboard.SetText(txtToCopy); } catch { }
                        PostToUi(new { type = "toast", text = $"Kopyalandı: {txtToCopy}" });
                    }
                    break;

                case "wl_api":
                    var apiPath = root.TryGetProperty("path", out var apEl) ? (apEl.GetString() ?? "/") : "/";
                    var apiMethod = root.TryGetProperty("method", out var amEl) ? (amEl.GetString() ?? "GET").ToUpperInvariant() : "GET";
                    if (!apiPath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase) || apiMethod is not ("GET" or "POST" or "PUT" or "DELETE" or "PATCH"))
                    {
                        PostToUi(new { type = "rpc_reply", reqId, data = new { ok = false, status = 400, error = "Geçersiz API isteği." } });
                        break;
                    }
                    string? apiBody = root.TryGetProperty("body", out var abEl) && abEl.ValueKind != JsonValueKind.Null && abEl.ValueKind != JsonValueKind.Undefined
                        ? abEl.GetRawText()
                        : null;
                    var wlRes = await CallWatchlivoApiAsync(apiMethod, apiPath, apiBody);
                    PostToUi(new { type = "rpc_reply", reqId, data = new { ok = wlRes.Ok, status = wlRes.Status, data = wlRes.Data, error = wlRes.Error } });
                    break;

                case "fetch_m3u":
                    var m3uUrl = root.TryGetProperty("url", out var muEl) ? (muEl.GetString() ?? "") : "";
                    var m3uRes = await FetchM3uTextAsync(m3uUrl);
                    PostToUi(new { type = "rpc_reply", reqId, data = m3uRes });
                    break;

                case "room_enter":
                    var nextRoomId = root.TryGetProperty("roomId", out var riEl) ? (riEl.GetString() ?? "") : "";
                    _roomEpoch++;
        _lobbyPendingNotified = false;
                    if (!string.IsNullOrEmpty(_roomId) && !string.Equals(_roomId, nextRoomId, StringComparison.Ordinal))
                    {
                        var oldRid = _roomId;
                        var oldCid = _roomClientId;
                        var oldTok = _roomClientToken;
                        _roomSyncTimer.Stop();
                        _camPollTimer.Stop();
                        if (!string.IsNullOrEmpty(oldCid))
                        {
                            var leaveBody = JsonSerializer.Serialize(new { type = "leave", clientId = oldCid, clientToken = oldTok, username = _wlUserName });
                            _ = CallWatchlivoApiAsync("POST", $"/api/rooms/{Uri.EscapeDataString(oldRid)}/sync", leaveBody);
                        }
                    }
                    _roomId = nextRoomId;
                    _roomTitle = root.TryGetProperty("title", out var rtEl) ? (rtEl.GetString() ?? "Watchlivo Odası") : "Watchlivo Odası";
                    _roomClientId = root.TryGetProperty("clientId", out var rciEl) ? (rciEl.GetString() ?? "") : "";
                    _roomClientToken = root.TryGetProperty("clientToken", out var rctEl) ? (rctEl.GetString() ?? "") : "";
                    _roomSyncToken = root.TryGetProperty("syncToken", out var rstEl) ? (rstEl.GetString() ?? "") : "";
                    _roomIsHost = root.TryGetProperty("isHost", out var rihEl) && rihEl.GetBoolean();
                    _roomIsCoHost = false;
                    _chatMicActive = false;
                    _roomPlayMode = _roomIsHost ? "leader" : "leader";
                    _roomVoipMode = "all";
                    _roomHostId = _roomIsHost ? _roomClientId : "";
                    _lastRoomSnapshot = null;
                    _roomRev = 0;
                    _lastParticipantCount = -1;
                    _isSyncingRoom = false;
                    _stageVisible = true;
                    _modalOverlayActive = false;
                    _chatVisible = true;
                    UpdateLayoutState();
                    _clockSamples = 0;
                    _clockOffsetSec = 0;
                    _bestClockRttSec = double.PositiveInfinity;
                    _lastHardSeekUtc = DateTime.MinValue;
                    _camRelaySinceTs = 0;
                    _hasRemoteCamPeers = false;
                    _activeCamPeers.Clear();
                    var enterMediaUrlRaw = root.TryGetProperty("mediaUrl", out var rmuEl) ? (rmuEl.GetString() ?? "") : "";
                    var enterMediaUrl = WatchlivoCatalogResolver.NormalizeWatchlivoUrl(enterMediaUrlRaw);
                    bool launchedFromJoin = _isJoinWatchLaunch;
                    _isJoinWatchLaunch = false;
                    if (!string.IsNullOrWhiteSpace(enterMediaUrl))
                    {
                        bool alreadyPlayingEnterUrl = (!string.IsNullOrEmpty(_activeCatalogUrl) && string.Equals(enterMediaUrl, _activeCatalogUrl, StringComparison.OrdinalIgnoreCase))
                            || (!string.IsNullOrEmpty(_activeExternalStreamUrl) && string.Equals(enterMediaUrl, _activeExternalStreamUrl, StringComparison.OrdinalIgnoreCase))
                            || (_activeCatalogRes != null && string.Equals(enterMediaUrl, _activeCatalogRes.OriginalWatchUrl, StringComparison.OrdinalIgnoreCase));
                        if (alreadyPlayingEnterUrl)
                            _lastSyncedRoomMediaUrl = enterMediaUrl;
                        else if (!launchedFromJoin && !IsCatalogWatchUrl(enterMediaUrl) && !IsDirectCatalogStreamUrl(enterMediaUrl) && !IsDirectStreamUrl(enterMediaUrl))
                            _lastSyncedRoomMediaUrl = enterMediaUrl;
                        else
                            _lastSyncedRoomMediaUrl = "";
                    }
                    else
                    {
                        var curWvSrc = PlatformWebView.CoreWebView2?.Source ?? "";
                        bool hasActivePlayerMedia = !string.IsNullOrEmpty(_activeCatalogUrl) || !string.IsNullOrEmpty(_activeExternalStreamUrl) || IsWatchUrl(curWvSrc);
                        _lastSyncedRoomMediaUrl = !string.IsNullOrEmpty(_activeCatalogUrl)
                            ? _activeCatalogUrl
                            : (!string.IsNullOrEmpty(_activeExternalStreamUrl) ? _activeExternalStreamUrl : (IsWatchUrl(curWvSrc) ? curWvSrc : ""));
                        if (!hasActivePlayerMedia)
                        {
                            _activePlatform = "watchlivo";
                            await EnsureCatalogPlayerPageAsync();
                            PostToPlatform(new { type = "catalog_loading", title = _roomTitle, message = "Oda içeriği senkronize ediliyor...", inRoom = true, canControl = CanControlPlayback() });
                        }
                    }
                    _seenReactionIds.Clear();
                    _seenReactionOrder.Clear();
                    RefreshControlPermissionUi();
                    if (!string.IsNullOrEmpty(_roomId))
                    {
                        PostToChat(new { type = "room_sync_meta", roomId = _roomId, title = _roomTitle, isHost = _roomIsHost, isCoHost = _roomIsCoHost, playMode = _roomPlayMode, voipMode = _roomVoipMode, canControl = CanControlPlayback(), connected = true });
                        _roomSyncTimer.Start();
                        StartRoomWebSocket(_roomId, _roomEpoch);
                        await PollActiveRoomSyncAsync();
                    }
                    break;

                case "open_local_media":
                    var streamUrlRaw = root.TryGetProperty("streamUrl", out var suEl) ? (suEl.GetString() ?? "") : "";
                    var streamUrl = WatchlivoCatalogResolver.NormalizeWatchlivoUrl(streamUrlRaw);
                    var streamTitle = root.TryGetProperty("title", out var stEl) ? (stEl.GetString() ?? "") : "";
                    var streamProv = root.TryGetProperty("provider", out var spEl) ? (spEl.GetString() ?? "") : "";
                    var directFilePath = root.TryGetProperty("filePath", out var fpEl) ? (fpEl.GetString() ?? "") : "";
                    bool forceHls = root.TryGetProperty("forceHls", out var fhEl) && fhEl.ValueKind == JsonValueKind.True;
                    bool fromRoomSync = root.TryGetProperty("fromRoomSync", out var frsEl) && frsEl.ValueKind == JsonValueKind.True;
                    var openMode = root.TryGetProperty("mode", out var omEl) ? (omEl.GetString() ?? "") : "";
                    if (fromRoomSync && (string.Equals(openMode, "wait", StringComparison.OrdinalIgnoreCase) || string.IsNullOrWhiteSpace(streamUrl)))
                    {
                        var waitTitle = string.IsNullOrWhiteSpace(streamTitle) ? "Watchlivo Sinema" : streamTitle;
                        _activePlatform = "watchlivo";
                        _stageVisible = true;
                        _modalOverlayActive = false;
                        _theaterMode = false;
                        _urlBarExpanded = false;
                        _chatVisible = true;
                        UpdateLayoutState();
                        await EnsureCatalogPlayerPageAsync();
                        PostToPlatform(new { type = "catalog_loading", title = waitTitle, message = "Oda içeriği senkronize ediliyor...", inRoom = !string.IsNullOrEmpty(_roomId), canControl = CanControlPlayback() });
                        break;
                    }
                    bool isCatalogLikeProv = streamProv.Equals("watchlivo", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("cinema", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("series", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("hls", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("dizipal", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("sinemacc", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("diziyou", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("hdfilm", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("turkce", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("anime", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("movie", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("tv", StringComparison.OrdinalIgnoreCase)
                        || streamProv.Equals("catalog", StringComparison.OrdinalIgnoreCase);
                    if (!string.IsNullOrWhiteSpace(streamUrl) && IsSafeExternalHttpUrl(streamUrl)
                        && (IsDirectCatalogStreamUrl(streamUrl) || isCatalogLikeProv || root.TryGetProperty("media", out _)))
                    {
                        var initCatTitle = string.IsNullOrWhiteSpace(streamTitle) ? "Watchlivo Sinema" : streamTitle;
                        _activePlatform = !string.IsNullOrWhiteSpace(streamProv) && !string.Equals(streamProv, "web", StringComparison.OrdinalIgnoreCase) ? streamProv : "watchlivo";
                        _stageVisible = true;
                        _modalOverlayActive = false;
                        _theaterMode = false;
                        _urlBarExpanded = false;
                        _chatVisible = true;
                        UpdateLayoutState();
                        PostToUi(new { type = "local_opened", url = streamUrl, title = initCatTitle, isLocalFile = false });
                        if (!WatchlivoCatalogResolver.IsCatalogResolveUrl(streamUrl))
                        {
                            if (root.TryGetProperty("media", out var mediaProp) && mediaProp.ValueKind == JsonValueKind.Object)
                            {
                                await FollowRemoteCatalogMediaAsync(mediaProp.Clone(), streamUrl, initCatTitle, _activePlatform);
                            }
                            else
                            {
                                await EnsureCatalogPlayerPageAsync();
                                var tidFromUrl = WatchlivoCatalogResolver.ExtractQueryParam(streamUrl, "tmdbId");
                                var mtFromUrl = WatchlivoCatalogResolver.ExtractQueryParam(streamUrl, "mtype");
                                var directRes = new CatalogResolution
                                {
                                    Provider = _activePlatform,
                                    Title = initCatTitle,
                                    SeriesTitle = initCatTitle,
                                    OriginalTitle = initCatTitle,
                                    TmdbId = tidFromUrl,
                                    MediaType = string.IsNullOrWhiteSpace(mtFromUrl) ? "movie" : mtFromUrl,
                                    PrimaryUrl = streamUrl,
                                    OriginalWatchUrl = streamUrl,
                                    StreamType = streamUrl.Contains(".mp4", StringComparison.OrdinalIgnoreCase) ? "mp4" : "hls",
                                };
                                _activeCatalogRes = directRes;
                                _activeCatalogUrl = streamUrl;
                                _lastSyncedRoomMediaUrl = streamUrl;
                                _lastReportedTitle = initCatTitle;
                                PostToPlatform(new { type = "catalog_init", resolution = directRes, streamUrl, inRoom = !string.IsNullOrEmpty(_roomId), canControl = CanControlPlayback(), camActive = _camActive });
                                PostToUi(new { type = "platform_nav", provider = _activePlatform, url = streamUrl, title = initCatTitle });
                                _ = EnrichActiveCatalogTracksAsync(directRes, _catalogLoadSeq);
                            }
                        }
                        else
                        {
                            await StartCatalogPlaybackAsync(new CatalogRequest
                            {
                                Provider = _activePlatform,
                                WatchUrl = streamUrl,
                                TitleHint = streamTitle,
                                FromRoomSync = fromRoomSync
                            });
                        }
                        break;
                    }
                    string? chosenPath = null;
                    if (string.IsNullOrWhiteSpace(streamUrl) && string.IsNullOrWhiteSpace(directFilePath))
                    {
                        var dlg = new Microsoft.Win32.OpenFileDialog
                        {
                            Title = "Watchlivo — Yerel Video Seç",
                            Filter = "Video / Akış Dosyaları|*.mp4;*.mkv;*.webm;*.mov;*.m4v;*.m3u8;*.mp3;*.wav;*.ogg|Tüm Dosyalar|*.*"
                        };
                        if (dlg.ShowDialog(this) == true) chosenPath = dlg.FileName;
                        else break;
                    }
                    else if (!string.IsNullOrWhiteSpace(directFilePath))
                    {
                        var trimmedFp = directFilePath.Trim();
                        if (!trimmedFp.StartsWith(@"\\", StringComparison.Ordinal) && !trimmedFp.StartsWith("//", StringComparison.Ordinal)
                            && Path.IsPathFullyQualified(trimmedFp)
                            && AllowedLocalMediaExts.Contains(Path.GetExtension(trimmedFp))
                            && File.Exists(trimmedFp))
                        {
                            chosenPath = trimmedFp;
                        }
                    }

                    string mediaSrc;
                    string mediaName;
                    string? savedLocalPath = null;
                    if (!string.IsNullOrWhiteSpace(chosenPath) && File.Exists(chosenPath))
                    {
                        _localMediaGuid = Guid.NewGuid().ToString("N");
                        _localMediaFilePath = chosenPath;
                        _activeExternalStreamUrl = "";
                        savedLocalPath = chosenPath;
                        mediaSrc = $"{PlayerOrigin}localmedia/{_localMediaGuid}{Path.GetExtension(chosenPath)}";
                        mediaName = string.IsNullOrWhiteSpace(streamTitle) ? Path.GetFileNameWithoutExtension(chosenPath) : streamTitle;
                    }
                    else if (IsSafeExternalHttpUrl(streamUrl))
                    {
                        _localMediaGuid = null;
                        _localMediaFilePath = null;
                        _activeExternalStreamUrl = streamUrl;
                        mediaSrc = streamUrl;
                        mediaName = string.IsNullOrWhiteSpace(streamTitle) ? "Canlı Akış / Video" : streamTitle;
                    }
                    else
                    {
                        PostToUi(new { type = "toast", text = "Geçerli bir video dosyası veya http/https akış adresi gerekli." });
                        break;
                    }

                    var playerUrl = $"{PlayerOrigin}local_player.html?src={Uri.EscapeDataString(mediaSrc)}&name={Uri.EscapeDataString(mediaName)}{(forceHls ? "&hls=1" : "")}";
                    _activePlatform = "local";
                    _stageVisible = true;
                    _modalOverlayActive = false;
                    _theaterMode = false;
                    _urlBarExpanded = false;
                    _chatVisible = true;
                    _lastAutoRoomUrl = playerUrl;
                    UpdateLayoutState();
                    PlatformWebView.CoreWebView2?.Navigate(playerUrl);
                    PostToUi(new { type = "local_opened", url = savedLocalPath ?? streamUrl, title = mediaName, isLocalFile = savedLocalPath != null });
                    PostToChat(new { type = "movie_detected", provider = "local", title = mediaName, url = mediaSrc });
                    if (!string.IsNullOrEmpty(_roomId) && _roomIsHost && !string.IsNullOrEmpty(_activeExternalStreamUrl))
                    {
                        _lastSyncedRoomMediaUrl = _activeExternalStreamUrl;
                        _ = SendRoomSyncActionAsync(new Dictionary<string, object?>
                        {
                            ["type"] = "change_media",
                            ["media"] = new { url = _activeExternalStreamUrl, title = mediaName, provider = "local" }
                        });
                    }
                    break;
                case "toggle_dev_console":
                    ToggleDevConsole();
                    break;
                case "dev_telemetry":
                    DevConsoleService.Instance.Record(
                        root.TryGetProperty("level", out var udlEl) ? (udlEl.GetString() ?? "BİLGİ") : "BİLGİ",
                        root.TryGetProperty("category", out var udcEl) ? (udcEl.GetString() ?? "UI") : "UI",
                        root.TryGetProperty("title", out var udtEl) ? (udtEl.GetString() ?? "") : "",
                        root.TryGetProperty("details", out var uddEl) ? (uddEl.GetString() ?? "") : "");
                    break;
                case "fetch_livetv_catalog":
                    var ltvQ = root.TryGetProperty("query", out var lqEl) ? (lqEl.GetString() ?? "") : "";
                    int ltvPage = root.TryGetProperty("page", out var lpEl) && lpEl.TryGetInt32(out var lpV) ? lpV : 1;
                    int ltvLimit = root.TryGetProperty("limit", out var llEl) && llEl.TryGetInt32(out var llV) ? llV : 60;
                    var ltvRes = await WatchlivoCatalogResolver.FetchLiveTvCatalogAsync(ltvQ, ltvPage, ltvLimit, WlGetJsonAsync);
                    if (reqId != null) PostToUi(new { type = "rpc_reply", reqId, data = ltvRes });
                    break;
            }
        }
        catch (Exception ex)
        {
            App.LogError("OnUiMessageReceived", ex);
            if (reqId != null) PostToUi(new { type = "rpc_reply", reqId, data = new { ok = false, error = ex.Message } });
        }
    }

    // ==================== REAL-TIME ROOM SYNC ENGINE ====================
    private bool CanControlPlayback() =>
        string.IsNullOrEmpty(_roomId)
        || _roomIsHost
        || _roomIsCoHost
        || string.Equals(_roomPlayMode, "cohost", StringComparison.OrdinalIgnoreCase);

    private void NotifyViewerLocked()
    {
        if ((DateTime.UtcNow - _lastLockToastUtc).TotalMilliseconds < 2500) return;
        _lastLockToastUtc = DateTime.UtcNow;
        PostToUi(new { type = "toast", text = "Kontrol sadece oda kurucusunda" });
    }

    private void RefreshControlPermissionUi()
    {
        bool inRm = !string.IsNullOrEmpty(_roomId);
        bool canCtrl = CanControlPlayback();
        PostToPlatform(new { type = "room_control_state", inRoom = inRm, canControl = canCtrl });
        PostToUi(new { type = "room_control_state", inRoom = inRm, canControl = canCtrl, isHost = _roomIsHost, isCoHost = _roomIsCoHost, playMode = _roomPlayMode, voipMode = _roomVoipMode, snapshot = _lastRoomSnapshot });
        PostToChat(new { type = "room_control_state", inRoom = inRm, canControl = canCtrl, isHost = _roomIsHost, isCoHost = _roomIsCoHost, playMode = _roomPlayMode });
        var core = PlatformWebView.CoreWebView2;
        if (core != null)
        {
            try { core.Settings.AreDefaultContextMenusEnabled = canCtrl || !inRm; } catch { }
            var src = core.Source ?? "";
            if (!src.StartsWith(PlayerOrigin, StringComparison.OrdinalIgnoreCase))
                _ = core.ExecuteScriptAsync($"window.__wlSetViewerLocked && window.__wlSetViewerLocked({(!canCtrl ? "true" : "false")})");
        }
    }

    private void UpdateClockOffset(double serverTimeSec, double t0Sec, double t1Sec)
    {
        if (serverTimeSec <= 0 || t1Sec < t0Sec) return;
        double rtt = t1Sec - t0Sec;
        if (rtt > 6.0) return;
        double estOffset = serverTimeSec - (t0Sec + rtt * 0.5);
        if (_clockSamples == 0 || rtt <= _bestClockRttSec * 1.15)
        {
            _bestClockRttSec = Math.Min(_bestClockRttSec, rtt);
            _clockOffsetSec = _clockSamples == 0 ? estOffset : (_clockOffsetSec * 0.6 + estOffset * 0.4);
            _clockSamples++;
        }
    }

    private double ClockNow() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0 + _clockOffsetSec;

    private double ComputeExpectedMediaTime(JsonElement media)
    {
        if (media.ValueKind != JsonValueKind.Object) return -1;
        bool playing = (media.TryGetProperty("playing", out var plEl) && plEl.ValueKind == JsonValueKind.True)
            || (media.TryGetProperty("meshStateStatus", out var msEl) && string.Equals(msEl.GetString(), "PLAYING", StringComparison.OrdinalIgnoreCase));
        double pos = -1;
        if (media.TryGetProperty("meshStatePosition", out var msp) && msp.TryGetDouble(out var d1)) pos = d1;
        else if (media.TryGetProperty("currentTime", out var ctEl) && ctEl.TryGetDouble(out var d2)) pos = d2;
        else if (media.TryGetProperty("liveTime", out var ltEl) && ltEl.TryGetDouble(out var d3)) pos = d3;
        if (pos < 0) return -1;
        if (!playing) return Math.Max(0.0, pos);
        double rawT0 = 0;
        if (media.TryGetProperty("meshStateTime", out var mst) && mst.TryGetDouble(out var t1)) rawT0 = t1;
        else if (media.TryGetProperty("updatedAt", out var uaEl) && uaEl.TryGetDouble(out var t2)) rawT0 = t2;
        if (rawT0 <= 0)
            return media.TryGetProperty("liveTime", out var lt2) && lt2.TryGetDouble(out var d4) ? Math.Max(0.0, d4) : Math.Max(0.0, pos);
        double t0 = rawT0 > 1e11 ? rawT0 / 1000.0 : rawT0;
        double speed = 1.0;
        if (media.TryGetProperty("meshStatePlaybackSpeed", out var spdEl) && spdEl.TryGetDouble(out var sp1) && sp1 > 0 && sp1 <= 4.0) speed = sp1;
        else if (media.TryGetProperty("rate", out var rtEl) && rtEl.TryGetDouble(out var sp2) && sp2 > 0 && sp2 <= 4.0) speed = sp2;
        return Math.Max(0.0, pos + Math.Max(0.0, ClockNow() - t0) * speed);
    }

    private async Task LeaveActiveRoomAsync()
    {
        if (string.IsNullOrEmpty(_roomId)) return;
        _roomEpoch++;
        _lobbyPendingNotified = false;
        var rid = _roomId;
        var cid = _roomClientId;
        var ctok = _roomClientToken;
        var uname = _wlUserName;
        _roomId = ""; _roomTitle = ""; _roomClientId = ""; _roomClientToken = ""; _roomSyncToken = ""; _roomRev = 0;
        _roomIsHost = false; _roomIsCoHost = false; _roomPlayMode = "leader"; _roomVoipMode = "all"; _roomHostId = "";
        _chatMicActive = false;
        _lastRoomSnapshot = null;
        _lastParticipantCount = -1;
        _clockSamples = 0; _clockOffsetSec = 0; _bestClockRttSec = double.PositiveInfinity; _lastHardSeekUtc = DateTime.MinValue;
        _camRelaySinceTs = 0; _hasRemoteCamPeers = false; _activeCamPeers.Clear();
        _seenReactionIds.Clear();
        _seenReactionOrder.Clear();
        StopRoomWebSocket();
        _roomSyncTimer.Stop();
        _camPollTimer.Stop();
        if (_camActive)
        {
            _camActive = false;
            _selfCamDataUri = "";
            PostToUi(new { type = "cam_state", active = false });
            PostToUi(new { type = "cam_set_enabled", enabled = false });
            PostToPlatform(new { type = "cam_state", active = false });
        }
        if (PlatformWebView.CoreWebView2 != null)
            _ = PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlSyncCamPeers && window.__wlSyncCamPeers([]); window.__wlRemoveCamBubble && window.__wlRemoveCamBubble('__self__');");
        RefreshControlPermissionUi();
        PostToChat(new { type = "room_reset" });
        try
        {
            var body = JsonSerializer.Serialize(new { type = "leave", clientId = cid, clientToken = ctok, username = uname });
            await CallWatchlivoApiAsync("POST", $"/api/rooms/{Uri.EscapeDataString(rid)}/sync", body);
        }
        catch { }
    }

    private async Task<object> SendRoomSyncActionAsync(Dictionary<string, object?> payload)
    {
        if (string.IsNullOrEmpty(_roomId))
            return new { ok = false, error = "Aktif oda yok." };
        int epoch = _roomEpoch;
        var targetRoom = _roomId;
        payload["clientId"] = _roomClientId;
        payload["clientToken"] = _roomClientToken;
        if (!string.IsNullOrEmpty(_roomSyncToken)) payload["syncToken"] = _roomSyncToken;
        payload["username"] = _wlUserName;
        if (!string.IsNullOrEmpty(_wlUserUid)) payload["uid"] = _wlUserUid;
        double t0 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
        var res = await CallWatchlivoApiAsync("POST", $"/api/rooms/{Uri.EscapeDataString(targetRoom)}/sync", JsonSerializer.Serialize(payload));
        double t1 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
        ApplyRoomSyncResponse(res, epoch, t0, t1);
        return new { ok = res.Ok, status = res.Status, data = res.Data, error = res.Error };
    }

    private async Task SyncLocalPlaybackActionToRoomAsync(string action)
    {
        if (string.IsNullOrEmpty(_roomId) || PlatformWebView.CoreWebView2 == null || !CanControlPlayback()) return;
        try
        {
            await Task.Delay(140);
            var raw = await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlGetVideoState && window.__wlGetVideoState()");
            if (string.IsNullOrWhiteSpace(raw) || raw == "null") return;
            using var doc = JsonDocument.Parse(raw);
            var st = doc.RootElement;
            if (!(st.TryGetProperty("hasVideo", out var hv) && hv.GetBoolean())) return;
            if (action == "rate")
            {
                double rate = st.TryGetProperty("playbackRate", out var pr) && pr.TryGetDouble(out var dPr) ? dPr : 1.0;
                await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "rate", ["rate"] = rate });
                return;
            }
            double cur = st.TryGetProperty("currentTime", out var ct) && ct.TryGetDouble(out var dCt) ? dCt : 0;
            bool paused = st.TryGetProperty("paused", out var pa) && pa.GetBoolean();
            string srvType = action is "seek" or "skip" ? "seek" : (paused ? "pause" : "play");
            await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = srvType, ["currentTime"] = Math.Max(0, cur) });
        }
        catch { }
    }

    private async Task PollActiveRoomSyncAsync()
    {
        if (_isSyncingRoom || string.IsNullOrEmpty(_roomId)) return;
        _isSyncingRoom = true;
        int epoch = _roomEpoch;
        var targetRoom = _roomId;
        try
        {
            var body = JsonSerializer.Serialize(new
            {
                type = "poll",
                clientId = _roomClientId,
                clientToken = _roomClientToken,
                syncToken = _roomSyncToken,
                username = _wlUserName,
                uid = _wlUserUid,
                sinceRev = _roomRev
            });
            double t0 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
            var res = await CallWatchlivoApiAsync("POST", $"/api/rooms/{Uri.EscapeDataString(targetRoom)}/sync", body);
            double t1 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
            ApplyRoomSyncResponse(res, epoch, t0, t1);
        }
        catch (Exception ex) { App.LogError("PollActiveRoomSyncAsync", ex); }
        finally { _isSyncingRoom = false; }
    }

    private static bool IsDirectStreamUrl(string url) =>
        Regex.IsMatch(url ?? "", @"^https?://.+\.(m3u8|mp4|webm|mkv|mov|m4v)(\?.*)?$", RegexOptions.IgnoreCase);

    private void ClearRoomStateOnTermination(string toastMsg)
    {
        _roomEpoch++;
        _lobbyPendingNotified = false;
        _roomId = ""; _roomTitle = ""; _roomClientId = ""; _roomClientToken = ""; _roomSyncToken = ""; _roomRev = 0;
        _roomIsHost = false; _roomIsCoHost = false; _roomPlayMode = "leader"; _roomVoipMode = "all"; _roomHostId = "";
        _chatMicActive = false;
        _lastRoomSnapshot = null;
        _lastParticipantCount = -1;
        _clockSamples = 0; _clockOffsetSec = 0; _bestClockRttSec = double.PositiveInfinity;
        _camRelaySinceTs = 0; _hasRemoteCamPeers = false; _activeCamPeers.Clear();
        _seenReactionIds.Clear();
        _seenReactionOrder.Clear();
        StopRoomWebSocket();
        _roomSyncTimer.Stop();
        _camPollTimer.Stop();
        _catalogLoadSeq++;
        _activeCatalogRes = null;
        _activeCatalogUrl = "";
        _localMediaGuid = null;
        _localMediaFilePath = null;
        _activeExternalStreamUrl = "";
        _lastAutoRoomUrl = "";
        _lastReportedTitle = "";
        _lastSyncedRoomMediaUrl = "";
        _stageVisible = false;
        _urlBarExpanded = false;
        _modalOverlayActive = false;
        if (_camActive)
        {
            _camActive = false; _selfCamDataUri = "";
            PostToUi(new { type = "cam_state", active = false });
            PostToUi(new { type = "cam_set_enabled", enabled = false });
            PostToPlatform(new { type = "cam_state", active = false });
        }
        if (_theaterMode) SetTheaterMode(false);
        _chatVisible = false;
        try { PlatformWebView.CoreWebView2?.ExecuteScriptAsync("window.__wlSyncCamPeers && window.__wlSyncCamPeers([]); window.__wlRemoveCamBubble && window.__wlRemoveCamBubble('__self__');"); } catch { }
        try { PlatformWebView.CoreWebView2?.Navigate("about:blank"); } catch { }
        RefreshControlPermissionUi();
        PostToUi(new { type = "room_closed", message = toastMsg });
        PostToChat(new { type = "room_reset" });
    }

    private void ApplyRoomSyncResponse(ApiCallResult res, int expectedEpoch, double reqT0Sec = 0, double reqT1Sec = 0)
    {
        if (expectedEpoch != _roomEpoch || string.IsNullOrEmpty(_roomId)) return;
        if (res.Data.ValueKind == JsonValueKind.Object)
        {
            var errData = res.Data;
            if (errData.TryGetProperty("roomClosed", out var rc) && rc.ValueKind == JsonValueKind.True)
            {
                ClearRoomStateOnTermination("Oda lider tarafından kapatıldı.");
                return;
            }
            if (errData.TryGetProperty("roomNotFound", out var rnf) && rnf.ValueKind == JsonValueKind.True)
            {
                ClearRoomStateOnTermination("Oda kapandı veya artık mevcut değil.");
                return;
            }
            if ((errData.TryGetProperty("kicked", out var kk) && kk.ValueKind == JsonValueKind.True)
                || (errData.TryGetProperty("banned", out var bn) && bn.ValueKind == JsonValueKind.True))
            {
                ClearRoomStateOnTermination("Odadan çıkarıldınız.");
                return;
            }
            if (res.Status == 403 && errData.TryGetProperty("error", out var errCodeEl) && errCodeEl.ValueKind == JsonValueKind.String)
            {
                var errCode = errCodeEl.GetString() ?? "";
                if (errCode == "room_locked")
                {
                    ClearRoomStateOnTermination("Oda kilitli.");
                    return;
                }
                if (errCode == "friends_only")
                {
                    ClearRoomStateOnTermination("Bu oda sadece arkadaşlara açık.");
                    return;
                }
                if (errCode == "password_required")
                {
                    ClearRoomStateOnTermination("Bu oda için şifre gerekiyor.");
                    return;
                }
                if (errCode == "lobby_rejected")
                {
                    ClearRoomStateOnTermination("Giriş isteğiniz oda sahibi tarafından reddedildi.");
                    return;
                }
                if (errCode == "lobby_pending")
                {
                    if (!_lobbyPendingNotified)
                    {
                        _lobbyPendingNotified = true;
                        PostToUi(new { type = "toast", text = "Oda sahibinin giriş onayı bekleniyor..." });
                    }
                    return;
                }
            }
        }
        if (res.Status == 410 || res.Status == 404)
        {
            ClearRoomStateOnTermination(res.Status == 410 ? "Oda lider tarafından kapatıldı." : "Oda kapandı veya artık mevcut değil.");
            return;
        }
        if (!res.Ok || res.Data.ValueKind != JsonValueKind.Object) return;
        if (_lobbyPendingNotified)
        {
            _lobbyPendingNotified = false;
            if (!_roomWsConnected && !string.IsNullOrEmpty(_roomId))
                StartRoomWebSocket(_roomId, _roomEpoch);
        }
        var d = res.Data;
        double srvT = 0;
        if (d.TryGetProperty("serverTime", out var srvEl) && srvEl.TryGetDouble(out var srvT1) && srvT1 > 0) srvT = srvT1;
        int prevRev = _roomRev;
        var roomObj = d.TryGetProperty("room", out var rmEl) && rmEl.ValueKind == JsonValueKind.Object ? rmEl : d;
        if (srvT <= 0 && roomObj.TryGetProperty("serverNow", out var snEl) && snEl.TryGetDouble(out var srvT2) && srvT2 > 0) srvT = srvT2;
        if (srvT <= 0 && d.TryGetProperty("serverNow", out var snEl2) && snEl2.TryGetDouble(out var srvT3) && srvT3 > 0) srvT = srvT3;
        if (srvT > 1e12) srvT /= 1000.0;
        if (reqT1Sec > 0 && srvT > 0)
            UpdateClockOffset(srvT, reqT0Sec, reqT1Sec);
        if (d.TryGetProperty("clientId", out var cidEl) && !string.IsNullOrEmpty(cidEl.GetString())) _roomClientId = cidEl.GetString()!;
        if (d.TryGetProperty("clientToken", out var ctEl) && !string.IsNullOrEmpty(ctEl.GetString())) _roomClientToken = ctEl.GetString()!;
        if (roomObj.TryGetProperty("syncToken", out var stEl) && !string.IsNullOrEmpty(stEl.GetString())) _roomSyncToken = stEl.GetString()!;
        else if (d.TryGetProperty("syncToken", out var stEl2) && !string.IsNullOrEmpty(stEl2.GetString())) _roomSyncToken = stEl2.GetString()!;
        if (roomObj.TryGetProperty("rev", out var revEl) && revEl.TryGetInt32(out var rev)) _roomRev = Math.Max(_roomRev, rev);
        else if (d.TryGetProperty("rev", out var revEl2) && revEl2.TryGetInt32(out var rev2)) _roomRev = Math.Max(_roomRev, rev2);

        if (roomObj.TryGetProperty("name", out var rNmEl) && !string.IsNullOrWhiteSpace(rNmEl.GetString()))
            _roomTitle = rNmEl.GetString()!;
        if (roomObj.TryGetProperty("host_id", out var hIdEl) && !string.IsNullOrEmpty(hIdEl.GetString()))
            _roomHostId = hIdEl.GetString()!;

        bool prevHost = _roomIsHost, prevCoHost = _roomIsCoHost;
        string prevPlayMode = _roomPlayMode;

        bool nextIsHost = false;
        if (roomObj.TryGetProperty("isHost", out var ihEl) && (ihEl.ValueKind == JsonValueKind.True || ihEl.ValueKind == JsonValueKind.False))
            nextIsHost = ihEl.GetBoolean();
        else if (!string.IsNullOrEmpty(_roomHostId) && !string.IsNullOrEmpty(_roomClientId))
            nextIsHost = string.Equals(_roomHostId, _roomClientId, StringComparison.Ordinal);

        if (roomObj.TryGetProperty("playMode", out var pmEl) && !string.IsNullOrEmpty(pmEl.GetString()))
            _roomPlayMode = pmEl.GetString()!;
        if (roomObj.TryGetProperty("voipMode", out var vmEl) && !string.IsNullOrEmpty(vmEl.GetString()))
            _roomVoipMode = vmEl.GetString()!;

        bool cohostFound = false;
        _activeCamPeers.Clear();
        if (roomObj.TryGetProperty("participants", out var partsEl) && partsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var p in partsEl.EnumerateArray())
            {
                if (p.ValueKind != JsonValueKind.Object) continue;
                var pid = p.TryGetProperty("id", out var pidEl) ? (pidEl.GetString() ?? "") : "";
                var pname = p.TryGetProperty("name", out var pnmEl) ? (pnmEl.GetString() ?? "Katılımcı") : "Katılımcı";
                if (!string.IsNullOrEmpty(pid) && pid == _roomClientId)
                {
                    cohostFound = p.TryGetProperty("isCoHost", out var ich) && ich.ValueKind == JsonValueKind.True;
                    if (p.TryGetProperty("isHost", out var pih) && (pih.ValueKind == JsonValueKind.True || pih.ValueKind == JsonValueKind.False))
                        nextIsHost = pih.GetBoolean();
                }
                else if (!string.IsNullOrEmpty(pid)
                         && ((p.TryGetProperty("cam", out var pCam) && pCam.ValueKind == JsonValueKind.True)
                             || (p.TryGetProperty("screen", out var pScr) && pScr.ValueKind == JsonValueKind.True)))
                {
                    _activeCamPeers[pid] = pname;
                }
            }
            int pCnt = partsEl.GetArrayLength();
            if (pCnt != _lastParticipantCount || _roomRev != prevRev || prevRev == 0)
            {
                _lastParticipantCount = pCnt;
                PostToUi(new { type = "room_participants_count", count = pCnt, roomId = _roomId, participants = partsEl });
            }
        }
        _roomIsHost = nextIsHost;
        _roomIsCoHost = cohostFound;
        bool prevHasRemoteCam = _hasRemoteCamPeers;
        _hasRemoteCamPeers = _activeCamPeers.Count > 0;
        if (_hasRemoteCamPeers && !_camPollTimer.IsEnabled && WindowState != WindowState.Minimized) _camPollTimer.Start();
        else if ((!_hasRemoteCamPeers || WindowState == WindowState.Minimized) && _camPollTimer.IsEnabled) _camPollTimer.Stop();
        if (_hasRemoteCamPeers && !prevHasRemoteCam) _ = PollCameraRelayFramesAsync();

        var peerIdsJson = JsonSerializer.Serialize(_activeCamPeers.Keys.ToArray());
        if (PlatformWebView.CoreWebView2 != null)
            _ = PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlSyncCamPeers && window.__wlSyncCamPeers({peerIdsJson})");

        _lastRoomSnapshot = roomObj.Clone();
        if (prevHost != _roomIsHost || prevCoHost != _roomIsCoHost || !string.Equals(prevPlayMode, _roomPlayMode, StringComparison.Ordinal) || prevRev == 0)
            RefreshControlPermissionUi();

        bool unchanged = d.TryGetProperty("unchanged", out var uncEl) && uncEl.ValueKind == JsonValueKind.True;
        if (!unchanged || _roomRev != prevRev || prevRev == 0)
        {
            PostToUi(new { type = "room_state_sync", roomId = _roomId, clientId = _roomClientId, isHost = _roomIsHost, isCoHost = _roomIsCoHost, playMode = _roomPlayMode, voipMode = _roomVoipMode, canControl = CanControlPlayback(), data = roomObj });
            PostToChat(new
            {
                type = "room_state_sync",
                roomId = _roomId,
                clientId = _roomClientId,
                isHost = _roomIsHost,
                isCoHost = _roomIsCoHost,
                playMode = _roomPlayMode,
                voipMode = _roomVoipMode,
                canControl = CanControlPlayback(),
                data = roomObj
            });
        }

        // Float remote reactions right over the video stage & chat (never pollute chat text!)
        if (roomObj.TryGetProperty("events", out var evsEl) && evsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var evItem in evsEl.EnumerateArray())
            {
                if (evItem.TryGetProperty("type", out var et) && et.GetString() == "reaction")
                {
                    var evId = evItem.TryGetProperty("id", out var eid) ? (eid.GetString() ?? "") : "";
                    var evCid = evItem.TryGetProperty("cid", out var ecid) ? (ecid.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(evId) && _seenReactionIds.Add(evId))
                    {
                        _seenReactionOrder.Enqueue(evId);
                        while (_seenReactionOrder.Count > 500) _seenReactionIds.Remove(_seenReactionOrder.Dequeue());
                        if (prevRev > 0 && evCid != _roomClientId)
                        {
                            var em = evItem.TryGetProperty("emoji", out var eem) ? (eem.GetString() ?? "🔥") : "🔥";
                            var by = evItem.TryGetProperty("user", out var eu) ? (eu.GetString() ?? "")
                                   : evItem.TryGetProperty("username", out var eun) ? (eun.GetString() ?? "")
                                   : evItem.TryGetProperty("by", out var eby) ? (eby.GetString() ?? "") : "";
                            _ = TriggerVideoReactionAsync(em, by);
                            PostToChat(new { type = "remote_reaction", emoji = em, user = by });
                        }
                    }
                }
            }
        }

        // Follow room media changes for viewers, and also on initial room join (even for creator/host if Desktop isn't already playing it)
        if (roomObj.TryGetProperty("media", out var mediaEl) && mediaEl.ValueKind == JsonValueKind.Object)
        {
            var rawRemoteUrl = mediaEl.TryGetProperty("url", out var rUrlEl) ? (rUrlEl.GetString() ?? "") : "";
            if (string.IsNullOrWhiteSpace(rawRemoteUrl) && mediaEl.TryGetProperty("sourceUrl", out var rSrcEl))
                rawRemoteUrl = rSrcEl.GetString() ?? "";
            if (string.IsNullOrWhiteSpace(rawRemoteUrl) && mediaEl.TryGetProperty("embedUrl", out var rEmbEl))
                rawRemoteUrl = rEmbEl.GetString() ?? "";
            var remoteTitle = mediaEl.TryGetProperty("title", out var rTitEl) ? (rTitEl.GetString() ?? _roomTitle) : _roomTitle;
            var remoteProvider = mediaEl.TryGetProperty("provider", out var rProvEl) ? (rProvEl.GetString() ?? "") : "";
            var remoteCatProv = mediaEl.TryGetProperty("catalogProvider", out var rCpEl) ? (rCpEl.GetString() ?? "") : "";
            var remoteStreamType = mediaEl.TryGetProperty("streamType", out var rStEl) ? (rStEl.GetString() ?? "") : "";
            var remoteVidId = mediaEl.TryGetProperty("videoId", out var rVidEl) ? (rVidEl.GetString() ?? "") : "";
            if (string.IsNullOrWhiteSpace(rawRemoteUrl) && string.Equals(remoteProvider, "youtube", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(remoteVidId))
                rawRemoteUrl = "https://www.youtube.com/watch?v=" + remoteVidId.Trim();
            var remoteUrl = WatchlivoCatalogResolver.NormalizeWatchlivoUrl(rawRemoteUrl);
            var remoteTmdb = mediaEl.TryGetProperty("tmdbId", out var rTmdbEl) ? (rTmdbEl.GetString() ?? "") : "";
            bool hasInlineTracks = (mediaEl.TryGetProperty("audioTracks", out var atEl) && atEl.ValueKind == JsonValueKind.Array && atEl.GetArrayLength() > 0)
                || (mediaEl.TryGetProperty("servers", out var svEl) && svEl.ValueKind == JsonValueKind.Array && svEl.GetArrayLength() > 0);
            bool isDirectStream = IsDirectCatalogStreamUrl(remoteUrl);
            bool isCatWatch = IsCatalogWatchUrl(remoteUrl);
            bool isCatalogProvider = string.Equals(remoteStreamType, "hls", StringComparison.OrdinalIgnoreCase)
                || string.Equals(remoteStreamType, "mp4", StringComparison.OrdinalIgnoreCase)
                || remoteCatProv.Equals("cinema", StringComparison.OrdinalIgnoreCase)
                || remoteCatProv.Equals("watchlivo", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("hls", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("cinema", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("series", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("watchlivo", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("dizipal", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("sinemacc", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("diziyou", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("hdfilm", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("turkce", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("anime", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("movie", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("tv", StringComparison.OrdinalIgnoreCase)
                || remoteProvider.Equals("catalog", StringComparison.OrdinalIgnoreCase);
            bool onRoomMediaNow = !string.IsNullOrEmpty(remoteUrl)
                && (string.Equals(_activeCatalogUrl, remoteUrl, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(_activeExternalStreamUrl, remoteUrl, StringComparison.OrdinalIgnoreCase));
            bool hasNewRemoteUrl = !string.IsNullOrWhiteSpace(remoteUrl) && !string.Equals(remoteUrl, _lastSyncedRoomMediaUrl, StringComparison.OrdinalIgnoreCase);
            bool isExplicitBrowseOnly = Regex.IsMatch(remoteUrl, @"^https?://(?:www\.)?netflix\.com/(?:browse|login|profiles)/?$", RegexOptions.IgnoreCase);

            bool canFollowNow = !CanControlPlayback()
                || (prevRev == 0 && !onRoomMediaNow)
                || (!string.IsNullOrEmpty(_roomPlayMode) && string.Equals(_roomPlayMode, "cohost", StringComparison.OrdinalIgnoreCase) && hasNewRemoteUrl && !onRoomMediaNow);
            if (canFollowNow)
            {
                bool navigatedNow = false;
                if (!string.IsNullOrWhiteSpace(remoteUrl) && IsSafeExternalHttpUrl(remoteUrl) && hasNewRemoteUrl
                    && !(isExplicitBrowseOnly && (!string.IsNullOrWhiteSpace(remoteTmdb) || hasInlineTracks || isCatalogProvider)))
                {
                    _lastSyncedRoomMediaUrl = remoteUrl;
                    var curUrl = !string.IsNullOrEmpty(_activeCatalogUrl)
                        ? _activeCatalogUrl
                        : (!string.IsNullOrEmpty(_activeExternalStreamUrl) ? _activeExternalStreamUrl : (PlatformWebView.CoreWebView2?.Source ?? ""));

                    if (!string.Equals(curUrl, remoteUrl, StringComparison.OrdinalIgnoreCase))
                    {
                        navigatedNow = true;
                        if (isDirectStream || isCatWatch || hasInlineTracks || isCatalogProvider)
                        {
                            _ = FollowRemoteCatalogMediaAsync(mediaEl.Clone(), remoteUrl, remoteTitle, string.IsNullOrWhiteSpace(remoteProvider) ? "watchlivo" : remoteProvider);
                        }
                        else if (IsDirectStreamUrl(remoteUrl) || string.Equals(remoteProvider, "local", StringComparison.OrdinalIgnoreCase))
                        {
                            _activePlatform = "local";
                            _activeExternalStreamUrl = remoteUrl;
                            string hlsFlag = !Regex.IsMatch(remoteUrl, @"\.(mp4|webm|mkv|mov|m4v|mp3|wav|ogg)(\?.*)?$", RegexOptions.IgnoreCase) ? "&hls=1" : "";
                            PlatformWebView.CoreWebView2?.Navigate($"{PlayerOrigin}local_player.html?src={Uri.EscapeDataString(remoteUrl)}&name={Uri.EscapeDataString(remoteTitle)}{hlsFlag}");
                            PostToUi(new { type = "platform_nav", provider = _activePlatform, url = remoteUrl, title = remoteTitle });
                        }
                        else
                        {
                            _activePlatform = DetectProviderFromUrl(remoteUrl, string.IsNullOrWhiteSpace(remoteProvider) ? "web" : remoteProvider);
                            _activeExternalStreamUrl = "";
                            _skipCatalogInterceptUntilUtc = DateTime.UtcNow.AddSeconds(15);
                            PlatformWebView.CoreWebView2?.Navigate(remoteUrl);
                            PostToUi(new { type = "platform_nav", provider = _activePlatform, url = remoteUrl, title = remoteTitle });
                        }
                    }
                }
                else if (prevRev == 0 && !onRoomMediaNow && string.IsNullOrWhiteSpace(remoteUrl) && !string.IsNullOrWhiteSpace(remoteTmdb))
                {
                    navigatedNow = true;
                    var syntheticResolve = $"{WatchlivoOrigin}/api/rave/resolve-catalog?tmdbId={Uri.EscapeDataString(remoteTmdb)}&title={Uri.EscapeDataString(remoteTitle)}&provider={Uri.EscapeDataString(string.IsNullOrWhiteSpace(remoteProvider) ? "cinema" : remoteProvider)}";
                    _ = FollowRemoteCatalogMediaAsync(mediaEl.Clone(), syntheticResolve, remoteTitle, remoteProvider);
                }
                if (!navigatedNow && (!CanControlPlayback() || (prevRev == 0 && !onRoomMediaNow)))
                    _ = ApplyRemotePlaybackDriftAsync(mediaEl);
            }
        }
    }

    private async Task TriggerVideoReactionAsync(string emoji, string senderName)
    {
        if (PlatformWebView.CoreWebView2 == null) return;
        try
        {
            await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlFloatReaction && window.__wlFloatReaction({JsonSerializer.Serialize(emoji)}, {JsonSerializer.Serialize(senderName)})");
        }
        catch { }
    }

    private async Task ApplyRemotePlaybackDriftAsync(JsonElement mediaEl, bool forceImmediateSeek = false)
    {
        if (_isApplyingDrift || !_stageVisible || PlatformWebView.CoreWebView2 == null) return;
        if (!forceImmediateSeek && (DateTime.UtcNow - _lastRemoteApplyUtc).TotalMilliseconds < 1200) return;
        _isApplyingDrift = true;
        try
        {
            bool remotePlaying = (mediaEl.TryGetProperty("playing", out var rp) && rp.ValueKind == JsonValueKind.True)
                || (mediaEl.TryGetProperty("meshStateStatus", out var ms) && string.Equals(ms.GetString(), "PLAYING", StringComparison.OrdinalIgnoreCase));
            double remoteTime = ComputeExpectedMediaTime(mediaEl);
            if (remoteTime < 0) return;
            double remoteRate = 1.0;
            if (mediaEl.TryGetProperty("meshStatePlaybackSpeed", out var msp) && msp.TryGetDouble(out var sp1) && sp1 > 0 && sp1 <= 4.0) remoteRate = sp1;
            else if (mediaEl.TryGetProperty("rate", out var rrt) && rrt.TryGetDouble(out var dRr) && dRr > 0 && dRr <= 4.0) remoteRate = dRr;
            remoteRate = Math.Clamp(remoteRate, 0.5, 2.0);

            var raw = await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlGetVideoState && window.__wlGetVideoState()");
            if (string.IsNullOrWhiteSpace(raw) || raw == "null") return;
            using var doc = JsonDocument.Parse(raw);
            var lv = doc.RootElement;
            if (!(lv.TryGetProperty("hasVideo", out var hv) && hv.GetBoolean())) return;
            if (lv.TryGetProperty("isAd", out var ia) && ia.GetBoolean()) return;
            bool isLive = lv.TryGetProperty("live", out var il) && il.GetBoolean();
            bool localPaused = lv.TryGetProperty("paused", out var lp) && lp.GetBoolean();
            double localTime = lv.TryGetProperty("currentTime", out var lt) ? lt.GetDouble() : 0;
            double localRate = lv.TryGetProperty("playbackRate", out var lr) ? lr.GetDouble() : 1.0;

            if (remotePlaying && localPaused)
            {
                _lastRemoteApplyUtc = DateTime.UtcNow;
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlControlVideo && window.__wlControlVideo('play', null)");
            }
            else if (!remotePlaying && !localPaused)
            {
                _lastRemoteApplyUtc = DateTime.UtcNow;
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlControlVideo && window.__wlControlVideo('pause', null)");
                if (!isLive && Math.Abs(localRate - remoteRate) > 0.005)
                    await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('rate', {remoteRate.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
            }
            if (isLive) return;

            double drift = remoteTime - localTime;
            double absDrift = Math.Abs(drift);
            if (forceImmediateSeek || (!remotePlaying && absDrift > 0.6) || (absDrift > 2.2 && (DateTime.UtcNow - _lastHardSeekUtc).TotalMilliseconds > 1200))
            {
                _lastRemoteApplyUtc = DateTime.UtcNow;
                _lastHardSeekUtc = DateTime.UtcNow;
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('seek', {remoteTime.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
                if (Math.Abs(localRate - remoteRate) > 0.005)
                    await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('rate', {remoteRate.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
            }
            else if (_preciseSync && remotePlaying && absDrift > 0.35)
            {
                double nudge = Math.Clamp(remoteRate * (drift > 0 ? 1.05 : 0.95), 0.5, 2.0);
                if (Math.Abs(localRate - nudge) > 0.005)
                    await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('rate', {nudge.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
            }
            else if (remotePlaying && Math.Abs(localRate - remoteRate) > 0.005)
            {
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlControlVideo && window.__wlControlVideo('rate', {remoteRate.ToString(System.Globalization.CultureInfo.InvariantCulture)})");
            }
        }
        catch { }
        finally { _isApplyingDrift = false; }
    }

    // ==================== WATCHLIVO API & SAFE M3U FETCH ====================
    private async Task<string> EnsureWatchlivoEdgeTokenAsync(bool forceRefresh = false)
    {
        if (!forceRefresh && !string.IsNullOrEmpty(_wlEdgeToken) && (DateTime.UtcNow - _wlTokenFetchedUtc).TotalMinutes < 25)
            return _wlEdgeToken;
        await _edgeTokenLock.WaitAsync();
        try
        {
            if (!forceRefresh && !string.IsNullOrEmpty(_wlEdgeToken) && (DateTime.UtcNow - _wlTokenFetchedUtc).TotalMinutes < 25)
                return _wlEdgeToken;
            using var req = new HttpRequestMessage(HttpMethod.Get, WatchlivoOrigin + "/");
            using var resp = await _subHttp.SendAsync(req);
            var html = await resp.Content.ReadAsStringAsync();
            var m = Regex.Match(html, @"name=""wl-edge-token""\s+content=""([^""]+)""");
            if (m.Success) { _wlEdgeToken = m.Groups[1].Value; _wlTokenFetchedUtc = DateTime.UtcNow; }
            else if (forceRefresh) { _wlEdgeToken = ""; }
        }
        catch (Exception ex) { App.LogError("EnsureWatchlivoEdgeTokenAsync", ex); }
        finally { _edgeTokenLock.Release(); }
        return _wlEdgeToken;
    }

    private void ToggleDevConsole()
    {
        if (!DevConsoleService.Instance.IsOwnerDevEnabled()) return;
        Dispatcher.InvokeAsync(() =>
        {
            if (_devConsoleWindow == null)
            {
                _devConsoleWindow = new DevConsoleWindow { Owner = this };
                _devConsoleWindow.Show();
                return;
            }
            if (_devConsoleWindow.IsVisible)
                _devConsoleWindow.Hide();
            else
            {
                _devConsoleWindow.RefreshContextHeader();
                _devConsoleWindow.Show();
                _devConsoleWindow.Activate();
            }
        });
    }

    private sealed record ApiCallResult(bool Ok, int Status, JsonElement Data, string? Error = null);

    private async Task<ApiCallResult> CallWatchlivoApiAsync(string method, string path, string? jsonBody)
    {
        var apiSw = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            if (!path.StartsWith('/')) path = "/" + path;
            var upperMethod = method.ToUpperInvariant();
            for (int attempt = 0; attempt < 2; attempt++)
            {
                var edgeTok = await EnsureWatchlivoEdgeTokenAsync(attempt == 1);
                using var req = new HttpRequestMessage(new HttpMethod(upperMethod), WatchlivoOrigin + path);
                req.Headers.TryAddWithoutValidation("Origin", WatchlivoOrigin);
                req.Headers.Referrer = new Uri(WatchlivoOrigin + "/");
                req.Headers.TryAddWithoutValidation("X-Watchlivo-Transport", "http-poll");
                if (!string.IsNullOrEmpty(edgeTok)) req.Headers.TryAddWithoutValidation("X-Watchlivo-Token", edgeTok);
                if (!string.IsNullOrWhiteSpace(_wlAuthToken)) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + _wlAuthToken.Trim());
                if (jsonBody != null && upperMethod is "POST" or "PUT" or "PATCH" or "DELETE")
                    req.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");

                using var resp = await _apiHttp.SendAsync(req);
                var raw = await resp.Content.ReadAsStringAsync();
                bool isEdgeRejection = (int)resp.StatusCode == 403 && (upperMethod == "GET" || raw.Contains("edge", StringComparison.OrdinalIgnoreCase) || raw.Contains("csrf", StringComparison.OrdinalIgnoreCase) || raw.Contains("token", StringComparison.OrdinalIgnoreCase));
                if (isEdgeRejection && attempt == 0) continue;

                apiSw.Stop();
                if (!resp.IsSuccessStatusCode && (int)resp.StatusCode >= 400 && !path.Contains("/sync"))
                    DevConsoleService.Instance.Record((int)resp.StatusCode >= 500 ? "HATA" : "UYARI", "API", $"HTTP {(int)resp.StatusCode}: {upperMethod} {path}", $"süre={apiSw.ElapsedMilliseconds}ms");
                else if (apiSw.ElapsedMilliseconds >= 3000)
                    DevConsoleService.Instance.Record("UYARI", "Performans", $"Yavaş API ({apiSw.ElapsedMilliseconds}ms): {path}", "");

                JsonElement parsed;
                try { using var doc = JsonDocument.Parse(raw); parsed = doc.RootElement.Clone(); }
                catch { parsed = JsonSerializer.SerializeToElement(new { raw }); }
                return new ApiCallResult(resp.IsSuccessStatusCode, (int)resp.StatusCode, parsed);
            }
            DevConsoleService.Instance.Record("HATA", "API/Yetki", $"403 Edge Token yenilenemedi: {path}", "");
            return new ApiCallResult(false, 403, default, "Watchlivo oturum anahtarı yenilenemedi.");
        }
        catch (Exception ex)
        {
            App.LogError("CallWatchlivoApiAsync", ex);
            DevConsoleService.Instance.Record("HATA", "API/Ağ", $"İstek hatası: {path}", ex.Message);
            return new ApiCallResult(false, 0, default, ex.Message);
        }
    }

    private async Task<string> EnsureTenorApiKeyAsync()
    {
        if (!string.IsNullOrEmpty(_tenorApiKey) && (DateTime.UtcNow - _tenorKeyFetchedUtc).TotalMinutes < 30)
            return _tenorApiKey;
        await _tenorKeyLock.WaitAsync();
        try
        {
            if (!string.IsNullOrEmpty(_tenorApiKey) && (DateTime.UtcNow - _tenorKeyFetchedUtc).TotalMinutes < 30)
                return _tenorApiKey;
            using var req = new HttpRequestMessage(HttpMethod.Get, "https://tenor.com/");
            req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36");
            using var resp = await _subHttp.SendAsync(req);
            if (resp.IsSuccessStatusCode)
            {
                var html = await resp.Content.ReadAsStringAsync();
                var m = Regex.Match(html, @"<script id=""data""[^>]*>([^<]+)</script>");
                if (m.Success)
                {
                    var jsonStr = Encoding.UTF8.GetString(Convert.FromBase64String(m.Groups[1].Value.Trim()));
                    using var doc = JsonDocument.Parse(jsonStr);
                    if (doc.RootElement.TryGetProperty("API_KEY", out var kEl) && !string.IsNullOrWhiteSpace(kEl.GetString()))
                    {
                        _tenorApiKey = kEl.GetString()!;
                        _tenorKeyFetchedUtc = DateTime.UtcNow;
                    }
                }
            }
        }
        catch { }
        finally { _tenorKeyLock.Release(); }
        return _tenorApiKey;
    }

    private async Task<List<object>> SearchGifsAsync(string query, string mode = "gif")
    {
        var list = new List<object>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool isImg = mode == "img";
        try
        {
            var key = await EnsureTenorApiKeyAsync();
            if (!string.IsNullOrEmpty(key))
            {
                var apiUrl = string.IsNullOrWhiteSpace(query)
                    ? $"https://g.tenor.com/v1/trending?key={Uri.EscapeDataString(key)}&limit=18&locale=tr_TR&media_filter=minimal"
                    : $"https://g.tenor.com/v1/search?q={Uri.EscapeDataString(query)}&key={Uri.EscapeDataString(key)}&limit=18&locale=tr_TR&media_filter=minimal";
                using var resp = await _cdnHttp.GetAsync(apiUrl);
                if (resp.IsSuccessStatusCode)
                {
                    var raw = await resp.Content.ReadAsStringAsync();
                    using var doc = JsonDocument.Parse(raw);
                    if (doc.RootElement.TryGetProperty("results", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var item in arr.EnumerateArray())
                        {
                            if (!item.TryGetProperty("media", out var mediaArr) || mediaArr.GetArrayLength() == 0) continue;
                            var m0 = mediaArr[0];
                            string mediaUrl = "";
                            string previewUrl = "";
                            if (m0.TryGetProperty("tinygif", out var tg))
                            {
                                if (tg.TryGetProperty("url", out var tgu)) mediaUrl = tgu.GetString() ?? "";
                                if (tg.TryGetProperty("preview", out var tgp)) previewUrl = tgp.GetString() ?? "";
                            }
                            if (string.IsNullOrEmpty(mediaUrl) && m0.TryGetProperty("gif", out var gf))
                            {
                                if (gf.TryGetProperty("url", out var gfu)) mediaUrl = gfu.GetString() ?? "";
                                if (string.IsNullOrEmpty(previewUrl) && gf.TryGetProperty("preview", out var gfp)) previewUrl = gfp.GetString() ?? "";
                            }
                            var chosen = (isImg && previewUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) ? previewUrl : mediaUrl;
                            // Animate GIF thumbnails in GIF tab; use static preview in Görsel tab
                            var thumb = isImg ? chosen : mediaUrl;
                            if (chosen.StartsWith("https://", StringComparison.OrdinalIgnoreCase) && seen.Add(chosen))
                            {
                                var title = item.TryGetProperty("content_description", out var cd) ? (cd.GetString() ?? "GIF") : "GIF";
                                list.Add(new { url = chosen, thumb, title, isImg });
                            }
                        }
                    }
                }
            }
        }
        catch { }

        if (list.Count == 0)
        {
            try
            {
                var slug = Regex.Replace(query ?? "", @"\s+", "-").Trim('-');
                var webUrl = string.IsNullOrWhiteSpace(slug)
                    ? "https://tenor.com/tr"
                    : $"https://tenor.com/tr/search/{Uri.EscapeDataString(slug)}-gifs";
                using var req = new HttpRequestMessage(HttpMethod.Get, webUrl);
                req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36");
                req.Headers.TryAddWithoutValidation("Accept-Language", "tr-TR,tr;q=0.9,en;q=0.8");
                using var resp = await _subHttp.SendAsync(req);
                if (resp.IsSuccessStatusCode)
                {
                    var html = await resp.Content.ReadAsStringAsync();
                    var matches = Regex.Matches(html, @"https://media\.tenor\.com/[A-Za-z0-9_-]+/[^""'\s<>\\]+\.(?:gif|png|jpg|webp)", RegexOptions.IgnoreCase);
                    foreach (Match m in matches)
                    {
                        var u = m.Value;
                        if (!isImg && !u.EndsWith(".gif", StringComparison.OrdinalIgnoreCase)) continue;
                        if (isImg && u.EndsWith(".gif", StringComparison.OrdinalIgnoreCase)) continue;
                        if (seen.Add(u))
                        {
                            list.Add(new { url = u, thumb = u, title = string.IsNullOrWhiteSpace(query) ? "Trend" : query, isImg });
                            if (list.Count >= 18) break;
                        }
                    }
                }
            }
            catch { }
        }
        return list;
    }

    private async Task<object> FetchM3uTextAsync(string url)
    {
        try
        {
            if (!IsSafeExternalHttpUrl(url))
                return new { ok = false, error = "Yalnızca geçerli genel http/https adresleri desteklenir." };

            var curUri = new Uri(url);
            for (int hop = 0; hop < 4; hop++)
            {
                var ips = await Dns.GetHostAddressesAsync(curUri.Host);
                if (ips.Length == 0 || ips.Any(IsPrivateOrLoopbackIp))
                    return new { ok = false, error = "Yerel ağ veya özel IP adreslerine erişim güvenlik nedeniyle engellendi." };

                using var req = new HttpRequestMessage(HttpMethod.Get, curUri);
                using var resp = await _safeFetchHttp.SendAsync(req, HttpCompletionOption.ResponseHeadersRead);
                if ((int)resp.StatusCode is >= 300 and <= 399 && resp.Headers.Location != null)
                {
                    curUri = resp.Headers.Location.IsAbsoluteUri ? resp.Headers.Location : new Uri(curUri, resp.Headers.Location);
                    if (!IsSafeExternalHttpUrl(curUri.ToString()))
                        return new { ok = false, error = "Güvensiz yönlendirme engellendi." };
                    continue;
                }
                if (!resp.IsSuccessStatusCode)
                    return new { ok = false, error = $"HTTP {(int)resp.StatusCode}" };

                using var ms = new MemoryStream();
                using var netStream = await resp.Content.ReadAsStreamAsync();
                await CopyLimitedAsync(netStream, ms, 2 * 1024 * 1024);
                var text = Encoding.UTF8.GetString(ms.ToArray());
                return new { ok = true, text };
            }
            return new { ok = false, error = "Çok fazla yönlendirme." };
        }
        catch (Exception ex)
        {
            App.LogError("FetchM3uTextAsync", ex);
            return new { ok = false, error = ex.Message };
        }
    }

    // ==================== PLATFORM NAVIGATION, TELEMETRY & COOKIES ====================
    private static bool DomainMatches(string? cookieDomain, string targetDomain)
    {
        var cd = (cookieDomain ?? "").TrimStart('.').ToLowerInvariant();
        var td = targetDomain.TrimStart('.').ToLowerInvariant();
        return cd == td || cd.EndsWith("." + td);
    }

    private static string DetectProviderFromUrl(string url, string fallback)
    {
        if (string.IsNullOrWhiteSpace(url)) return fallback;
        if (url.Contains("local_player.html", StringComparison.OrdinalIgnoreCase)) return "local";
        if (!Uri.TryCreate(url.Trim(), UriKind.Absolute, out var uri)) return fallback;
        var host = uri.Host.ToLowerInvariant();
        if (DomainMatches(host, "netflix.com")) return "netflix";
        if (DomainMatches(host, "disneyplus.com")) return "disney";
        if (DomainMatches(host, "primevideo.com") || (host.Contains("amazon.") && (uri.AbsolutePath.Contains("/gp/video", StringComparison.OrdinalIgnoreCase) || uri.AbsolutePath.Contains("/primevideo", StringComparison.OrdinalIgnoreCase)))) return "prime";
        if (DomainMatches(host, "max.com") || DomainMatches(host, "hbomax.com")) return fallback == "hbo" ? "hbo" : "max";
        if (DomainMatches(host, "crunchyroll.com")) return "crunchyroll";
        if (DomainMatches(host, "youtube.com") || DomainMatches(host, "youtu.be")) return fallback == "karaoke" ? "karaoke" : "youtube";
        if (DomainMatches(host, "twitch.tv")) return "twitch";
        if (DomainMatches(host, "drive.google.com")) return "drive";
        if (DomainMatches(host, "photos.google.com")) return "gphotos";
        if (DomainMatches(host, "pluto.tv")) return "pluto";
        if (DomainMatches(host, "tubitv.com")) return "tubi";
        if (DomainMatches(host, "soundcloud.com")) return "soundcloud";
        if (DomainMatches(host, "vimeo.com")) return "vimeo";
        if (DomainMatches(host, "vk.com") || DomainMatches(host, "vkvideo.ru")) return "vk";
        if (DomainMatches(host, "rutube.ru")) return "rutube";
        if (DomainMatches(host, "x.com") || DomainMatches(host, "twitter.com")) return "x";
        if (DomainMatches(host, "watchlivo.online")) return "watchlivo";
        return fallback;
    }

    private bool IsPlayableRoomStageUrl(string? url)
    {
        if (!string.IsNullOrEmpty(_activeCatalogUrl) || !string.IsNullOrEmpty(_activeExternalStreamUrl))
            return true;
        var u = (url ?? "").Trim();
        if (string.IsNullOrEmpty(u)) return false;
        return IsWatchUrl(u)
            || IsDirectCatalogStreamUrl(u)
            || IsDirectStreamUrl(u)
            || u.StartsWith(PlayerOrigin, StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsWatchUrl(string url)
    {
        var u = (url ?? "").ToLowerInvariant();
        if (!u.StartsWith("http")) return false;
        return Regex.IsMatch(u, @"netflix\.com/watch/")
            || Regex.IsMatch(u, @"disneyplus\.com/([a-z-]+/)?(play|video)/")
            || Regex.IsMatch(u, @"(primevideo\.com|amazon\.[^/]+/gp/video)/(.*/)?(watch|detail/)")
            || Regex.IsMatch(u, @"play\.(hbo)?max\.com/(video/watch|player)/")
            || Regex.IsMatch(u, @"crunchyroll\.com/([a-z-]+/)?watch/")
            || Regex.IsMatch(u, @"(youtube\.com/(watch\?([^#]*&)?v=|shorts/|live/)|youtu\.be/[a-z0-9_-]{6,})")
            || Regex.IsMatch(u, @"drive\.google\.com/(u/\d+/)?file/d/")
            || Regex.IsMatch(u, @"photos\.google\.com/(u/\d+/)?photo/")
            || Regex.IsMatch(u, @"tubitv\.com/(movies|tv-shows|live)/")
            || Regex.IsMatch(u, @"pluto\.tv/([a-z-]+/)?(live-tv/[^/]+|on-demand/(movies|series)/[^/]+)")
            || Regex.IsMatch(u, @"(vimeo\.com/(channels/[^/]+/|showcase/\d+/video/)?\d+|player\.vimeo\.com/video/\d+)")
            || Regex.IsMatch(u, @"rutube\.ru/video/")
            || Regex.IsMatch(u, @"(vk\.com|vkvideo\.ru)/(video-?\d+_\d+|video\?z=video-?\d+_\d+)")
            || Regex.IsMatch(u, @"(x\.com|twitter\.com)/([^/]+/status/\d+|i/broadcasts/)")
            || Regex.IsMatch(u, @"soundcloud\.com/[^/?#]+/[^/?#]+")
            || Regex.IsMatch(u, @"kick\.com/[^/?#]+")
            || Regex.IsMatch(u, @"(twitch\.tv/videos/\d+|clips\.twitch\.tv/|twitch\.tv/[a-z0-9_]+/clip/)")
            || (Regex.IsMatch(u, @"twitch\.tv/[a-z0-9_]+/?(\?.*)?$") && !Regex.IsMatch(u, @"/(directory|login|signup|settings|downloads|turbo|prime|search|subscriptions|inventory)\b"));
    }

    private static bool IsGenericTitle(string? t)
    {
        var s = (t ?? "").Trim().ToLowerInvariant();
        return string.IsNullOrEmpty(s) || s is "ana sayfa" or "home" or "netflix" or "browse" or "göz at" or "watch" or "disney+" or "prime video" or "crunchyroll" or "youtube" or "max" or "hbo" or "twitch" or "vimeo" or "soundcloud" or "tubi" or "pluto tv" or "x" or "google";
    }

    private static string CleanTitle(string? raw, string provider)
    {
        var stripped = Regex.Replace(raw ?? "", @"^\(\d+\)\s*", "").Trim();
        stripped = Regex.Replace(stripped, @"\s*[-|–—·]\s*(Watchlivo|YouTube|Netflix|Disney\+|Crunchyroll|Twitch|Prime Video|HBO Max|Max|Vimeo|Tubi|Pluto TV|SoundCloud|VK|Rutube|X|Kick).*$", "", RegexOptions.IgnoreCase).Trim();
        if (IsGenericTitle(stripped)) return $"{PlatformSpecs.GetValueOrDefault(provider, PlatformSpecs["web"]).Name} Odası";
        return stripped;
    }

    private async Task SafeNotifyPlatformNavAsync()
    {
        try
        {
            if (!_stageVisible || PlatformWebView.CoreWebView2 == null) return;
            var url = PlatformWebView.CoreWebView2.Source ?? "";
            if (string.IsNullOrWhiteSpace(url) || url == "about:blank") return;

            if (url.StartsWith(PlayerOrigin, StringComparison.OrdinalIgnoreCase))
            {
                if (_activeCatalogRes != null)
                {
                    PostToUi(new { type = "platform_nav", provider = _activeCatalogRes.Provider, url = _activeCatalogUrl, title = _activeCatalogRes.Title });
                    return;
                }
                if (!string.IsNullOrEmpty(_activeExternalStreamUrl))
                    PostToUi(new { type = "platform_nav", provider = "local", url = _activeExternalStreamUrl, title = PlatformWebView.CoreWebView2.DocumentTitle ?? "" });
                return;
            }
            if (!IsCatalogWatchUrl(url) && !IsDirectCatalogStreamUrl(url))
                _lastPlatformBrowseUrl = url;

            _activePlatform = DetectProviderFromUrl(url, _activePlatform);
            var title = PlatformWebView.CoreWebView2.DocumentTitle ?? "";
            PostToUi(new { type = "platform_nav", provider = _activePlatform, url, title });
            await PushAccountsToUiAsync(force: false);

            if (IsWatchUrl(url))
            {
                if (_lastAutoRoomUrl != url)
                {
                    _lastAutoRoomUrl = url;
                    TriggerAutoWatchRoom(url, title);
                }
            }
            else
            {
                _lastAutoRoomUrl = "";
            }
        }
        catch (Exception ex) { App.LogError("SafeNotifyPlatformNavAsync", ex); }
    }

    private void TriggerAutoWatchRoom(string url, string rawTitle, string poster = "")
    {
        var clean = CleanTitle(rawTitle, _activePlatform);
        if (!_chatVisible)
        {
            _chatVisible = true;
            UpdateLayoutState();
            PostToUi(new { type = "chat_state", open = true });
        }
        PostToUi(new { type = "movie_detected", provider = _activePlatform, url, title = clean, poster });
        PostToChat(new { type = "movie_detected", provider = _activePlatform, url, title = clean, poster });
        if (!string.IsNullOrEmpty(_roomId) && _roomIsHost && IsSafeExternalHttpUrl(url) && IsWatchUrl(url))
        {
            _lastReportedTitle = clean;
            if (!string.IsNullOrEmpty(poster)) _lastReportedPoster = poster;
            _ = SendRoomSyncActionAsync(new Dictionary<string, object?>
            {
                ["type"] = "change_media",
                ["media"] = new { url, title = clean, provider = _activePlatform, poster = _lastReportedPoster, thumbnail = _lastReportedPoster }
            });
            if (!IsGenericTitle(clean))
            {
                _ = SendRoomSyncActionAsync(new Dictionary<string, object?>
                {
                    ["type"] = "host_action",
                    ["subAction"] = "set_privacy",
                    ["action"] = "set_privacy",
                    ["name"] = clean
                });
            }
        }
    }

    private async Task PollPlatformVideoAsync()
    {
        if (_isPollingVideo || !_stageVisible || WindowState == WindowState.Minimized || PlatformWebView.CoreWebView2 == null) return;
        _isPollingVideo = true;
        try
        {
            var raw = await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlGetVideoState && window.__wlGetVideoState()");
            if (string.IsNullOrWhiteSpace(raw) || raw == "null") return;
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            bool hasVideo = root.TryGetProperty("hasVideo", out var hv) && hv.GetBoolean();
            bool isAd = root.TryGetProperty("isAd", out var ia) && ia.GetBoolean();
            bool isLive = root.TryGetProperty("live", out var il) && il.GetBoolean();
            bool paused = root.TryGetProperty("paused", out var pa) && pa.GetBoolean();
            double cur = root.TryGetProperty("currentTime", out var ct) ? ct.GetDouble() : 0;
            double dur = root.TryGetProperty("duration", out var du) ? du.GetDouble() : 0;
            double rate = root.TryGetProperty("playbackRate", out var rt) ? rt.GetDouble() : 1;
            string title = root.TryGetProperty("title", out var ti) ? (ti.GetString() ?? "") : "";
            string poster = root.TryGetProperty("poster", out var po) ? (po.GetString() ?? "") : "";
            string url = root.TryGetProperty("url", out var ur) ? (ur.GetString() ?? "") : "";

            if (!IsGenericTitle(title) && !string.IsNullOrWhiteSpace(url))
            {
                var cleanT = CleanTitle(title, _activePlatform);
                bool titleChanged = !string.Equals(cleanT, _lastReportedTitle, StringComparison.Ordinal);
                bool posterChanged = !string.IsNullOrEmpty(poster) && !string.Equals(poster, _lastReportedPoster, StringComparison.Ordinal);
                if (titleChanged)
                {
                    _lastReportedTitle = cleanT;
                    PostToUi(new { type = "room_title_update", title = cleanT });
                    PostToChat(new { type = "room_title_update", title = cleanT });
                }
                if (posterChanged) _lastReportedPoster = poster;
                if ((titleChanged || posterChanged) && !string.IsNullOrEmpty(_roomId) && _roomIsHost && IsSafeExternalHttpUrl(url) && IsWatchUrl(url))
                {
                    _ = SendRoomSyncActionAsync(new Dictionary<string, object?>
                    {
                        ["type"] = "change_media",
                        ["media"] = new { url, title = cleanT, provider = _activePlatform, poster = _lastReportedPoster, thumbnail = _lastReportedPoster }
                    });
                    if (titleChanged)
                    {
                        _ = SendRoomSyncActionAsync(new Dictionary<string, object?>
                        {
                            ["type"] = "host_action",
                            ["subAction"] = "set_privacy",
                            ["action"] = "set_privacy",
                            ["name"] = cleanT
                        });
                    }
                }
            }

            if (hasVideo && !isAd && !paused && (dur > 12 || isLive) && !string.IsNullOrWhiteSpace(url) && IsWatchUrl(url) && _lastAutoRoomUrl != url)
            {
                _lastAutoRoomUrl = url;
                TriggerAutoWatchRoom(url, title, poster);
            }

            // Heartbeat to real Watchlivo room every 3.5 seconds from controllers on actual playable media (never from browse homepages!)
            if (hasVideo && !isAd && !string.IsNullOrEmpty(_roomId) && CanControlPlayback() && IsPlayableRoomStageUrl(url) && (DateTime.UtcNow - _lastHeartbeatUtc).TotalMilliseconds >= 3500)
            {
                _lastHeartbeatUtc = DateTime.UtcNow;
                _ = SendRoomSyncActionAsync(new Dictionary<string, object?>
                {
                    ["type"] = "heartbeat",
                    ["currentTime"] = cur,
                    ["playing"] = !paused,
                    ["rate"] = rate
                });
            }
        }
        catch (Exception ex)
        {
            if ((DateTime.UtcNow - _lastVideoPollErrLogUtc).TotalSeconds >= 20)
            {
                _lastVideoPollErrLogUtc = DateTime.UtcNow;
                App.LogError("PollPlatformVideoAsync", ex);
            }
        }
        finally { _isPollingVideo = false; }
    }

    // ==================== CATALOG PLAYBACK & LIVE CAMERA RELAY ====================
    private static bool IsCatalogWatchUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        var u = url.Trim().ToLowerInvariant();
        if (!u.StartsWith("http", StringComparison.Ordinal)) return false;
        return Regex.IsMatch(u, @"netflix\.com/(?:watch|title)/\d+")
            || Regex.IsMatch(u, @"disneyplus\.com/(?:[a-z-]+/)?(?:play|video)/")
            || Regex.IsMatch(u, @"(?:primevideo\.com|amazon\.[^/]+/gp/video)/(?:.*/)?(?:watch|detail/)")
            || Regex.IsMatch(u, @"play\.(?:hbo)?max\.com/(?:video/watch|player)/")
            || Regex.IsMatch(u, @"crunchyroll\.com/(?:[a-z-]+/)?watch/");
    }

    private static bool IsDirectCatalogStreamUrl(string? url)
    {
        var u = WatchlivoCatalogResolver.NormalizeWatchlivoUrl(url).Trim().ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(u)) return false;
        return u.StartsWith("https://watchlivo.online/api/rave/stream-proxy", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/stream-manifest", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/stream_manifest", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/stream_chunk", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/stream", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/hls-proxy", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/proxy", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/resolve-catalog", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/rave/resolve-stream", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/stream", StringComparison.Ordinal)
            || u.StartsWith("https://watchlivo.online/api/proxy", StringComparison.Ordinal);
    }

    private static long ParseNetflixMovieId(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return 0;
        var m = Regex.Match(url, @"netflix\.com/(?:watch|title)/(\d+)", RegexOptions.IgnoreCase);
        return m.Success && long.TryParse(m.Groups[1].Value, out var id) ? id : 0;
    }

    private async Task<JsonElement?> WlGetJsonAsync(string path)
    {
        var r = await CallWatchlivoApiAsync("GET", path, null);
        if (!r.Ok || r.Data.ValueKind != JsonValueKind.Object) return null;
        return r.Data.Clone();
    }

    private static string DecodeSubtitleBytes(byte[] bytes)
    {
        if (bytes == null || bytes.Length == 0) return "";
        if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE) return Encoding.Unicode.GetString(bytes);
        if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF) return Encoding.BigEndianUnicode.GetString(bytes);
        try
        {
            var utf8Strict = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
            return utf8Strict.GetString(bytes);
        }
        catch
        {
            // Windows-1254 (Turkish) single-byte fallback without external CodePages package dependency
            var sb = new StringBuilder(bytes.Length);
            foreach (byte b in bytes)
            {
                char ch = b switch
                {
                    0xD0 => '\u011E', // Ğ
                    0xDD => '\u0130', // İ
                    0xDE => '\u015E', // Ş
                    0xF0 => '\u011F', // ğ
                    0xFD => '\u0131', // ı
                    0xFE => '\u015F', // ş
                    0x80 => '\u20AC',
                    0x91 => '\u2018',
                    0x92 => '\u2019',
                    0x93 => '\u201C',
                    0x94 => '\u201D',
                    0x96 => '\u2013',
                    0x97 => '\u2014',
                    _ => (char)b
                };
                sb.Append(ch);
            }
            return sb.ToString();
        }
    }

    private async Task<object> FetchSubtitleTextAsync(string url)
    {
        if (!IsSafeExternalHttpUrl(url)) return new { ok = false };
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.TryAddWithoutValidation("User-Agent", $"WatchlivoDesktop/{UpdateChecker.CurrentVersion}");
            req.Headers.TryAddWithoutValidation("Origin", WatchlivoOrigin);
            req.Headers.Referrer = new Uri(WatchlivoOrigin + "/");
            if (Uri.TryCreate(url, UriKind.Absolute, out var uObj) && uObj.Host.EndsWith("watchlivo.online", StringComparison.OrdinalIgnoreCase))
            {
                var edgeTok = await EnsureWatchlivoEdgeTokenAsync();
                if (!string.IsNullOrEmpty(edgeTok)) req.Headers.TryAddWithoutValidation("X-Watchlivo-Token", edgeTok);
            }
            using var resp = await _subHttp.SendAsync(req);
            if (!resp.IsSuccessStatusCode) return new { ok = false, status = (int)resp.StatusCode };
            var bytes = await resp.Content.ReadAsByteArrayAsync();
            var text = DecodeSubtitleBytes(bytes);
            double subOffset = 0;
            if (resp.Headers.TryGetValues("X-Watchlivo-Sub-Offset", out var offVals))
                double.TryParse(offVals.FirstOrDefault(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out subOffset);
            string subLang = "";
            if (resp.Headers.TryGetValues("X-Watchlivo-Sub-Lang", out var langVals))
                subLang = (langVals.FirstOrDefault() ?? "").Trim().ToLowerInvariant();
            return new { ok = true, text, subOffset, subLang };
        }
        catch { return new { ok = false }; }
    }

    private async Task EnsureCatalogPlayerPageAsync()
    {
        var wv = PlatformWebView.CoreWebView2;
        if (wv == null) return;
        var cur = wv.Source ?? "";
        var targetUrl = PlayerOrigin + "local_player.html?mode=catalog";
        if (cur.StartsWith(PlayerOrigin + "local_player.html", StringComparison.OrdinalIgnoreCase) && cur.Contains("mode=catalog", StringComparison.OrdinalIgnoreCase))
            return;

        var tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnNavDone(object? s, CoreWebView2NavigationCompletedEventArgs e)
        {
            wv.NavigationCompleted -= OnNavDone;
            tcs.TrySetResult(true);
        }
        wv.NavigationCompleted += OnNavDone;
        wv.Navigate(targetUrl);
        await Task.WhenAny(tcs.Task, Task.Delay(5000));
    }

    private async Task StartCatalogPlaybackAsync(CatalogRequest req)
    {
        int seq = ++_catalogLoadSeq;
        _activePlatform = string.IsNullOrEmpty(req.Provider) ? "netflix" : req.Provider;
        _activeCatalogRes = null;
        _activeCatalogUrl = "";
        _stageVisible = true;
        _modalOverlayActive = false;
        UpdateLayoutState();

        await EnsureCatalogPlayerPageAsync();
        if (seq != _catalogLoadSeq) return;

        var hintTitle = !string.IsNullOrWhiteSpace(req.TitleHint) ? req.TitleHint : PlatformSpecs.GetValueOrDefault(_activePlatform, PlatformSpecs["watchlivo"]).Name;
        PostToPlatform(new { type = "catalog_loading", title = hintTitle, message = "İçerik hazırlanıyor...", inRoom = !string.IsNullOrEmpty(_roomId), canControl = CanControlPlayback() });

        try
        {
            CatalogResolution res = WatchlivoCatalogResolver.IsCatalogResolveUrl(req.WatchUrl)
                ? await WatchlivoCatalogResolver.ResolveByApiPathAsync(req.WatchUrl, req.Provider, WlGetJsonAsync)
                : await WatchlivoCatalogResolver.ResolveAsync(req, WlGetJsonAsync, _cdnHttp);

            if (seq != _catalogLoadSeq) return;

            _activeCatalogRes = res;
            _activeCatalogUrl = res.PrimaryUrl;
            _lastReportedTitle = res.Title;
            if (!string.IsNullOrEmpty(res.Poster)) _lastReportedPoster = res.Poster;

            PostToPlatform(new
            {
                type = "catalog_init",
                resolution = res,
                streamUrl = res.PrimaryUrl,
                inRoom = !string.IsNullOrEmpty(_roomId),
                canControl = CanControlPlayback(),
                camActive = _camActive
            });
            _ = EnrichActiveCatalogTracksAsync(res, seq);
            PostToUi(new { type = "movie_detected", provider = res.Provider, url = !string.IsNullOrEmpty(res.OriginalWatchUrl) ? res.OriginalWatchUrl : res.PrimaryUrl, title = res.Title, poster = res.Poster });
            PostToChat(new { type = "movie_detected", provider = res.Provider, url = res.PrimaryUrl, title = res.Title, poster = res.Poster });

            if (!req.FromRoomSync && !string.IsNullOrEmpty(_roomId) && CanControlPlayback())
            {
                _lastSyncedRoomMediaUrl = res.PrimaryUrl;
                _ = SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "change_media", ["media"] = res.ToMediaPayload(res.PrimaryUrl) });
                _ = SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "host_action", ["subAction"] = "set_privacy", ["action"] = "set_privacy", ["name"] = res.Title });
            }
        }
        catch (Exception ex)
        {
            if (seq != _catalogLoadSeq) return;
            App.LogError("StartCatalogPlaybackAsync", ex);
            PostToPlatform(new { type = "catalog_error", message = !string.IsNullOrEmpty(ex.Message) ? ex.Message : "İçerik yüklenemedi." });
        }
    }

    private async Task EnrichActiveCatalogTracksAsync(CatalogResolution res, int seq)
    {
        try
        {
            bool changed = await WatchlivoCatalogResolver.EnrichTracksAsync(res, WlGetJsonAsync);
            if (!changed || seq != _catalogLoadSeq) return;
            await Dispatcher.InvokeAsync(() =>
            {
                if (seq != _catalogLoadSeq) return;
                PostToPlatform(new
                {
                    type = "catalog_tracks_updated",
                    audioTracks = res.AudioTracks,
                    subtitleTracks = res.SubtitleTracks,
                    servers = res.Servers
                });
            });
        }
        catch { }
    }

    private async Task FollowRemoteCatalogMediaAsync(JsonElement mediaEl, string remoteUrl, string remoteTitle, string remoteProvider)
    {
        int seq = ++_catalogLoadSeq;
        remoteUrl = WatchlivoCatalogResolver.NormalizeWatchlivoUrl(remoteUrl);
        _activePlatform = !string.IsNullOrEmpty(remoteProvider) ? remoteProvider : DetectProviderFromUrl(remoteUrl, "watchlivo");
        _stageVisible = true;
        _modalOverlayActive = false;
        UpdateLayoutState();
        await EnsureCatalogPlayerPageAsync();
        if (seq != _catalogLoadSeq) return;

        if (IsDirectCatalogStreamUrl(remoteUrl) && !WatchlivoCatalogResolver.IsCatalogResolveUrl(remoteUrl))
        {
            var res = WatchlivoCatalogResolver.ParseResolutionJson(mediaEl, _activePlatform, "", remoteTitle, "", "");
            if (seq != _catalogLoadSeq) return;
            if (string.IsNullOrWhiteSpace(res.PrimaryUrl)) res.PrimaryUrl = remoteUrl;
            if (string.IsNullOrWhiteSpace(res.Title)) res.Title = !string.IsNullOrWhiteSpace(remoteTitle) ? remoteTitle : "Watchlivo Sinema";
            _activeCatalogRes = res;
            _activeCatalogUrl = res.PrimaryUrl;
            _lastSyncedRoomMediaUrl = res.PrimaryUrl;
            _lastReportedTitle = res.Title;
            PostToPlatform(new { type = "catalog_init", resolution = res, streamUrl = res.PrimaryUrl, inRoom = !string.IsNullOrEmpty(_roomId), canControl = CanControlPlayback(), camActive = _camActive });
            PostToUi(new { type = "platform_nav", provider = res.Provider, url = res.PrimaryUrl, title = res.Title });
            _ = EnrichActiveCatalogTracksAsync(res, seq);
            return;
        }

        await StartCatalogPlaybackAsync(new CatalogRequest
        {
            Provider = _activePlatform,
            NetflixMovieId = ParseNetflixMovieId(remoteUrl),
            WatchUrl = remoteUrl,
            TitleHint = remoteTitle,
            MediaTypeHint = mediaEl.TryGetProperty("mediaType", out var mt) ? (mt.GetString() ?? "") : "",
            SeasonHint = mediaEl.TryGetProperty("season", out var sn) && sn.TryGetInt32(out var sV) ? sV : 0,
            EpisodeHint = mediaEl.TryGetProperty("episode", out var ep) && ep.TryGetInt32(out var eV) ? eV : 0,
            PosterHint = mediaEl.TryGetProperty("poster", out var po) ? (po.GetString() ?? "") : "",
            FromRoomSync = true
        });
    }

    private Task CloseCatalogPlayerAsync()
    {
        _catalogLoadSeq++;
        _activeCatalogRes = null;
        _activeCatalogUrl = "";
        PostToPlatform(new { type = "stop_playback" });
        PostToUi(new { type = "native_player_state", active = false });
        if (!string.IsNullOrEmpty(_roomId) && CanControlPlayback())
        {
            _ = SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "pause" });
        }
        var spec = PlatformSpecs.GetValueOrDefault(_activePlatform, PlatformSpecs["watchlivo"]);
        if (string.Equals(_activePlatform, "watchlivo", StringComparison.OrdinalIgnoreCase) || string.IsNullOrEmpty(spec.HomeUrl))
        {
            _stageVisible = false;
            if (_theaterMode) SetTheaterMode(false);
            else UpdateLayoutState();
            PlatformWebView.CoreWebView2?.Navigate("about:blank");
            PostToUi(new { type = "return_to_catalog", provider = "watchlivo" });
            return Task.CompletedTask;
        }
        bool safeBrowse = !string.IsNullOrEmpty(_lastPlatformBrowseUrl)
            && _lastPlatformBrowseUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            && !_lastPlatformBrowseUrl.Contains("player.watchlivo.local", StringComparison.OrdinalIgnoreCase)
            && !IsCatalogWatchUrl(_lastPlatformBrowseUrl);
        var target = safeBrowse ? _lastPlatformBrowseUrl : spec.HomeUrl;
        _skipCatalogInterceptUntilUtc = DateTime.UtcNow.AddSeconds(4);
        PlatformWebView.CoreWebView2?.Navigate(target);
        return Task.CompletedTask;
    }

    private async Task ToggleCameraAsync()
    {
        if (string.IsNullOrEmpty(_roomId))
        {
            PostToUi(new { type = "toast", text = "Kamera açmak için önce bir odaya katılın." });
            return;
        }
        _camActive = !_camActive;
        PostToUi(new { type = "cam_state", active = _camActive });
        PostToUi(new { type = "cam_set_enabled", enabled = _camActive });
        PostToPlatform(new { type = "cam_state", active = _camActive });
        if (!_camActive)
        {
            _selfCamDataUri = "";
            if (PlatformWebView.CoreWebView2 != null)
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync("window.__wlRemoveCamBubble && window.__wlRemoveCamBubble('__self__')");
            await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "voice_state", ["cam"] = false, ["inCall"] = _chatMicActive });
        }
        else
        {
            await SendRoomSyncActionAsync(new Dictionary<string, object?> { ["type"] = "voice_state", ["inCall"] = true, ["cam"] = true });
        }
    }

    private async Task<string> CapturePlatformSceneSnapshotAsync()
    {
        try
        {
            if (PlatformWebView.CoreWebView2 == null) return "";
            using var ms = new MemoryStream();
            await PlatformWebView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Jpeg, ms);
            byte[] bytes = ms.ToArray();
            if (bytes.Length == 0) return "";
            if (bytes.Length > 100 * 1024)
            {
                ms.Position = 0;
                var decoder = BitmapDecoder.Create(ms, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
                var frame = decoder.Frames[0];
                double scale = frame.PixelWidth > 560 ? 560.0 / frame.PixelWidth : 1.0;
                BitmapSource src = scale < 0.99 ? new TransformedBitmap(frame, new System.Windows.Media.ScaleTransform(scale, scale)) : frame;
                foreach (int q in new[] { 60, 44, 30 })
                {
                    using var outMs = new MemoryStream();
                    var enc = new JpegBitmapEncoder { QualityLevel = q };
                    enc.Frames.Add(BitmapFrame.Create(src));
                    enc.Save(outMs);
                    bytes = outMs.ToArray();
                    if (bytes.Length <= 100 * 1024) break;
                }
            }
            if (bytes.Length > 145 * 1024) return "";
            return "data:image/jpeg;base64," + Convert.ToBase64String(bytes);
        }
        catch (Exception ex)
        {
            App.LogError("CapturePlatformSceneSnapshotAsync", ex);
            return "";
        }
    }

    private async Task PollCameraRelayFramesAsync()
    {
        if (_isPollingCamRelay || WindowState == WindowState.Minimized || string.IsNullOrEmpty(_roomId) || string.IsNullOrEmpty(_roomClientId) || string.IsNullOrEmpty(_roomClientToken) || PlatformWebView.CoreWebView2 == null)
            return;
        _isPollingCamRelay = true;
        try
        {
            var path = $"/api/rave/voice-relay/{Uri.EscapeDataString(_roomId)}?clientId={Uri.EscapeDataString(_roomClientId)}&clientToken={Uri.EscapeDataString(_roomClientToken)}&sinceTs={_camRelaySinceTs.ToString(System.Globalization.CultureInfo.InvariantCulture)}";
            var res = await CallWatchlivoApiAsync("GET", path, null);
            if (!res.Ok || res.Data.ValueKind != JsonValueKind.Object) return;
            var d = res.Data;
            if (d.TryGetProperty("serverTime", out var srvEl) && srvEl.TryGetDouble(out var srvT) && _camRelaySinceTs <= 0 && srvT > 0)
                _camRelaySinceTs = Math.Max(0, srvT - 1.2);
            if (!d.TryGetProperty("packets", out var pkts) || pkts.ValueKind != JsonValueKind.Array) return;
            var latestFrames = new Dictionary<string, (string mime, string b64)>(StringComparer.Ordinal);
            foreach (var pkt in pkts.EnumerateArray())
            {
                if (pkt.ValueKind != JsonValueKind.Object) continue;
                if (pkt.TryGetProperty("ts", out var tsEl) && tsEl.TryGetDouble(out var pts) && pts > _camRelaySinceTs) _camRelaySinceTs = pts;
                var fromId = pkt.TryGetProperty("fromId", out var fi) ? (fi.GetString() ?? "") : "";
                if (string.IsNullOrEmpty(fromId) || fromId == _roomClientId) continue;
                var kind = pkt.TryGetProperty("kind", out var kEl) ? (kEl.GetString() ?? "") : "";
                var mime = pkt.TryGetProperty("mime", out var mEl) ? (mEl.GetString() ?? "") : "";
                if (kind == "cam" || mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
                {
                    var b64 = pkt.TryGetProperty("b64", out var bEl) ? (bEl.GetString() ?? "") : "";
                    if (!string.IsNullOrEmpty(b64))
                    {
                        latestFrames[fromId] = (string.IsNullOrEmpty(mime) ? "image/jpeg" : mime, b64);
                    }
                }
            }
            if (latestFrames.Count > 0)
            {
                var sb = new StringBuilder();
                foreach (var kv in latestFrames)
                {
                    var peerName = _activeCamPeers.GetValueOrDefault(kv.Key, "Katılımcı");
                    var dataUri = $"data:{kv.Value.mime};base64,{kv.Value.b64}";
                    sb.Append($"window.__wlUpdateCamBubble && window.__wlUpdateCamBubble({JsonSerializer.Serialize(kv.Key)}, {JsonSerializer.Serialize(peerName)}, {JsonSerializer.Serialize(dataUri)}, false);");
                }
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync(sb.ToString());
            }
        }
        catch (Exception ex)
        {
            if ((DateTime.UtcNow - _lastCamPollErrLogUtc).TotalSeconds >= 20)
            {
                _lastCamPollErrLogUtc = DateTime.UtcNow;
                App.LogError("PollCameraRelayFramesAsync", ex);
            }
        }
        finally { _isPollingCamRelay = false; }
    }

    private async Task PushOverlayStateToPlatformAsync()
    {
        if (PlatformWebView.CoreWebView2 == null) return;
        try
        {
            bool locked = !CanControlPlayback();
            var src = PlatformWebView.CoreWebView2.Source ?? "";
            if (!src.StartsWith(PlayerOrigin, StringComparison.OrdinalIgnoreCase))
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlSetViewerLocked && window.__wlSetViewerLocked({(locked ? "true" : "false")})");
            if (_camActive && !string.IsNullOrEmpty(_selfCamDataUri))
                await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlUpdateCamBubble && window.__wlUpdateCamBubble('__self__', {JsonSerializer.Serialize(_wlUserName)}, {JsonSerializer.Serialize(_selfCamDataUri)}, true)");
            var peerIdsJson = JsonSerializer.Serialize(_activeCamPeers.Keys.ToArray());
            await PlatformWebView.CoreWebView2.ExecuteScriptAsync($"window.__wlSyncCamPeers && window.__wlSyncCamPeers({peerIdsJson})");
        }
        catch { }
    }

    private sealed record AccountInfo(string Provider, string Name, bool Connected, int CookieCount, string[] MatchedCookies, bool Drm, string Note, string LoginUrl, string HomeUrl);

    private async Task<Dictionary<string, AccountInfo>> GetAccountsStatusDictAsync()
    {
        var res = new Dictionary<string, AccountInfo>(StringComparer.OrdinalIgnoreCase);
        var cm = PlatformWebView.CoreWebView2?.CookieManager;
        var allCookies = cm != null ? await cm.GetCookiesAsync("") : [];
        var nowUtc = DateTime.UtcNow;
        var validCookies = allCookies.Where(c => !string.IsNullOrEmpty(c.Value) && (c.IsSession || c.Expires > nowUtc)).ToList();
        var activeUrl = (PlatformWebView.CoreWebView2?.Source ?? "").ToLowerInvariant();

        foreach (var (pid, spec) in PlatformSpecs)
        {
            var dom = validCookies.Where(c => spec.Domains.Any(d => DomainMatches(c.Domain, d))).ToList();
            var authSet = new HashSet<string>(spec.AuthCookies, StringComparer.OrdinalIgnoreCase);
            var matched = dom.Where(c => authSet.Contains(c.Name)).Select(c => c.Name).Distinct().ToArray();
            bool connected = matched.Length > 0;
            if (pid == "netflix" && connected)
            {
                var names = new HashSet<string>(dom.Select(c => c.Name), StringComparer.OrdinalIgnoreCase);
                var nfVal = dom.FirstOrDefault(c => string.Equals(c.Name, "NetflixId", StringComparison.OrdinalIgnoreCase))?.Value ?? "";
                bool onMember = activeUrl.Contains("netflix.com") && (activeUrl.Contains("/watch") || activeUrl.Contains("/profiles") || activeUrl.Contains("/title/"));
                connected = onMember || names.Contains("memclid") || names.Contains("profilesNewSession") || nfVal.Contains("ct%3DBQ", StringComparison.OrdinalIgnoreCase);
            }
            res[pid] = new AccountInfo(pid, spec.Name, connected, dom.Count, connected ? matched : [], spec.Drm, spec.Note, spec.LoginUrl, spec.HomeUrl);
        }
        return res;
    }

    private async Task<object> BuildAccountsStatusPayloadAsync()
    {
        var dict = await GetAccountsStatusDictAsync();
        return new
        {
            ok = true,
            mode = "webview2-playready-widevine",
            version = UpdateChecker.CurrentVersion,
            drmLabel = "PlayReady + Widevine DRM",
            accounts = dict.ToDictionary(k => k.Key, v => new
            {
                provider = v.Value.Provider,
                name = v.Value.Name,
                connected = v.Value.Connected,
                cookieCount = v.Value.CookieCount,
                matchedCookies = v.Value.MatchedCookies,
                drm = v.Value.Drm,
                note = v.Value.Note,
                loginUrl = v.Value.LoginUrl,
                homeUrl = v.Value.HomeUrl
            })
        };
    }

    private async Task PushAccountsToUiAsync(bool force)
    {
        if (!force && (DateTime.UtcNow - _lastCookiePushUtc).TotalMilliseconds < 1500) return;
        _lastCookiePushUtc = DateTime.UtcNow;
        var payload = await BuildAccountsStatusPayloadAsync();
        PostToUi(new { type = "accounts_updated", data = payload });
    }

    // Metadata ONLY — NEVER expose HttpOnly/Secure cookie values to WebView JS!
    private async Task<object> GetCookiesForProviderAsync(string provider)
    {
        if (!PlatformSpecs.TryGetValue(provider, out var spec))
            return new { ok = false, count = 0, cookies = Array.Empty<object>() };
        var cm = PlatformWebView.CoreWebView2?.CookieManager;
        var all = cm != null ? await cm.GetCookiesAsync("") : [];
        var authSet = new HashSet<string>(spec.AuthCookies, StringComparer.OrdinalIgnoreCase);
        var list = all.Where(c => spec.Domains.Any(d => DomainMatches(c.Domain, d)))
            .Select(c => new
            {
                name = c.Name,
                domain = c.Domain,
                path = c.Path,
                secure = c.IsSecure,
                httpOnly = c.IsHttpOnly,
                isAuth = authSet.Contains(c.Name)
            })
            .OrderByDescending(x => x.isAuth).ThenBy(x => x.name).ToList();
        return new { ok = true, provider, count = list.Count, cookies = list };
    }

    private async Task<int> RemoveCookiesForProviderAsync(string provider)
    {
        if (!PlatformSpecs.TryGetValue(provider, out var spec)) return 0;
        var cm = PlatformWebView.CoreWebView2?.CookieManager;
        if (cm == null) return 0;
        var all = await cm.GetCookiesAsync("");
        // Never wipe shared google.com cookies when clearing only youtube/drive/gphotos/karaoke
        var targetDomains = spec.Domains.Length > 1
            ? spec.Domains.Where(d => !string.Equals(d, "google.com", StringComparison.OrdinalIgnoreCase)).ToArray()
            : spec.Domains;
        var dom = all.Where(c => targetDomains.Any(d => DomainMatches(c.Domain, d))).ToList();
        foreach (var c in dom) cm.DeleteCookie(c);
        return dom.Count;
    }
}
