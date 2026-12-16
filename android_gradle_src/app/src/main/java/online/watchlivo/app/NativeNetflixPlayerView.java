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
import androidx.media3.common.Format;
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
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.dash.manifest.DashManifest;
import androidx.media3.exoplayer.dash.manifest.DashManifestParser;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.ExoMediaDrm;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.MediaDrmCallback;
import androidx.media3.exoplayer.drm.MediaDrmCallbackException;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter;
import androidx.media3.ui.CaptionStyleCompat;
import androidx.media3.ui.PlayerView;
import androidx.media3.ui.SubtitleView;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
    private final LinearLayout prevEpBarBtn;
    private final LinearLayout nextEpBarBtn;
    private final LinearLayout audioSubBarBtn;
    private final LinearLayout qualityBarBtn;
    private final TextView qualityBarLabel;
    private final LinearLayout speedBarBtn;
    private final LinearLayout statusOverlay;
    private final ProgressBar spinner;
    private final TextView statusText;
    private final LinearLayout errorActionsRow;
    private final TextView fallbackWebBtn;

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
    private volatile int selectedQualityIdx = -1;
    private volatile double subOffsetSec = 0.0;
    private volatile int subLoadSeq = 0;
    private volatile File activeVerifiedSubFile = null;
    private volatile String activeVerifiedSubLabel = "";
    private volatile String activeVerifiedSubLang = "tr";

    private volatile WatchlivoCatalogResolver.CatalogRequest lastCatalogRequest;
    private volatile WatchlivoCatalogResolver.CatalogResolution currentResolution;
    private volatile int currentServerIdx = 0;
    private volatile String currentExplicitUrl = null;
    private volatile boolean currentIsRemoteSync = false;
    private volatile boolean nativeMslMode = false;
    private volatile String activeNetflixCookieHeader = "";
    private volatile boolean lastErrorNeedsRelogin = false;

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
        SubtitleView subView = playerView.getSubtitleView();
        if (subView != null) {
            subView.setApplyEmbeddedStyles(false);
            subView.setApplyEmbeddedFontSizes(false);
            subView.setStyle(new CaptionStyleCompat(
                Color.WHITE,
                Color.argb(195, 6, 8, 14),
                Color.TRANSPARENT,
                CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW,
                Color.BLACK,
                Typeface.DEFAULT_BOLD
            ));
            subView.setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * 0.92f);
            subView.setBottomPaddingFraction(0.11f);
        }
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

        prevEpBarBtn = makeNetflixStripBtn(ctx, R.drawable.ic_wl_back, "Önceki");
        prevEpBarBtn.setOnClickListener(v -> {
            WatchlivoCatalogResolver.CatalogResolution res = currentResolution;
            if (res != null && "tv".equals(res.mediaType)) {
                int prevS = res.episode > 1 ? res.season : Math.max(1, res.season - 1);
                int prevE = res.episode > 1 ? res.episode - 1 : 1;
                if (res.season > 1 || res.episode > 1) switchEpisode(res, prevS, prevE);
            }
        });
        netflixBar.addView(prevEpBarBtn);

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

        qualityBarBtn = makeNetflixStripBtn(ctx, R.drawable.ic_wl_room, "HD");
        qualityBarLabel = (TextView) qualityBarBtn.getChildAt(1);
        qualityBarBtn.setOnClickListener(v -> openNetflixQualityServerSheet());
        netflixBar.addView(qualityBarBtn);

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
            if (nativeMslMode && activeMovieId > 0) {
                loadNetflixOfficialMsl(activeMovieId, activeWatchUrl, activeTitle, activeNetflixCookieHeader, currentIsRemoteSync);
            } else if (lastCatalogRequest != null) {
                loadCatalogTitle(lastCatalogRequest);
            } else if (activeMovieId > 0) {
                loadNetflixTitle(activeMovieId, activeWatchUrl, activeTitle);
            }
        });
        errorActionsRow.addView(retryBtn);

        View sp1 = new View(ctx);
        errorActionsRow.addView(sp1, new LinearLayout.LayoutParams(dp(8), 1));

        fallbackWebBtn = makePillButton(ctx, "Web'de Aç", Color.argb(230, 32, 92, 198), Color.WHITE);
        fallbackWebBtn.setVisibility(View.GONE);
        fallbackWebBtn.setOnClickListener(v -> {
            if (lastErrorNeedsRelogin) {
                stopAndHide();
                if (syncListener != null) syncListener.onReloginRequested();
            } else {
                String targetUrl = activeWatchUrl;
                stopAndHide();
                if (syncListener != null) syncListener.onFallbackWebRequested(targetUrl);
            }
        });
        errorActionsRow.addView(fallbackWebBtn);

        View sp2 = new View(ctx);
        errorActionsRow.addView(sp2, new LinearLayout.LayoutParams(dp(8), 1));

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
        boolean showBar = (noOverlay && (currentResolution != null || nativeMslMode) && controllerVisible);
        netflixBar.setVisibility(showBar ? View.VISIBLE : View.GONE);
        SubtitleView subView = playerView.getSubtitleView();
        if (subView != null) {
            subView.setBottomPaddingFraction(controllerVisible ? 0.27f : 0.11f);
        }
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
        loadNetflixOfficialMsl(movieId, watchUrl, titleHint, activeNetflixCookieHeader, false);
    }

    public void loadNetflixOfficialMsl(
        final long movieId,
        final String watchUrl,
        final String titleHint,
        final String cookieHeader,
        final boolean fromRoomSync
    ) {
        if (movieId <= 0) return;
        final int seq = ++loadSeq;
        notifiedResolveSeq = -1;
        notifiedInitialSyncSeq = -1;
        lastCatalogRequest = null;
        currentResolution = null;
        nativeMslMode = true;
        lastErrorNeedsRelogin = false;
        active = true;
        activeMovieId = movieId;
        activeWatchUrl = (watchUrl != null && !watchUrl.isEmpty())
            ? watchUrl
            : ("https://www.netflix.com/watch/" + movieId);
        if (cookieHeader != null) activeNetflixCookieHeader = cookieHeader;
        String cleanedHint = WatchlivoCatalogResolver.cleanPlatformTitle(titleHint);
        activeTitle = !cleanedHint.isEmpty() ? cleanedHint : "Netflix";
        currentIsRemoteSync = fromRoomSync;

        mainHandler.post(() -> {
            setVisibility(View.VISIBLE);
            if (syncListener != null) syncListener.onNativePlayerActiveChanged(true);
            titleLabel.setText(activeTitle);
            selectedAudioIdx = 0;
            selectedSubIdx = -1;
            updateActionBars(null);
            showLoading("Netflix hesabınla bağlanılıyor...");
            releaseExoPlayerOnly();
        });

        netPool.execute(() -> {
            try {
                mslClient.setSessionCookies(activeNetflixCookieHeader);
                org.json.JSONObject manifest = mslClient.fetchLicensedManifest(movieId);
                if (seq != loadSeq || !active) return;
                String mpdXml = NetflixDashBuilder.buildMpdXml(manifest);
                DashManifest dashManifest = new DashManifestParser().parse(
                    Uri.parse(activeWatchUrl),
                    new ByteArrayInputStream(mpdXml.getBytes(StandardCharsets.UTF_8))
                );
                mainHandler.post(() -> {
                    if (seq != loadSeq || !active) return;
                    startExoPlayerWithNetflixMsl(dashManifest, movieId, seq, fromRoomSync);
                });
            } catch (Throwable ex) {
                Log.e(TAG, "Netflix official MSL playback failed movieId=" + movieId, ex);
                if (seq != loadSeq || !active) return;
                String errCode = (ex instanceof NetflixMslClient.MslException)
                    ? ((NetflixMslClient.MslException) ex).code : "";
                String msg = ex.getMessage() != null ? ex.getMessage() : "";
                String lowerMsg = msg.toLowerCase(Locale.ROOT);
                boolean needsLogin = "NO_COOKIES".equals(errCode)
                    || "205064".equals(errCode)
                    || "1044".equals(errCode)
                    || lowerMsg.contains("oturum")
                    || lowerMsg.contains("cookie")
                    || lowerMsg.contains("login");
                lastErrorNeedsRelogin = needsLogin;
                final String userMsg = needsLogin
                    ? "Netflix oturumu bulunamadı veya süresi doldu.\nLütfen kendi Netflix hesabınla tekrar giriş yap."
                    : ("Netflix akışı başlatılamadı" + (!errCode.isEmpty() ? (" (" + errCode + ")") : "") + ".\nTekrar deneyebilir veya Web oynatıcıda açabilirsin.");
                mainHandler.post(() -> {
                    if (seq != loadSeq || !active) return;
                    showError(userMsg);
                });
            }
        });
    }

    private void startExoPlayerWithNetflixMsl(
        final DashManifest dashManifest,
        final long movieId,
        final int seq,
        final boolean isRemoteSync
    ) {
        if (seq != loadSeq || !active || dashManifest == null) return;
        releaseExoPlayerOnly();
        currentIsRemoteSync = isRemoteSync;
        selectedQualityIdx = -1;
        showLoading("Netflix Widevine akışı başlatılıyor...");

        MediaDrmCallback drmCallback = new MediaDrmCallback() {
            @Override
            public byte[] executeProvisionRequest(UUID uuid, ExoMediaDrm.ProvisionRequest request) throws MediaDrmCallbackException {
                String defUrl = request.getDefaultUrl();
                String signed = new String(request.getData(), StandardCharsets.UTF_8);
                String targetUrl = defUrl + (defUrl.contains("?") ? "&" : "?") + "signedRequest=" + signed;
                Uri uri = Uri.parse(targetUrl);
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(targetUrl).openConnection();
                    conn.setRequestMethod("POST");
                    conn.setDoOutput(true);
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(10000);
                    conn.setRequestProperty("Content-Type", "application/octet-stream");
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(request.getData());
                    }
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        throw new RuntimeException("Provision HTTP " + code);
                    }
                    try (InputStream is = conn.getInputStream()) {
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
                        return baos.toByteArray();
                    }
                } catch (Throwable t) {
                    throw new MediaDrmCallbackException(new DataSpec(uri), uri, Collections.emptyMap(), 0L, t);
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }

            @Override
            public byte[] executeKeyRequest(UUID uuid, ExoMediaDrm.KeyRequest request) throws MediaDrmCallbackException {
                Uri uri = Uri.parse(activeWatchUrl);
                try {
                    return mslClient.requestLicense(request.getData(), null);
                } catch (Throwable t) {
                    throw new MediaDrmCallbackException(new DataSpec(uri), uri, Collections.emptyMap(), 0L, t);
                }
            }
        };

        DefaultDrmSessionManager drmManager = new DefaultDrmSessionManager.Builder()
            .setUuidAndExoMediaDrmProvider(C.WIDEVINE_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
            .setMultiSession(true)
            .build(drmCallback);

        NetflixCdnDataSource.Factory cdnFactory = new NetflixCdnDataSource.Factory(mslClient.getDesktopUa(), 15000, 20000);
        DashMediaSource mediaSource = new DashMediaSource.Factory(cdnFactory)
            .setDrmSessionManagerProvider(mediaItem -> drmManager)
            .createMediaSource(dashManifest);

        DefaultBandwidthMeter bwMeter = new DefaultBandwidthMeter.Builder(getContext())
            .setInitialBitrateEstimate(15_000_000L)
            .build();

        exoPlayer = new ExoPlayer.Builder(getContext())
            .setBandwidthMeter(bwMeter)
            .build();
        exoPlayer.setTrackSelectionParameters(
            new TrackSelectionParameters.Builder(getContext())
                .setMaxVideoSize(3840, 2160)
                .setPreferredAudioLanguages("tr", "en")
                .setPreferredTextLanguages("tr", "en")
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .build()
        );
        exoPlayer.setVolume(muted ? 0f : savedVolume);

        exoPlayer.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (seq != loadSeq || !active) return;
                if (playbackState == Player.STATE_READY) {
                    Log.i(TAG, "Netflix MSL ExoPlayer STATE_READY! movieId=" + movieId + " dur=" + (exoPlayer != null ? exoPlayer.getDuration() : -1) + "ms");
                    hideOverlay();
                    updateQualityLabel();
                    updateActionBars(null);
                    if (notifiedInitialSyncSeq != seq) {
                        notifiedInitialSyncSeq = seq;
                        if (syncListener != null) syncListener.onPlayerReadyForInitialSync();
                    }
                    if (!currentIsRemoteSync && notifiedResolveSeq != seq) {
                        notifiedResolveSeq = seq;
                        if (syncListener != null) {
                            syncListener.onTitleResolved(activeTitle, activeWatchUrl);
                        }
                    }
                } else if (playbackState == Player.STATE_BUFFERING && statusOverlay.getVisibility() == View.VISIBLE && errorActionsRow.getVisibility() != View.VISIBLE) {
                    showLoading("Netflix akışı tamponlanıyor...");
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
            public void onTracksChanged(Tracks tracks) {
                if (seq != loadSeq || !active) return;
                updateQualityLabel();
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
                Log.e(TAG, "Netflix MSL ExoPlayer error: " + error.getErrorCodeName(), error);
                lastErrorNeedsRelogin = (error.errorCode == PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED);
                String msg = (error.errorCode == PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED
                    || error.errorCode == PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED
                    || error.errorCode == PlaybackException.ERROR_CODE_DRM_SCHEME_UNSUPPORTED)
                    ? "Netflix Widevine DRM lisansı alınamadı.\nTekrar deneyebilir veya tekrar giriş yapabilirsin."
                    : ("Netflix akışı oynatılamadı (" + error.getErrorCodeName() + ").\nTekrar deneyebilir veya tekrar giriş yapabilirsin.");
                showError(msg);
            }
        });

        wrappedPlayer = new PermissionAwarePlayer(exoPlayer);
        playerView.setPlayer(wrappedPlayer);
        View timeBar = playerView.findViewById(androidx.media3.ui.R.id.exo_progress);
        if (timeBar != null) {
            timeBar.setEnabled(canControlPlayback);
            timeBar.setAlpha(canControlPlayback ? 1.0f : 0.65f);
        }

        exoPlayer.setMediaSource(mediaSource);
        exoPlayer.prepare();
        exoPlayer.setPlayWhenReady(true);
    }

    public void loadCatalogTitle(final WatchlivoCatalogResolver.CatalogRequest req) {
        if (req == null) return;
        final int seq = ++loadSeq;
        notifiedResolveSeq = -1;
        notifiedInitialSyncSeq = -1;
        nativeMslMode = false;
        lastErrorNeedsRelogin = false;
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
        nativeMslMode = false;
        lastErrorNeedsRelogin = false;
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
        selectedQualityIdx = -1;
        activeVerifiedSubFile = null;
        subOffsetSec = 0.0;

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

        DefaultBandwidthMeter bwMeter = new DefaultBandwidthMeter.Builder(getContext())
            .setInitialBitrateEstimate(15_000_000L)
            .build();

        exoPlayer = new ExoPlayer.Builder(getContext())
            .setMediaSourceFactory(new DefaultMediaSourceFactory(httpFactory))
            .setBandwidthMeter(bwMeter)
            .build();
        exoPlayer.setTrackSelectionParameters(
            new TrackSelectionParameters.Builder(getContext())
                .setMaxVideoSize(1920, 1080)
                .setPreferredAudioLanguages("tr", "en")
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .build()
        );
        exoPlayer.setVolume(muted ? 0f : savedVolume);

        if (selectedSubIdx >= 0 && !res.subtitleTracks.isEmpty()) {
            fetchAndVerifySubtitleAsync(res, selectedSubIdx, 0.0, seq, false);
        }

        exoPlayer.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (seq != loadSeq || !active) return;
                if (playbackState == Player.STATE_READY) {
                    Log.i(TAG, "ExoPlayer STATE_READY! dur=" + (exoPlayer != null ? exoPlayer.getDuration() : -1) + "ms");
                    hideOverlay();
                    updateQualityLabel();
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
            public void onTracksChanged(Tracks tracks) {
                if (seq != loadSeq || !active) return;
                updateQualityLabel();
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

        if (nativeMslMode) {
            episodesBarBtn.setVisibility(View.GONE);
            prevEpBarBtn.setVisibility(View.GONE);
            nextEpBarBtn.setVisibility(View.GONE);
            audioSubBarBtn.setVisibility(View.VISIBLE);
            qualityBarBtn.setVisibility(View.VISIBLE);
            speedBarBtn.setVisibility(canControlPlayback ? View.VISIBLE : View.GONE);
            syncBarsVisibility();
            return;
        }

        boolean isTv = (res != null && "tv".equals(res.mediaType));
        boolean canPrev = isTv && canControlPlayback && (res.season > 1 || res.episode > 1);
        episodesBarBtn.setVisibility((isTv && canControlPlayback) ? View.VISIBLE : View.GONE);
        prevEpBarBtn.setVisibility(canPrev ? View.VISIBLE : View.GONE);
        nextEpBarBtn.setVisibility((isTv && canControlPlayback) ? View.VISIBLE : View.GONE);
        audioSubBarBtn.setVisibility(res != null ? View.VISIBLE : View.GONE);
        qualityBarBtn.setVisibility(res != null ? View.VISIBLE : View.GONE);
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

    private static String formatNativeTrackLangLabel(String rawLang, String fallback) {
        if (rawLang == null || rawLang.trim().isEmpty() || "und".equalsIgnoreCase(rawLang.trim())) {
            return fallback;
        }
        try {
            Locale loc = Locale.forLanguageTag(rawLang.trim());
            String disp = loc.getDisplayLanguage(new Locale("tr"));
            if (disp != null && !disp.isEmpty() && !disp.equalsIgnoreCase("und")) {
                return disp.substring(0, 1).toUpperCase(new Locale("tr")) + disp.substring(1);
            }
        } catch (Throwable ignored) {}
        return rawLang.trim().toUpperCase(Locale.ROOT);
    }

    private void openNativeMslAudioSubSheet() {
        if (exoPlayer == null) return;
        Tracks tracks = exoPlayer.getCurrentTracks();
        final List<Tracks.Group> audioGroups = new ArrayList<>();
        final List<Integer> audioTrackIndices = new ArrayList<>();
        final List<WatchlivoCatalogResolver.AudioOption> audioOpts = new ArrayList<>();
        int selAud = 0;

        final List<Tracks.Group> textGroups = new ArrayList<>();
        final List<Integer> textTrackIndices = new ArrayList<>();
        final List<WatchlivoCatalogResolver.SubtitleOption> subOpts = new ArrayList<>();
        int selSub = -1;

        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() == C.TRACK_TYPE_AUDIO) {
                for (int i = 0; i < g.length; i++) {
                    if (!g.isTrackSupported(i)) continue;
                    Format f = g.getTrackFormat(i);
                    String lbl = formatNativeTrackLangLabel(f.language, "Ses " + (audioOpts.size() + 1));
                    if ((f.roleFlags & C.ROLE_FLAG_DESCRIBES_VIDEO) != 0) lbl += " (Sesli Betimleme)";
                    if (g.isTrackSelected(i)) selAud = audioOpts.size();
                    WatchlivoCatalogResolver.AudioOption opt = new WatchlivoCatalogResolver.AudioOption();
                    opt.id = "nf_aud_" + audioOpts.size();
                    opt.lang = f.language != null ? f.language : "und";
                    opt.label = lbl;
                    audioOpts.add(opt);
                    audioGroups.add(g);
                    audioTrackIndices.add(i);
                }
            } else if (g.getType() == C.TRACK_TYPE_TEXT) {
                for (int i = 0; i < g.length; i++) {
                    if (!g.isTrackSupported(i)) continue;
                    Format f = g.getTrackFormat(i);
                    String lbl = formatNativeTrackLangLabel(f.language, "Altyazı " + (subOpts.size() + 1));
                    if ((f.selectionFlags & C.SELECTION_FLAG_FORCED) != 0) lbl += " (Zorunlu)";
                    if (g.isTrackSelected(i)) selSub = subOpts.size();
                    WatchlivoCatalogResolver.SubtitleOption opt = new WatchlivoCatalogResolver.SubtitleOption();
                    opt.id = "nf_sub_" + subOpts.size();
                    opt.lang = f.language != null ? f.language : "und";
                    opt.label = lbl;
                    opt.synced = true;
                    subOpts.add(opt);
                    textGroups.add(g);
                    textTrackIndices.add(i);
                }
            }
        }

        WatchlivoSheets.showNetflixAudioSubSheet(
            getContext(),
            audioOpts,
            selAud,
            subOpts,
            selSub,
            0.0,
            audioIdx -> {
                if (exoPlayer == null || audioIdx < 0 || audioIdx >= audioGroups.size()) return;
                TrackSelectionParameters.Builder pb = exoPlayer.getTrackSelectionParameters().buildUpon();
                pb.clearOverridesOfType(C.TRACK_TYPE_AUDIO);
                pb.setOverrideForType(new TrackSelectionOverride(audioGroups.get(audioIdx).getMediaTrackGroup(), audioTrackIndices.get(audioIdx)));
                exoPlayer.setTrackSelectionParameters(pb.build());
            },
            subIdx -> {
                if (exoPlayer == null) return;
                TrackSelectionParameters.Builder pb = exoPlayer.getTrackSelectionParameters().buildUpon();
                pb.clearOverridesOfType(C.TRACK_TYPE_TEXT);
                if (subIdx < 0 || subIdx >= textGroups.size()) {
                    pb.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
                } else {
                    pb.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false);
                    pb.setOverrideForType(new TrackSelectionOverride(textGroups.get(subIdx).getMediaTrackGroup(), textTrackIndices.get(subIdx)));
                }
                exoPlayer.setTrackSelectionParameters(pb.build());
            },
            delta -> 0.0
        );
    }

    private void openNetflixAudioSubSheet() {
        if (nativeMslMode) {
            openNativeMslAudioSubSheet();
            return;
        }
        final WatchlivoCatalogResolver.CatalogResolution res = currentResolution;
        if (res == null) return;
        WatchlivoSheets.showNetflixAudioSubSheet(
            getContext(),
            res.audioTracks,
            selectedAudioIdx,
            res.subtitleTracks,
            selectedSubIdx,
            subOffsetSec,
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
                if (subIdx < 0) {
                    activeVerifiedSubFile = null;
                    applySubtitleSelection(-1);
                } else {
                    fetchAndVerifySubtitleAsync(res, subIdx, subOffsetSec, loadSeq, true);
                }
            },
            delta -> {
                subOffsetSec = Math.round((subOffsetSec + delta) * 10.0) / 10.0;
                if (selectedSubIdx >= 0) {
                    fetchAndVerifySubtitleAsync(res, selectedSubIdx, subOffsetSec, loadSeq, true);
                }
                return subOffsetSec;
            }
        );
    }

    private void updateQualityLabel() {
        if (qualityBarLabel == null || exoPlayer == null) return;
        int bestH = 0;
        for (Tracks.Group g : exoPlayer.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_VIDEO) continue;
            for (int i = 0; i < g.length; i++) {
                if (g.isTrackSelected(i)) {
                    int h = g.getTrackFormat(i).height;
                    if (h > bestH) bestH = h;
                }
            }
        }
        qualityBarLabel.setText(bestH >= 2000 ? "4K" : (bestH > 0 ? (bestH + "p") : "HD"));
    }

    private static class VideoTrackEntry {
        final Tracks.Group group;
        final int trackIdx;
        final int height;
        final int bitrate;
        final String label;
        VideoTrackEntry(Tracks.Group g, int ti, int h, int bw, String lbl) {
            group = g; trackIdx = ti; height = h; bitrate = bw; label = lbl;
        }
    }

    private void openNetflixQualityServerSheet() {
        final WatchlivoCatalogResolver.CatalogResolution res = currentResolution;
        if (res == null && !nativeMslMode) return;
        final List<VideoTrackEntry> entries = new ArrayList<>();
        if (exoPlayer != null) {
            for (Tracks.Group g : exoPlayer.getCurrentTracks().getGroups()) {
                if (g.getType() != C.TRACK_TYPE_VIDEO) continue;
                for (int i = 0; i < g.length; i++) {
                    if (!g.isTrackSupported(i)) continue;
                    Format fmt = g.getTrackFormat(i);
                    int h = Math.max(0, fmt.height);
                    int bw = Math.max(0, fmt.bitrate);
                    String tag = h >= 2000 ? "4K Ultra HD" : (h >= 1000 ? "1080p Full HD" : (h >= 680 ? "720p HD" : (h > 0 ? (h + "p") : "Standart")));
                    String mbps = bw >= 500_000 ? String.format(Locale.US, " · %.1f Mbps", bw / 1_000_000.0) : "";
                    entries.add(new VideoTrackEntry(g, i, h, bw, tag + mbps));
                }
            }
            Collections.sort(entries, (a, b) -> {
                int c = Integer.compare(b.height, a.height);
                return c != 0 ? c : Integer.compare(b.bitrate, a.bitrate);
            });
        }
        List<String> qLabels = new ArrayList<>();
        for (VideoTrackEntry e : entries) qLabels.add(e.label);
        List<WatchlivoCatalogResolver.StreamServer> serversList = res != null ? res.servers : Collections.emptyList();
        int activeSrv = res != null ? currentServerIdx : -1;
        WatchlivoSheets.showNetflixQualityServerSheet(
            getContext(),
            qLabels,
            selectedQualityIdx,
            serversList,
            activeSrv,
            new WatchlivoSheets.QualityServerPickListener() {
                @Override
                public void onPickQuality(int qIdx) {
                    if (exoPlayer == null) return;
                    selectedQualityIdx = qIdx;
                    TrackSelectionParameters.Builder pb = exoPlayer.getTrackSelectionParameters().buildUpon();
                    pb.clearOverridesOfType(C.TRACK_TYPE_VIDEO);
                    if (qIdx >= 0 && qIdx < entries.size()) {
                        VideoTrackEntry picked = entries.get(qIdx);
                        pb.setOverrideForType(new TrackSelectionOverride(picked.group.getMediaTrackGroup(), picked.trackIdx));
                    } else {
                        pb.setMaxVideoSize(nativeMslMode ? 3840 : 1920, nativeMslMode ? 2160 : 1080);
                    }
                    exoPlayer.setTrackSelectionParameters(pb.build());
                    updateQualityLabel();
                }

                @Override
                public void onPickServer(int srvIdx) {
                    if (res == null || srvIdx < 0 || srvIdx >= res.servers.size() || srvIdx == currentServerIdx) return;
                    long pos = exoPlayer != null ? Math.max(0L, exoPlayer.getCurrentPosition()) : 0L;
                    final int seq = ++loadSeq;
                    notifiedResolveSeq = seq;
                    startExoPlayerWithCatalog(res, srvIdx, null, pos, seq, currentIsRemoteSync, false);
                }
            }
        );
    }

    private void fetchAndVerifySubtitleAsync(
        final WatchlivoCatalogResolver.CatalogResolution res,
        final int subIdx,
        final double userOffsetSec,
        final int expectedSeq,
        final boolean userPicked
    ) {
        if (res == null || subIdx < 0 || subIdx >= res.subtitleTracks.size()) return;
        final int mySubSeq = ++subLoadSeq;
        final WatchlivoCatalogResolver.SubtitleOption chosen = res.subtitleTracks.get(subIdx);
        final boolean wantTr = chosen.lang != null && chosen.lang.toLowerCase(Locale.ROOT).startsWith("tr");
        final List<Integer> candidates = new ArrayList<>();
        candidates.add(subIdx);
        if (wantTr) {
            for (int i = 0; i < res.subtitleTracks.size(); i++) {
                if (i != subIdx) {
                    String l = res.subtitleTracks.get(i).lang;
                    if (l != null && l.toLowerCase(Locale.ROOT).startsWith("tr")) candidates.add(i);
                }
            }
        }

        netPool.execute(() -> {
            int pickedIdx = -1;
            String pickedVtt = null;
            String fbLabel = null;
            String fbVtt = null;
            int fbIdx = -1;

            for (int cIdx : candidates) {
                if (mySubSeq != subLoadSeq || expectedSeq != loadSeq) return;
                WatchlivoCatalogResolver.SubtitleOption cand = res.subtitleTracks.get(cIdx);
                SubFetchResult fetched = downloadAndDecodeSub(cand.url);
                if (fetched == null || fetched.text.isEmpty()) continue;
                String detLang = detectVttLang(fetched.text);
                boolean isActuallyEn = wantTr && ("en".equals(detLang) || "en".equalsIgnoreCase(fetched.serverLang));
                if (isActuallyEn) {
                    if (fbIdx < 0) {
                        fbIdx = cIdx;
                        fbVtt = normalizeAndShiftVtt(fetched.text, fetched.serverOffsetSec + userOffsetSec);
                        fbLabel = (cand.label != null ? cand.label : "Altyazı") + " [İngilizce İçerik]";
                    }
                    continue;
                }
                pickedIdx = cIdx;
                pickedVtt = normalizeAndShiftVtt(fetched.text, fetched.serverOffsetSec + userOffsetSec);
                break;
            }

            if (pickedVtt == null && userPicked && fbVtt != null) {
                pickedIdx = fbIdx;
                pickedVtt = fbVtt;
                res.subtitleTracks.get(pickedIdx).label = fbLabel;
            }

            if (mySubSeq != subLoadSeq || expectedSeq != loadSeq) return;

            // Speech-activity cross-correlation sync against stream-embedded reference track
            if (pickedVtt != null && pickedIdx >= 0 && !isStreamSyncedSubOption(res.subtitleTracks.get(pickedIdx)) && Math.abs(userOffsetSec) < 0.01) {
                WatchlivoCatalogResolver.SubtitleOption refOpt = null;
                for (WatchlivoCatalogResolver.SubtitleOption opt : res.subtitleTracks) {
                    if (opt != null && opt.url != null && !opt.url.equals(res.subtitleTracks.get(pickedIdx).url) && isStreamSyncedSubOption(opt)) {
                        refOpt = opt;
                        break;
                    }
                }
                if (refOpt != null) {
                    SubFetchResult refRes = downloadAndDecodeSub(refOpt.url);
                    if (mySubSeq != subLoadSeq || expectedSeq != loadSeq) return;
                    if (refRes != null && !refRes.text.isEmpty()) {
                        String refVtt = normalizeAndShiftVtt(refRes.text, refRes.serverOffsetSec);
                        double[] align = alignVttCuesToReference(pickedVtt, refVtt);
                        if (align[2] > 0.5) {
                            pickedVtt = rewriteVttWithScaleAndOffset(pickedVtt, align[0], align[1]);
                        }
                    }
                }
            }

            if (pickedVtt == null) {
                mainHandler.post(() -> {
                    if (mySubSeq != subLoadSeq || expectedSeq != loadSeq) return;
                    selectedSubIdx = -1;
                    activeVerifiedSubFile = null;
                    applySubtitleSelection(-1);
                });
                return;
            }

            try {
                File outFile = new File(getContext().getCacheDir(), "wl_active_sub_" + mySubSeq + ".vtt");
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(pickedVtt.getBytes(StandardCharsets.UTF_8));
                }
                final int finalIdx = pickedIdx;
                final WatchlivoCatalogResolver.SubtitleOption finalOpt = res.subtitleTracks.get(finalIdx);
                mainHandler.post(() -> {
                    if (mySubSeq != subLoadSeq || expectedSeq != loadSeq || exoPlayer == null) return;
                    selectedSubIdx = finalIdx;
                    activeVerifiedSubFile = outFile;
                    activeVerifiedSubLabel = finalOpt.label != null ? finalOpt.label : "Türkçe";
                    activeVerifiedSubLang = finalOpt.lang != null ? finalOpt.lang : "tr";
                    attachVerifiedSubtitleToPlayer();
                });
            } catch (Exception e) {
                Log.w(TAG, "Failed writing verified subtitle", e);
            }
        });
    }

    private void attachVerifiedSubtitleToPlayer() {
        if (exoPlayer == null || activeVerifiedSubFile == null || !activeVerifiedSubFile.exists()) return;
        MediaItem curItem = exoPlayer.getCurrentMediaItem();
        if (curItem == null) return;
        long pos = Math.max(0L, exoPlayer.getCurrentPosition());
        boolean wasPlaying = exoPlayer.getPlayWhenReady();
        MediaItem.SubtitleConfiguration subCfg = new MediaItem.SubtitleConfiguration.Builder(Uri.fromFile(activeVerifiedSubFile))
            .setId("wl-verified-sub")
            .setMimeType(MimeTypes.TEXT_VTT)
            .setLanguage(activeVerifiedSubLang)
            .setLabel(activeVerifiedSubLabel)
            .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
            .build();
        MediaItem updated = curItem.buildUpon()
            .setSubtitleConfigurations(Collections.singletonList(subCfg))
            .build();
        suppressEventUntilMs = System.currentTimeMillis() + 1200L;
        exoPlayer.setMediaItem(updated, pos);
        exoPlayer.prepare();
        exoPlayer.setPlayWhenReady(wasPlaying);
        TrackSelectionParameters.Builder pb = exoPlayer.getTrackSelectionParameters().buildUpon();
        pb.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
          .setPreferredTextLanguages(activeVerifiedSubLang, "tr");
        exoPlayer.setTrackSelectionParameters(pb.build());
    }

    private static class SubFetchResult {
        final String text;
        final String serverLang;
        final double serverOffsetSec;
        SubFetchResult(String t, String sl, double off) { text = t; serverLang = sl; serverOffsetSec = off; }
    }

    private SubFetchResult downloadAndDecodeSub(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return null;
        String url = WatchlivoCatalogResolver.normalizeWatchlivoUrl(rawUrl);
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(28000);
            conn.setRequestProperty("User-Agent", ANDROID_UA);
            conn.setRequestProperty("Origin", WatchlivoCatalogResolver.WATCHLIVO_ORIGIN);
            conn.setRequestProperty("Referer", WatchlivoCatalogResolver.WATCHLIVO_ORIGIN + "/");
            if (authProvider != null && url.contains("watchlivo.online")) {
                String tok = authProvider.getEdgeToken(false);
                if (tok != null && !tok.isEmpty()) conn.setRequestProperty("X-Watchlivo-Token", tok);
            }
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return null;
            String srvLang = conn.getHeaderField("X-Watchlivo-Sub-Lang");
            String offHdr = conn.getHeaderField("X-Watchlivo-Sub-Offset");
            double srvOff = 0.0;
            if (offHdr != null) {
                try { srvOff = Double.parseDouble(offHdr.trim()); } catch (Exception ignored) {}
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            try (InputStream is = conn.getInputStream()) {
                int n;
                while ((n = is.read(buf)) > 0 && bos.size() < 2_500_000) bos.write(buf, 0, n);
            }
            String decoded = decodeSubtitleBytes(bos.toByteArray());
            return new SubFetchResult(decoded, srvLang != null ? srvLang.trim() : "", srvOff);
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String decodeSubtitleBytes(byte[] bytes) {
        if (bytes == null || bytes.length == 0) return "";
        if (bytes.length >= 2 && bytes[0] == (byte) 0xFF && bytes[1] == (byte) 0xFE)
            return new String(bytes, StandardCharsets.UTF_16LE);
        if (bytes.length >= 2 && bytes[0] == (byte) 0xFE && bytes[1] == (byte) 0xFF)
            return new String(bytes, StandardCharsets.UTF_16BE);
        try {
            return StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException ex) {
            StringBuilder sb = new StringBuilder(bytes.length);
            for (byte b : bytes) {
                int v = b & 0xFF;
                char ch;
                switch (v) {
                    case 0xD0: ch = '\u011E'; break;
                    case 0xDD: ch = '\u0130'; break;
                    case 0xDE: ch = '\u015E'; break;
                    case 0xF0: ch = '\u011F'; break;
                    case 0xFD: ch = '\u0131'; break;
                    case 0xFE: ch = '\u015F'; break;
                    default: ch = (char) v; break;
                }
                sb.append(ch);
            }
            return sb.toString();
        }
    }

    private static final Set<String> TR_WORDS = new HashSet<>(Arrays.asList(
        "bir","bu","ve","de","da","ne","ben","sen","biz","ama","için","değil","var","yok",
        "evet","hayır","gibi","daha","çok","neden","burada","şimdi","tamam","şey","beni",
        "seni","onu","bana","sana","olan","olarak","nasıl","kadar","sonra","önce","bunu"
    ));
    private static final Set<String> EN_WORDS = new HashSet<>(Arrays.asList(
        "the","and","you","that","this","with","what","have","they","from","are","was",
        "for","not","but","your","just","know","here","there","she","him","her","about",
        "don","can","will","all","one","out","get","who","how","why","now","come","back"
    ));

    private static String detectVttLang(String text) {
        if (text == null || text.length() < 40) return "";
        String body = text.replaceAll("(?is)^WEBVTT[^\\n]*\\n?", "")
            .replaceAll("(?im)^X-TIMESTAMP-MAP[^\\n]*\\n?", "")
            .replaceAll("\\d{1,2}:\\d{2}:\\d{2}[.,]\\d{1,3}\\s*-->[^\\n]*", " ")
            .replaceAll("<[^>]*>", " ");
        String sample = body.length() > 6500 ? body.substring(0, 6500) : body;
        Matcher m = Pattern.compile("[a-zçğıöşüA-ZÇĞİÖŞÜ]+").matcher(sample);
        int trW = 0, enW = 0, total = 0;
        while (m.find() && total < 500) {
            String w = m.group().toLowerCase(new Locale("tr"));
            total++;
            if (TR_WORDS.contains(w)) trW++;
            if (EN_WORDS.contains(w)) enW++;
        }
        int trChars = 0;
        for (int i = 0; i < sample.length(); i++) {
            char c = sample.charAt(i);
            if ("çğıöşüÇĞİÖŞÜ".indexOf(c) >= 0) trChars++;
        }
        if (trW >= 8 && trChars >= 10 && trW >= enW * 2) return "tr";
        if (enW >= 14 && trChars <= 3 && enW >= trW * 2.5) return "en";
        return "";
    }

    private static boolean isStreamSyncedSubOption(WatchlivoCatalogResolver.SubtitleOption opt) {
        if (opt == null) return false;
        String src = opt.source != null ? opt.source.toLowerCase(Locale.ROOT) : "";
        String lbl = opt.label != null ? opt.label.toLowerCase(Locale.ROOT) : "";
        return src.equals("stream") || src.equals("fansub") || src.equals("dl_embed") || src.equals("sinemacc")
            || src.equals("fhd_embed") || src.equals("hfnl_embed") || src.equals("diziyou_net") || src.equals("diziyou_love")
            || src.equals("dylove") || src.equals("filmmodu") || src.equals("ddizimag") || src.equals("hls_filemoon")
            || src.equals("vidzee") || src.equals("vidmody") || src.equals("vidlink") || src.equals("cizgimax")
            || src.equals("sezonlukdizi") || src.equals("dizipal_rest") || src.equals("animecix") || lbl.contains("kaynak");
    }

    private static List<double[]> extractVttCueIntervals(String vtt) {
        List<double[]> out = new ArrayList<>();
        if (vtt == null || vtt.isEmpty()) return out;
        Matcher m = Pattern.compile("((?:\\d{1,2}:)?\\d{2}:\\d{2}[.,]\\d{1,3})\\s*-->\\s*((?:\\d{1,2}:)?\\d{2}:\\d{2}[.,]\\d{1,3})").matcher(vtt);
        while (m.find()) {
            double s = parseTimeStr(m.group(1));
            double e = Math.min(parseTimeStr(m.group(2)), s + 22.0);
            if (e > s) out.add(new double[]{s, e});
        }
        return out;
    }

    private static double[] alignVttCuesToReference(String subVtt, String refVtt) {
        List<double[]> subCues = extractVttCueIntervals(subVtt);
        List<double[]> refCues = extractVttCueIntervals(refVtt);
        if (subCues.size() < 20 || refCues.size() < 20) return new double[]{1.0, 0.0, 0.0};
        double subMaxEnd = Math.min(18000.0, subCues.get(subCues.size() - 1)[1]);
        double refMaxEnd = Math.min(18000.0, refCues.get(refCues.size() - 1)[1]);
        if (subMaxEnd < 30.0 || refMaxEnd < 30.0) return new double[]{1.0, 0.0, 0.0};
        int mapLen = Math.min(200000, (int) Math.ceil((subMaxEnd + 65.0) * 10.0) + 10);
        byte[] subMap = new byte[mapLen];
        for (double[] c : subCues) {
            int si = Math.max(0, (int) Math.floor((c[0] - 0.15) * 10.0));
            int ei = Math.min(mapLen - 1, (int) Math.ceil((c[1] + 0.15) * 10.0));
            for (int k = si; k <= ei; k++) subMap[k] = 1;
        }
        List<Double> anchors = new ArrayList<>();
        int step = Math.max(1, refCues.size() / 200);
        for (int i = 0; i < refCues.size() && anchors.size() < 600; i += step) {
            double[] c = refCues.get(i);
            if (refMaxEnd >= 120.0 && c[0] < 2.0) continue;
            anchors.add(c[0]);
            anchors.add((c[0] + c[1]) * 0.5);
            anchors.add(c[1]);
        }
        if (anchors.size() < 15) return new double[]{1.0, 0.0, 0.0};
        double zeroScore = scoreVttAnchors(anchors, subMap, 1.0, 0.0);
        double[] scales = new double[]{1.0, 25.0 / 23.976, 23.976 / 25.0, 24.0 / 23.976, 23.976 / 24.0};
        double bestScale = 1.0, bestDelta = 0.0, bestScore = zeroScore;
        for (double sc : scales) {
            double p1D = 0.0, p1S = -1.0, p2D = 0.0, p2S = -1.0;
            for (double d = -60.0; d <= 60.001; d += 0.5) {
                double s = scoreVttAnchors(anchors, subMap, sc, d);
                if (s > p1S) {
                    if (Math.abs(d - p1D) >= 2.0) { p2S = p1S; p2D = p1D; }
                    p1S = s; p1D = d;
                } else if (s > p2S && Math.abs(d - p1D) >= 2.0) {
                    p2S = s; p2D = d;
                }
            }
            double[] peaks = p2S >= 0.0 ? new double[]{p1D, p2D} : new double[]{p1D};
            for (double center : peaks) {
                double pkMax = -1.0;
                List<double[]> fine = new ArrayList<>();
                for (double d = Math.max(-60.0, center - 1.5); d <= Math.min(60.0, center + 1.5) + 0.001; d += 0.1) {
                    double s = scoreVttAnchors(anchors, subMap, sc, d);
                    fine.add(new double[]{d, s});
                    if (s > pkMax) pkMax = s;
                }
                double sumD = 0.0; int cntD = 0;
                for (double[] f : fine) {
                    if (f[1] >= pkMax - 0.002) { sumD += f[0]; cntD++; }
                }
                double cD = cntD > 0 ? (sumD / cntD) : center;
                double sC = scoreVttAnchors(anchors, subMap, sc, cD);
                double adj = sc == 1.0 ? sC : (sC - 0.004);
                double curAdj = bestScale == 1.0 ? bestScore : (bestScore - 0.004);
                if (adj > curAdj || (Math.abs(adj - curAdj) < 1e-6 && Math.abs(cD) < Math.abs(bestDelta))) {
                    bestScore = sC; bestScale = sc; bestDelta = cD;
                }
            }
        }
        double rDelta = Math.round(bestDelta * 10.0) / 10.0;
        double rScale = bestScale == 1.0 ? 1.0 : Math.round(bestScale * 1000000.0) / 1000000.0;
        double minGain = rScale != 1.0 ? 0.025 : 0.05;
        boolean improved = bestScore >= 0.45 && bestScore >= zeroScore + minGain && (Math.abs(rDelta) >= 0.3 || rScale != 1.0);
        return improved ? new double[]{rScale, rDelta, 1.0} : new double[]{1.0, 0.0, 0.0};
    }

    private static double scoreVttAnchors(List<Double> anchors, byte[] subMap, double scale, double delta) {
        int hits = 0;
        for (int i = 0; i < anchors.size(); i++) {
            int idx = (int) Math.round(((anchors.get(i) * scale) - delta) * 10.0);
            if (idx >= 0 && idx < subMap.length && subMap[idx] == 1) hits++;
        }
        return (double) hits / anchors.size();
    }

    private static String rewriteVttWithScaleAndOffset(String vtt, double scale, double offsetSec) {
        if (vtt == null || (Math.abs(scale - 1.0) < 1e-6 && Math.abs(offsetSec) < 0.05)) return vtt;
        Matcher cueM = Pattern.compile("((?:\\d{1,2}:)?\\d{2}:\\d{2}[.,]\\d{1,3})\\s*-->\\s*((?:\\d{1,2}:)?\\d{2}:\\d{2}[.,]\\d{1,3})").matcher(vtt);
        StringBuffer sb = new StringBuffer();
        while (cueM.find()) {
            double s = Math.max(0.0, (parseTimeStr(cueM.group(1)) + offsetSec) / scale);
            double e = Math.max(s + 0.1, (parseTimeStr(cueM.group(2)) + offsetSec) / scale);
            cueM.appendReplacement(sb, Matcher.quoteReplacement(fmtVttSec(s) + " --> " + fmtVttSec(e)));
        }
        cueM.appendTail(sb);
        return sb.toString();
    }

    private static String normalizeAndShiftVtt(String raw, double offsetSec) {
        if (raw == null) return "WEBVTT\n\n";
        String clean = raw.replace("\uFEFF", "").replace("\r\n", "\n").replace("\r", "\n");
        if (!clean.trim().startsWith("WEBVTT")) {
            clean = "WEBVTT\n\n" + clean.replaceAll("(\\d{2}:\\d{2}:\\d{2}),(\\d{3})", "$1.$2");
        }
        double tsLocal = 0.0;
        Matcher tsM = Pattern.compile("(?im)^X-TIMESTAMP-MAP\\s*=.*LOCAL\\s*:\\s*(?:(\\d{1,2}):)?(\\d{2}):(\\d{2})[.,](\\d{1,3})").matcher(clean);
        if (tsM.find()) {
            tsLocal = parseSec(tsM.group(1), tsM.group(2), tsM.group(3), tsM.group(4));
            clean = tsM.replaceAll("");
        }
        double totalDelta = offsetSec - tsLocal;
        if (Math.abs(totalDelta) < 0.05) return clean;
        Matcher cueM = Pattern.compile("((?:\\d{1,2}:)?\\d{2}:\\d{2}[.,]\\d{1,3})\\s*-->\\s*((?:\\d{1,2}:)?\\d{2}:\\d{2}[.,]\\d{1,3})").matcher(clean);
        StringBuffer sb = new StringBuffer();
        while (cueM.find()) {
            double s = Math.max(0.0, parseTimeStr(cueM.group(1)) + totalDelta);
            double e = Math.max(s + 0.1, parseTimeStr(cueM.group(2)) + totalDelta);
            cueM.appendReplacement(sb, Matcher.quoteReplacement(fmtVttSec(s) + " --> " + fmtVttSec(e)));
        }
        cueM.appendTail(sb);
        return sb.toString();
    }

    private static double parseTimeStr(String ts) {
        String[] p = ts.trim().replace(',', '.').split(":");
        if (p.length == 3) return Double.parseDouble(p[0]) * 3600 + Double.parseDouble(p[1]) * 60 + Double.parseDouble(p[2]);
        if (p.length == 2) return Double.parseDouble(p[0]) * 60 + Double.parseDouble(p[1]);
        return 0.0;
    }

    private static double parseSec(String h, String m, String s, String ms) {
        double hv = (h != null && !h.isEmpty()) ? Double.parseDouble(h) : 0.0;
        String msPad = (ms + "000").substring(0, 3);
        return hv * 3600 + Double.parseDouble(m) * 60 + Double.parseDouble(s) + Double.parseDouble(msPad) / 1000.0;
    }

    private static String fmtVttSec(double sec) {
        long msTotal = Math.max(0L, Math.round(sec * 1000.0));
        long h = msTotal / 3_600_000L;
        long m = (msTotal % 3_600_000L) / 60_000L;
        long s = (msTotal % 60_000L) / 1000L;
        long ms = msTotal % 1000L;
        return String.format(Locale.US, "%02d:%02d:%02d.%03d", h, m, s, ms);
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
        boolean wasNativeMsl = nativeMslMode;
        nativeMslMode = false;
        lastErrorNeedsRelogin = false;
        activeMovieId = 0;
        currentResolution = null;
        currentExplicitUrl = null;
        if (wasNativeMsl) {
            netPool.execute(mslClient::releaseLicenseSafe);
        }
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
        if (fallbackWebBtn != null) {
            fallbackWebBtn.setVisibility(nativeMslMode ? View.VISIBLE : View.GONE);
            fallbackWebBtn.setText(lastErrorNeedsRelogin ? "Tekrar Giriş Yap" : "Web'de Aç");
        }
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
