package online.watchlivo.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Looper;
import android.util.LruCache;
import android.widget.ImageView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class ApiClient {
    public static final String BASE_URL = "https://watchlivo.online";
    public static final String UA = "Mozilla/5.0 (Linux; Android 14; WatchlivoNative/2.0.8) AppleWebKit/537.36 Chrome/128.0.0.0 Mobile Safari/537.36";

    private static final Object TOKEN_LOCK = new Object();
    private static volatile String sClientToken = "";
    private static volatile long sClientTokenExpMs = 0L;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ExecutorService NET_POOL = Executors.newFixedThreadPool(6);
    private static final ExecutorService IMG_POOL = Executors.newFixedThreadPool(4);
    private static final class BitmapCache extends LruCache<String, Bitmap> {
        BitmapCache(int maxSize) {
            super(maxSize);
        }

        @Override
        protected int sizeOf(String key, Bitmap value) {
            return value.getByteCount();
        }
    }

    private static final LruCache<String, Bitmap> MEM_CACHE = new BitmapCache(24 * 1024 * 1024);

    public interface JsonCallback {
        void onSuccess(JSONObject data);
        void onError(String message);
    }

    public static String absUrl(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.isEmpty()) return "";
        if (s.startsWith("http://") || s.startsWith("https://")) return s;
        if (s.startsWith("//")) return "https:" + s;
        if (s.startsWith("/")) return BASE_URL + s;
        return BASE_URL + "/" + s;
    }

    public static String enc(String v) {
        try {
            return URLEncoder.encode(v != null ? v : "", "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private static boolean isWatchlivoOrigin(String fullUrl) {
        if (fullUrl == null) return false;
        return fullUrl.startsWith(BASE_URL + "/") || fullUrl.equals(BASE_URL);
    }

    private static boolean needsClientToken(String fullUrl) {
        if (!isWatchlivoOrigin(fullUrl)) return false;
        return fullUrl.contains("/api/rave/resolve-")
                || fullUrl.contains("/api/rave/catalog")
                || fullUrl.contains("/api/rave/supersearch")
                || fullUrl.contains("/api/rave/seasons")
                || fullUrl.contains("/api/rave/series-");
    }

    private static String fetchSessionTokenSync() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(BASE_URL + "/api/rave/session-token").openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Origin", BASE_URL);
            c.setRequestProperty("Referer", BASE_URL + "/");
            if (c.getResponseCode() == 200) {
                String txt = readStream(c.getInputStream());
                JSONObject obj = new JSONObject(txt.isEmpty() ? "{}" : txt);
                String tok = obj.optString("token", "").trim();
                long ttlSec = Math.max(600L, obj.optLong("ttl", 7200L));
                if (!tok.isEmpty()) {
                    sClientToken = tok;
                    sClientTokenExpMs = System.currentTimeMillis() + Math.max(300L, ttlSec - 300L) * 1000L;
                    return tok;
                }
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    private static String getSessionTokenSync(boolean forceRefresh) {
        long now = System.currentTimeMillis();
        if (!forceRefresh && !sClientToken.isEmpty() && now < sClientTokenExpMs) {
            return sClientToken;
        }
        synchronized (TOKEN_LOCK) {
            now = System.currentTimeMillis();
            if (!forceRefresh && !sClientToken.isEmpty() && now < sClientTokenExpMs) {
                return sClientToken;
            }
            if (forceRefresh) {
                sClientToken = "";
                sClientTokenExpMs = 0L;
            }
            return fetchSessionTokenSync();
        }
    }

    public static void getJson(final String pathOrUrl, final JsonCallback cb) {
        NET_POOL.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String full = absUrl(pathOrUrl);
                    boolean needTok = needsClientToken(full);
                    int code = 0;
                    String txt = "{}";
                    for (int attempt = 0; attempt < 2; attempt++) {
                        HttpURLConnection c = (HttpURLConnection) new URL(full).openConnection();
                        c.setConnectTimeout(10000);
                        c.setReadTimeout(20000);
                        c.setRequestProperty("User-Agent", UA);
                        c.setRequestProperty("Accept", "application/json");
                        if (isWatchlivoOrigin(full)) {
                            c.setRequestProperty("Origin", BASE_URL);
                            c.setRequestProperty("Referer", BASE_URL + "/");
                        }
                        if (needTok) {
                            String tok = getSessionTokenSync(attempt > 0);
                            if (!tok.isEmpty()) {
                                c.setRequestProperty("X-Watchlivo-Token", tok);
                            }
                        }
                        code = c.getResponseCode();
                        InputStream s = (code >= 200 && code < 300) ? c.getInputStream() : c.getErrorStream();
                        txt = s != null ? readStream(s) : "{}";
                        if (code == 403 && needTok && attempt == 0) {
                            continue;
                        }
                        break;
                    }
                    final JSONObject obj = new JSONObject(txt.isEmpty() ? "{}" : txt);
                    if (code >= 200 && code < 300) {
                        MAIN.post(new Runnable() {
                            @Override
                            public void run() {
                                cb.onSuccess(obj);
                            }
                        });
                    } else {
                        final String err = obj.optString("error", "HTTP " + code);
                        MAIN.post(new Runnable() {
                            @Override
                            public void run() {
                                cb.onError(err);
                            }
                        });
                    }
                } catch (final Exception e) {
                    MAIN.post(new Runnable() {
                        @Override
                        public void run() {
                            cb.onError(e.getMessage() != null ? e.getMessage() : "Bağlantı hatası");
                        }
                    });
                }
            }
        });
    }

    public static void postJson(final String pathOrUrl, final JSONObject payload, final JsonCallback cb) {
        NET_POOL.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String full = absUrl(pathOrUrl);
                    boolean needTok = needsClientToken(full);
                    byte[] bodyBytes = (payload != null ? payload.toString() : "{}").getBytes("UTF-8");
                    int code = 0;
                    String txt = "{}";
                    for (int attempt = 0; attempt < 2; attempt++) {
                        HttpURLConnection c = (HttpURLConnection) new URL(full).openConnection();
                        c.setRequestMethod("POST");
                        c.setDoOutput(true);
                        c.setConnectTimeout(10000);
                        c.setReadTimeout(20000);
                        c.setRequestProperty("User-Agent", UA);
                        c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                        c.setRequestProperty("Accept", "application/json");
                        if (isWatchlivoOrigin(full)) {
                            c.setRequestProperty("Origin", BASE_URL);
                            c.setRequestProperty("Referer", BASE_URL + "/");
                        }
                        if (needTok) {
                            String tok = getSessionTokenSync(attempt > 0);
                            if (!tok.isEmpty()) {
                                c.setRequestProperty("X-Watchlivo-Token", tok);
                            }
                        }
                        try (OutputStream os = c.getOutputStream()) {
                            os.write(bodyBytes);
                        }
                        code = c.getResponseCode();
                        InputStream s = (code >= 200 && code < 300) ? c.getInputStream() : c.getErrorStream();
                        txt = s != null ? readStream(s) : "{}";
                        if (code == 403 && needTok && attempt == 0) {
                            continue;
                        }
                        break;
                    }
                    final JSONObject obj = new JSONObject(txt.isEmpty() ? "{}" : txt);
                    if (cb != null) {
                        if (code >= 200 && code < 300) {
                            MAIN.post(new Runnable() {
                                @Override
                                public void run() {
                                    cb.onSuccess(obj);
                                }
                            });
                        } else {
                            final String err = obj.optString("error", "HTTP " + code);
                            MAIN.post(new Runnable() {
                                @Override
                                public void run() {
                                    cb.onError(err);
                                }
                            });
                        }
                    }
                } catch (final Exception e) {
                    if (cb != null) {
                        MAIN.post(new Runnable() {
                            @Override
                            public void run() {
                                cb.onError(e.getMessage() != null ? e.getMessage() : "Bağlantı hatası");
                            }
                        });
                    }
                }
            }
        });
    }

    public static void loadPoster(final Context ctx, final String rawUrl, final ImageView target) {
        if (target == null) return;
        final String full = normalizePosterUrl(rawUrl);
        target.setTag(full);
        target.setImageBitmap(null);
        if (full.isEmpty()) return;

        Bitmap cached = MEM_CACHE.get(full);
        if (cached != null && !cached.isRecycled()) {
            target.setImageBitmap(cached);
            return;
        }

        IMG_POOL.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    File cacheDir = new File(ctx.getCacheDir(), "posters");
                    if (!cacheDir.exists()) cacheDir.mkdirs();
                    File diskFile = new File(cacheDir, shaKey(full) + ".img");
                    Bitmap bmp = null;
                    if (diskFile.exists() && diskFile.length() > 256) {
                        bmp = BitmapFactory.decodeFile(diskFile.getAbsolutePath());
                    }
                    if (bmp == null) {
                        HttpURLConnection c = (HttpURLConnection) new URL(full).openConnection();
                        c.setConnectTimeout(7000);
                        c.setReadTimeout(10000);
                        c.setRequestProperty("User-Agent", UA);
                        if (c.getResponseCode() == 200) {
                            byte[] raw = readBytes(c.getInputStream());
                            if (raw.length > 256) {
                                bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length);
                                if (bmp != null) {
                                    try (FileOutputStream fos = new FileOutputStream(diskFile)) {
                                        fos.write(raw);
                                    } catch (Exception ignored) {
                                    }
                                }
                            }
                        }
                    }
                    if (bmp != null) {
                        MEM_CACHE.put(full, bmp);
                        final Bitmap finalBmp = bmp;
                        MAIN.post(new Runnable() {
                            @Override
                            public void run() {
                                if (full.equals(target.getTag())) {
                                    target.setImageBitmap(finalBmp);
                                }
                            }
                        });
                    }
                } catch (Exception ignored) {
                }
            }
        });
    }

    private static String normalizePosterUrl(String raw) {
        if (raw == null) return "";
        String u = raw.trim();
        if (u.isEmpty()) return "";
        if (u.startsWith("/")) return BASE_URL + u;
        if (u.startsWith("http://") || u.startsWith("https://")) {
            if (u.contains("image.tmdb.org") || u.contains("ytimg.com") || u.contains("watchlivo.online")) {
                return u;
            }
            return BASE_URL + "/api/rave/poster?u=" + enc(u);
        }
        return "";
    }

    private static String shaKey(String s) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(s.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder(24);
            for (int i = 0; i < 12; i++) {
                sb.append(String.format(Locale.US, "%02x", d[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(Math.abs(s.hashCode()));
        }
    }

    private static byte[] readBytes(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            bos.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    private static String readStream(InputStream in) throws Exception {
        return new String(readBytes(in), "UTF-8");
    }
}
