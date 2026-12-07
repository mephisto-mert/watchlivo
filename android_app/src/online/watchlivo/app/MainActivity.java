package online.watchlivo.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognizerIntent;
import android.text.InputType;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

public class MainActivity extends Activity {
    private static final int REQ_VOICE_SEARCH = 4101;
    private EditText searchInput;
    private LinearLayout contentList;
    private ProgressBar mainSpinner;
    private TextView sectionTitle;
    private final List<Button> tabButtons = new ArrayList<Button>();
    private int activeTabIdx = 0;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private String clientId = "";
    private String username = "İzleyici";

    private final Runnable periodicUpdateWatchdog = new Runnable() {
        @Override
        public void run() {
            if (!isFinishing()) {
                AutoUpdater.checkForUpdate(MainActivity.this, true);
                handler.postDelayed(this, 180_000L);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        SharedPreferences prefs = getSharedPreferences("wl_native_prefs", MODE_PRIVATE);
        clientId = prefs.getString("client_id", "");
        if (clientId.isEmpty()) {
            clientId = "n_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
            prefs.edit().putString("client_id", clientId).apply();
        }
        username = prefs.getString("username", "İzleyici");

        buildHomeUi();
        loadCategoryTab(0);

        // Rave.io-style immediate update check on startup + periodic background check
        AutoUpdater.checkForUpdate(this, true);
        handler.postDelayed(periodicUpdateWatchdog, 180_000L);

        handleDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        AutoUpdater.onActivityResumed(this);
    }

    private void handleDeepLink(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        Uri data = intent.getData();
        String scheme = data.getScheme() != null ? data.getScheme().toLowerCase(Locale.ROOT) : "";
        String host = data.getHost() != null ? data.getHost() : "";
        String path = data.getPath() != null ? data.getPath() : "";
        String frag = data.getFragment() != null ? data.getFragment() : "";
        String rid = "";
        if ("watchlivo".equals(scheme)) {
            if ("room".equalsIgnoreCase(host) || "mesh".equalsIgnoreCase(host)) {
                rid = path.replaceFirst("^/+", "");
            } else if (!host.isEmpty()) {
                rid = host;
            }
        } else if (path.startsWith("/r/") || path.startsWith("/join/")) {
            rid = path.replaceFirst("^/(r|join)/", "");
        } else if (frag.startsWith("/mesh/") || frag.startsWith("mesh/")) {
            String rawFrag = frag.replaceFirst("^/?mesh/", "");
            int qIdx = rawFrag.indexOf('?');
            rid = qIdx >= 0 ? rawFrag.substring(0, qIdx) : rawFrag;
        }
        rid = rid.replaceAll("[^a-zA-Z0-9\\-]", "");
        if (!rid.isEmpty()) {
            joinRoomById(rid, "Canlı Oda");
        }
    }

    private void buildHomeUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#07090F"));

        // Top Header Bar
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(14), dp(12), dp(14), dp(10));
        header.setBackgroundColor(Color.parseColor("#0C101B"));

        TextView logo = new TextView(this);
        logo.setText("W  Watchlivo");
        logo.setTextColor(Color.parseColor("#27DCC8"));
        logo.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        logo.setTypeface(Typeface.DEFAULT_BOLD);
        header.addView(logo);

        TextView verBadge = new TextView(this);
        verBadge.setText(" v" + AutoUpdater.getInstalledVersionName(this));
        verBadge.setTextColor(Color.parseColor("#94A3B8"));
        verBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        verBadge.setPadding(dp(6), 0, dp(8), 0);
        header.addView(verBadge, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button updBtn = createChipButton("🔄 Güncelle", "#162033", Color.parseColor("#27DCC8"));
        updBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Toast.makeText(MainActivity.this, "🔄 Yeni güncelleme denetleniyor...", Toast.LENGTH_SHORT).show();
                AutoUpdater.checkForUpdate(MainActivity.this, false);
            }
        });
        header.addView(updBtn);

        Button createRoomBtn = createChipButton("+ Oda Kur", "#27DCC8", Color.parseColor("#041014"));
        createRoomBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                promptCreateRoom(null);
            }
        });
        header.addView(createRoomBtn);
        root.addView(header);

        // Search Row
        LinearLayout searchRow = new LinearLayout(this);
        searchRow.setOrientation(LinearLayout.HORIZONTAL);
        searchRow.setGravity(Gravity.CENTER_VERTICAL);
        searchRow.setPadding(dp(14), dp(8), dp(14), dp(6));

        searchInput = new EditText(this);
        searchInput.setHint("Film, dizi, anime veya kanal ara...");
        searchInput.setHintTextColor(Color.parseColor("#64748B"));
        searchInput.setTextColor(Color.WHITE);
        searchInput.setSingleLine(true);
        searchInput.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        GradientDrawable sBg = new GradientDrawable();
        sBg.setColor(Color.parseColor("#111726"));
        sBg.setCornerRadius(dp(12));
        sBg.setStroke(dp(1), Color.parseColor("#1E293B"));
        searchInput.setBackground(sBg);
        searchInput.setPadding(dp(14), dp(10), dp(14), dp(10));
        searchInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                runSuperSearch();
                return true;
            }
        });
        searchRow.addView(searchInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button voiceBtn = createChipButton("🎙️", "#1E293B", Color.parseColor("#27DCC8"));
        voiceBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startNativeVoiceSearch();
            }
        });
        searchRow.addView(voiceBtn);

        Button searchBtn = createChipButton("Ara", "#6366F1", Color.WHITE);
        searchBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                runSuperSearch();
            }
        });
        searchRow.addView(searchBtn);
        root.addView(searchRow);

        // Category Tabs
        HorizontalScrollView tabScroll = new HorizontalScrollView(this);
        tabScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout tabRow = new LinearLayout(this);
        tabRow.setOrientation(LinearLayout.HORIZONTAL);
        tabRow.setPadding(dp(10), dp(4), dp(10), dp(8));

        String[] tabNames = new String[]{"🔥 Keşfet", "🎬 Sinema+", "📺 Diziler", "⛩️ Anime", "👥 Canlı Odalar", "👤 Profil"};
        tabButtons.clear();
        for (int i = 0; i < tabNames.length; i++) {
            final int idx = i;
            Button tb = createChipButton(tabNames[i], "#111726", Color.WHITE);
            tb.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (idx == 5) {
                        promptProfileName();
                    } else {
                        loadCategoryTab(idx);
                    }
                }
            });
            tabButtons.add(tb);
            tabRow.addView(tb);
        }
        tabScroll.addView(tabRow);
        root.addView(tabScroll);

        sectionTitle = new TextView(this);
        sectionTitle.setTextColor(Color.parseColor("#E2E8F0"));
        sectionTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        sectionTitle.setTypeface(Typeface.DEFAULT_BOLD);
        sectionTitle.setPadding(dp(14), dp(4), dp(14), dp(6));
        root.addView(sectionTitle);

        mainSpinner = new ProgressBar(this);
        LinearLayout.LayoutParams spLp = new LinearLayout.LayoutParams(dp(36), dp(36));
        spLp.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(mainSpinner, spLp);

        ScrollView vScroll = new ScrollView(this);
        contentList = new LinearLayout(this);
        contentList.setOrientation(LinearLayout.VERTICAL);
        contentList.setPadding(dp(10), dp(4), dp(10), dp(24));
        vScroll.addView(contentList);
        root.addView(vScroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);
    }

    private void highlightTab(int idx) {
        activeTabIdx = idx;
        for (int i = 0; i < tabButtons.size(); i++) {
            Button b = tabButtons.get(i);
            GradientDrawable d = new GradientDrawable();
            d.setCornerRadius(dp(10));
            if (i == idx) {
                d.setColor(Color.parseColor("#27DCC8"));
                b.setTextColor(Color.parseColor("#041014"));
            } else {
                d.setColor(Color.parseColor("#111726"));
                b.setTextColor(Color.parseColor("#CBD5E1"));
            }
            b.setBackground(d);
        }
    }

    private void loadCategoryTab(int idx) {
        highlightTab(idx);
        contentList.removeAllViews();
        mainSpinner.setVisibility(View.VISIBLE);

        if (idx == 4) {
            sectionTitle.setText("👥 Canlı İzleme Odaları & 7/24 Yayınlar");
            ApiClient.getJson("/api/rooms", new ApiClient.JsonCallback() {
                @Override
                public void onSuccess(JSONObject data) {
                    mainSpinner.setVisibility(View.GONE);
                    renderRoomsLobby(data.optJSONArray("rooms"));
                }

                @Override
                public void onError(String message) {
                    mainSpinner.setVisibility(View.GONE);
                    Toast.makeText(MainActivity.this, "Odalar alınamadı: " + message, Toast.LENGTH_SHORT).show();
                }
            });
            return;
        }

        String endpoint;
        if (idx == 1) {
            sectionTitle.setText("🎬 Sinema+ (1080p Türkçe Dublaj & Altyazı)");
            endpoint = "/api/rave/catalog?provider=fullhdfilm&cat=movies&page=1";
        } else if (idx == 2) {
            sectionTitle.setText("📺 Popüler Diziler");
            endpoint = "/api/rave/catalog?provider=dizibox&cat=series&page=1";
        } else if (idx == 3) {
            sectionTitle.setText("⛩️ Anime Arşivi");
            endpoint = "/api/rave/catalog?provider=animecix&cat=anime&page=1";
        } else {
            sectionTitle.setText("🔥 Haftanın Trendleri");
            endpoint = "/api/rave/catalog?provider=fullhdfilm&cat=trending&page=1";
        }

        ApiClient.getJson(endpoint, new ApiClient.JsonCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                mainSpinner.setVisibility(View.GONE);
                JSONArray items = data.optJSONArray("items");
                if (items == null) items = data.optJSONArray("results");
                renderCatalogGrid(items);
            }

            @Override
            public void onError(String message) {
                mainSpinner.setVisibility(View.GONE);
                Toast.makeText(MainActivity.this, "Katalog hatası: " + message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void runSuperSearch() {
        String q = searchInput.getText().toString().trim();
        if (q.isEmpty()) return;
        sectionTitle.setText("🔎 Arama Sonuçları: " + q);
        contentList.removeAllViews();
        mainSpinner.setVisibility(View.VISIBLE);
        ApiClient.getJson("/api/rave/supersearch?q=" + ApiClient.enc(q), new ApiClient.JsonCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                mainSpinner.setVisibility(View.GONE);
                JSONArray merged = new JSONArray();
                Set<String> seen = new HashSet<String>();
                String[] buckets = new String[]{"tmdb", "justwatch", "items", "results"};
                for (String key : buckets) {
                    JSONArray arr = data.optJSONArray(key);
                    if (arr == null) continue;
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject obj = arr.optJSONObject(i);
                        if (obj == null) continue;
                        String tid = obj.optString("tmdbId", "");
                        String ttl = obj.optString("title", obj.optString("name", "")).trim();
                        if (ttl.isEmpty()) continue;
                        String dedupeKey = !tid.isEmpty()
                                ? ("t:" + tid)
                                : ("n:" + ttl.toLowerCase(Locale.ROOT));
                        if (seen.contains(dedupeKey)) continue;
                        seen.add(dedupeKey);
                        merged.put(obj);
                    }
                }
                renderCatalogGrid(merged);
            }

            @Override
            public void onError(String message) {
                mainSpinner.setVisibility(View.GONE);
                Toast.makeText(MainActivity.this, "Arama başarısız: " + message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void renderCatalogGrid(JSONArray items) {
        contentList.removeAllViews();
        if (items == null || items.length() == 0) {
            TextView empty = new TextView(this);
            empty.setText("İçerik bulunamadı.");
            empty.setTextColor(Color.parseColor("#94A3B8"));
            empty.setPadding(dp(10), dp(20), dp(10), dp(20));
            contentList.addView(empty);
            return;
        }

        LinearLayout currentRow = null;
        int count = Math.min(items.length(), 48);
        for (int i = 0; i < count; i++) {
            final JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            if (i % 2 == 0) {
                currentRow = new LinearLayout(this);
                currentRow.setOrientation(LinearLayout.HORIZONTAL);
                currentRow.setWeightSum(2f);
                contentList.addView(currentRow, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }
            View card = buildPosterCard(item);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            lp.setMargins(dp(5), dp(5), dp(5), dp(5));
            currentRow.addView(card, lp);
        }
        if (count % 2 == 1 && currentRow != null) {
            View spacer = new View(this);
            currentRow.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));
        }
    }

    private View buildPosterCard(final JSONObject item) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#0F1524"));
        bg.setCornerRadius(dp(14));
        bg.setStroke(dp(1), Color.parseColor("#1E293B"));
        card.setBackground(bg);
        card.setPadding(dp(8), dp(8), dp(8), dp(10));

        ImageView poster = new ImageView(this);
        poster.setScaleType(ImageView.ScaleType.CENTER_CROP);
        poster.setBackgroundColor(Color.parseColor("#182034"));
        card.addView(poster, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(210)));

        String imgUrl = item.optString("poster", item.optString("thumbnail", item.optString("image", "")));
        ApiClient.loadPoster(this, imgUrl, poster);

        final String title = item.optString("title", item.optString("name", "Video"));
        final String mType = item.optString("mediaType", item.optString("type", "movie"));
        final boolean isTv = "tv".equalsIgnoreCase(mType) || "series".equalsIgnoreCase(mType);

        TextView tvTitle = new TextView(this);
        tvTitle.setText(title);
        tvTitle.setTextColor(Color.WHITE);
        tvTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        tvTitle.setTypeface(Typeface.DEFAULT_BOLD);
        tvTitle.setMaxLines(1);
        tvTitle.setEllipsize(TextUtils.TruncateAt.END);
        tvTitle.setPadding(0, dp(8), 0, dp(2));
        card.addView(tvTitle);

        String rating = item.optString("rating", item.optString("imdb", "7.9"));
        TextView tvMeta = new TextView(this);
        tvMeta.setText((isTv ? "📺 DİZİ" : "🎬 FİLM") + " • ⭐ " + rating + " • TR 1080p");
        tvMeta.setTextColor(Color.parseColor("#94A3B8"));
        tvMeta.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        tvMeta.setPadding(0, 0, 0, dp(8));
        card.addView(tvMeta);

        Button actBtn = createChipButton(isTv ? "📺 Sezon & Bölüm" : "▶ Tam Filmi İzle", "#162A38", Color.parseColor("#27DCC8"));
        actBtn.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(36)));
        View.OnClickListener openAction = new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                onCatalogItemSelected(item, isTv);
            }
        };
        actBtn.setOnClickListener(openAction);
        card.setOnClickListener(openAction);
        card.addView(actBtn);
        return card;
    }

    private void onCatalogItemSelected(final JSONObject item, final boolean isTv) {
        String[] modes = new String[]{
                "▶ Hemen Tek Başına İzle (Native Oynatıcı)",
                "👥 Arkadaşlarla Canlı Oda Kurup İzle"
        };
        new AlertDialog.Builder(this)
                .setTitle(item.optString("title", "İzle"))
                .setItems(modes, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        final boolean withRoom = (which == 1);
                        if (isTv) {
                            openSeasonPicker(item, withRoom);
                        } else {
                            resolveAndLaunch(item, "movie", 1, 1, withRoom);
                        }
                    }
                })
                .show();
    }

    private void openSeasonPicker(final JSONObject item, final boolean withRoom) {
        final String title = item.optString("title", "Dizi");
        final String tmdbId = item.optString("tmdbId", item.optString("id", ""));
        final String provider = item.optString("provider", "");
        final String url = item.optString("url", "");
        Toast.makeText(this, "📺 Sezon listesi yükleniyor...", Toast.LENGTH_SHORT).show();

        String q = "/api/rave/seasons?title=" + ApiClient.enc(title)
                + "&tmdbId=" + ApiClient.enc(tmdbId)
                + "&provider=" + ApiClient.enc(provider)
                + "&url=" + ApiClient.enc(url)
                + "&mediaType=tv&season=1";

        ApiClient.getJson(q, new ApiClient.JsonCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                JSONArray seasonsArr = data.optJSONArray("seasons");
                final List<Integer> sNums = new ArrayList<Integer>();
                final List<String> sNames = new ArrayList<String>();
                if (seasonsArr != null && seasonsArr.length() > 0) {
                    for (int i = 0; i < seasonsArr.length() && sNums.size() < 40; i++) {
                        JSONObject so = seasonsArr.optJSONObject(i);
                        if (so == null) continue;
                        int sn = so.optInt("season_number", so.optInt("season", i + 1));
                        if (sn <= 0) continue;
                        if (sNums.contains(sn)) continue;
                        sNums.add(sn);
                        String rawName = so.optString("name", "").trim();
                        int epCnt = so.optInt("episode_count", 0);
                        String label = (!rawName.isEmpty() ? rawName : (sn + ". Sezon"));
                        if (epCnt > 0) label += " (" + epCnt + " Bölüm)";
                        sNames.add(label);
                    }
                }
                if (sNums.isEmpty()) {
                    int totalSeasons = Math.max(1, data.optInt("totalSeasons", 1));
                    for (int i = 1; i <= Math.min(totalSeasons, 30); i++) {
                        sNums.add(i);
                        sNames.add(i + ". Sezon");
                    }
                }
                final String[] sLabels = sNames.toArray(new String[0]);
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(title + " — Sezon Seçin")
                        .setItems(sLabels, new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int which) {
                                int chosenSeason = (which >= 0 && which < sNums.size()) ? sNums.get(which) : (which + 1);
                                openEpisodePicker(item, chosenSeason, withRoom);
                            }
                        })
                        .show();
            }

            @Override
            public void onError(String message) {
                openEpisodePicker(item, 1, withRoom);
            }
        });
    }

    private void openEpisodePicker(final JSONObject item, final int seasonNum, final boolean withRoom) {
        final String title = item.optString("title", "Dizi");
        final String tmdbId = item.optString("tmdbId", item.optString("id", ""));
        final String provider = item.optString("provider", "");
        final String url = item.optString("url", "");
        String q = "/api/rave/seasons?title=" + ApiClient.enc(title)
                + "&tmdbId=" + ApiClient.enc(tmdbId)
                + "&provider=" + ApiClient.enc(provider)
                + "&url=" + ApiClient.enc(url)
                + "&mediaType=tv&season=" + seasonNum;

        ApiClient.getJson(q, new ApiClient.JsonCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                JSONArray eps = data.optJSONArray("episodes");
                int epCount = (eps != null && eps.length() > 0) ? eps.length() : Math.max(12, data.optInt("episodeCount", 12));
                final int[] epNumbers = new int[Math.min(epCount, 120)];
                final String[] epLabels = new String[epNumbers.length];
                for (int i = 0; i < epLabels.length; i++) {
                    int num = i + 1;
                    String epName = num + ". Bölüm";
                    if (eps != null && i < eps.length()) {
                        JSONObject eo = eps.optJSONObject(i);
                        if (eo != null) {
                            num = eo.optInt("episode_number", eo.optInt("episode", i + 1));
                            String subTitle = eo.optString("title", eo.optString("name", "")).trim();
                            epName = num + ". Bölüm" + (!subTitle.isEmpty() ? (" — " + subTitle) : "");
                        }
                    }
                    epNumbers[i] = num;
                    epLabels[i] = epName;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(title + " • " + seasonNum + ". Sezon")
                        .setItems(epLabels, new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int which) {
                                int chosenEp = (which >= 0 && which < epNumbers.length) ? epNumbers[which] : (which + 1);
                                resolveAndLaunch(item, "tv", seasonNum, chosenEp, withRoom);
                            }
                        })
                        .show();
            }

            @Override
            public void onError(String message) {
                resolveAndLaunch(item, "tv", seasonNum, 1, withRoom);
            }
        });
    }

    private void resolveAndLaunch(
            final JSONObject item,
            final String mType,
            final int seasonNum,
            final int epNum,
            final boolean withRoom
    ) {
        final String title = item.optString("title", item.optString("name", "Watchlivo"));
        final String tmdbId = item.optString("tmdbId", "");
        final String provider = item.optString("provider", "");
        final String srcUrl = item.optString("url", "");

        Toast.makeText(this, "🎬 Kaynak çözülüyor: " + title + "...", Toast.LENGTH_SHORT).show();
        mainSpinner.setVisibility(View.VISIBLE);

        String q = "/api/rave/resolve-catalog?title=" + ApiClient.enc(title)
                + "&tmdbId=" + ApiClient.enc(tmdbId)
                + "&provider=" + ApiClient.enc(provider)
                + "&url=" + ApiClient.enc(srcUrl)
                + "&mediaType=" + ApiClient.enc(mType)
                + "&season=" + seasonNum
                + "&episode=" + epNum;

        ApiClient.getJson(q, new ApiClient.JsonCallback() {
            @Override
            public void onSuccess(final JSONObject data) {
                mainSpinner.setVisibility(View.GONE);
                final String streamUrl = ApiClient.absUrl(data.optString("url", ""));
                if (streamUrl.isEmpty()) {
                    Toast.makeText(MainActivity.this, "Oynatılabilir akış bulunamadı.", Toast.LENGTH_LONG).show();
                    return;
                }
                final JSONArray servers = data.optJSONArray("servers");
                if (withRoom) {
                    createRoomAndOpenPlayer(title, streamUrl, mType, tmdbId, provider, srcUrl, seasonNum, epNum, servers);
                } else {
                    openNativePlayer(title, streamUrl, mType, tmdbId, provider, srcUrl, seasonNum, epNum, servers, "", "");
                }
            }

            @Override
            public void onError(String message) {
                mainSpinner.setVisibility(View.GONE);
                Toast.makeText(MainActivity.this, "Yayın çözülemedi: " + message, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void createRoomAndOpenPlayer(
            final String title,
            final String streamUrl,
            final String mType,
            final String tmdbId,
            final String provider,
            final String srcUrl,
            final int seasonNum,
            final int epNum,
            final JSONArray servers
    ) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("name", title);
            payload.put("privacy", "public");
            payload.put("playMode", "leader");
            payload.put("creator", username);
            payload.put("clientId", clientId);
            payload.put("device", "Android Native");
            JSONObject media = new JSONObject();
            media.put("title", title);
            media.put("url", streamUrl);
            media.put("provider", "hls");
            media.put("mediaType", mType);
            media.put("season", seasonNum);
            media.put("episode", epNum);
            payload.put("media", media);

            ApiClient.postJson("/api/rooms/create", payload, new ApiClient.JsonCallback() {
                @Override
                public void onSuccess(JSONObject res) {
                    JSONObject room = res.optJSONObject("room");
                    String rid = room != null ? room.optString("id", "") : "";
                    String tok = res.optString("clientToken", "");
                    openNativePlayer(title, streamUrl, mType, tmdbId, provider, srcUrl, seasonNum, epNum, servers, rid, tok);
                }

                @Override
                public void onError(String message) {
                    openNativePlayer(title, streamUrl, mType, tmdbId, provider, srcUrl, seasonNum, epNum, servers, "", "");
                }
            });
        } catch (Exception e) {
            openNativePlayer(title, streamUrl, mType, tmdbId, provider, srcUrl, seasonNum, epNum, servers, "", "");
        }
    }

    private void openNativePlayer(
            String title,
            String streamUrl,
            String mType,
            String tmdbId,
            String provider,
            String srcUrl,
            int seasonNum,
            int epNum,
            JSONArray servers,
            String rid,
            String tok
    ) {
        openNativePlayerWithPwd(title, streamUrl, mType, tmdbId, provider, srcUrl, seasonNum, epNum, servers, rid, tok, "");
    }

    private void openNativePlayerWithPwd(
            String title,
            String streamUrl,
            String mType,
            String tmdbId,
            String provider,
            String srcUrl,
            int seasonNum,
            int epNum,
            JSONArray servers,
            String rid,
            String tok,
            String roomPwd
    ) {
        Intent i = new Intent(this, PlayerActivity.class);
        i.putExtra("title", title);
        i.putExtra("streamUrl", streamUrl);
        i.putExtra("mediaType", mType);
        i.putExtra("tmdbId", tmdbId);
        i.putExtra("provider", provider);
        i.putExtra("sourceUrl", srcUrl);
        i.putExtra("season", seasonNum);
        i.putExtra("episode", epNum);
        i.putExtra("roomId", rid);
        i.putExtra("clientToken", tok);
        i.putExtra("roomPassword", roomPwd != null ? roomPwd : "");
        if (servers != null) {
            i.putExtra("serversJson", servers.toString());
        }
        startActivity(i);
    }

    private void renderRoomsLobby(JSONArray rooms) {
        contentList.removeAllViews();
        if (rooms == null || rooms.length() == 0) {
            TextView tv = new TextView(this);
            tv.setText("Şu an açık oda yok. '+ Oda Kur' ile ilk odayı sen başlat!");
            tv.setTextColor(Color.parseColor("#94A3B8"));
            tv.setPadding(dp(10), dp(20), dp(10), dp(20));
            contentList.addView(tv);
            return;
        }
        for (int i = 0; i < rooms.length(); i++) {
            final JSONObject r = rooms.optJSONObject(i);
            if (r == null) continue;
            final String rid = r.optString("id", "");
            final String rName = r.optString("name", rid);
            final boolean isLocked = r.optBoolean("locked", r.optBoolean("hasPassword", false));
            JSONObject m = r.optJSONObject("media");
            final String mTitle = m != null ? m.optString("title", rName) : rName;
            int pCount = r.optInt("participantCount", 1);

            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(14), dp(12), dp(14), dp(12));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(Color.parseColor("#0F1524"));
            bg.setCornerRadius(dp(12));
            bg.setStroke(dp(1), Color.parseColor("#1E293B"));
            row.setBackground(bg);

            LinearLayout meta = new LinearLayout(this);
            meta.setOrientation(LinearLayout.VERTICAL);
            TextView t1 = new TextView(this);
            t1.setText((isLocked ? "🔒 " : "🟢 ") + rName + "  (👥 " + pCount + ")");
            t1.setTextColor(Color.WHITE);
            t1.setTypeface(Typeface.DEFAULT_BOLD);
            t1.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            meta.addView(t1);

            TextView t2 = new TextView(this);
            t2.setText("Şu an oynatılıyor: " + mTitle);
            t2.setTextColor(Color.parseColor("#94A3B8"));
            t2.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            meta.addView(t2);
            row.addView(meta, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            Button joinBtn = createChipButton(isLocked ? "🔒 Şifreyle Katıl" : "Katıl →", "#27DCC8", Color.parseColor("#041014"));
            joinBtn.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (isLocked) {
                        promptRoomPasswordAndJoin(rid, rName);
                    } else {
                        joinRoomById(rid, rName, "");
                    }
                }
            });
            row.addView(joinBtn);

            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(dp(4), dp(5), dp(4), dp(5));
            contentList.addView(row, lp);
        }
    }

    private void promptRoomPasswordAndJoin(final String rid, final String rName) {
        final EditText pwdInput = new EditText(this);
        pwdInput.setHint("Oda şifresini girin");
        pwdInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        new AlertDialog.Builder(this)
                .setTitle("🔒 Şifreli Oda: " + rName)
                .setView(pwdInput)
                .setPositiveButton("Katıl", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        joinRoomById(rid, rName, pwdInput.getText().toString().trim());
                    }
                })
                .setNegativeButton("İptal", null)
                .show();
    }

    private void joinRoomById(final String rid, final String fallbackTitle) {
        joinRoomById(rid, fallbackTitle, "");
    }

    private void joinRoomById(final String rid, final String fallbackTitle, final String pwd) {
        try {
            JSONObject body = new JSONObject();
            body.put("type", "init");
            body.put("clientId", clientId);
            body.put("username", username);
            body.put("device", "Android Native");
            if (pwd != null && !pwd.isEmpty()) {
                body.put("pwd", pwd);
            }
            ApiClient.postJson("/api/rooms/" + ApiClient.enc(rid) + "/sync", body, new ApiClient.JsonCallback() {
                @Override
                public void onSuccess(JSONObject res) {
                    String tok = res.optString("clientToken", "");
                    JSONObject room = res.optJSONObject("room");
                    JSONObject m = room != null ? room.optJSONObject("media") : null;
                    String mTitle = m != null ? m.optString("title", fallbackTitle) : fallbackTitle;
                    String mUrl = m != null ? ApiClient.absUrl(m.optString("url", "")) : "";
                    String mType = m != null ? m.optString("mediaType", "movie") : "movie";
                    openNativePlayerWithPwd(mTitle, mUrl, mType, "", "", "", 1, 1, null, rid, tok, pwd);
                }

                @Override
                public void onError(String message) {
                    String low = message != null ? message.toLowerCase(Locale.ROOT) : "";
                    if ((pwd == null || pwd.isEmpty()) && (low.contains("403") || low.contains("password") || low.contains("şifre"))) {
                        promptRoomPasswordAndJoin(rid, fallbackTitle);
                        return;
                    }
                    Toast.makeText(MainActivity.this, "Odaya girilemedi: " + message, Toast.LENGTH_SHORT).show();
                }
            });
        } catch (Exception ignored) {
        }
    }

    private void promptCreateRoom(JSONObject mediaItem) {
        final EditText input = new EditText(this);
        input.setHint("Oda kodu girin veya yeni oda adı yazın");
        new AlertDialog.Builder(this)
                .setTitle("👥 Canlı Odaya Katıl / Oda Kur")
                .setView(input)
                .setPositiveButton("Odaya Katıl", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        String code = input.getText().toString().trim().toLowerCase(Locale.ROOT);
                        if (!code.isEmpty()) {
                            joinRoomById(code, code, "");
                        }
                    }
                })
                .setNegativeButton("İptal", null)
                .show();
    }

    private void promptProfileName() {
        final EditText input = new EditText(this);
        input.setText(username);
        new AlertDialog.Builder(this)
                .setTitle("👤 Görünen Adınız")
                .setView(input)
                .setPositiveButton("Kaydet", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        String val = input.getText().toString().trim();
                        if (!val.isEmpty()) {
                            username = val;
                            getSharedPreferences("wl_native_prefs", MODE_PRIVATE)
                                    .edit().putString("username", username).apply();
                            Toast.makeText(MainActivity.this, "✅ Profil güncellendi: " + username, Toast.LENGTH_SHORT).show();
                        }
                    }
                })
                .setNegativeButton("İptal", null)
                .show();
    }

    private Button createChipButton(String text, String bgHex, int textColor) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(textColor);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        b.setPadding(dp(12), dp(6), dp(12), dp(6));
        GradientDrawable d = new GradientDrawable();
        d.setColor(Color.parseColor(bgHex));
        d.setCornerRadius(dp(10));
        b.setBackground(d);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(36));
        lp.setMargins(dp(4), 0, dp(4), 0);
        b.setLayoutParams(lp);
        return b;
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private void startNativeVoiceSearch() {
        try {
            Intent vi = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            vi.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            vi.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "tr-TR");
            vi.putExtra(RecognizerIntent.EXTRA_PROMPT, "Aramak istediğiniz film, dizi veya kanalı söyleyin...");
            startActivityForResult(vi, REQ_VOICE_SEARCH);
        } catch (Exception e) {
            Toast.makeText(this, "Cihazda sesli arama servisi bulunamadı.", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_VOICE_SEARCH && resultCode == RESULT_OK && data != null) {
            ArrayList<String> matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (matches != null && !matches.isEmpty() && searchInput != null) {
                String q = matches.get(0).trim();
                if (!q.isEmpty()) {
                    searchInput.setText(q);
                    searchInput.setSelection(q.length());
                    runSuperSearch();
                }
            }
        }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
