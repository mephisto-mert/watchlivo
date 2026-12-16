package online.watchlivo.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Log;
import android.util.Rational;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.webkit.UserAgentMetadata;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

public class MainActivity extends Activity {
    private static final String UI_HOST = "app.watchlivo.local";
    private static final String UI_ORIGIN = "https://" + UI_HOST + "/";
    private static final String WATCHLIVO_ORIGIN = "https://watchlivo.online";
    private static final String GOOGLE_WEB_CLIENT_ID = "1034129375158-aid45lontlcpf4nslusjbc8cvguhu1de.apps.googleusercontent.com";
    private static final String APP_VERSION = "4.5.5";
    // Dynamic Desktop Chrome UA + native Chromium UserAgentMetadata (exact installed WebView Chrome major version)
    private volatile String desktopChromeUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
    private volatile String chromeMajorVer = "134";
    private volatile String chromeFullVer = "134.0.0.0";
    private volatile String mobileChromeUa = "";
    private volatile UserAgentMetadata defaultUaMetadata = null;
    private volatile UserAgentMetadata desktopUaMetadata = null;
    private static final String DESKTOP_EDGE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0";
    private volatile UserAgentMetadata desktopEdgeUaMetadata = null;
    private volatile String lastSyncedTitle = "";
    private volatile String lastSyncedPoster = "";
    private volatile String nfSessionEmail = "";
    private volatile String nfBuildId = "";
    private volatile String lastPlatformBrowseUrl = "";
    private volatile JSONObject lastResolvedCatalogMedia = null;
    private static final int FILE_CHOOSER_REQ = 4201;
    private static final int MIC_PERM_REQ = 4202;
    private static final int CAM_PERM_REQ = 4203;
    private static final int NOTIF_PERM_REQ = 4204;

    private final String bridgeNonce = UUID.randomUUID().toString();
    private final CopyOnWriteArraySet<HttpURLConnection> activeConnections = new CopyOnWriteArraySet<>();
    private final OkHttpClient wsClient = new OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build();
    private volatile WebSocket roomWs = null;
    private volatile boolean roomWsConnected = false;
    private volatile WatchlivoSecurePrefs securePrefs;

    private WatchlivoSecurePrefs getSecurePrefs() {
        if (securePrefs == null) {
            securePrefs = new WatchlivoSecurePrefs(this, "watchlivo_secure");
        }
        return securePrefs;
    }

    private volatile String tenorApiKey = "";
    private volatile long tenorKeyFetchedMs = 0;

    private FrameLayout outerFrame;
    private LinearLayout rootLayout;
    private LinearLayout stageContainer;
    private FrameLayout platformHostFrame;
    private NativeNetflixPlayerView nativeNetflixPlayer;
    private WatchlivoCamOverlay camOverlay;
    private volatile boolean pendingCamStart = false;
    private volatile double camRelaySinceTs = 0.0;
    private volatile int camRelaySeq = 0;
    private volatile boolean hasRemoteCamPeers = false;
    private volatile boolean isPollingCamRelay = false;
    private volatile boolean isPostingCamFrame = false;
    private WebView uiWebView;
    private WebView platformWebView;
    private WebView chatWebView;

    private View customFullscreenView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private PermissionRequest pendingAudioPermissionRequest;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService netPool = Executors.newFixedThreadPool(6);

    private volatile boolean stageVisible = false;
    private volatile boolean chatVisible = false;
    private volatile boolean theaterMode = false;
    private volatile boolean urlBarExpanded = false;
    private volatile boolean modalOverlayActive = false;
    private volatile boolean preciseSync = true;
    private volatile boolean uiReady = false;
    private volatile boolean destroyed = false;
    private volatile boolean isHostPaused = false;
    private volatile boolean chatMicActive = false;
    private volatile boolean camActiveFlag = false;

    private volatile String activePlatform = "watchlivo";
    private volatile String lastAutoRoomUrl = "";
    private volatile long skipNativeNetflixUntilMs = 0;
    private volatile String wlAuthToken = "";
    private volatile String wlUserName = "İzleyici";
    private volatile String wlUserUid = "";
    private volatile String wlEdgeToken = "";
    private volatile long wlTokenFetchedMs = 0;

    private volatile String roomId = "";
    private volatile String roomTitle = "";
    private volatile String roomClientId = "";
    private volatile String roomClientToken = "";
    private volatile String roomSyncToken = "";
    private volatile String lastSyncedRoomMediaUrl = "";
    private volatile boolean roomIsHost = false;
    private volatile boolean roomIsCoHost = false;
    private volatile String roomPlayMode = "leader";
    private volatile String roomVoipMode = "all";
    private volatile String roomHostId = "";
    private volatile JSONObject lastRoomSnapshot = null;
    private volatile JSONObject lastRoomMedia = null;
    private volatile double clockOffsetSec = 0.0;
    private volatile double bestClockRttSec = Double.POSITIVE_INFINITY;
    private volatile int clockSamples = 0;
    private volatile long lastHardSeekMs = 0;
    private volatile int roomRev = 0;
    private final AtomicLong roomEpoch = new AtomicLong(0);
    private volatile boolean lobbyPendingNotified = false;
    private volatile boolean isSyncingRoom = false;
    private volatile long lastRemoteApplyMs = 0;
    private volatile long lastHeartbeatMs = 0;
    private volatile long lastNativeEventSyncMs = 0;
    private volatile long lastWebViewRateSyncMs = 0;
    private volatile long lastHookInjectMs = 0;
    private volatile String lastWebViewNavUrl = "";
    private final Set<String> seenReactionIds = ConcurrentHashMap.newKeySet();

    private volatile String pendingDeepLinkRoom = "";
    private volatile String pendingRoomWatchUrl = "";
    private volatile String pendingRoomWatchProvider = "";
    private volatile JSONObject lastSyncedPrefs = null;
    private ValueCallback<Uri[]> filePathCallback;

    private static final Map<String, String[]> PLATFORM_HOME_LOGIN = new HashMap<>();
    static {
        PLATFORM_HOME_LOGIN.put("netflix", new String[]{"https://www.netflix.com/browse", "https://www.netflix.com/login", "netflix.com", "NetflixId,SecureNetflixId"});
        PLATFORM_HOME_LOGIN.put("disney", new String[]{"https://www.disneyplus.com/home", "https://www.disneyplus.com/login", "disneyplus.com", "blueId,dss-auth"});
        PLATFORM_HOME_LOGIN.put("prime", new String[]{"https://www.primevideo.com/", "https://www.primevideo.com/", "primevideo.com", "at-main,sess-at-main"});
        PLATFORM_HOME_LOGIN.put("max", new String[]{"https://play.max.com/", "https://play.max.com/", "max.com", "authToken,gt"});
        PLATFORM_HOME_LOGIN.put("hbo", new String[]{"https://play.max.com/", "https://play.max.com/", "max.com", "authToken,gt"});
        PLATFORM_HOME_LOGIN.put("crunchyroll", new String[]{"https://www.crunchyroll.com/", "https://sso.crunchyroll.com/login", "crunchyroll.com", "etp_rt"});
        PLATFORM_HOME_LOGIN.put("youtube", new String[]{"https://www.youtube.com/", "https://accounts.google.com/ServiceLogin?service=youtube", "youtube.com", "SAPISID,SID,LOGIN_INFO"});
        PLATFORM_HOME_LOGIN.put("twitch", new String[]{"https://www.twitch.tv/", "https://www.twitch.tv/login", "twitch.tv", "auth-token,login"});
        PLATFORM_HOME_LOGIN.put("drive", new String[]{"https://drive.google.com/", "https://accounts.google.com/ServiceLogin?service=wise", "drive.google.com", "SAPISID,SID"});
        PLATFORM_HOME_LOGIN.put("gphotos", new String[]{"https://photos.google.com/", "https://accounts.google.com/ServiceLogin?service=lh2", "photos.google.com", "SAPISID,SID"});
        PLATFORM_HOME_LOGIN.put("pluto", new String[]{"https://pluto.tv/live-tv", "https://pluto.tv/live-tv", "pluto.tv", "pluto_session"});
        PLATFORM_HOME_LOGIN.put("tubi", new String[]{"https://tubitv.com/home", "https://tubitv.com/login", "tubitv.com", "at,user_id"});
        PLATFORM_HOME_LOGIN.put("karaoke", new String[]{"https://www.youtube.com/results?search_query=karaoke+lyrics", "https://www.youtube.com/", "youtube.com", "SAPISID,SID"});
        PLATFORM_HOME_LOGIN.put("soundcloud", new String[]{"https://soundcloud.com/", "https://soundcloud.com/signin", "soundcloud.com", "oauth_token"});
        PLATFORM_HOME_LOGIN.put("vimeo", new String[]{"https://vimeo.com/watch", "https://vimeo.com/log_in", "vimeo.com", "vimeo,is_logged_in"});
        PLATFORM_HOME_LOGIN.put("vk", new String[]{"https://vk.com/video", "https://vk.com/", "vk.com", "remixsid,remixnsid"});
        PLATFORM_HOME_LOGIN.put("rutube", new String[]{"https://rutube.ru/", "https://rutube.ru/", "rutube.ru", "user_id"});
        PLATFORM_HOME_LOGIN.put("x", new String[]{"https://x.com/home", "https://x.com/i/flow/login", "x.com", "auth_token"});
        PLATFORM_HOME_LOGIN.put("web", new String[]{"https://www.google.com/", "https://www.google.com/", "", ""});
    }

    private static String buildPlatformHookJs(String nonce) {
        String quotedNonce = JSONObject.quote(nonce != null ? nonce : "");
        return "((__wlNonce) => {" +
        "if (window.__wlHookReady) return; window.__wlHookReady = true;" +
        "let __wlSuppressUntil = 0;" +
        "window.__wlSubState = null;" +
        "window.addEventListener('message', (ev) => {" +
        "try{" +
        "const d = ev && ev.data;" +
        "if (!d || d.__wlSub !== 1) return;" +
        "window.__wlSubState = { hasVideo: Boolean(d.hasVideo), isLive: Boolean(d.isLive), paused: Boolean(d.paused), currentTime: Number(d.currentTime || 0), duration: Number(d.duration || 0), playbackRate: Number(d.playbackRate || 1), muted: Boolean(d.muted), ts: Date.now() };" +
        "if (d.ev && Date.now() >= __wlSuppressUntil && d.hasVideo && !d.isLive) {" +
        "window.WatchlivoPlatform && window.WatchlivoPlatform.onVideoEvent(__wlNonce, String(d.ev), Number(d.currentTime || 0), Boolean(d.paused));" +
        "}" +
        "}catch(_){}" +
        "});" +
        "function getNf(){try{const vp=window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;if(!vp)return null;const ids=vp.getAllPlayerSessionIds?.()||[];const w=ids.find(i=>String(i).startsWith('watch-'))||ids[0];return w?vp.getVideoPlayerBySessionId(w):null;}catch(_){return null;}}" +
        "function queryAllMedia(root,out){if(!root)return;try{root.querySelectorAll('video,audio').forEach(el=>out.push(el));root.querySelectorAll('iframe').forEach(fr=>{try{if(fr.contentDocument)queryAllMedia(fr.contentDocument,out);}catch(_){}});root.querySelectorAll('*').forEach(el=>{if(el.shadowRoot)queryAllMedia(el.shadowRoot,out);});}catch(_){}}" +
        "function isYouTubeAd(){try{if(!/(^|\\.)youtube\\.com$/i.test(location.hostname||''))return false;const p=document.querySelector('.html5-video-player');return !!(p&&(p.classList.contains('ad-showing')||p.classList.contains('ad-interrupting')));}catch(_){return false;}}" +
        "function isNetflixPreview(){try{return /(^|\\.)netflix\\.com$/i.test(location.hostname||'')&&!/^\\/watch\\//i.test(location.pathname||'');}catch(_){return false;}}" +
        "function findV(){if(isNetflixPreview())return null;const all=[];queryAllMedia(document,all);const vs=all.filter(x=>x.tagName==='VIDEO');const isSc=/(^|\\.)soundcloud\\.com$/i.test(location.hostname||'');const pool=vs.length?vs:(isSc?all:[]);const best=pool.find(x=>!x.paused&&x.readyState>0&&((Number.isFinite(x.duration)&&x.duration>10)||x.duration===Infinity))||pool.find(x=>!x.paused&&x.readyState>0)||pool.find(x=>Number.isFinite(x.duration)&&x.duration>10)||pool[0]||null;if(best&&!best.__wlEvBound){best.__wlEvBound=true;const emit=(evName)=>{try{if(Date.now()<__wlSuppressUntil||isYouTubeAd()||isNetflixPreview())return;const st=window.__wlGetVideoState();if(!st||!st.hasVideo||st.isLive)return;window.WatchlivoPlatform&&window.WatchlivoPlatform.onVideoEvent(__wlNonce,evName,Number(st.currentTime||0),Boolean(st.paused));}catch(_){}};best.addEventListener('play',()=>emit('play'));best.addEventListener('pause',()=>emit('pause'));best.addEventListener('seeked',()=>emit('seek'));best.addEventListener('ratechange',()=>emit('rate'));}return best;}" +
        "if(!window.__wlSpaScan){window.__wlSpaScan=setInterval(()=>{try{findV();}catch(_){}},750);}" +
        "function getTitle(){const nf=document.querySelector('[data-uia=\"video-title\"]');if(nf){const p=Array.from(nf.querySelectorAll('h4,span')).map(x=>(x.textContent||'').trim()).filter(Boolean);const j=[...new Set(p)].join(' · ')||(nf.textContent||'').trim();if(j)return j;}const yt=document.querySelector('h1.ytd-watch-metadata,h2.slim-video-information-title');if(yt&&yt.textContent.trim())return yt.textContent.trim();const pv=document.querySelector('.atvwebplayersdk-title-text,[data-automation-id=\"title\"],[data-testid*=\"title\"]');if(pv&&pv.textContent.trim())return pv.textContent.trim();const gd=document.querySelector('[data-tooltip][role=\"heading\"],.ndfHFb-c4YZDc-Wrql6b-V1ur5d');if(gd&&gd.textContent.trim())return gd.textContent.trim();return document.title||'';}" +
        "function getPoster(){try{const u=location.href||'';const ytm=u.match(/(?:youtube\\.com\\/(?:watch\\?(?:[^#]*&)?v=|shorts\\/|live\\/)|youtu\\.be\\/)([a-zA-Z0-9_-]{11})/);if(ytm)return 'https://i.ytimg.com/vi/'+ytm[1]+'/hqdefault.jpg';const twm=u.match(/twitch\\.tv\\/([a-zA-Z0-9_]{2,32})\\/?(?:\\?|$)/);if(twm&&!/^(directory|videos|login|settings|search)$/i.test(twm[1]))return 'https://static-cdn.jtvnw.net/previews-ttv/live_user_'+twm[1].toLowerCase()+'-440x248.jpg';const nfm=u.match(/netflix\\.com\\/watch\\/(\\d+)/);if(nfm&&window.netflix?.falcorCache?.videos?.[nfm[1]]){const vv=window.netflix.falcorCache.videos[nfm[1]];const art=vv?.storyArt?.value?.url||vv?.boxarts?.['_342x192']?.jpg?.value?.url||vv?.interestingMoment?.['_342x192']?.jpg?.value?.url||'';if(art)return art.replace(/^https?:\\/\\/occ-[^/]+\\.nflxso\\.net/i,'https://occ.a.nflxso.net');}const og=document.querySelector('meta[property=\"og:image\"],meta[name=\"twitter:image\"]')?.getAttribute('content')||'';if(/^https?:\\/\\//i.test(og))return og.replace(/^https?:\\/\\/occ-[^/]+\\.nflxso\\.net/i,'https://occ.a.nflxso.net');const v=findV();if(v&&v.poster&&/^https?:\\/\\//i.test(v.poster))return v.poster;if(/(^|\\.)netflix\\.com$/i.test(location.hostname||'')){const im=Array.from(document.querySelectorAll('img[src*=\"nflxso.net\"]')).find(x=>x.naturalWidth>=240&&!/avatar|profile/i.test(x.src));if(im)return im.src.replace(/^https?:\\/\\/occ-[^/]+\\.nflxso\\.net/i,'https://occ.a.nflxso.net');}}catch(_){}return '';}" +
        "window.__wlFloatReaction=(emoji,sender)=>{try{let h=document.getElementById('__wl-react-layer');if(!h){h=document.createElement('div');h.id='__wl-react-layer';h.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;';const s=document.createElement('style');s.textContent='@keyframes __wlRx{0%{opacity:0;transform:translateY(0) scale(.65)}16%{opacity:1;transform:translateY(-34px) scale(1.18)}85%{opacity:.92;transform:translateY(-190px) scale(1.04)}100%{opacity:0;transform:translateY(-260px) scale(.9)}}';h.appendChild(s);(document.body||document.documentElement).appendChild(h);}const el=document.createElement('div');el.style.cssText='position:absolute;bottom:42px;right:'+(8+Math.random()*22).toFixed(1)+'%;display:flex;flex-direction:column;align-items:center;animation:__wlRx 2.1s ease-out forwards;';const sp=document.createElement('span');sp.textContent=String(emoji||'🔥');sp.style.fontSize='34px';el.appendChild(sp);if(sender){const lb=document.createElement('span');lb.textContent=String(sender).slice(0,14);lb.style.cssText='font:700 10px sans-serif;color:#fff;background:rgba(0,0,0,.72);padding:2px 6px;border-radius:99px;';el.appendChild(lb);}h.appendChild(el);setTimeout(()=>el.remove(),2200);}catch(_){}};" +
        "window.__wlGetVideoState=()=>{const t=getTitle(),poster=getPoster();if(isYouTubeAd()||isNetflixPreview())return{hasVideo:false,isAd:isYouTubeAd(),title:t,poster,url:location.href};const v=findV(),nf=getNf();if(!v&&!nf){const sub=window.__wlSubState;if(sub&&sub.hasVideo&&(Date.now()-sub.ts)<3500){return{hasVideo:true,isLive:sub.isLive,paused:sub.paused,currentTime:sub.currentTime,duration:sub.duration,playbackRate:sub.playbackRate||1,muted:sub.muted,title:t,poster,url:location.href};}return{hasVideo:false,title:t,poster,url:location.href};}const cur=nf&&nf.getCurrentTime?Number(nf.getCurrentTime()||0)/1000:Number(v?.currentTime||0);const rawDur=nf&&nf.getDuration?Number(nf.getDuration()||0)/1000:Number(v?.duration||0);const isLive=(v&&v.duration===Infinity)||/(^|\\.)(twitch\\.tv|pluto\\.tv)$/i.test(location.hostname||'');const dur=Number.isFinite(rawDur)?rawDur:0;const paused=nf&&nf.isPaused?Boolean(nf.isPaused()):Boolean(v?.paused);const muted=nf&&nf.isMuted?Boolean(nf.isMuted()):Boolean(v?.muted);return{hasVideo:true,isLive,paused,currentTime:cur,duration:dur,playbackRate:Number(v?.playbackRate||1),muted,title:t,poster,url:location.href};};" +
        "window.__wlControlVideo=(a,val)=>{if(isYouTubeAd())return{ok:false};const v=findV(),nf=getNf();__wlSuppressUntil=Date.now()+900;if(!v&&!nf){try{document.querySelectorAll('iframe').forEach(fr=>{try{fr.contentWindow&&fr.contentWindow.postMessage({__wlSubCmd:1,a,val},'*');}catch(_){}});}catch(_){}return{ok:Boolean(window.__wlSubState&&window.__wlSubState.hasVideo)};}const isNf=/(^|\\.)netflix\\.com$/i.test(location.hostname||'');if(nf){try{if(a==='play')nf.play?.();else if(a==='pause')nf.pause?.();else if(a==='toggle'){if(nf.isPaused?.())nf.play?.();else nf.pause?.();}else if(a==='seek'&&typeof val==='number')nf.seek?.(Math.max(0,Math.round(val*1000)));else if(a==='skip'&&typeof val==='number'){const cm=Number(nf.getCurrentTime?.()||((v?.currentTime||0)*1000));nf.seek?.(Math.max(0,Math.round(cm+val*1000)));}else if(a==='rate'&&typeof val==='number'){const r=Math.max(0.5,Math.min(2.0,val));if(v&&Math.abs((v.playbackRate||1)-r)>0.01)v.playbackRate=r;}else if(a==='mute'){const nx=!Boolean((nf.isMuted?.())||(v?v.muted:false));try{nf.setMuted?.(nx);}catch(_){}if(v)v.muted=nx;}else if(a==='volume'&&typeof val==='number'){const lv=Math.max(0,Math.min(1,val));try{nf.setVolume?.(lv);}catch(_){}if(v)v.volume=lv;}}catch(_){}return{ok:true};}if(isNf){if(a==='play'&&v)v.play().catch(()=>{});else if(a==='pause'&&v)v.pause();else if(a==='toggle'&&v){if(v.paused)v.play().catch(()=>{});else v.pause();}else if(a==='rate'&&v&&typeof val==='number'){const r=Math.max(0.5,Math.min(2.0,val));if(Math.abs((v.playbackRate||1)-r)>0.01)v.playbackRate=r;}else if(a==='mute'&&v)v.muted=!v.muted;else if(a==='volume'&&v&&typeof val==='number')v.volume=Math.max(0,Math.min(1,val));return{ok:true};}if(a==='play')v.play().catch(()=>{});else if(a==='pause')v.pause();else if(a==='toggle'){if(v.paused)v.play().catch(()=>{});else v.pause();}else if(a==='seek'&&typeof val==='number')v.currentTime=Math.max(0,val);else if(a==='skip'&&typeof val==='number')v.currentTime=Math.max(0,(v.currentTime||0)+val);else if(a==='rate'&&typeof val==='number'){const r=Math.max(0.5,Math.min(2.0,val));if(Math.abs((v.playbackRate||1)-r)>0.01)v.playbackRate=r;}else if(a==='mute')v.muted=!v.muted;else if(a==='volume'&&typeof val==='number')v.volume=Math.max(0,Math.min(1,val));return{ok:true};};" +
        "if(/(^|\\.)netflix\\.com$/i.test(location.hostname||'')){" +
        "const __wlExtractNfMeta=(id,el)=>{let t='',p='';try{const vids=window.netflix?.falcorCache?.videos;const fc=vids?.[id];if(fc){const ancId=fc?.ancestor?.value?.[1]||fc?.summary?.value?.ancestorId||'';const anc=(ancId&&vids?.[ancId])?vids[ancId]:null;t=(anc?.title?.value||anc?.summary?.value?.title||fc?.title?.value||fc?.summary?.value?.title||'');p=anc?.storyArt?.value?.url||fc?.storyArt?.value?.url||anc?.boxarts?.['_342x192']?.jpg?.value?.url||fc?.boxarts?.['_342x192']?.jpg?.value?.url||fc?.interestingMoment?.['_342x192']?.jpg?.value?.url||'';}}catch(_){}if(el){const card=el.closest('[data-uia*=\"title\"],.title-card,.previewModal--container,.episodeSelector-container');const modalTitle=document.querySelector('.previewModal--player-titleTreatment-logo,.previewModal--section-header,.titleModal-title');const mtTxt=modalTitle?.getAttribute('alt')||modalTitle?.textContent?.trim()||'';if(!t&&mtTxt)t=mtTxt;if(!t){const h=card?.querySelector('img[alt],[aria-label],.titleCard-title_text,h3,h4');t=h?.getAttribute('alt')||h?.getAttribute('aria-label')||h?.textContent?.trim()||'';}if(!p){const im=card?.querySelector('img[src*=\"nflxso.net\"]');if(im)p=im.src;}}if(!t){const m=document.querySelector('.previewModal--player-titleTreatment-logo,.titleCard-title_text,.billboard-row .title-logo,.billboard-title img[alt],[data-uia*=\"billboard\"] img[alt],.billboard-row img.title-logo,.billboard-row .fallback-text,.hero-image-wrapper img[alt]');t=m?.getAttribute('alt')||m?.textContent?.trim()||'';}if(p)p=p.replace(/^https?:\\/\\/occ-[^/]+\\.nflxso\\.net/i,'https://occ.a.nflxso.net');return{t:String(t||'').trim(),p:String(p||'').trim()};};" +
        "document.addEventListener('click',(ev)=>{try{const a=ev.target&&ev.target.closest?ev.target.closest('a[href*=\"/watch/\"]'):null;if(!a)return;const href=a.href||a.getAttribute('href')||'';const m=href.match(/\\/watch\\/(\\d+)/);if(!m)return;ev.preventDefault();ev.stopImmediatePropagation();const meta=__wlExtractNfMeta(m[1],a);window.WatchlivoPlatform&&window.WatchlivoPlatform.onNetflixWatch(__wlNonce,m[1],'https://www.netflix.com/watch/'+m[1],meta.t,meta.p);}catch(_){}},true);" +
        "const __wlWrapHist=(fn)=>function(s,ti,u){try{if(u){const m=String(u).match(/\\/watch\\/(\\d+)/);if(m){const meta=__wlExtractNfMeta(m[1],null);window.WatchlivoPlatform&&window.WatchlivoPlatform.onNetflixWatch(__wlNonce,m[1],'https://www.netflix.com/watch/'+m[1],meta.t,meta.p);return;}}}catch(_){}return fn.apply(this,arguments);};" +
        "try{history.pushState=__wlWrapHist(history.pushState);history.replaceState=__wlWrapHist(history.replaceState);}catch(_){}" +
        "const __wlSyncNfCtx=()=>{try{const rc=window.netflix?.reactContext?.models;let esn=rc?.esnAccessor?.data?.esn||rc?.inapp?.data?.esn||rc?.esnGeneratorModel?.data?.esn||rc?.memberContext?.data?.esn||'';if(!esn){for(const sc of document.scripts){const m=(sc.textContent||'').match(/\"esn\"\\s*:\\s*\"(NF[A-Z0-9-]{12,80})\"/);if(m){esn=m[1];break;}}}const bId=rc?.serverDefs?.data?.BUILD_IDENTIFIER||rc?.abContext?.data?.headers?.['X-Netflix.uiVersion']||'';const uiV=rc?.serverDefs?.data?.uiVersion||rc?.serverDefs?.data?.SHAKTI_VERSION||(bId?'shakti-'+bId:'');const clV=rc?.playerModel?.data?.config?.core?.assets?.version||'';const brV=rc?.browserInfo?.data?.version||'';if(esn||uiV||clV){window.WatchlivoPlatform&&window.WatchlivoPlatform.onNetflixContext(__wlNonce,String(esn),String(uiV),String(bId),String(clV),String(brV));}const pGuid=rc?.userInfo?.data?.guid||rc?.memberContext?.data?.userInfo?.guid||'';if(pGuid){window.WatchlivoPlatform&&window.WatchlivoPlatform.onNetflixProfile(__wlNonce,String(pGuid));}}catch(_){}};" +
        "__wlSyncNfCtx();setTimeout(__wlSyncNfCtx,1500);" +
        "}" +
        "})(" + quotedNonce + ");";
    }

    private static String buildSubFrameVideoBridgeJs() {
        return "(() => {" +
        "if (window === window.top || window.__wlSubReady) return; window.__wlSubReady = true;" +
        "let __wlSuppressUntil = 0;" +
        "function qAll(root,out){if(!root)return;try{root.querySelectorAll('video').forEach(el=>out.push(el));root.querySelectorAll('*').forEach(el=>{if(el.shadowRoot)qAll(el.shadowRoot,out);});}catch(_){}}" +
        "function pick(){const vs=[];qAll(document,vs);const b=vs.find(x=>!x.paused&&x.readyState>0)||vs.find(x=>Number.isFinite(x.duration)&&x.duration>5)||vs[0]||null;if(b&&!b.__wlSubBound){b.__wlSubBound=true;const post=(evName)=>{try{window.top.postMessage({__wlSub:1,ev:Date.now()<__wlSuppressUntil?'':evName,hasVideo:true,isLive:b.duration===Infinity,paused:Boolean(b.paused),currentTime:Number(b.currentTime||0),duration:Number.isFinite(b.duration)?Number(b.duration):0,playbackRate:Number(b.playbackRate||1),muted:Boolean(b.muted)},'*');}catch(_){}};b.addEventListener('play',()=>post('play'));b.addEventListener('pause',()=>post('pause'));b.addEventListener('seeked',()=>post('seek'));}return b;}" +
        "setInterval(()=>{try{const b=pick();if(!b)return;window.top.postMessage({__wlSub:1,ev:'',hasVideo:true,isLive:b.duration===Infinity,paused:Boolean(b.paused),currentTime:Number(b.currentTime||0),duration:Number.isFinite(b.duration)?Number(b.duration):0,playbackRate:Number(b.playbackRate||1),muted:Boolean(b.muted)},'*');}catch(_){}},600);" +
        "window.addEventListener('message',(ev)=>{try{const d=ev&&ev.data;if(!d||d.__wlSubCmd!==1)return;const b=pick();if(!b)return;__wlSuppressUntil=Date.now()+900;const a=d.a,val=d.val;if(a==='play')b.play().catch(()=>{});else if(a==='pause')b.pause();else if(a==='toggle'){if(b.paused)b.play().catch(()=>{});else b.pause();}else if(a==='seek'&&typeof val==='number')b.currentTime=Math.max(0,val);else if(a==='skip'&&typeof val==='number')b.currentTime=Math.max(0,(b.currentTime||0)+val);else if(a==='rate'&&typeof val==='number'){const r=Math.max(0.5,Math.min(2.0,val));if(Math.abs((b.playbackRate||1)-r)>0.01)b.playbackRate=r;}else if(a==='mute')b.muted=!b.muted;else if(a==='volume'&&typeof val==='number')b.volume=Math.max(0,Math.min(1,val));}catch(_){}});" +
        "})();";
    }

    // There was previously no crash reporting at all on Android: an uncaught exception just
    // killed the process silently, with nobody (not even a server log) ever finding out. This
    // posts to the same /api/telemetry endpoint bootstrap.js uses for web JS errors, so crashes
    // from either platform land in one place. It is deliberately synchronous (not posted via
    // netPool) because the process is about to die — an async executor task could simply never
    // run before the OS tears everything down.
    private void installCrashReporter() {
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            try {
                reportNativeCrashSync(throwable);
            } catch (Throwable ignored) { /* never let telemetry reporting mask the real crash */ }
            if (previous != null) {
                previous.uncaughtException(thread, throwable);
            } else {
                android.os.Process.killProcess(android.os.Process.myPid());
                System.exit(10);
            }
        });
    }

    private void reportNativeCrashSync(Throwable throwable) {
        java.io.StringWriter sw = new java.io.StringWriter();
        throwable.printStackTrace(new java.io.PrintWriter(sw));
        String stack = sw.toString();
        if (stack.length() > 4000) stack = stack.substring(0, 4000);
        JSONObject data = new JSONObject();
        JSONObject body = new JSONObject();
        try {
            data.put("message", String.valueOf(throwable.getMessage()));
            data.put("exceptionClass", throwable.getClass().getName());
            data.put("stack", stack);
            body.put("type", "native_crash");
            body.put("platform", "android");
            body.put("appVersion", APP_VERSION);
            body.put("data", data);
        } catch (Exception ignored) {
            return;
        }
        java.net.HttpURLConnection conn = null;
        try {
            java.net.URL url = new java.net.URL(WATCHLIVO_ORIGIN + "/api/telemetry");
            conn = (java.net.HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setConnectTimeout(2000);
            conn.setReadTimeout(2000);
            conn.setDoOutput(true);
            byte[] payload = body.toString().getBytes("UTF-8");
            conn.getOutputStream().write(payload);
            conn.getOutputStream().flush();
            conn.getResponseCode(); // forces the request to actually be sent before we move on
        } catch (Exception ignored) {
            // Best-effort only — a crash reporter must never throw or block the real crash path.
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installCrashReporter();
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(Color.BLACK);
            getWindow().setNavigationBarColor(Color.BLACK);
        }

        wlAuthToken = getSecurePrefs().getString("auth_token", "");

        pendingDeepLinkRoom = extractRoomCode(getIntent());
        requestRuntimePermissionsIfNeeded();

        outerFrame = new FrameLayout(this);
        outerFrame.setBackgroundColor(Color.BLACK);

        rootLayout = new LinearLayout(this);
        rootLayout.setOrientation(LinearLayout.VERTICAL);
        rootLayout.setBackgroundColor(Color.BLACK);
        applySystemBarInsets(rootLayout);

        uiWebView = new WebView(this);
        platformWebView = new WebView(this);
        chatWebView = createStickerAwareChatWebView();
        nativeNetflixPlayer = new NativeNetflixPlayerView(this, netPool);
        nativeNetflixPlayer.setApiAuthProvider(new WatchlivoCatalogResolver.ApiAuthProvider() {
            @Override
            public String getEdgeToken(boolean forceRefresh) {
                return ensureEdgeToken(forceRefresh);
            }
            @Override
            public String getBearerToken() {
                return wlAuthToken != null ? wlAuthToken : "";
            }
        });
        nativeNetflixPlayer.setSyncListener(new NativeNetflixPlayerView.SyncListener() {
            @Override
            public void onPlaybackEvent(String action, double currentTimeSec, boolean paused) {
                emitHostVideoEvent(action, currentTimeSec, paused);
            }
            @Override
            public void onTitleResolved(String title, String watchUrl) {
                if (!roomId.isEmpty() && !canControlPlayback()) return;
                if (lastResolvedCatalogMedia == null) {
                    postToUi(makeObj("type", "platform_nav", "provider", activePlatform, "url", watchUrl, "title", title));
                    if (!watchUrl.equals(lastAutoRoomUrl)) {
                        lastAutoRoomUrl = watchUrl;
                        triggerAutoWatch(watchUrl, title, lastSyncedPoster);
                    }
                }
            }
            @Override
            public void onCatalogResolved(WatchlivoCatalogResolver.CatalogResolution res, String activeStreamUrl) {
                activePlatform = res.provider;
                lastResolvedCatalogMedia = res.toMediaJson(activeStreamUrl);
                if (res.poster != null && !res.poster.isEmpty()) lastSyncedPoster = res.poster;
                postToUi(makeObj("type", "platform_nav", "provider", res.provider, "url", activeStreamUrl, "title", res.title));
                if ((roomId.isEmpty() || canControlPlayback()) && !activeStreamUrl.equals(lastAutoRoomUrl)) {
                    lastAutoRoomUrl = activeStreamUrl;
                    triggerAutoWatch(activeStreamUrl, res.title, res.poster);
                }
            }
            @Override
            public void onPlayerReadyForInitialSync() {
                if (!roomId.isEmpty() && !roomIsHost && lastRoomMedia != null) {
                    applyRemoteDrift(lastRoomMedia, true);
                }
            }
            @Override
            public void onControlLockedAttempt() {
                postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu oynatmayı kontrol edebilir"));
            }
            @Override
            public void onCameraToggleRequested() {
                mainHandler.post(MainActivity.this::toggleNativeCamera);
            }
            @Override
            public void onSpeedChanged(double rate) {
                if (!roomId.isEmpty() && canControlPlayback()) {
                    netPool.execute(() -> {
                        try {
                            sendRoomSyncAction(new JSONObject().put("type", "rate").put("rate", rate));
                        } catch (Exception ignored) {}
                    });
                }
            }
            @Override
            public void onRoomToolsRequested() {
                mainHandler.post(MainActivity.this::showRoomToolsDialog);
            }
            @Override
            public void onNativePlayerActiveChanged(boolean activeNow) {
                postToUi(makeObj("type", "native_player_state", "active", activeNow));
                mainHandler.post(() -> {
                    if (platformWebView != null) {
                        if (activeNow) {
                            platformWebView.onPause();
                            platformWebView.setVisibility(View.GONE);
                        } else {
                            platformWebView.setVisibility(View.VISIBLE);
                            platformWebView.onResume();
                        }
                    }
                });
            }
            @Override
            public void onCloseRequested() {
                if (!roomId.isEmpty() && canControlPlayback()) {
                    emitHostVideoEvent("pause", 0, true);
                }
                postToUi(makeObj("type", "native_player_state", "active", false));
                skipNativeNetflixUntilMs = System.currentTimeMillis() + 4000;
                if ("watchlivo".equalsIgnoreCase(activePlatform)) {
                    stageVisible = false;
                    if (theaterMode) theaterMode = false;
                    updateLayoutState();
                    if (platformWebView != null) platformWebView.loadUrl("about:blank");
                    postToUi(makeObj("type", "return_to_catalog", "provider", "watchlivo"));
                    return;
                }
                String[] spec = PLATFORM_HOME_LOGIN.get(activePlatform);
                String fallbackBrowse = (spec != null && spec.length > 0) ? spec[0] : "https://www.netflix.com/browse";
                boolean safeBrowse = lastPlatformBrowseUrl.startsWith("https://")
                    && !lastPlatformBrowseUrl.contains("player.watchlivo.local")
                    && !isCatalogWatchUrl(lastPlatformBrowseUrl);
                String backTarget = safeBrowse ? lastPlatformBrowseUrl : fallbackBrowse;
                if (platformWebView != null) {
                    String cur = platformWebView.getUrl();
                    if (cur == null || cur.isEmpty() || "about:blank".equals(cur) || cur.contains("player.watchlivo.local") || isCatalogWatchUrl(cur)) {
                        loadPlatformUrl(backTarget, activePlatform);
                    }
                }
            }
            @Override
            public void onReloginRequested() {
                clearNetflixCookiesAndSession();
                loadPlatformUrl("https://www.netflix.com/login", "netflix");
            }
            @Override
            public void onFallbackWebRequested(String watchUrl) {
                skipNativeNetflixUntilMs = System.currentTimeMillis() + 15000;
                if (watchUrl != null && !watchUrl.isEmpty()) {
                    mainHandler.post(() -> loadPlatformUrl(watchUrl, activePlatform));
                }
            }
        });

        camOverlay = new WatchlivoCamOverlay(this, netPool);
        camOverlay.setRelayCallback(new WatchlivoCamOverlay.FrameRelayCallback() {
            @Override
            public void onFrameReady(String b64Jpeg) {
                if (isPostingCamFrame || b64Jpeg == null || b64Jpeg.isEmpty() || b64Jpeg.length() > 48000) return;
                final String rid = roomId, cid = roomClientId, ctok = roomClientToken;
                if (rid == null || rid.isEmpty() || cid == null || cid.isEmpty()) return;
                isPostingCamFrame = true;
                final int seq = ++camRelaySeq;
                try {
                    JSONObject body = new JSONObject()
                        .put("clientId", cid)
                        .put("clientToken", ctok)
                        .put("seq", seq)
                        .put("kind", "cam")
                        .put("mime", "image/jpeg")
                        .put("b64", b64Jpeg);
                    callWatchlivoApi("POST", "/api/rave/voice-relay/" + urlEnc(rid), body.toString());
                } catch (Exception ignored) {
                } finally {
                    isPostingCamFrame = false;
                }
            }
            @Override
            public void onCameraStateChanged(boolean activeNow) {
                camActiveFlag = activeNow;
                if (nativeNetflixPlayer != null) nativeNetflixPlayer.setCamActive(activeNow);
                postToUi(makeObj("type", "cam_state", "active", activeNow));
                if (!roomId.isEmpty()) {
                    netPool.execute(() -> {
                        try {
                            JSONObject vs = new JSONObject()
                                .put("type", "voice_state")
                                .put("cam", activeNow)
                                .put("inCall", activeNow || chatMicActive);
                            sendRoomSyncAction(vs);
                        } catch (Exception ignored) {}
                    });
                }
            }
            @Override
            public void onCameraError(String message) {
                postToUi(makeObj("type", "toast", "text", message));
            }
        });

        platformHostFrame = new FrameLayout(this);
        platformHostFrame.setBackgroundColor(Color.BLACK);
        platformHostFrame.addView(platformWebView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        platformHostFrame.addView(nativeNetflixPlayer, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        platformHostFrame.addView(camOverlay, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        stageContainer = new LinearLayout(this);
        stageContainer.setBackgroundColor(Color.BLACK);
        stageContainer.addView(platformHostFrame);
        stageContainer.addView(chatWebView);

        rootLayout.addView(uiWebView);
        rootLayout.addView(stageContainer);
        outerFrame.addView(rootLayout, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(outerFrame);

        configureShellWebView(uiWebView, "ui");
        configureShellWebView(chatWebView, "chat");
        configurePlatformWebView(platformWebView);

        updateLayoutState();

        uiWebView.loadUrl(UI_ORIGIN + "index.html");
        chatWebView.loadUrl(UI_ORIGIN + "chat.html");

        startPollers();
    }

    private void applySystemBarInsets(View target) {
        if (Build.VERSION.SDK_INT >= 23) {
            target.setOnApplyWindowInsetsListener((v, insets) -> {
                int top = 0, bottom = 0, left = 0, right = 0;
                if (Build.VERSION.SDK_INT >= 30) {
                    Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    top = bars.top;
                    bottom = bars.bottom;
                    left = bars.left;
                    right = bars.right;
                } else {
                    top = insets.getSystemWindowInsetTop();
                    bottom = insets.getSystemWindowInsetBottom();
                    left = insets.getSystemWindowInsetLeft();
                    right = insets.getSystemWindowInsetRight();
                }
                v.setPadding(left, top, right, bottom);
                return insets;
            });
            target.requestApplyInsets();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        Uri data = intent.getData();
        String code = extractRoomCode(intent);
        if (!code.isEmpty()) {
            if (uiReady) {
                postToUi(makeObj("type", "deep_link_join", "roomId", code));
            } else {
                pendingDeepLinkRoom = code;
            }
        }
    }

    /** Android Credential Manager ile native "Google ile Giriş Yap" akışını başlatır (hesap seçici, tarayıcı yok). */
    private void startGoogleCredentialSignIn() {
        GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(GOOGLE_WEB_CLIENT_ID).build();
        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(option)
                .build();
        CredentialManager credentialManager = CredentialManager.create(this);
        credentialManager.getCredentialAsync(
                this,
                request,
                new android.os.CancellationSignal(),
                getMainExecutor(),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse result) {
                        handleGoogleCredentialResult(result.getCredential());
                    }

                    @Override
                    public void onError(GetCredentialException e) {
                        postToUi(makeObj("type", "google_auth_result", "ok", false, "error", "Google girişi iptal edildi ya da tamamlanamadı."));
                    }
                });
    }

    private void handleGoogleCredentialResult(Credential credential) {
        if (!(credential instanceof CustomCredential)
                || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
            postToUi(makeObj("type", "google_auth_result", "ok", false, "error", "Desteklenmeyen kimlik bilgisi türü."));
            return;
        }
        final String idToken;
        try {
            idToken = GoogleIdTokenCredential.createFrom(((CustomCredential) credential).getData()).getIdToken();
        } catch (RuntimeException e) {
            postToUi(makeObj("type", "google_auth_result", "ok", false, "error", "Google kimliği okunamadı."));
            return;
        }
        netPool.execute(() -> {
            try {
                JSONObject body = new JSONObject().put("provider", "google").put("idToken", idToken);
                JSONObject res = callWatchlivoApi("POST", "/api/auth/oauth", body.toString());
                JSONObject data2 = res != null ? res.optJSONObject("data") : null;
                boolean ok = res != null && res.optBoolean("ok", false) && data2 != null && data2.optBoolean("ok", false);
                String tok = ok ? data2.optString("authToken", data2.optString("token", "")) : "";
                if (ok && !tok.isEmpty()) {
                    finishGoogleAuth(tok, data2.optJSONObject("user"));
                } else {
                    String err = data2 != null ? data2.optString("error", "Google girişi doğrulanamadı.") : "Google girişi doğrulanamadı.";
                    postToUi(makeObj("type", "google_auth_result", "ok", false, "error", err));
                }
            } catch (Exception e) {
                postToUi(makeObj("type", "google_auth_result", "ok", false, "error", "Bağlantı hatası. Lütfen tekrar deneyin."));
            }
        });
    }

    private void finishGoogleAuth(String authToken, JSONObject user) {
        String name = user != null ? user.optString("name", "Üye") : "Üye";
        String uid = user != null ? user.optString("uid", user.optString("id", "")) : "";
        wlUserName = name; wlUserUid = uid; wlAuthToken = authToken;
        getSecurePrefs().putString("auth_token", authToken);
        postToUi(makeObj("type", "google_auth_result", "ok", true, "token", authToken, "user", user));
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        updateLayoutState();
    }

    @Override
    public void onBackPressed() {
        if (customFullscreenView != null && customViewCallback != null) {
            try { customViewCallback.onCustomViewHidden(); } catch (Exception ignored) {}
            return;
        }
        if (modalOverlayActive) {
            uiWebView.evaluateJavascript("window.closeModal && window.closeModal()", null);
            return;
        }
        if (theaterMode) {
            theaterMode = false;
            updateLayoutState();
            postToUi(makeObj("type", "theater_state", "theater", false));
            return;
        }
        if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
            nativeNetflixPlayer.stopAndHide();
            if (!roomId.isEmpty() && canControlPlayback()) {
                emitHostVideoEvent("pause", 0, true);
            }
            postToUi(makeObj("type", "native_player_state", "active", false));
            skipNativeNetflixUntilMs = System.currentTimeMillis() + 4000;
            if ("watchlivo".equalsIgnoreCase(activePlatform)) {
                stageVisible = false;
                if (theaterMode) theaterMode = false;
                updateLayoutState();
                if (platformWebView != null) platformWebView.loadUrl("about:blank");
                postToUi(makeObj("type", "return_to_catalog", "provider", "watchlivo"));
            } else {
                String[] spec = PLATFORM_HOME_LOGIN.get(activePlatform);
                String fallbackBrowse = (spec != null && spec.length > 0) ? spec[0] : "https://www.netflix.com/browse";
                boolean safeBrowse = lastPlatformBrowseUrl.startsWith("https://")
                    && !lastPlatformBrowseUrl.contains("player.watchlivo.local")
                    && !isCatalogWatchUrl(lastPlatformBrowseUrl);
                String backTarget = safeBrowse ? lastPlatformBrowseUrl : fallbackBrowse;
                if (platformWebView != null) {
                    String cur = platformWebView.getUrl();
                    if (cur == null || cur.isEmpty() || "about:blank".equals(cur) || cur.contains("player.watchlivo.local") || isCatalogWatchUrl(cur)) {
                        loadPlatformUrl(backTarget, activePlatform);
                    }
                }
            }
            return;
        }
        if (stageVisible) {
            if (platformWebView != null && platformWebView.canGoBack()) {
                platformWebView.goBack();
                return;
            }
            uiWebView.evaluateJavascript("window.goHome && window.goHome('home')", null);
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        isHostPaused = true;
        boolean inPip = Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode();
        if (camOverlay != null && !inPip) camOverlay.onHostPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        isHostPaused = false;
        if (camOverlay != null) camOverlay.onHostResume();
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        try {
            if (Build.VERSION.SDK_INT >= 26 && !isInPictureInPictureMode()) {
                boolean activePlayback = (stageVisible && !modalOverlayActive)
                    || (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive());
                if (activePlayback) {
                    PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
                        .setAspectRatio(new Rational(16, 9));
                    if (stageContainer != null) {
                        Rect sourceRect = new Rect();
                        if (stageContainer.getGlobalVisibleRect(sourceRect)
                            && sourceRect.width() >= 80 && sourceRect.height() >= 45) {
                            builder.setSourceRectHint(sourceRect);
                        }
                    }
                    enterPictureInPictureMode(builder.build());
                }
            }
        } catch (Throwable t) {
            Log.w("Watchlivo", "PiP enter skipped: " + t.getMessage());
        }
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        mainHandler.removeCallbacksAndMessages(null);
        leaveRoomAsync();
        stopRoomWebSocket();
        WatchlivoMediaService.stop(this);
        for (HttpURLConnection conn : activeConnections) {
            try { conn.disconnect(); } catch (Throwable ignored) {}
        }
        activeConnections.clear();
        try { wsClient.dispatcher().executorService().shutdownNow(); } catch (Throwable ignored) {}
        try { wsClient.connectionPool().evictAll(); } catch (Throwable ignored) {}
        if (filePathCallback != null) {
            try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) {}
            filePathCallback = null;
        }
        if (camOverlay != null) camOverlay.clearAll();
        if (nativeNetflixPlayer != null) nativeNetflixPlayer.destroy();
        destroyWebViewSafe(uiWebView);
        destroyWebViewSafe(chatWebView);
        destroyWebViewSafe(platformWebView);
        netPool.shutdownNow();
        super.onDestroy();
    }

    private void destroyWebViewSafe(WebView wv) {
        if (wv == null) return;
        try {
            ViewGroup parent = (ViewGroup) wv.getParent();
            if (parent != null) parent.removeView(wv);
            wv.stopLoading();
            wv.loadUrl("about:blank");
            wv.clearHistory();
            wv.removeAllViews();
            wv.destroy();
        } catch (Exception ignored) {}
    }

    @Override
    protected void onActivityResult(int reqCode, int resCode, Intent data) {
        super.onActivityResult(reqCode, resCode, data);
        if (reqCode == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resCode, data);
            if (results == null && resCode == RESULT_OK && data != null && data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == MIC_PERM_REQ && pendingAudioPermissionRequest != null) {
            PermissionRequest req = pendingAudioPermissionRequest;
            pendingAudioPermissionRequest = null;
            try {
                if (granted) req.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                else req.deny();
            } catch (Exception ignored) {}
        } else if (requestCode == CAM_PERM_REQ) {
            if (pendingCamStart) {
                pendingCamStart = false;
                if (granted && camOverlay != null) {
                    camOverlay.startSelfCamera(wlUserName);
                } else {
                    postToUi(makeObj("type", "toast", "text", "Kamera izni verilmedi"));
                }
            }
        }
    }

    private void toggleNativeCamera() {
        if (camOverlay == null) return;
        if (camOverlay.isSelfCamOn()) {
            camOverlay.stopSelfCamera();
            return;
        }
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            pendingCamStart = true;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAM_PERM_REQ);
            return;
        }
        camOverlay.startSelfCamera(wlUserName);
    }

    private void requestRuntimePermissionsIfNeeded() {
        if (Build.VERSION.SDK_INT >= 23) {
            List<String> perms = new ArrayList<>();
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                perms.add(Manifest.permission.RECORD_AUDIO);
            }
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                perms.add(Manifest.permission.POST_NOTIFICATIONS);
            }
            if (!perms.isEmpty()) {
                requestPermissions(perms.toArray(new String[0]), MIC_PERM_REQ);
            }
        }
    }

    private static String extractRoomCode(Intent intent) {
        if (intent == null) return "";
        Uri data = intent.getData();
        if (data == null) return "";
        String s = data.toString();
        Matcher m = Pattern.compile("(?:watchlivo://room/|watchlivo\\.online/(?:room/|\\?room=)|[?&]room=)([a-zA-Z0-9_-]{4,48})", Pattern.CASE_INSENSITIVE).matcher(s);
        return m.find() ? m.group(1) : "";
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void updateLayoutState() {
        if (destroyed) return;
        mainHandler.post(() -> {
            if (destroyed || uiWebView == null || stageContainer == null) return;
            boolean isLand = getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
            if (stageVisible && !modalOverlayActive) {
                int topH = dp(urlBarExpanded ? 92 : 56);
                uiWebView.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, topH));
                stageContainer.setVisibility(View.VISIBLE);
                stageContainer.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
                stageContainer.setOrientation(isLand ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);

                if (chatVisible) {
                    if (isLand) {
                        platformHostFrame.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 0.64f));
                        chatWebView.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 0.36f));
                    } else {
                        platformHostFrame.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 0.40f));
                        chatWebView.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 0.60f));
                    }
                    chatWebView.setVisibility(View.VISIBLE);
                } else {
                    platformHostFrame.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                    chatWebView.setVisibility(View.GONE);
                }
            } else {
                uiWebView.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                stageContainer.setVisibility(View.GONE);
            }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureShellWebView(WebView wv, final String role) {
        wv.setBackgroundColor(Color.BLACK);
        WebSettings ws = wv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setAllowFileAccess(false);

        wv.addJavascriptInterface(new ShellBridge(role), "WatchlivoAndroid");
        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                mainHandler.post(() -> {
                    try {
                        Uri origin = request.getOrigin();
                        if (origin == null || !UI_HOST.equalsIgnoreCase(origin.getHost())) {
                            request.deny();
                            return;
                        }
                        boolean wantsAudio = false;
                        for (String r : request.getResources()) {
                            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                                wantsAudio = true;
                                break;
                            }
                        }
                        if (!wantsAudio) {
                            request.deny();
                            return;
                        }
                        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                            pendingAudioPermissionRequest = request;
                            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC_PERM_REQ);
                        } else {
                            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                        }
                    } catch (Exception ignored) {
                        try { request.deny(); } catch (Exception ignored2) {}
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = cb;
                try {
                    Intent i = params.createIntent();
                    startActivityForResult(i, FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                return u == null || !UI_HOST.equalsIgnoreCase(u.getHost());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u != null && UI_HOST.equalsIgnoreCase(u.getHost())) {
                    String path = u.getPath();
                    if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                    if (path.contains("..")) return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                    String assetPath = "app_ui" + path;
                    try {
                        InputStream is = getAssets().open(assetPath);
                        String mime = guessMime(assetPath);
                        String enc = (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg")) ? "UTF-8" : null;
                        return new WebResourceResponse(mime, enc, is);
                    } catch (Exception e) {
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
                    }
                }
                return super.shouldInterceptRequest(view, req);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if ("ui".equals(role)) {
                    postToUi(makeObj("type", "host_state_sync", "hasAuthToken", !wlAuthToken.isEmpty(), "stageOpen", stageVisible, "chatOpen", chatVisible, "provider", activePlatform));
                } else if ("chat".equals(role)) {
                    postToChat(makeObj("type", "user_sync", "user", makeObj("name", wlUserName, "uid", wlUserUid)));
                    if (lastSyncedPrefs != null) {
                        postToChat(makeObj("type", "prefs_sync", "prefs", lastSyncedPrefs));
                    }
                }
            }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configurePlatformWebView(WebView wv) {
        wv.setBackgroundColor(Color.BLACK);
        WebSettings ws = wv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setSupportZoom(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setAllowFileAccess(false);
        // Strip "; wv" token so Google Sign-In / OAuth flows are not rejected as embedded WebView
        String ua = ws.getUserAgentString();
        if (ua != null) {
            Matcher cm = Pattern.compile("Chrome/(\\d+)\\.(\\d+\\.\\d+\\.\\d+)").matcher(ua);
            if (cm.find()) {
                chromeMajorVer = cm.group(1);
                chromeFullVer = cm.group(1) + "." + cm.group(2);
            }
            desktopChromeUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + chromeFullVer + " Safari/537.36";
            if (nativeNetflixPlayer != null) nativeNetflixPlayer.setDesktopUserAgent(desktopChromeUa);
            ua = ua.replace("; wv)", ")").replace("Version/4.0 ", "");
            mobileChromeUa = ua;
            ws.setUserAgentString(ua);
        }
        // Build native Chromium Client Hints metadata (Sec-CH-UA*, navigator.userAgentData) matching real Chromium version
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
                defaultUaMetadata = WebSettingsCompat.getUserAgentMetadata(ws);
                desktopUaMetadata = new UserAgentMetadata.Builder()
                    .setBrandVersionList(Arrays.asList(
                        new UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Chromium").setMajorVersion(chromeMajorVer).setFullVersion(chromeFullVer).build(),
                        new UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Not:A-Brand").setMajorVersion("24").setFullVersion("24.0.0.0").build(),
                        new UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Google Chrome").setMajorVersion(chromeMajorVer).setFullVersion(chromeFullVer).build()
                    ))
                    .setFullVersion(chromeFullVer)
                    .setPlatform("Windows")
                    .setPlatformVersion("15.0.0")
                    .setArchitecture("x86")
                    .setBitness(64)
                    .setMobile(false)
                    .setModel("")
                    .setWow64(false)
                    .build();
                desktopEdgeUaMetadata = new UserAgentMetadata.Builder()
                    .setBrandVersionList(Arrays.asList(
                        new UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Chromium").setMajorVersion("134").setFullVersion("134.0.0.0").build(),
                        new UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Not:A-Brand").setMajorVersion("24").setFullVersion("24.0.0.0").build(),
                        new UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Microsoft Edge").setMajorVersion("134").setFullVersion("134.0.0.0").build()
                    ))
                    .setFullVersion("134.0.0.0")
                    .setPlatform("Windows")
                    .setPlatformVersion("15.0.0")
                    .setArchitecture("x86")
                    .setBitness(64)
                    .setMobile(false)
                    .setModel("")
                    .setWow64(false)
                    .build();
            }
        } catch (Throwable ignored) {}
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true);
        wv.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        wv.getSettings().setJavaScriptCanOpenWindowsAutomatically(true);

        wv.addJavascriptInterface(new PlatformEventBridge(), "WatchlivoPlatform");
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(wv, buildSubFrameVideoBridgeJs(), Collections.singleton("*"));
            }
        } catch (Throwable ignored) {}

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                mainHandler.post(() -> {
                    try {
                        Uri origin = request.getOrigin();
                        String originHost = (origin != null && origin.getHost() != null) ? origin.getHost().toLowerCase(Locale.ROOT) : "";
                        if (hostMatches(originHost, "netflix.com")) {
                            request.deny();
                            return;
                        }
                        // Grant Widevine DRM (RESOURCE_PROTECTED_MEDIA_ID) for Disney+, Prime, Max, Crunchyroll
                        for (String r : request.getResources()) {
                            if (PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(r)) {
                                request.grant(new String[]{PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID});
                                return;
                            }
                        }
                        request.deny();
                    } catch (Exception ignored) {}
                });
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                mainHandler.post(() -> {
                    if (customFullscreenView != null) {
                        try { callback.onCustomViewHidden(); } catch (Exception ignored) {}
                        return;
                    }
                    customFullscreenView = view;
                    customViewCallback = callback;
                    rootLayout.setVisibility(View.GONE);
                    outerFrame.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                });
            }

            @Override
            public void onHideCustomView() {
                mainHandler.post(() -> {
                    if (customFullscreenView != null) {
                        outerFrame.removeView(customFullscreenView);
                        customFullscreenView = null;
                    }
                    if (customViewCallback != null) {
                        try { customViewCallback.onCustomViewHidden(); } catch (Exception ignored) {}
                        customViewCallback = null;
                    }
                    rootLayout.setVisibility(View.VISIBLE);
                });
            }
        });

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                if (u == null) return true;
                String s = u.toString();
                if (UI_HOST.equalsIgnoreCase(u.getHost())) return false;
                if (!(s.startsWith("http://") || s.startsWith("https://"))) return true;
                // Block Google Play Store app-install redirects triggered by streaming sites
                String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.ROOT) : "";
                if ("play.google.com".equals(host) && s.contains("/store/apps")) return true;
                if (s.startsWith("http://") && !"localhost".equals(host) && !"127.0.0.1".equals(host)) {
                    view.loadUrl("https://" + s.substring(7));
                    return true;
                }
                long nfId = extractNetflixWatchId(s);
                if (nfId > 0 && System.currentTimeMillis() > skipNativeNetflixUntilMs) {
                    if (!roomId.isEmpty() && !canControlPlayback()) {
                        postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu veya yetkili kişiler içerik değiştirebilir"));
                        return true;
                    }
                    launchNativeNetflixOfficial(nfId, s, view.getTitle(), "", false);
                    return true;
                }
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                long nfId = extractNetflixWatchId(url);
                if (nfId > 0 && System.currentTimeMillis() > skipNativeNetflixUntilMs) {
                    view.stopLoading();
                    if (!roomId.isEmpty() && !canControlPlayback()) {
                        postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu veya yetkili kişiler içerik değiştirebilir"));
                        return;
                    }
                    launchNativeNetflixOfficial(nfId, url, view.getTitle(), "", false);
                    return;
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u != null && UI_HOST.equalsIgnoreCase(u.getHost())) {
                    String path = u.getPath();
                    if (path == null || path.equals("/") || path.isEmpty()) path = "/player/local_player.html";
                    if (path.contains("..")) return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                    String assetPath = "app_ui" + path;
                    try {
                        InputStream is = getAssets().open(assetPath);
                        String mime = guessMime(assetPath);
                        String enc = (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg")) ? "UTF-8" : null;
                        return new WebResourceResponse(mime, enc, is);
                    } catch (Exception e) {
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
                    }
                }
                // Netflix ISP poster & profile avatar CDN rescue (occ-*.nflxso.net -> occ.a.nflxso.net)
                String h = (u != null && u.getHost() != null) ? u.getHost().toLowerCase(Locale.ROOT) : "";
                String fullPath = (u != null && u.getPath() != null) ? u.getPath().toLowerCase(Locale.ROOT) : "";
                if ((hostMatches(h, "netflix.com") && (fullPath.contains("/nq/msl_v1/") || fullPath.contains("/msl/playapi/") || fullPath.contains("/msl/")))
                    || ((hostMatches(h, "nflxext.com") || hostMatches(h, "nflxso.net") || hostMatches(h, "netflix.com")) && fullPath.contains("cadmium-playercore"))) {
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
                }
                if (h.startsWith("occ-") && h.endsWith(".nflxso.net")) {
                    try {
                        Map<String, String> cors = new HashMap<>();
                        cors.put("Access-Control-Allow-Origin", "*");
                        cors.put("Cache-Control", "public, max-age=86400");
                        if ("OPTIONS".equalsIgnoreCase(req.getMethod())) {
                            cors.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
                            return new WebResourceResponse("text/plain", "UTF-8", 204, "No Content", cors, new ByteArrayInputStream(new byte[0]));
                        }
                        String pq = u.getEncodedPath() + (u.getEncodedQuery() != null ? "?" + u.getEncodedQuery() : "");
                        HttpURLConnection c = (HttpURLConnection) new URL("https://occ.a.nflxso.net" + pq).openConnection();
                        c.setConnectTimeout(6000);
                        c.setReadTimeout(8000);
                        c.setRequestProperty("User-Agent", desktopChromeUa);
                        c.setRequestProperty("Referer", "https://www.netflix.com/");
                        int code = c.getResponseCode();
                        if (code >= 200 && code < 300) {
                            String ct = c.getContentType();
                            String mime = (ct != null && !ct.isEmpty()) ? ct.split(";")[0].trim() : "image/jpeg";
                            byte[] bytes;
                            try (InputStream is = c.getInputStream()) {
                                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                byte[] buf = new byte[8192];
                                int n;
                                while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
                                bytes = baos.toByteArray();
                            } finally {
                                c.disconnect();
                            }
                            return new WebResourceResponse(mime, null, code, "OK", cors, new ByteArrayInputStream(bytes));
                        }
                        c.disconnect();
                    } catch (Exception ignored) {}
                }
                return super.shouldInterceptRequest(view, req);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                view.evaluateJavascript(buildPlatformHookJs(bridgeNonce), null);
                if (stageVisible && url != null && url.startsWith("http")) {
                    boolean isLocalPlayer = url.startsWith(UI_ORIGIN);
                    if (!isLocalPlayer) {
                        activePlatform = detectProviderFromUrl(url, activePlatform);
                        if (!isCatalogWatchUrl(url) && !isWatchUrl(url)) {
                            lastPlatformBrowseUrl = url;
                        }
                    }
                    postToUi(makeObj("type", "accounts_updated", "data", buildAccountsStatus()));
                    if (!pendingRoomWatchUrl.isEmpty() && !pendingRoomWatchProvider.isEmpty()
                        && activePlatform.equalsIgnoreCase(pendingRoomWatchProvider)
                        && hasPlatformAuthCookies(pendingRoomWatchProvider)) {
                        String uLower = url.toLowerCase(Locale.ROOT);
                        boolean isAuthPage = uLower.contains("/login") || uLower.contains("/signin")
                            || uLower.contains("accounts.google.com") || uLower.contains("sso.crunchyroll.com")
                            || uLower.contains("/ap/signin");
                        if (!isAuthPage) {
                            String resumeUrl = pendingRoomWatchUrl;
                            String resumeProv = pendingRoomWatchProvider;
                            pendingRoomWatchUrl = "";
                            pendingRoomWatchProvider = "";
                            loadPlatformUrl(resumeUrl, resumeProv, true);
                            return;
                        }
                    }
                    String title = view.getTitle() != null ? view.getTitle() : "";
                    postToUi(makeObj("type", "platform_nav", "provider", activePlatform, "url", isLocalPlayer ? "" : url, "title", title));
                    if (!isLocalPlayer && isWatchUrl(url) && !url.equals(lastAutoRoomUrl)) {
                        lastAutoRoomUrl = url;
                        triggerAutoWatch(url, title, "");
                    }
                }
            }
        });
    }

    private void emitHostVideoEvent(String action, double currentTime, boolean paused) {
        if (destroyed || roomId.isEmpty() || !canControlPlayback()) return;
        long now = System.currentTimeMillis();
        if (now - lastRemoteApplyMs < 1100 || now - lastNativeEventSyncMs < 350) return;
        lastNativeEventSyncMs = now;
        final String srvAction = "seek".equals(action) ? "seek" : (paused ? "pause" : "play");
        final float rate = (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) ? nativeNetflixPlayer.getPlaybackSpeed() : 1.0f;
        netPool.execute(() -> {
            try {
                sendRoomSyncAction(new JSONObject().put("type", srvAction).put("currentTime", Math.max(0.0, currentTime)).put("rate", rate));
            } catch (Exception ignored) {}
        });
    }

    private static long extractNetflixWatchId(String url) {
        if (url == null || url.isEmpty()) return 0L;
        Matcher m = Pattern.compile("netflix\\.com/watch/(\\d+)", Pattern.CASE_INSENSITIVE).matcher(url);
        if (m.find()) {
            try { return Long.parseLong(m.group(1)); } catch (Exception ignored) {}
        }
        return 0L;
    }

    private boolean hasPlatformAuthCookies(String provider) {
        if (provider == null || provider.isEmpty()) return false;
        String[] spec = PLATFORM_HOME_LOGIN.get(provider.toLowerCase(Locale.ROOT));
        if (spec == null || spec.length < 4 || spec[2].isEmpty() || spec[3].isEmpty()) return false;
        CookieManager cm = CookieManager.getInstance();
        StringBuilder merged = new StringBuilder();
        String c1 = cm.getCookie("https://" + spec[2] + "/");
        if (c1 != null) merged.append(c1).append("; ");
        String c2 = cm.getCookie("https://www." + spec[2] + "/");
        if (c2 != null) merged.append(c2);
        String raw = merged.toString();
        if (raw.trim().isEmpty()) return false;
        Set<String> names = new HashSet<>();
        for (String part : raw.split(";")) {
            String tr = part.trim();
            int eq = tr.indexOf('=');
            if (eq > 0) {
                String nm = tr.substring(0, eq).trim();
                String val = tr.substring(eq + 1).trim();
                if (!nm.isEmpty() && !val.isEmpty()) names.add(nm);
            }
        }
        for (String key : spec[3].split(",")) {
            if (!key.trim().isEmpty() && names.contains(key.trim())) return true;
        }
        return false;
    }

    private String getNetflixFullCookieHeader() {
        CookieManager cm = CookieManager.getInstance();
        Map<String, String> map = new java.util.LinkedHashMap<>();
        for (String origin : new String[]{"https://www.netflix.com/", "https://netflix.com/"}) {
            String raw = cm.getCookie(origin);
            if (raw == null || raw.isEmpty()) continue;
            for (String part : raw.split(";")) {
                String tr = part.trim();
                int eq = tr.indexOf('=');
                if (eq > 0) {
                    String nm = tr.substring(0, eq).trim();
                    String val = tr.substring(eq + 1).trim();
                    if (!nm.isEmpty() && !val.isEmpty()) map.put(nm, val);
                }
            }
        }
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> en : map.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(en.getKey()).append('=').append(en.getValue());
        }
        return sb.toString();
    }

    private void launchNativeNetflixOfficial(final long movieId, final String watchUrl, final String rawTitle, final String poster, final boolean fromRoomSync) {
        if (destroyed || nativeNetflixPlayer == null || movieId <= 0) return;
        if (!fromRoomSync && !roomId.isEmpty() && !canControlPlayback()) {
            postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu veya yetkili kişiler içerik değiştirebilir"));
            return;
        }
        final String fUrl = (watchUrl != null && !watchUrl.isEmpty())
            ? watchUrl
            : ("https://www.netflix.com/watch/" + movieId);
        if (!hasPlatformAuthCookies("netflix")) {
            pendingRoomWatchUrl = fUrl;
            pendingRoomWatchProvider = "netflix";
            postToUi(makeObj("type", "toast", "text", "Netflix hesabınla giriş yap — girişten sonra içerik otomatik açılıp odaya senkronize olacak."));
            mainHandler.post(() -> {
                skipNativeNetflixUntilMs = System.currentTimeMillis() + 3000;
                if (nativeNetflixPlayer.isActive()) nativeNetflixPlayer.stopAndHide();
                if (platformWebView != null) {
                    activePlatform = "netflix";
                    platformWebView.loadUrl("https://www.netflix.com/login");
                }
            });
            return;
        }
        pendingRoomWatchUrl = "";
        pendingRoomWatchProvider = "";
        lastResolvedCatalogMedia = null;
        final String cookieHeader = getNetflixFullCookieHeader();
        final String clean = WatchlivoCatalogResolver.cleanPlatformTitle(rawTitle);
        if (poster != null && !poster.isEmpty()) lastSyncedPoster = poster;
        mainHandler.post(() -> {
            if (destroyed || nativeNetflixPlayer == null) return;
            activePlatform = "netflix";
            if (platformWebView != null) {
                try {
                    String curWvUrl = platformWebView.getUrl();
                    if (curWvUrl != null && curWvUrl.startsWith("http") && !curWvUrl.startsWith(UI_ORIGIN) && !isCatalogWatchUrl(curWvUrl)) {
                        lastPlatformBrowseUrl = curWvUrl;
                    }
                    platformWebView.stopLoading();
                    platformWebView.evaluateJavascript("document.querySelectorAll('video,audio').forEach(e=>{try{e.pause();e.muted=true;e.removeAttribute('src');e.load();}catch(_){}})", null);
                    if (curWvUrl != null && extractNetflixWatchId(curWvUrl) > 0) {
                        String backBrowse = (lastPlatformBrowseUrl != null && !lastPlatformBrowseUrl.isEmpty()) ? lastPlatformBrowseUrl : "https://www.netflix.com/browse";
                        Map<String, String> nfHeaders = new HashMap<>();
                        nfHeaders.put("Sec-Ch-Ua", "\"Chromium\";v=\"134\", \"Not:A-Brand\";v=\"24\", \"Microsoft Edge\";v=\"134\"");
                        nfHeaders.put("Sec-Ch-Ua-Mobile", "?0");
                        nfHeaders.put("Sec-Ch-Ua-Platform", "\"Windows\"");
                        platformWebView.loadUrl(backBrowse, nfHeaders);
                    }
                } catch (Throwable ignored) {}
            }
            nativeNetflixPlayer.loadNetflixOfficialMsl(movieId, fUrl, clean, cookieHeader, fromRoomSync);
        });
    }

    private void launchNativeNetflix(final long movieId, final String watchUrl, final String rawTitle, final String poster) {
        launchNativeNetflixOfficial(movieId, watchUrl, rawTitle, poster, false);
    }

    private void launchCatalogPlayer(
        final String provider, final long netflixMovieId, final String watchUrl,
        final String rawTitle, final String mediaTypeHint, final int seasonHint,
        final int episodeHint, final String yearHint, final String poster, final boolean fromRoomSync
    ) {
        if (destroyed || nativeNetflixPlayer == null) return;
        if (!fromRoomSync && !roomId.isEmpty() && !canControlPlayback()) {
            postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu veya yetkili kişiler içerik değiştirebilir"));
            return;
        }
        final String prov = (provider != null && !provider.isEmpty()) ? provider : detectProviderFromUrl(watchUrl, activePlatform);
        String clean = WatchlivoCatalogResolver.cleanPlatformTitle(rawTitle);
        if (poster != null && !poster.isEmpty()) lastSyncedPoster = poster;
        final String fTitle = clean;
        final String fUrl = (watchUrl != null && !watchUrl.isEmpty())
            ? watchUrl
            : (netflixMovieId > 0 ? ("https://www.netflix.com/watch/" + netflixMovieId) : "");

        mainHandler.post(() -> {
            if (destroyed || nativeNetflixPlayer == null) return;
            activePlatform = prov;
            lastResolvedCatalogMedia = null;
            if (platformWebView != null) {
                try {
                    String curWvUrl = platformWebView.getUrl();
                    if (curWvUrl != null && curWvUrl.startsWith("http") && !curWvUrl.startsWith(UI_ORIGIN) && !isCatalogWatchUrl(curWvUrl)) {
                        lastPlatformBrowseUrl = curWvUrl;
                    }
                    platformWebView.stopLoading();
                    platformWebView.evaluateJavascript("document.querySelectorAll('video,audio').forEach(e=>{try{e.pause();e.muted=true;e.removeAttribute('src');e.load();}catch(_){}})", null);
                    if (curWvUrl != null && extractNetflixWatchId(curWvUrl) > 0) {
                        String backBrowse = (lastPlatformBrowseUrl != null && !lastPlatformBrowseUrl.isEmpty()) ? lastPlatformBrowseUrl : "https://www.netflix.com/browse";
                        Map<String, String> nfHeaders = new HashMap<>();
                        nfHeaders.put("Sec-Ch-Ua", "\"Chromium\";v=\"134\", \"Not:A-Brand\";v=\"24\", \"Microsoft Edge\";v=\"134\"");
                        nfHeaders.put("Sec-Ch-Ua-Mobile", "?0");
                        nfHeaders.put("Sec-Ch-Ua-Platform", "\"Windows\"");
                        platformWebView.loadUrl(backBrowse, nfHeaders);
                    }
                    if (curWvUrl != null && isCatalogWatchUrl(curWvUrl)) {
                        String[] spec = PLATFORM_HOME_LOGIN.get(prov);
                        String browseBack = !lastPlatformBrowseUrl.isEmpty() ? lastPlatformBrowseUrl
                            : ((spec != null && spec.length > 0) ? spec[0] : "https://www.netflix.com/browse");
                        platformWebView.loadUrl(browseBack);
                    }
                } catch (Throwable ignored) {}
            }

            WatchlivoCatalogResolver.CatalogRequest req = new WatchlivoCatalogResolver.CatalogRequest();
            req.provider = prov;
            req.netflixMovieId = netflixMovieId;
            req.watchUrl = fUrl;
            req.titleHint = fTitle;
            req.mediaTypeHint = mediaTypeHint != null ? mediaTypeHint : "";
            req.seasonHint = seasonHint;
            req.episodeHint = episodeHint;
            req.yearHint = yearHint != null ? yearHint : "";
            req.posterHint = poster != null ? poster : "";
            req.desktopUa = desktopChromeUa;
            req.netflixBuildId = nfBuildId;
            req.platformCookies = "";
            req.fromRoomSync = fromRoomSync;
            nativeNetflixPlayer.loadCatalogTitle(req);
        });
    }

    private class PlatformEventBridge {
        @JavascriptInterface
        public void onVideoEvent(String nonce, String action, double currentTime, boolean paused) {
            if (!bridgeNonce.equals(nonce)) return;
            emitHostVideoEvent(action, currentTime, paused);
        }

        @JavascriptInterface
        public void onCatalogWatch(
            String nonce, String provider, String contentId, String watchUrl,
            String title, String mediaType, int season, int episode,
            String year, String poster
        ) {
            if (!bridgeNonce.equals(nonce)) return;
            long mid = 0L;
            try {
                if (contentId != null && !contentId.trim().isEmpty()) {
                    mid = Long.parseLong(contentId.trim());
                }
            } catch (Exception ignored) {}
            if (mid <= 0) mid = extractNetflixWatchId(watchUrl);
            if ("netflix".equalsIgnoreCase(provider) && mid > 0) {
                launchNativeNetflixOfficial(mid, watchUrl, title, poster, false);
                return;
            }
            launchCatalogPlayer(provider, mid, watchUrl, title, mediaType, season, episode, year, poster, false);
        }

        @JavascriptInterface
        public void onNetflixWatch(String nonce, String movieIdStr, String watchUrl, String title, String poster) {
            if (!bridgeNonce.equals(nonce)) return;
            long mid = 0L;
            try {
                if (movieIdStr != null && !movieIdStr.trim().isEmpty()) {
                    mid = Long.parseLong(movieIdStr.trim());
                }
            } catch (Exception ignored) {}
            if (mid <= 0) mid = extractNetflixWatchId(watchUrl);
            launchNativeNetflixOfficial(mid, watchUrl, title, poster, false);
        }

        @JavascriptInterface
        public void onNetflixContext(String nonce, String esn, String uiVer, String buildId, String clientVer, String browserVer) {
            if (!bridgeNonce.equals(nonce)) return;
            if (buildId != null && !buildId.trim().isEmpty()) {
                nfBuildId = buildId.trim();
            }
            if (nativeNetflixPlayer != null) {
                nativeNetflixPlayer.setWebContext(esn, uiVer, buildId, clientVer, browserVer);
            }
        }

        @JavascriptInterface
        public void onNetflixProfile(String nonce, String guid) {
            if (!bridgeNonce.equals(nonce)) return;
            if (nativeNetflixPlayer != null) {
                nativeNetflixPlayer.setProfileGuid(guid);
            }
        }
    }

    private static boolean isGenericTitle(String t) {
        String s = t == null ? "" : t.trim().toLowerCase(Locale.ROOT);
        return s.isEmpty() || s.equals("netflix") || s.equals("youtube") || s.equals("disney+") || s.equals("prime video")
            || s.equals("crunchyroll") || s.equals("max") || s.equals("hbo") || s.equals("twitch") || s.equals("home") || s.equals("ana sayfa");
    }

    private void triggerAutoWatch(String url, String rawTitle, String poster) {
        String clean = rawTitle != null && !rawTitle.isEmpty() ? rawTitle.replaceAll("\\s*[-|–]\\s*(Netflix|YouTube|Disney\\+|Prime Video|Crunchyroll).*$", "").trim() : activePlatform;
        if (!chatVisible) {
            chatVisible = true;
            updateLayoutState();
            postToUi(makeObj("type", "chat_state", "open", true));
        }
        postToUi(makeObj("type", "movie_detected", "provider", activePlatform, "url", url, "title", clean, "poster", poster != null ? poster : ""));
        postToChat(makeObj("type", "movie_detected", "provider", activePlatform, "url", url, "title", clean, "poster", poster != null ? poster : ""));
        if (!roomId.isEmpty() && canControlPlayback()) {
            lastSyncedTitle = clean;
            lastSyncedPoster = poster != null ? poster : "";
            netPool.execute(() -> {
                try {
                    JSONObject media;
                    JSONObject cached = lastResolvedCatalogMedia;
                    if (cached != null && url.equals(cached.optString("url", ""))) {
                        media = new JSONObject(cached.toString());
                    } else {
                        media = new JSONObject().put("url", url).put("title", clean).put("provider", activePlatform);
                        if (poster != null && !poster.isEmpty()) { media.put("poster", poster); media.put("thumbnail", poster); }
                    }
                    sendRoomSyncAction(new JSONObject().put("type", "change_media").put("media", media));
                    if (!isGenericTitle(clean)) {
                        sendRoomSyncAction(new JSONObject().put("type", "host_action").put("subAction", "set_privacy").put("action", "set_privacy").put("name", clean));
                    }
                } catch (Exception ignored) {}
            });
        }
    }

    private void startPollers() {
        final Runnable videoTick = new Runnable() {
            @Override
            public void run() {
                if (destroyed) return;
                if (stageVisible && !modalOverlayActive && nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
                    if (!roomId.isEmpty() && canControlPlayback() && System.currentTimeMillis() - lastHeartbeatMs > 2500) {
                        final double cur = nativeNetflixPlayer.getCurrentTimeSec();
                        final double dur = nativeNetflixPlayer.getDurationSec();
                        final float rate = nativeNetflixPlayer.getPlaybackSpeed();
                        final boolean playing = !nativeNetflixPlayer.isPaused();
                        if (dur > 1) {
                            lastHeartbeatMs = System.currentTimeMillis();
                            netPool.execute(() -> {
                                try {
                                    sendRoomSyncAction(new JSONObject().put("type", "heartbeat").put("currentTime", cur).put("playing", playing).put("rate", rate).put("duration", dur));
                                } catch (Exception ignored) {}
                            });
                        }
                    } else if (!roomId.isEmpty() && !roomIsHost && lastRoomMedia != null) {
                        applyRemoteDrift(lastRoomMedia, false);
                    }
                } else if (stageVisible && !modalOverlayActive && platformWebView != null) {
                    platformWebView.evaluateJavascript("window.__wlGetVideoState && window.__wlGetVideoState()", raw -> {
                        if (destroyed) return;
                        if (raw == null || raw.equals("null")) {
                            String curWvUrl = platformWebView.getUrl();
                            long nowMs = System.currentTimeMillis();
                            if (curWvUrl != null && curWvUrl.startsWith("http") && !curWvUrl.startsWith(UI_ORIGIN) && nowMs - lastHookInjectMs > 3000) {
                                lastHookInjectMs = nowMs;
                                platformWebView.evaluateJavascript(buildPlatformHookJs(bridgeNonce), null);
                            }
                            return;
                        }
                        if (!raw.startsWith("{")) return;
                        try {
                            JSONObject v = new JSONObject(raw);
                            boolean hasVideo = v.optBoolean("hasVideo", false);
                            boolean isLive = v.optBoolean("isLive", false);
                            boolean paused = v.optBoolean("paused", true);
                            double cur = v.optDouble("currentTime", 0);
                            double dur = v.optDouble("duration", 0);
                            String title = v.optString("title", "");
                            String poster = v.optString("poster", "");
                            String url = v.optString("url", "");
                            boolean isInternalPlayer = url.startsWith(UI_ORIGIN);
                            String cleanT = title.replaceAll("\\s*[-|–]\\s*(Netflix|YouTube|Disney\\+|Prime Video|Crunchyroll).*$", "").trim();
                            if (!isInternalPlayer && url.startsWith("http") && !url.equals(lastWebViewNavUrl)) {
                                lastWebViewNavUrl = url;
                                activePlatform = detectProviderFromUrl(url, activePlatform);
                                postToUi(makeObj("type", "platform_nav", "provider", activePlatform, "url", url, "title", !cleanT.isEmpty() ? cleanT : title));
                                long pollNfId = extractNetflixWatchId(url);
                                if (pollNfId > 0 && System.currentTimeMillis() > skipNativeNetflixUntilMs) {
                                    launchNativeNetflixOfficial(pollNfId, url, !cleanT.isEmpty() ? cleanT : title, poster, false);
                                    return;
                                }
                            }
                            if (!cleanT.isEmpty() && !isGenericTitle(cleanT)) {
                                postToUi(makeObj("type", "room_title_update", "title", cleanT));
                                postToChat(makeObj("type", "room_title_update", "title", cleanT));
                                // Sync real show/movie title + poster to Watchlivo server room so Public Rooms card displays rich artwork & real title!
                                if (!roomId.isEmpty() && roomIsHost && !isInternalPlayer && isSafeExternalHttpUrl(url) && isWatchUrl(url)
                                    && (!cleanT.equals(lastSyncedTitle) || (!poster.isEmpty() && !poster.equals(lastSyncedPoster)))) {
                                    lastSyncedTitle = cleanT;
                                    if (!poster.isEmpty()) lastSyncedPoster = poster;
                                    final String fUrl = url, fTitle = cleanT, fPoster = lastSyncedPoster, fProv = activePlatform;
                                    netPool.execute(() -> {
                                        try {
                                            JSONObject media = new JSONObject().put("url", fUrl).put("title", fTitle).put("provider", fProv);
                                            if (!fPoster.isEmpty()) { media.put("poster", fPoster); media.put("thumbnail", fPoster); }
                                            sendRoomSyncAction(new JSONObject().put("type", "change_media").put("media", media));
                                            sendRoomSyncAction(new JSONObject().put("type", "host_action").put("subAction", "set_privacy").put("action", "set_privacy").put("name", fTitle));
                                        } catch (Exception ignored) {}
                                    });
                                }
                            }
                            if (!roomId.isEmpty() && !canControlPlayback() && lastRoomMedia != null) {
                                applyRemoteDrift(lastRoomMedia, false);
                            }
                            if (hasVideo && !paused && !isInternalPlayer && (dur > 12 || isLive) && !url.isEmpty() && !url.equals(lastAutoRoomUrl)) {
                                lastAutoRoomUrl = url;
                                triggerAutoWatch(url, title, poster);
                            }
                            if (hasVideo && !isLive && !roomId.isEmpty() && canControlPlayback() && !isInternalPlayer && isWatchUrl(url) && System.currentTimeMillis() - lastHeartbeatMs > 3500) {
                                lastHeartbeatMs = System.currentTimeMillis();
                                final double pRate = v.optDouble("playbackRate", 1.0);
                                netPool.execute(() -> {
                                    try {
                                        sendRoomSyncAction(new JSONObject().put("type", "heartbeat").put("currentTime", cur).put("playing", !paused).put("rate", pRate > 0 ? pRate : 1.0));
                                    } catch (Exception ignored) {}
                                });
                            }
                        } catch (Exception ignored) {}
                    });
                }
                mainHandler.postDelayed(this, 1000);
            }
        };
        mainHandler.postDelayed(videoTick, 1200);

        final Runnable roomTick = new Runnable() {
            @Override
            public void run() {
                if (destroyed) return;
                if (!roomId.isEmpty() && !isSyncingRoom) {
                    netPool.execute(() -> pollActiveRoomSync());
                }
                mainHandler.postDelayed(this, !roomId.isEmpty() ? (roomWsConnected ? 8000 : 1200) : 2000);
            }
        };
        mainHandler.postDelayed(roomTick, 2000);

        final Runnable camRelayTick = new Runnable() {
            @Override
            public void run() {
                if (destroyed) return;
                boolean inPip = Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode();
                if ((!isHostPaused || inPip) && !roomId.isEmpty() && hasRemoteCamPeers && !isPollingCamRelay) {
                    netPool.execute(() -> pollCameraRelayFrames());
                }
                long camDelay = (!isHostPaused || inPip) && !roomId.isEmpty() && hasRemoteCamPeers ? 65 : 220;
                mainHandler.postDelayed(this, camDelay);
            }
        };
        mainHandler.postDelayed(camRelayTick, 2200);
    }

    private void postToUi(JSONObject obj) {
        if (destroyed || uiWebView == null) return;
        final String js = "window.__wlNativeDispatch && window.__wlNativeDispatch(" + obj.toString() + ")";
        mainHandler.post(() -> {
            if (!destroyed && uiWebView != null) uiWebView.evaluateJavascript(js, null);
        });
    }

    private void postToChat(JSONObject obj) {
        if (destroyed || chatWebView == null) return;
        final String js = "window.__wlNativeDispatch && window.__wlNativeDispatch(" + obj.toString() + ")";
        mainHandler.post(() -> {
            if (!destroyed && chatWebView != null) chatWebView.evaluateJavascript(js, null);
        });
    }

    private class ShellBridge {
        private final String role;
        ShellBridge(String role) { this.role = role; }

        @JavascriptInterface
        public void postMessage(String jsonStr) {
            if (destroyed) return;
            try {
                JSONObject root = new JSONObject(jsonStr);
                String cmd = root.optString("cmd", "");
                String reqId = root.optString("reqId", "");
                if ("chat".equals(role)) handleChatCmd(cmd, reqId, root);
                else handleUiCmd(cmd, reqId, root);
            } catch (Exception ignored) {}
        }
    }

    private void handleChatCmd(String cmd, String reqId, JSONObject root) {
        switch (cmd) {
            case "copy_text": {
                String txt = root.optString("text", "");
                if (!txt.isEmpty()) {
                    mainHandler.post(() -> {
                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Watchlivo", txt));
                    });
                    postToUi(makeObj("type", "toast", "text", "Kopyalandı: " + txt));
                }
                break;
            }
            case "video_control": {
                String act = root.optString("action", "");
                boolean hasVal = root.has("value") && !root.isNull("value");
                double numVal = hasVal ? root.optDouble("value", 0.0) : 0.0;
                if (!roomId.isEmpty() && !canControlPlayback() && !"mute".equals(act) && !"volume".equals(act)) {
                    postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu oynatmayı kontrol edebilir"));
                    break;
                }
                if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
                    nativeNetflixPlayer.controlVideo(act, numVal, hasVal);
                    if (!roomId.isEmpty() && ("play".equals(act) || "pause".equals(act) || "toggle".equals(act) || "seek".equals(act) || "skip".equals(act))) {
                        mainHandler.postDelayed(() -> {
                            if (nativeNetflixPlayer == null || !nativeNetflixPlayer.isActive()) return;
                            final double cur = nativeNetflixPlayer.getCurrentTimeSec();
                            final boolean p = nativeNetflixPlayer.isPaused();
                            final String srv = ("seek".equals(act) || "skip".equals(act)) ? "seek" : (p ? "pause" : "play");
                            netPool.execute(() -> {
                                try { sendRoomSyncAction(new JSONObject().put("type", srv).put("currentTime", cur)); } catch (Exception ignored) {}
                            });
                        }, 180);
                    }
                    break;
                }
                Object val = root.opt("value");
                String valJs = (val == null || val == JSONObject.NULL) ? "null" : (val instanceof String ? JSONObject.quote((String) val) : val.toString());
                mainHandler.post(() -> platformWebView.evaluateJavascript("window.__wlControlVideo && window.__wlControlVideo(" + JSONObject.quote(act) + "," + valJs + ")", null));
                if (!roomId.isEmpty() && ("play".equals(act) || "pause".equals(act) || "toggle".equals(act) || "seek".equals(act) || "skip".equals(act))) {
                    mainHandler.postDelayed(() -> platformWebView.evaluateJavascript("window.__wlGetVideoState && window.__wlGetVideoState()", raw -> {
                        if (raw != null && raw.startsWith("{")) {
                            netPool.execute(() -> {
                                try {
                                    JSONObject v = new JSONObject(raw);
                                    String srv = ("seek".equals(act) || "skip".equals(act)) ? "seek" : (v.optBoolean("paused") ? "pause" : "play");
                                    sendRoomSyncAction(new JSONObject().put("type", srv).put("currentTime", v.optDouble("currentTime", 0)));
                                } catch (Exception ignored) {}
                            });
                        }
                    }), 150);
                }
                break;
            }
            case "room_sync_action": {
                JSONObject pl = root.optJSONObject("payload");
                if (pl != null) {
                    if ("voice_state".equals(pl.optString("type"))) {
                        chatMicActive = !pl.optBoolean("muted", false) && pl.optBoolean("inCall", true);
                        try { if (camActiveFlag) pl.put("inCall", true); } catch (Exception ignored) {}
                    }
                    String actType = pl.optString("type", "");
                    if ("chat".equals(actType) || "reaction".equals(actType) || "soundfx".equals(actType)
                            || "poll_create".equals(actType) || "break_request".equals(actType)) {
                        mainHandler.post(() -> platformWebView.evaluateJavascript(
                                "window.gtag && window.gtag('event', 'room_dock_action', {action_type: " + JSONObject.quote(actType) + "})",
                                null));
                    }
                    netPool.execute(() -> {
                        JSONObject res = sendRoomSyncAction(pl);
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", res));
                    });
                }
                break;
            }
            case "request_create_room":
                postToUi(makeObj("type", "open_create_room_modal"));
                break;
            case "chat_join_room": {
                String code = root.optString("roomId", "").trim();
                if (!code.isEmpty()) {
                    postToUi(makeObj("type", "deep_link_join", "roomId", code));
                }
                break;
            }
            case "float_reaction": {
                String em = root.optString("emoji", "🔥");
                triggerVideoReaction(em, wlUserName);
                if (!roomId.isEmpty()) netPool.execute(() -> {
                    try { sendRoomSyncAction(new JSONObject().put("type", "reaction").put("emoji", em)); } catch (Exception ignored) {}
                });
                break;
            }
            case "room_update_settings": {
                if (roomId.isEmpty()) {
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Aktif oda yok.")));
                    break;
                }
                netPool.execute(() -> {
                    try {
                        JSONObject p = new JSONObject().put("type", "host_action").put("subAction", "set_privacy").put("action", "set_privacy");
                        if (root.has("privacy")) p.put("privacy", root.optString("privacy"));
                        if (root.has("locked")) p.put("locked", root.optBoolean("locked"));
                        if (root.has("playMode")) p.put("playMode", root.optString("playMode"));
                        JSONObject res = sendRoomSyncAction(p);
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", res));
                    } catch (Exception e) {
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", e.getMessage())));
                    }
                });
                break;
            }
            case "chat_invite_search": {
                String q = root.optString("q", "").trim();
                netPool.execute(() -> {
                    String path = q.isEmpty() ? "/api/rave/social/state" : ("/api/rave/social/search?q=" + urlEnc(q));
                    JSONObject r = callWatchlivoApi("GET", path, null);
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", r));
                });
                break;
            }
            case "chat_invite_send": {
                String peer = root.optString("peerId", "");
                String txt = root.optString("text", "");
                String rid = root.optString("roomId", roomId);
                String rtitle = root.optString("roomTitle", roomTitle);
                if (peer.isEmpty()) {
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Kullanıcı seçilmedi.")));
                    break;
                }
                netPool.execute(() -> {
                    try {
                        JSONObject r = null;
                        boolean delivered = false;
                        if (!rid.isEmpty()) {
                            JSONArray uids = new JSONArray().put(peer);
                            r = callWatchlivoApi("POST", "/api/rave/social/invite", new JSONObject()
                                .put("targetUid", peer)
                                .put("targetUids", uids)
                                .put("roomId", rid)
                                .put("roomName", rtitle.isEmpty() ? "Watchlivo Odası" : rtitle)
                                .put("clientId", roomClientId)
                                .put("clientToken", roomClientToken)
                                .put("syncToken", roomSyncToken)
                                .put("text", txt)
                                .put("name", wlUserName).toString());
                            JSONObject rd = r != null ? r.optJSONObject("data") : null;
                            delivered = r != null && r.optBoolean("ok") && (rd == null || !rd.has("sentCount") || rd.optInt("sentCount", 0) > 0);
                        }
                        if (!delivered && !txt.isEmpty()) {
                            r = callWatchlivoApi("POST", "/api/rave/social/dm", new JSONObject()
                                .put("peerId", peer).put("text", txt).put("name", wlUserName).toString());
                            delivered = r != null && r.optBoolean("ok");
                        }
                        JSONObject rd = r != null ? r.optJSONObject("data") : null;
                        String errMsg = rd != null ? rd.optString("error", "") : (r != null ? r.optString("error", "") : "");
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", delivered, "error", errMsg)));
                        postToUi(makeObj("type", "toast", "text", delivered ? "Oda daveti gönderildi" : (!errMsg.isEmpty() ? errMsg : "Davet gönderilemedi")));
                    } catch (Exception e) {
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", e.getMessage())));
                    }
                });
                break;
            }
            case "voice_relay_send": {
                final String rid = roomId, cid = roomClientId, ctok = roomClientToken;
                if (rid.isEmpty() || cid.isEmpty()) {
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Oda bağlı değil")));
                    break;
                }
                netPool.execute(() -> {
                    try {
                        JSONObject body = new JSONObject()
                            .put("clientId", cid)
                            .put("clientToken", ctok)
                            .put("b64", root.optString("b64", ""))
                            .put("mime", root.optString("mime", "audio/webm"))
                            .put("seq", root.optInt("seq", 0));
                        JSONObject r = callWatchlivoApi("POST", "/api/rave/voice-relay/" + urlEnc(rid), body.toString());
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", r));
                    } catch (Exception e) {
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", e.getMessage())));
                    }
                });
                break;
            }
            case "voice_relay_poll": {
                final String rid = roomId, cid = roomClientId, ctok = roomClientToken;
                if (rid.isEmpty() || cid.isEmpty()) {
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false)));
                    break;
                }
                Object sinceObj = root.opt("sinceTs");
                final String sinceStr = (sinceObj == null || sinceObj == JSONObject.NULL) ? "0" : String.valueOf(sinceObj);
                netPool.execute(() -> {
                    String p = "/api/rave/voice-relay/" + urlEnc(rid) + "?clientId=" + urlEnc(cid) + "&clientToken=" + urlEnc(ctok) + "&sinceTs=" + urlEnc(sinceStr);
                    JSONObject r = callWatchlivoApi("GET", p, null);
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", r));
                });
                break;
            }
            case "voice_note_upload": {
                final JSONObject body = root.optJSONObject("body");
                if (body == null) {
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false)));
                    break;
                }
                netPool.execute(() -> {
                    JSONObject r = callWatchlivoApi("POST", "/api/rave/voice-note", body.toString());
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", r));
                });
                break;
            }
            case "gif_search": {
                String gq = root.optString("q", "").trim();
                String gMode = root.optString("mode", "gif").trim().toLowerCase(Locale.ROOT);
                netPool.execute(() -> {
                    JSONArray items = searchGifs(gq, gMode);
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", true, "items", items)));
                });
                break;
            }
            case "capture_scene": {
                captureStageSnapshot(reqId);
                break;
            }
            case "people_popover_state": {
                postToUi(makeObj("type", "people_popover_state", "open", root.optBoolean("open", false)));
                break;
            }
            case "chat_add_friend": {
                netPool.execute(() -> {
                    try {
                        JSONObject r = callWatchlivoApi("POST", "/api/rave/social/friends", new JSONObject().put("action", "request").put("targetUid", root.optString("targetUid", "")).put("targetHandle", root.optString("targetHandle", "")).put("name", wlUserName).toString());
                        JSONObject rd = r != null ? r.optJSONObject("data") : null;
                        boolean ok = r != null && r.optBoolean("ok") && (rd == null || rd.optBoolean("ok", true));
                        String err = rd != null ? rd.optString("error", "") : (r != null ? r.optString("error", "") : "");
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", ok, "error", err)));
                        if (ok) postToUi(makeObj("type", "toast", "text", "Arkadaşlık isteği gönderildi"));
                    } catch (Exception e) {
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", e.getMessage())));
                    }
                });
                break;
            }
        }
    }

    private void handleUiCmd(String cmd, String reqId, JSONObject root) {
        switch (cmd) {
            case "ui_ready": {
                uiReady = true;
                postToUi(makeObj("type", "host_state_sync", "hasAuthToken", !wlAuthToken.isEmpty(), "stageOpen", stageVisible, "chatOpen", chatVisible, "provider", activePlatform));
                if (!pendingDeepLinkRoom.isEmpty()) {
                    final String code = pendingDeepLinkRoom;
                    pendingDeepLinkRoom = "";
                    mainHandler.postDelayed(() -> postToUi(makeObj("type", "deep_link_join", "roomId", code)), 250);
                }
                break;
            }
            case "window_control":
                if ("close".equals(root.optString("action"))) mainHandler.post(this::finish);
                break;
            case "set_auth_session":
                wlUserName = root.optString("name", "İzleyici");
                wlUserUid = root.optString("uid", "");
                if (root.optBoolean("updateToken", false)) {
                    wlAuthToken = root.optString("token", "");
                    getSecurePrefs().putString("auth_token", wlAuthToken);
                }
                postToChat(makeObj("type", "user_sync", "user", makeObj("name", wlUserName, "uid", wlUserUid)));
                break;
            case "logout_session":
                // Leave room BEFORE clearing wlAuthToken so authenticated leave request succeeds
                leaveRoomAsync();
                wlAuthToken = ""; wlUserName = "İzleyici"; wlUserUid = "";
                getSecurePrefs().remove("auth_token");
                postToChat(makeObj("type", "user_reset"));
                break;
            case "open_platform": {
                activePlatform = root.optString("provider", "watchlivo");
                if (activePlatform == null || activePlatform.trim().isEmpty()) activePlatform = "watchlivo";
                String url = root.optString("url", "");
                final boolean openChat = root.optBoolean("openChat", false);
                if (url.isEmpty()) {
                    if ("watchlivo".equalsIgnoreCase(activePlatform) || "cinema".equalsIgnoreCase(activePlatform) || "dizipal".equalsIgnoreCase(activePlatform)) {
                        stageVisible = true; modalOverlayActive = false; theaterMode = false; urlBarExpanded = false; chatVisible = openChat;
                        updateLayoutState();
                        postToUi(makeObj("type", "urlbar_state", "open", false));
                        postToUi(makeObj("type", "chat_state", "open", openChat));
                        postToUi(makeObj("type", "theater_state", "theater", false));
                        mainHandler.post(() -> {
                            if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) nativeNetflixPlayer.stopAndHide();
                            platformWebView.loadUrl(UI_ORIGIN + "player/local_player.html?mode=catalog&name=" + urlEnc(roomTitle.isEmpty() ? "Watchlivo Odası" : roomTitle));
                        });
                        break;
                    }
                    String[] spec = PLATFORM_HOME_LOGIN.getOrDefault(activePlatform, PLATFORM_HOME_LOGIN.get("web"));
                    url = spec != null ? spec[0] : (UI_ORIGIN + "player/local_player.html?mode=catalog");
                }
                if (!isSafeExternalHttpUrl(url)) {
                    postToUi(makeObj("type", "toast", "text", "Yerel/özel ağ adreslerine erişim engellendi"));
                    break;
                }
                final boolean isJoinWatchLaunch = openChat && (isWatchUrl(url) || isCatalogWatchUrl(url) || isWatchlivoCatalogUrl(url));
                if (!roomId.isEmpty() && !canControlPlayback() && !isJoinWatchLaunch) {
                    postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu veya yetkili kişiler içerik değiştirebilir"));
                    break;
                }
                final String targetUrl = url;
                stageVisible = true; modalOverlayActive = false; theaterMode = false; urlBarExpanded = false; chatVisible = openChat;
                updateLayoutState();
                postToUi(makeObj("type", "urlbar_state", "open", false));
                postToUi(makeObj("type", "chat_state", "open", openChat));
                postToUi(makeObj("type", "theater_state", "theater", false));
                mainHandler.post(() -> {
                    String cur = platformWebView.getUrl();
                    if (!targetUrl.equalsIgnoreCase(cur)) {
                        lastAutoRoomUrl = "";
                        loadPlatformUrl(targetUrl, activePlatform, isJoinWatchLaunch);
                    }
                });
                postToChat(makeObj("type", "movie_detected", "provider", activePlatform, "title", activePlatform, "url", targetUrl));
                break;
            }
            case "open_local_media": {
                String streamUrl = normalizeWatchlivoUrl(root.optString("streamUrl", root.optString("url", "")));
                String title = root.optString("title", "Medya Akışı");
                String prov = root.optString("provider", "");
                boolean forceHls = root.optBoolean("forceHls", false);
                boolean fromRoomSync = root.optBoolean("fromRoomSync", false);
                JSONObject mediaObj = root.optJSONObject("media");
                String poster = mediaObj != null ? normalizeWatchlivoUrl(mediaObj.optString("poster", mediaObj.optString("thumbnail", ""))) : "";
                String sType = mediaObj != null ? mediaObj.optString("streamType", forceHls ? "hls" : "") : (forceHls ? "hls" : "");
                if (!fromRoomSync && !roomId.isEmpty() && !canControlPlayback()) {
                    postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu veya yetkili kişiler içerik değiştirebilir"));
                    break;
                }
                if (!streamUrl.isEmpty() && isWatchlivoCatalogUrl(streamUrl)) {
                    activePlatform = !prov.isEmpty() ? prov : "watchlivo";
                    stageVisible = true; modalOverlayActive = false; theaterMode = false; urlBarExpanded = false; chatVisible = true;
                    updateLayoutState();
                    postToUi(makeObj("type", "chat_state", "open", true));
                    postToUi(makeObj("type", "local_opened", "url", streamUrl, "title", title, "isLocalFile", false));
                    lastSyncedRoomMediaUrl = streamUrl;
                    mainHandler.post(() -> {
                        if (nativeNetflixPlayer != null) {
                            nativeNetflixPlayer.loadDirectCatalogStream(streamUrl, title, activePlatform, poster, sType, mediaObj, fromRoomSync);
                        }
                    });
                    postToChat(makeObj("type", "movie_detected", "provider", activePlatform, "title", title, "url", streamUrl));
                    break;
                }
                if (!streamUrl.isEmpty() && isOfficialPlatformUrl(streamUrl)) {
                    final String detected = detectProviderFromUrl(streamUrl, !prov.isEmpty() ? prov : activePlatform);
                    activePlatform = detected;
                    stageVisible = true; modalOverlayActive = false; theaterMode = false; urlBarExpanded = false; chatVisible = true;
                    updateLayoutState();
                    postToUi(makeObj("type", "chat_state", "open", true));
                    mainHandler.post(() -> loadPlatformUrl(streamUrl, detected, fromRoomSync));
                    break;
                }
                if (!streamUrl.isEmpty() && isSafeExternalHttpUrl(streamUrl)) {
                    activePlatform = "local";
                    stageVisible = true; modalOverlayActive = false; theaterMode = false; urlBarExpanded = false; chatVisible = true;
                    updateLayoutState();
                    postToUi(makeObj("type", "chat_state", "open", true));
                    postToUi(makeObj("type", "local_opened", "url", streamUrl, "title", title, "isLocalFile", false));
                    final String playerUrl = UI_ORIGIN + "player/local_player.html?src=" + urlEnc(streamUrl) + "&name=" + urlEnc(title) + (forceHls ? "&hls=1" : "");
                    mainHandler.post(() -> platformWebView.loadUrl(playerUrl));
                    postToChat(makeObj("type", "movie_detected", "provider", "local", "title", title, "url", streamUrl));
                    if (!fromRoomSync && !roomId.isEmpty() && canControlPlayback()) {
                        netPool.execute(() -> {
                            try {
                                JSONObject media = new JSONObject().put("url", streamUrl).put("title", title).put("provider", "local");
                                sendRoomSyncAction(new JSONObject().put("type", "change_media").put("media", media));
                            } catch (Exception ignored) {}
                        });
                    }
                } else {
                    postToUi(makeObj("type", "toast", "text", "Android'de M3U/MP4/HLS akış URL'si kullanın"));
                }
                break;
            }
            case "close_stage":
                stageVisible = false; chatVisible = false; theaterMode = false; urlBarExpanded = false; modalOverlayActive = false;
                pendingRoomWatchUrl = ""; pendingRoomWatchProvider = "";
                leaveRoomAsync();
                updateLayoutState();
                postToUi(makeObj("type", "urlbar_state", "open", false));
                postToUi(makeObj("type", "chat_state", "open", false));
                postToUi(makeObj("type", "theater_state", "theater", false));
                postToChat(makeObj("type", "close_people_popover"));
                mainHandler.post(() -> {
                    if (nativeNetflixPlayer != null) nativeNetflixPlayer.stopAndHide();
                    platformWebView.loadUrl("about:blank");
                });
                break;
            case "set_modal_overlay":
                modalOverlayActive = root.optBoolean("active", false);
                updateLayoutState();
                break;
            case "toggle_chat":
                chatVisible = root.has("open") ? root.optBoolean("open") : !chatVisible;
                updateLayoutState();
                if (!chatVisible) postToChat(makeObj("type", "close_people_popover"));
                postToUi(makeObj("type", "chat_state", "open", chatVisible));
                break;
            case "toggle_theater":
                theaterMode = root.has("theater") ? root.optBoolean("theater") : !theaterMode;
                if (theaterMode) {
                    chatVisible = false;
                    urlBarExpanded = false;
                    postToChat(makeObj("type", "close_people_popover"));
                }
                updateLayoutState();
                postToUi(makeObj("type", "urlbar_state", "open", urlBarExpanded));
                postToUi(makeObj("type", "chat_state", "open", chatVisible));
                postToUi(makeObj("type", "theater_state", "theater", theaterMode));
                break;
            case "toggle_urlbar":
                urlBarExpanded = !urlBarExpanded;
                updateLayoutState();
                postToUi(makeObj("type", "urlbar_state", "open", urlBarExpanded));
                break;
            case "wv_nav": {
                String dir = root.optString("dir", "");
                mainHandler.post(() -> {
                    if ("back".equals(dir) && platformWebView.canGoBack()) platformWebView.goBack();
                    else if ("forward".equals(dir) && platformWebView.canGoForward()) platformWebView.goForward();
                    else if ("reload".equals(dir)) platformWebView.reload();
                });
                break;
            }
            case "wv_go": {
                String u = root.optString("url", "").trim();
                if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
                final String fu = u;
                if (!isSafeExternalHttpUrl(fu)) {
                    postToUi(makeObj("type", "toast", "text", "Yerel/özel ağ adreslerine erişim engellendi"));
                    break;
                }
                mainHandler.post(() -> loadPlatformUrl(fu, detectProviderFromUrl(fu, activePlatform)));
                break;
            }
            case "open_chat_tab": {
                String tb = root.optString("tab", "chat");
                boolean wasClosed = !chatVisible;
                if (wasClosed) { chatVisible = true; updateLayoutState(); postToUi(makeObj("type", "chat_state", "open", true)); }
                if ("people".equals(tb)) postToChat(makeObj("type", "toggle_people_popover", "forceOpen", wasClosed));
                else if ("invite".equals(tb)) postToChat(makeObj("type", "focus_invite"));
                else postToChat(makeObj("type", "switch_tab", "tab", tb));
                break;
            }
            case "resync_room":
                if (roomId.isEmpty()) {
                    postToUi(makeObj("type", "open_create_room_modal"));
                } else {
                    lastRemoteApplyMs = 0;
                    WatchlivoMediaService.start(this, roomTitle, false);
                    startRoomWebSocket(roomId, roomEpoch.get(), 1500);
                    netPool.execute(this::pollActiveRoomSync);
                }
                break;
            case "sync_preferences":
                preciseSync = root.optBoolean("preciseSync", true);
                lastSyncedPrefs = root;
                if (root.has("mediaVolume")) {
                    double mv = Math.max(0.0, Math.min(1.0, root.optDouble("mediaVolume", 1.0)));
                    if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
                        nativeNetflixPlayer.controlVideo("volume", mv, true);
                    }
                    mainHandler.post(() -> platformWebView.evaluateJavascript("window.__wlControlVideo && window.__wlControlVideo('volume'," + mv + ")", null));
                }
                postToChat(makeObj("type", "prefs_sync", "prefs", root));
                break;
            case "get_accounts_status":
                postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", buildAccountsStatus()));
                break;
            case "get_cookies": {
                String prov = root.optString("provider", "").trim();
                String[] spec = !prov.isEmpty() ? PLATFORM_HOME_LOGIN.get(prov) : null;
                String domain = (spec != null && !spec[2].isEmpty()) ? spec[2] : root.optString("domain", "").trim();
                Set<String> authKeys = new HashSet<>();
                if (spec != null && !spec[3].isEmpty()) {
                    for (String k : spec[3].split(",")) if (!k.trim().isEmpty()) authKeys.add(k.trim());
                }
                JSONArray arr = new JSONArray();
                if (!domain.isEmpty()) {
                    String ck = CookieManager.getInstance().getCookie("https://" + domain + "/");
                    if (ck != null && !ck.isEmpty()) {
                        for (String part : ck.split(";")) {
                            String trimmed = part.trim();
                            int eq = trimmed.indexOf('=');
                            String name = eq > 0 ? trimmed.substring(0, eq).trim() : trimmed;
                            if (!name.isEmpty()) {
                                arr.put(makeObj("name", name, "domain", domain, "path", "/", "secure", true, "httpOnly", false, "isAuth", authKeys.contains(name)));
                            }
                        }
                    }
                }
                postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", true, "provider", prov, "count", arr.length(), "cookies", arr)));
                break;
            }
            case "remove_cookies": {
                String prov = root.optString("provider", "").trim();
                String[] spec = !prov.isEmpty() ? PLATFORM_HOME_LOGIN.get(prov) : null;
                String domain = (spec != null && !spec[2].isEmpty()) ? spec[2] : root.optString("domain", "").trim();
                int removed = 0;
                if (!domain.isEmpty()) {
                    CookieManager cm = CookieManager.getInstance();
                    String ck = cm.getCookie("https://" + domain + "/");
                    if (ck != null && !ck.isEmpty()) {
                        for (String part : ck.split(";")) {
                            String trimmed = part.trim();
                            int eq = trimmed.indexOf('=');
                            String name = eq > 0 ? trimmed.substring(0, eq).trim() : trimmed;
                            if (!name.isEmpty()) {
                                cm.setCookie("https://" + domain + "/", name + "=; Max-Age=0; path=/");
                                cm.setCookie("https://" + domain + "/", name + "=; Domain=." + domain + "; Max-Age=0; path=/");
                                cm.setCookie("https://www." + domain + "/", name + "=; Max-Age=0; path=/");
                                cm.setCookie("https://www." + domain + "/", name + "=; Domain=." + domain + "; Max-Age=0; path=/");
                                removed++;
                            }
                        }
                        cm.flush();
                    }
                    if ("netflix".equalsIgnoreCase(prov) || "netflix.com".equalsIgnoreCase(domain)) {
                        nfSessionEmail = "";
                        if (nativeNetflixPlayer != null) nativeNetflixPlayer.clearPersistedSessionAsync();
                    }
                }
                postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", true, "provider", prov, "removed", removed)));
                postToUi(makeObj("type", "accounts_updated", "data", buildAccountsStatus()));
                break;
            }
            case "fetch_m3u": {
                String m3uUrl = root.optString("url", "").trim();
                netPool.execute(() -> {
                    if (!isSafeExternalHttpUrl(m3uUrl)) {
                        postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Geçersiz veya yerel M3U adresi")));
                        return;
                    }
                    HttpURLConnection c = null;
                    try {
                        c = (HttpURLConnection) new URL(m3uUrl).openConnection();
                        c.setConnectTimeout(10000); c.setReadTimeout(12000);
                        c.setRequestProperty("User-Agent", "Watchlivo/" + APP_VERSION);
                        int code = c.getResponseCode();
                        if (code >= 200 && code < 300) {
                            try (InputStream is = c.getInputStream()) {
                                String body = readLimited(is, 2 * 1024 * 1024);
                                postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", true, "text", body)));
                            }
                        } else {
                            postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "HTTP " + code)));
                        }
                    } catch (Exception e) {
                        postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", e.getMessage())));
                    } finally {
                        if (c != null) c.disconnect();
                    }
                });
                break;
            }
            case "check_updates": {
                postToUi(makeObj("type", "update_status", "version", APP_VERSION, "message", "Watchlivo v" + APP_VERSION + " güncel.", "hotReloaded", false));
                if (!reqId.isEmpty()) {
                    postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj(
                        "ok", true, "hasUpdate", false, "currentVersion", APP_VERSION, "latestVersion", APP_VERSION)));
                }
                break;
            }
            case "wl_api": {
                String path = root.optString("path", "/");
                String method = root.optString("method", "GET");
                Object bObj = root.opt("body");
                String bodyStr = (bObj == null || bObj == JSONObject.NULL) ? null : bObj.toString();
                netPool.execute(() -> {
                    JSONObject res = callWatchlivoApi(method, path, bodyStr);
                    postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", res));
                });
                break;
            }
            case "google_signin_start": {
                mainHandler.post(this::startGoogleCredentialSignIn);
                break;
            }
            case "toggle_camera":
                if (roomId.isEmpty()) {
                    postToUi(makeObj("type", "toast", "text", "Kamera açmak için önce bir odaya katılın"));
                } else {
                    mainHandler.post(this::toggleNativeCamera);
                }
                break;
            case "open_room_tools":
                if (roomId.isEmpty()) {
                    postToUi(makeObj("type", "open_create_room_modal"));
                } else {
                    mainHandler.post(this::showRoomToolsDialog);
                }
                break;
            case "room_sync_action": {
                JSONObject pl = root.optJSONObject("payload");
                if (pl == null) {
                    if (!reqId.isEmpty()) postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Geçersiz istek")));
                    break;
                }
                String actType = pl.optString("type", "");
                if (("play".equals(actType) || "pause".equals(actType) || "seek".equals(actType) || "rate".equals(actType) || "change_media".equals(actType)) && !canControlPlayback()) {
                    postToUi(makeObj("type", "toast", "text", "Yalnızca oda kurucusu oynatmayı kontrol edebilir"));
                    if (!reqId.isEmpty()) postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "İzin yok")));
                    break;
                }
                netPool.execute(() -> {
                    JSONObject sResp = sendRoomSyncAction(pl);
                    if (!reqId.isEmpty()) postToUi(makeObj("type", "rpc_reply", "reqId", reqId, "data", sResp));
                });
                break;
            }
            case "float_reaction": {
                final String em = root.optString("emoji", "🔥");
                triggerVideoReaction(em, wlUserName);
                postToChat(makeObj("type", "remote_reaction", "emoji", em, "sender", wlUserName));
                if (!roomId.isEmpty()) {
                    netPool.execute(() -> {
                        try { sendRoomSyncAction(new JSONObject().put("type", "reaction").put("emoji", em)); } catch (Exception ignored) {}
                    });
                }
                break;
            }
            case "room_enter": {
                String nextRid = root.optString("roomId", "");
                if (!roomId.isEmpty() && !roomId.equals(nextRid)) {
                    leaveRoomAsync();
                }
                roomEpoch.incrementAndGet();
                roomId = nextRid;
                roomTitle = root.optString("title", "Watchlivo Odası");
                roomClientId = root.optString("clientId", "");
                roomClientToken = root.optString("clientToken", "");
                roomSyncToken = root.optString("syncToken", "");
                roomIsHost = root.optBoolean("isHost", false);
                roomIsCoHost = false;
                roomPlayMode = "leader";
                roomVoipMode = "all";
                roomHostId = "";
                lastRoomSnapshot = null;
                lastRoomMedia = null;
                clockSamples = 0;
                clockOffsetSec = 0.0;
                bestClockRttSec = Double.POSITIVE_INFINITY;
                lastHardSeekMs = 0;
                camRelaySinceTs = 0.0;
                hasRemoteCamPeers = false;
                if (camOverlay != null) camOverlay.clearAll();
                roomRev = 0;
                String enterMediaUrl = normalizeWatchlivoUrl(root.optString("mediaUrl", ""));
                boolean alreadyPlayingEnterUrl = nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()
                    && !enterMediaUrl.isEmpty() && enterMediaUrl.equalsIgnoreCase(nativeNetflixPlayer.getActiveWatchUrl());
                lastSyncedRoomMediaUrl = alreadyPlayingEnterUrl ? enterMediaUrl : "";
                seenReactionIds.clear();
                refreshPlayerPermissionState();
                if (!roomId.isEmpty()) {
                    postToChat(makeObj("type", "room_sync_meta", "roomId", roomId, "title", roomTitle, "isHost", roomIsHost, "isCoHost", roomIsCoHost, "voipMode", roomVoipMode, "connected", true));
                    if (roomIsHost && nativeNetflixPlayer != null && nativeNetflixPlayer.isActive() && lastResolvedCatalogMedia != null) {
                        final JSONObject cachedMedia = lastResolvedCatalogMedia;
                        netPool.execute(() -> {
                            try {
                                JSONObject mediaCopy = new JSONObject(cachedMedia.toString());
                                sendRoomSyncAction(new JSONObject().put("type", "change_media").put("media", mediaCopy));
                                String ct = mediaCopy.optString("title", "");
                                if (!ct.isEmpty() && !isGenericTitle(ct)) {
                                    sendRoomSyncAction(new JSONObject().put("type", "host_action").put("subAction", "set_privacy").put("action", "set_privacy").put("name", ct));
                                }
                            } catch (Exception ignored) {}
                        });
                    }
                    WatchlivoMediaService.start(this, roomTitle, false);
                    startRoomWebSocket(roomId, roomEpoch.get(), 1500);
                    netPool.execute(this::pollActiveRoomSync);
                }
                break;
            }
        }
    }

    private boolean canControlPlayback() {
        if (roomId == null || roomId.isEmpty()) return true;
        return roomIsHost || roomIsCoHost || "cohost".equalsIgnoreCase(roomPlayMode);
    }

    private void refreshPlayerPermissionState() {
        if (nativeNetflixPlayer != null) {
            nativeNetflixPlayer.setRoomControlState(roomId != null && !roomId.isEmpty(), canControlPlayback());
        }
    }

    private double clockNow() {
        return System.currentTimeMillis() / 1000.0 + clockOffsetSec;
    }

    private void updateClockOffset(double t0, double serverTime, double t1) {
        if (serverTime <= 0 || t0 <= 0 || t1 < t0) return;
        double rtt = Math.max(0.0, t1 - t0);
        double est = serverTime + rtt / 2.0 - t1;
        if (clockSamples > 6 && Double.isFinite(bestClockRttSec)) {
            bestClockRttSec = Math.min(2.0, bestClockRttSec * 1.03);
        }
        double maxRtt = clockSamples < 4 ? Double.POSITIVE_INFINITY : Math.max(0.28, bestClockRttSec * 1.5);
        if (clockSamples == 0 || rtt <= maxRtt) {
            if (clockSamples == 0) {
                clockOffsetSec = est;
            } else if (clockSamples < 4) {
                double alpha = clockSamples == 1 ? 0.5 : (clockSamples == 2 ? 0.35 : 0.25);
                clockOffsetSec = clockOffsetSec * (1.0 - alpha) + est * alpha;
            } else {
                double diff = est - clockOffsetSec;
                if (Math.abs(diff) > 0.55) {
                    clockOffsetSec = clockOffsetSec * 0.65 + est * 0.35;
                } else {
                    double clamped = Math.max(-0.18, Math.min(0.18, diff));
                    clockOffsetSec += clamped * 0.15;
                }
            }
            bestClockRttSec = Math.min(bestClockRttSec, Math.max(0.015, rtt));
        }
        clockSamples += 1;
    }

    private double computeExpectedTime(JSONObject media) {
        if (media == null) return -1;
        boolean playing = media.optBoolean("playing", false)
            || "PLAYING".equalsIgnoreCase(media.optString("meshStateStatus", ""));
        double pos = media.has("meshStatePosition")
            ? media.optDouble("meshStatePosition", -1)
            : (media.has("currentTime") ? media.optDouble("currentTime", -1) : media.optDouble("liveTime", -1));
        if (pos < 0) return -1;
        if (!playing) return Math.max(0.0, pos);
        double rawT0 = media.has("meshStateTime")
            ? media.optDouble("meshStateTime", 0)
            : media.optDouble("updatedAt", 0);
        if (rawT0 <= 0) {
            return media.has("liveTime") ? Math.max(0.0, media.optDouble("liveTime", pos)) : Math.max(0.0, pos);
        }
        double t0 = rawT0 > 1e11 ? rawT0 / 1000.0 : rawT0;
        double speed = media.has("meshStatePlaybackSpeed")
            ? media.optDouble("meshStatePlaybackSpeed", 1.0)
            : media.optDouble("rate", 1.0);
        if (speed <= 0 || speed > 4.0) speed = 1.0;
        return Math.max(0.0, pos + Math.max(0.0, clockNow() - t0) * speed);
    }

    private void startRoomWebSocket(final String targetRoomId, final long expectedEpoch, final int reconnectDelayMs) {
        if (destroyed || targetRoomId == null || targetRoomId.isEmpty() || roomClientId.isEmpty() || expectedEpoch != roomEpoch.get()) return;
        stopRoomWebSocket();
        try {
            StringBuilder urlB = new StringBuilder("wss://watchlivo.online/ws/")
                .append(urlEnc(targetRoomId))
                .append("?clientId=").append(urlEnc(roomClientId))
                .append("&device=Android");
            if (!roomClientToken.isEmpty()) urlB.append("&clientToken=").append(urlEnc(roomClientToken));
            if (!roomSyncToken.isEmpty()) urlB.append("&syncToken=").append(urlEnc(roomSyncToken));
            if (!wlUserName.isEmpty()) urlB.append("&username=").append(urlEnc(wlUserName));
            if (!wlUserUid.isEmpty()) urlB.append("&uid=").append(urlEnc(wlUserUid));

            Request.Builder rb = new Request.Builder().url(urlB.toString());
            if (!wlAuthToken.isEmpty()) rb.header("Authorization", "Bearer " + wlAuthToken);
            String et = ensureEdgeToken(false);
            if (!et.isEmpty()) rb.header("X-Watchlivo-Token", et);

            roomWs = wsClient.newWebSocket(rb.build(), new WebSocketListener() {
                @Override
                public void onOpen(WebSocket ws, Response resp) {
                    if (expectedEpoch == roomEpoch.get() && ws == roomWs) {
                        roomWsConnected = true;
                    }
                }

                @Override
                public void onMessage(WebSocket ws, String text) {
                    if (destroyed || expectedEpoch != roomEpoch.get() || ws != roomWs) return;
                    try {
                        double t = System.currentTimeMillis() / 1000.0;
                        JSONObject obj = new JSONObject(text);
                        String tp = obj.optString("type", "");
                        String errStr = obj.optString("error", "");
                        boolean isRoomGone = "room_closed".equals(tp) || obj.optBoolean("roomClosed", false) || obj.optBoolean("roomNotFound", false);
                        boolean isPasswordReq = "password_required".equals(tp) || obj.optBoolean("password_required", false) || obj.optBoolean("passwordRequired", false) || "password_required".equals(errStr);
                        boolean isAccessErr = obj.optBoolean("kicked", false) || obj.optBoolean("banned", false)
                            || isPasswordReq
                            || "kicked".equals(errStr) || "banned".equals(errStr) || "room_locked".equals(errStr)
                            || "friends_only".equals(errStr) || "lobby_rejected".equals(errStr);
                        if (isRoomGone || isAccessErr) {
                            if (isPasswordReq && errStr.isEmpty()) {
                                obj.put("error", "password_required");
                            }
                            applyRoomSyncResponse(makeObj("ok", false, "status", isRoomGone ? 410 : 403, "data", obj), expectedEpoch, t, t);
                            return;
                        }
                        String nextCtok = obj.optString("clientToken", "");
                        if (!nextCtok.isEmpty() && roomClientToken.isEmpty()) roomClientToken = nextCtok;
                        if (obj.has("room")) {
                            applyRoomSyncResponse(makeObj("ok", true, "status", 200, "data", obj), expectedEpoch, t, t);
                        } else if ("reaction".equals(tp)) {
                            String evCid = obj.optString("cid", "");
                            if (evCid.isEmpty() || !evCid.equals(roomClientId)) {
                                String em = obj.optString("emoji", "🔥");
                                String by = obj.optString("user", obj.optString("by", ""));
                                triggerVideoReaction(em, by);
                                postToChat(makeObj("type", "remote_reaction", "emoji", em, "sender", by));
                            }
                        } else if ("chat".equals(tp) || "msg_reacted".equals(tp) || "msg_deleted".equals(tp) || "chat_cleared".equals(tp) || "pin_updated".equals(tp)) {
                            postToChat(makeObj("type", "ws_chat_event", "payload", obj));
                        }
                    } catch (Throwable e) {
                        Log.w("Watchlivo", "WS parse error: " + e.getMessage());
                    }
                }

                @Override
                public void onClosing(WebSocket ws, int code, String reason) {
                    if (ws == roomWs) roomWsConnected = false;
                    try { ws.close(1000, null); } catch (Throwable ignored) {}
                    if (!destroyed && expectedEpoch == roomEpoch.get() && (code == 4010 || code == 4008 || code == 4003)) {
                        double t = System.currentTimeMillis() / 1000.0;
                        if (code == 4003) {
                            applyRoomSyncResponse(makeObj("ok", false, "status", 403, "data", makeObj("error", "password_required")), expectedEpoch, t, t);
                        } else {
                            applyRoomSyncResponse(makeObj("ok", false, "status", 410, "data", makeObj("roomClosed", code == 4010, "kicked", code == 4008)), expectedEpoch, t, t);
                        }
                    }
                }

                @Override
                public void onClosed(WebSocket ws, int code, String reason) {
                    if (ws == roomWs) {
                        roomWsConnected = false;
                        roomWs = null;
                        scheduleWsReconnect(targetRoomId, expectedEpoch, Math.min(12000, Math.max(1500, reconnectDelayMs * 2)));
                    }
                }

                @Override
                public void onFailure(WebSocket ws, Throwable t, Response response) {
                    if (ws == roomWs) {
                        roomWsConnected = false;
                        roomWs = null;
                        int httpCode = response != null ? response.code() : 0;
                        Log.w("Watchlivo", "WS failure (" + httpCode + "): " + (t != null ? t.getMessage() : "unknown"));
                        if (httpCode == 403 || httpCode == 404 || httpCode == 410) {
                            return;
                        }
                        scheduleWsReconnect(targetRoomId, expectedEpoch, Math.min(12000, Math.max(1500, reconnectDelayMs * 2)));
                    }
                }
            });
        } catch (Throwable e) {
            Log.w("Watchlivo", "WS connect error: " + e.getMessage());
        }
    }

    private void scheduleWsReconnect(final String targetRoomId, final long expectedEpoch, final int delayMs) {
        if (destroyed || expectedEpoch != roomEpoch.get() || !targetRoomId.equals(roomId)) return;
        mainHandler.postDelayed(() -> {
            if (!destroyed && expectedEpoch == roomEpoch.get() && targetRoomId.equals(roomId) && roomWs == null) {
                netPool.execute(() -> startRoomWebSocket(targetRoomId, expectedEpoch, delayMs));
            }
        }, delayMs);
    }

    private void stopRoomWebSocket() {
        roomWsConnected = false;
        WebSocket ws = roomWs;
        roomWs = null;
        if (ws != null) {
            try { ws.close(1000, "leave"); } catch (Throwable ignored) {}
        }
    }

    private void leaveRoomAsync() {
        final String rid = roomId;
        if (rid == null || rid.isEmpty()) return;
        final String cid = roomClientId, ctok = roomClientToken, uname = wlUserName;
        roomEpoch.incrementAndGet();
        stopRoomWebSocket();
        WatchlivoMediaService.stop(this);
        roomId = ""; roomTitle = ""; roomClientId = ""; roomClientToken = ""; roomSyncToken = ""; roomRev = 0; lobbyPendingNotified = false;
        pendingRoomWatchUrl = ""; pendingRoomWatchProvider = "";
        roomIsHost = false; roomIsCoHost = false; roomPlayMode = "leader"; roomVoipMode = "all"; roomHostId = "";
        lastRoomSnapshot = null; lastRoomMedia = null;
        clockSamples = 0; clockOffsetSec = 0.0; bestClockRttSec = Double.POSITIVE_INFINITY; lastHardSeekMs = 0;
        camRelaySinceTs = 0.0; hasRemoteCamPeers = false;
        if (camOverlay != null) camOverlay.clearAll();
        seenReactionIds.clear();
        refreshPlayerPermissionState();
        postToChat(makeObj("type", "room_reset"));
        try {
            netPool.execute(() -> {
                try {
                    callWatchlivoApi("POST", "/api/rooms/" + urlEnc(rid) + "/sync", new JSONObject().put("type", "leave").put("clientId", cid).put("clientToken", ctok).put("username", uname).toString());
                } catch (Exception ignored) {}
            });
        } catch (Exception ignored) {}
    }

    private JSONObject sendRoomSyncAction(JSONObject payload) {
        final String rid = roomId;
        final long epoch = roomEpoch.get();
        if (rid.isEmpty()) return makeObj("ok", false);
        try {
            payload.put("clientId", roomClientId);
            payload.put("clientToken", roomClientToken);
            if (!roomSyncToken.isEmpty()) payload.put("syncToken", roomSyncToken);
            payload.put("username", wlUserName);
            if (!wlUserUid.isEmpty()) payload.put("uid", wlUserUid);
            double t0 = System.currentTimeMillis() / 1000.0;
            JSONObject res = callWatchlivoApi("POST", "/api/rooms/" + urlEnc(rid) + "/sync", payload.toString());
            double t1 = System.currentTimeMillis() / 1000.0;
            applyRoomSyncResponse(res, epoch, t0, t1);
            return res;
        } catch (Exception e) {
            return makeObj("ok", false, "error", e.getMessage());
        }
    }

    private void pollActiveRoomSync() {
        final String rid = roomId;
        if (isSyncingRoom || rid.isEmpty()) return;
        final long epoch = roomEpoch.get();
        isSyncingRoom = true;
        try {
            JSONObject body = new JSONObject()
                .put("type", "poll").put("clientId", roomClientId).put("clientToken", roomClientToken)
                .put("syncToken", roomSyncToken).put("username", wlUserName).put("uid", wlUserUid).put("sinceRev", roomRev);
            double t0 = System.currentTimeMillis() / 1000.0;
            JSONObject res = callWatchlivoApi("POST", "/api/rooms/" + urlEnc(rid) + "/sync", body.toString());
            double t1 = System.currentTimeMillis() / 1000.0;
            applyRoomSyncResponse(res, epoch, t0, t1);
        } catch (Exception e) {
            Log.w("Watchlivo", "pollActiveRoomSync error: " + e.getMessage());
        } finally { isSyncingRoom = false; }
    }

    private void applyRoomSyncResponse(JSONObject res, long expectedEpoch, double reqT0, double reqT1) {
        if (res == null || expectedEpoch != roomEpoch.get()) return;
        JSONObject d = res.optJSONObject("data");
        int status = res.optInt("status", 0);
        String errCode = (d != null) ? d.optString("error", "") : "";
        if (status == 403 && "lobby_pending".equals(errCode)) {
            if (!lobbyPendingNotified) {
                lobbyPendingNotified = true;
                postToUi(makeObj("type", "toast", "text", "Oda sahibinin giriş onayı bekleniyor..."));
            }
            return;
        }
        boolean hasClosed = d != null && d.optBoolean("roomClosed", false);
        boolean hasNotFound = d != null && d.optBoolean("roomNotFound", false);
        boolean hasKicked = d != null && d.optBoolean("kicked", false);
        boolean hasBanned = d != null && d.optBoolean("banned", false);
        boolean is403Terminal = status == 403 && ("banned".equals(errCode) || "kicked".equals(errCode)
            || "room_locked".equals(errCode) || "friends_only".equals(errCode)
            || "lobby_rejected".equals(errCode) || "password_required".equals(errCode));
        // Check roomClosed / roomNotFound / kicked / banned / 403 terminal BEFORE ok gate (410 / 404 / 403 have ok=false)
        if (hasClosed || hasNotFound || hasKicked || hasBanned || is403Terminal || status == 410 || status == 404) {
            boolean wasClosed = hasClosed || status == 410;
            boolean wasKicked = hasKicked || "kicked".equals(errCode);
            boolean wasBanned = hasBanned || "banned".equals(errCode);
            roomEpoch.incrementAndGet();
            stopRoomWebSocket();
            roomId = ""; roomClientId = ""; roomClientToken = ""; roomSyncToken = ""; roomRev = 0; lobbyPendingNotified = false;
            roomIsHost = false; roomIsCoHost = false; roomPlayMode = "leader"; roomVoipMode = "all"; roomHostId = "";
            lastRoomSnapshot = null; lastRoomMedia = null;
            camRelaySinceTs = 0.0; hasRemoteCamPeers = false;
            stageVisible = false; chatVisible = false; theaterMode = false; urlBarExpanded = false; modalOverlayActive = false;
            if (camOverlay != null) camOverlay.clearAll();
            WatchlivoMediaService.stop(this);
            mainHandler.post(() -> {
                if (nativeNetflixPlayer != null) nativeNetflixPlayer.stopAndHide();
                if (platformWebView != null) platformWebView.loadUrl("about:blank");
                updateLayoutState();
            });
            refreshPlayerPermissionState();
            String msg;
            if (wasBanned) msg = "Bu odadan yasaklandınız.";
            else if (wasKicked) msg = "Odadan çıkarıldın.";
            else if ("room_locked".equals(errCode)) msg = "Oda kilitli.";
            else if ("friends_only".equals(errCode)) msg = "Bu oda sadece arkadaşlara açık.";
            else if ("lobby_rejected".equals(errCode)) msg = "Giriş isteğiniz oda sahibi tarafından reddedildi.";
            else if ("password_required".equals(errCode)) msg = "Bu oda için şifre gerekiyor.";
            else if (wasClosed) msg = "Oda lider tarafından kapatıldı.";
            else msg = "Oda bulunamadı veya kapandı.";
            postToUi(makeObj("type", "urlbar_state", "open", false));
            postToUi(makeObj("type", "chat_state", "open", false));
            postToUi(makeObj("type", "theater_state", "theater", false));
            postToChat(makeObj("type", "close_people_popover"));
            postToUi(makeObj("type", "room_closed", "message", msg));
            postToUi(makeObj("type", "toast", "text", msg));
            postToChat(makeObj("type", "room_reset"));
            return;
        }
        if (!res.optBoolean("ok", false) || d == null) return;
        if (lobbyPendingNotified) {
            lobbyPendingNotified = false;
            if (!roomWsConnected && !roomId.isEmpty()) {
                startRoomWebSocket(roomId, expectedEpoch, 1500);
            }
        }

        int prevRev = roomRev;
        JSONObject roomObj = d.optJSONObject("room") != null ? d.optJSONObject("room") : d;
        double serverNow = roomObj.optDouble("serverNow", d.optDouble("serverNow", 0.0));
        if (serverNow > 1e12) serverNow /= 1000.0;
        if (serverNow > 0 && reqT0 > 0) {
            updateClockOffset(reqT0, serverNow, reqT1);
        }

        if (!d.optString("clientId", "").isEmpty()) roomClientId = d.optString("clientId");
        if (!d.optString("clientToken", "").isEmpty()) roomClientToken = d.optString("clientToken");
        if (!roomObj.optString("syncToken", "").isEmpty()) roomSyncToken = roomObj.optString("syncToken");
        if (roomObj.has("rev")) roomRev = roomObj.optInt("rev", roomRev);

        if (roomObj.has("playMode")) roomPlayMode = roomObj.optString("playMode", roomPlayMode);
        if (roomObj.has("voipMode")) roomVoipMode = roomObj.optString("voipMode", roomVoipMode);
        if (roomObj.has("host_id")) roomHostId = roomObj.optString("host_id", roomHostId);
        if (roomObj.has("isHost")) roomIsHost = roomObj.optBoolean("isHost", false);
        else if (!roomHostId.isEmpty() && !roomClientId.isEmpty()) roomIsHost = roomClientId.equals(roomHostId);
        else roomIsHost = false;

        boolean isCo = "cohost".equalsIgnoreCase(roomPlayMode);
        JSONArray coHosts = roomObj.optJSONArray("co_hosts");
        if (coHosts != null && !roomClientId.isEmpty()) {
            for (int i = 0; i < coHosts.length(); i++) {
                if (roomClientId.equals(coHosts.optString(i, ""))) {
                    isCo = true;
                    break;
                }
            }
        }
        roomIsCoHost = isCo;
        lastRoomSnapshot = roomObj;
        refreshPlayerPermissionState();

        boolean unchanged = d.optBoolean("unchanged", false);
        if (!unchanged || prevRev == 0 || roomRev != prevRev) {
            postToUi(makeObj("type", "room_state_sync", "roomId", roomId, "clientId", roomClientId, "isHost", roomIsHost, "isCoHost", roomIsCoHost, "playMode", roomPlayMode, "voipMode", roomVoipMode, "canControl", canControlPlayback(), "data", roomObj));
            postToChat(makeObj("type", "room_state_sync", "roomId", roomId, "clientId", roomClientId, "isHost", roomIsHost, "isCoHost", roomIsCoHost, "voipMode", roomVoipMode, "data", roomObj));
        }

        JSONArray parts = roomObj.optJSONArray("participants");
        if (parts != null) {
            postToUi(makeObj("type", "room_participants_count", "count", parts.length(), "roomId", roomId, "participants", parts));
            Map<String, String> activeCams = new HashMap<>();
            for (int i = 0; i < parts.length(); i++) {
                JSONObject p = parts.optJSONObject(i);
                if (p == null) continue;
                String pid = p.optString("id", "");
                if (!pid.isEmpty() && !pid.equals(roomClientId) && (p.optBoolean("cam", false) || p.optBoolean("screen", false))) {
                    activeCams.put(pid, p.optString("name", "Katılımcı"));
                }
            }
            boolean prevHasRemoteCam = hasRemoteCamPeers;
            hasRemoteCamPeers = !activeCams.isEmpty();
            if (camOverlay != null) camOverlay.syncActiveCamPeers(activeCams);
            if (hasRemoteCamPeers && !prevHasRemoteCam && !isPollingCamRelay) {
                netPool.execute(this::pollCameraRelayFrames);
            }
        }

        JSONArray evs = roomObj.optJSONArray("events");
        if (evs != null) {
            if (seenReactionIds.size() > 400) seenReactionIds.clear();
            for (int i = 0; i < evs.length(); i++) {
                JSONObject ev = evs.optJSONObject(i);
                if (ev != null && "reaction".equals(ev.optString("type"))) {
                    String evId = ev.optString("id", "");
                    String evCid = ev.optString("cid", "");
                    if (!evId.isEmpty() && seenReactionIds.add(evId) && !evCid.equals(roomClientId)) {
                        String em = ev.optString("emoji", "🔥");
                        String sender = ev.optString("user", ev.optString("username", ev.optString("by", "")));
                        triggerVideoReaction(em, sender);
                        postToChat(makeObj("type", "remote_reaction", "emoji", em, "sender", sender));
                    }
                }
            }
        }

        JSONObject media = roomObj.optJSONObject("media");
        if (media != null) {
            lastRoomMedia = media;
            String rawMediaUrl = media.optString("url", "");
            if (rawMediaUrl.isEmpty()) rawMediaUrl = media.optString("sourceUrl", "");
            if (rawMediaUrl.isEmpty()) rawMediaUrl = media.optString("embedUrl", "");
            if (rawMediaUrl.isEmpty() && !media.optString("videoId", "").isEmpty()) {
                rawMediaUrl = "https://www.youtube.com/watch?v=" + media.optString("videoId", "");
            }
            String rUrl = normalizeWatchlivoUrl(rawMediaUrl);
            boolean onRoomMediaNow = !rUrl.isEmpty() && rUrl.equalsIgnoreCase(lastSyncedRoomMediaUrl);
            if (!canControlPlayback() || (prevRev == 0 && !onRoomMediaNow)) {
                if (!rUrl.isEmpty() && isSafeExternalHttpUrl(rUrl) && !rUrl.equalsIgnoreCase(lastSyncedRoomMediaUrl)) {
                    lastSyncedRoomMediaUrl = rUrl;
                    String prov = media.optString("provider", "");
                    String catProv = media.optString("catalogProvider", "");
                    String rTitle = media.optString("title", "Medya Akışı");
                    String rPoster = normalizeWatchlivoUrl(media.optString("poster", media.optString("thumbnail", "")));
                    String rStreamType = media.optString("streamType", "");
                    String rLower = rUrl.toLowerCase(Locale.ROOT);
                    boolean isOfficialUrl = isOfficialPlatformUrl(rUrl);
                    boolean isWlCatalog = isWatchlivoCatalogUrl(rUrl) || (!isOfficialUrl && (!media.optString("tmdbId", "").isEmpty()
                        || "watchlivo".equalsIgnoreCase(catProv) || "cinema".equalsIgnoreCase(catProv)
                        || "watchlivo".equalsIgnoreCase(prov) || "cinema".equalsIgnoreCase(prov) || "dizipal".equalsIgnoreCase(prov)));
                    boolean isDirectStream = !isOfficialUrl && ("local".equalsIgnoreCase(prov) || "m3u".equalsIgnoreCase(prov)
                        || "hls".equalsIgnoreCase(rStreamType) || rLower.contains(".m3u8") || rLower.endsWith(".mp4") || rLower.endsWith(".webm"));
                    if (isWlCatalog && nativeNetflixPlayer != null) {
                        activePlatform = !prov.isEmpty() ? prov : "watchlivo";
                        final String fp = activePlatform;
                        mainHandler.post(() -> nativeNetflixPlayer.loadDirectCatalogStream(rUrl, rTitle, fp, rPoster, rStreamType, media, true));
                    } else if (isDirectStream) {
                        activePlatform = "local";
                        String hlsParam = !(rLower.endsWith(".mp4") || rLower.endsWith(".webm") || rLower.endsWith(".mp3") || rLower.endsWith(".wav") || rLower.endsWith(".ogg")) ? "&hls=1" : "";
                        final String pUrl = UI_ORIGIN + "player/local_player.html?src=" + urlEnc(rUrl) + "&name=" + urlEnc(rTitle) + hlsParam;
                        mainHandler.post(() -> platformWebView.loadUrl(pUrl));
                    } else {
                        activePlatform = detectProviderFromUrl(rUrl, !prov.isEmpty() ? prov : activePlatform);
                        final String fp = activePlatform;
                        mainHandler.post(() -> loadPlatformUrl(rUrl, fp, true));
                    }
                }
                applyRemoteDrift(media, false);
            }
        }
    }

    private void applyRemoteDrift(JSONObject media, final boolean forceImmediateSeek) {
        if (!stageVisible || media == null) return;
        long now = System.currentTimeMillis();
        if (!forceImmediateSeek && now - lastRemoteApplyMs < 850) return;

        final boolean rPlaying = media.optBoolean("playing", false)
            || "PLAYING".equalsIgnoreCase(media.optString("meshStateStatus", ""));
        final double rTime = computeExpectedTime(media);
        if (rTime < 0) return;
        double rawRate = media.has("meshStatePlaybackSpeed")
            ? media.optDouble("meshStatePlaybackSpeed", 1.0)
            : media.optDouble("rate", 1.0);
        final float targetRate = (float) Math.max(0.5, Math.min(2.0, (rawRate > 0 && rawRate <= 4.0) ? rawRate : 1.0));

        mainHandler.post(() -> {
            if (destroyed) return;
            if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
                if (!nativeNetflixPlayer.isReady() || nativeNetflixPlayer.getDurationSec() <= 1) return;
                boolean lPaused = nativeNetflixPlayer.isPaused();
                double lTime = nativeNetflixPlayer.getCurrentTimeSec();
                if (rPlaying && lPaused) {
                    lastRemoteApplyMs = System.currentTimeMillis();
                    nativeNetflixPlayer.controlVideo("play", 0, false);
                } else if (!rPlaying && !lPaused) {
                    lastRemoteApplyMs = System.currentTimeMillis();
                    nativeNetflixPlayer.controlVideo("pause", 0, false);
                }
                double drift = rTime - lTime;
                double absDrift = Math.abs(drift);
                long curMs = System.currentTimeMillis();

                if (forceImmediateSeek || (!rPlaying && absDrift > 0.6) || (absDrift > 2.2 && curMs - lastHardSeekMs > 1200)) {
                    lastRemoteApplyMs = curMs;
                    lastHardSeekMs = curMs;
                    nativeNetflixPlayer.controlVideo("seek", rTime, true);
                    nativeNetflixPlayer.applyRemotePlaybackSpeed(targetRate);
                } else if (rPlaying && absDrift > 0.35) {
                    float nudge = drift > 0 ? Math.min(2.0f, targetRate * 1.05f) : Math.max(0.5f, targetRate * 0.95f);
                    nativeNetflixPlayer.applyRemotePlaybackSpeed(nudge);
                } else {
                    nativeNetflixPlayer.applyRemotePlaybackSpeed(targetRate);
                }
                return;
            }
            if (platformWebView == null) return;
            final double hardThreshold = preciseSync ? 2.2 : 3.2;
            platformWebView.evaluateJavascript("window.__wlGetVideoState && window.__wlGetVideoState()", raw -> {
                if (raw == null || !raw.startsWith("{")) return;
                try {
                    JSONObject lv = new JSONObject(raw);
                    if (!lv.optBoolean("hasVideo", false) || lv.optBoolean("isLive", false)) return;
                    boolean lPaused = lv.optBoolean("paused", true);
                    double lTime = lv.optDouble("currentTime", 0);
                    double lRate = lv.optDouble("playbackRate", 1.0);
                    if (rPlaying && lPaused) {
                        lastRemoteApplyMs = System.currentTimeMillis();
                        platformWebView.evaluateJavascript("window.__wlControlVideo('play',null)", null);
                    } else if (!rPlaying && !lPaused) {
                        lastRemoteApplyMs = System.currentTimeMillis();
                        platformWebView.evaluateJavascript("window.__wlControlVideo('pause',null)", null);
                    }
                    double drift = rTime - lTime;
                    double absDrift = Math.abs(drift);
                    long curMs = System.currentTimeMillis();
                    if (forceImmediateSeek || (!rPlaying && absDrift > 0.6) || (absDrift > hardThreshold && curMs - lastHardSeekMs > 1200)) {
                        lastRemoteApplyMs = curMs;
                        lastHardSeekMs = curMs;
                        platformWebView.evaluateJavascript("window.__wlControlVideo('seek'," + rTime + ");window.__wlControlVideo('rate'," + targetRate + ");", null);
                    } else if (rPlaying && absDrift > 0.35 && curMs - lastWebViewRateSyncMs > 700) {
                        lastWebViewRateSyncMs = curMs;
                        float nudge = drift > 0 ? Math.min(2.0f, targetRate * 1.06f) : Math.max(0.5f, targetRate * 0.94f);
                        platformWebView.evaluateJavascript("window.__wlControlVideo('rate'," + nudge + ")", null);
                    } else if (Math.abs(lRate - targetRate) > 0.02 && curMs - lastWebViewRateSyncMs > 700) {
                        lastWebViewRateSyncMs = curMs;
                        platformWebView.evaluateJavascript("window.__wlControlVideo('rate'," + targetRate + ")", null);
                    }
                } catch (Exception ignored) {}
            });
        });
    }

    private void triggerVideoReaction(String emoji, String sender) {
        mainHandler.post(() -> {
            if (destroyed) return;
            if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
                nativeNetflixPlayer.showFloatingReaction(emoji, sender);
            }
            if (platformWebView != null) {
                platformWebView.evaluateJavascript("window.__wlFloatReaction && window.__wlFloatReaction(" + JSONObject.quote(emoji) + "," + JSONObject.quote(sender) + ")", null);
            }
        });
    }

    private void pollCameraRelayFrames() {
        final String rid = roomId, cid = roomClientId, ctok = roomClientToken;
        if (isPollingCamRelay || rid == null || rid.isEmpty() || cid == null || cid.isEmpty()) return;
        isPollingCamRelay = true;
        try {
            String path = "/api/rave/voice-relay/" + urlEnc(rid)
                + "?clientId=" + urlEnc(cid)
                + "&sinceTs=" + camRelaySinceTs
                + (!ctok.isEmpty() ? ("&clientToken=" + urlEnc(ctok)) : "");
            JSONObject res = callWatchlivoApi("GET", path, null);
            JSONObject data = res != null ? res.optJSONObject("data") : null;
            if (data != null && data.optBoolean("ok", false)) {
                double srvT = data.optDouble("serverTime", 0);
                if (camRelaySinceTs <= 0 && srvT > 0) camRelaySinceTs = Math.max(0.0, srvT - 1.2);
                JSONArray pkts = data.optJSONArray("packets");
                if (pkts != null) {
                    Map<String, String> idToName = new HashMap<>();
                    JSONArray parts = lastRoomSnapshot != null ? lastRoomSnapshot.optJSONArray("participants") : null;
                    if (parts != null) {
                        for (int i = 0; i < parts.length(); i++) {
                            JSONObject p = parts.optJSONObject(i);
                            if (p != null) idToName.put(p.optString("id", ""), p.optString("name", "Katılımcı"));
                        }
                    }
                    Map<String, String> latestB64ByPeer = new HashMap<>();
                    for (int i = 0; i < pkts.length(); i++) {
                        JSONObject pkt = pkts.optJSONObject(i);
                        if (pkt == null) continue;
                        double ts = pkt.optDouble("ts", 0);
                        if (ts > camRelaySinceTs) camRelaySinceTs = ts;
                        String fromId = pkt.optString("fromId", "");
                        if (fromId.isEmpty() || fromId.equals(cid)) continue;
                        String kind = pkt.optString("kind", "");
                        String mime = pkt.optString("mime", "");
                        if ("cam".equals(kind) || mime.startsWith("image/")) {
                            String b64 = pkt.optString("b64", "");
                            if (!b64.isEmpty()) {
                                latestB64ByPeer.put(fromId, b64);
                            }
                        }
                    }
                    if (!latestB64ByPeer.isEmpty() && camOverlay != null) {
                        for (Map.Entry<String, String> entry : latestB64ByPeer.entrySet()) {
                            byte[] jpeg = Base64.decode(entry.getValue(), Base64.DEFAULT);
                            camOverlay.updateRemoteFrame(entry.getKey(), idToName.get(entry.getKey()), jpeg);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            isPollingCamRelay = false;
        }
    }

    private void showRoomToolsDialog() {
        if (destroyed || roomId == null || roomId.isEmpty()) {
            postToUi(makeObj("type", "toast", "text", "Aktif oda yok"));
            return;
        }
        JSONObject snap = lastRoomSnapshot != null ? lastRoomSnapshot : new JSONObject();
        JSONArray parts = snap.optJSONArray("participants");
        int partCount = parts != null ? parts.length() : 0;
        JSONArray skipVotes = snap.optJSONArray("skip_votes");
        int skipCnt = skipVotes != null ? skipVotes.length() : 0;
        int skipNeed = snap.optInt("skipNeeded", 1);
        JSONArray polls = snap.optJSONArray("polls");
        int pollCount = polls != null ? polls.length() : 0;

        // Inline quick-reaction strip at the top of the Watchlivo Room sheet
        LinearLayout reactStrip = new LinearLayout(this);
        reactStrip.setOrientation(LinearLayout.HORIZONTAL);
        reactStrip.setGravity(Gravity.CENTER);
        reactStrip.setPadding(WatchlivoSheets.dp(this, 14), WatchlivoSheets.dp(this, 4), WatchlivoSheets.dp(this, 14), WatchlivoSheets.dp(this, 12));
        final String[] emojis = new String[]{"🔥", "😂", "❤️", "😱", "👏", "😭", "🤯", "🎉"};
        for (int i = 0; i < emojis.length; i++) {
            final String em = emojis[i];
            TextView tv = new TextView(this);
            tv.setText(em);
            tv.setGravity(Gravity.CENTER);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
            tv.setPadding(0, WatchlivoSheets.dp(this, 7), 0, WatchlivoSheets.dp(this, 7));
            GradientDrawable ebg = new GradientDrawable();
            ebg.setColor(Color.parseColor("#141926"));
            ebg.setCornerRadius(WatchlivoSheets.dp(this, 10));
            ebg.setStroke(WatchlivoSheets.dp(this, 1), Color.parseColor("#1EFFFFFF"));
            tv.setBackground(ebg);
            tv.setOnClickListener(v -> {
                triggerVideoReaction(em, wlUserName);
                netPool.execute(() -> {
                    try { sendRoomSyncAction(new JSONObject().put("type", "reaction").put("emoji", em)); } catch (Exception ignored) {}
                });
            });
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (i + 1 < emojis.length) elp.setMarginEnd(WatchlivoSheets.dp(this, 5));
            reactStrip.addView(tv, elp);
        }

        List<WatchlivoSheets.SheetItem> items = new ArrayList<>();
        boolean camOn = camOverlay != null && camOverlay.isSelfCamOn();
        items.add(new WatchlivoSheets.SheetItem(
            camOn ? R.drawable.ic_wl_cam_on : R.drawable.ic_wl_cam_off,
            camOn ? "Kamerayı Kapat" : "Kamerayı Aç",
            camOn ? "Açık" : "Kapalı",
            camOn ? Color.parseColor("#00F5D4") : Color.WHITE,
            this::toggleNativeCamera
        ));

        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_coffee, "Mola İste", "", Color.WHITE,
            () -> netPool.execute(() -> {
                try {
                    sendRoomSyncAction(new JSONObject().put("type", "break_request"));
                    postToUi(makeObj("type", "toast", "text", "Mola isteği odaya iletildi"));
                } catch (Exception ignored) {}
            })
        ));

        boolean myHandRaisedTmp = false;
        JSONArray partsForHand = lastRoomSnapshot != null ? lastRoomSnapshot.optJSONArray("participants") : null;
        if (partsForHand != null && !roomClientId.isEmpty()) {
            for (int i = 0; i < partsForHand.length(); i++) {
                JSONObject p = partsForHand.optJSONObject(i);
                if (p != null && roomClientId.equals(p.optString("id", ""))) {
                    myHandRaisedTmp = p.optBoolean("handRaised", false);
                    break;
                }
            }
        }
        final boolean myHandRaised = myHandRaisedTmp;
        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_hand, myHandRaised ? "Eli İndir" : "Söz İste", myHandRaised ? "Açık" : "", myHandRaised ? Color.parseColor("#00F5D4") : Color.WHITE,
            () -> netPool.execute(() -> {
                try {
                    boolean nextRaised = !myHandRaised;
                    sendRoomSyncAction(new JSONObject().put("type", "hand_raise").put("raised", nextRaised));
                    postToUi(makeObj("type", "toast", "text", nextRaised ? "Söz isteği gönderildi" : "El indirildi"));
                } catch (Exception ignored) {}
            })
        ));

        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_skip, "Geçme Oyu Ver", skipCnt + "/" + skipNeed, Color.WHITE,
            () -> netPool.execute(() -> {
                try {
                    sendRoomSyncAction(new JSONObject().put("type", "vote_skip"));
                    postToUi(makeObj("type", "toast", "text", "Geçme oyu kaydedildi"));
                } catch (Exception ignored) {}
            })
        ));

        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_poll, "Anketler", pollCount > 0 ? String.valueOf(pollCount) : "", Color.WHITE,
            this::showRoomPollsDialog
        ));

        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_users, "Katılımcılar & Yetkiler", String.valueOf(partCount), Color.WHITE,
            this::showParticipantsDialog
        ));

        if (roomIsHost) {
            final boolean everyone = "cohost".equalsIgnoreCase(roomPlayMode);
            items.add(new WatchlivoSheets.SheetItem(
                R.drawable.ic_wl_crown, "Kontrol İzni", everyone ? "Herkes" : "Sadece Kurucu",
                Color.parseColor("#00F5D4"),
                () -> {
                    String nextMode = everyone ? "leader" : "cohost";
                    netPool.execute(() -> {
                        try {
                            sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "set_privacy").put("playMode", nextMode));
                            postToUi(makeObj("type", "toast", "text", "cohost".equals(nextMode) ? "Herkese oynatma izni verildi" : "Oynatma yalnızca kurucuya kilitlendi"));
                        } catch (Exception ignored) {}
                    });
                }
            ));

            final boolean stageOn = "stage".equalsIgnoreCase(roomVoipMode);
            items.add(new WatchlivoSheets.SheetItem(
                R.drawable.ic_wl_mic_stage, "Sahne Modu", stageOn ? "Açık" : "Kapalı",
                stageOn ? Color.parseColor("#00F5D4") : Color.WHITE,
                () -> netPool.execute(() -> {
                    try {
                        sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "toggle_stage_mode"));
                        postToUi(makeObj("type", "toast", "text", stageOn ? "Serbest ses modu açıldı" : "Sahne modu açıldı"));
                    } catch (Exception ignored) {}
                })
            ));

            items.add(new WatchlivoSheets.SheetItem(
                R.drawable.ic_wl_lock, "Oda Şifresi", "", Color.WHITE,
                this::showRoomPasswordDialog
            ));

            items.add(new WatchlivoSheets.SheetItem(
                R.drawable.ic_wl_close_room, "Odayı Kapat", "", Color.parseColor("#F43F5E"),
                () -> WatchlivoSheets.showDarkConfirmDialog(
                    this, "Odayı Kapat", "Odayı herkes için kalıcı olarak kapatmak istiyor musun?", "Kapat",
                    () -> netPool.execute(() -> {
                        try { sendRoomSyncAction(new JSONObject().put("type", "close_room")); } catch (Exception ignored) {}
                    })
                )
            ));
        }

        WatchlivoSheets.showActionSheet(
            this,
            roomTitle.isEmpty() ? "Oda Kontrolleri" : roomTitle,
            partCount + " kişi izliyor",
            items,
            reactStrip
        );
    }

    private void showRoomPollsDialog() {
        JSONObject snap = lastRoomSnapshot != null ? lastRoomSnapshot : new JSONObject();
        JSONArray polls = snap.optJSONArray("polls");
        List<WatchlivoSheets.SheetItem> items = new ArrayList<>();
        if (polls != null) {
            for (int i = polls.length() - 1; i >= 0; i--) {
                final JSONObject poll = polls.optJSONObject(i);
                if (poll == null) continue;
                int totalVotes = 0;
                JSONArray opts = poll.optJSONArray("options");
                if (opts != null) {
                    for (int j = 0; j < opts.length(); j++) {
                        JSONObject o = opts.optJSONObject(j);
                        if (o != null && o.optJSONArray("votes") != null) totalVotes += o.optJSONArray("votes").length();
                    }
                }
                items.add(new WatchlivoSheets.SheetItem(
                    R.drawable.ic_wl_poll,
                    poll.optString("question", "Anket"),
                    totalVotes + " oy",
                    Color.WHITE,
                    () -> showPollVoteSheet(poll)
                ));
            }
        }
        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_poll, "Yeni Anket Oluştur", "", Color.parseColor("#00F5D4"),
            this::showCreatePollDialog
        ));
        WatchlivoSheets.showActionSheet(this, "Oda Anketleri", null, items, null);
    }

    private void showPollVoteSheet(JSONObject poll) {
        JSONArray opts = poll.optJSONArray("options");
        if (opts == null || opts.length() == 0) return;
        final String pid = poll.optString("id", "");
        List<WatchlivoSheets.SheetItem> items = new ArrayList<>();
        for (int j = 0; j < opts.length(); j++) {
            final int optIdx = j;
            JSONObject o = opts.optJSONObject(j);
            int vc = (o != null && o.optJSONArray("votes") != null) ? o.optJSONArray("votes").length() : 0;
            items.add(new WatchlivoSheets.SheetItem(
                R.drawable.ic_wl_check,
                o != null ? o.optString("text", "") : "",
                vc + " oy",
                Color.parseColor("#00F5D4"),
                () -> netPool.execute(() -> {
                    try {
                        sendRoomSyncAction(new JSONObject().put("type", "poll_vote").put("pollId", pid).put("optionIndex", optIdx));
                        postToUi(makeObj("type", "toast", "text", "Oyun kaydedildi"));
                    } catch (Exception ignored) {}
                })
            ));
        }
        WatchlivoSheets.showActionSheet(this, poll.optString("question", "Anket"), "Seçeneğe dokunarak oy ver", items, null);
    }

    private void showCreatePollDialog() {
        WatchlivoSheets.showCreatePollSheet(this, (q, o1, o2) -> {
            if (q.isEmpty() || o1.isEmpty() || o2.isEmpty()) {
                postToUi(makeObj("type", "toast", "text", "Soru ve en az 2 seçenek girin"));
                return;
            }
            netPool.execute(() -> {
                try {
                    JSONArray opts = new JSONArray().put(o1).put(o2);
                    sendRoomSyncAction(new JSONObject().put("type", "poll_create").put("question", q).put("options", opts));
                    postToUi(makeObj("type", "toast", "text", "Anket başlatıldı"));
                } catch (Exception ignored) {}
            });
        });
    }

    private void showParticipantsDialog() {
        JSONObject snap = lastRoomSnapshot != null ? lastRoomSnapshot : new JSONObject();
        JSONArray parts = snap.optJSONArray("participants");
        if (parts == null || parts.length() == 0) {
            postToUi(makeObj("type", "toast", "text", "Katılımcı bilgisi henüz alınamadı"));
            return;
        }
        List<WatchlivoSheets.SheetItem> items = new ArrayList<>();
        for (int i = 0; i < parts.length(); i++) {
            final JSONObject p = parts.optJSONObject(i);
            if (p == null) continue;
            final String tid = p.optString("id", "");
            boolean isH = p.optBoolean("isHost", false) || tid.equals(roomHostId);
            boolean isCo = p.optBoolean("isCoHost", false);
            boolean isSp = p.optBoolean("isStageSpeaker", false);
            int iconRes = isH ? R.drawable.ic_wl_crown : (isCo ? R.drawable.ic_wl_users : (isSp ? R.drawable.ic_wl_mic_stage : R.drawable.ic_wl_users));
            int accent = isH ? Color.parseColor("#FBBF24") : (isCo ? Color.parseColor("#00F5D4") : Color.WHITE);
            String name = p.optString("name", "İzleyici") + (tid.equals(roomClientId) ? " (Sen)" : "");
            String tag = isH ? "Kurucu" : (isCo ? "Yetkili" : (p.optBoolean("handRaised", false) ? "Söz İstiyor" : (p.optBoolean("cam", false) ? "Kamera Açık" : "")));
            items.add(new WatchlivoSheets.SheetItem(iconRes, name, tag, accent, () -> {
                if (roomIsHost && !tid.isEmpty() && !tid.equals(roomClientId)) {
                    showParticipantModerationDialog(p);
                }
            }));
        }
        WatchlivoSheets.showActionSheet(
            this, "Odadaki Kişiler",
            roomIsHost ? "Yetki veya moderasyon için kişiye dokunun" : (items.size() + " katılımcı"),
            items, null
        );
    }

    private void showParticipantModerationDialog(JSONObject target) {
        final String tid = target.optString("id", "");
        final String tname = target.optString("name", "Katılımcı");
        final boolean isCo = target.optBoolean("isCoHost", false);
        final boolean isSp = target.optBoolean("isStageSpeaker", false);

        List<WatchlivoSheets.SheetItem> items = new ArrayList<>();
        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_crown,
            isCo ? "Oynatma Yetkisini Al" : "Oynatma Yetkisi Ver",
            "Ortak Lider",
            Color.parseColor("#00F5D4"),
            () -> netPool.execute(() -> {
                try { sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "toggle_cohost").put("targetId", tid)); } catch (Exception ignored) {}
            })
        ));
        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_mic_stage,
            isSp ? "Sahneden İndir" : "Sahneye Al",
            "Konuşmacı",
            Color.WHITE,
            () -> netPool.execute(() -> {
                try { sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "toggle_stage_speaker").put("targetId", tid)); } catch (Exception ignored) {}
            })
        ));
        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_crown, "Liderliği Devret", "", Color.parseColor("#FBBF24"),
            () -> netPool.execute(() -> {
                try { sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "transfer_host").put("targetId", tid)); } catch (Exception ignored) {}
            })
        ));
        items.add(new WatchlivoSheets.SheetItem(
            R.drawable.ic_wl_close_room, "Odadan Çıkar", "", Color.parseColor("#F43F5E"),
            () -> netPool.execute(() -> {
                try { sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "kick").put("targetId", tid)); } catch (Exception ignored) {}
            })
        ));
        WatchlivoSheets.showActionSheet(this, tname, "Katılımcı Yönetimi", items, null);
    }

    private void showRoomPasswordDialog() {
        WatchlivoSheets.showDarkInputDialog(
            this, "Oda Şifresi", "Yeni şifre (kaldırmak için boş bırak)", true, "Kaydet",
            pw -> netPool.execute(() -> {
                try {
                    sendRoomSyncAction(new JSONObject().put("type", "host_action").put("action", "set_privacy").put("password", pw));
                    postToUi(makeObj("type", "toast", "text", pw.isEmpty() ? "Oda şifresi kaldırıldı" : "Oda şifresi güncellendi"));
                } catch (Exception ignored) {}
            })
        );
    }

    private String ensureEdgeToken(boolean force) {
        if (!force && !wlEdgeToken.isEmpty() && System.currentTimeMillis() - wlTokenFetchedMs < 1500000) return wlEdgeToken;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(WATCHLIVO_ORIGIN + "/").openConnection();
            c.setConnectTimeout(8000); c.setReadTimeout(8000);
            try (InputStream is = c.getInputStream()) {
                String html = readAll(is);
                Matcher m = Pattern.compile("name=\"wl-edge-token\"\\s+content=\"([^\"]+)\"").matcher(html);
                if (m.find()) { wlEdgeToken = m.group(1); wlTokenFetchedMs = System.currentTimeMillis(); }
            }
        } catch (Exception e) {
            Log.w("Watchlivo", "ensureEdgeToken failed: " + e.getMessage());
        } finally {
            if (c != null) c.disconnect();
        }
        return wlEdgeToken;
    }

    private JSONObject callWatchlivoApi(String method, String path, String jsonBody) {
        try {
            if (!path.startsWith("/")) path = "/" + path;
            for (int attempt = 0; attempt < 2; attempt++) {
                String tok = ensureEdgeToken(attempt == 1);
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(WATCHLIVO_ORIGIN + path).openConnection();
                    activeConnections.add(c);
                    c.setRequestMethod(method.toUpperCase(Locale.ROOT));
                    c.setConnectTimeout(10000); c.setReadTimeout(12000);
                    c.setRequestProperty("Origin", WATCHLIVO_ORIGIN);
                    c.setRequestProperty("Referer", WATCHLIVO_ORIGIN + "/");
                    c.setRequestProperty("X-Watchlivo-Transport", "http-poll");
                    if (!tok.isEmpty()) c.setRequestProperty("X-Watchlivo-Token", tok);
                    if (!wlAuthToken.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + wlAuthToken);
                    if (jsonBody != null && ("POST".equalsIgnoreCase(method) || "PUT".equalsIgnoreCase(method))) {
                        c.setDoOutput(true);
                        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        try (OutputStream os = c.getOutputStream()) { os.write(jsonBody.getBytes(StandardCharsets.UTF_8)); }
                    }
                    int code = c.getResponseCode();
                    String raw = "{}";
                    try (InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream()) {
                        if (is != null) raw = readAll(is);
                    }
                    if (code == 403 && attempt == 0) continue;
                    Object parsed;
                    try { parsed = new JSONObject(raw); } catch (Exception e) { parsed = makeObj("raw", raw); }
                    return makeObj("ok", code >= 200 && code < 300, "status", code, "data", parsed);
                } finally {
                    if (c != null) {
                        activeConnections.remove(c);
                        c.disconnect();
                    }
                }
            }
            return makeObj("ok", false, "status", 403, "error", "Oturum anahtarı yenilenemedi");
        } catch (Exception e) {
            return makeObj("ok", false, "status", 0, "error", e.getMessage());
        }
    }

    private String ensureTenorKey() {
        if (!tenorApiKey.isEmpty() && System.currentTimeMillis() - tenorKeyFetchedMs < 1800000) return tenorApiKey;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("https://tenor.com/").openConnection();
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/134.0.0.0 Mobile Safari/537.36");
            c.setConnectTimeout(6000); c.setReadTimeout(6000);
            try (InputStream is = c.getInputStream()) {
                String html = readAll(is);
                Matcher m = Pattern.compile("<script id=\"data\"[^>]*>([^<]+)</script>").matcher(html);
                if (m.find()) {
                    byte[] decoded = android.util.Base64.decode(m.group(1).trim(), android.util.Base64.DEFAULT);
                    JSONObject obj = new JSONObject(new String(decoded, StandardCharsets.UTF_8));
                    String k = obj.optString("API_KEY", "");
                    if (!k.isEmpty()) { tenorApiKey = k; tenorKeyFetchedMs = System.currentTimeMillis(); }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.disconnect();
        }
        return tenorApiKey;
    }

    private JSONArray searchGifs(String q, String mode) {
        JSONArray out = new JSONArray();
        Set<String> seen = new HashSet<>();
        boolean isImg = "img".equals(mode);
        try {
            JSONObject apiRes = callWatchlivoApi("GET", "/api/rave/gifs?q=" + urlEnc(q != null ? q : "") + "&mode=" + urlEnc(isImg ? "img" : "gif"), null);
            JSONObject d = apiRes != null ? apiRes.optJSONObject("data") : null;
            JSONArray items = d != null ? (d.optJSONArray("gifs") != null ? d.optJSONArray("gifs") : d.optJSONArray("items")) : null;
            if (items != null) {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    String u = it != null ? it.optString("url", "") : "";
                    String th = it != null ? it.optString("thumb", u) : u;
                    if (u.startsWith("https://") && seen.add(u)) {
                        out.put(makeObj("url", u, "thumb", th.startsWith("https://") ? th : u, "title", it.optString("title", "GIF"), "isImg", isImg));
                    }
                }
            }
        } catch (Exception e) {
            Log.w("Watchlivo", "Watchlivo GIF proxy failed: " + e.getMessage());
        }
        if (out.length() > 0) return out;
        HttpURLConnection c = null;
        try {
            String key = ensureTenorKey();
            if (!key.isEmpty()) {
                String u = q.isEmpty()
                    ? "https://g.tenor.com/v1/trending?key=" + urlEnc(key) + "&limit=18&locale=tr_TR&media_filter=minimal"
                    : "https://g.tenor.com/v1/search?q=" + urlEnc(q) + "&key=" + urlEnc(key) + "&limit=18&locale=tr_TR&media_filter=minimal";
                c = (HttpURLConnection) new URL(u).openConnection();
                c.setConnectTimeout(6000); c.setReadTimeout(6000);
                try (InputStream is = c.getInputStream()) {
                    JSONObject root = new JSONObject(readAll(is));
                    JSONArray res = root.optJSONArray("results");
                    if (res != null) {
                        for (int i = 0; i < res.length(); i++) {
                            JSONObject it = res.optJSONObject(i);
                            JSONArray m = it != null ? it.optJSONArray("media") : null;
                            if (m != null && m.length() > 0) {
                                JSONObject m0 = m.optJSONObject(0);
                                JSONObject tg = m0 != null ? m0.optJSONObject("tinygif") : null;
                                String gu = tg != null ? tg.optString("url", "") : "";
                                String pv = tg != null ? tg.optString("preview", "") : "";
                                String chosen = (isImg && pv.startsWith("https://")) ? pv : gu;
                                String thumb = isImg ? (pv.startsWith("https://") ? pv : chosen) : chosen;
                                if (chosen.startsWith("https://") && seen.add(chosen)) {
                                    out.put(makeObj("url", chosen, "thumb", thumb, "title", it.optString("content_description", "GIF"), "isImg", isImg));
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.disconnect();
        }
        if (out.length() == 0) {
            HttpURLConnection c2 = null;
            try {
                String wu = q.isEmpty() ? "https://tenor.com/tr" : ("https://tenor.com/tr/search/" + urlEnc(q) + "-gifs");
                c2 = (HttpURLConnection) new URL(wu).openConnection();
                c2.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/134.0.0.0 Mobile Safari/537.36");
                c2.setConnectTimeout(6000); c2.setReadTimeout(6000);
                try (InputStream is = c2.getInputStream()) {
                    String html = readAll(is);
                    Matcher m = Pattern.compile("https://media\\.tenor\\.com/[A-Za-z0-9_-]+/[^\"'\\s<>\\\\]+\\.gif").matcher(html);
                    while (m.find() && out.length() < 18) {
                        String u = m.group();
                        if (seen.add(u)) out.put(makeObj("url", u, "thumb", u, "title", q.isEmpty() ? "Trend GIF" : q, "isImg", isImg));
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (c2 != null) c2.disconnect();
            }
        }
        return out;
    }

    private JSONObject buildAccountsStatus() {
        JSONObject accs = new JSONObject();
        CookieManager cm = CookieManager.getInstance();
        for (Map.Entry<String, String[]> en : PLATFORM_HOME_LOGIN.entrySet()) {
            String pid = en.getKey();
            String[] spec = en.getValue();
            boolean connected = false;
            int cnt = 0;
            if (!spec[2].isEmpty()) {
                String ck = cm.getCookie("https://" + spec[2] + "/");
                if (ck != null && !ck.isEmpty()) {
                    String[] parts = ck.split(";");
                    Set<String> names = new HashSet<>();
                    for (String p : parts) {
                        String tr = p.trim();
                        int eq = tr.indexOf('=');
                        if (eq > 0) {
                            String nm = tr.substring(0, eq).trim();
                            String val = tr.substring(eq + 1).trim();
                            if (!nm.isEmpty() && !val.isEmpty()) names.add(nm);
                        }
                    }
                    cnt = names.size();
                    for (String k : spec[3].split(",")) {
                        if (!k.isEmpty() && names.contains(k.trim())) { connected = true; break; }
                    }
                }
            }
            try { accs.put(pid, makeObj("provider", pid, "connected", connected, "cookieCount", cnt)); } catch (Exception ignored) {}
        }
        return makeObj("ok", true, "version", APP_VERSION, "accounts", accs);
    }

    private static boolean isSafeExternalHttpUrl(String raw) {
        if (raw == null || raw.isEmpty()) return false;
        try {
            Uri u = Uri.parse(raw);
            String scheme = u.getScheme();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return false;
            String host = u.getHost();
            if (host == null || host.isEmpty()) return false;
            String hl = host.toLowerCase(Locale.ROOT);
            if ("localhost".equals(hl) || hl.endsWith(".local") || hl.endsWith(".localhost") || hl.endsWith(".internal")) return false;
            // Numeric IP check without blocking UI thread on DNS
            if (hl.matches("^[0-9.:\\[\\]a-f]+$")) {
                InetAddress addr = InetAddress.getByName(hl);
                if (addr.isAnyLocalAddress() || addr.isLoopbackAddress() || addr.isLinkLocalAddress() || addr.isSiteLocalAddress() || addr.isMulticastAddress()) return false;
                if (addr instanceof Inet4Address) {
                    byte[] b = addr.getAddress();
                    int b0 = b[0] & 0xFF, b1 = b[1] & 0xFF;
                    if (b0 == 0 || b0 == 10 || b0 == 127 || (b0 == 100 && b1 >= 64 && b1 <= 127) || (b0 == 169 && b1 == 254) || (b0 == 172 && b1 >= 16 && b1 <= 31) || (b0 == 192 && b1 == 168)) return false;
                } else if (addr instanceof Inet6Address) {
                    byte[] b = addr.getAddress();
                    int b0 = b[0] & 0xFF;
                    if ((b0 & 0xFE) == 0xFC) return false; // fc00::/7 ULA
                    // NAT64 64:ff9b::/96
                    if (b[0] == 0x00 && b[1] == 0x64 && b[2] == (byte) 0xff && b[3] == (byte) 0x9b) return false;
                }
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean shouldUseDesktopMode(String provider, String url) {
        String p = provider != null ? provider.toLowerCase(Locale.ROOT) : "";
        if ("netflix".equals(p) || "disney".equals(p) || "prime".equals(p) || "max".equals(p) || "hbo".equals(p)
            || "crunchyroll".equals(p) || "pluto".equals(p) || "tubi".equals(p) || "vimeo".equals(p) || "vk".equals(p) || "rutube".equals(p)) {
            return true;
        }
        String u = url != null ? url.toLowerCase(Locale.ROOT) : "";
        return u.contains("netflix.com") || u.contains("disneyplus.com") || u.contains("primevideo.com")
            || u.contains("play.max.com") || u.contains("hbomax.com") || u.contains("crunchyroll.com");
    }

    private void clearNetflixCookiesAndSession() {
        try {
            CookieManager cm = CookieManager.getInstance();
            Set<String> cookieNames = new HashSet<>(Arrays.asList(
                "NetflixId", "SecureNetflixId", "memclid", "flwssn", "nfvdid",
                "profilesNewSession", "gsid", "clSharedContext", "OptanonConsent"
            ));
            for (String origin : new String[]{"https://www.netflix.com/", "https://netflix.com/"}) {
                String raw = cm.getCookie(origin);
                if (raw != null && !raw.isEmpty()) {
                    for (String part : raw.split(";")) {
                        String trimmed = part.trim();
                        int eq = trimmed.indexOf('=');
                        String nm = eq > 0 ? trimmed.substring(0, eq).trim() : trimmed;
                        if (!nm.isEmpty()) cookieNames.add(nm);
                    }
                }
            }
            for (String nm : cookieNames) {
                for (String origin : new String[]{"https://netflix.com/", "https://www.netflix.com/"}) {
                    cm.setCookie(origin, nm + "=; Max-Age=0; path=/");
                    cm.setCookie(origin, nm + "=; Domain=.netflix.com; Max-Age=0; path=/");
                }
            }
            cm.flush();
        } catch (Throwable ignored) {}
        try {
            WebStorage.getInstance().deleteOrigin("https://www.netflix.com");
            WebStorage.getInstance().deleteOrigin("https://netflix.com");
        } catch (Throwable ignored) {}
        try {
            if (platformWebView != null) platformWebView.clearCache(true);
        } catch (Throwable ignored) {}
        nfSessionEmail = "";
        if (nativeNetflixPlayer != null) nativeNetflixPlayer.clearPersistedSessionAsync();
        android.util.Log.i("WatchlivoMSL", "Cleared Netflix cookies, WebStorage, and persisted MSL session for clean Edge login");
    }

    private static String normalizeWatchlivoUrl(String raw) {
        return WatchlivoCatalogResolver.normalizeWatchlivoUrl(raw);
    }

    private static boolean isWatchlivoCatalogUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String u = normalizeWatchlivoUrl(url).toLowerCase(Locale.ROOT);
        return u.startsWith("https://watchlivo.online/api/rave/stream-proxy")
            || u.startsWith("https://watchlivo.online/api/rave/stream-manifest")
            || u.startsWith("https://watchlivo.online/api/rave/stream_manifest")
            || u.startsWith("https://watchlivo.online/api/rave/stream_chunk")
            || u.startsWith("https://watchlivo.online/api/rave/stream")
            || u.startsWith("https://watchlivo.online/api/stream")
            || u.startsWith("https://watchlivo.online/api/proxy")
            || u.startsWith("https://watchlivo.online/api/rave/proxy")
            || u.startsWith("https://watchlivo.online/api/rave/hls-proxy")
            || u.startsWith("https://watchlivo.online/api/rave/resolve-catalog")
            || u.startsWith("https://watchlivo.online/api/rave/resolve-stream");
    }

    private void captureStageSnapshot(final String reqId) {
        mainHandler.post(() -> {
            if (destroyed || platformHostFrame == null || platformHostFrame.getWidth() <= 0 || platformHostFrame.getHeight() <= 0) {
                if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Sahne hazır değil")));
                return;
            }
            final int w = platformHostFrame.getWidth();
            final int h = platformHostFrame.getHeight();
            final Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            final Runnable encodeAndReply = () -> netPool.execute(() -> {
                try {
                    int tw = bmp.getWidth();
                    int th = bmp.getHeight();
                    Bitmap scaled = bmp;
                    if (Math.max(tw, th) > 560) {
                        double sc = 560.0 / Math.max(tw, th);
                        scaled = Bitmap.createScaledBitmap(bmp, Math.max(1, (int) Math.round(tw * sc)), Math.max(1, (int) Math.round(th * sc)), true);
                    }
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] bytes = new byte[0];
                    for (int q : new int[]{74, 58, 45}) {
                        baos.reset();
                        scaled.compress(Bitmap.CompressFormat.JPEG, q, baos);
                        bytes = baos.toByteArray();
                        if (bytes.length <= 102400) break;
                    }
                    if (scaled != bmp) scaled.recycle();
                    bmp.recycle();
                    if (bytes.length == 0 || bytes.length > 145000) {
                        if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Görüntü çok büyük")));
                        return;
                    }
                    String dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", true, "snapshot", dataUrl)));
                } catch (Throwable t) {
                    try { bmp.recycle(); } catch (Throwable ignored) {}
                    if (!reqId.isEmpty()) postToChat(makeObj("type", "rpc_reply", "reqId", reqId, "data", makeObj("ok", false, "error", "Sahne yakalanamadı")));
                }
            });
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && getWindow() != null) {
                int[] loc = new int[2];
                platformHostFrame.getLocationInWindow(loc);
                android.graphics.Rect rect = new android.graphics.Rect(loc[0], loc[1], loc[0] + w, loc[1] + h);
                try {
                    PixelCopy.request(getWindow(), rect, bmp, copyResult -> {
                        if (copyResult == PixelCopy.SUCCESS) {
                            encodeAndReply.run();
                        } else {
                            try {
                                Canvas c = new Canvas(bmp);
                                platformHostFrame.draw(c);
                            } catch (Throwable ignored) {}
                            encodeAndReply.run();
                        }
                    }, mainHandler);
                    return;
                } catch (Throwable ignored) {}
            }
            try {
                Canvas c = new Canvas(bmp);
                platformHostFrame.draw(c);
            } catch (Throwable ignored) {}
            encodeAndReply.run();
        });
    }

    private static boolean isCatalogWatchUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        if (extractNetflixWatchId(url) > 0) return true;
        String u = url.toLowerCase(Locale.ROOT);
        return u.matches("^https?://(?:www\\.)?disneyplus\\.com/(?:[a-z-]+/)?(?:video|play)/.*")
            || u.matches("^https?://(?:www\\.)?primevideo\\.com/(?:.*/)?watch(?:[/?#].*)?$")
            || u.matches("^https?://(?:www\\.)?amazon\\.[^/]+/(?:gp/video/)?watch(?:[/?#].*)?$")
            || u.matches("^https?://(?:play\\.)?(?:hbo)?max\\.com/video/watch/.*")
            || u.matches("^https?://(?:www\\.)?crunchyroll\\.com/(?:[a-z-]+/)?watch/.*");
    }

    private void loadPlatformUrl(String rawUrl, String provider) {
        loadPlatformUrl(rawUrl, provider, false);
    }

    private static boolean isOfficialPlatformUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String p = detectProviderFromUrl(url, "");
        return "netflix".equals(p) || "disney".equals(p) || "prime".equals(p) || "max".equals(p)
            || "crunchyroll".equals(p) || "youtube".equals(p) || "twitch".equals(p)
            || "drive".equals(p) || "gphotos".equals(p) || "pluto".equals(p)
            || "tubi".equals(p) || "soundcloud".equals(p) || "vimeo".equals(p)
            || "vk".equals(p) || "rutube".equals(p) || "x".equals(p);
    }

    private static String getPlatformDisplayName(String prov) {
        if ("netflix".equalsIgnoreCase(prov)) return "Netflix";
        if ("disney".equalsIgnoreCase(prov)) return "Disney+";
        if ("prime".equalsIgnoreCase(prov)) return "Prime Video";
        if ("max".equalsIgnoreCase(prov) || "hbo".equalsIgnoreCase(prov)) return "Max";
        if ("crunchyroll".equalsIgnoreCase(prov)) return "Crunchyroll";
        if ("drive".equalsIgnoreCase(prov)) return "Google Drive";
        if ("gphotos".equalsIgnoreCase(prov)) return "Google Photos";
        return "Platform";
    }

    private void loadPlatformUrl(String rawUrl, String provider, boolean fromRoomSync) {
        if (destroyed || platformWebView == null || rawUrl == null) return;
        String url = normalizeWatchlivoUrl(rawUrl);
        if (isWatchlivoCatalogUrl(url) && nativeNetflixPlayer != null) {
            lastSyncedRoomMediaUrl = url;
            String prov = (provider != null && !provider.isEmpty()) ? provider : "watchlivo";
            nativeNetflixPlayer.loadDirectCatalogStream(url, roomTitle, prov, lastSyncedPoster, "", null);
            return;
        }
        long nfId = extractNetflixWatchId(url);
        if (nfId > 0 && System.currentTimeMillis() > skipNativeNetflixUntilMs) {
            if (fromRoomSync) lastSyncedRoomMediaUrl = url;
            launchNativeNetflixOfficial(nfId, url, roomTitle, lastSyncedPoster, fromRoomSync);
            return;
        }
        String detectedProv = detectProviderFromUrl(url, provider);
        if (fromRoomSync && isWatchUrl(url)
            && ("disney".equals(detectedProv) || "prime".equals(detectedProv) || "max".equals(detectedProv)
                || "crunchyroll".equals(detectedProv) || "drive".equals(detectedProv))
            && !hasPlatformAuthCookies(detectedProv)) {
            pendingRoomWatchUrl = url;
            pendingRoomWatchProvider = detectedProv;
            postToUi(makeObj("type", "toast", "text", "Bu içerik için kendi " + getPlatformDisplayName(detectedProv) + " hesabınla giriş yap — giriş sonrası otomatik senkronize olacak."));
        }
        if (nativeNetflixPlayer != null && nativeNetflixPlayer.isActive()) {
            nativeNetflixPlayer.stopAndHide();
        }
        if (url.startsWith("http") && !url.startsWith(UI_ORIGIN) && !isCatalogWatchUrl(url) && !isWatchUrl(url)) {
            lastPlatformBrowseUrl = url;
        }
        boolean isNetflixTarget = "netflix".equalsIgnoreCase(provider) || url.toLowerCase(Locale.ROOT).contains("netflix.com");
        boolean desktop = shouldUseDesktopMode(provider, url);
        WebSettings ws = platformWebView.getSettings();
        String desiredUa = isNetflixTarget ? DESKTOP_EDGE_UA : (desktop ? desktopChromeUa : (!mobileChromeUa.isEmpty() ? mobileChromeUa : ws.getUserAgentString()));
        if (desiredUa != null && !desiredUa.equals(ws.getUserAgentString())) {
            ws.setUserAgentString(desiredUa);
        }
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
                UserAgentMetadata targetMeta = isNetflixTarget ? desktopEdgeUaMetadata : (desktop ? desktopUaMetadata : defaultUaMetadata);
                if (targetMeta != null) {
                    WebSettingsCompat.setUserAgentMetadata(ws, targetMeta);
                }
            }
        } catch (Throwable ignored) {}
        if (isNetflixTarget) {
            try {
                CookieManager cm = CookieManager.getInstance();
                cm.setCookie(".netflix.com", "forceWebsite=true; path=/");
                cm.setCookie(".netflix.com", "hasSeenCookieDisclosure=true; path=/");
                cm.flush();
            } catch (Throwable ignored) {}
            Map<String, String> nfHeaders = new HashMap<>();
            nfHeaders.put("Sec-Ch-Ua", "\"Chromium\";v=\"134\", \"Not:A-Brand\";v=\"24\", \"Microsoft Edge\";v=\"134\"");
            nfHeaders.put("Sec-Ch-Ua-Mobile", "?0");
            nfHeaders.put("Sec-Ch-Ua-Platform", "\"Windows\"");
            platformWebView.loadUrl(url, nfHeaders);
            return;
        }
        platformWebView.loadUrl(url);
    }

    private static boolean hostMatches(String host, String suffix) {
        return host.equals(suffix) || host.endsWith("." + suffix);
    }

    private static String detectProviderFromUrl(String url, String fallback) {
        try {
            Uri u = Uri.parse(url);
            String h = u.getHost();
            if (h == null) return fallback;
            h = h.toLowerCase(Locale.ROOT);
            if (hostMatches(h, "netflix.com")) return "netflix";
            if (hostMatches(h, "disneyplus.com")) return "disney";
            if (hostMatches(h, "primevideo.com") || hostMatches(h, "amazon.com") || hostMatches(h, "amazon.com.tr")) return "prime";
            if (hostMatches(h, "max.com") || hostMatches(h, "hbomax.com")) return "max";
            if (hostMatches(h, "crunchyroll.com")) return "crunchyroll";
            if (hostMatches(h, "youtube.com") || hostMatches(h, "youtu.be")) return "youtube";
            if (hostMatches(h, "twitch.tv")) return "twitch";
            if (hostMatches(h, "drive.google.com")) return "drive";
            if (hostMatches(h, "photos.google.com")) return "gphotos";
            if (hostMatches(h, "pluto.tv")) return "pluto";
            if (hostMatches(h, "tubitv.com")) return "tubi";
            if (hostMatches(h, "soundcloud.com")) return "soundcloud";
            if (hostMatches(h, "vimeo.com")) return "vimeo";
            if (hostMatches(h, "vk.com") || hostMatches(h, "vkvideo.ru")) return "vk";
            if (hostMatches(h, "rutube.ru")) return "rutube";
            if (hostMatches(h, "x.com") || hostMatches(h, "twitter.com")) return "x";
        } catch (Exception ignored) {}
        return fallback;
    }

    private static boolean rx(String u, String pat) {
        return java.util.regex.Pattern.compile(pat).matcher(u).find();
    }

    private static boolean isWatchUrl(String url) {
        if (url == null) return false;
        String u = url.toLowerCase(Locale.ROOT);
        if (!u.startsWith("http")) return false;
        return rx(u, "netflix\\.com/watch/")
            || rx(u, "disneyplus\\.com/([a-z-]+/)?(play|video)/")
            || rx(u, "(primevideo\\.com|amazon\\.[^/]+/gp/video)/(.*/)?(watch|detail/)")
            || rx(u, "play\\.(hbo)?max\\.com/(video/watch|player)/")
            || rx(u, "crunchyroll\\.com/([a-z-]+/)?watch/")
            || rx(u, "(youtube\\.com/(watch\\?([^#]*&)?v=|shorts/|live/)|youtu\\.be/[a-z0-9_-]{6,})")
            || rx(u, "drive\\.google\\.com/(u/\\d+/)?(file/d/|open\\?id=)")
            || rx(u, "photos\\.google\\.com/(u/\\d+/)?photo/")
            || rx(u, "tubitv\\.com/(movies|tv-shows|live)/")
            || rx(u, "pluto\\.tv/([a-z-]+/)?(live-tv/[^/]+|on-demand/(movies|series)/[^/]+)")
            || rx(u, "(vimeo\\.com/(channels/[^/]+/|showcase/\\d+/video/)?\\d+|player\\.vimeo\\.com/video/\\d+)")
            || rx(u, "rutube\\.ru/video/")
            || rx(u, "(vk\\.com|vkvideo\\.ru)/(video-?\\d+_\\d+|video\\?z=video-?\\d+_\\d+)")
            || rx(u, "(x\\.com|twitter\\.com)/([^/]+/status/\\d+|i/broadcasts/)")
            || rx(u, "soundcloud\\.com/[^/?#]+/[^/?#]+")
            || rx(u, "kick\\.com/[^/?#]+")
            || rx(u, "(twitch\\.tv/videos/\\d+|clips\\.twitch\\.tv/|twitch\\.tv/[a-z0-9_]+/clip/)")
            || (rx(u, "twitch\\.tv/[a-z0-9_]+/?(\\?.*)?$") && !rx(u, "/(directory|login|signup|settings|downloads|turbo|prime|search|subscriptions|inventory)\\b"))
            || isWatchlivoCatalogUrl(u);
    }

    private WebView createStickerAwareChatWebView() {
        return new WebView(this) {
            @Override
            public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
                InputConnection ic = super.onCreateInputConnection(outAttrs);
                if (ic == null) return null;
                EditorInfoCompat.setContentMimeTypes(outAttrs, new String[]{"image/png", "image/webp", "image/gif", "image/jpeg"});
                return InputConnectionCompat.createWrapper(ic, outAttrs, (inputContentInfo, flags, opts) -> {
                    if (Build.VERSION.SDK_INT >= 25 && (flags & InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0) {
                        try { inputContentInfo.requestPermission(); } catch (Exception e) { return false; }
                    }
                    final Uri contentUri = inputContentInfo.getContentUri();
                    final String mimeHint = inputContentInfo.getDescription().getMimeTypeCount() > 0
                        ? inputContentInfo.getDescription().getMimeType(0) : "image/png";
                    netPool.execute(() -> {
                        try {
                            String dataUrl = readAndCompressStickerUri(contentUri, mimeHint);
                            if (dataUrl != null && !dataUrl.isEmpty()) {
                                mainHandler.post(() -> {
                                    if (!destroyed && chatWebView != null) {
                                        chatWebView.evaluateJavascript("window.__wlReceiveNativeSticker && window.__wlReceiveNativeSticker(" + JSONObject.quote(dataUrl) + ")", null);
                                    }
                                });
                            }
                        } catch (Exception ignored) {
                        } finally {
                            try { inputContentInfo.releasePermission(); } catch (Exception ignored2) {}
                        }
                    });
                    return true;
                });
            }
        };
    }

    private String readAndCompressStickerUri(Uri uri, String mimeHint) throws Exception {
        if (uri == null) return null;
        byte[] rawBytes;
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            if (is == null) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n, total = 0;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > 8 * 1024 * 1024) return null;
                baos.write(buf, 0, n);
            }
            rawBytes = baos.toByteArray();
        }
        String mime = mimeHint != null ? mimeHint.toLowerCase(Locale.ROOT) : "image/png";
        if (mime.contains("gif") && rawBytes.length <= 200 * 1024) {
            return "data:image/gif;base64," + Base64.encodeToString(rawBytes, Base64.NO_WRAP);
        }
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.length, opts);
        int sample = 1;
        while ((opts.outWidth / sample) > 720 || (opts.outHeight / sample) > 720) sample *= 2;
        BitmapFactory.Options decOpts = new BitmapFactory.Options();
        decOpts.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.length, decOpts);
        if (bmp == null) return null;
        try {
            boolean keepAlpha = mime.contains("webp") || mime.contains("png");
            Bitmap.CompressFormat fmt = keepAlpha
                ? (Build.VERSION.SDK_INT >= 30 ? Bitmap.CompressFormat.WEBP_LOSSY : Bitmap.CompressFormat.WEBP)
                : Bitmap.CompressFormat.JPEG;
            String outMime = keepAlpha ? "image/webp" : "image/jpeg";
            int[] maxDims = keepAlpha ? new int[]{360, 280, 220, 180} : new int[]{560, 440, 340, 280};
            int[] quals = keepAlpha ? new int[]{82, 72, 60, 48} : new int[]{74, 58, 44, 32};
            for (int i = 0; i < maxDims.length; i++) {
                double sc = Math.min(1.0, (double) maxDims[i] / Math.max(1, Math.max(bmp.getWidth(), bmp.getHeight())));
                int tw = Math.max(1, (int) Math.round(bmp.getWidth() * sc));
                int th = Math.max(1, (int) Math.round(bmp.getHeight() * sc));
                Bitmap scaled = (tw == bmp.getWidth() && th == bmp.getHeight()) ? bmp : Bitmap.createScaledBitmap(bmp, tw, th, true);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                scaled.compress(fmt, quals[i], out);
                if (scaled != bmp) scaled.recycle();
                byte[] encoded = out.toByteArray();
                String b64 = "data:" + outMime + ";base64," + Base64.encodeToString(encoded, Base64.NO_WRAP);
                if (b64.length() <= 160000 || i == maxDims.length - 1) return b64;
            }
            return null;
        } finally {
            bmp.recycle();
        }
    }

    private static String guessMime(String path) {
        String p = path != null ? path.toLowerCase(Locale.ROOT) : "";
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".mp4")) return "video/mp4";
        if (p.endsWith(".webm")) return "video/webm";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private static String urlEnc(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    private static String readAll(InputStream is) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String readLimited(InputStream is, int maxBytes) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n, total = 0;
        while ((n = is.read(buf)) > 0) {
            total += n;
            if (total > maxBytes) throw new IllegalStateException("Dosya boyutu limiti aşıldı");
            baos.write(buf, 0, n);
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static JSONObject makeObj(Object... kv) {
        JSONObject o = new JSONObject();
        for (int i = 0; i + 1 < kv.length; i += 2) {
            try { o.put(String.valueOf(kv[i]), kv[i + 1]); } catch (Exception ignored) {}
        }
        return o;
    }
}
