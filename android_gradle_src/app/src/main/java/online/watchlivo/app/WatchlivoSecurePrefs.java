package online.watchlivo.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Keystore AES-256-GCM backed preference wrapper with one-time migration
 * from legacy plaintext SharedPreferences.
 */
public final class WatchlivoSecurePrefs {
    private static final String TAG = "WatchlivoSecurePrefs";
    private static final String KEY_ALIAS = "watchlivo_prefs_aes_v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String CIPHER_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String ENC_PREFIX = "enc_v1:";
    private static final int GCM_TAG_BITS = 128;

    private final Context appCtx;
    private final SharedPreferences encPrefs;
    private final String legacyPrefsName;

    public WatchlivoSecurePrefs(Context ctx, String legacyPrefsName) {
        this.appCtx = ctx.getApplicationContext();
        this.legacyPrefsName = legacyPrefsName;
        this.encPrefs = this.appCtx.getSharedPreferences(legacyPrefsName + "_enc", Context.MODE_PRIVATE);
    }

    public synchronized String getString(String key, String defVal) {
        String raw = encPrefs.getString(key, null);
        if (raw == null && legacyPrefsName != null) {
            SharedPreferences legacy = appCtx.getSharedPreferences(legacyPrefsName, Context.MODE_PRIVATE);
            if (legacy.contains(key)) {
                String plain = legacy.getString(key, defVal);
                if (plain != null && !plain.isEmpty()) {
                    putString(key, plain);
                }
                legacy.edit().remove(key).apply();
                return plain != null ? plain : defVal;
            }
        }
        if (raw == null) return defVal;
        if (!raw.startsWith(ENC_PREFIX)) return raw;
        try {
            String payload = raw.substring(ENC_PREFIX.length());
            int sep = payload.indexOf(':');
            if (sep <= 0) return defVal;
            byte[] iv = Base64.decode(payload.substring(0, sep), Base64.NO_WRAP);
            byte[] ct = Base64.decode(payload.substring(sep + 1), Base64.NO_WRAP);
            SecretKey keyObj = getOrCreateSecretKey();
            if (keyObj == null) return defVal;
            Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, keyObj, new GCMParameterSpec(GCM_TAG_BITS, iv));
            return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Throwable t) {
            Log.w(TAG, "Decrypt failed for key=" + key + ": " + t.getMessage());
            return defVal;
        }
    }

    public synchronized void putString(String key, String value) {
        if (value == null) {
            remove(key);
            return;
        }
        try {
            SecretKey keyObj = getOrCreateSecretKey();
            if (keyObj != null) {
                Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
                cipher.init(Cipher.ENCRYPT_MODE, keyObj);
                byte[] iv = cipher.getIV();
                byte[] ct = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                String wrapped = ENC_PREFIX + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
                encPrefs.edit().putString(key, wrapped).apply();
                return;
            }
        } catch (Throwable t) {
            Log.w(TAG, "Encrypt failed for key=" + key + ": " + t.getMessage());
        }
        // Keystore fallback only if Keystore hardware/software provider is broken
        encPrefs.edit().putString(key, value).apply();
    }

    public synchronized long getLong(String key, long defVal) {
        String s = getString(key, null);
        if (s == null && legacyPrefsName != null) {
            SharedPreferences legacy = appCtx.getSharedPreferences(legacyPrefsName, Context.MODE_PRIVATE);
            if (legacy.contains(key)) {
                long v = legacy.getLong(key, defVal);
                putLong(key, v);
                legacy.edit().remove(key).apply();
                return v;
            }
        }
        if (s == null || s.isEmpty()) return defVal;
        try {
            return Long.parseLong(s);
        } catch (NumberFormatException ignored) {
            return defVal;
        }
    }

    public synchronized void putLong(String key, long value) {
        putString(key, String.valueOf(value));
    }

    public synchronized void remove(String key) {
        encPrefs.edit().remove(key).apply();
        if (legacyPrefsName != null) {
            appCtx.getSharedPreferences(legacyPrefsName, Context.MODE_PRIVATE).edit().remove(key).apply();
        }
    }

    public synchronized void clearAll() {
        encPrefs.edit().clear().apply();
        if (legacyPrefsName != null) {
            appCtx.getSharedPreferences(legacyPrefsName, Context.MODE_PRIVATE).edit().clear().apply();
        }
    }

    private static SecretKey getOrCreateSecretKey() {
        try {
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) {
                return (SecretKey) ks.getKey(KEY_ALIAS, null);
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null;
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
            kg.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
            return kg.generateKey();
        } catch (Throwable t) {
            Log.w(TAG, "Keystore unavailable: " + t.getMessage());
            return null;
        }
    }
}
