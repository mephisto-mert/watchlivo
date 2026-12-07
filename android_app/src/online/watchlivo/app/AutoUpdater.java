package online.watchlivo.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

public class AutoUpdater {
    public static final String VERSION_URL = "https://watchlivo.online/api/app/version";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile boolean sChecking = false;
    private static volatile boolean sDownloading = false;
    private static volatile long sLastCheckMs = 0L;
    private static volatile File sPendingInstallApk = null;
    private static volatile long sDismissedRemoteCode = -1L;

    public static long getInstalledVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= 28) {
                return pi.getLongVersionCode();
            }
            return pi.versionCode;
        } catch (Exception e) {
            return 20L;
        }
    }

    public static String getInstalledVersionName(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "2.0.0";
        } catch (Exception e) {
            return "2.0.0";
        }
    }

    public static void onActivityResumed(final Activity activity) {
        if (activity == null || activity.isFinishing()) return;
        final File pending = sPendingInstallApk;
        if (pending != null && pending.exists()) {
            if (Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls()) {
                sPendingInstallApk = null;
                launchSystemInstaller(activity, pending);
                return;
            }
        }
        long now = System.currentTimeMillis();
        if (now - sLastCheckMs > 45_000L) {
            checkForUpdate(activity, true);
        }
    }

    public static void checkForUpdate(final Activity activity, final boolean silentIfCurrent) {
        if (activity == null || activity.isFinishing() || sChecking || sDownloading) return;
        sChecking = true;
        sLastCheckMs = System.currentTimeMillis();

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    String u = VERSION_URL + "?t=" + System.currentTimeMillis();
                    HttpURLConnection conn = (HttpURLConnection) new URL(u).openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(8000);
                    conn.setUseCaches(false);
                    conn.setRequestProperty("Cache-Control", "no-cache");
                    conn.setRequestProperty("User-Agent", "WatchlivoNative/2.0.8 (Android)");
                    int code = conn.getResponseCode();
                    if (code != 200) {
                        if (!silentIfCurrent) {
                            postToast(activity, "Güncelleme sunucusuna ulaşılamadı (" + code + ")");
                        }
                        return;
                    }
                    String body = readUtf8(conn.getInputStream());
                    JSONObject j = new JSONObject(body);
                    final long remoteCode = j.optLong("versionCode", 0L);
                    final String remoteName = j.optString("versionName", "2.0.0");
                    final String apkUrl = j.optString("apkUrl", "https://watchlivo.online/download/Watchlivo-v2.0.apk");
                    final String sha256 = j.optString("sha256", "").trim().toLowerCase(Locale.US);
                    final String notes = j.optString("changelog", "Yeni Rave.io stili canlı senkron ve performans iyileştirmeleri.");
                    final boolean mandatory = j.optBoolean("mandatory", true);
                    final long localCode = getInstalledVersionCode(activity);

                    if (remoteCode > localCode && apkUrl.startsWith("http")) {
                        if (silentIfCurrent && remoteCode == sDismissedRemoteCode) {
                            return;
                        }
                        MAIN.post(new Runnable() {
                            @Override
                            public void run() {
                                if (!activity.isFinishing()) {
                                    startRaveAutoUpdateUi(activity, remoteCode, remoteName, apkUrl, sha256, notes, mandatory);
                                }
                            }
                        });
                    } else if (!silentIfCurrent) {
                        postToast(activity, "✅ Watchlivo güncel (v" + getInstalledVersionName(activity) + ")");
                    }
                } catch (Exception e) {
                    if (!silentIfCurrent) {
                        postToast(activity, "Güncelleme kontrolü başarısız: " + e.getMessage());
                    }
                } finally {
                    sChecking = false;
                }
            }
        }, "wl-update-check").start();
    }

    private static void startRaveAutoUpdateUi(
            final Activity activity,
            final long remoteCode,
            final String remoteName,
            final String apkUrl,
            final String expectedSha256,
            final String notes,
            final boolean mandatory
    ) {
        if (sDownloading) return;
        sDownloading = true;

        int pad = dp(activity, 20);
        LinearLayout box = new LinearLayout(activity);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad, pad, pad);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#0E1424"));
        bg.setCornerRadius(dp(activity, 18));
        bg.setStroke(dp(activity, 1), Color.parseColor("#27DCC8"));
        box.setBackground(bg);

        TextView title = new TextView(activity);
        title.setText("🚀 Yeni Sürüm Hazır (v" + remoteName + ")");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(title);

        TextView sub = new TextView(activity);
        sub.setText(notes);
        sub.setTextColor(Color.parseColor("#94A3B8"));
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        sub.setPadding(0, dp(activity, 8), 0, dp(activity, 14));
        box.addView(sub);

        final ProgressBar bar = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setProgress(0);
        box.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(activity, 10)));

        final TextView status = new TextView(activity);
        status.setText("Rave otomatik güncelleme indiriliyor... %0");
        status.setTextColor(Color.parseColor("#27DCC8"));
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        status.setPadding(0, dp(activity, 10), 0, dp(activity, 12));
        box.addView(status);

        final Button actionBtn = new Button(activity);
        actionBtn.setText("İndiriliyor...");
        actionBtn.setEnabled(false);
        actionBtn.setAllCaps(false);
        actionBtn.setTextColor(Color.parseColor("#041014"));
        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setColor(Color.parseColor("#27DCC8"));
        btnBg.setCornerRadius(dp(activity, 10));
        actionBtn.setBackground(btnBg);
        box.addView(actionBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(activity, 44)));

        final AlertDialog dialog = new AlertDialog.Builder(activity)
                .setView(box)
                .setCancelable(!mandatory)
                .create();
        if (dialog.getWindow() != null) {
            dialog.getWindow().setBackgroundDrawableResource(android.R.color.transparent);
        }
        dialog.show();

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    File updateDir = new File(activity.getFilesDir(), "updates");
                    if (!updateDir.exists()) updateDir.mkdirs();
                    File[] oldFiles = updateDir.listFiles();
                    if (oldFiles != null) {
                        for (File f : oldFiles) {
                            if (f.isFile()) f.delete();
                        }
                    }
                    File partFile = new File(updateDir, "Watchlivo-update.part");
                    final File finalApk = new File(updateDir, "Watchlivo-v" + remoteCode + ".apk");

                    HttpURLConnection conn = openWithRedirects(apkUrl);
                    int total = conn.getContentLength();
                    MessageDigest md = MessageDigest.getInstance("SHA-256");

                    try (InputStream in = new BufferedInputStream(conn.getInputStream());
                         FileOutputStream out = new FileOutputStream(partFile)) {
                        byte[] buf = new byte[16384];
                        long readTotal = 0L;
                        int n;
                        int lastPct = -1;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            md.update(buf, 0, n);
                            readTotal += n;
                            final int pct = total > 0 ? (int) Math.min(100L, (readTotal * 100L) / total) : 50;
                            final String mbText = String.format(Locale.US, "%.2f MB", readTotal / (1024.0 * 1024.0));
                            if (pct != lastPct) {
                                lastPct = pct;
                                MAIN.post(new Runnable() {
                                    @Override
                                    public void run() {
                                        bar.setProgress(pct);
                                        status.setText("Otomatik güncelleme indiriliyor... %" + pct + " (" + mbText + ")");
                                    }
                                });
                            }
                        }
                    }

                    if (!hasApkZipMagic(partFile)) {
                        partFile.delete();
                        throw new IllegalStateException("İndirilen paket geçerli bir APK değil");
                    }
                    String gotSha = toHex(md.digest());
                    if (!expectedSha256.isEmpty() && !expectedSha256.equalsIgnoreCase(gotSha)) {
                        partFile.delete();
                        throw new IllegalStateException("APK SHA-256 doğrulaması eşleşmedi");
                    }
                    if (finalApk.exists()) finalApk.delete();
                    if (!partFile.renameTo(finalApk)) {
                        throw new IllegalStateException("Güncelleme dosyası kaydedilemedi");
                    }

                    MAIN.post(new Runnable() {
                        @Override
                        public void run() {
                            sDownloading = false;
                            bar.setProgress(100);
                            status.setText("✅ İndirme tamamlandı (%100)! Yeni sürüm otomatik kuruluyor...");
                            actionBtn.setEnabled(true);
                            actionBtn.setText("📲 Şimdi Güncellemeyi Kur");
                            actionBtn.setOnClickListener(new View.OnClickListener() {
                                @Override
                                public void onClick(View v) {
                                    triggerInstall(activity, finalApk, status);
                                }
                            });
                            triggerInstall(activity, finalApk, status);
                        }
                    });
                } catch (final Exception e) {
                    MAIN.post(new Runnable() {
                        @Override
                        public void run() {
                            sDownloading = false;
                            sDismissedRemoteCode = remoteCode;
                            status.setText("⚠️ Otomatik indirme hatası: " + e.getMessage());
                            actionBtn.setEnabled(true);
                            actionBtn.setText("🔄 Tekrar Dene");
                            actionBtn.setOnClickListener(new View.OnClickListener() {
                                @Override
                                public void onClick(View v) {
                                    dialog.dismiss();
                                    startRaveAutoUpdateUi(activity, remoteCode, remoteName, apkUrl, expectedSha256, notes, mandatory);
                                }
                            });
                        }
                    });
                }
            }
        }, "wl-update-dl").start();
    }

    private static void triggerInstall(Activity activity, File apkFile, TextView statusView) {
        if (activity == null || activity.isFinishing() || apkFile == null || !apkFile.exists()) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            sPendingInstallApk = apkFile;
            if (statusView != null) {
                statusView.setText("⚙️ Bir kez 'Bu kaynaktan yüklemeye izin ver' iznini açın — döner dönmez otomatik kurulacak!");
            }
            try {
                Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(perm);
                return;
            } catch (Exception ignored) {
            }
        }
        launchSystemInstaller(activity, apkFile);
    }

    public static void launchSystemInstaller(Activity activity, File apkFile) {
        try {
            Uri apkUri = (Build.VERSION.SDK_INT >= 24)
                    ? ApkFileProvider.getUriForFile(activity, apkFile)
                    : Uri.fromFile(apkFile);
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(apkUri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            install.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
            activity.startActivity(install);
        } catch (Exception e) {
            postToast(activity, "Kurulum başlatılamadı: " + e.getMessage());
        }
    }

    private static HttpURLConnection openWithRedirects(String urlStr) throws Exception {
        String current = urlStr;
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(current).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(12000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", "WatchlivoNative/2.0.8 (Android)");
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null || loc.isEmpty()) throw new IllegalStateException("Boş yönlendirme");
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            if (code != 200) {
                throw new IllegalStateException("HTTP " + code);
            }
            return c;
        }
        throw new IllegalStateException("Çok fazla yönlendirme");
    }

    private static boolean hasApkZipMagic(File f) {
        if (f == null || f.length() < 4096) return false;
        try (FileInputStream fis = new FileInputStream(f)) {
            byte[] hdr = new byte[4];
            if (fis.read(hdr) != 4) return false;
            return hdr[0] == 0x50 && hdr[1] == 0x4B && hdr[2] == 0x03 && hdr[3] == 0x04;
        } catch (Exception e) {
            return false;
        }
    }

    private static String toHex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte v : b) {
            sb.append(String.format(Locale.US, "%02x", v & 0xff));
        }
        return sb.toString();
    }

    private static String readUtf8(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) != -1) {
            bos.write(buf, 0, n);
        }
        return bos.toString("UTF-8");
    }

    private static void postToast(final Context ctx, final String msg) {
        MAIN.post(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private static int dp(Context ctx, int val) {
        return (int) TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, val, ctx.getResources().getDisplayMetrics());
    }
}
