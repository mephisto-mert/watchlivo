package online.watchlivo.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PictureInPictureParams;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.DialogInterface;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Rational;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.VideoView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

public class PlayerActivity extends Activity {
    private static final int REQ_RECORD_AUDIO = 4201;
    private VideoView videoView;
    private ProgressBar loadingSpinner;
    private LinearLayout hudOverlay;
    private TextView titleLabel;
    private TextView timeLabel;
    private TextView roomBadgeLabel;
    private Button playPauseBtn;
    private Button serverBtn;
    private Button nextEpBtn;
    private SeekBar seekBar;
    private LinearLayout roomPanel;
    private LinearLayout chatContainer;
    private ScrollView chatScroll;
    private EditText chatInput;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean userSeeking = false;
    private boolean hudVisible = true;
    private boolean landscapeLocked = false;
    private boolean suppressOutboundSync = false;
    private boolean isActivityVisible = true;

    private String currentTitle = "Watchlivo";
    private String currentStreamUrl = "";
    private String mediaType = "movie";
    private String tmdbId = "";
    private String catalogProvider = "";
    private String sourceUrl = "";
    private int season = 1;
    private int episode = 1;
    private final List<String> serverLabels = new ArrayList<String>();
    private final List<String> serverUrls = new ArrayList<String>();
    private int currentServerIdx = 0;

    private String roomId = "";
    private String clientId = "";
    private String clientToken = "";
    private String roomPassword = "";
    private String username = "Misafir";
    private long lastRoomRev = 0L;
    private String lastRenderedChatKey = "";
    private TextView audioStageBadge;
    private Button voiceRecBtn;
    private MediaRecorder voiceRecorder;
    private File voiceRecordFile;
    private long voiceRecordStartMs = 0L;
    private MediaPlayer voiceNotePlayer;
    private AudioManager audioManager;

    private final Runnable progressLoop = new Runnable() {
        @Override
        public void run() {
            updatePlaybackProgress();
            handler.postDelayed(this, 500L);
        }
    };

    private final Runnable autoHideHud = new Runnable() {
        @Override
        public void run() {
            if (videoView != null && videoView.isPlaying()) {
                setHudVisible(false);
            }
        }
    };

    private final Runnable roomSyncLoop = new Runnable() {
        @Override
        public void run() {
            if (!roomId.isEmpty() && !isFinishing() && isActivityVisible) {
                pollRoomSync();
                handler.postDelayed(this, 5000L);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        SharedPreferences prefs = getSharedPreferences("wl_native_prefs", MODE_PRIVATE);
        clientId = prefs.getString("client_id", "");
        if (clientId.isEmpty()) {
            clientId = "n_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
            prefs.edit().putString("client_id", clientId).apply();
        }
        username = prefs.getString("username", "İzleyici");

        currentTitle = safeStr(getIntent().getStringExtra("title"), "Watchlivo");
        currentStreamUrl = safeStr(getIntent().getStringExtra("streamUrl"), "");
        mediaType = safeStr(getIntent().getStringExtra("mediaType"), "movie");
        tmdbId = safeStr(getIntent().getStringExtra("tmdbId"), "");
        catalogProvider = safeStr(getIntent().getStringExtra("provider"), "");
        sourceUrl = safeStr(getIntent().getStringExtra("sourceUrl"), "");
        season = getIntent().getIntExtra("season", 1);
        episode = getIntent().getIntExtra("episode", 1);
        roomId = safeStr(getIntent().getStringExtra("roomId"), "");
        clientToken = safeStr(getIntent().getStringExtra("clientToken"), "");
        roomPassword = safeStr(getIntent().getStringExtra("roomPassword"), "");

        parseServersJson(getIntent().getStringExtra("serversJson"));
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager != null) {
            try {
                audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
            } catch (Exception ignored) {}
        }
        buildLayout();
        updateHeaderLabels();

        if (!currentStreamUrl.isEmpty()) {
            loadStream(currentStreamUrl, 0);
        }
        handler.post(progressLoop);
        if (!roomId.isEmpty()) {
            handler.post(roomSyncLoop);
        }
    }

    private void parseServersJson(String raw) {
        serverLabels.clear();
        serverUrls.clear();
        if (raw != null && !raw.isEmpty()) {
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject s = arr.optJSONObject(i);
                    if (s != null) {
                        String u = ApiClient.absUrl(s.optString("url", ""));
                        if (!u.isEmpty() && !serverUrls.contains(u)) {
                            serverUrls.add(u);
                            serverLabels.add(safeStr(s.optString("label", ""), "📡 Sunucu " + (serverUrls.size())));
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }
        String primary = ApiClient.absUrl(currentStreamUrl);
        if (!primary.isEmpty() && !serverUrls.contains(primary)) {
            serverUrls.add(0, primary);
            serverLabels.add(0, "📡 Ana Sunucu (1080p)");
        }
        if (!serverUrls.isEmpty()) {
            currentStreamUrl = serverUrls.get(0);
        }
    }

    private void buildLayout() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#05070C"));

        FrameLayout playerStage = new FrameLayout(this);
        playerStage.setBackgroundColor(Color.BLACK);
        LinearLayout.LayoutParams stageLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                roomId.isEmpty() ? 0 : dp(250),
                roomId.isEmpty() ? 1f : 0f
        );
        root.addView(playerStage, stageLp);

        videoView = new VideoView(this);
        FrameLayout.LayoutParams vLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER
        );
        playerStage.addView(videoView, vLp);

        audioStageBadge = new TextView(this);
        audioStageBadge.setText("📻 Canlı Ses & Radyo Yayını\n🔊 128 kbps Stereo Akış");
        audioStageBadge.setGravity(Gravity.CENTER);
        audioStageBadge.setTextColor(Color.parseColor("#27DCC8"));
        audioStageBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        audioStageBadge.setTypeface(Typeface.DEFAULT_BOLD);
        boolean isAudioOnly = "music".equalsIgnoreCase(mediaType) || currentTitle.contains("Radyo") || roomId.startsWith("radyo-");
        audioStageBadge.setVisibility(isAudioOnly ? View.VISIBLE : View.GONE);
        playerStage.addView(audioStageBadge, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
        ));

        loadingSpinner = new ProgressBar(this);
        FrameLayout.LayoutParams spLp = new FrameLayout.LayoutParams(dp(44), dp(44), Gravity.CENTER);
        playerStage.addView(loadingSpinner, spLp);

        playerStage.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                setHudVisible(!hudVisible);
            }
        });

        hudOverlay = new LinearLayout(this);
        hudOverlay.setOrientation(LinearLayout.VERTICAL);
        hudOverlay.setBackgroundColor(Color.parseColor("#66000000"));
        hudOverlay.setPadding(dp(12), dp(10), dp(12), dp(10));
        playerStage.addView(hudOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        Button backBtn = pillBtn("← Geri", "#1E293B", Color.WHITE);
        backBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });
        topBar.addView(backBtn);

        titleLabel = new TextView(this);
        titleLabel.setTextColor(Color.WHITE);
        titleLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        titleLabel.setTypeface(Typeface.DEFAULT_BOLD);
        titleLabel.setSingleLine(true);
        titleLabel.setPadding(dp(10), 0, dp(8), 0);
        topBar.addView(titleLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        serverBtn = pillBtn("📡 Sunucu", "#1E293B", Color.parseColor("#27DCC8"));
        serverBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openServerChooser();
            }
        });
        topBar.addView(serverBtn);

        nextEpBtn = pillBtn("⏭ B" + (episode + 1), "#1E293B", Color.WHITE);
        nextEpBtn.setVisibility("tv".equalsIgnoreCase(mediaType) ? View.VISIBLE : View.GONE);
        nextEpBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                playNextEpisode();
            }
        });
        topBar.addView(nextEpBtn);

        Button pipBtn = pillBtn("🗔 PiP", "#1E293B", Color.WHITE);
        pipBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                enterNativePip();
            }
        });
        topBar.addView(pipBtn);

        Button fsBtn = pillBtn("⛶", "#27DCC8", Color.parseColor("#041014"));
        fsBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleLandscape();
            }
        });
        topBar.addView(fsBtn);
        hudOverlay.addView(topBar);

        LinearLayout centerControls = new LinearLayout(this);
        centerControls.setOrientation(LinearLayout.HORIZONTAL);
        centerControls.setGravity(Gravity.CENTER);
        Button rewBtn = pillBtn("⏪ -10sn", "#33000000", Color.WHITE);
        rewBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                seekRelative(-10_000);
            }
        });
        playPauseBtn = pillBtn("⏸ Duraklat", "#27DCC8", Color.parseColor("#041014"));
        playPauseBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                togglePlayPause();
            }
        });
        Button fwdBtn = pillBtn("⏩ +10sn", "#33000000", Color.WHITE);
        fwdBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                seekRelative(10_000);
            }
        });
        centerControls.addView(rewBtn);
        centerControls.addView(playPauseBtn);
        centerControls.addView(fwdBtn);
        hudOverlay.addView(centerControls, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout bottomBar = new LinearLayout(this);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);
        timeLabel = new TextView(this);
        timeLabel.setText("00:00 / 00:00");
        timeLabel.setTextColor(Color.WHITE);
        timeLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        bottomBar.addView(timeLabel);

        seekBar = new SeekBar(this);
        seekBar.setMax(1000);
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {}

            @Override
            public void onStartTrackingTouch(SeekBar sb) {
                userSeeking = true;
            }

            @Override
            public void onStopTrackingTouch(SeekBar sb) {
                userSeeking = false;
                int dur = videoView.getDuration();
                if (dur > 0) {
                    int targetMs = (int) ((dur * (long) sb.getProgress()) / 1000L);
                    videoView.seekTo(targetMs);
                    sendRoomPlaybackAction("seek", targetMs / 1000.0);
                }
            }
        });
        bottomBar.addView(seekBar, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        hudOverlay.addView(bottomBar);

        if (!roomId.isEmpty()) {
            buildRoomPanel(root);
        }
        setContentView(root);
    }

    private void buildRoomPanel(LinearLayout root) {
        roomPanel = new LinearLayout(this);
        roomPanel.setOrientation(LinearLayout.VERTICAL);
        roomPanel.setBackgroundColor(Color.parseColor("#0B0F1A"));
        roomPanel.setPadding(dp(12), dp(10), dp(12), dp(10));

        LinearLayout roomHeader = new LinearLayout(this);
        roomHeader.setOrientation(LinearLayout.HORIZONTAL);
        roomHeader.setGravity(Gravity.CENTER_VERTICAL);

        roomBadgeLabel = new TextView(this);
        roomBadgeLabel.setText("🟢 Oda: " + roomId + " • Canlı Senkron");
        roomBadgeLabel.setTextColor(Color.parseColor("#27DCC8"));
        roomBadgeLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        roomBadgeLabel.setTypeface(Typeface.DEFAULT_BOLD);
        roomHeader.addView(roomBadgeLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button shareBtn = pillBtn("🔗 Davet Kopyala", "#1E293B", Color.WHITE);
        shareBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String link = "https://watchlivo.online/r/" + roomId;
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("Watchlivo Oda", link));
                    Toast.makeText(PlayerActivity.this, "✅ Oda daveti kopyalandı: " + link, Toast.LENGTH_SHORT).show();
                }
            }
        });
        roomHeader.addView(shareBtn);
        roomPanel.addView(roomHeader);

        chatScroll = new ScrollView(this);
        chatContainer = new LinearLayout(this);
        chatContainer.setOrientation(LinearLayout.VERTICAL);
        chatContainer.setPadding(0, dp(8), 0, dp(8));
        chatScroll.addView(chatContainer);
        roomPanel.addView(chatScroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout inputRow = new LinearLayout(this);
        inputRow.setOrientation(LinearLayout.HORIZONTAL);
        inputRow.setGravity(Gravity.CENTER_VERTICAL);
        chatInput = new EditText(this);
        chatInput.setHint("Odaya mesaj yazın...");
        chatInput.setHintTextColor(Color.parseColor("#64748B"));
        chatInput.setTextColor(Color.WHITE);
        chatInput.setSingleLine(true);
        chatInput.setImeOptions(EditorInfo.IME_ACTION_SEND);
        GradientDrawable inBg = new GradientDrawable();
        inBg.setColor(Color.parseColor("#131B2E"));
        inBg.setCornerRadius(dp(10));
        chatInput.setBackground(inBg);
        chatInput.setPadding(dp(12), dp(8), dp(12), dp(8));
        inputRow.addView(chatInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        voiceRecBtn = pillBtn("🎙️", "#1E293B", Color.parseColor("#27DCC8"));
        voiceRecBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleVoiceNoteRecording();
            }
        });
        inputRow.addView(voiceRecBtn);

        Button sendBtn = pillBtn("Gönder ➤", "#27DCC8", Color.parseColor("#041014"));
        sendBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                sendChatMessage();
            }
        });
        inputRow.addView(sendBtn);
        roomPanel.addView(inputRow);

        root.addView(roomPanel, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
    }

    private void loadStream(String rawUrl, final int resumeMs) {
        String fullUrl = ApiClient.absUrl(rawUrl);
        if (fullUrl.isEmpty()) return;
        currentStreamUrl = fullUrl;
        loadingSpinner.setVisibility(View.VISIBLE);

        Map<String, String> headers = new HashMap<String, String>();
        headers.put("User-Agent", ApiClient.UA);
        headers.put("Referer", ApiClient.BASE_URL + "/");

        videoView.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
            @Override
            public void onPrepared(MediaPlayer mp) {
                loadingSpinner.setVisibility(View.GONE);
                if (resumeMs > 1000) {
                    videoView.seekTo(resumeMs);
                }
                videoView.start();
                playPauseBtn.setText("⏸ Duraklat");
                updateAutoPipState(true);
                handler.removeCallbacks(autoHideHud);
                handler.postDelayed(autoHideHud, 3500L);
            }
        });

        videoView.setOnErrorListener(new MediaPlayer.OnErrorListener() {
            @Override
            public boolean onError(MediaPlayer mp, int what, int extra) {
                loadingSpinner.setVisibility(View.GONE);
                if (currentServerIdx + 1 < serverUrls.size()) {
                    currentServerIdx++;
                    Toast.makeText(PlayerActivity.this,
                            "⚡ Yedek sunucuya geçiliyor (" + serverLabels.get(currentServerIdx) + ")...",
                            Toast.LENGTH_SHORT).show();
                    loadStream(serverUrls.get(currentServerIdx), 0);
                    return true;
                }
                Toast.makeText(PlayerActivity.this, "Bu kaynak oynatılamadı, lütfen başka sunucu seçin.", Toast.LENGTH_LONG).show();
                return true;
            }
        });

        if (Build.VERSION.SDK_INT >= 21) {
            videoView.setVideoURI(Uri.parse(fullUrl), headers);
        } else {
            videoView.setVideoURI(Uri.parse(fullUrl));
        }
    }

    private void togglePlayPause() {
        if (videoView == null) return;
        if (videoView.isPlaying()) {
            videoView.pause();
            playPauseBtn.setText("▶ Oynat");
            updateAutoPipState(false);
            sendRoomPlaybackAction("pause", videoView.getCurrentPosition() / 1000.0);
        } else {
            videoView.start();
            playPauseBtn.setText("⏸ Duraklat");
            updateAutoPipState(true);
            sendRoomPlaybackAction("play", videoView.getCurrentPosition() / 1000.0);
        }
    }

    private void seekRelative(int deltaMs) {
        if (videoView == null) return;
        int dur = videoView.getDuration();
        int next = Math.max(0, videoView.getCurrentPosition() + deltaMs);
        if (dur > 0) next = Math.min(dur, next);
        videoView.seekTo(next);
        sendRoomPlaybackAction("seek", next / 1000.0);
    }

    private void openServerChooser() {
        if (serverLabels.isEmpty()) return;
        String[] items = serverLabels.toArray(new String[0]);
        new AlertDialog.Builder(this)
                .setTitle("📡 Yayın Sunucusu Seçin")
                .setSingleChoiceItems(items, currentServerIdx, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        d.dismiss();
                        currentServerIdx = which;
                        int pos = videoView != null ? videoView.getCurrentPosition() : 0;
                        loadStream(serverUrls.get(which), pos);
                    }
                })
                .show();
    }

    private void playNextEpisode() {
        final int nextEp = episode + 1;
        Toast.makeText(this, "⏭ " + season + ". Sezon " + nextEp + ". Bölüm yükleniyor...", Toast.LENGTH_SHORT).show();
        loadingSpinner.setVisibility(View.VISIBLE);
        String q = "/api/rave/resolve-catalog?title=" + ApiClient.enc(currentTitle)
                + "&tmdbId=" + ApiClient.enc(tmdbId)
                + "&provider=" + ApiClient.enc(catalogProvider)
                + "&url=" + ApiClient.enc(sourceUrl)
                + "&mediaType=tv&season=" + season + "&episode=" + nextEp;
        ApiClient.getJson(q, new ApiClient.JsonCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                String u = data.optString("url", "");
                if (u.isEmpty()) {
                    loadingSpinner.setVisibility(View.GONE);
                    Toast.makeText(PlayerActivity.this, "Sonraki bölüm bulunamadı.", Toast.LENGTH_SHORT).show();
                    return;
                }
                episode = nextEp;
                currentStreamUrl = ApiClient.absUrl(u);
                JSONArray srvs = data.optJSONArray("servers");
                parseServersJson(srvs != null ? srvs.toString() : "");
                currentServerIdx = 0;
                updateHeaderLabels();
                loadStream(currentStreamUrl, 0);
            }

            @Override
            public void onError(String message) {
                loadingSpinner.setVisibility(View.GONE);
                Toast.makeText(PlayerActivity.this, "Bölüm yüklenemedi: " + message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void updateHeaderLabels() {
        String label = currentTitle;
        if ("tv".equalsIgnoreCase(mediaType)) {
            label = currentTitle + " • S" + season + ":B" + episode;
            if (nextEpBtn != null) {
                nextEpBtn.setText("⏭ B" + (episode + 1));
                nextEpBtn.setVisibility(View.VISIBLE);
            }
        }
        if (titleLabel != null) titleLabel.setText(label);
    }

    private void updatePlaybackProgress() {
        if (videoView == null || userSeeking) return;
        int cur = videoView.getCurrentPosition();
        int dur = videoView.getDuration();
        if (dur > 0) {
            int p = (int) ((cur * 1000L) / dur);
            seekBar.setProgress(Math.max(0, Math.min(1000, p)));
            timeLabel.setText(fmtTime(cur / 1000) + " / " + fmtTime(dur / 1000));
        } else {
            timeLabel.setText(fmtTime(cur / 1000) + " / CANLI");
        }
    }

    private void pollRoomSync() {
        try {
            JSONObject body = new JSONObject();
            body.put("type", "poll");
            body.put("clientId", clientId);
            body.put("clientToken", clientToken);
            if (!roomPassword.isEmpty()) body.put("pwd", roomPassword);
            body.put("username", username);
            body.put("device", "Android Native");
            body.put("sinceRev", lastRoomRev);
            ApiClient.postJson("/api/rooms/" + ApiClient.enc(roomId) + "/sync", body, new ApiClient.JsonCallback() {
                @Override
                public void onSuccess(JSONObject res) {
                    applyRoomSnapshot(res);
                }

                @Override
                public void onError(String message) {}
            });
        } catch (Exception ignored) {
        }
    }

    private void applyRoomSnapshot(JSONObject res) {
        if (res == null) return;
        String tok = res.optString("clientToken", "");
        if (!tok.isEmpty()) clientToken = tok;
        String cid = res.optString("clientId", "");
        if (!cid.isEmpty()) clientId = cid;

        JSONObject roomObj = res.optJSONObject("room");
        JSONObject media = roomObj != null ? roomObj.optJSONObject("media") : res.optJSONObject("media");
        int pCount = roomObj != null ? roomObj.optInt("participantCount", 1) : res.optInt("participantCount", 1);
        long rev = roomObj != null ? roomObj.optLong("rev", lastRoomRev) : res.optLong("rev", lastRoomRev);
        lastRoomRev = rev;

        if (roomBadgeLabel != null) {
            roomBadgeLabel.setText("🟢 Oda: " + roomId + " • 👥 " + pCount + " Odada");
        }

        if (media != null && videoView != null) {
            String remoteUrl = ApiClient.absUrl(media.optString("url", ""));
            if (!remoteUrl.isEmpty() && !remoteUrl.contains("/resolve-catalog") && !remoteUrl.equals(currentStreamUrl)) {
                currentTitle = safeStr(media.optString("title", ""), currentTitle);
                updateHeaderLabels();
                loadStream(remoteUrl, (int) (media.optDouble("currentTime", 0.0) * 1000));
            } else {
                boolean remotePlaying = media.optBoolean("playing", true);
                double serverTime = res.optDouble("serverTime", System.currentTimeMillis() / 1000.0);
                double updatedAt = media.optDouble("updatedAt", serverTime);
                double rate = media.optDouble("rate", 1.0);
                double expectedSec = media.optDouble("currentTime", 0.0)
                        + (remotePlaying ? Math.max(0.0, serverTime - updatedAt) * rate : 0.0);
                int dur = videoView.getDuration();
                if (dur > 10_000) {
                    double localSec = videoView.getCurrentPosition() / 1000.0;
                    if (Math.abs(expectedSec - localSec) > 3.2 && !userSeeking) {
                        suppressOutboundSync = true;
                        videoView.seekTo((int) (expectedSec * 1000));
                        suppressOutboundSync = false;
                    }
                }
                if (remotePlaying && !videoView.isPlaying()) {
                    videoView.start();
                    playPauseBtn.setText("⏸ Duraklat");
                } else if (!remotePlaying && videoView.isPlaying()) {
                    videoView.pause();
                    playPauseBtn.setText("▶ Oynat");
                }
            }
        }

        if (roomObj != null && chatContainer != null) {
            JSONArray chatArr = roomObj.optJSONArray("chat");
            if (chatArr != null) {
                renderChatMessages(chatArr);
            }
        }
    }

    private void renderChatMessages(JSONArray chatArr) {
        String key = chatArr.length() + ":" + (chatArr.length() > 0 ? chatArr.optJSONObject(chatArr.length() - 1).optString("id", "") : "");
        if (key.equals(lastRenderedChatKey)) return;
        lastRenderedChatKey = key;
        chatContainer.removeAllViews();
        int start = Math.max(0, chatArr.length() - 35);
        for (int i = start; i < chatArr.length(); i++) {
            JSONObject m = chatArr.optJSONObject(i);
            if (m == null) continue;
            boolean sys = m.optBoolean("system", false);
            String u = m.optString("user", "Sistem");
            String t = m.optString("text", "");
            JSONObject an = m.optJSONObject("audioNote");
            if (an != null) {
                final String rawNoteUrl = an.optString("url", "");
                double durVal = an.optDouble("duration", 2.0);
                int durSec = Math.max(1, (int) Math.round(durVal));
                LinearLayout vnRow = new LinearLayout(this);
                vnRow.setOrientation(LinearLayout.HORIZONTAL);
                vnRow.setGravity(Gravity.CENTER_VERTICAL);
                vnRow.setPadding(0, dp(3), 0, dp(3));
                TextView nameTv = new TextView(this);
                nameTv.setText(u + ": ");
                nameTv.setTextColor(Color.parseColor("#E2E8F0"));
                nameTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
                vnRow.addView(nameTv);
                final Button playVnBtn = pillBtn("▶ Sesli Mesaj (" + durSec + "sn)", "#162033", Color.parseColor("#27DCC8"));
                playVnBtn.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        playRemoteVoiceNote(rawNoteUrl, playVnBtn);
                    }
                });
                vnRow.addView(playVnBtn);
                chatContainer.addView(vnRow);
                if (!t.isEmpty()) {
                    TextView subTv = new TextView(this);
                    subTv.setText("   " + t);
                    subTv.setTextColor(Color.parseColor("#CBD5E1"));
                    subTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
                    chatContainer.addView(subTv);
                }
                continue;
            }
            TextView tv = new TextView(this);
            tv.setText(sys ? ("• " + u + " " + t) : (u + ": " + t));
            tv.setTextColor(sys ? Color.parseColor("#27DCC8") : Color.parseColor("#E2E8F0"));
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
            tv.setPadding(0, dp(3), 0, dp(3));
            chatContainer.addView(tv);
        }
        chatScroll.post(new Runnable() {
            @Override
            public void run() {
                chatScroll.fullScroll(View.FOCUS_DOWN);
            }
        });
    }

    private void sendRoomPlaybackAction(String actionType, double sec) {
        if (roomId.isEmpty() || suppressOutboundSync) return;
        try {
            JSONObject body = new JSONObject();
            body.put("type", actionType);
            body.put("currentTime", sec);
            body.put("time", sec);
            body.put("clientId", clientId);
            body.put("clientToken", clientToken);
            if (!roomPassword.isEmpty()) body.put("pwd", roomPassword);
            body.put("username", username);
            body.put("device", "Android Native");
            ApiClient.postJson("/api/rooms/" + ApiClient.enc(roomId) + "/action", body, null);
        } catch (Exception ignored) {
        }
    }

    private void sendChatMessage() {
        if (roomId.isEmpty() || chatInput == null) return;
        String txt = chatInput.getText().toString().trim();
        if (txt.isEmpty()) return;
        chatInput.setText("");
        try {
            JSONObject body = new JSONObject();
            body.put("type", "chat");
            body.put("text", txt);
            body.put("clientId", clientId);
            body.put("clientToken", clientToken);
            if (!roomPassword.isEmpty()) body.put("pwd", roomPassword);
            body.put("username", username);
            body.put("device", "Android Native");
            ApiClient.postJson("/api/rooms/" + ApiClient.enc(roomId) + "/action", body, new ApiClient.JsonCallback() {
                @Override
                public void onSuccess(JSONObject data) {
                    applyRoomSnapshot(data);
                }

                @Override
                public void onError(String message) {}
            });
        } catch (Exception ignored) {
        }
    }

    private void enterNativePip() {
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
                        .setAspectRatio(new Rational(16, 9));
                enterPictureInPictureMode(b.build());
            } catch (Exception ignored) {
            }
        } else {
            Toast.makeText(this, "PiP için Android 8.0+ gereklidir.", Toast.LENGTH_SHORT).show();
        }
    }

    private void updateAutoPipState(boolean playing) {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
                        .setAspectRatio(new Rational(16, 9))
                        .setAutoEnterEnabled(playing);
                setPictureInPictureParams(b.build());
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT >= 26 && Build.VERSION.SDK_INT < 31 && videoView != null && videoView.isPlaying()) {
            enterNativePip();
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPipMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPipMode, newConfig);
        if (hudOverlay != null) hudOverlay.setVisibility(isInPipMode ? View.GONE : View.VISIBLE);
        if (roomPanel != null) roomPanel.setVisibility(isInPipMode ? View.GONE : View.VISIBLE);
    }

    @Override
    protected void onPause() {
        super.onPause();
        boolean inPip = Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode();
        if (!inPip) {
            isActivityVisible = false;
            handler.removeCallbacks(roomSyncLoop);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        isActivityVisible = true;
        if (!roomId.isEmpty() && !isFinishing()) {
            handler.removeCallbacks(roomSyncLoop);
            handler.post(roomSyncLoop);
        }
    }

    private void toggleLandscape() {
        landscapeLocked = !landscapeLocked;
        setRequestedOrientation(landscapeLocked
                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        if (roomPanel != null) {
            roomPanel.setVisibility(landscapeLocked ? View.GONE : View.VISIBLE);
        }
    }

    private void setHudVisible(boolean visible) {
        hudVisible = visible;
        if (hudOverlay != null) {
            hudOverlay.setVisibility(visible ? View.VISIBLE : View.GONE);
        }
        if (visible) {
            handler.removeCallbacks(autoHideHud);
            handler.postDelayed(autoHideHud, 4000L);
        }
    }

    private Button pillBtn(String text, String bgHex, int textCol) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(textCol);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        b.setPadding(dp(10), dp(4), dp(10), dp(4));
        GradientDrawable d = new GradientDrawable();
        d.setColor(Color.parseColor(bgHex));
        d.setCornerRadius(dp(8));
        b.setBackground(d);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(34));
        lp.setMargins(dp(3), 0, dp(3), 0);
        b.setLayoutParams(lp);
        return b;
    }

    private static String fmtTime(int totalSec) {
        int s = Math.max(0, totalSec);
        int h = s / 3600;
        int m = (s % 3600) / 60;
        int rem = s % 60;
        if (h > 0) return String.format(Locale.US, "%d:%02d:%02d", h, m, rem);
        return String.format(Locale.US, "%02d:%02d", m, rem);
    }

    private static String safeStr(String s, String def) {
        return (s != null && !s.trim().isEmpty()) ? s.trim() : def;
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private void playRemoteVoiceNote(String rawNoteUrl, final Button btn) {
        String fullUrl = ApiClient.absUrl(rawNoteUrl);
        if (fullUrl.isEmpty()) {
            Toast.makeText(this, "Sesli mesaj bağlantısı bulunamadı.", Toast.LENGTH_SHORT).show();
            return;
        }
        stopVoiceNotePlayer();
        try {
            voiceNotePlayer = new MediaPlayer();
            voiceNotePlayer.setDataSource(fullUrl);
            final CharSequence origText = btn.getText();
            btn.setText("⏳ Yükleniyor...");
            voiceNotePlayer.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer mp) {
                    btn.setText("⏸ Çalıyor...");
                    mp.start();
                }
            });
            voiceNotePlayer.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    btn.setText(origText);
                    stopVoiceNotePlayer();
                }
            });
            voiceNotePlayer.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    btn.setText(origText);
                    stopVoiceNotePlayer();
                    Toast.makeText(PlayerActivity.this, "Sesli mesaj oynatılamadı.", Toast.LENGTH_SHORT).show();
                    return true;
                }
            });
            voiceNotePlayer.prepareAsync();
        } catch (Exception e) {
            stopVoiceNotePlayer();
            Toast.makeText(this, "Sesli mesaj açılamadı.", Toast.LENGTH_SHORT).show();
        }
    }

    private void stopVoiceNotePlayer() {
        if (voiceNotePlayer != null) {
            try { voiceNotePlayer.stop(); } catch (Exception ignored) {}
            try { voiceNotePlayer.release(); } catch (Exception ignored) {}
            voiceNotePlayer = null;
        }
    }

    private void toggleVoiceNoteRecording() {
        if (roomId.isEmpty()) return;
        if (voiceRecorder != null) {
            finishVoiceNoteRecording(true);
            return;
        }
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission("android.permission.RECORD_AUDIO") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.RECORD_AUDIO"}, REQ_RECORD_AUDIO);
            return;
        }
        try {
            voiceRecordFile = new File(getCacheDir(), "wl_vnote_" + System.currentTimeMillis() + ".m4a");
            voiceRecorder = new MediaRecorder();
            voiceRecorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            voiceRecorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            voiceRecorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            voiceRecorder.setAudioSamplingRate(16000);
            voiceRecorder.setAudioEncodingBitRate(32000);
            voiceRecorder.setMaxDuration(24000);
            voiceRecorder.setOutputFile(voiceRecordFile.getAbsolutePath());
            voiceRecorder.prepare();
            voiceRecorder.start();
            voiceRecordStartMs = System.currentTimeMillis();
            if (voiceRecBtn != null) voiceRecBtn.setText("🔴 Gönder");
            Toast.makeText(this, "🎙️ Ses kaydediliyor... Göndermek için tekrar dokunun", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            finishVoiceNoteRecording(false);
            Toast.makeText(this, "Mikrofon başlatılamadı — izinleri kontrol edin.", Toast.LENGTH_SHORT).show();
        }
    }

    private void finishVoiceNoteRecording(boolean sendIt) {
        MediaRecorder rec = voiceRecorder;
        voiceRecorder = null;
        if (voiceRecBtn != null) voiceRecBtn.setText("🎙️");
        long elapsedMs = System.currentTimeMillis() - voiceRecordStartMs;
        if (rec != null) {
            try { rec.stop(); } catch (Exception ignored) { sendIt = false; }
            try { rec.release(); } catch (Exception ignored) {}
        }
        final File f = voiceRecordFile;
        voiceRecordFile = null;
        if (!sendIt || f == null || !f.exists() || f.length() < 64 || elapsedMs < 500L) {
            if (f != null) { try { f.delete(); } catch (Exception ignored) {} }
            return;
        }
        final double durSec = Math.max(0.8, Math.min(25.0, elapsedMs / 1000.0));
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    byte[] raw = new byte[(int) f.length()];
                    FileInputStream fis = new FileInputStream(f);
                    int off = 0;
                    while (off < raw.length) {
                        int n = fis.read(raw, off, raw.length - off);
                        if (n <= 0) break;
                        off += n;
                    }
                    fis.close();
                    f.delete();
                    String b64 = Base64.encodeToString(raw, Base64.NO_WRAP);
                    String dataUrl = "data:audio/mp4;base64," + b64;
                    JSONObject anPayload = new JSONObject();
                    anPayload.put("dataUrl", dataUrl);
                    anPayload.put("duration", Math.round(durSec * 10.0) / 10.0);
                    JSONObject chatBody = new JSONObject();
                    chatBody.put("type", "chat");
                    chatBody.put("text", "");
                    chatBody.put("audioNote", anPayload);
                    chatBody.put("clientId", clientId);
                    chatBody.put("clientToken", clientToken);
                    if (!roomPassword.isEmpty()) chatBody.put("pwd", roomPassword);
                    chatBody.put("username", username);
                    chatBody.put("device", "Android Native");
                    ApiClient.postJson("/api/rooms/" + ApiClient.enc(roomId) + "/action", chatBody, new ApiClient.JsonCallback() {
                        @Override
                        public void onSuccess(JSONObject data) {
                            applyRoomSnapshot(data);
                        }

                        @Override
                        public void onError(String message) {}
                    });
                } catch (Exception ignored) {}
            }
        }).start();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_RECORD_AUDIO && grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            toggleVoiceNoteRecording();
        }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        finishVoiceNoteRecording(false);
        stopVoiceNotePlayer();
        if (audioManager != null) {
            try { audioManager.abandonAudioFocus(null); } catch (Exception ignored) {}
        }
        if (videoView != null) {
            videoView.stopPlayback();
        }
        super.onDestroy();
    }
}
