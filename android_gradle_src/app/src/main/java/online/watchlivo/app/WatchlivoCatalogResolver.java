package online.watchlivo.app;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Resolves titles selected inside any streaming platform (Netflix, Disney+, Prime Video, Max,
 * Crunchyroll) against Watchlivo's 40K catalog API (/api/rave/supersearch + /api/rave/resolve-catalog).
 */
public class WatchlivoCatalogResolver {
    private static final String TAG = "WatchlivoCatalog";
    public static final String WATCHLIVO_ORIGIN = "https://watchlivo.online";
    private static final String ANDROID_UA = "WatchlivoAndroid/4.4.5";

    public interface ApiAuthProvider {
        String getEdgeToken(boolean forceRefresh);
        String getBearerToken();
    }

    public static class CatalogRequest {
        public String provider = "netflix";
        public long netflixMovieId = 0L;
        public String watchUrl = "";
        public String titleHint = "";
        public String mediaTypeHint = "";
        public int seasonHint = 0;
        public int episodeHint = 0;
        public String yearHint = "";
        public String posterHint = "";
        public String platformCookies = "";
        public String netflixBuildId = "";
        public String desktopUa = "";
        public boolean fromRoomSync = false;
    }

    public static class StreamServer {
        public String id = "";
        public String label = "";
        public String sourceLabel = "";
        public String url = "";
        public String streamType = "hls";
        public final List<String> audioLangs = new ArrayList<>();
    }

    public static class AudioOption {
        public String id = "";
        public String label = "";
        public String lang = "";
        public String url = "";
    }

    public static class SubtitleOption {
        public String id = "";
        public String label = "";
        public String lang = "tr";
        public String url = "";
        public String source = "";
        public boolean synced = false;
    }

    public static class CatalogResolution {
        public String provider = "netflix";
        public String title = "";
        public String seriesTitle = "";
        public String originalTitle = "";
        public String tmdbId = "";
        public String imdbId = "";
        public String mediaType = "movie";
        public int season = 1;
        public int episode = 1;
        public String year = "";
        public String poster = "";
        public String primaryUrl = "";
        public String streamType = "hls";
        public String originalWatchUrl = "";
        public final List<StreamServer> servers = new ArrayList<>();
        public final List<AudioOption> audioTracks = new ArrayList<>();
        public final List<SubtitleOption> subtitleTracks = new ArrayList<>();

        public JSONObject toMediaJson(String activeStreamUrl) {
            JSONObject media = new JSONObject();
            try {
                String playUrl = (activeStreamUrl != null && !activeStreamUrl.isEmpty()) ? activeStreamUrl : primaryUrl;
                media.put("url", playUrl);
                media.put("provider", provider);
                media.put("streamType", streamType);
                media.put("title", title);
                media.put("seriesTitle", seriesTitle);
                media.put("originalTitle", originalTitle);
                media.put("tmdbId", tmdbId);
                media.put("imdbId", imdbId);
                media.put("mediaType", mediaType);
                media.put("season", season);
                media.put("episode", episode);
                if (poster != null && !poster.isEmpty()) {
                    media.put("poster", poster);
                    media.put("thumbnail", poster);
                }
                JSONArray srvArr = new JSONArray();
                for (StreamServer s : servers) {
                    srvArr.put(new JSONObject()
                        .put("id", s.id)
                        .put("label", !s.sourceLabel.isEmpty() ? s.sourceLabel : s.label)
                        .put("url", s.url)
                        .put("streamType", s.streamType));
                }
                media.put("servers", srvArr);
                JSONArray audArr = new JSONArray();
                for (AudioOption a : audioTracks) {
                    audArr.put(new JSONObject()
                        .put("id", a.id)
                        .put("label", a.label)
                        .put("lang", a.lang)
                        .put("url", a.url));
                }
                media.put("audioTracks", audArr);
                JSONArray subArr = new JSONArray();
                for (SubtitleOption sub : subtitleTracks) {
                    subArr.put(new JSONObject()
                        .put("id", sub.id)
                        .put("label", sub.label)
                        .put("lang", sub.lang)
                        .put("url", sub.url)
                        .put("source", sub.source)
                        .put("synced", sub.synced));
                }
                media.put("subtitleTracks", subArr);
            } catch (Exception ignored) {}
            return media;
        }
    }

    public static class CatalogException extends Exception {
        public CatalogException(String message) { super(message); }
    }

    private final ApiAuthProvider authProvider;

    public WatchlivoCatalogResolver(ApiAuthProvider authProvider) {
        this.authProvider = authProvider;
    }

    public static String normalizeWatchlivoUrl(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.isEmpty()) return "";
        if (s.startsWith("//")) return "https:" + s;
        if (s.startsWith("/")) return WATCHLIVO_ORIGIN + s;
        return s;
    }

    public CatalogResolution resolve(CatalogRequest req) throws Exception {
        if (req == null) throw new CatalogException("Geçersiz katalog isteği");

        String provider = !isEmpty(req.provider) ? req.provider.trim().toLowerCase(Locale.ROOT) : "netflix";
        String title = cleanPlatformTitle(req.titleHint);
        String mediaTypeHint = normalizeMediaType(req.mediaTypeHint);
        int seasonHint = req.seasonHint;
        int episodeHint = req.episodeHint;
        String yearHint = safeStr(req.yearHint);
        String posterHint = normalizeWatchlivoUrl(req.posterHint);

        // Step 1: Enrich Netflix metadata via Shakti /metadata or /title/{id}
        boolean triedPublicTitle = false;
        if ("netflix".equals(provider) && req.netflixMovieId > 0) {
            NfMeta nfMeta = fetchNetflixMeta(req, false);
            triedPublicTitle = nfMeta.triedPublic;
            if (!isEmpty(nfMeta.title) && !isGenericTitle(nfMeta.title)) {
                title = nfMeta.title;
            }
            if (isEmpty(mediaTypeHint) && !isEmpty(nfMeta.mediaType)) {
                mediaTypeHint = nfMeta.mediaType;
            }
            if (seasonHint <= 0 && nfMeta.season > 0) seasonHint = nfMeta.season;
            if (episodeHint <= 0 && nfMeta.episode > 0) episodeHint = nfMeta.episode;
            if (isEmpty(yearHint) && !isEmpty(nfMeta.year)) yearHint = nfMeta.year;
            if (isEmpty(posterHint) && !isEmpty(nfMeta.poster)) posterHint = nfMeta.poster;
        }

        // Step 2: Extract SxEy / Season Episode from title if not yet parsed
        ParsedTitle parsed = extractEpisodeFromTitle(title, seasonHint, episodeHint);
        String searchTitle = cleanPlatformTitle(parsed.cleanTitle);
        if (seasonHint <= 0 && parsed.season > 0) seasonHint = parsed.season;
        if (episodeHint <= 0 && parsed.episode > 0) episodeHint = parsed.episode;
        if (isEmpty(mediaTypeHint) && (seasonHint > 0 || episodeHint > 0)) {
            mediaTypeHint = "tv";
        }

        if (isEmpty(searchTitle) || isGenericTitle(searchTitle)) {
            throw new CatalogException("Seçilen içerik başlığı okunamadı (" + provider + ").");
        }

        Log.i(TAG, "Resolving 40K catalog: provider=" + provider + " title='" + searchTitle
            + "' type=" + mediaTypeHint + " S" + seasonHint + "E" + episodeHint + " year=" + yearHint);

        // Step 3: Search Watchlivo /api/rave/supersearch
        JSONObject bestMatch = searchBestCatalogMatch(searchTitle, mediaTypeHint, yearHint);
        if (bestMatch == null && "netflix".equals(provider) && req.netflixMovieId > 0 && !triedPublicTitle) {
            NfMeta pubMeta = fetchNetflixMeta(req, true);
            if (!isEmpty(pubMeta.title) && !isGenericTitle(pubMeta.title)) {
                searchTitle = cleanPlatformTitle(pubMeta.title);
                if (isEmpty(mediaTypeHint) && !isEmpty(pubMeta.mediaType)) mediaTypeHint = pubMeta.mediaType;
                if (isEmpty(posterHint) && !isEmpty(pubMeta.poster)) posterHint = pubMeta.poster;
                Log.i(TAG, "Retrying supersearch with Netflix /title/" + req.netflixMovieId + " -> '" + searchTitle + "'");
                bestMatch = searchBestCatalogMatch(searchTitle, mediaTypeHint, yearHint);
            }
        }
        String tmdbId = "";
        String imdbId = "";
        String matchedTitle = searchTitle;
        String originalTitle = "";
        String matchedMediaType = mediaTypeHint;
        String matchedYear = yearHint;
        String matchedPoster = posterHint;

        if (bestMatch != null) {
            tmdbId = extractNumericTmdbId(bestMatch.optString("tmdbId", bestMatch.optString("id", "")));
            imdbId = bestMatch.optString("imdbId", "");
            if (!isEmpty(bestMatch.optString("title", ""))) matchedTitle = bestMatch.optString("title");
            originalTitle = bestMatch.optString("originalTitle", "");
            String candType = normalizeMediaType(bestMatch.optString("mediaType", ""));
            if (!isEmpty(candType)) matchedMediaType = candType;
            if (isEmpty(matchedYear)) matchedYear = bestMatch.optString("year", "");
            String candPoster = normalizeWatchlivoUrl(bestMatch.optString("backdrop", bestMatch.optString("poster", "")));
            if (!isEmpty(candPoster)) matchedPoster = candPoster;
            Log.i(TAG, "Supersearch match: tmdbId=" + tmdbId + " title='" + matchedTitle
                + "' orig='" + originalTitle + "' type=" + matchedMediaType);
        } else {
            Log.w(TAG, "Supersearch returned no candidates for '" + searchTitle + "', trying direct resolve-catalog");
        }

        String resolvedType = !isEmpty(matchedMediaType) ? matchedMediaType : ((seasonHint > 0 || episodeHint > 0) ? "tv" : "movie");
        int s = "tv".equals(resolvedType) ? Math.max(1, seasonHint) : 0;
        int e = "tv".equals(resolvedType) ? Math.max(1, episodeHint) : 0;

        // Step 4: Call /api/rave/resolve-catalog with retry & mediaType fallback
        // Prefer Latin-alphabet title for &title= when originalTitle is non-Latin (e.g., Japanese/Korean)
        String primaryResolveTitle = (!isEmpty(originalTitle) && containsAsciiLetters(originalTitle))
            ? originalTitle : matchedTitle;
        JSONObject resolvedJson = resolveWithRetries(
            provider,
            primaryResolveTitle,
            matchedTitle,
            originalTitle,
            tmdbId,
            imdbId,
            resolvedType,
            matchedYear,
            s,
            e,
            isEmpty(mediaTypeHint)
        );

        if (resolvedJson == null) {
            throw new CatalogException("Bu içerik şu anda katalogda bulunamadı.");
        }

        CatalogResolution out = parseResolutionJson(resolvedJson, provider, req.watchUrl, matchedTitle, originalTitle, matchedPoster);
        if (isEmpty(out.primaryUrl)) {
            throw new CatalogException("Bu içerik için oynatılabilir yayın adresi alınamadı.");
        }
        Log.i(TAG, "Resolved 40K stream: title='" + out.title + "' type=" + out.mediaType
            + " servers=" + out.servers.size() + " subs=" + out.subtitleTracks.size()
            + " audio=" + out.audioTracks.size());
        return out;
    }

    public CatalogResolution resolveByApiPath(String resolveCatalogPathOrUrl, String fallbackProvider) throws Exception {
        String raw = safeStr(resolveCatalogPathOrUrl);
        if (raw.isEmpty()) throw new CatalogException("Boş resolve-catalog adresi");
        String path = raw;
        if (raw.startsWith("http://") || raw.startsWith("https://")) {
            URL u = new URL(raw);
            path = u.getPath() + (u.getQuery() != null ? "?" + u.getQuery() : "");
        }
        if (!path.startsWith("/")) path = "/" + path;
        JSONObject json = wlGetJson(path);
        if (json == null || isEmpty(json.optString("url", ""))) {
            String refreshPath = path + (path.contains("?") ? "&refresh=1" : "?refresh=1");
            json = wlGetJson(refreshPath);
        }
        if (json == null || isEmpty(json.optString("url", ""))) {
            throw new CatalogException("Oda medyası çözümlenemedi");
        }
        String prov = !isEmpty(fallbackProvider) ? fallbackProvider : json.optString("provider", "netflix");
        CatalogResolution out = parseResolutionJson(json, prov, "", json.optString("title", ""), json.optString("originalTitle", ""), json.optString("poster", ""));
        if (isEmpty(out.primaryUrl)) throw new CatalogException("Çözümlenen akış URL'si boş");
        return out;
    }

    public JSONObject fetchSeasons(String tmdbId, String title, String provider, int season) throws Exception {
        StringBuilder qs = new StringBuilder("/api/rave/seasons?mediaType=tv");
        qs.append("&provider=").append(urlEnc(!isEmpty(provider) ? provider : "netflix"));
        if (!isEmpty(tmdbId)) qs.append("&tmdbId=").append(urlEnc(tmdbId));
        if (!isEmpty(title)) qs.append("&title=").append(urlEnc(title));
        if (season > 0) qs.append("&season=").append(season);
        return wlGetJson(qs.toString());
    }

    private JSONObject resolveWithRetries(
        String provider, String titleParam, String displayTitle, String originalTitleParam,
        String tmdbId, String imdbId, String mediaType, String year,
        int season, int episode, boolean allowTypeFlip
    ) {
        String path = buildResolvePath(provider, titleParam, displayTitle, originalTitleParam, tmdbId, imdbId, mediaType, year, season, episode, false);
        JSONObject res = wlGetJsonQuiet(path);
        if (res != null && !isEmpty(res.optString("url", ""))) return res;

        String refreshPath = buildResolvePath(provider, titleParam, displayTitle, originalTitleParam, tmdbId, imdbId, mediaType, year, season, episode, true);
        res = wlGetJsonQuiet(refreshPath);
        if (res != null && !isEmpty(res.optString("url", ""))) return res;

        if (allowTypeFlip) {
            String flippedType = "tv".equals(mediaType) ? "movie" : "tv";
            int fs = "tv".equals(flippedType) ? Math.max(1, season) : 0;
            int fe = "tv".equals(flippedType) ? Math.max(1, episode) : 0;
            String flipPath = buildResolvePath(provider, titleParam, displayTitle, originalTitleParam, "", "", flippedType, year, fs, fe, false);
            res = wlGetJsonQuiet(flipPath);
            if (res != null && !isEmpty(res.optString("url", ""))) return res;
        }
        return null;
    }

    private String buildResolvePath(
        String provider, String titleParam, String displayTitle, String originalTitleParam,
        String tmdbId, String imdbId, String mediaType, String year,
        int season, int episode, boolean refresh
    ) {
        StringBuilder sb = new StringBuilder("/api/rave/resolve-catalog?");
        sb.append("provider=").append(urlEnc(provider));
        sb.append("&title=").append(urlEnc(titleParam));
        sb.append("&displayTitle=").append(urlEnc(displayTitle));
        if (!isEmpty(originalTitleParam)) sb.append("&originalTitle=").append(urlEnc(originalTitleParam));
        if (!isEmpty(tmdbId)) sb.append("&tmdbId=").append(urlEnc(tmdbId));
        if (!isEmpty(imdbId)) sb.append("&imdbId=").append(urlEnc(imdbId));
        sb.append("&mediaType=").append(urlEnc(mediaType));
        if (!isEmpty(year)) sb.append("&year=").append(urlEnc(year));
        if ("tv".equals(mediaType)) {
            sb.append("&season=").append(Math.max(1, season));
            sb.append("&episode=").append(Math.max(1, episode));
        }
        sb.append("&authSatisfied=1");
        if (refresh) sb.append("&refresh=1");
        return sb.toString();
    }

    private JSONObject searchBestCatalogMatch(String queryTitle, String mediaTypeHint, String yearHint) {
        JSONObject ss = wlGetJsonQuiet("/api/rave/supersearch?q=" + urlEnc(queryTitle));
        if (ss == null) return null;

        List<JSONObject> candidates = new ArrayList<>();
        collectArray(ss.optJSONArray("tmdb"), candidates);
        collectArray(ss.optJSONArray("justwatch"), candidates);
        if (candidates.isEmpty()) return null;

        String qNorm = normalizeForMatch(queryTitle);
        JSONObject best = null;
        double bestScore = -1e9;

        for (JSONObject c : candidates) {
            String cTitle = normalizeForMatch(c.optString("title", ""));
            String cOrig = normalizeForMatch(c.optString("originalTitle", ""));
            String cType = normalizeMediaType(c.optString("mediaType", ""));
            String cYear = c.optString("year", "");
            int votes = c.optInt("voteCount", 0);

            double score = 0;
            if (qNorm.equals(cTitle) || qNorm.equals(cOrig)) {
                score += 100.0;
            } else if ((!cTitle.isEmpty() && (cTitle.startsWith(qNorm) || qNorm.startsWith(cTitle)))
                || (!cOrig.isEmpty() && (cOrig.startsWith(qNorm) || qNorm.startsWith(cOrig)))) {
                score += 65.0;
            } else if ((!cTitle.isEmpty() && (cTitle.contains(qNorm) || qNorm.contains(cTitle)))
                || (!cOrig.isEmpty() && (cOrig.contains(qNorm) || qNorm.contains(cOrig)))) {
                score += 45.0;
            }

            if (!isEmpty(mediaTypeHint) && !isEmpty(cType)) {
                score += mediaTypeHint.equals(cType) ? 35.0 : -20.0;
            }

            if (!isEmpty(yearHint) && !isEmpty(cYear)) {
                try {
                    int y1 = Integer.parseInt(yearHint.substring(0, Math.min(4, yearHint.length())));
                    int y2 = Integer.parseInt(cYear.substring(0, Math.min(4, cYear.length())));
                    if (Math.abs(y1 - y2) <= 1) score += 20.0;
                } catch (Exception ignored) {}
            }

            score += Math.min(10.0, votes / 5000.0);

            if (score > bestScore) {
                bestScore = score;
                best = c;
            }
        }
        return best;
    }

    public static CatalogResolution parseResolutionJson(
        JSONObject json, String fallbackProvider, String originalWatchUrl,
        String fallbackTitle, String fallbackOrigTitle, String fallbackPoster
    ) {
        CatalogResolution res = new CatalogResolution();
        res.provider = !isEmpty(json.optString("provider", "")) ? json.optString("provider") : fallbackProvider;
        res.originalWatchUrl = safeStr(originalWatchUrl);
        res.tmdbId = extractNumericTmdbId(json.optString("tmdbId", json.optString("id", "")));
        res.imdbId = json.optString("imdbId", "");
        res.mediaType = "tv".equalsIgnoreCase(json.optString("mediaType", "")) ? "tv" : "movie";
        res.season = Math.max(1, json.optInt("season", 1));
        res.episode = Math.max(1, json.optInt("episode", 1));
        res.year = json.optString("year", "");
        res.originalTitle = !isEmpty(json.optString("originalTitle", "")) ? json.optString("originalTitle") : safeStr(fallbackOrigTitle);
        res.seriesTitle = !isEmpty(json.optString("seriesTitle", "")) ? json.optString("seriesTitle") : safeStr(fallbackTitle);
        String rawTitle = !isEmpty(json.optString("title", "")) ? json.optString("title") : safeStr(fallbackTitle);
        if ("tv".equals(res.mediaType) && !rawTitle.contains("S" + res.season) && !rawTitle.contains("Sezon")) {
            res.title = rawTitle + " · S" + res.season + ":B" + res.episode;
        } else {
            res.title = rawTitle;
        }
        String p = normalizeWatchlivoUrl(json.optString("backdrop", json.optString("poster", json.optString("thumbnail", ""))));
        res.poster = !isEmpty(p) ? p : normalizeWatchlivoUrl(fallbackPoster);

        res.primaryUrl = normalizeWatchlivoUrl(json.optString("url", ""));
        res.streamType = detectStreamType(json.optString("streamType", ""), res.primaryUrl);

        JSONArray srvArr = json.optJSONArray("servers");
        if (srvArr != null) {
            for (int i = 0; i < srvArr.length(); i++) {
                JSONObject s = srvArr.optJSONObject(i);
                if (s == null) continue;
                String su = normalizeWatchlivoUrl(s.optString("url", ""));
                if (su.isEmpty()) continue;
                String rawSt = s.optString("streamType", "").toLowerCase(Locale.ROOT);
                if ("youtube".equals(rawSt)) continue;
                StreamServer item = new StreamServer();
                item.id = s.optString("id", "srv-" + (i + 1));
                item.sourceLabel = safeStr(s.optString("sourceLabel", s.optString("label", "")));
                item.label = !item.sourceLabel.isEmpty() ? item.sourceLabel : ("Kaynak " + (res.servers.size() + 1));
                item.url = su;
                item.streamType = detectStreamType(rawSt, su);
                JSONArray alArr = s.optJSONArray("audioLangs");
                if (alArr != null) {
                    for (int ai = 0; ai < alArr.length(); ai++) {
                        String al = safeStr(alArr.optString(ai, "")).toLowerCase(Locale.ROOT);
                        if (!al.isEmpty()) item.audioLangs.add(al);
                    }
                }
                res.servers.add(item);
            }
        }
        if (res.servers.isEmpty() && !res.primaryUrl.isEmpty()) {
            StreamServer primary = new StreamServer();
            primary.id = "srv-primary";
            primary.label = "Varsayılan Kaynak";
            primary.url = res.primaryUrl;
            primary.streamType = res.streamType;
            res.servers.add(primary);
        } else if (res.servers.size() > 1) {
            rankServersPreferHdAndTurkish(res.servers);
            res.primaryUrl = res.servers.get(0).url;
            res.streamType = res.servers.get(0).streamType;
        }

        JSONArray audArr = json.optJSONArray("audioTracks");
        if (audArr != null) {
            Map<String, Integer> audCounters = new HashMap<>();
            for (int i = 0; i < audArr.length(); i++) {
                JSONObject a = audArr.optJSONObject(i);
                if (a == null) continue;
                String au = normalizeWatchlivoUrl(a.optString("url", ""));
                if (au.isEmpty()) continue;
                AudioOption item = new AudioOption();
                item.id = a.optString("id", "aud-" + (i + 1));
                item.lang = safeStr(a.optString("audioLang", a.optString("lang", ""))).toLowerCase(Locale.ROOT);
                item.label = sanitizeAudioLabel(a.optString("label", ""), item.lang, audCounters);
                item.url = au;
                res.audioTracks.add(item);
            }
        }

        JSONArray subArr = json.optJSONArray("subtitleTracks");
        if (subArr != null) {
            Map<String, Integer> langCounters = new HashMap<>();
            for (int i = 0; i < subArr.length(); i++) {
                JSONObject sub = subArr.optJSONObject(i);
                if (sub == null) continue;
                String subUrl = normalizeWatchlivoUrl(sub.optString("url", ""));
                if (subUrl.isEmpty()) continue;
                SubtitleOption item = new SubtitleOption();
                item.id = sub.optString("id", "sub-" + (i + 1));
                item.lang = safeStr(sub.optString("lang", "tr")).toLowerCase(Locale.ROOT);
                if (item.lang.isEmpty()) item.lang = "tr";
                item.label = sanitizeSubtitleLabel(sub.optString("label", ""), item.lang, langCounters);
                item.url = subUrl;
                item.source = safeStr(sub.optString("source", ""));
                item.synced = sub.optBoolean("synced", false);
                res.subtitleTracks.add(item);
            }
            if (res.subtitleTracks.size() > 1) {
                Collections.sort(res.subtitleTracks, (a, b) -> {
                    int ra = subLangRank(a.lang), rb = subLangRank(b.lang);
                    if (ra != rb) return Integer.compare(ra, rb);
                    int sa = a.synced ? 0 : 1, sb = b.synced ? 0 : 1;
                    if (sa != sb) return Integer.compare(sa, sb);
                    int aa = "auto-translate".equalsIgnoreCase(a.source) ? 1 : 0;
                    int ab = "auto-translate".equalsIgnoreCase(b.source) ? 1 : 0;
                    if (aa != ab) return Integer.compare(aa, ab);
                    return safeStr(a.label).compareToIgnoreCase(safeStr(b.label));
                });
            }
        }

        return res;
    }

    private static int subLangRank(String lang) {
        String l = safeStr(lang).toLowerCase(Locale.ROOT);
        if (l.startsWith("tr")) return 0;
        if (l.startsWith("en")) return 1;
        return 2;
    }

    private static void rankServersPreferHdAndTurkish(List<StreamServer> servers) {
        if (servers == null || servers.size() <= 1) return;
        Collections.sort(servers, (a, b) -> Integer.compare(serverScore(b), serverScore(a)));
    }

    private static int serverScore(StreamServer s) {
        String txt = (safeStr(s.sourceLabel) + " " + safeStr(s.label)).toLowerCase(Locale.ROOT);
        boolean hasTr = false;
        for (String l : s.audioLangs) {
            if (l.startsWith("tr")) { hasTr = true; break; }
        }
        if (!hasTr && s.audioLangs.isEmpty()) {
            hasTr = txt.contains("türkçe") || txt.contains("dublaj") || txt.contains("dizilife") || txt.contains("diziyou");
        }
        int q = 1;
        if (txt.contains("2160p") || txt.contains("4k")) q = 4;
        else if (txt.contains("1080p") || txt.contains("full hd") || txt.contains("fhd") || txt.contains("dizilife")) q = 3;
        else if (txt.contains("720p") || txt.contains("hd")) q = 2;
        return (hasTr ? 10 : 0) + q;
    }

    private static String sanitizeSubtitleLabel(String rawLabel, String lang, Map<String, Integer> langCounters) {
        String code = safeStr(lang).toLowerCase(Locale.ROOT);
        if (code.contains("-")) code = code.substring(0, code.indexOf('-'));
        if (code.contains("_")) code = code.substring(0, code.indexOf('_'));

        String baseName;
        switch (code) {
            case "tr": baseName = "Türkçe"; break;
            case "en": baseName = "İngilizce"; break;
            case "de": baseName = "Almanca"; break;
            case "fr": baseName = "Fransızca"; break;
            case "es": baseName = "İspanyolca"; break;
            case "it": baseName = "İtalyanca"; break;
            case "pt": baseName = "Portekizce"; break;
            case "ru": baseName = "Rusça"; break;
            case "ja": baseName = "Japonca"; break;
            case "ko": baseName = "Korece"; break;
            case "ar": baseName = "Arapça"; break;
            case "zh": baseName = "Çince"; break;
            case "nl": baseName = "Felemenkçe"; break;
            case "pl": baseName = "Lehçe"; break;
            default: {
                String cleaned = safeStr(rawLabel)
                    .replaceAll("\\([^)]*\\)", "")
                    .replaceAll("[\\uD83C-\\uDBFF\\uDC00-\\uDFFF]+", "")
                    .trim();
                baseName = !cleaned.isEmpty() ? cleaned : (!code.isEmpty() ? code.toUpperCase(Locale.ROOT) : "Altyazı");
                break;
            }
        }
        int nextIdx = (langCounters.containsKey(baseName) ? langCounters.get(baseName) : 0) + 1;
        langCounters.put(baseName, nextIdx);
        return nextIdx == 1 ? baseName : (baseName + " (" + nextIdx + ")");
    }

    private static String sanitizeAudioLabel(String rawLabel, String lang, Map<String, Integer> langCounters) {
        String code = safeStr(lang).toLowerCase(Locale.ROOT);
        if (code.contains("-")) code = code.substring(0, code.indexOf('-'));
        if (code.contains("_")) code = code.substring(0, code.indexOf('_'));

        String baseName;
        switch (code) {
            case "tr": baseName = "Türkçe"; break;
            case "en": baseName = "İngilizce"; break;
            case "orig": baseName = "Orijinal"; break;
            case "ja": baseName = "Japonca"; break;
            case "ko": baseName = "Korece"; break;
            case "de": baseName = "Almanca"; break;
            case "fr": baseName = "Fransızca"; break;
            case "es": baseName = "İspanyolca"; break;
            case "it": baseName = "İtalyanca"; break;
            case "pt": baseName = "Portekizce"; break;
            case "ru": baseName = "Rusça"; break;
            case "ar": baseName = "Arapça"; break;
            default: {
                String cleaned = safeStr(rawLabel)
                    .replaceAll("\\([^)]*\\)", "")
                    .replaceAll("[\\uD83C-\\uDBFF\\uDC00-\\uDFFF]+", "")
                    .replaceAll("(?i)\\b(?:sinemacc|diziyou|vidzee|dizilife|hdfilm|fullhd|1080p|720p|hls|stüdyo|dublaj)\\b", "")
                    .replaceAll("[·•|]+", " ")
                    .trim();
                baseName = !cleaned.isEmpty() ? cleaned : "Orijinal";
                break;
            }
        }
        int nextIdx = (langCounters.containsKey(baseName) ? langCounters.get(baseName) : 0) + 1;
        langCounters.put(baseName, nextIdx);
        return nextIdx == 1 ? baseName : (baseName + " (" + nextIdx + ")");
    }

    private static class NfMeta {
        String title = "";
        String mediaType = "";
        int season = 0;
        int episode = 0;
        String year = "";
        String poster = "";
        boolean triedPublic = false;
    }

    private NfMeta fetchNetflixMeta(CatalogRequest req, boolean forcePublicLookup) {
        NfMeta out = new NfMeta();
        long movieId = req.netflixMovieId;
        String ua = !isEmpty(req.desktopUa) ? req.desktopUa
            : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

        // Strictly cookieless public /title/{movieId} HTML (<title> / og:title / ld+json)
        // NEVER send Netflix session cookies via Java HttpURLConnection (prevents TLS-mismatch session revocation).
        if (forcePublicLookup || isEmpty(req.titleHint) || isGenericTitle(cleanPlatformTitle(req.titleHint))) {
            out.triedPublic = true;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL("https://www.netflix.com/title/" + movieId).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(6000);
                c.setReadTimeout(6000);
                c.setRequestProperty("User-Agent", ua);
                c.setRequestProperty("Accept-Language", "tr-TR,tr;q=0.9,en-US;q=0.8");
                if (c.getResponseCode() == 200) {
                    String html = readAll(c.getInputStream());
                    Matcher ldM = Pattern.compile("<script[^>]+type=[\"']application/ld\\+json[\"'][^>]*>([\\s\\S]*?)</script>", Pattern.CASE_INSENSITIVE).matcher(html);
                    if (ldM.find()) {
                        try {
                            JSONObject ld = new JSONObject(ldM.group(1).trim());
                            String ldName = ld.optString("name", "");
                            if (!isEmpty(ldName) && !isGenericTitle(ldName)) out.title = ldName.trim();
                            String ldType = ld.optString("@type", "");
                            if ("TVSeries".equalsIgnoreCase(ldType)) out.mediaType = "tv";
                            else if ("Movie".equalsIgnoreCase(ldType)) out.mediaType = "movie";
                            if (isEmpty(out.poster)) out.poster = ld.optString("image", "");
                        } catch (Exception ignored) {}
                    }
                    if (isEmpty(out.title)) {
                        Matcher ogM = Pattern.compile("<meta[^>]+property=[\"']og:title[\"'][^>]+content=[\"']([^\"']+)[\"']", Pattern.CASE_INSENSITIVE).matcher(html);
                        if (ogM.find()) out.title = cleanPlatformTitle(ogM.group(1));
                    }
                    if (isEmpty(out.title)) {
                        Matcher tM = Pattern.compile("<title[^>]*>([^<]+)</title>", Pattern.CASE_INSENSITIVE).matcher(html);
                        if (tM.find()) out.title = cleanPlatformTitle(tM.group(1));
                    }
                    if (!isEmpty(out.title)) {
                        Log.i(TAG, "Netflix public title lookup hit: '" + out.title + "' type=" + out.mediaType);
                    }
                }
            } catch (Exception ex) {
                Log.w(TAG, "Netflix /title lookup failed: " + ex.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }
        return out;
    }

    private JSONObject wlGetJsonQuiet(String path) {
        try {
            return wlGetJson(path);
        } catch (Exception e) {
            Log.w(TAG, "API call failed (" + path + "): " + e.getMessage());
            return null;
        }
    }

    private JSONObject wlGetJson(String path) throws Exception {
        String p = path.startsWith("/") ? path : ("/" + path);
        for (int attempt = 0; attempt < 2; attempt++) {
            String edgeTok = authProvider != null ? safeStr(authProvider.getEdgeToken(attempt == 1)) : "";
            String bearer = authProvider != null ? safeStr(authProvider.getBearerToken()) : "";
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(WATCHLIVO_ORIGIN + p).openConnection();
                c.setRequestMethod("GET");
                c.setConnectTimeout(10000);
                c.setReadTimeout(20000);
                c.setRequestProperty("User-Agent", ANDROID_UA);
                c.setRequestProperty("Referer", WATCHLIVO_ORIGIN + "/");
                c.setRequestProperty("Accept", "application/json");
                if (!edgeTok.isEmpty()) c.setRequestProperty("X-Watchlivo-Token", edgeTok);
                if (!bearer.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + bearer);
                int code = c.getResponseCode();
                if (code == 403 && attempt == 0) continue;
                InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream();
                String raw = is != null ? readAll(is) : "{}";
                if (code >= 200 && code < 300) {
                    return new JSONObject(raw);
                }
                if (code == 404) return null;
                throw new CatalogException("HTTP " + code + ": " + raw);
            } finally {
                if (c != null) c.disconnect();
            }
        }
        return null;
    }

    private static class ParsedTitle {
        String cleanTitle = "";
        int season = 0;
        int episode = 0;
    }

    private static ParsedTitle extractEpisodeFromTitle(String raw, int sHint, int eHint) {
        ParsedTitle pt = new ParsedTitle();
        pt.cleanTitle = safeStr(raw);
        pt.season = sHint;
        pt.episode = eHint;

        Matcher m1 = Pattern.compile("(?:^|\\s|[·|\\-])S(\\d{1,2})\\s*[:.\\-xX]?\\s*[EB](\\d{1,4})(?:\\b|$)", Pattern.CASE_INSENSITIVE).matcher(pt.cleanTitle);
        if (m1.find()) {
            try {
                if (pt.season <= 0) pt.season = Integer.parseInt(m1.group(1));
                if (pt.episode <= 0) pt.episode = Integer.parseInt(m1.group(2));
                pt.cleanTitle = pt.cleanTitle.substring(0, m1.start()).trim();
                return pt;
            } catch (Exception ignored) {}
        }

        Matcher m2 = Pattern.compile("(\\d{1,2})\\.\\s*Sezon\\s*(\\d{1,4})\\.\\s*B[öo]l[üu]m", Pattern.CASE_INSENSITIVE).matcher(pt.cleanTitle);
        if (m2.find()) {
            try {
                if (pt.season <= 0) pt.season = Integer.parseInt(m2.group(1));
                if (pt.episode <= 0) pt.episode = Integer.parseInt(m2.group(2));
                pt.cleanTitle = pt.cleanTitle.substring(0, m2.start()).trim();
                return pt;
            } catch (Exception ignored) {}
        }

        Matcher m3 = Pattern.compile("Season\\s*(\\d{1,2})\\s*(?:,|:|-|·)?\\s*Episode\\s*(\\d{1,4})", Pattern.CASE_INSENSITIVE).matcher(pt.cleanTitle);
        if (m3.find()) {
            try {
                if (pt.season <= 0) pt.season = Integer.parseInt(m3.group(1));
                if (pt.episode <= 0) pt.episode = Integer.parseInt(m3.group(2));
                pt.cleanTitle = pt.cleanTitle.substring(0, m3.start()).trim();
            } catch (Exception ignored) {}
        }

        return pt;
    }

    public static String cleanPlatformTitle(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        t = t.replaceAll("(?i)\\s+izlemenizi bekliyor\\s*\\|\\s*Netflix.*$", "");
        t = t.replaceAll("(?i)^Watch\\s+", "");
        t = t.replaceAll("(?i)\\s+Online\\s*\\|\\s*Netflix.*$", "");
        t = t.replaceAll("(?i)\\s*[-|–—]\\s*(Netflix(?:\\s+Resmi\\s+Sites[iı])?|Disney\\+|Prime\\s+Video|Amazon\\.com|Max|HBO\\s*Max|Crunchyroll).*$", "");
        t = t.replaceAll("(?i)^\\s*\\[[^\\]]+\\]\\s*", "");
        t = t.replaceAll("\\s*[·|\\-]\\s*$", "");
        return t.trim();
    }

    private static boolean isGenericTitle(String t) {
        String s = safeStr(t).toLowerCase(Locale.ROOT);
        return s.isEmpty() || s.equals("netflix") || s.equals("disney+") || s.equals("disney")
            || s.equals("prime video") || s.equals("max") || s.equals("hbo") || s.equals("crunchyroll")
            || s.equals("home") || s.equals("ana sayfa") || s.equals("browse")
            || s.equals("watchlivo") || s.equals("watchlivo odası")
            || s.startsWith("netflix #");
    }

    private static String normalizeMediaType(String raw) {
        String s = safeStr(raw).toLowerCase(Locale.ROOT);
        if (s.equals("tv") || s.equals("show") || s.equals("series") || s.equals("tvseries") || s.equals("anime")) return "tv";
        if (s.equals("movie") || s.equals("film") || s.equals("movies")) return "movie";
        return "";
    }

    private static String normalizeForMatch(String s) {
        if (s == null) return "";
        String x = s.replace('İ', 'i').replace('I', 'i').replace('ı', 'i')
            .replace('Ş', 's').replace('ş', 's')
            .replace('Ğ', 'g').replace('ğ', 'g')
            .replace('Ü', 'u').replace('ü', 'u')
            .replace('Ö', 'o').replace('ö', 'o')
            .replace('Ç', 'c').replace('ç', 'c')
            .toLowerCase(Locale.ROOT);
        return x.replaceAll("[^a-z0-9]+", " ").trim();
    }

    private static String extractNumericTmdbId(String raw) {
        if (raw == null) return "";
        Matcher m = Pattern.compile("(?:tmdb-(?:tv|movie)-)?(\\d+)$", Pattern.CASE_INSENSITIVE).matcher(raw.trim());
        return m.find() ? m.group(1) : "";
    }

    private static void collectArray(JSONArray arr, List<JSONObject> out) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null) out.add(o);
        }
    }

    private static boolean isEmpty(String s) {
        return s == null || s.trim().isEmpty();
    }

    private static boolean containsAsciiLetters(String s) {
        if (s == null) return false;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) return true;
        }
        return false;
    }

    public static String detectStreamType(String explicitType, String url) {
        String et = safeStr(explicitType).toLowerCase(Locale.ROOT);
        String u = safeStr(url).toLowerCase(Locale.ROOT);
        if ("mp4".equals(et)
            || u.contains("/api/rave/stream-proxy")
            || u.contains("/api/rave/stream_chunk")
            || u.contains(".mp4")
            || u.contains(".webm")
            || u.contains(".mkv")) {
            return "mp4";
        }
        if ("hls".equals(et)
            || u.contains(".m3u8")
            || u.contains("/api/rave/stream?")
            || u.contains("/api/rave/stream-manifest")
            || u.contains("/api/rave/stream_manifest")
            || u.contains("/api/rave/hls-proxy")) {
            return "hls";
        }
        return "hls";
    }

    private static String safeStr(String s) {
        return s == null ? "" : s.trim();
    }

    private static String urlEnc(String s) {
        try { return URLEncoder.encode(s == null ? "" : s, "UTF-8"); } catch (Exception e) { return ""; }
    }

    private static String readAll(InputStream is) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }
}
