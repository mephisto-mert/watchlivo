package online.watchlivo.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.MediaDrm;
import android.os.Build;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.zip.GZIPInputStream;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Native Netflix MSL (Message Security Layer) client using Chrome Cadmium ASYMMETRIC_WRAPPED (RSA-2048 OAEP)
 * bound to the exact website ESN (NFCDCH-02-...) and WebView NetflixId/SecureNetflixId cookies.
 * Works with ZERO second login (no EMAIL_PASSWORD prompt) and feeds Widevine DASH manifests +
 * pbo_licenses exchanges directly into Android Media3 ExoPlayer + FrameworkMediaDrm.
 */
public class NetflixMslClient {
    private static final String TAG = "WatchlivoMSL";
    public static final UUID WIDEVINE_UUID = new UUID(0xEDEF8BA979D64ACEL, 0xA3C827DCD51D21EDL);

    private static final String CHROME_BASE_URL = "https://www.netflix.com/nq/msl_v1/cadmium/";
    private static final String CHROME_PLAYAPI_URL = "https://www.netflix.com/msl/playapi/cadmium/";
    private static final String ENDPOINT_MANIFEST_V2 = CHROME_PLAYAPI_URL + "licensedmanifest/1";
    private static final String ENDPOINT_MANIFEST_V1 = CHROME_BASE_URL + "pbo_manifests/%5E1.0.0/router";
    private static final String ENDPOINT_LICENSE = CHROME_BASE_URL + "pbo_licenses/%5E1.0.0/router";

    private static final String PREFS_NAME = "watchlivo_nf_msl_wv_v6";
    private static final String ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

    private final Context appContext;
    private final SecureRandom rng = new SecureRandom();

    private KeyPair rsaKeyPair;
    private byte[] encKeyBytes;
    private byte[] hmacKeyBytes;
    private JSONObject masterToken;
    private long masterExpirationSec = 0;
    private long masterSeqNum = 1;
    private long nonReplayableId = 0;

    private boolean useWidevineCrypto = false;
    private MediaDrm mslMediaDrm = null;
    private byte[] mslDrmSessionId = null;
    private MediaDrm.CryptoSession wvCryptoSession = null;
    private byte[] wvEncKeyId = null;
    private byte[] wvHmacKeyId = null;
    private String drmSystemId = "";
    private JSONArray serviceTokens = new JSONArray();

    private String esn = "";
    private String websiteEsn = "";
    private String desktopUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0";
    private String chromeVersion = "134.0.0";
    private String uiVersion = "shakti-v65aacd43";
    private String buildIdentifier = "v65aacd43";
    private String clientVersion = "6.0048.657.911";

    private String securityLevel = "L3";
    private String hdcpLevel = "";
    private boolean drmProbed = false;

    private String netflixIdCookie = "";
    private String secureNetflixIdCookie = "";
    private String fullCookieHeader = "";
    private String profileGuid = "";
    private JSONObject ownerUserIdToken = null;
    private JSONObject cachedUserIdToken = null;
    private long userIdTokenExpSec = 0;

    private String lastLicenseUrl = "";
    private String lastReleaseLicenseUrl = "";
    private String lastDrmSessionId = "";
    private String lastXid = "";
    private long currentMessageId = 0;

    public NetflixMslClient(Context ctx) {
        this.appContext = ctx != null ? ctx.getApplicationContext() : null;
    }

    public static class MslException extends Exception {
        public final String code;
        public MslException(String msg, String code) {
            super(msg);
            this.code = code != null ? code : "";
        }
    }

    public synchronized void setDesktopUserAgent(String ua) {
        if (ua != null && !ua.trim().isEmpty()) {
            this.desktopUa = ua.trim();
            int idx = this.desktopUa.indexOf("Chrome/");
            if (idx >= 0) {
                String tail = this.desktopUa.substring(idx + 7);
                int sp = tail.indexOf(' ');
                String ver = sp > 0 ? tail.substring(0, sp) : tail;
                if (!ver.isEmpty()) this.chromeVersion = ver;
            }
        }
    }

    public synchronized void setWebContext(String webEsn, String uiVer, String buildId, String clientVer, String browserVer) {
        if (webEsn != null && webEsn.trim().startsWith("NF")) {
            String clean = webEsn.trim();
            if (!clean.equals(this.websiteEsn)) {
                this.websiteEsn = clean;
                if (appContext != null) {
                    new WatchlivoSecurePrefs(appContext, PREFS_NAME).putString("web_esn", clean);
                }
                Log.i(TAG, "Captured Netflix website ESN: " + clean.substring(0, Math.min(22, clean.length())) + "...");
            }
        }
        if (uiVer != null && !uiVer.trim().isEmpty()) this.uiVersion = uiVer.trim();
        if (buildId != null && !buildId.trim().isEmpty()) this.buildIdentifier = buildId.trim();
        if (clientVer != null && !clientVer.trim().isEmpty()) this.clientVersion = clientVer.trim();
        if (browserVer != null && !browserVer.trim().isEmpty()) this.chromeVersion = browserVer.trim();
    }

    public synchronized void setSessionCookies(String rawCookieHeader) {
        this.fullCookieHeader = rawCookieHeader != null ? rawCookieHeader : "";
        this.netflixIdCookie = stripQuotes(extractCookie(this.fullCookieHeader, "NetflixId"));
        this.secureNetflixIdCookie = stripQuotes(extractCookie(this.fullCookieHeader, "SecureNetflixId"));
    }

    public synchronized void setProfileGuid(String guid) {
        String clean = guid != null ? guid.trim() : "";
        if (!clean.isEmpty() && !clean.equals(this.profileGuid)) {
            this.profileGuid = clean;
            Log.i(TAG, "Captured Netflix profileGuid len=" + clean.length());
        }
    }

    public synchronized void clearPersistedSession() {
        closeWidevineCryptoSession();
        ownerUserIdToken = null;
        cachedUserIdToken = null;
        userIdTokenExpSec = 0;
        masterToken = null;
        masterExpirationSec = 0;
        encKeyBytes = null;
        hmacKeyBytes = null;
        rsaKeyPair = null;
        serviceTokens = new JSONArray();
        currentMessageId = 0;
        nonReplayableId = 0;
        esn = "";
        if (appContext != null) {
            new WatchlivoSecurePrefs(appContext, PREFS_NAME).clearAll();
        }
    }

    private void closeWidevineCryptoSession() {
        useWidevineCrypto = false;
        wvCryptoSession = null;
        wvEncKeyId = null;
        wvHmacKeyId = null;
        if (mslMediaDrm != null) {
            try {
                if (mslDrmSessionId != null) {
                    mslMediaDrm.closeSession(mslDrmSessionId);
                }
            } catch (Throwable ignored) {}
            try {
                if (Build.VERSION.SDK_INT >= 28) mslMediaDrm.close();
                else mslMediaDrm.release();
            } catch (Throwable ignored) {}
        }
        mslMediaDrm = null;
        mslDrmSessionId = null;
    }

    public String getSecurityLevel() {
        probeDeviceDrmOnce();
        return securityLevel;
    }

    public String getDesktopUa() { return desktopUa; }
    public String getEsn() { return esn; }
    public String getLastXid() { return lastXid; }

    private void probeDeviceDrmOnce() {
        if (drmProbed) return;
        drmProbed = true;
        MediaDrm d = null;
        try {
            d = new MediaDrm(WIDEVINE_UUID);
            securityLevel = safeProp(d, "securityLevel", "L3");
            hdcpLevel = safeProp(d, "hdcpLevel", "");
            drmSystemId = safeProp(d, "systemId", "");
            Log.i(TAG, "Device Widevine probe: level=" + securityLevel + " sysId=" + drmSystemId + " hdcp=" + hdcpLevel);
        } catch (Throwable t) {
            securityLevel = "L3";
        } finally {
            if (d != null) {
                try {
                    if (Build.VERSION.SDK_INT >= 28) d.close();
                    else d.release();
                } catch (Throwable ignored) {}
            }
        }
    }

    private static String safeProp(MediaDrm d, String key, String def) {
        try {
            String v = d.getPropertyString(key);
            return (v != null && !v.isEmpty()) ? v : def;
        } catch (Throwable t) {
            return def;
        }
    }

    private static String extractCookie(String header, String name) {
        if (header == null || header.isEmpty()) return "";
        String found = "";
        for (String part : header.split(";")) {
            String t = part.trim();
            int eq = t.indexOf('=');
            if (eq > 0 && t.substring(0, eq).trim().equals(name)) {
                String val = t.substring(eq + 1).trim();
                if (!val.isEmpty()) {
                    found = val;
                }
            }
        }
        return found;
    }

    private static String stripQuotes(String s) {
        if (s == null) return "";
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            return s.substring(1, s.length() - 1);
        }
        return s;
    }

    private String randomEsn(String prefix) {
        StringBuilder sb = new StringBuilder(prefix != null ? prefix : "NFCDCH-02-");
        for (int i = 0; i < 30; i++) {
            sb.append(ALNUM.charAt(rng.nextInt(ALNUM.length())));
        }
        return sb.toString();
    }

    private String resolveTargetEsn(boolean forceFreshRandom) {
        return randomEsn("NFCDIE-03-");
    }

    private String buildAndroidEsn() throws MslException {
        probeDeviceDrmOnce();
        if (drmSystemId == null || drmSystemId.isEmpty()) {
            throw new MslException("Widevine systemId missing for NFANDROID1 ESN", "NO_SYSID");
        }
        String manufacturer = (Build.MANUFACTURER != null ? Build.MANUFACTURER : "GENERIC").toUpperCase(Locale.US);
        while (manufacturer.length() < 5) {
            manufacturer = manufacturer + " ";
        }
        manufacturer = manufacturer.substring(0, 5);
        String model = (Build.MODEL != null ? Build.MODEL : "ANDROID").toUpperCase(Locale.US);
        if (model.length() > 45) model = model.substring(0, 45);
        model = model.trim();
        String prod = (manufacturer + model).replaceAll("[^A-Za-z0-9=-]", "=");
        String secLev = "L1".equalsIgnoreCase(securityLevel) ? "" : "L3-";
        byte[] rnd = new byte[32];
        rng.nextBytes(rnd);
        StringBuilder hex = new StringBuilder(64);
        for (byte b : rnd) {
            hex.append(String.format(Locale.US, "%02X", b & 0xFF));
        }
        return "NFANDROID1-PRV-T-" + secLev + prod + "-" + drmSystemId + "-" + hex;
    }

    private void provisionMediaDrm(MediaDrm drm) throws Exception {
        MediaDrm.ProvisionRequest pr = drm.getProvisionRequest();
        String url = pr.getDefaultUrl() + "&signedRequest=" + URLEncoder.encode(new String(pr.getData(), StandardCharsets.UTF_8), "UTF-8");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(10000);
            c.setReadTimeout(12000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream os = c.getOutputStream()) { os.write(new byte[0]); }
            int code = c.getResponseCode();
            byte[] resp = readBytes(code >= 200 && code < 400 ? c.getInputStream() : c.getErrorStream());
            if (code < 200 || code >= 300) {
                throw new MslException("Widevine provisioning HTTP " + code, "PROV_ERR");
            }
            drm.provideProvisionResponse(resp);
        } finally {
            c.disconnect();
        }
    }

    public synchronized void performWidevineKeyHandshake() throws Exception {
        closeWidevineCryptoSession();
        String androidEsn = buildAndroidEsn();
        this.esn = androidEsn;
        this.masterToken = null;
        this.masterExpirationSec = 0;
        this.masterSeqNum = 1;
        this.nonReplayableId = 0;
        this.encKeyBytes = null;
        this.hmacKeyBytes = null;
        this.serviceTokens = new JSONArray();
        this.cachedUserIdToken = null;
        this.userIdTokenExpSec = 0;

        MediaDrm drm = new MediaDrm(WIDEVINE_UUID);
        byte[] sessionId;
        try {
            try {
                sessionId = drm.openSession();
            } catch (android.media.NotProvisionedException npe) {
                provisionMediaDrm(drm);
                sessionId = drm.openSession();
            }
            byte[] initBytes = new byte[]{10, 122, 0, 108, 56, 43};
            MediaDrm.KeyRequest keyReq = drm.getKeyRequest(sessionId, initBytes, "application/xml", MediaDrm.KEY_TYPE_OFFLINE, null);
            String keyReqB64 = Base64.encodeToString(keyReq.getData(), Base64.NO_WRAP);

            currentMessageId = nextMessageId();
            JSONObject keyReqObj = new JSONObject()
                .put("scheme", "WIDEVINE")
                .put("keydata", new JSONObject().put("keyrequest", keyReqB64));
            JSONObject headerData = new JSONObject()
                .put("renewable", true)
                .put("capabilities", new JSONObject()
                    .put("compressionalgos", new JSONArray())
                    .put("languages", new JSONArray().put("tr-TR")))
                .put("messageid", currentMessageId)
                .put("keyrequestdata", new JSONArray().put(keyReqObj));

            JSONObject outerHeader = new JSONObject()
                .put("entityauthdata", new JSONObject()
                    .put("scheme", "NONE")
                    .put("authdata", new JSONObject().put("identity", esn)))
                .put("headerdata", Base64.encodeToString(headerData.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
                .put("signature", "");
            JSONObject payloadInner = new JSONObject()
                .put("messageid", currentMessageId)
                .put("data", "")
                .put("sequencenumber", 1)
                .put("endofmsg", true);
            JSONObject outerPayload = new JSONObject()
                .put("payload", Base64.encodeToString(payloadInner.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
                .put("signature", "");

            String respStr = httpPostMsl(ENDPOINT_MANIFEST_V2, outerHeader.toString() + outerPayload.toString(), false);
            List<JSONObject> parts = splitJsonObjects(respStr);
            if (parts.isEmpty()) throw new MslException("Empty MSL Widevine handshake response", "EMPTY_WV_HS");
            JSONObject respHeader = parts.get(0);
            checkMslError(respHeader);

            String hdJsonStr = new String(Base64.decode(respHeader.getString("headerdata"), Base64.DEFAULT), StandardCharsets.UTF_8);
            JSONObject hd = new JSONObject(hdJsonStr);
            JSONObject krd = hd.getJSONObject("keyresponsedata");
            JSONObject newMt = krd.getJSONObject("mastertoken");
            JSONObject tokenData = new JSONObject(new String(Base64.decode(newMt.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8));
            JSONObject kd = krd.getJSONObject("keydata");
            byte[] cdmKeyResp = Base64.decode(kd.getString("cdmkeyresponse"), Base64.DEFAULT);
            drm.provideKeyResponse(sessionId, cdmKeyResp);

            MediaDrm.CryptoSession cs = drm.getCryptoSession(sessionId, "AES/CBC/NoPadding", "HmacSHA256");
            byte[] encId = Base64.decode(kd.getString("encryptionkeyid"), Base64.DEFAULT);
            byte[] hmacId = Base64.decode(kd.getString("hmackeyid"), Base64.DEFAULT);

            this.mslMediaDrm = drm;
            this.mslDrmSessionId = sessionId;
            this.wvCryptoSession = cs;
            this.wvEncKeyId = encId;
            this.wvHmacKeyId = hmacId;
            this.masterToken = newMt;
            this.masterExpirationSec = tokenData.optLong("expiration", 0);
            this.masterSeqNum = tokenData.optLong("sequencenumber", 1);
            this.useWidevineCrypto = true;
            Log.i(TAG, "MSL WIDEVINE CryptoSession handshake OK! esn=" + esn.substring(0, Math.min(28, esn.length())) + "... seq=" + masterSeqNum + " exp=" + masterExpirationSec);
        } catch (Exception e) {
            try { drm.close(); } catch (Throwable ignored) {}
            throw e;
        }
    }

    private void persistSession() {
        if (appContext == null || masterToken == null || encKeyBytes == null || hmacKeyBytes == null || rsaKeyPair == null) return;
        try {
            WatchlivoSecurePrefs sp = new WatchlivoSecurePrefs(appContext, PREFS_NAME);
            sp.putString("esn", esn);
            sp.putString("master_token", masterToken.toString());
            sp.putLong("master_exp", masterExpirationSec);
            sp.putLong("master_seq", masterSeqNum);
            sp.putString("enc_key", Base64.encodeToString(encKeyBytes, Base64.NO_WRAP));
            sp.putString("hmac_key", Base64.encodeToString(hmacKeyBytes, Base64.NO_WRAP));
            sp.putString("rsa_priv", Base64.encodeToString(rsaKeyPair.getPrivate().getEncoded(), Base64.NO_WRAP));
            sp.putString("rsa_pub", Base64.encodeToString(rsaKeyPair.getPublic().getEncoded(), Base64.NO_WRAP));
            if (cachedUserIdToken != null && userIdTokenExpSec > 0) {
                sp.putString("uid_token", cachedUserIdToken.toString());
                sp.putLong("uid_exp", userIdTokenExpSec);
            }
            if (serviceTokens != null && serviceTokens.length() > 0) {
                sp.putString("service_tokens", serviceTokens.toString());
            }
            if (currentMessageId > 0) {
                sp.putLong("msg_id", currentMessageId);
            }
            if (nonReplayableId > 0) {
                sp.putLong("non_replayable_id", nonReplayableId);
            }
        } catch (Throwable ignored) {}
    }

    private synchronized boolean tryRestoreSession() {
        if (appContext == null) return false;
        try {
            WatchlivoSecurePrefs sp = new WatchlivoSecurePrefs(appContext, PREFS_NAME);
            String savedEsn = sp.getString("esn", "");
            String savedMt = sp.getString("master_token", "");
            long savedExp = sp.getLong("master_exp", 0);
            long savedSeq = sp.getLong("master_seq", 1);
            String savedEk = sp.getString("enc_key", "");
            String savedHk = sp.getString("hmac_key", "");
            String savedPriv = sp.getString("rsa_priv", "");
            String savedPub = sp.getString("rsa_pub", "");
            long now = System.currentTimeMillis() / 1000L;
            if (savedEsn.isEmpty() || savedMt.isEmpty() || savedEk.isEmpty() || savedHk.isEmpty()
                || savedPriv.isEmpty() || savedPub.isEmpty() || savedExp <= now + 300) {
                return false;
            }
            KeyFactory kf = KeyFactory.getInstance("RSA");
            PrivateKey priv = kf.generatePrivate(new PKCS8EncodedKeySpec(Base64.decode(savedPriv, Base64.DEFAULT)));
            PublicKey pub = kf.generatePublic(new X509EncodedKeySpec(Base64.decode(savedPub, Base64.DEFAULT)));
            this.rsaKeyPair = new KeyPair(pub, priv);
            this.encKeyBytes = Base64.decode(savedEk, Base64.DEFAULT);
            this.hmacKeyBytes = Base64.decode(savedHk, Base64.DEFAULT);
            this.masterToken = new JSONObject(savedMt);
            this.masterExpirationSec = savedExp;
            this.masterSeqNum = savedSeq;
            this.esn = savedEsn;

            String savedUid = sp.getString("uid_token", "");
            long savedUidExp = sp.getLong("uid_exp", 0);
            if (!savedUid.isEmpty() && savedUidExp > now + 300) {
                this.cachedUserIdToken = new JSONObject(savedUid);
                this.userIdTokenExpSec = savedUidExp;
            }
            String savedSt = sp.getString("service_tokens", "");
            if (!savedSt.isEmpty()) {
                this.serviceTokens = new JSONArray(savedSt);
            }
            long savedMsgId = sp.getLong("msg_id", 0);
            if (savedMsgId > 0) {
                this.currentMessageId = savedMsgId;
            }
            this.nonReplayableId = sp.getLong("non_replayable_id", 0L);
            this.useWidevineCrypto = false;
            Log.i(TAG, "Restored RSA MSL session! esn=" + esn.substring(0, Math.min(20, esn.length())) + "... hasUid=" + (cachedUserIdToken != null));
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    public synchronized void performRsaKeyHandshake(boolean forceFreshRandomEsn) throws Exception {
        performRsaKeyHandshakeForEsn(resolveTargetEsn(forceFreshRandomEsn), false);
    }

    public synchronized void performRsaKeyHandshakeForEsn(String targetEsn, boolean attachBrowserHeaders) throws Exception {
        closeWidevineCryptoSession();
        this.esn = (targetEsn != null && targetEsn.startsWith("NF")) ? targetEsn : resolveTargetEsn(true);
        this.serviceTokens = new JSONArray();
        this.nonReplayableId = 0;
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
        kpg.initialize(2048, rng);
        this.rsaKeyPair = kpg.generateKeyPair();
        String pubB64 = Base64.encodeToString(rsaKeyPair.getPublic().getEncoded(), Base64.NO_WRAP);

        currentMessageId = nextMessageId();
        JSONObject keyReqObj = new JSONObject()
            .put("scheme", "ASYMMETRIC_WRAPPED")
            .put("keydata", new JSONObject()
                .put("publickey", pubB64)
                .put("mechanism", "JWK_RSA")
                .put("keypairid", "rsaKeypairId"));

        JSONObject headerData = new JSONObject()
            .put("sender", esn)
            .put("renewable", true)
            .put("capabilities", new JSONObject()
                .put("compressionalgos", new JSONArray().put(""))
                .put("languages", new JSONArray().put("tr-TR")))
            .put("messageid", currentMessageId)
            .put("keyrequestdata", new JSONArray().put(keyReqObj));

        JSONObject outerHeader = new JSONObject()
            .put("entityauthdata", new JSONObject()
                .put("scheme", "NONE")
                .put("authdata", new JSONObject().put("identity", esn)))
            .put("headerdata", Base64.encodeToString(headerData.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
            .put("signature", "");

        JSONObject payloadInner = new JSONObject()
            .put("messageid", currentMessageId)
            .put("data", "")
            .put("sequencenumber", 1)
            .put("endofmsg", true);
        JSONObject outerPayload = new JSONObject()
            .put("payload", Base64.encodeToString(payloadInner.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
            .put("signature", "");

        String respStr = httpPostMsl(ENDPOINT_MANIFEST_V1, outerHeader.toString() + outerPayload.toString(), attachBrowserHeaders);
        List<JSONObject> parts = splitJsonObjects(respStr);
        if (parts.isEmpty()) throw new MslException("Empty MSL RSA handshake response", "EMPTY_HS");
        JSONObject respHeader = parts.get(0);
        checkMslError(respHeader);

        String hdJsonStr = new String(Base64.decode(respHeader.getString("headerdata"), Base64.DEFAULT), StandardCharsets.UTF_8);
        JSONObject hd = new JSONObject(hdJsonStr);
        JSONObject krd = hd.getJSONObject("keyresponsedata");
        masterToken = krd.getJSONObject("mastertoken");
        JSONObject tokenData = new JSONObject(new String(Base64.decode(masterToken.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8));
        masterExpirationSec = tokenData.optLong("expiration", 0);
        masterSeqNum = tokenData.optLong("sequencenumber", 1);

        JSONObject kd = krd.getJSONObject("keydata");
        encKeyBytes = unwrapJwkKey(kd.getString("encryptionkey"));
        hmacKeyBytes = unwrapJwkKey(kd.getString("hmackey"));
        cachedUserIdToken = null;
        userIdTokenExpSec = 0;
        persistSession();
        Log.i(TAG, "MSL ASYMMETRIC_WRAPPED RSA handshake OK! esn=" + esn.substring(0, Math.min(20, esn.length())) + "... seq=" + masterSeqNum + " exp=" + masterExpirationSec + " browserHdrs=" + attachBrowserHeaders);
    }

    private byte[] unwrapJwkKey(String b64Wrapped) throws Exception {
        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-1AndMGF1Padding");
        rsa.init(Cipher.DECRYPT_MODE, rsaKeyPair.getPrivate());
        byte[] jwkBytes = rsa.doFinal(Base64.decode(b64Wrapped, Base64.DEFAULT));
        JSONObject jwk = new JSONObject(new String(jwkBytes, StandardCharsets.UTF_8));
        String k = jwk.getString("k");
        return Base64.decode(k, Base64.URL_SAFE | Base64.NO_WRAP);
    }

    private void ensureHandshake() throws Exception {
        long now = System.currentTimeMillis() / 1000L;
        if (useWidevineCrypto && mslMediaDrm != null && wvCryptoSession != null
            && masterToken != null && masterExpirationSec > now + 60) {
            return;
        }
        useWidevineCrypto = false;
        if (masterToken == null || encKeyBytes == null || hmacKeyBytes == null || masterExpirationSec <= now + 60) {
            if (tryRestoreSession()) return;
            performRsaKeyHandshake(false);
        }
    }

    public synchronized void prewarmHandshakeSafe() {
        try {
            if (masterToken == null || encKeyBytes == null || hmacKeyBytes == null) {
                ensureHandshake();
            }
        } catch (Throwable ignored) {}
    }

    private void ensureWebsiteEsnFromBrowse() {
        if (websiteEsn != null && websiteEsn.startsWith("NF")) return;
        if (appContext != null) {
            String saved = new WatchlivoSecurePrefs(appContext, PREFS_NAME).getString("web_esn", "");
            if (saved != null && saved.startsWith("NF")) {
                websiteEsn = saved;
                return;
            }
        }
        if (fullCookieHeader == null || fullCookieHeader.isEmpty()) return;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("https://www.netflix.com/browse").openConnection();
            c.setRequestMethod("GET");
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(8000);
            c.setReadTimeout(10000);
            c.setRequestProperty("User-Agent", desktopUa);
            c.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
            c.setRequestProperty("Accept-Language", "tr-TR,tr;q=0.9,en;q=0.8");
            c.setRequestProperty("Cookie", fullCookieHeader);
            int status = c.getResponseCode();
            if (status >= 200 && status < 400) {
                String html = new String(readBytes(c.getInputStream()), StandardCharsets.UTF_8);
                java.util.regex.Matcher em = java.util.regex.Pattern.compile("\"esn\"\\s*:\\s*\"(NF[A-Z0-9-]{12,80})\"").matcher(html);
                if (em.find()) {
                    setWebContext(em.group(1), null, null, null, null);
                }
                java.util.regex.Matcher bm = java.util.regex.Pattern.compile("\"BUILD_IDENTIFIER\"\\s*:\\s*\"([a-zA-Z0-9_-]{4,32})\"").matcher(html);
                if (bm.find()) {
                    this.buildIdentifier = bm.group(1);
                    this.uiVersion = "shakti-" + bm.group(1);
                }
                java.util.regex.Matcher cm = java.util.regex.Pattern.compile("cadmium-playercore-([0-9.]+)\\.js").matcher(html);
                if (cm.find()) {
                    this.clientVersion = cm.group(1);
                }
                Log.i(TAG, "Browse HTML probe: status=" + status + " finalUrl=" + c.getURL()
                    + " webEsn=" + (websiteEsn.isEmpty() ? "(none)" : websiteEsn.substring(0, Math.min(22, websiteEsn.length())) + "...")
                    + " buildId=" + buildIdentifier + " clientVer=" + clientVersion);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Browse HTML ESN probe failed: " + t.getMessage());
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private String listCookieNames(String header) {
        if (header == null || header.isEmpty()) return "[]";
        StringBuilder sb = new StringBuilder("[");
        boolean first = true;
        for (String part : header.split(";")) {
            int eq = part.indexOf('=');
            if (eq > 0) {
                if (!first) sb.append(",");
                sb.append(part.substring(0, eq).trim());
                first = false;
            }
        }
        return sb.append("]").toString();
    }

    public synchronized JSONObject fetchLicensedManifest(long viewableId) throws Exception {
        probeDeviceDrmOnce();
        ensureWebsiteEsnFromBrowse();
        String nfPrefix = netflixIdCookie.isEmpty() ? "" : netflixIdCookie.substring(0, Math.min(4, netflixIdCookie.length()));
        String webEsnPrefix = websiteEsn.isEmpty() ? "" : websiteEsn.substring(0, Math.min(14, websiteEsn.length()));
        Log.i(TAG, "fetchLicensedManifest movieId=" + viewableId
            + " cookies=" + listCookieNames(fullCookieHeader)
            + " hasNfId=" + (!netflixIdCookie.isEmpty())
            + " nfIdLen=" + netflixIdCookie.length()
            + " nfIdPrefix=" + nfPrefix
            + " nfIdHasPct=" + netflixIdCookie.contains("%")
            + " hasSecNfId=" + (!secureNetflixIdCookie.isEmpty())
            + " secNfIdLen=" + secureNetflixIdCookie.length()
            + " secNfIdHasPct=" + secureNetflixIdCookie.contains("%")
            + " hasProfileGuid=" + (!profileGuid.isEmpty())
            + " webEsnPrefix=" + webEsnPrefix);
        if ((netflixIdCookie.isEmpty() || secureNetflixIdCookie.isEmpty()) && cachedUserIdToken == null) {
            throw new MslException("Netflix oturumu bulunamadı — lütfen Netflix hesabınızla giriş yapın.", "NO_COOKIES");
        }

        JSONObject manifest = null;
        try {
            closeWidevineCryptoSession();
            long nowSec = System.currentTimeMillis() / 1000L;
            if (esn == null || !esn.startsWith("NFCDCH-02-") || masterToken == null || encKeyBytes == null || hmacKeyBytes == null || masterExpirationSec <= nowSec + 60) {
                if (!tryRestoreSession() || esn == null || !esn.startsWith("NFCDCH-02-")) {
                    performRsaKeyHandshakeForEsn(randomEsn("NFCDCH-02-"), false);
                }
            }
            try {
                requestOwnerAndProfileUserIdToken(false);
            } catch (MslException tokEx) {
                Log.w(TAG, "NFCDCH-02 optional token exchange skipped (" + tokEx.code + "), calling manifest directly with NETFLIXID...");
                this.cachedUserIdToken = null;
                this.ownerUserIdToken = null;
                this.userIdTokenExpSec = 0;
                this.serviceTokens = new JSONArray();
            }
            manifest = fetchManifestInternal(viewableId);
        } catch (MslException chEx) {
            if ("NO_COOKIES".equals(chEx.code)) throw chEx;
            boolean fallbackToEdge = "205032".equals(chEx.code) || "205064".equals(chEx.code) || "7".equals(chEx.code)
                || "205000".equals(chEx.code) || "103001".equals(chEx.code) || "1044".equals(chEx.code);
            if (!fallbackToEdge) throw chEx;
            Log.w(TAG, "NFCDCH-02 RSA flow failed (" + chEx.code + "), falling back to NFCDIE-03 RSA...");
            this.masterToken = null;
            this.encKeyBytes = null;
            this.hmacKeyBytes = null;
            this.cachedUserIdToken = null;
            this.ownerUserIdToken = null;
            this.userIdTokenExpSec = 0;
            this.serviceTokens = new JSONArray();
            try {
                performRsaKeyHandshakeForEsn(randomEsn("NFCDIE-03-"), false);
                try {
                    requestOwnerAndProfileUserIdToken(false);
                } catch (MslException tokEx) {
                    Log.w(TAG, "NFCDIE-03 optional token exchange skipped (" + tokEx.code + "), calling manifest directly with NETFLIXID...");
                    this.cachedUserIdToken = null;
                    this.ownerUserIdToken = null;
                    this.userIdTokenExpSec = 0;
                    this.serviceTokens = new JSONArray();
                }
                manifest = fetchManifestInternal(viewableId);
            } catch (MslException rsaEx) {
                boolean retryable = ("205064".equals(rsaEx.code) || "1044".equals(rsaEx.code) || "7".equals(rsaEx.code)
                    || "205000".equals(rsaEx.code) || "103001".equals(rsaEx.code));
                if (retryable && websiteEsn != null && websiteEsn.startsWith("NF") && !websiteEsn.equals(esn)) {
                    Log.w(TAG, "NFCDIE-03 failed (" + rsaEx.code + "), trying website ESN " + websiteEsn.substring(0, Math.min(18, websiteEsn.length())) + "...");
                    try {
                        performRsaKeyHandshakeForEsn(websiteEsn, false);
                        manifest = fetchManifestInternal(viewableId);
                    } catch (MslException chEx1) {
                        if ("205064".equals(chEx1.code) || "7".equals(chEx1.code)) {
                            performRsaKeyHandshakeForEsn(websiteEsn, true);
                            manifest = fetchManifestInternal(viewableId);
                        } else {
                            throw rsaEx;
                        }
                    }
                } else {
                    throw rsaEx;
                }
            }
        }

        JSONObject links = manifest.optJSONObject("links");
        if (links != null && links.optJSONObject("license") != null) {
            lastLicenseUrl = links.getJSONObject("license").optString("href", "");
        }
        boolean hasEmbeddedLic = false;
        String streamScheme = "unknown";
        JSONArray vts = manifest.optJSONArray("video_tracks");
        if (vts != null && vts.length() > 0) {
            JSONObject vt0 = vts.optJSONObject(0);
            if (vt0 != null) {
                hasEmbeddedLic = vt0.has("license");
                JSONArray sts = vt0.optJSONArray("streams");
                if (sts != null && sts.length() > 0) {
                    JSONArray urls = sts.optJSONObject(0) != null ? sts.optJSONObject(0).optJSONArray("urls") : null;
                    if (urls != null && urls.length() > 0 && urls.optJSONObject(0) != null) {
                        String u = urls.optJSONObject(0).optString("url", "");
                        if (u.startsWith("https://")) streamScheme = "https";
                        else if (u.startsWith("http://")) streamScheme = "http";
                    }
                }
            }
        }
        Log.i(TAG, "Manifest OK! mode=" + (useWidevineCrypto ? "WIDEVINE_CRYPTOSESSION" : "CHROME_RSA")
            + " movieId=" + manifest.optLong("movieId")
            + " dur=" + manifest.optLong("duration") + "ms"
            + " hasUid=" + (cachedUserIdToken != null)
            + " embeddedLic=" + hasEmbeddedLic
            + " streamScheme=" + streamScheme
            + " licUrl=" + lastLicenseUrl);
        return manifest;
    }

    private JSONObject fetchManifestInternal(long viewableId) throws Exception {
        lastXid = String.valueOf(System.currentTimeMillis() * 100000L + (rng.nextInt(90000) + 10000));
        JSONArray profiles = buildSupportedProfiles();

        JSONArray hdcpArr = new JSONArray();
        if (hdcpLevel != null && hdcpLevel.contains("2.2")) hdcpArr.put("2.2");
        else if (hdcpLevel != null && hdcpLevel.contains("1.4")) hdcpArr.put("1.4");

        String platformVer = (!useWidevineCrypto && esn != null && esn.startsWith("NFCDIE-")) ? "134.0.0" : chromeVersion;

        JSONObject params = new JSONObject()
            .put("type", "standard")
            .put("manifestVersion", "v2")
            .put("viewableId", viewableId)
            .put("profiles", profiles)
            .put("flavor", "PRE_FETCH")
            .put("drmType", "widevine")
            .put("drmVersion", 25)
            .put("usePsshBox", true)
            .put("isBranching", false)
            .put("useHttpsStreams", true)
            .put("supportsUnequalizedDownloadables", true)
            .put("imageSubtitleHeight", 1080)
            .put("uiVersion", uiVersion)
            .put("uiPlatform", "SHAKTI")
            .put("clientVersion", clientVersion)
            .put("platform", platformVer)
            .put("osVersion", "10.0")
            .put("osName", "windows")
            .put("supportsPreReleasePin", true)
            .put("supportsWatermark", true)
            .put("showAllSubDubTracks", false)
            .put("videoOutputInfo", new JSONArray().put(new JSONObject()
                .put("type", "DigitalVideoOutputDescriptor")
                .put("outputType", "unknown")
                .put("supportedHdcpVersions", hdcpArr)
                .put("isHdcpEngaged", hdcpArr.length() > 0)))
            .put("titleSpecificData", new JSONObject().put(String.valueOf(viewableId), new JSONObject().put("unletterboxed", true)))
            .put("preferAssistiveAudio", false)
            .put("isUIAutoPlay", false)
            .put("isNonMember", false)
            .put("desiredVmaf", "plus_lts")
            .put("desiredSegmentVmaf", "plus_lts")
            .put("requestSegmentVmaf", false)
            .put("supportsPartialHydration", false)
            .put("contentPlaygraph", new JSONArray().put("start"))
            .put("supportsAdBreakHydration", true)
            .put("liveMetadataFormat", "INDEXED_SEGMENT_TEMPLATE")
            .put("useBetterTextUrls", true)
            .put("profileGroups", new JSONArray().put(new JSONObject().put("name", "default").put("profiles", profiles)))
            .put("licenseType", "standard")
            .put("xid", lastXid);

        try {
            JSONObject v1Params = new JSONObject()
                .put("type", "standard")
                .put("manifestVersion", "v2")
                .put("viewableId", viewableId)
                .put("profiles", profiles)
                .put("flavor", "STANDARD")
                .put("drmType", "widevine")
                .put("drmVersion", 25)
                .put("usePsshBox", true)
                .put("isBranching", false)
                .put("useHttpsStreams", true)
                .put("supportsUnequalizedDownloadables", true)
                .put("imageSubtitleHeight", 720)
                .put("uiVersion", uiVersion)
                .put("uiPlatform", "SHAKTI")
                .put("clientVersion", clientVersion)
                .put("platform", platformVer)
                .put("osVersion", "10.0")
                .put("osName", "windows")
                .put("supportsPreReleasePin", true)
                .put("supportsWatermark", true)
                .put("showAllSubDubTracks", true)
                .put("videoOutputInfo", new JSONArray().put(new JSONObject()
                    .put("type", "DigitalVideoOutputDescriptor")
                    .put("outputType", "unknown")
                    .put("supportedHdcpVersions", hdcpArr)
                    .put("isHdcpEngaged", hdcpArr.length() > 0)))
                .put("titleSpecificData", new JSONObject().put(String.valueOf(viewableId), new JSONObject().put("unletterboxed", false)))
                .put("preferAssistiveAudio", false)
                .put("isUIAutoPlay", false)
                .put("isNonMember", false)
                .put("desiredVmaf", "plus_lts")
                .put("desiredSegmentVmaf", "plus_lts")
                .put("requestSegmentVmaf", false)
                .put("supportsPartialHydration", true)
                .put("contentPlaygraph", new JSONArray().put("start"))
                .put("supportsAdBreakHydration", true)
                .put("liveMetadataFormat", "INDEXED_SEGMENT_TEMPLATE")
                .put("useBetterTextUrls", true)
                .put("liveAdsCapability", "remove")
                .put("profileGroups", new JSONArray().put(new JSONObject().put("name", "default").put("profiles", profiles)))
                .put("licenseType", "standard")
                .put("xid", lastXid);
            return chunkedRequest(ENDPOINT_MANIFEST_V1 + createReqParams("manifest"), buildRequestData("manifest", v1Params, "", System.currentTimeMillis() * 10000L));
        } catch (MslException me) {
            if ("205007".equals(me.code) || "NO_COOKIES".equals(me.code)) {
                throw me;
            }
            Log.w(TAG, "pbo_manifests failed (" + me.code + ": " + me.getMessage() + "), trying licensedManifest v2...");
            return chunkedRequest(ENDPOINT_MANIFEST_V2 + createReqParams("prefetch/licensedManifest"), buildRequestData("licensedManifest", params, "", System.currentTimeMillis() * 100000L));
        }
    }

    public synchronized byte[] requestLicense(byte[] challengeBytes, String drmSessionId) throws Exception {
        ensureHandshake();
        if (lastLicenseUrl == null || lastLicenseUrl.isEmpty()) {
            throw new MslException("Missing license URL from manifest", "NO_LIC_URL");
        }
        String chB64 = Base64.encodeToString(challengeBytes, Base64.NO_WRAP);
        String sid;
        if (drmSessionId != null && !drmSessionId.isEmpty() && !drmSessionId.startsWith("exo-")) {
            sid = drmSessionId;
        } else {
            byte[] sidBytes = new byte[16];
            rng.nextBytes(sidBytes);
            sid = Base64.encodeToString(sidBytes, Base64.NO_WRAP);
        }
        lastDrmSessionId = sid;

        String platformVer = (!useWidevineCrypto && esn != null && esn.startsWith("NFCDIE-")) ? "134.0.0" : chromeVersion;
        JSONArray params = new JSONArray().put(new JSONObject()
            .put("drmSessionId", sid)
            .put("clientTime", System.currentTimeMillis() / 1000L)
            .put("challengeBase64", chB64)
            .put("xid", lastXid)
            .put("clientVersion", clientVersion)
            .put("platform", platformVer)
            .put("osVersion", "10.0")
            .put("osName", "windows"));

        JSONObject reqData = buildRequestData(lastLicenseUrl, params, "drmSessionId", System.currentTimeMillis() * 10L);
        Object resultObj;
        try {
            resultObj = chunkedRequestRaw(ENDPOINT_LICENSE + createReqParams("license"), reqData, false);
        } catch (MslException me) {
            if ("205064".equals(me.code) || "404".equals(me.code)) {
                Log.w(TAG, "license endpoint failed (" + me.code + "), retrying prefetch/license on same ESN...");
                resultObj = chunkedRequestRaw(ENDPOINT_LICENSE + createReqParams("prefetch/license"), reqData, false);
            } else {
                throw me;
            }
        }
        JSONObject licObj;
        if (resultObj instanceof JSONArray) {
            JSONArray arr = (JSONArray) resultObj;
            if (arr.length() == 0) throw new MslException("Empty license response array", "EMPTY_LIC");
            licObj = arr.getJSONObject(0);
        } else if (resultObj instanceof JSONObject) {
            licObj = (JSONObject) resultObj;
        } else {
            throw new MslException("Unexpected license response", "BAD_LIC");
        }
        if (licObj.has("error")) {
            JSONObject err = licObj.optJSONObject("error");
            String msg = err != null ? err.optString("errorDisplayMessage", err.toString()) : "License error";
            String code = err != null ? err.optString("bladeRunnerCode", "LIC_ERR") : "LIC_ERR";
            Log.e(TAG, "Netflix license rejected mode=" + (useWidevineCrypto ? "WIDEVINE_CRYPTOSESSION" : "CHROME_RSA")
                + " esn=" + (esn != null && esn.length() > 14 ? esn.substring(0, 14) : esn)
                + " code=" + code + " msg=" + msg);
            throw new MslException(msg, code);
        }
        JSONObject links = licObj.optJSONObject("links");
        if (links != null && links.optJSONObject("releaseLicense") != null) {
            lastReleaseLicenseUrl = links.getJSONObject("releaseLicense").optString("href", "");
        }
        String licB64 = licObj.getString("licenseResponseBase64");
        Log.i(TAG, "Widevine license acquired via " + (useWidevineCrypto ? "WIDEVINE_CRYPTOSESSION" : "CHROME_RSA") + "! b64Len=" + licB64.length());
        return Base64.decode(licB64, Base64.DEFAULT);
    }

    public synchronized void releaseLicenseSafe() {
        if (lastReleaseLicenseUrl == null || lastReleaseLicenseUrl.isEmpty() || masterToken == null) return;
        if (!useWidevineCrypto && encKeyBytes == null) return;
        try {
            JSONArray params = new JSONArray().put(new JSONObject()
                .put("url", lastReleaseLicenseUrl)
                .put("params", new JSONObject().put("drmSessionId", lastDrmSessionId).put("xid", lastXid))
                .put("echo", "drmSessionId"));
            chunkedRequestRaw(ENDPOINT_LICENSE + createReqParams("release/license"), buildRequestData("/bundle", params, "", System.currentTimeMillis() * 10L), false);
        } catch (Throwable ignored) {}
        lastReleaseLicenseUrl = "";
    }

    private JSONArray buildSupportedProfiles() {
        JSONArray a = new JSONArray();
        a.put("heaac-2-dash");
        a.put("heaac-2hq-dash");
        a.put("playready-h264mpl30-dash");
        a.put("playready-h264mpl31-dash");
        a.put("playready-h264mpl40-dash");
        a.put("playready-h264hpl22-dash");
        a.put("playready-h264hpl30-dash");
        a.put("playready-h264hpl31-dash");
        a.put("playready-h264hpl40-dash");
        a.put("vp9-profile0-L21-dash-cenc");
        a.put("vp9-profile0-L30-dash-cenc");
        a.put("vp9-profile0-L31-dash-cenc");
        a.put("vp9-profile0-L40-dash-cenc");
        a.put("webvtt-lssdh-ios8");
        a.put("simplesdh");
        a.put("BIF240");
        a.put("BIF320");
        return a;
    }

    private JSONObject buildRequestData(String url, Object params, String echo, long reqId) throws Exception {
        return new JSONObject()
            .put("version", 2)
            .put("url", url)
            .put("id", reqId)
            .put("languages", new JSONArray().put("tr-TR"))
            .put("params", params)
            .put("echo", echo != null ? echo : "");
    }

    private String createReqParams(String reqName) {
        try {
            if (useWidevineCrypto || (esn != null && esn.startsWith("NFCDCH-"))) {
                return "?reqAttempt=1"
                    + "&reqName=" + URLEncoder.encode(reqName, "UTF-8")
                    + "&clienttype=akira"
                    + "&uiversion=" + URLEncoder.encode(buildIdentifier, "UTF-8")
                    + "&browsername=chrome"
                    + "&browserversion=" + URLEncoder.encode(chromeVersion, "UTF-8")
                    + "&osname=windows"
                    + "&osversion=10.0";
            }
            return "?reqAttempt=1"
                + "&reqName=" + URLEncoder.encode(reqName, "UTF-8")
                + "&clienttype=akira"
                + "&uiversion=v65aacd43"
                + "&browsername=edgeoss"
                + "&browserversion=134.0.0"
                + "&osname=Windows"
                + "&osversion=10.0";
        } catch (Exception e) {
            return "?reqAttempt=1&reqName=" + reqName + "&clienttype=akira";
        }
    }

    private JSONObject chunkedRequest(String endpoint, JSONObject reqData) throws Exception {
        Object res = chunkedRequestRaw(endpoint, reqData, true);
        if (res instanceof JSONObject) return (JSONObject) res;
        throw new MslException("Unexpected MSL result type", "BAD_RESULT");
    }

    private Object chunkedRequestRaw(String endpoint, JSONObject reqData) throws Exception {
        return chunkedRequestRaw(endpoint, reqData, true);
    }

    private Object chunkedRequestRaw(String endpoint, JSONObject reqData, boolean allowEsnRotation) throws Exception {
        long nowSec = System.currentTimeMillis() / 1000L;
        boolean hasValidUidToken = cachedUserIdToken != null && userIdTokenExpSec > nowSec + 300;
        if (hasValidUidToken) {
            try {
                return executeChunkedRequestWithMode(endpoint, reqData, "USER_ID_TOKEN", false, false, true);
            } catch (MslException me) {
                Log.w(TAG, "Cached USER_ID_TOKEN rejected (" + me.code + "), clearing uid & serviceTokens and falling back to NETFLIXID...");
                cachedUserIdToken = null;
                ownerUserIdToken = null;
                userIdTokenExpSec = 0;
                serviceTokens = new JSONArray();
            }
        }

        // 1. Explicit RAW NetflixId / SecureNetflixId with nonreplayableid++
        MslException lastErr;
        try {
            return executeChunkedRequestWithMode(endpoint, reqData, "NETFLIXID_EXPLICIT", false, false, true);
        } catch (MslException me) {
            lastErr = me;
        }

        // 2. If 205064/7, retry NETFLIXID_EXPLICIT with nonreplayable=false (same ESN, renewable=false)
        if ("205064".equals(lastErr.code) || "7".equals(lastErr.code)) {
            try {
                Log.i(TAG, "NETFLIXID_EXPLICIT nr=true got " + lastErr.code + " -> retrying nr=false on same ESN...");
                return executeChunkedRequestWithMode(endpoint, reqData, "NETFLIXID_EXPLICIT", false, false, false);
            } catch (MslException meNoNr) {
                lastErr = meNoNr;
            }
        }

        // 3. If still 205064/7 and cookies are percent-encoded, try URL-decoded NETFLIXID_EXPLICIT on SAME ESN
        if (("205064".equals(lastErr.code) || "7".equals(lastErr.code))
            && (netflixIdCookie.contains("%") || secureNetflixIdCookie.contains("%"))) {
            try {
                Log.w(TAG, "Still " + lastErr.code + " -> trying URL-decoded NETFLIXID_EXPLICIT...");
                return executeChunkedRequestWithMode(endpoint, reqData, "NETFLIXID_EXPLICIT", true, false, true);
            } catch (MslException meDec) {
                lastErr = meDec;
            }
        }

        // 4. Try Cookie header mode with browser headers on SAME ESN (NO handshake!)
        if ("205064".equals(lastErr.code) || "7".equals(lastErr.code)) {
            try {
                Log.i(TAG, "Trying NETFLIXID_COOKIE_EMPTY with browser headers on same session/ESN...");
                return executeChunkedRequestWithMode(endpoint, reqData, "NETFLIXID_COOKIE_EMPTY", false, true, true);
            } catch (MslException meEmptySame) {
                lastErr = meEmptySame;
            }
        }

        // 5. ONLY if allowEsnRotation && !useWidevineCrypto: one fresh NFCDIE-03 RSA handshake & retry once
        if (allowEsnRotation && !useWidevineCrypto && ("205064".equals(lastErr.code) || "7".equals(lastErr.code))) {
            Log.w(TAG, "Still " + lastErr.code + " -> renewing fresh NFCDIE-03 RSA handshake & retrying RAW NETFLIXID once...");
            performRsaKeyHandshake(true);
            return executeChunkedRequestWithMode(endpoint, reqData, "NETFLIXID_EXPLICIT", false, false, true);
        }
        throw lastErr;
    }

    private void requestOwnerAndProfileUserIdToken(boolean urlDecodeCookies) throws Exception {
        requestOwnerAndProfileUserIdToken(urlDecodeCookies, false);
    }

    private void requestOwnerAndProfileUserIdToken(boolean urlDecodeCookies, boolean attachBrowserHeaders) throws Exception {
        ensureHandshake();
        long nowSec = System.currentTimeMillis() / 1000L;
        if (cachedUserIdToken != null && userIdTokenExpSec > nowSec + 300) {
            return;
        }
        String nfId = urlDecodeCookies ? safeUrlDecode(netflixIdCookie) : netflixIdCookie;
        String secNfId = urlDecodeCookies ? safeUrlDecode(secureNetflixIdCookie) : secureNetflixIdCookie;
        JSONObject ownerAuth = new JSONObject()
            .put("scheme", "NETFLIXID")
            .put("authdata", new JSONObject()
                .put("netflixid", nfId)
                .put("securenetflixid", secNfId));
        JSONObject extractedOwnerToken = sendTokenExchangeHeader(ownerAuth, attachBrowserHeaders);
        if (extractedOwnerToken == null) {
            throw new MslException("Owner useridtoken missing in MSL response", "NO_OWNER_UID");
        }
        this.ownerUserIdToken = extractedOwnerToken;
        Log.i(TAG, "Acquired owner useridtoken via NETFLIXID");

        JSONObject targetUserToken = extractedOwnerToken;
        if (!profileGuid.isEmpty()) {
            try {
                JSONObject switchAuth = new JSONObject()
                    .put("scheme", "SWITCH_PROFILE")
                    .put("authdata", new JSONObject()
                        .put("useridtoken", extractedOwnerToken)
                        .put("profileguid", profileGuid));
                JSONObject profileToken = sendTokenExchangeHeader(switchAuth, attachBrowserHeaders);
                if (profileToken != null) {
                    targetUserToken = profileToken;
                    Log.i(TAG, "Acquired profile useridtoken via SWITCH_PROFILE");
                }
            } catch (Exception swEx) {
                Log.w(TAG, "SWITCH_PROFILE failed, keeping owner useridtoken: " + swEx.getMessage());
            }
        }
        this.cachedUserIdToken = targetUserToken;
        try {
            String tdStr = new String(Base64.decode(targetUserToken.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8);
            this.userIdTokenExpSec = new JSONObject(tdStr).optLong("expiration", 0);
        } catch (Throwable ignored) {
            this.userIdTokenExpSec = (System.currentTimeMillis() / 1000L) + 3600L;
        }
        if (!useWidevineCrypto) persistSession();
    }

    private JSONObject sendTokenExchangeHeader(JSONObject userAuthData) throws Exception {
        return sendTokenExchangeHeader(userAuthData, false);
    }

    private JSONObject sendTokenExchangeHeader(JSONObject userAuthData, boolean attachBrowserHeaders) throws Exception {
        currentMessageId = (currentMessageId <= 0) ? nextMessageId() : (currentMessageId + 1);
        long msgId = currentMessageId;
        if (!useWidevineCrypto && rsaKeyPair == null) {
            KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
            kpg.initialize(2048, rng);
            this.rsaKeyPair = kpg.generateKeyPair();
        }
        JSONObject headerData = new JSONObject()
            .put("sender", esn)
            .put("renewable", !useWidevineCrypto)
            .put("capabilities", new JSONObject()
                .put("compressionalgos", new JSONArray().put(""))
                .put("languages", new JSONArray().put("tr-TR")))
            .put("messageid", msgId)
            .put("userauthdata", userAuthData);
        if (!useWidevineCrypto && rsaKeyPair != null) {
            String pubB64 = Base64.encodeToString(rsaKeyPair.getPublic().getEncoded(), Base64.NO_WRAP);
            headerData.put("keyrequestdata", new JSONArray().put(new JSONObject()
                .put("scheme", "ASYMMETRIC_WRAPPED")
                .put("keydata", new JSONObject()
                    .put("publickey", pubB64)
                    .put("mechanism", "JWK_RSA")
                    .put("keypairid", "rsaKeypairId"))));
        }

        Log.i(TAG, "sendTokenExchangeHeader scheme=" + userAuthData.optString("scheme")
            + " esn=" + (esn != null && esn.length() > 14 ? esn.substring(0, 14) : esn)
            + "... browserHdrs=" + attachBrowserHeaders + " wv=" + useWidevineCrypto);

        String headerEnv = encryptEnvelope(headerData.toString());
        JSONObject signedHeader = new JSONObject()
            .put("headerdata", Base64.encodeToString(headerEnv.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
            .put("mastertoken", masterToken)
            .put("signature", signMessage(headerEnv));

        JSONObject payloadInner = new JSONObject()
            .put("messageid", msgId)
            .put("sequencenumber", 1)
            .put("endofmsg", true)
            .put("data", "");
        String payloadEnv = encryptEnvelope(payloadInner.toString());
        JSONObject signedPayload = new JSONObject()
            .put("payload", Base64.encodeToString(payloadEnv.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
            .put("signature", signMessage(payloadEnv));

        String endpoint = ENDPOINT_MANIFEST_V1;
        String respStr = httpPostMsl(endpoint, signedHeader.toString() + signedPayload.toString(), attachBrowserHeaders);
        List<JSONObject> parts = splitJsonObjects(respStr);
        if (parts.isEmpty()) throw new MslException("Empty MSL token response", "EMPTY_TOK_RESP");
        JSONObject respHeader = parts.get(0);
        checkMslError(respHeader);
        JSONObject rhObj = decryptResponseHeader(respHeader);
        if (rhObj != null && rhObj.has("keyresponsedata") && !useWidevineCrypto) {
            JSONObject krd = rhObj.getJSONObject("keyresponsedata");
            if (krd.has("mastertoken")) {
                this.masterToken = krd.getJSONObject("mastertoken");
                JSONObject td = new JSONObject(new String(Base64.decode(this.masterToken.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8));
                this.masterExpirationSec = td.optLong("expiration", this.masterExpirationSec);
                this.masterSeqNum = td.optLong("sequencenumber", this.masterSeqNum);
            }
            if (krd.has("keydata")) {
                JSONObject kd = krd.getJSONObject("keydata");
                this.encKeyBytes = unwrapJwkKey(kd.getString("encryptionkey"));
                this.hmacKeyBytes = unwrapJwkKey(kd.getString("hmackey"));
            }
            this.nonReplayableId = 0;
        }
        applyResponseHeaderUpdates(respHeader, rhObj);
        return (rhObj != null && rhObj.has("useridtoken")) ? rhObj.getJSONObject("useridtoken") : null;
    }

    private JSONObject decryptResponseHeader(JSONObject respHeader) throws Exception {
        if (respHeader == null || !respHeader.has("headerdata")) return null;
        String rhEnvStr = new String(Base64.decode(respHeader.getString("headerdata"), Base64.DEFAULT), StandardCharsets.UTF_8);
        JSONObject rhEnv = new JSONObject(rhEnvStr);
        if (rhEnv.has("iv") && rhEnv.has("ciphertext")) {
            String rhPlain = decryptEnvelope(
                Base64.decode(rhEnv.getString("iv"), Base64.DEFAULT),
                Base64.decode(rhEnv.getString("ciphertext"), Base64.DEFAULT));
            return new JSONObject(rhPlain);
        }
        return rhEnv;
    }

    private void applyResponseHeaderUpdates(JSONObject respHeader, JSONObject rhObj) {
        boolean changed = false;
        try {
            JSONObject candidateMt = (rhObj != null && rhObj.has("mastertoken"))
                ? rhObj.optJSONObject("mastertoken")
                : (respHeader != null ? respHeader.optJSONObject("mastertoken") : null);
            if (candidateMt != null && candidateMt.has("tokendata")) {
                String tdStr = new String(Base64.decode(candidateMt.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8);
                JSONObject td = new JSONObject(tdStr);
                long newSeq = td.optLong("sequencenumber", masterSeqNum);
                long newExp = td.optLong("expiration", masterExpirationSec);
                if (newSeq > masterSeqNum || newExp > masterExpirationSec) {
                    this.masterToken = candidateMt;
                    this.masterSeqNum = newSeq;
                    this.masterExpirationSec = newExp;
                    changed = true;
                }
            }
        } catch (Throwable ignored) {}

        if (rhObj != null) {
            try {
                if (rhObj.has("useridtoken")) {
                    cachedUserIdToken = rhObj.getJSONObject("useridtoken");
                    String tdStr = new String(Base64.decode(cachedUserIdToken.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8);
                    userIdTokenExpSec = new JSONObject(tdStr).optLong("expiration", 0);
                    changed = true;
                    Log.i(TAG, "Cached MSL useridtoken! exp=" + userIdTokenExpSec);
                }
            } catch (Throwable ignored) {}

            try {
                JSONArray incomingSt = rhObj.optJSONArray("servicetokens");
                if (incomingSt != null && incomingSt.length() > 0) {
                    mergeServiceTokens(incomingSt);
                    changed = true;
                }
            } catch (Throwable ignored) {}
        }

        if (changed && !useWidevineCrypto) {
            persistSession();
        }
    }

    private void mergeServiceTokens(JSONArray incoming) {
        if (incoming == null || incoming.length() == 0) return;
        if (serviceTokens == null) serviceTokens = new JSONArray();
        for (int i = 0; i < incoming.length(); i++) {
            JSONObject st = incoming.optJSONObject(i);
            if (st == null || !st.has("tokendata")) continue;
            String newKey = serviceTokenKey(st);
            boolean replaced = false;
            for (int j = 0; j < serviceTokens.length(); j++) {
                JSONObject existing = serviceTokens.optJSONObject(j);
                if (existing != null && newKey.equals(serviceTokenKey(existing))) {
                    try {
                        serviceTokens.put(j, st);
                    } catch (Throwable ignored) {}
                    replaced = true;
                    break;
                }
            }
            if (!replaced) {
                serviceTokens.put(st);
            }
        }
    }

    private static String serviceTokenKey(JSONObject st) {
        try {
            String tdStr = new String(Base64.decode(st.getString("tokendata"), Base64.DEFAULT), StandardCharsets.UTF_8);
            JSONObject td = new JSONObject(tdStr);
            return td.optString("name", "") + "|" + td.optLong("mastertokenserialnumber", -1L) + "|" + td.optLong("useridtokenserialnumber", -1L);
        } catch (Throwable t) {
            return st.toString();
        }
    }

    private Object executeChunkedRequestWithMode(String endpoint, JSONObject reqData, String authMode, boolean urlDecodeCookies) throws Exception {
        return executeChunkedRequestWithMode(endpoint, reqData, authMode, urlDecodeCookies, false, true);
    }

    private Object executeChunkedRequestWithMode(String endpoint, JSONObject reqData, String authMode, boolean urlDecodeCookies, boolean attachBrowserHeaders) throws Exception {
        return executeChunkedRequestWithMode(endpoint, reqData, authMode, urlDecodeCookies, attachBrowserHeaders, true);
    }

    private Object executeChunkedRequestWithMode(String endpoint, JSONObject reqData, String authMode, boolean urlDecodeCookies, boolean attachBrowserHeaders, boolean useNonReplayable) throws Exception {
        currentMessageId = (currentMessageId <= 0) ? nextMessageId() : (currentMessageId + 1);

        JSONObject headerData = new JSONObject()
            .put("sender", esn)
            .put("renewable", false)
            .put("handshake", false)
            .put("capabilities", new JSONObject()
                .put("compressionalgos", new JSONArray().put(""))
                .put("languages", new JSONArray()))
            .put("timestamp", System.currentTimeMillis())
            .put("encoderformats", new JSONArray())
            .put("messageid", currentMessageId);
        if (useNonReplayable) {
            long nrId = ++nonReplayableId;
            headerData.put("nonreplayable", true);
            headerData.put("nonreplayableid", nrId);
        } else {
            headerData.put("nonreplayable", false);
        }
        if (serviceTokens != null && serviceTokens.length() > 0) {
            headerData.put("servicetokens", serviceTokens);
        }
        if (!useWidevineCrypto) {
            persistSession();
        }
        Log.i(TAG, "MSL POST mode=" + (useWidevineCrypto ? "WV" : "RSA")
            + " auth=" + authMode
            + " nr=" + useNonReplayable + (useNonReplayable ? ("#" + nonReplayableId) : "")
            + " esn=" + esn.substring(0, Math.min(20, esn.length())) + "..."
            + " url=" + endpoint.substring(0, Math.min(72, endpoint.length())));

        if ("USER_ID_TOKEN".equals(authMode) && cachedUserIdToken != null) {
            headerData.put("useridtoken", cachedUserIdToken);
        } else if ("NETFLIXID_COOKIE_EMPTY".equals(authMode)) {
            headerData.put("userauthdata", new JSONObject()
                .put("scheme", "NETFLIXID")
                .put("authdata", new JSONObject()));
        } else {
            String nfId = urlDecodeCookies ? safeUrlDecode(netflixIdCookie) : netflixIdCookie;
            String secNfId = urlDecodeCookies ? safeUrlDecode(secureNetflixIdCookie) : secureNetflixIdCookie;
            headerData.put("userauthdata", new JSONObject()
                .put("scheme", "NETFLIXID")
                .put("authdata", new JSONObject()
                    .put("netflixid", nfId)
                    .put("securenetflixid", secNfId)));
        }

        String headerEnv = encryptEnvelope(headerData.toString());
        JSONObject signedHeader = new JSONObject()
            .put("headerdata", Base64.encodeToString(headerEnv.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
            .put("signature", signMessage(headerEnv))
            .put("mastertoken", masterToken);

        String dataB64 = Base64.encodeToString(reqData.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        JSONObject payloadInner = new JSONObject()
            .put("messageid", currentMessageId)
            .put("data", dataB64)
            .put("sequencenumber", 1)
            .put("endofmsg", true);
        String payloadEnv = encryptEnvelope(payloadInner.toString());
        JSONObject signedPayload = new JSONObject()
            .put("payload", Base64.encodeToString(payloadEnv.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP))
            .put("signature", signMessage(payloadEnv));

        String respStr = httpPostMsl(endpoint, signedHeader.toString() + signedPayload.toString(), attachBrowserHeaders);
        List<JSONObject> parts = splitJsonObjects(respStr);
        if (parts.isEmpty()) throw new MslException("Empty MSL chunked response", "EMPTY_RESP");
        JSONObject respHeader = parts.get(0);
        checkMslError(respHeader);

        // Capture useridtoken, servicetokens, and renewed mastertoken from encrypted response header
        try {
            JSONObject rhObj = decryptResponseHeader(respHeader);
            applyResponseHeaderUpdates(respHeader, rhObj);
        } catch (Throwable ignored) {}

        StringBuilder fullJson = new StringBuilder();
        for (int i = 1; i < parts.size(); i++) {
            JSONObject chunk = parts.get(i);
            if (!chunk.has("payload")) continue;
            String envStr = new String(Base64.decode(chunk.getString("payload"), Base64.DEFAULT), StandardCharsets.UTF_8);
            JSONObject env = new JSONObject(envStr);
            byte[] iv = Base64.decode(env.getString("iv"), Base64.DEFAULT);
            byte[] ct = Base64.decode(env.getString("ciphertext"), Base64.DEFAULT);
            String plainChunkStr = decryptEnvelope(iv, ct);
            JSONObject plainChunk = new JSONObject(plainChunkStr);
            String chunkDataB64 = plainChunk.optString("data", "");
            if (chunkDataB64.isEmpty()) continue;
            byte[] rawData = Base64.decode(chunkDataB64, Base64.DEFAULT);
            if ("GZIP".equalsIgnoreCase(plainChunk.optString("compressionalgo", ""))) {
                rawData = gunzip(rawData);
            }
            fullJson.append(new String(rawData, StandardCharsets.UTF_8));
        }

        JSONObject decoded = new JSONObject(fullJson.toString());
        checkMslError(decoded);
        if (decoded.has("result")) {
            return decoded.get("result");
        }
        return decoded;
    }

    private String encryptEnvelope(String plaintext) throws Exception {
        byte[] iv = new byte[16];
        rng.nextBytes(iv);
        if (useWidevineCrypto && wvCryptoSession != null && wvEncKeyId != null) {
            byte[] raw = plaintext.getBytes(StandardCharsets.UTF_8);
            int pad = 16 - (raw.length % 16);
            byte[] padded = new byte[raw.length + pad];
            System.arraycopy(raw, 0, padded, 0, raw.length);
            for (int i = raw.length; i < padded.length; i++) padded[i] = (byte) pad;
            byte[] ct = wvCryptoSession.encrypt(wvEncKeyId, padded, iv);
            return new JSONObject()
                .put("version", 1)
                .put("ciphertext", Base64.encodeToString(ct, Base64.NO_WRAP))
                .put("sha256", "AA==")
                .put("keyid", Base64.encodeToString(wvEncKeyId, Base64.NO_WRAP))
                .put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
                .toString();
        }
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(encKeyBytes, "AES"), new IvParameterSpec(iv));
        byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        return new JSONObject()
            .put("ciphertext", Base64.encodeToString(ct, Base64.NO_WRAP))
            .put("keyid", esn + "_" + masterSeqNum)
            .put("sha256", "AA==")
            .put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            .toString();
    }

    private String decryptEnvelope(byte[] iv, byte[] ciphertext) throws Exception {
        if (useWidevineCrypto && wvCryptoSession != null && wvEncKeyId != null) {
            byte[] dec = wvCryptoSession.decrypt(wvEncKeyId, ciphertext, iv);
            if (dec == null || dec.length == 0) {
                throw new MslException("Widevine CryptoSession decrypt empty", "WV_DEC_EMPTY");
            }
            int pad = dec[dec.length - 1] & 0xFF;
            if (pad < 1 || pad > 16 || pad > dec.length) {
                throw new MslException("Invalid Widevine PKCS5 padding: " + pad, "WV_PAD_ERR");
            }
            return new String(dec, 0, dec.length - pad, StandardCharsets.UTF_8);
        }
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(encKeyBytes, "AES"), new IvParameterSpec(iv));
        byte[] dec = cipher.doFinal(ciphertext);
        return new String(dec, StandardCharsets.UTF_8);
    }

    private String signMessage(String msg) throws Exception {
        if (useWidevineCrypto && wvCryptoSession != null && wvHmacKeyId != null) {
            byte[] sig = wvCryptoSession.sign(wvHmacKeyId, msg.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(sig, Base64.NO_WRAP);
        }
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(hmacKeyBytes, "HmacSHA256"));
        byte[] sig = mac.doFinal(msg.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(sig, Base64.NO_WRAP);
    }

    private void checkMslError(JSONObject obj) throws MslException {
        if (obj.has("errordata")) {
            try {
                String edJson = new String(Base64.decode(obj.getString("errordata"), Base64.DEFAULT), StandardCharsets.UTF_8);
                JSONObject ed = new JSONObject(edJson);
                String msg = ed.optString("errormsg", "MSL error");
                String code = String.valueOf(ed.optInt("internalcode", ed.optInt("errorcode", 0)));
                Log.e(TAG, "MSL errordata: " + edJson);
                throw new MslException(msg + " (" + code + ")", code);
            } catch (MslException me) {
                throw me;
            } catch (Exception e) {
                throw new MslException("MSL errordata parse error", "ERRDATA");
            }
        }
        if (obj.has("error")) {
            JSONObject err = obj.optJSONObject("error");
            String msg = err != null ? err.optString("errorDisplayMessage", err.optString("message", err.toString())) : obj.optString("error");
            String code = err != null ? err.optString("bladeRunnerCode", err.optString("errorCode", "MSL_ERR")) : "MSL_ERR";
            Log.e(TAG, "MSL error: " + obj);
            throw new MslException(msg, code);
        }
    }

    private String httpPostMsl(String urlStr, String body) throws Exception {
        return httpPostMsl(urlStr, body, false);
    }

    private String httpPostMsl(String urlStr, String body, boolean attachBrowserHeaders) throws Exception {
        Exception last = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(urlStr).openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(10000);
                c.setReadTimeout(15000);
                c.setDoOutput(true);
                boolean useChromeProfile = useWidevineCrypto || (esn != null && esn.startsWith("NFCDCH-"));
                String chromeMaj = "134";
                if (chromeVersion != null && !chromeVersion.isEmpty()) {
                    int dot = chromeVersion.indexOf('.');
                    chromeMaj = dot > 0 ? chromeVersion.substring(0, dot) : chromeVersion;
                }
                c.setRequestProperty("User-Agent", useChromeProfile
                    ? desktopUa
                    : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0");
                c.setRequestProperty("Content-Type", "text/plain");
                c.setRequestProperty("Accept", "*/*");
                if (attachBrowserHeaders) {
                    c.setRequestProperty("Origin", "https://www.netflix.com");
                    c.setRequestProperty("Referer", "https://www.netflix.com/");
                    c.setRequestProperty("Sec-Ch-Ua", useChromeProfile
                        ? "\"Chromium\";v=\"" + chromeMaj + "\", \"Not:A-Brand\";v=\"24\", \"Google Chrome\";v=\"" + chromeMaj + "\""
                        : "\"Chromium\";v=\"134\", \"Not:A-Brand\";v=\"24\", \"Microsoft Edge\";v=\"134\"");
                    c.setRequestProperty("Sec-Ch-Ua-Mobile", "?0");
                    c.setRequestProperty("Sec-Ch-Ua-Platform", "\"Windows\"");
                    if (fullCookieHeader != null && !fullCookieHeader.isEmpty()) {
                        c.setRequestProperty("Cookie", fullCookieHeader);
                    }
                }
                byte[] out = body.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = c.getOutputStream()) { os.write(out); }
                int status = c.getResponseCode();
                InputStream is = (status >= 200 && status < 400) ? c.getInputStream() : c.getErrorStream();
                String resp = is != null ? new String(readBytes(is), StandardCharsets.UTF_8) : "";
                if (status < 200 || status >= 300) {
                    throw new MslException("Netflix MSL HTTP " + status, String.valueOf(status));
                }
                return resp;
            } catch (Exception e) {
                last = e;
            } finally {
                if (c != null) c.disconnect();
            }
        }
        throw last != null ? last : new MslException("MSL network error", "NET_ERR");
    }

    private static String safeUrlDecode(String s) {
        try {
            return URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    private long nextMessageId() {
        return Math.abs(rng.nextLong()) & ((1L << 52) - 1L);
    }

    private static List<JSONObject> splitJsonObjects(String s) throws Exception {
        List<JSONObject> list = new ArrayList<>();
        int depth = 0;
        boolean inStr = false;
        boolean esc = false;
        int start = -1;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (ch == '\\') esc = true;
                else if (ch == '"') inStr = false;
                continue;
            }
            if (ch == '"') {
                inStr = true;
            } else if (ch == '{') {
                if (depth == 0) start = i;
                depth++;
            } else if (ch == '}') {
                depth--;
                if (depth == 0 && start >= 0) {
                    list.add(new JSONObject(s.substring(start, i + 1)));
                    start = -1;
                }
            }
        }
        return list;
    }

    private static byte[] gunzip(byte[] gz) throws Exception {
        try (GZIPInputStream gis = new GZIPInputStream(new ByteArrayInputStream(gz))) {
            return readBytes(gis);
        }
    }

    private static byte[] readBytes(InputStream is) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
        return baos.toByteArray();
    }

    public synchronized void close() {
        releaseLicenseSafe();
        closeWidevineCryptoSession();
    }
}
