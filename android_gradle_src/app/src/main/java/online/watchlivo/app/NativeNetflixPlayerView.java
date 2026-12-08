package online.watchlivo.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.PorterDuff;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;

/**
 * Native Media3 ExoPlayer host with Netflix-style in-player controls (Episodes, Next Episode,
 * Audio & Subtitles, Playback Speed), live Camera button, Watchlivo Room Menu, floating
 * reactions, and strict host/co-host playback lock.
 */
@OptIn(markerClass = UnstableApi.class)
public class NativeNetflixPlayerView extends FrameLayout {
    private static final String TAG = "WatchlivoExo";
    private static final String ANDROID_UA = "WatchlivoAndroid/4.4.5";

    public interface SyncListener {
        void onPlaybackEvent(String action, double currentTimeSec, boolean paused);
        void onTitleResolved(String title, String watchUrl);
        void onCatalogResolved(WatchlivoCatalogResolver.CatalogResolution res, String activeStreamUrl);
        void onPlayerReadyForInitialSync();
        void onControlLockedAttempt();
        void onCameraToggleRequested();
        void onSpeedChanged(double rate);
        void onRoomToolsRequested();
        void onNativePlayerActiveChanged(boolean active);
        void onCloseRequested();
        void onReloginRequested();
        void onFallbackWebRequested(String watchUrl);
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService netPool;
    private final NetflixMslClient mslClient;

    private WatchlivoCatalogResolver.ApiAuthProvider authProvider;
    private WatchlivoCatalogResolver catalogResolver;

    private final PlayerView playerView;
    private final FrameLayout reactionLayer;
    private final LinearLayout topBar;
    private final TextView titleLabel;
    private final LinearLayout camToggleBtn;
    private final ImageView camToggleIcon;
    private final LinearLayout roomToolsBtn;
    private final LinearLayout netflixBar;
    private final LinearLayout episodesBarBtn;
    private final LinearLayout nextEpBarBtn;
    private final LinearLayout audioSubBarBtn;
    private final LinearLayout speedBarBtn;
    private final LinearLayout statusOverlay;
    private final ProgressBar spinner;
    private final TextView statusText;
    private final LinearLayout errorActionsRow;

    private ExoPlayer exoPlayer;
    private PermissionAwarePlayer wrappedPlayer;
    private SyncListener syncListener;

    private volatile boolean active = false;
    private volatile long activeMovieId = 0;
    private volatile String activeWatchUrl = "";
    private volatile String activeTitle = "Yükleniyor...";
    private volatile long suppressEventUntilMs = 0;
    private volatile float savedVolume = 1.0f;
    private volatile boolean muted = false;
    private volatile int loadSeq = 0;
    private volatile int notifiedResolveSeq = -1;
    private volatile int notifiedInitialSyncSeq = -1;

    private volatile boolean inRoom = false;
    private volatile boolean canControlPlayback = true;
    private volatile boolean camActive = false;
    private volatile boolean controllerVisible = false;
    private volatile long lastLockToastMs = 0;
    private volatile int selectedAudioIdx = 0;
    private volatile int selectedSubIdx = -1;

    private volatile WatchlivoCatalogResolver.CatalogRequest lastCatalogRequest;
    private volatile WatchlivoCatalogResolver.CatalogResolution currentResolution;
    private volatile int currentServerIdx = 0;
    private volatile String currentExplicitUrl = null;
    private volatile boolean currentIsRemoteSync = false;

    @OptIn(markerClass = UnstableApi.class)
    private class PermissionAwarePlayer extends ForwardingPlayer {
        PermissionAwarePlayer(Player player) {
            super(player);
        }

        @Override
        public Commands getAvailableCommands() {
            Commands base = super.getAvailableCommands();
            if (canControlPlayback) return base;
            return base.buildUpon().removeAll(
                Player.COMMAND_PLAY_PAUSE,
                Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                Player.COMMAND_SEEK_BACK,
                Player.COMMAND_SEEK_FORWARD,
                Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
                Player.COMMAND_SEEK_TO_NEXT,
                Player.COMMAND_SEEK_TO_PREVIOUS,
                Player.COMMAND_SET_SPEED_AND_PITCH
            ).build();
        }

        @Override
        public boolean isCommandAvailable(int command) {
            return getAvailableCommands().contains(command);
        }

        @Override
        public void play() {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.play();
        }

        @Override
        public void pause() {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.pause();
        }

        @Override
        public void setPlayWhenReady(boolean playWhenReady) {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.setPlayWhenReady(playWhenReady);
        }

        @Override
        public void seekTo(long positionMs) {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.seekTo(positionMs);
        }

        @Override
        public void seekTo(int mediaItemIndex, long positionMs) {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.seekTo(mediaItemIndex, positionMs);
        }

        @Override
        public void seekToDefaultPosition() {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.seekToDefaultPosition();
        }

        @Override
        public void seekToDefaultPosition(int mediaItemIndex) {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.seekToDefaultPosition(mediaItemIndex);
        }

        @Override
        public void seekBack() {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.seekBack();
        }

        @Override
        public void seekForward() {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.seekForward();
        }

        @Override
        public void setPlaybackParameters(PlaybackParameters playbackParameters) {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.setPlaybackParameters(playbackParameters);
        }

        @Override
        public void setPlaybackSpeed(float speed) {
            if (!canControlPlayback) { notifyViewerLocked(); return; }
            super.setPlaybackSpeed(speed);
        }
    }

    public NativeNetflixPlayerView(Context ctx, ExecutorService pool) {
        super(ctx);
        this.netPool = pool;
        this.mslClient = new NetflixMslClient(ctx);
        this.catalogResolver = new WatchlivoCatalogResolver(null);
        setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(ctx);
        playerView.setBackgroundColor(Color.BLACK);
        playerView.setUseController(true);
        playerView.setControllerShowTimeoutMs(5000);
        playerView.setShowSubtitleButton(false);
        addView(playerView, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        reactionLayer = new FrameLayout(ctx);
        reactionLayer.setClickable(false);
        reactionLayer.setFocusable(false);
        addView(reactionLayer, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        topBar = new LinearLayout(ctx);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setPadding(dp(8), dp(6), dp(8), dp(8));
        GradientDrawable topBg = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
            new int[]{Color.argb(215, 0, 0, 0), Color.argb(0, 0, 0, 0)});
        topBar.setBackground(topBg);

        LinearLayout backBtn = makeIconPillButton(ctx, R.drawable.ic_wl_back, "Geri", Color.argb(195, 22, 26, 36), Color.WHITE);
        backBtn.setOnClickListener(v -> {
            stopAndHide();
            if (syncListener != null) syncListener.onCloseRequested();
        });
        topBar.addView(backBtn);

        titleLabel = new TextView(ctx);
        titleLabel.setTextColor(Color.WHITE);
        titleLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        titleLabel.setTypeface(Typeface.DEFAULT_BOLD);
        titleLabel.setSingleLine(true);
        titleLabel.setEllipsize(TextUtils.TruncateAt.END);
        titleLabel.setPadding(dp(8), 0, dp(6), 0);
        topBar.addView(titleLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        camToggleBtn = makeIconPillButton(ctx, R.drawable.ic_wl_cam_off, "", Color.argb(200, 22, 26, 36), Color.WHITE);
        camToggleBtn.setContentDescription("Kamera");
        camToggleIcon = (ImageView) camToggleBtn.getChildAt(0);
        camToggleBtn.setVisibility(View.GONE);
        camToggleBtn.setOnClickListener(v -> {
            if (syncListener != null) syncListener.onCameraToggleRequested();
        });
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMarginEnd(dp(5));
        topBar.addView(camToggleBtn, clp);

        roomToolsBtn = makeIconPillButton(ctx, R.drawable.ic_wl_room, "Oda", Color.argb(210, 22, 26, 36), Color.WHITE);
        roomToolsBtn.setVisibility(View.GONE);
        roomToolsBtn.setOnClickListener(v -> {
            if (syncListener != null) syncListener.onRoomToolsRequested();
        });
        topBar.addView(roomToolsBtn);

        // Netflix-style bottom quick-action strip (Episodes, Next, Audio & Subtitles, Speed)
        netflixBar = new LinearLayout(ctx);
        netflixBar.setOrientation(LinearLayout.HORIZONTAL);
        netflixBar.setGravity(Gravity.CENTER);
        netflixBar.setPadding(dp(6), dp(5), dp(6), dp(5));
        GradientDrawable nfBg = new GradientDrawable();
        nfBg.setColor(Color.argb(215, 13, 16, 26));
        nfBg.setCornerRadius(dp(99));
        nfBg.setStroke(dp(1), Color.parseColor("#26FFFFFF"));
        netflixBar.setBackground(nfBg);

        episodesBarBtn = makeNetflixStripBtn(ctx, R.drawable.ic_wl_episodes, "Bölümler");
        episodesBarBtn.setOnClickListener(v -> openNetflixEpisodesSheet());
        netflixBar.addView(episodesBarBtn);

        nextEpBarBtn = makeNetflixStripBtn(ctx, R.drawable.ic_wl_next_ep, "Sonraki");
        nextEpBarBtn.setOnClickListener(v -> {
            WatchlivoCatalogResolver.CatalogResolution res = currentResolution;
            if (res != null && "tv".equals(res.mediaType)) {
                switchEpisode(res, res.season, res.episode + 1);
            }
        });
        netflixBar.addView(nextEpBarBtn);

        audioSubBarBtn = makeNetflixStripBtn(ctx, R.drawable.ic_wl_audio_sub, "Ses ve Altyazı");
        audioSubBarBtn.setOnClickListener(v -> openNetflixAudioSubSheet());
        netflixBar.addView(audioSubBarBtn);

        speedBarBtn = makeNetflixStripBtn(ctx, R.drawable.ic_wl_speed, "Hız");
        speedBarBtn.setOnClickListener(v -> openNetflixSpeedSheet());
        netflixBar.addView(speedBarBtn);

        netflixBar.setVisibility(View.GONE);

        statusOverlay = new LinearLayout(ctx);
        statusOverlay.setOrientation(LinearLayout.VERTICAL);
        statusOverlay.setGravity(Gravity.CENTER);
        statusOverlay.setBackgroundColor(Color.argb(235, 8, 8, 12));
        statusOverlay.setPadding(dp(24), dp(24), dp(24), dp(24));

        spinner = new ProgressBar(ctx);
        statusOverlay.addView(spinner);

        statusText = new TextView(ctx);
        statusText.setTextColor(Color.WHITE);
        statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        statusText.setGravity(Gravity.CENTER);
        statusText.setPadding(0, dp(10), 0, dp(14));
        statusOverlay.addView(statusText);

        errorActionsRow = new LinearLayout(ctx);
        errorActionsRow.setOrientation(LinearLayout.HORIZONTAL);
        errorActionsRow.setGravity(Gravity.CENTER);
        errorActionsRow.setVisibility(View.GONE);

        TextView retryBtn = makePillButton(ctx, "Tekrar Dene", Color.parseColor("#E50914"), Color.WHITE);
        retryBtn.setOnClickListener(v -> {
            if (lastCatalogRequest != null) {
                loadCatalogTitle(lastCatalogRequest);
            } else if (activeMovieId > 0) {
                loadNetflixTitle(activeMovieId, activeWatchUrl, activeTitle);
            }
        });
        errorActionsRow.addView(retryBtn);

        View sp1 = new View(ctx);
        errorActionsRow.addView(sp1, new LinearLayout.LayoutParams(dp(8), 1));

        TextView webBtn = makePillButton(ctx, "Geri Dön", Color.argb(220, 42, 42, 52), Color.WHITE);
        webBtn.setOnClickListener(v -> {
            stopAndHide();
            if (syncListener != null) syncListener.onCloseRequested();
        });
        errorActionsRow.addView(webBtn);

        statusOverlay.addView(errorActionsRow);

        // Layer order: statusOverlay -> netflixBar -> topBar
        addView(statusOverlay, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LayoutParams nfLp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        nfLp.bottomMargin = dp(56);
        addView(netflixBar, nfLp);

        addView(topBar, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        playerView.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) visibility -> {
            controllerVisible = (visibility == View.VISIBLE);
            syncBarsVisibility();
        });
        setVisibility(View.GONE);
    }

    private void syncBarsVisibility() {
        boolean noOverlay = statusOverlay.getVisibility() != View.VISIBLE;
        netflixBar.setVisibility((noOverlay && currentResolution != null && controllerVisible) ? View.VISIBLE : View.GONE);
    }

    public void setSyncListener(SyncListener listener) {
        this.syncListener = listener;
    }

    public void setApiAuthProvider(WatchlivoCatalogResolver.ApiAuthProvider provider) {
        this.authProvider = provider;
        this.catalogResolver = new WatchlivoCatalogResolver(provider);
    }

    public void setDesktopUserAgent(String ua) {
        mslClient.setDesktopUserAgent(ua);
    }

    public void setWebContext(String webEsn, String uiVer, String buildId, String clientVer, String browserVer) {
        mslClient.setWebContext(webEsn, uiVer, buildId, clientVer, browserVer);
    }

    public void setProfileGuid(String guid) {
        mslClient.setProfileGuid(guid);
    }

    public void prewarmSessionAsync() {
        // No-op: native catalog playback requires no MSL prewarm.
    }

    public void clearPersistedSessionAsync() {
        netPool.execute(mslClient::clearPersistedSession);
    }

    public void setCamActive(boolean activeNow) {
        mainHandler.post(() -> {
            this.camActive = activeNow;
            if (camToggleIcon != null) {
                camToggleIcon.setImageResource(activeNow ? R.drawable.ic_wl_cam_on : R.drawable.ic_wl_cam_off);
                camToggleIcon.setColorFilter(activeNow ? Color.parseColor("#00F5D4") : Color.WHITE, PorterDuff.Mode.SRC_IN);
            }
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(activeNow ? Color.argb(220, 12, 34, 40) : Color.argb(200, 22, 26, 36));
            bg.setCornerRadius(dp(99));
            if (activeNow) bg.setStroke(dp(1), Color.parseColor("#00F5D4"));
            camToggleBtn.setBackground(bg);
        });
    }

    public void setRoomControlState(boolean inRoomNow, boolean canControlNow) {
        mainHandler.post(() -> {
            boolean permChanged = (this.canControlPlayback != canControlNow);
            this.inRoom = inRoomNow;
            this.canControlPlayback = canControlNow;
            updateActionBars(currentResolution);

            View timeBar = playerView.findViewById(androidx.media3.ui.R.id.exo_progress);
            if (timeBar != null) {
                timeBar.setEnabled(canControlNow);
                timeBar.setAlpha(canControlNow ? 1.0f : 0.65f);
            }
            if (permChanged && exoPlayer != null && wrappedPlayer != null) {
                playerView.setPlayer(null);
                playerView.setPlayer(wrappedPlayer);
            }
        });
    }

    public void showFloatingReaction(String emoji, String sender) {
        mainHandler.post(() -> {
            if (getVisibility() != View.VISIBLE || reactionLayer == null) return;
            Context ctx = getContext();
            LinearLayout bubble = new LinearLayout(ctx);
            bubble.setOrientation(LinearLayout.VERTICAL);
            bubble.setGravity(Gravity.CENTER);

            TextView emojiTv = new TextView(ctx);
            emojiTv.setText(emoji != null && !emoji.isEmpty() ? emoji : "🔥");
            emojiTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
            emojiTv.setGravity(Gravity.CENTER);
            bubble.addView(emojiTv);

            if (sender != null && !sender.trim().isEmpty()) {
                TextView senderTv = new TextView(ctx);
                String s = sender.trim();
                if (s.length() > 14) s = s.substring(0, 14);
                senderTv.setText(s);
                senderTv.setTextColor(Color.WHITE);
                senderTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
                senderTv.setTypeface(Typeface.DEFAULT_BOLD);
                senderTv.setPadding(dp(6), dp(2), dp(6), dp(2));
                GradientDrawable bg = new GradientDrawable();
                bg.setColor(Color.argb(185, 0, 0, 0));
                bg.setCornerRadius(dp(99));
                senderTv.setBackground(bg);
                bubble.addView(senderTv);
            }

            int width = Math.max(dp(240), reactionLayer.getWidth());
            int xOff = dp(18) + (int) (Math.random() * Math.max(dp(40), width * 0.25));
            LayoutParams lp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.END);
            lp.rightMargin = xOff;
            lp.bottomMargin = dp(56);
            bubble.setAlpha(0f);
            bubble.setScaleX(0.65f);
            bubble.setScaleY(0.65f);
            reactionLayer.addView(bubble, lp);

            bubble.animate()
                .alpha(1f)
                .scaleX(1.1f)
                .scaleY(1.1f)
                .translationY(-dp(42))
                .setDuration(320)
                .withEndAction(() -> bubble.animate()
                    .alpha(0f)
                    .scaleX(0.95f)
                    .scaleY(0.95f)
                    .translationY(-dp(210))
                    .setDuration(1850)
                    .withEndAction(() -> {
                        try { reactionLayer.removeView(bubble); } catch (Throwable ignored) {}
                    })
                    .start())
                .start();
        });
    }

    private void notifyViewerLocked() {
        long now = System.currentTimeMillis();
        if (now - lastLockToastMs < 2500) return;
        lastLockToastMs = now;
        if (syncListener != null) syncListener.onControlLockedAttempt();
    }

    public boolean isActive() {
        return active && getVisibility() == View.VISIBLE;
    }

    public boolean isReady() {
        return exoPlayer != null && exoPlayer.getPlaybackState() == Player.STATE_READY;
    }

    public String getActiveWatchUrl() { return activeWatchUrl; }
    public String getActiveTitle() { return activeTitle; }

    public double getCurrentTimeSec() {
        if (exoPlayer == null) return 0;
        long p = exoPlayer.getCurrentPosition();
        return p > 0 ? p / 1000.0 : 0;
    }

    public double getDurationSec() {
        if (exoPlayer == null) return 0;
        long d = exoPlayer.getDuration();
        return (d != C.TIME_UNSET && d > 0) ? d / 1000.0 : 0;
    }

    public float getPlaybackSpeed() {
        if (exoPlayer == null) return 1.0f;
        float s = exoPlayer.getPlaybackParameters().speed;
        return (s > 0.1f && s <= 4.0f) ? s : 1.0f;
    }

    public boolean isPaused() {
        if (exoPlayer == null) return true;
        return !exoPlayer.getPlayWhenReady() || exoPlayer.getPlaybackState() == Player.STATE_ENDED;
    }

    public boolean isMuted() { return muted; }

    public void loadNetflixTitle(final long movieId, final String watchUrl, final String titleHint) {
        WatchlivoCatalogResolver.CatalogRequest req = new WatchlivoCatalogResolver.CatalogRequest();
        req.provider = "netflix";
        req.netflixMovieId = movieId;
        req.watchUrl = watchUrl;
        req.titleHint = titleHint;
        req.desktopUa = mslClient.getDesktopUa();
        req.platformCookies = "";
        loadCatalogTitle(req);
    }

    public void loadCatalogTitle(final WatchlivoCatalogResolver.CatalogRequest req) {
        if (req == null) return;
        final int seq = ++loadSeq;
        notifiedResolveSeq = -1;
        notifiedInitialSyncSeq = -1;
        lastCatalogRequest = req;
        active = true;
        activeMovieId = req.netflixMovieId;
        activeWatchUrl = (req.watchUrl != null && !req.watchUrl.isEmpty())
            ? req.watchUrl
            : (req.netflixMovieId > 0 ? ("https://www.netflix.com/watch/" + req.netflixMovieId) : "");
        String cleanedHint = WatchlivoCatalogResolver.cleanPlatformTitle(req.titleHint);
        activeTitle = !cleanedHint.isEmpty() ? cleanedHint : "Yükleniyor...";
        currentIsRemoteSync = req.fromRoomSync;

        mainHandler.post(() -> {
            setVisibility(View.VISIBLE);
            if (syncListener != null) syncListener.onNativePlayerActiveChanged(true);
            titleLabel.setText(activeTitle);
            selectedAudioIdx = 0;
            selectedSubIdx = -1;
            updateActionBars(null);
            showLoading("İçerik hazırlanıyor...");
            releaseExoPlayerOnly();
        });

        netPool.execute(() -> {
            try {
                WatchlivoCatalogResolver.CatalogResolution res = catalogResolver.resolve(req);
                if (seq != loadSeq || !active) return;
                mainHandler.post(() -> {
                    if (seq != loadSeq || !active) return;
                    currentResolution = res;
                    activeTitle = !res.title.isEmpty() ? res.title : activeTitle;
                    titleLabel.setText(activeTitle);
                    initDefaultTrackIndices(res);
                    updateActionBars(res);
                    startExoPlayerWithCatalog(res, 0, null, 0L, seq, currentIsRemoteSync, false);
                });
            } catch (Throwable ex) {
                Log.e(TAG, "Watchlivo catalog resolve failed for title=" + req.titleHint, ex);
                mainHandler.post(() -> {
                    if (seq != loadSeq || !active) return;
                    showError("Bu içerik şu anda oynatılamıyor.\nLütfen tekrar deneyin veya başka bir içerik seçin.");
                });
            }
        });
    }

    public void loadDirectCatalogStream(
        final String streamUrl, final String title, final String provider,
        final String poster, final String streamType, final JSONObject rawMedia
    ) {
        loadDirectCatalogStream(streamUrl, title, provider, poster, streamType, rawMedia, true);
    }

    public void loadDirectCatalogStream(
        final String streamUrl, final String title, final String provider,
        final String poster, final String streamType, final JSONObject rawMedia,
        final boolean isRemoteSync
    ) {
        final String normUrl = WatchlivoCatalogResolver.normalizeWatchlivoUrl(streamUrl);
        if (normUrl.isEmpty()) return;

        final int seq = ++loadSeq;
        notifiedResolveSeq = -1;
        notifiedInitialSyncSeq = -1;
        lastCatalogRequest = null;
        active = true;
        activeMovieId = 0;
        activeWatchUrl = normUrl;
        activeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "Oynatılıyor...";
        currentIsRemoteSync = isRemoteSync;

        mainHandler.post(() -> {
            setVisibility(View.VISIBLE);
            if (syncListener != null) syncListener.onNativePlayerActiveChanged(true);
            titleLabel.setText(activeTitle);
            selectedAudioIdx = 0;
            selectedSubIdx = -1;
            updateActionBars(null);
            showLoading("İçerik hazırlanıyor...");
            releaseExoPlayerOnly();
        });

        if (normUrl.contains("/api/rave/resolve-catalog") || normUrl.contains("/api/rave/resolve-stream")) {
            netPool.execute(() -> {
                try {
                    WatchlivoCatalogResolver.CatalogResolution res = catalogResolver.resolveByApiPath(normUrl, provider);
                    if (seq != loadSeq || !active) return;
                    mainHandler.post(() -> {
                        if (seq != loadSeq || !active) return;
                        currentResolution = res;
                        if (!res.title.isEmpty()) activeTitle = res.title;
                        titleLabel.setText(activeTitle);
                        initDefaultTrackIndices(res);
                        updateActionBars(res);
                        startExoPlayerWithCatalog(res, 0, null, 0L, seq, currentIsRemoteSync, false);
                    });
                } catch (Throwable ex) {
                    Log.e(TAG, "Room resolve-catalog failed: " + normUrl, ex);
                    mainHandler.post(() -> {
                        if (seq != loadSeq || !active) return;
                        showError("Bu içerik şu anda oynatılamıyor.\nLütfen tekrar deneyin.");
                    });
                }
            });
            return;
        }

        JSONObject mediaObj = rawMedia != null ? rawMedia : new JSONObject();
        try {
            if (!mediaObj.has("url") || mediaObj.optString("url", "").isEmpty()) mediaObj.put("url", normUrl);
            if (!mediaObj.has("title") && !activeTitle.isEmpty()) mediaObj.put("title", activeTitle);
            if (!mediaObj.has("provider") && provider != null && !provider.isEmpty()) mediaObj.put("provider", provider);
            if (!mediaObj.has("poster") && poster != null && !poster.isEmpty()) mediaObj.put("poster", poster);
            if (!mediaObj.has("streamType") && streamType != null && !streamType.isEmpty()) mediaObj.put("streamType", streamType);
        } catch (Exception ignored) {}

        final WatchlivoCatalogResolver.CatalogResolution res = WatchlivoCatalogResolver.parseResolutionJson(
            mediaObj,
            (provider != null && !provider.isEmpty()) ? provider : "netflix",
            normUrl,
            activeTitle,
            "",
            poster
        );
        if (res.primaryUrl.isEmpty()) res.primaryUrl = normUrl;

        mainHandler.post(() -> {
            if (seq != loadSeq || !active) return;
            currentResolution = res;
            initDefaultTrackIndices(res);
            updateActionBars(res);
            startExoPlayerWithCatalog(res, 0, null, 0L, seq, true, false);
        });
    }

    private void initDefaultTrackIndices(WatchlivoCatalogResolver.CatalogResolution res) {
        selectedAudioIdx = 0;
        if (res != null && !res.audioTracks.isEmpty()) {
            for (int i = 0; i < res.audioTracks.size(); i++) {
                if (res.primaryUrl != null && res.primaryUrl.equals(res.audioTracks.get(i).url)) {
                    selectedAudioIdx = i;
                    break;
                }
            }
        }
        selectedSubIdx = -1;
        if (res != null && !res.subtitleTracks.isEmpty()) {
            for (int i = 0; i < res.subtitleTracks.size(); i++) {
                if ("tr".equalsIgnoreCase(res.subtitleTracks.get(i).lang)) {
                    selectedSubIdx = i;
                    break;
                }
            }
        }
    }

    private void startExoPlayerWithCatalog(
        final WatchlivoCatalogResolver.CatalogResolution res,
        final int serverIdx,
        final String explicitUrl,
        final long resumePosMs,
        final int seq,
        final boolean isRemoteSync,
        final boolean forceProgressive
    ) {
        if (seq != loadSeq || !active || res == null) return;
        releaseExoPlayerOnly();

        String targetUrl = explicitUrl;
        String targetType = res.streamType;
        if (targetUrl == null || targetUrl.isEmpty()) {
            if (serverIdx >= 0 && serverIdx < res.servers.size()) {
                WatchlivoCatalogResolver.StreamServer srv = res.servers.get(serverIdx);
                targetUrl = srv.url;
                targetType = srv.streamType;
            } else {
                targetUrl = res.primaryUrl;
            }
        }
        final String playUrl = WatchlivoCatalogResolver.normalizeWatchlivoUrl(targetUrl);
        if (playUrl.isEmpty()) {
            showError("Bu içerik şu anda oynatılamıyor.");
            return;
        }

        currentResolution = res;
        currentServerIdx = serverIdx;
        currentExplicitUrl = explicitUrl;
        currentIsRemoteSync = isRemoteSync;

        final String lowerUrl = playUrl.toLowerCase(Locale.ROOT);
        final boolean isMp4 = forceProgressive
            || "mp4".equalsIgnoreCase(targetType)
            || lowerUrl.contains(".mp4")
            || lowerUrl.contains(".webm")
            || lowerUrl.contains(".mkv")
            || lowerUrl.contains("/api/rave/stream-proxy")
            || lowerUrl.contains("/api/rave/stream_chunk");
        final boolean isHls = !isMp4 && ("hls".equalsIgnoreCase(targetType)
            || lowerUrl.contains(".m3u8")
            || lowerUrl.contains("/api/rave/stream?")
            || lowerUrl.contains("/api/rave/stream-manifest")
            || lowerUrl.contains("/api/rave/stream_manifest")
            || lowerUrl.contains("/api/rave/hls-proxy"));

        showLoading(serverIdx > 0 ? "Alternatif kaynak deneniyor..." : "Yayın başlatılıyor...");

        Map<String, String> headers = new HashMap<>();
        headers.put("Referer", WatchlivoCatalogResolver.WATCHLIVO_ORIGIN + "/");
        if (authProvider != null) {
            String tok = authProvider.getEdgeToken(false);
            if (tok != null && !tok.isEmpty()) headers.put("X-Watchlivo-Token", tok);
        }

        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
            .setUserAgent(ANDROID_UA)
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15000)
            .setReadTimeoutMs(20000)
            .setDefaultRequestProperties(headers);

        MediaItem.Builder mb = new MediaItem.Builder().setUri(Uri.parse(playUrl));
        if (isHls) {
            mb.setMimeType(MimeTypes.APPLICATION_M3U8);
        }

        if (!res.subtitleTracks.isEmpty()) {
            List<MediaItem.SubtitleConfiguration> subConfigs = new ArrayList<>();
            boolean defaultSet = false;
            for (WatchlivoCatalogResolver.SubtitleOption sub : res.subtitleTracks) {
                if (sub.url == null || sub.url.isEmpty()) continue;
                String lang = (sub.lang != null && !sub.lang.isEmpty()) ? sub.lang : "tr";
                MediaItem.SubtitleConfiguration.Builder sb = new MediaItem.SubtitleConfiguration.Builder(Uri.parse(sub.url))
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLanguage(lang)
                    .setLabel(sub.label != null && !sub.label.isEmpty() ? sub.label : lang.toUpperCase(Locale.ROOT));
                if (!defaultSet && "tr".equalsIgnoreCase(lang)) {
                    sb.setSelectionFlags(C.SELECTION_FLAG_DEFAULT);
                    defaultSet = true;
                }
                subConfigs.add(sb.build());
            }
            if (!subConfigs.isEmpty()) {
                mb.setSubtitleConfigurations(subConfigs);
            }
        }

        exoPlayer = new ExoPlayer.Builder(getContext())
            .setMediaSourceFactory(new DefaultMediaSourceFactory(httpFactory))
            .build();
        exoPlayer.setTrackSelectionParameters(
            new TrackSelectionParameters.Builder(getContext())
                .setPreferredAudioLanguages("tr", "en")
                .setPreferredTextLanguages("tr", "en")
                .build()
        );
        exoPlayer.setVolume(muted ? 0f : savedVolume);

        exoPlayer.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (seq != loadSeq || !active) return;
                if (playbackState == Player.STATE_READY) {
                    Log.i(TAG, "ExoPlayer STATE_READY! dur=" + (exoPlayer != null ? exoPlayer.getDuration() : -1) + "ms");
                    hideOverlay();
                    applySubtitleSelection(selectedSubIdx);
                    if (notifiedInitialSyncSeq != seq) {
                        notifiedInitialSyncSeq = seq;
                        if (syncListener != null) syncListener.onPlayerReadyForInitialSync();
                    }
                    if (!currentIsRemoteSync && notifiedResolveSeq != seq) {
                        notifiedResolveSeq = seq;
                        if (syncListener != null) {
                            syncListener.onCatalogResolved(res, playUrl);
                            syncListener.onTitleResolved(activeTitle, playUrl);
                        }
                    }
                } else if (playbackState == Player.STATE_BUFFERING && statusOverlay.getVisibility() == View.VISIBLE && errorActionsRow.getVisibility() != View.VISIBLE) {
                    showLoading("Video tamponlanıyor...");
                }
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                if (!canControlPlayback || System.currentTimeMillis() < suppressEventUntilMs) return;
                if (syncListener != null && exoPlayer != null && exoPlayer.getPlaybackState() == Player.STATE_READY) {
                    syncListener.onPlaybackEvent(isPlaying ? "play" : "pause", getCurrentTimeSec(), !isPlaying);
                }
            }

            @Override
            public void onPositionDiscontinuity(Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
                if (!canControlPlayback) return;
                if (reason == Player.DISCONTINUITY_REASON_SEEK && System.currentTimeMillis() >= suppressEventUntilMs) {
                    if (syncListener != null) {
                        syncListener.onPlaybackEvent("seek", newPosition.positionMs / 1000.0, isPaused());
                    }
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (seq != loadSeq || !active) return;
                Log.e(TAG, "ExoPlayer PlaybackException: " + error.getErrorCodeName(), error);
                long curPos = exoPlayer != null ? Math.max(resumePosMs, exoPlayer.getCurrentPosition()) : resumePosMs;
                if (isHls && !forceProgressive && error.errorCode == PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED) {
                    Log.w(TAG, "Manifest malformed under HLS mode; retrying exact URL as progressive stream");
                    startExoPlayerWithCatalog(res, serverIdx, explicitUrl, curPos, seq, currentIsRemoteSync, true);
                    return;
                }
                if (currentExplicitUrl == null && currentServerIdx + 1 < res.servers.size()) {
                    Log.w(TAG, "Failing over to backup server idx=" + (currentServerIdx + 1));
                    startExoPlayerWithCatalog(res, currentServerIdx + 1, null, curPos, seq, currentIsRemoteSync, false);
                    return;
                }
                String friendlyErr;
                switch (error.errorCode) {
                    case PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT:
                        friendlyErr = "Akış sunucusu zaman aşımına uğradı.\nBağlantını kontrol edip tekrar dene.";
                        break;
                    case PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED:
                    case PlaybackException.ERROR_CODE_IO_UNSPECIFIED:
                        friendlyErr = "Sunucuya bağlanılamadı.\nİnternet veya VPN ayarlarını kontrol et.";
                        break;
                    case PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS:
                    case PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND:
                        friendlyErr = "Video kaynağı şu an erişilebilir değil (HTTP).\nAlternatif kaynakları deneyebilirsin.";
                        break;
                    case PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED:
                    case PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED:
                    case PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED:
                        friendlyErr = "Video formatı veya akış listesi çözümlenemedi.";
                        break;
                    case PlaybackException.ERROR_CODE_DECODER_INIT_FAILED:
                    case PlaybackException.ERROR_CODE_DECODING_FAILED:
                        friendlyErr = "Cihaz video çözücüsü bu akışı oynatamadı.";
                        break;
                    case PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED:
                    case PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED:
                    case PlaybackException.ERROR_CODE_DRM_SCHEME_UNSUPPORTED:
                        friendlyErr = "DRM koruma lisansı doğrulanamadı.";
                        break;
                    default:
                        friendlyErr = "Video oynatılamadı (" + error.getErrorCodeName() + ").\nLütfen tekrar deneyin.";
                        break;
                }
                showError(friendlyErr);
            }
        });

        wrappedPlayer = new PermissionAwarePlayer(exoPlayer);
        playerView.setPlayer(wrappedPlayer);
        View timeBar = playerView.findViewById(androidx.media3.ui.R.id.exo_progress);
        if (timeBar != null) {
            timeBar.setEnabled(canControlPlayback);
            timeBar.setAlpha(canControlPlayback ? 1.0f : 0.65f);
        }

        exoPlayer.setMediaItem(mb.build());
        if (resumePosMs > 0) {
            exoPlayer.seekTo(resumePosMs);
        }
        exoPlayer.prepare();
        exoPlayer.setPlayWhenReady(true);
    }

    private void updateActionBars(WatchlivoCatalogResolver.CatalogResolution res) {
        camToggleBtn.setVisibility(inRoom ? View.VISIBLE : View.GONE);
        roomToolsBtn.setVisibility(inRoom ? View.VISIBLE : View.GONE);

        boolean isTv = (res != null && "tv".equals(res.mediaType));
        episodesBarBtn.setVisibility((isTv && canControlPlayback) ? View.VISIBLE : View.GONE);
        nextEpBarBtn.setVisibility((isTv && canControlPlayback) ? View.VISIBLE : View.GONE);
        audioSubBarBtn.setVisibility(res != null ? View.VISIBLE : View.GONE);
        speedBarBtn.setVisibility(canControlPlayback ? View.VISIBLE : View.GONE);
        syncBarsVisibility();
    }

    private void openNetflixEpisodesSheet() {
        if (!canControlPlayback) {
            notifyViewerLocked();
            return;
        }
        final WatchlivoCatalogResolver.CatalogResolution res = currentResolution;
        if (res == null || !"tv".equals(res.mediaType)) return;
        final String baseTitle = !res.originalTitle.isEmpty() ? res.originalTitle : (!res.seriesTitle.isEmpty() ? res.seriesTitle : res.title);
        WatchlivoSheets.showNetflixEpisodesSheet(
            getContext(),
            !res.seriesTitle.isEmpty() ? res.seriesTitle : res.title,
            res.season,
            res.episode,
            (seasonNum, cb) -> netPool.execute(() -> {
                JSONObject data = null;
                try {
                    data = catalogResolver.fetchSeasons(res.tmdbId, baseTitle, res.provider, seasonNum);
                } catch (Exception e) {
                    Log.w(TAG, "fetchSeasons failed", e);
                }
                final JSONObject finalData = data;
                mainHandler.post(() -> cb.onResult(finalData));
            }),
            (seasonNum, episodeNum) -> switchEpisode(res, seasonNum, episodeNum)
        );
    }

    private void openNetflixAudioSubSheet() {
        final WatchlivoCatalogResolver.CatalogResolution res = currentResolution;
        if (res == null) return;
        WatchlivoSheets.showNetflixAudioSubSheet(
            getContext(),
            res.audioTracks,
            selectedAudioIdx,
            res.subtitleTracks,
            selectedSubIdx,
            audioIdx -> {
                if (audioIdx < 0 || audioIdx >= res.audioTracks.size()) return;
                selectedAudioIdx = audioIdx;
                WatchlivoCatalogResolver.AudioOption opt = res.audioTracks.get(audioIdx);
                long pos = exoPlayer != null ? Math.max(0L, exoPlayer.getCurrentPosition()) : 0L;
                final int seq = ++loadSeq;
                notifiedResolveSeq = seq;
                startExoPlayerWithCatalog(res, currentServerIdx, opt.url, pos, seq, currentIsRemoteSync, false);
            },
            subIdx -> {
                selectedSubIdx = subIdx;
                applySubtitleSelection(subIdx);
            }
        );
    }

    private void applySubtitleSelection(int subIdx) {
        if (exoPlayer == null) return;
        TrackSelectionParameters.Builder pb = exoPlayer.getTrackSelectionParameters().buildUpon();
        if (subIdx < 0 || currentResolution == null || subIdx >= currentResolution.subtitleTracks.size()) {
            pb.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).clearOverridesOfType(C.TRACK_TYPE_TEXT);
            exoPlayer.setTrackSelectionParameters(pb.build());
            return;
        }
        WatchlivoCatalogResolver.SubtitleOption target = currentResolution.subtitleTracks.get(subIdx);
        Tracks tracks = exoPlayer.getCurrentTracks();
        List<Tracks.Group> textGroups = new ArrayList<>();
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() == C.TRACK_TYPE_TEXT) textGroups.add(g);
        }

        Tracks.Group matchedGroup = null;
        int matchedTrackIdx = -1;
        int flatCursor = 0;
        for (Tracks.Group g : textGroups) {
            for (int ti = 0; ti < g.length; ti++) {
                String gLabel = g.getTrackFormat(ti).label != null ? g.getTrackFormat(ti).label : "";
                if (target.label != null && target.label.equals(gLabel)) {
                    matchedGroup = g;
                    matchedTrackIdx = ti;
                    break;
                }
                if (flatCursor == subIdx && matchedGroup == null) {
                    matchedGroup = g;
                    matchedTrackIdx = ti;
                }
                flatCursor++;
            }
            if (matchedGroup != null && target.label != null && target.label.equals(matchedGroup.getTrackFormat(matchedTrackIdx).label)) {
                break;
            }
        }

        pb.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).clearOverridesOfType(C.TRACK_TYPE_TEXT);
        if (matchedGroup != null && matchedTrackIdx >= 0) {
            pb.setOverrideForType(new TrackSelectionOverride(matchedGroup.getMediaTrackGroup(), matchedTrackIdx));
        }
        exoPlayer.setTrackSelectionParameters(pb.build());
    }

    private void openNetflixSpeedSheet() {
        if (!canControlPlayback) {
            notifyViewerLocked();
            return;
        }
        WatchlivoSheets.showNetflixSpeedSheet(getContext(), getPlaybackSpeed(), speed -> {
            controlVideo("rate", speed, true);
            if (syncListener != null) syncListener.onSpeedChanged(speed);
        });
    }

    private void switchEpisode(WatchlivoCatalogResolver.CatalogResolution res, int season, int episode) {
        if (!canControlPlayback) {
            notifyViewerLocked();
            return;
        }
        WatchlivoCatalogResolver.CatalogRequest nextReq = new WatchlivoCatalogResolver.CatalogRequest();
        nextReq.provider = res.provider;
        nextReq.watchUrl = res.originalWatchUrl;
        nextReq.titleHint = !res.originalTitle.isEmpty() ? res.originalTitle : (!res.seriesTitle.isEmpty() ? res.seriesTitle : res.title);
        nextReq.mediaTypeHint = "tv";
        nextReq.seasonHint = Math.max(1, season);
        nextReq.episodeHint = Math.max(1, episode);
        nextReq.yearHint = res.year;
        nextReq.posterHint = res.poster;
        nextReq.fromRoomSync = false;
        loadCatalogTitle(nextReq);
    }

    public void applyRemotePlaybackSpeed(float speed) {
        mainHandler.post(() -> {
            if (exoPlayer == null) return;
            float clamped = Math.max(0.5f, Math.min(2.0f, speed));
            if (Math.abs(exoPlayer.getPlaybackParameters().speed - clamped) > 0.01f) {
                exoPlayer.setPlaybackSpeed(clamped);
            }
        });
    }

    public void controlVideo(String action, double value, boolean hasValue) {
        mainHandler.post(() -> {
            if (exoPlayer == null) return;
            suppressEventUntilMs = System.currentTimeMillis() + 900;
            if ("play".equals(action)) {
                exoPlayer.setPlayWhenReady(true);
            } else if ("pause".equals(action)) {
                exoPlayer.setPlayWhenReady(false);
            } else if ("toggle".equals(action)) {
                exoPlayer.setPlayWhenReady(!exoPlayer.getPlayWhenReady());
            } else if ("seek".equals(action) && hasValue) {
                exoPlayer.seekTo(Math.max(0L, Math.round(value * 1000.0)));
            } else if ("skip".equals(action) && hasValue) {
                exoPlayer.seekTo(Math.max(0L, exoPlayer.getCurrentPosition() + Math.round(value * 1000.0)));
            } else if ("rate".equals(action) && hasValue) {
                float r = (float) Math.max(0.5, Math.min(2.0, value));
                exoPlayer.setPlaybackSpeed(r);
            } else if ("mute".equals(action)) {
                muted = !muted;
                exoPlayer.setVolume(muted ? 0f : savedVolume);
            } else if ("volume".equals(action) && hasValue) {
                savedVolume = (float) Math.max(0.0, Math.min(1.0, value));
                muted = savedVolume <= 0.001f;
                exoPlayer.setVolume(savedVolume);
            }
        });
    }

    public void stopAndHide() {
        loadSeq++;
        active = false;
        activeMovieId = 0;
        currentResolution = null;
        currentExplicitUrl = null;
        mainHandler.post(() -> {
            releaseExoPlayerOnly();
            if (reactionLayer != null) reactionLayer.removeAllViews();
            netflixBar.setVisibility(View.GONE);
            setVisibility(View.GONE);
            if (syncListener != null) syncListener.onNativePlayerActiveChanged(false);
        });
    }

    public void destroy() {
        loadSeq++;
        active = false;
        releaseExoPlayerOnly();
        netPool.execute(mslClient::close);
    }

    private void releaseExoPlayerOnly() {
        if (exoPlayer != null) {
            try {
                playerView.setPlayer(null);
                exoPlayer.release();
            } catch (Throwable ignored) {}
            exoPlayer = null;
            wrappedPlayer = null;
        }
    }

    private void showLoading(String msg) {
        statusOverlay.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.VISIBLE);
        errorActionsRow.setVisibility(View.GONE);
        statusText.setText(msg);
        syncBarsVisibility();
    }

    private void showError(String msg) {
        statusOverlay.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        errorActionsRow.setVisibility(View.VISIBLE);
        statusText.setText(msg);
        syncBarsVisibility();
    }

    private void hideOverlay() {
        statusOverlay.setVisibility(View.GONE);
        playerView.showController();
        controllerVisible = true;
        syncBarsVisibility();
    }

    private LinearLayout makeIconPillButton(Context ctx, int iconRes, String text, int bgColor, int fgColor) {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.HORIZONTAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(9), dp(5), text.isEmpty() ? dp(9) : dp(11), dp(5));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(99));
        bg.setStroke(dp(1), Color.parseColor("#24FFFFFF"));
        box.setBackground(bg);

        ImageView iv = new ImageView(ctx);
        iv.setImageResource(iconRes);
        iv.setColorFilter(fgColor, PorterDuff.Mode.SRC_IN);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(dp(16), dp(16));
        if (!text.isEmpty()) ilp.setMarginEnd(dp(5));
        box.addView(iv, ilp);

        if (!text.isEmpty()) {
            TextView tv = new TextView(ctx);
            tv.setText(text);
            tv.setTextColor(fgColor);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            tv.setTypeface(Typeface.DEFAULT_BOLD);
            tv.setSingleLine(true);
            box.addView(tv);
        }
        return box;
    }

    private LinearLayout makeNetflixStripBtn(Context ctx, int iconRes, String label) {
        LinearLayout item = new LinearLayout(ctx);
        item.setOrientation(LinearLayout.HORIZONTAL);
        item.setGravity(Gravity.CENTER_VERTICAL);
        item.setPadding(dp(7), dp(4), dp(7), dp(4));

        ImageView iv = new ImageView(ctx);
        iv.setImageResource(iconRes);
        iv.setColorFilter(Color.WHITE, PorterDuff.Mode.SRC_IN);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(dp(14), dp(14));
        ilp.setMarginEnd(dp(4));
        item.addView(iv, ilp);

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setSingleLine(true);
        item.addView(tv);
        return item;
    }

    private TextView makePillButton(Context ctx, String text, int bgColor, int fgColor) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextColor(fgColor);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setSingleLine(true);
        tv.setPadding(dp(12), dp(7), dp(12), dp(7));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(99));
        tv.setBackground(bg);
        return tv;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
