package online.watchlivo.app;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Color;
import android.graphics.PorterDuff;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Watchlivo dark OLED glass bottom-sheets & Netflix-style in-player modals.
 */
public class WatchlivoSheets {
    public static class SheetItem {
        public final int iconRes;
        public final String title;
        public final String rightTag;
        public final int accentColor;
        public final Runnable onClick;

        public SheetItem(int iconRes, String title, String rightTag, int accentColor, Runnable onClick) {
            this.iconRes = iconRes;
            this.title = title;
            this.rightTag = rightTag;
            this.accentColor = accentColor;
            this.onClick = onClick;
        }
    }

    public interface SeasonsFetcher {
        void fetch(int seasonNum, SeasonsCallback cb);
    }

    public interface SeasonsCallback {
        void onResult(JSONObject data);
    }

    public interface AudioPickListener {
        void onPick(int audioIndex);
    }

    public interface SubPickListener {
        void onPick(int subIndex);
    }

    public interface SubOffsetListener {
        double onNudge(double deltaSec);
    }

    public interface QualityServerPickListener {
        void onPickQuality(int qualityIndex);
        void onPickServer(int serverIndex);
    }

    public interface EpisodePickListener {
        void onPick(int seasonNum, int episodeNum);
    }

    public interface SpeedPickListener {
        void onPick(double speed);
    }

    public interface InputSubmitListener {
        void onSubmit(String value);
    }

    public interface PollCreateListener {
        void onCreate(String question, String opt1, String opt2);
    }

    public static void showActionSheet(
        Context ctx, String title, String subtitle,
        List<SheetItem> items, View optionalHeaderView
    ) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, title, subtitle, dlg);

        if (optionalHeaderView != null) {
            root.addView(optionalHeaderView);
        }

        ScrollView sv = new ScrollView(ctx);
        sv.setVerticalScrollBarEnabled(false);
        LinearLayout list = new LinearLayout(ctx);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(ctx, 14), dp(ctx, 4), dp(ctx, 14), dp(ctx, 18));

        for (final SheetItem item : items) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(ctx, 14), dp(ctx, 12), dp(ctx, 14), dp(ctx, 12));
            GradientDrawable rowBg = new GradientDrawable();
            rowBg.setColor(Color.parseColor("#141926"));
            rowBg.setCornerRadius(dp(ctx, 12));
            rowBg.setStroke(dp(ctx, 1), Color.parseColor("#1EFFFFFF"));
            row.setBackground(rowBg);

            if (item.iconRes != 0) {
                ImageView iv = new ImageView(ctx);
                iv.setImageResource(item.iconRes);
                iv.setColorFilter(item.accentColor != 0 ? item.accentColor : Color.WHITE, PorterDuff.Mode.SRC_IN);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(dp(ctx, 20), dp(ctx, 20));
                ilp.setMarginEnd(dp(ctx, 12));
                row.addView(iv, ilp);
            }

            TextView tv = new TextView(ctx);
            tv.setText(item.title);
            tv.setTextColor(Color.WHITE);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            tv.setTypeface(Typeface.DEFAULT_BOLD);
            tv.setMaxLines(1);
            tv.setEllipsize(TextUtils.TruncateAt.END);
            row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (item.rightTag != null && !item.rightTag.isEmpty()) {
                TextView badge = new TextView(ctx);
                badge.setText(item.rightTag);
                badge.setTextColor(item.accentColor != 0 ? item.accentColor : Color.parseColor("#94A3B8"));
                badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                badge.setTypeface(Typeface.DEFAULT_BOLD);
                badge.setPadding(dp(ctx, 8), 0, 0, 0);
                row.addView(badge);
            }

            row.setOnClickListener(v -> {
                dlg.dismiss();
                if (item.onClick != null) item.onClick.run();
            });

            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.bottomMargin = dp(ctx, 8);
            list.addView(row, rlp);
        }

        sv.addView(list);
        LinearLayout.LayoutParams svLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        root.addView(sv, svLp);

        int maxH = Math.round(ctx.getResources().getDisplayMetrics().heightPixels * 0.72f);
        showSheetDialog(ctx, dlg, wrapMaxHeight(ctx, root, maxH));
    }

    public static void showNetflixAudioSubSheet(
        Context ctx,
        List<WatchlivoCatalogResolver.AudioOption> audioTracks,
        int selectedAudioIdx,
        List<WatchlivoCatalogResolver.SubtitleOption> subtitleTracks,
        int selectedSubIdx,
        final AudioPickListener onAudioPicked,
        final SubPickListener onSubPicked
    ) {
        showNetflixAudioSubSheet(ctx, audioTracks, selectedAudioIdx, subtitleTracks, selectedSubIdx, 0.0, onAudioPicked, onSubPicked, null);
    }

    public static void showNetflixAudioSubSheet(
        Context ctx,
        List<WatchlivoCatalogResolver.AudioOption> audioTracks,
        int selectedAudioIdx,
        List<WatchlivoCatalogResolver.SubtitleOption> subtitleTracks,
        int selectedSubIdx,
        double currentSubOffsetSec,
        final AudioPickListener onAudioPicked,
        final SubPickListener onSubPicked,
        final SubOffsetListener onSubOffsetNudge
    ) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, "Ses ve Altyazılar", null, dlg);

        LinearLayout cols = new LinearLayout(ctx);
        cols.setOrientation(LinearLayout.HORIZONTAL);
        cols.setPadding(dp(ctx, 14), dp(ctx, 6), dp(ctx, 14), dp(ctx, 20));

        // Left Column: Audio
        LinearLayout audioCol = new LinearLayout(ctx);
        audioCol.setOrientation(LinearLayout.VERTICAL);
        TextView audHdr = makeColumnHeader(ctx, "Ses");
        audioCol.addView(audHdr);

        ScrollView audSv = new ScrollView(ctx);
        audSv.setVerticalScrollBarEnabled(false);
        LinearLayout audList = new LinearLayout(ctx);
        audList.setOrientation(LinearLayout.VERTICAL);

        if (audioTracks == null || audioTracks.isEmpty()) {
            audList.addView(makeTrackChoiceRow(ctx, "Orijinal", true, () -> dlg.dismiss()));
        } else {
            for (int i = 0; i < audioTracks.size(); i++) {
                final int idx = i;
                boolean active = (i == selectedAudioIdx) || (selectedAudioIdx < 0 && i == 0);
                audList.addView(makeTrackChoiceRow(ctx, audioTracks.get(i).label, active, () -> {
                    dlg.dismiss();
                    if (onAudioPicked != null) onAudioPicked.onPick(idx);
                }));
            }
        }
        audSv.addView(audList);
        audioCol.addView(audSv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        cols.addView(audioCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        View divider = new View(ctx);
        divider.setBackgroundColor(Color.parseColor("#1EFFFFFF"));
        LinearLayout.LayoutParams divLp = new LinearLayout.LayoutParams(dp(ctx, 1), ViewGroup.LayoutParams.MATCH_PARENT);
        divLp.setMarginStart(dp(ctx, 10));
        divLp.setMarginEnd(dp(ctx, 10));
        cols.addView(divider, divLp);

        // Right Column: Subtitles
        LinearLayout subCol = new LinearLayout(ctx);
        subCol.setOrientation(LinearLayout.VERTICAL);
        subCol.addView(makeColumnHeader(ctx, "Altyazılar"));

        ScrollView subSv = new ScrollView(ctx);
        subSv.setVerticalScrollBarEnabled(false);
        LinearLayout subList = new LinearLayout(ctx);
        subList.setOrientation(LinearLayout.VERTICAL);

        subList.addView(makeTrackChoiceRow(ctx, "Kapalı", selectedSubIdx < 0, () -> {
            dlg.dismiss();
            if (onSubPicked != null) onSubPicked.onPick(-1);
        }));

        if (subtitleTracks != null) {
            for (int i = 0; i < subtitleTracks.size(); i++) {
                final int idx = i;
                boolean active = (i == selectedSubIdx);
                subList.addView(makeTrackChoiceRow(ctx, subtitleTracks.get(i).label, active, () -> {
                    dlg.dismiss();
                    if (onSubPicked != null) onSubPicked.onPick(idx);
                }));
            }
        }
        subSv.addView(subList);
        subCol.addView(subSv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        cols.addView(subCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        root.addView(cols);

        if (onSubOffsetNudge != null) {
            LinearLayout syncBar = new LinearLayout(ctx);
            syncBar.setOrientation(LinearLayout.HORIZONTAL);
            syncBar.setGravity(Gravity.CENTER_VERTICAL);
            syncBar.setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 14));

            final TextView offLbl = new TextView(ctx);
            offLbl.setTextColor(Color.parseColor("#CBD5E1"));
            offLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            offLbl.setTypeface(Typeface.DEFAULT_BOLD);
            offLbl.setText(formatOffsetLabel(currentSubOffsetSec));
            syncBar.addView(offLbl, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            TextView decBtn = makeTimingPill(ctx, "-0.5s");
            decBtn.setOnClickListener(v -> {
                double next = onSubOffsetNudge.onNudge(-0.5);
                offLbl.setText(formatOffsetLabel(next));
            });
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dlp.setMarginEnd(dp(ctx, 8));
            syncBar.addView(decBtn, dlp);

            TextView incBtn = makeTimingPill(ctx, "+0.5s");
            incBtn.setOnClickListener(v -> {
                double next = onSubOffsetNudge.onNudge(0.5);
                offLbl.setText(formatOffsetLabel(next));
            });
            syncBar.addView(incBtn);
            root.addView(syncBar);
        }

        int maxH = Math.round(ctx.getResources().getDisplayMetrics().heightPixels * 0.68f);
        showSheetDialog(ctx, dlg, wrapMaxHeight(ctx, root, maxH));
    }

    private static String formatOffsetLabel(double sec) {
        if (Math.abs(sec) < 0.05) return "Zamanlama: 0.0s";
        return String.format(java.util.Locale.US, "Zamanlama: %s%.1fs", sec > 0 ? "+" : "", sec);
    }

    private static TextView makeTimingPill(Context ctx, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setPadding(dp(ctx, 12), dp(ctx, 6), dp(ctx, 12), dp(ctx, 6));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#182032"));
        bg.setCornerRadius(dp(ctx, 99));
        bg.setStroke(dp(ctx, 1), Color.parseColor("#33FFFFFF"));
        tv.setBackground(bg);
        return tv;
    }

    public static void showNetflixQualityServerSheet(
        Context ctx,
        List<String> qualityLabels,
        int selectedQualityIdx,
        List<WatchlivoCatalogResolver.StreamServer> servers,
        int selectedServerIdx,
        final QualityServerPickListener listener
    ) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, "Görüntü Kalitesi ve Sunucu", null, dlg);

        LinearLayout cols = new LinearLayout(ctx);
        cols.setOrientation(LinearLayout.HORIZONTAL);
        cols.setPadding(dp(ctx, 14), dp(ctx, 6), dp(ctx, 14), dp(ctx, 20));

        LinearLayout qCol = new LinearLayout(ctx);
        qCol.setOrientation(LinearLayout.VERTICAL);
        qCol.addView(makeColumnHeader(ctx, "Çözünürlük"));

        ScrollView qSv = new ScrollView(ctx);
        qSv.setVerticalScrollBarEnabled(false);
        LinearLayout qList = new LinearLayout(ctx);
        qList.setOrientation(LinearLayout.VERTICAL);
        qList.addView(makeTrackChoiceRow(ctx, "Otomatik (En Yüksek HD)", selectedQualityIdx < 0, () -> {
            dlg.dismiss();
            if (listener != null) listener.onPickQuality(-1);
        }));
        if (qualityLabels != null) {
            for (int i = 0; i < qualityLabels.size(); i++) {
                final int idx = i;
                qList.addView(makeTrackChoiceRow(ctx, qualityLabels.get(i), i == selectedQualityIdx, () -> {
                    dlg.dismiss();
                    if (listener != null) listener.onPickQuality(idx);
                }));
            }
        }
        qSv.addView(qList);
        qCol.addView(qSv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        cols.addView(qCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        View vDiv = new View(ctx);
        vDiv.setBackgroundColor(Color.parseColor("#1AFFFFFF"));
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(dp(ctx, 1), ViewGroup.LayoutParams.MATCH_PARENT);
        dlp.setMarginStart(dp(ctx, 8));
        dlp.setMarginEnd(dp(ctx, 8));
        cols.addView(vDiv, dlp);

        LinearLayout sCol = new LinearLayout(ctx);
        sCol.setOrientation(LinearLayout.VERTICAL);
        sCol.addView(makeColumnHeader(ctx, "Yayın Sunucusu"));

        ScrollView sSv = new ScrollView(ctx);
        sSv.setVerticalScrollBarEnabled(false);
        LinearLayout sList = new LinearLayout(ctx);
        sList.setOrientation(LinearLayout.VERTICAL);
        if (servers == null || servers.isEmpty()) {
            sList.addView(makeTrackChoiceRow(ctx, "Varsayılan Sunucu", true, dlg::dismiss));
        } else {
            for (int i = 0; i < servers.size(); i++) {
                final int idx = i;
                WatchlivoCatalogResolver.StreamServer srv = servers.get(i);
                String lbl = (srv.sourceLabel != null && !srv.sourceLabel.isEmpty()) ? srv.sourceLabel : srv.label;
                sList.addView(makeTrackChoiceRow(ctx, lbl, i == selectedServerIdx, () -> {
                    dlg.dismiss();
                    if (listener != null) listener.onPickServer(idx);
                }));
            }
        }
        sSv.addView(sList);
        sCol.addView(sSv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        cols.addView(sCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        root.addView(cols);
        int maxH = Math.round(ctx.getResources().getDisplayMetrics().heightPixels * 0.65f);
        showSheetDialog(ctx, dlg, wrapMaxHeight(ctx, root, maxH));
    }

    public static void showNetflixEpisodesSheet(
        final Context ctx,
        String seriesTitle,
        final int currentSeason,
        final int currentEpisode,
        final SeasonsFetcher fetcher,
        final EpisodePickListener onEpisodePicked
    ) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, seriesTitle != null && !seriesTitle.isEmpty() ? seriesTitle : "Bölümler",
            currentSeason + ". Sezon · " + currentEpisode + ". Bölüm", dlg);

        // Horizontal season tabs bar
        HorizontalScrollView seasonScroll = new HorizontalScrollView(ctx);
        seasonScroll.setHorizontalScrollBarEnabled(false);
        seasonScroll.setPadding(dp(ctx, 14), dp(ctx, 4), dp(ctx, 14), dp(ctx, 10));
        final LinearLayout seasonRow = new LinearLayout(ctx);
        seasonRow.setOrientation(LinearLayout.HORIZONTAL);
        seasonScroll.addView(seasonRow);
        root.addView(seasonScroll);

        final ProgressBar pb = new ProgressBar(ctx);
        pb.setPadding(0, dp(ctx, 20), 0, dp(ctx, 20));
        LinearLayout.LayoutParams pbLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pbLp.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(pb, pbLp);

        ScrollView epScroll = new ScrollView(ctx);
        epScroll.setVerticalScrollBarEnabled(false);
        final LinearLayout epList = new LinearLayout(ctx);
        epList.setOrientation(LinearLayout.VERTICAL);
        epList.setPadding(dp(ctx, 14), 0, dp(ctx, 14), dp(ctx, 20));
        epScroll.addView(epList);
        root.addView(epScroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        final int[] activeSeason = new int[]{Math.max(1, currentSeason)};
        final SeasonsCallback[] onDataHolder = new SeasonsCallback[1];
        onDataHolder[0] = data -> {
            pb.setVisibility(View.GONE);
            seasonRow.removeAllViews();
            epList.removeAllViews();

            JSONArray seasonsArr = data != null ? data.optJSONArray("seasons") : null;
            List<Integer> sNums = new ArrayList<>();
            List<String> sNames = new ArrayList<>();
            if (seasonsArr != null && seasonsArr.length() > 0) {
                for (int i = 0; i < seasonsArr.length(); i++) {
                    JSONObject s = seasonsArr.optJSONObject(i);
                    if (s == null) continue;
                    int sn = s.optInt("season", i + 1);
                    if (sn <= 0) continue;
                    sNums.add(sn);
                    sNames.add(s.optString("name", sn + ". Sezon"));
                }
            }
            if (sNums.isEmpty()) {
                sNums.add(activeSeason[0]);
                sNames.add(activeSeason[0] + ". Sezon");
            }

            for (int i = 0; i < sNums.size(); i++) {
                final int sn = sNums.get(i);
                boolean sel = (sn == activeSeason[0]);
                TextView tab = new TextView(ctx);
                tab.setText(sNames.get(i));
                tab.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                tab.setTypeface(Typeface.DEFAULT_BOLD);
                tab.setTextColor(sel ? Color.WHITE : Color.parseColor("#94A3B8"));
                tab.setPadding(dp(ctx, 14), dp(ctx, 8), dp(ctx, 14), dp(ctx, 8));
                GradientDrawable tbg = new GradientDrawable();
                tbg.setColor(sel ? Color.parseColor("#E50914") : Color.parseColor("#181D2B"));
                tbg.setCornerRadius(dp(ctx, 99));
                tab.setBackground(tbg);
                LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                tlp.setMarginEnd(dp(ctx, 8));
                tab.setOnClickListener(v -> {
                    activeSeason[0] = sn;
                    pb.setVisibility(View.VISIBLE);
                    epList.removeAllViews();
                    fetcher.fetch(sn, onDataHolder[0]);
                });
                seasonRow.addView(tab, tlp);
            }

            JSONArray eps = data != null ? data.optJSONArray("episodes") : null;
            int count = (eps != null && eps.length() > 0) ? eps.length() : 10;
            for (int i = 0; i < count; i++) {
                JSONObject ep = eps != null ? eps.optJSONObject(i) : null;
                final int epNum = ep != null ? ep.optInt("episode", i + 1) : (i + 1);
                String epTitle = ep != null ? ep.optString("name", epNum + ". Bölüm") : (epNum + ". Bölüm");
                String runtime = (ep != null && ep.optInt("runtime", 0) > 0) ? (ep.optInt("runtime") + " dk") : "";
                boolean isCur = (activeSeason[0] == currentSeason && epNum == currentEpisode);

                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(dp(ctx, 14), dp(ctx, 12), dp(ctx, 14), dp(ctx, 12));
                GradientDrawable rbg = new GradientDrawable();
                rbg.setColor(Color.parseColor(isCur ? "#26E50914" : "#141926"));
                rbg.setCornerRadius(dp(ctx, 12));
                rbg.setStroke(dp(ctx, 1), Color.parseColor(isCur ? "#E50914" : "#1EFFFFFF"));
                row.setBackground(rbg);

                TextView numTv = new TextView(ctx);
                numTv.setText(String.valueOf(epNum));
                numTv.setTextColor(isCur ? Color.parseColor("#E50914") : Color.parseColor("#94A3B8"));
                numTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                numTv.setTypeface(Typeface.DEFAULT_BOLD);
                numTv.setMinWidth(dp(ctx, 28));
                row.addView(numTv);

                LinearLayout txtCol = new LinearLayout(ctx);
                txtCol.setOrientation(LinearLayout.VERTICAL);
                TextView titleTv = new TextView(ctx);
                titleTv.setText(epTitle);
                titleTv.setTextColor(Color.WHITE);
                titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                titleTv.setTypeface(Typeface.DEFAULT_BOLD);
                titleTv.setMaxLines(1);
                titleTv.setEllipsize(TextUtils.TruncateAt.END);
                txtCol.addView(titleTv);
                if (!runtime.isEmpty()) {
                    TextView rtTv = new TextView(ctx);
                    rtTv.setText(runtime);
                    rtTv.setTextColor(Color.parseColor("#94A3B8"));
                    rtTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                    txtCol.addView(rtTv);
                }
                row.addView(txtCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                if (isCur) {
                    ImageView chk = new ImageView(ctx);
                    chk.setImageResource(R.drawable.ic_wl_check);
                    chk.setColorFilter(Color.parseColor("#E50914"), PorterDuff.Mode.SRC_IN);
                    row.addView(chk, new LinearLayout.LayoutParams(dp(ctx, 18), dp(ctx, 18)));
                }

                row.setOnClickListener(v -> {
                    dlg.dismiss();
                    if (onEpisodePicked != null) onEpisodePicked.onPick(activeSeason[0], epNum);
                });

                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.bottomMargin = dp(ctx, 8);
                epList.addView(row, rlp);
            }
        };

        int maxH = Math.round(ctx.getResources().getDisplayMetrics().heightPixels * 0.70f);
        showSheetDialog(ctx, dlg, wrapMaxHeight(ctx, root, maxH));

        fetcher.fetch(activeSeason[0], onDataHolder[0]);
    }

    public static void showNetflixSpeedSheet(Context ctx, float currentSpeed, final SpeedPickListener onSpeedPicked) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, "Oynatma Hızı", null, dlg);

        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(dp(ctx, 14), dp(ctx, 10), dp(ctx, 14), dp(ctx, 22));

        final double[] rates = new double[]{0.5, 0.75, 1.0, 1.25, 1.5, 2.0};
        final String[] labels = new String[]{"0.5x", "0.75x", "1x", "1.25x", "1.5x", "2x"};
        for (int i = 0; i < rates.length; i++) {
            final double r = rates[i];
            boolean sel = Math.abs(currentSpeed - r) < 0.06f;
            TextView pill = new TextView(ctx);
            pill.setText(labels[i]);
            pill.setGravity(Gravity.CENTER);
            pill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            pill.setTypeface(Typeface.DEFAULT_BOLD);
            pill.setTextColor(Color.WHITE);
            pill.setPadding(0, dp(ctx, 12), 0, dp(ctx, 12));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(Color.parseColor(sel ? "#E50914" : "#151A28"));
            bg.setCornerRadius(dp(ctx, 12));
            bg.setStroke(dp(ctx, 1), Color.parseColor(sel ? "#E50914" : "#24FFFFFF"));
            pill.setBackground(bg);
            pill.setOnClickListener(v -> {
                dlg.dismiss();
                if (onSpeedPicked != null) onSpeedPicked.onPick(r);
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (i + 1 < rates.length) lp.setMarginEnd(dp(ctx, 6));
            row.addView(pill, lp);
        }

        root.addView(row);
        showSheetDialog(ctx, dlg, root);
    }

    public static void showDarkInputDialog(
        Context ctx, String title, String hint, boolean isPassword,
        String positiveLabel, final InputSubmitListener onSubmit
    ) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, title, null, dlg);

        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(ctx, 16), dp(ctx, 6), dp(ctx, 16), dp(ctx, 20));

        final EditText input = styleDarkInput(ctx, hint, isPassword);
        body.addView(input, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout btns = new LinearLayout(ctx);
        btns.setOrientation(LinearLayout.HORIZONTAL);
        btns.setGravity(Gravity.END);
        btns.setPadding(0, dp(ctx, 14), 0, 0);

        TextView cancel = makeSheetButton(ctx, "İptal", "#1B2130", Color.parseColor("#CBD5E1"));
        cancel.setOnClickListener(v -> dlg.dismiss());
        btns.addView(cancel);

        View sp = new View(ctx);
        btns.addView(sp, new LinearLayout.LayoutParams(dp(ctx, 10), 1));

        TextView ok = makeSheetButton(ctx, positiveLabel, "#00F5D4", Color.parseColor("#080B12"));
        ok.setOnClickListener(v -> {
            String val = input.getText().toString();
            dlg.dismiss();
            if (onSubmit != null) onSubmit.onSubmit(val);
        });
        btns.addView(ok);

        body.addView(btns);
        root.addView(body);
        showSheetDialog(ctx, dlg, root);
    }

    public static void showDarkConfirmDialog(
        Context ctx, String title, String message, String confirmLabel, final Runnable onConfirm
    ) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, title, null, dlg);

        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(ctx, 16), dp(ctx, 4), dp(ctx, 16), dp(ctx, 20));

        TextView msgTv = new TextView(ctx);
        msgTv.setText(message);
        msgTv.setTextColor(Color.parseColor("#CBD5E1"));
        msgTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        body.addView(msgTv);

        LinearLayout btns = new LinearLayout(ctx);
        btns.setOrientation(LinearLayout.HORIZONTAL);
        btns.setGravity(Gravity.END);
        btns.setPadding(0, dp(ctx, 16), 0, 0);

        TextView cancel = makeSheetButton(ctx, "İptal", "#1B2130", Color.parseColor("#CBD5E1"));
        cancel.setOnClickListener(v -> dlg.dismiss());
        btns.addView(cancel);

        View sp = new View(ctx);
        btns.addView(sp, new LinearLayout.LayoutParams(dp(ctx, 10), 1));

        TextView confirm = makeSheetButton(ctx, confirmLabel, "#E50914", Color.WHITE);
        confirm.setOnClickListener(v -> {
            dlg.dismiss();
            if (onConfirm != null) onConfirm.run();
        });
        btns.addView(confirm);

        body.addView(btns);
        root.addView(body);
        showSheetDialog(ctx, dlg, root);
    }

    public static void showCreatePollSheet(Context ctx, final PollCreateListener onCreate) {
        final Dialog dlg = createSheetDialog(ctx);
        LinearLayout root = buildSheetContainer(ctx, "Yeni Anket", null, dlg);

        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(ctx, 16), dp(ctx, 6), dp(ctx, 16), dp(ctx, 20));

        final EditText qIn = styleDarkInput(ctx, "Anket sorusu", false);
        final EditText o1In = styleDarkInput(ctx, "1. Seçenek (örn. Evet)", false);
        final EditText o2In = styleDarkInput(ctx, "2. Seçenek (örn. Hayır)", false);

        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ilp.bottomMargin = dp(ctx, 10);
        body.addView(qIn, ilp);
        body.addView(o1In, ilp);
        body.addView(o2In, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout btns = new LinearLayout(ctx);
        btns.setOrientation(LinearLayout.HORIZONTAL);
        btns.setGravity(Gravity.END);
        btns.setPadding(0, dp(ctx, 14), 0, 0);

        TextView cancel = makeSheetButton(ctx, "İptal", "#1B2130", Color.parseColor("#CBD5E1"));
        cancel.setOnClickListener(v -> dlg.dismiss());
        btns.addView(cancel);

        View sp = new View(ctx);
        btns.addView(sp, new LinearLayout.LayoutParams(dp(ctx, 10), 1));

        TextView create = makeSheetButton(ctx, "Başlat", "#00F5D4", Color.parseColor("#080B12"));
        create.setOnClickListener(v -> {
            String q = qIn.getText().toString().trim();
            String o1 = o1In.getText().toString().trim();
            String o2 = o2In.getText().toString().trim();
            dlg.dismiss();
            if (onCreate != null) onCreate.onCreate(q, o1, o2);
        });
        btns.addView(create);

        body.addView(btns);
        root.addView(body);
        showSheetDialog(ctx, dlg, root);
    }

    private static Dialog createSheetDialog(Context ctx) {
        Dialog dlg = new Dialog(ctx);
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dlg.setCanceledOnTouchOutside(true);
        return dlg;
    }

    private static void showSheetDialog(Context ctx, Dialog dlg, View content) {
        dlg.setContentView(content);
        dlg.show();
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            w.setGravity(Gravity.BOTTOM);
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setDimAmount(0.65f);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
    }

    private static LinearLayout buildSheetContainer(Context ctx, String title, String subtitle, final Dialog dlg) {
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setMinimumWidth(ctx.getResources().getDisplayMetrics().widthPixels);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#0D101A"));
        float r = dp(ctx, 20);
        bg.setCornerRadii(new float[]{r, r, r, r, 0, 0, 0, 0});
        bg.setStroke(dp(ctx, 1), Color.parseColor("#26FFFFFF"));
        root.setBackground(bg);

        View handle = new View(ctx);
        GradientDrawable hbg = new GradientDrawable();
        hbg.setColor(Color.parseColor("#44FFFFFF"));
        hbg.setCornerRadius(dp(ctx, 99));
        handle.setBackground(hbg);
        LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(dp(ctx, 36), dp(ctx, 4));
        hlp.gravity = Gravity.CENTER_HORIZONTAL;
        hlp.topMargin = dp(ctx, 10);
        hlp.bottomMargin = dp(ctx, 6);
        root.addView(handle, hlp);

        LinearLayout hdr = new LinearLayout(ctx);
        hdr.setOrientation(LinearLayout.HORIZONTAL);
        hdr.setGravity(Gravity.CENTER_VERTICAL);
        hdr.setPadding(dp(ctx, 18), dp(ctx, 6), dp(ctx, 14), dp(ctx, 10));

        LinearLayout titleCol = new LinearLayout(ctx);
        titleCol.setOrientation(LinearLayout.VERTICAL);
        TextView tTv = new TextView(ctx);
        tTv.setText(title);
        tTv.setTextColor(Color.WHITE);
        tTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        tTv.setTypeface(Typeface.DEFAULT_BOLD);
        tTv.setMaxLines(1);
        tTv.setEllipsize(TextUtils.TruncateAt.END);
        titleCol.addView(tTv);
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView sTv = new TextView(ctx);
            sTv.setText(subtitle);
            sTv.setTextColor(Color.parseColor("#94A3B8"));
            sTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            titleCol.addView(sTv);
        }
        hdr.addView(titleCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView closeBtn = new TextView(ctx);
        closeBtn.setText("✕");
        closeBtn.setTextColor(Color.parseColor("#94A3B8"));
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        closeBtn.setGravity(Gravity.CENTER);
        closeBtn.setPadding(dp(ctx, 10), dp(ctx, 6), dp(ctx, 10), dp(ctx, 6));
        closeBtn.setOnClickListener(v -> dlg.dismiss());
        hdr.addView(closeBtn);

        root.addView(hdr);
        return root;
    }

    private static View wrapMaxHeight(Context ctx, LinearLayout child, int maxH) {
        FrameLayout wrapper = new FrameLayout(ctx);
        wrapper.addView(child, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        child.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        child.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if (v.getHeight() > maxH) {
                ViewGroup.LayoutParams lp = v.getLayoutParams();
                lp.height = maxH;
                v.setLayoutParams(lp);
            }
        });
        return wrapper;
    }

    private static TextView makeColumnHeader(Context ctx, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextColor(Color.parseColor("#94A3B8"));
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setPadding(dp(ctx, 6), dp(ctx, 2), dp(ctx, 6), dp(ctx, 8));
        return tv;
    }

    private static LinearLayout makeTrackChoiceRow(Context ctx, String label, boolean selected, Runnable onClick) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(ctx, 10), dp(ctx, 10), dp(ctx, 10), dp(ctx, 10));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor(selected ? "#22E50914" : "#00000000"));
        bg.setCornerRadius(dp(ctx, 10));
        row.setBackground(bg);

        ImageView chk = new ImageView(ctx);
        chk.setImageResource(R.drawable.ic_wl_check);
        chk.setColorFilter(Color.parseColor("#E50914"), PorterDuff.Mode.SRC_IN);
        chk.setVisibility(selected ? View.VISIBLE : View.INVISIBLE);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(dp(ctx, 16), dp(ctx, 16));
        clp.setMarginEnd(dp(ctx, 8));
        row.addView(chk, clp);

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTextColor(selected ? Color.WHITE : Color.parseColor("#CBD5E1"));
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        tv.setTypeface(selected ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        tv.setMaxLines(1);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        row.setOnClickListener(v -> {
            if (onClick != null) onClick.run();
        });
        return row;
    }

    private static EditText styleDarkInput(Context ctx, String hint, boolean isPassword) {
        EditText ed = new EditText(ctx);
        ed.setHint(hint);
        ed.setHintTextColor(Color.parseColor("#64748B"));
        ed.setTextColor(Color.WHITE);
        ed.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        ed.setPadding(dp(ctx, 14), dp(ctx, 12), dp(ctx, 14), dp(ctx, 12));
        if (isPassword) {
            ed.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        }
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#141926"));
        bg.setCornerRadius(dp(ctx, 12));
        bg.setStroke(dp(ctx, 1), Color.parseColor("#28FFFFFF"));
        ed.setBackground(bg);
        return ed;
    }

    private static TextView makeSheetButton(Context ctx, String label, String bgHex, int fgColor) {
        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTextColor(fgColor);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setPadding(dp(ctx, 18), dp(ctx, 10), dp(ctx, 18), dp(ctx, 10));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor(bgHex));
        bg.setCornerRadius(dp(ctx, 99));
        tv.setBackground(bg);
        return tv;
    }

    public static int dp(Context ctx, int v) {
        return Math.round(v * ctx.getResources().getDisplayMetrics().density);
    }
}
