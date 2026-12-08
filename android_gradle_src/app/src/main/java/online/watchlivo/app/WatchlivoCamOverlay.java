package online.watchlivo.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Outline;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.util.Range;
import android.util.Size;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;

import androidx.annotation.NonNull;

import java.io.ByteArrayOutputStream;
import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;

/**
 * Floating draggable camera bubbles overlay for Watchlivo rooms.
 * Uses Android Camera2 for local PiP + JPEG relay frames via /api/rave/voice-relay/{roomId}
 * so both mobile and desktop participants see each other seamlessly over video.
 */
public class WatchlivoCamOverlay extends FrameLayout {
    private static final String TAG = "WatchlivoCam";
    private static final int BUBBLE_W_DP = 90;
    private static final int BUBBLE_H_DP = 120;
    private static final int TARGET_CAM_FPS = 60;
    private static final long FRAME_INTERVAL_MS = 160;

    public interface FrameRelayCallback {
        void onFrameReady(String b64Jpeg);
        void onCameraStateChanged(boolean active);
        void onCameraError(String message);
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService netPool;
    private FrameRelayCallback relayCallback;

    private FrameLayout selfBubble;
    private TextureView selfTexture;
    private TextView selfTag;
    private CameraDevice cameraDevice;
    private CameraCaptureSession captureSession;
    private Surface previewSurface;

    private volatile boolean selfCamWanted = false;
    private volatile boolean useFrontCamera = true;
    private volatile boolean frameLoopRunning = false;
    private volatile boolean frameEncodeBusy = false;
    private String selfName = "Sen";
    private Size previewSize = new Size(640, 480);
    private Range<Integer> targetFpsRange = null;
    private int sensorOrientation = 90;
    private int lensFacing = CameraCharacteristics.LENS_FACING_FRONT;

    private static class RemoteBubble {
        FrameLayout container;
        ImageView imageView;
        TextView nameTag;
        Bitmap lastBitmap;
        volatile boolean decoding = false;
    }

    private final ConcurrentHashMap<String, RemoteBubble> remoteBubbles = new ConcurrentHashMap<>();
    private final Set<String> activeCamIds = Collections.synchronizedSet(new HashSet<>());

    public WatchlivoCamOverlay(Context ctx, ExecutorService pool) {
        super(ctx);
        this.netPool = pool;
        setClickable(false);
        setFocusable(false);
    }

    public void setRelayCallback(FrameRelayCallback cb) {
        this.relayCallback = cb;
    }

    public boolean isSelfCamOn() {
        return selfCamWanted;
    }

    public void startSelfCamera(String displayName) {
        this.selfName = (displayName != null && !displayName.trim().isEmpty()) ? displayName.trim() : "Sen";
        mainHandler.post(() -> {
            selfCamWanted = true;
            ensureSelfBubble();
            selfBubble.setVisibility(View.VISIBLE);
            selfTag.setText(selfName);
            bringToFront();
            if (selfTexture.isAvailable()) {
                openCamera2();
            }
            startFrameLoop();
            if (relayCallback != null) relayCallback.onCameraStateChanged(true);
        });
    }

    public void onHostPause() {
        mainHandler.post(() -> {
            stopFrameLoop();
            closeCamera2();
        });
    }

    public void onHostResume() {
        mainHandler.post(() -> {
            if (!selfCamWanted) return;
            ensureSelfBubble();
            if (selfBubble != null) selfBubble.setVisibility(View.VISIBLE);
            bringToFront();
            if (selfTexture != null && selfTexture.isAvailable()) {
                openCamera2();
            }
            startFrameLoop();
        });
    }

    public void stopSelfCamera() {
        mainHandler.post(() -> {
            selfCamWanted = false;
            stopFrameLoop();
            closeCamera2();
            if (selfBubble != null) {
                try { removeView(selfBubble); } catch (Throwable ignored) {}
                selfBubble = null;
                selfTexture = null;
                selfTag = null;
            }
            if (relayCallback != null) relayCallback.onCameraStateChanged(false);
        });
    }

    public void syncActiveCamPeers(final Map<String, String> peerIdToName) {
        final Set<String> nextIds = peerIdToName != null ? new HashSet<>(peerIdToName.keySet()) : Collections.emptySet();
        synchronized (activeCamIds) {
            activeCamIds.clear();
            activeCamIds.addAll(nextIds);
        }
        mainHandler.post(() -> {
            Set<String> activeIds = peerIdToName != null ? peerIdToName.keySet() : Collections.emptySet();
            for (String existing : new HashSet<>(remoteBubbles.keySet())) {
                if (!activeIds.contains(existing)) {
                    RemoteBubble rb = remoteBubbles.remove(existing);
                    if (rb != null) {
                        if (rb.imageView != null) {
                            try { rb.imageView.setImageDrawable(null); } catch (Throwable ignored) {}
                        }
                        if (rb.lastBitmap != null && !rb.lastBitmap.isRecycled()) {
                            try { rb.lastBitmap.recycle(); } catch (Throwable ignored) {}
                        }
                        rb.lastBitmap = null;
                        if (rb.container != null) {
                            try { removeView(rb.container); } catch (Throwable ignored) {}
                        }
                    }
                }
            }
            if (peerIdToName != null) {
                for (Map.Entry<String, String> en : peerIdToName.entrySet()) {
                    String pid = en.getKey();
                    String pname = en.getValue() != null && !en.getValue().trim().isEmpty() ? en.getValue().trim() : "Katılımcı";
                    RemoteBubble rb = remoteBubbles.get(pid);
                    if (rb == null) {
                        rb = createRemoteBubble(pid, pname);
                        remoteBubbles.put(pid, rb);
                    } else if (rb.nameTag != null) {
                        rb.nameTag.setText(pname);
                    }
                }
            }
            if (selfCamWanted || !remoteBubbles.isEmpty()) {
                bringToFront();
            }
        });
    }

    public void updateRemoteFrame(final String peerId, final String peerName, final byte[] jpegBytes) {
        if (peerId == null || peerId.isEmpty() || jpegBytes == null || jpegBytes.length == 0) return;
        if (!activeCamIds.contains(peerId)) return;
        RemoteBubble existing = remoteBubbles.get(peerId);
        if (existing != null && existing.decoding) return;
        if (existing != null) existing.decoding = true;

        netPool.execute(() -> {
            try {
                final Bitmap bmp = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.length);
                if (bmp == null) return;
                mainHandler.post(() -> {
                    if (!activeCamIds.contains(peerId)) {
                        if (!bmp.isRecycled()) {
                            try { bmp.recycle(); } catch (Throwable ignored) {}
                        }
                        return;
                    }
                    RemoteBubble rb = remoteBubbles.get(peerId);
                    if (rb == null) {
                        rb = createRemoteBubble(peerId, peerName != null ? peerName : "Katılımcı");
                        remoteBubbles.put(peerId, rb);
                    }
                    if (peerName != null && !peerName.isEmpty() && rb.nameTag != null) {
                        rb.nameTag.setText(peerName);
                    }
                    if (rb.imageView != null) {
                        Bitmap oldBmp = rb.lastBitmap;
                        rb.imageView.setImageBitmap(bmp);
                        rb.lastBitmap = bmp;
                        if (oldBmp != null && oldBmp != bmp && !oldBmp.isRecycled()) {
                            try { oldBmp.recycle(); } catch (Throwable ignored) {}
                        }
                    } else if (!bmp.isRecycled()) {
                        try { bmp.recycle(); } catch (Throwable ignored) {}
                    }
                });
            } catch (Throwable ignored) {
            } finally {
                if (existing != null) existing.decoding = false;
            }
        });
    }

    public void clearAll() {
        stopSelfCamera();
        activeCamIds.clear();
        mainHandler.post(() -> {
            for (RemoteBubble rb : remoteBubbles.values()) {
                if (rb != null) {
                    if (rb.imageView != null) {
                        try { rb.imageView.setImageDrawable(null); } catch (Throwable ignored) {}
                    }
                    if (rb.lastBitmap != null && !rb.lastBitmap.isRecycled()) {
                        try { rb.lastBitmap.recycle(); } catch (Throwable ignored) {}
                    }
                    rb.lastBitmap = null;
                    if (rb.container != null) {
                        try { removeView(rb.container); } catch (Throwable ignored) {}
                    }
                }
            }
            remoteBubbles.clear();
        });
    }

    private void ensureSelfBubble() {
        if (selfBubble != null) return;
        Context ctx = getContext();
        selfBubble = createRoundedBubbleContainer(ctx, Color.parseColor("#00F5D4"), 1.5f);

        selfTexture = new TextureView(ctx);
        selfTexture.setScaleX(useFrontCamera ? -1f : 1f);
        selfTexture.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(@NonNull SurfaceTexture surface, int width, int height) {
                configureTransform(width, height);
                if (selfCamWanted) openCamera2();
            }
            @Override
            public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
                configureTransform(width, height);
            }
            @Override
            public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture surface) {
                closeCamera2();
                return true;
            }
            @Override
            public void onSurfaceTextureUpdated(@NonNull SurfaceTexture surface) {}
        });
        selfBubble.addView(selfTexture, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ImageView flipBtn = new ImageView(ctx);
        flipBtn.setImageResource(R.drawable.ic_wl_cam_flip);
        flipBtn.setColorFilter(Color.WHITE);
        flipBtn.setPadding(dp(5), dp(5), dp(5), dp(5));
        GradientDrawable fbg = new GradientDrawable();
        fbg.setColor(Color.argb(170, 0, 0, 0));
        fbg.setCornerRadius(dp(99));
        flipBtn.setBackground(fbg);
        flipBtn.setOnClickListener(v -> {
            useFrontCamera = !useFrontCamera;
            if (selfTexture != null) selfTexture.setScaleX(useFrontCamera ? -1f : 1f);
            closeCamera2();
            if (selfCamWanted && selfTexture != null && selfTexture.isAvailable()) openCamera2();
        });
        LayoutParams flp = new LayoutParams(dp(24), dp(24), Gravity.TOP | Gravity.END);
        flp.setMargins(dp(4), dp(4), dp(4), dp(4));
        selfBubble.addView(flipBtn, flp);

        selfTag = makeNameTag(ctx, selfName);
        LayoutParams tlp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.START);
        tlp.setMargins(dp(5), dp(4), dp(5), dp(5));
        selfBubble.addView(selfTag, tlp);

        makeDraggable(selfBubble);
        LayoutParams lp = new LayoutParams(dp(BUBBLE_W_DP), dp(BUBBLE_H_DP), Gravity.BOTTOM | Gravity.START);
        lp.leftMargin = dp(12);
        lp.bottomMargin = dp(64);
        addView(selfBubble, lp);
    }

    private RemoteBubble createRemoteBubble(String peerId, String name) {
        Context ctx = getContext();
        RemoteBubble rb = new RemoteBubble();
        rb.container = createRoundedBubbleContainer(ctx, Color.parseColor("#44FFFFFF"), 1.0f);
        rb.imageView = new ImageView(ctx);
        rb.imageView.setScaleType(ImageView.ScaleType.CENTER_CROP);
        rb.container.addView(rb.imageView, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        rb.nameTag = makeNameTag(ctx, name);
        LayoutParams tlp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.START);
        tlp.setMargins(dp(5), dp(4), dp(5), dp(5));
        rb.container.addView(rb.nameTag, tlp);

        makeDraggable(rb.container);
        int idx = remoteBubbles.size();
        LayoutParams lp = new LayoutParams(dp(BUBBLE_W_DP), dp(BUBBLE_H_DP), Gravity.TOP | Gravity.END);
        lp.topMargin = dp(52) + (idx * dp(24));
        lp.rightMargin = dp(12) + ((idx % 2) * dp(18));
        addView(rb.container, lp);
        return rb;
    }

    private FrameLayout createRoundedBubbleContainer(Context ctx, int borderColor, float borderDp) {
        FrameLayout card = new FrameLayout(ctx);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#0D101A"));
        bg.setCornerRadius(dp(14));
        bg.setStroke(Math.max(1, Math.round(borderDp * getResources().getDisplayMetrics().density)), borderColor);
        card.setBackground(bg);
        card.setElevation(dp(6));
        card.setClipToOutline(true);
        card.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), dp(14));
            }
        });
        return card;
    }

    private TextView makeNameTag(Context ctx, String name) {
        TextView tv = new TextView(ctx);
        tv.setText(name);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setMaxLines(1);
        tv.setPadding(dp(6), dp(2), dp(6), dp(2));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.argb(185, 8, 11, 18));
        bg.setCornerRadius(dp(99));
        tv.setBackground(bg);
        return tv;
    }

    @SuppressLint("ClickableViewAccessibility")
    private void makeDraggable(final View target) {
        target.setOnTouchListener(new OnTouchListener() {
            float dX, dY;
            @Override
            public boolean onTouch(View v, MotionEvent ev) {
                switch (ev.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        dX = v.getX() - ev.getRawX();
                        dY = v.getY() - ev.getRawY();
                        v.bringToFront();
                        return true;
                    case MotionEvent.ACTION_MOVE: {
                        float nx = ev.getRawX() + dX;
                        float ny = ev.getRawY() + dY;
                        int pw = Math.max(v.getWidth(), getWidth());
                        int ph = Math.max(v.getHeight(), getHeight());
                        nx = Math.max(0f, Math.min(pw - v.getWidth(), nx));
                        ny = Math.max(0f, Math.min(ph - v.getHeight(), ny));
                        v.setX(nx);
                        v.setY(ny);
                        return true;
                    }
                    default:
                        return true;
                }
            }
        });
    }

    @SuppressLint("MissingPermission")
    private void openCamera2() {
        closeCamera2();
        if (!selfCamWanted || selfTexture == null || !selfTexture.isAvailable()) return;
        try {
            CameraManager cm = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
            if (cm == null) return;
            String[] ids = cm.getCameraIdList();
            if (ids == null || ids.length == 0) {
                if (relayCallback != null) relayCallback.onCameraError("Kamera bulunamadı");
                return;
            }
            int desiredFacing = useFrontCamera ? CameraCharacteristics.LENS_FACING_FRONT : CameraCharacteristics.LENS_FACING_BACK;
            String chosenId = ids[0];
            for (String id : ids) {
                CameraCharacteristics cc = cm.getCameraCharacteristics(id);
                Integer facing = cc.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == desiredFacing) {
                    chosenId = id;
                    break;
                }
            }
            CameraCharacteristics chosenCc = cm.getCameraCharacteristics(chosenId);
            Integer so = chosenCc.get(CameraCharacteristics.SENSOR_ORIENTATION);
            sensorOrientation = so != null ? so : 90;
            Integer lf = chosenCc.get(CameraCharacteristics.LENS_FACING);
            lensFacing = lf != null ? lf : desiredFacing;
            StreamConfigurationMap scMap = chosenCc.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            Range<Integer>[] fpsRanges = chosenCc.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
            targetFpsRange = chooseTargetFpsRange(fpsRanges);
            previewSize = choosePreviewSize(scMap);
            cm.openCamera(chosenId, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(@NonNull CameraDevice camera) {
                    if (!selfCamWanted || selfTexture == null || !selfTexture.isAvailable()) {
                        try { camera.close(); } catch (Throwable ignored) {}
                        return;
                    }
                    cameraDevice = camera;
                    startPreviewSession(camera);
                }
                @Override
                public void onDisconnected(@NonNull CameraDevice camera) {
                    try { camera.close(); } catch (Throwable ignored) {}
                    if (cameraDevice == camera) cameraDevice = null;
                }
                @Override
                public void onError(@NonNull CameraDevice camera, int error) {
                    try { camera.close(); } catch (Throwable ignored) {}
                    if (cameraDevice == camera) cameraDevice = null;
                    if (relayCallback != null) relayCallback.onCameraError("Kamera açılamadı (" + error + ")");
                }
            }, mainHandler);
        } catch (SecurityException se) {
            if (relayCallback != null) relayCallback.onCameraError("Kamera izni gerekli");
        } catch (CameraAccessException ce) {
            Log.w(TAG, "Camera2 access failed", ce);
            if (relayCallback != null) relayCallback.onCameraError("Kamera kullanılamıyor");
        } catch (Throwable t) {
            Log.w(TAG, "Camera2 error", t);
        }
    }

    private static Range<Integer> chooseTargetFpsRange(Range<Integer>[] ranges) {
        if (ranges == null || ranges.length == 0) return new Range<>(TARGET_CAM_FPS, TARGET_CAM_FPS);
        Range<Integer> best = null;
        int bestTier = -1;
        int bestLower = -1;
        int bestUpper = -1;
        for (Range<Integer> r : ranges) {
            if (r == null) continue;
            int lo = r.getLower();
            int hi = r.getUpper();
            int tier;
            if (lo == TARGET_CAM_FPS && hi == TARGET_CAM_FPS) tier = 4;
            else if (hi == TARGET_CAM_FPS) tier = 3;
            else if (lo <= TARGET_CAM_FPS && hi >= TARGET_CAM_FPS) tier = 2;
            else if (lo == hi) tier = 1;
            else tier = 0;
            if (tier > bestTier
                || (tier == bestTier && hi > bestUpper)
                || (tier == bestTier && hi == bestUpper && lo > bestLower)) {
                best = r;
                bestTier = tier;
                bestLower = lo;
                bestUpper = hi;
            }
        }
        return best != null ? best : new Range<>(TARGET_CAM_FPS, TARGET_CAM_FPS);
    }

    private static Size choosePreviewSize(StreamConfigurationMap scMap) {
        Size[] choices = scMap != null ? scMap.getOutputSizes(SurfaceTexture.class) : null;
        if (choices == null || choices.length == 0) return new Size(640, 480);
        Size best60 = null;
        int best60Diff = Integer.MAX_VALUE;
        Size bestAny = null;
        int bestAnyDiff = Integer.MAX_VALUE;
        for (Size s : choices) {
            if (s.getWidth() >= 320 && s.getHeight() >= 240 && s.getWidth() <= 1280 && s.getHeight() <= 720) {
                int diff = Math.abs(s.getWidth() - 640) + Math.abs(s.getHeight() - 480);
                boolean supports60 = false;
                try {
                    long minDurNs = scMap.getOutputMinFrameDuration(SurfaceTexture.class, s);
                    supports60 = (minDurNs > 0 && minDurNs <= 17_000_000L);
                } catch (Throwable ignored) {}
                if (supports60 && diff < best60Diff) {
                    best60Diff = diff;
                    best60 = s;
                }
                if (diff < bestAnyDiff) {
                    bestAnyDiff = diff;
                    bestAny = s;
                }
            }
        }
        if (best60 != null) return best60;
        if (bestAny != null) return bestAny;
        for (Size s : choices) {
            int diff = Math.abs(s.getWidth() - 640) + Math.abs(s.getHeight() - 480);
            if (diff < bestAnyDiff) {
                bestAnyDiff = diff;
                bestAny = s;
            }
        }
        return bestAny != null ? bestAny : choices[0];
    }

    private void configureTransform(int viewWidth, int viewHeight) {
        if (selfTexture == null || previewSize == null || viewWidth <= 0 || viewHeight <= 0) return;
        mainHandler.post(() -> {
            if (selfTexture == null) return;
            try {
                WindowManager wm = (WindowManager) getContext().getSystemService(Context.WINDOW_SERVICE);
                int rotation = (wm != null && wm.getDefaultDisplay() != null) ? wm.getDefaultDisplay().getRotation() : Surface.ROTATION_0;
                Matrix matrix = new Matrix();
                float centerX = viewWidth / 2f;
                float centerY = viewHeight / 2f;
                boolean swapped = (rotation == Surface.ROTATION_0 || rotation == Surface.ROTATION_180);
                float bufW = swapped ? previewSize.getHeight() : previewSize.getWidth();
                float bufH = swapped ? previewSize.getWidth() : previewSize.getHeight();
                if (bufW <= 0f || bufH <= 0f) { bufW = viewWidth; bufH = viewHeight; }
                float viewRatio = (float) viewWidth / (float) viewHeight;
                float bufRatio = bufW / bufH;
                float scaleX = 1f;
                float scaleY = 1f;
                if (bufRatio > viewRatio) {
                    scaleX = bufRatio / viewRatio;
                } else {
                    scaleY = viewRatio / bufRatio;
                }
                matrix.setScale(scaleX, scaleY, centerX, centerY);
                if (rotation == Surface.ROTATION_90) {
                    matrix.postRotate(270f, centerX, centerY);
                } else if (rotation == Surface.ROTATION_270) {
                    matrix.postRotate(90f, centerX, centerY);
                } else if (rotation == Surface.ROTATION_180) {
                    matrix.postRotate(180f, centerX, centerY);
                }
                selfTexture.setTransform(matrix);
                selfTexture.setScaleX(lensFacing == CameraCharacteristics.LENS_FACING_FRONT ? -1f : 1f);
            } catch (Throwable ignored) {}
        });
    }

    private void startPreviewSession(final CameraDevice camera) {
        try {
            SurfaceTexture st = selfTexture.getSurfaceTexture();
            if (st == null) return;
            st.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
            configureTransform(selfTexture.getWidth(), selfTexture.getHeight());
            previewSurface = new Surface(st);
            CaptureRequest.Builder tmpBuilder;
            try {
                tmpBuilder = camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
            } catch (Throwable ignored) {
                tmpBuilder = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            }
            final CaptureRequest.Builder builder = tmpBuilder;
            builder.addTarget(previewSurface);
            builder.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
            try {
                if (targetFpsRange != null) {
                    builder.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, targetFpsRange);
                }
            } catch (Throwable ignored) {}
            try {
                builder.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF);
            } catch (Throwable ignored) {}
            try {
                builder.set(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE, CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE_OFF);
            } catch (Throwable ignored) {}
            camera.createCaptureSession(Collections.singletonList(previewSurface), new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(@NonNull CameraCaptureSession session) {
                    if (!selfCamWanted || cameraDevice != camera) {
                        try { session.close(); } catch (Throwable ignored) {}
                        return;
                    }
                    captureSession = session;
                    try {
                        session.setRepeatingRequest(builder.build(), null, mainHandler);
                    } catch (Throwable ignored) {}
                }
                @Override
                public void onConfigureFailed(@NonNull CameraCaptureSession session) {
                    Log.w(TAG, "Camera2 session configure failed");
                    stopSelfCamera();
                    if (relayCallback != null) relayCallback.onCameraError("Kamera önizlemesi başlatılamadı");
                }
            }, mainHandler);
        } catch (Throwable t) {
            Log.w(TAG, "startPreviewSession failed", t);
            stopSelfCamera();
            if (relayCallback != null) relayCallback.onCameraError("Kamera başlatılamadı");
        }
    }

    private void closeCamera2() {
        if (captureSession != null) {
            try { captureSession.close(); } catch (Throwable ignored) {}
            captureSession = null;
        }
        if (cameraDevice != null) {
            try { cameraDevice.close(); } catch (Throwable ignored) {}
            cameraDevice = null;
        }
        if (previewSurface != null) {
            try { previewSurface.release(); } catch (Throwable ignored) {}
            previewSurface = null;
        }
    }

    private final Runnable frameCaptureRunnable = new Runnable() {
        @Override
        public void run() {
            if (!frameLoopRunning || !selfCamWanted) return;
            if (!frameEncodeBusy && selfTexture != null && selfTexture.isAvailable() && relayCallback != null) {
                try {
                    final Bitmap bmp = selfTexture.getBitmap(200, 150);
                    if (bmp != null) {
                        frameEncodeBusy = true;
                        netPool.execute(() -> {
                            try {
                                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                bmp.compress(Bitmap.CompressFormat.JPEG, 52, baos);
                                byte[] bytes = baos.toByteArray();
                                String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                                if (b64.length() > 44000) {
                                    baos.reset();
                                    bmp.compress(Bitmap.CompressFormat.JPEG, 40, baos);
                                    bytes = baos.toByteArray();
                                    b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                                }
                                bmp.recycle();
                                if (b64.length() <= 46000) {
                                    relayCallback.onFrameReady(b64);
                                }
                            } catch (Throwable ignored) {
                            } finally {
                                frameEncodeBusy = false;
                            }
                        });
                    }
                } catch (Throwable ignored) {}
            }
            mainHandler.postDelayed(this, FRAME_INTERVAL_MS);
        }
    };

    private void startFrameLoop() {
        if (frameLoopRunning) return;
        frameLoopRunning = true;
        mainHandler.removeCallbacks(frameCaptureRunnable);
        mainHandler.postDelayed(frameCaptureRunnable, FRAME_INTERVAL_MS);
    }

    private void stopFrameLoop() {
        frameLoopRunning = false;
        mainHandler.removeCallbacks(frameCaptureRunnable);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
