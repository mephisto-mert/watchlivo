package online.watchlivo.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

public class WatchlivoMediaService extends Service {
    public static final String ACTION_START = "online.watchlivo.app.MEDIA_START";
    public static final String ACTION_STOP = "online.watchlivo.app.MEDIA_STOP";
    private static final String CHANNEL_ID = "watchlivo_media";
    private static final int NOTIF_ID = 4501;

    public static void start(Context ctx, String roomTitle, boolean micActive) {
        if (ctx == null) return;
        try {
            Intent i = new Intent(ctx, WatchlivoMediaService.class);
            i.setAction(ACTION_START);
            i.putExtra("title", roomTitle != null ? roomTitle : "Watchlivo Odası");
            i.putExtra("mic", micActive);
            if (Build.VERSION.SDK_INT >= 26) {
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
        } catch (Throwable t) {
            Log.w("WatchlivoMediaService", "start skipped: " + t.getMessage());
        }
    }

    public static void stop(Context ctx) {
        if (ctx == null) return;
        try {
            ctx.stopService(new Intent(ctx, WatchlivoMediaService.class));
        } catch (Throwable t) {
            Log.w("WatchlivoMediaService", "stop failed: " + t.getMessage());
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelfCompat();
            return START_NOT_STICKY;
        }
        String title = (intent != null && intent.hasExtra("title")) ? intent.getStringExtra("title") : "Watchlivo Odası";
        boolean micWanted = intent != null && intent.getBooleanExtra("mic", false);
        ensureChannel();
        Notification notif = buildNotification(title);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                int fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
                if (micWanted && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                startForeground(NOTIF_ID, notif, fgsType);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Throwable t) {
            Log.w("WatchlivoMediaService", "startForeground failed: " + t.getMessage());
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        stopSelfCompat();
        super.onDestroy();
    }

    private void stopSelfCompat() {
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        stopSelf();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Watchlivo Medya & Ses", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Aktif izleme odası ve ses oturumu");
            nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification(String title) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(this, 0, launch, piFlags);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        b.setContentTitle("Watchlivo")
            .setContentText((title != null && !title.isEmpty()) ? title : "Birlikte izleniyor")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setContentIntent(pi);
        return b.build();
    }
}
