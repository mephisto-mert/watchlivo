using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace WatchlivoDesktop;

public sealed class CatalogRequest
{
    public string Provider { get; set; } = "netflix";
    public long NetflixMovieId { get; set; }
    public string WatchUrl { get; set; } = "";
    public string TitleHint { get; set; } = "";
    public string MediaTypeHint { get; set; } = "";
    public int SeasonHint { get; set; }
    public int EpisodeHint { get; set; }
    public string YearHint { get; set; } = "";
    public string PosterHint { get; set; } = "";
    public string DesktopUa { get; set; } = "";
    public bool FromRoomSync { get; set; }
}

public sealed class StreamServer
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("sourceLabel")] public string SourceLabel { get; set; } = "";
    [JsonPropertyName("url")] public string Url { get; set; } = "";
    [JsonPropertyName("streamType")] public string StreamType { get; set; } = "hls";
    [JsonPropertyName("audioLangs")] public List<string> AudioLangs { get; set; } = [];
}

public sealed class AudioOption
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("lang")] public string Lang { get; set; } = "";
    [JsonPropertyName("url")] public string Url { get; set; } = "";
}

public sealed class SubtitleOption
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("lang")] public string Lang { get; set; } = "tr";
    [JsonPropertyName("url")] public string Url { get; set; } = "";
    [JsonPropertyName("source")] public string Source { get; set; } = "";
    [JsonPropertyName("synced")] public bool Synced { get; set; }
}

public sealed class DrmSystemConfig
{
    [JsonPropertyName("keySystem")] public string KeySystem { get; set; } = "";
    [JsonPropertyName("licenseUrl")] public string LicenseUrl { get; set; } = "";
    [JsonPropertyName("certificateUrl")] public string CertificateUrl { get; set; } = "";
    [JsonPropertyName("headers")] public Dictionary<string, string>? Headers { get; set; }
}

public sealed class CatalogDrmConfig
{
    [JsonPropertyName("systems")] public List<DrmSystemConfig> Systems { get; set; } = [];
    [JsonPropertyName("clearKeys")] public List<Dictionary<string, string>>? ClearKeys { get; set; }
}

public sealed class CatalogResolution
{
    [JsonPropertyName("drm")] public CatalogDrmConfig? Drm { get; set; }
    [JsonPropertyName("provider")] public string Provider { get; set; } = "netflix";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("seriesTitle")] public string SeriesTitle { get; set; } = "";
    [JsonPropertyName("originalTitle")] public string OriginalTitle { get; set; } = "";
    [JsonPropertyName("tmdbId")] public string TmdbId { get; set; } = "";
    [JsonPropertyName("imdbId")] public string ImdbId { get; set; } = "";
    [JsonPropertyName("origLang")] public string OrigLang { get; set; } = "";
    [JsonPropertyName("mediaType")] public string MediaType { get; set; } = "movie";
    [JsonPropertyName("season")] public int Season { get; set; } = 1;
    [JsonPropertyName("episode")] public int Episode { get; set; } = 1;
    [JsonPropertyName("year")] public string Year { get; set; } = "";
    [JsonPropertyName("poster")] public string Poster { get; set; } = "";
    [JsonPropertyName("primaryUrl")] public string PrimaryUrl { get; set; } = "";
    [JsonPropertyName("streamType")] public string StreamType { get; set; } = "hls";
    [JsonPropertyName("originalWatchUrl")] public string OriginalWatchUrl { get; set; } = "";
    [JsonPropertyName("servers")] public List<StreamServer> Servers { get; set; } = [];
    [JsonPropertyName("audioTracks")] public List<AudioOption> AudioTracks { get; set; } = [];
    [JsonPropertyName("subtitleTracks")] public List<SubtitleOption> SubtitleTracks { get; set; } = [];

    public Dictionary<string, object?> ToMediaPayload(string? activeStreamUrl = null)
    {
        var playUrl = !string.IsNullOrWhiteSpace(activeStreamUrl) ? activeStreamUrl : PrimaryUrl;
        var dict = new Dictionary<string, object?>
        {
            ["url"] = playUrl,
            ["provider"] = Provider,
            ["streamType"] = StreamType,
            ["title"] = Title,
            ["seriesTitle"] = SeriesTitle,
            ["originalTitle"] = OriginalTitle,
            ["tmdbId"] = TmdbId,
            ["imdbId"] = ImdbId,
            ["origLang"] = OrigLang,
            ["mediaType"] = MediaType,
            ["season"] = Season,
            ["episode"] = Episode,
            ["servers"] = Servers,
            ["audioTracks"] = AudioTracks,
            ["subtitleTracks"] = SubtitleTracks
        };
        if (Drm != null && Drm.Systems.Count > 0)
        {
            dict["drm"] = Drm;
        }
        if (!string.IsNullOrWhiteSpace(Poster))
        {
            dict["poster"] = Poster;
            dict["thumbnail"] = Poster;
        }
        return dict;
    }
}

public sealed class CatalogException : Exception
{
    public CatalogException(string message) : base(message) { }
}

public static class WatchlivoCatalogResolver
{
    public const string WatchlivoOrigin = "https://watchlivo.online";

    public static string NormalizeWatchlivoUrl(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var s = raw.Trim();
        if (s.StartsWith("//", StringComparison.Ordinal)) return "https:" + s;
        if (s.StartsWith("/", StringComparison.Ordinal)) return WatchlivoOrigin + s;
        return s;
    }

    public static bool IsCatalogResolveUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        var u = url.Trim().ToLowerInvariant();
        return u.Contains("/api/rave/resolve-catalog");
    }

    public static async Task<CatalogResolution> ResolveAsync(
        CatalogRequest req,
        Func<string, Task<JsonElement?>> wlGetJsonAsync,
        HttpClient http)
    {
        ArgumentNullException.ThrowIfNull(req);

        string provider = !string.IsNullOrWhiteSpace(req.Provider) ? req.Provider.Trim().ToLowerInvariant() : "netflix";
        string title = CleanPlatformTitle(req.TitleHint);
        string mediaTypeHint = NormalizeMediaType(req.MediaTypeHint);
        int seasonHint = req.SeasonHint;
        int episodeHint = req.EpisodeHint;
        string yearHint = SafeStr(req.YearHint);
        string posterHint = NormalizeWatchlivoUrl(req.PosterHint);

        // Step 1: Cookieless public /title/{movieId} enrichment when needed (NEVER send session cookies)
        bool triedPublicTitle = false;
        if (provider == "netflix" && req.NetflixMovieId > 0)
        {
            var nfMeta = await FetchNetflixMetaAsync(req, forcePublicLookup: false, http);
            triedPublicTitle = nfMeta.TriedPublic;
            if (!string.IsNullOrWhiteSpace(nfMeta.Title) && !IsGenericTitle(nfMeta.Title)) title = nfMeta.Title;
            if (string.IsNullOrEmpty(mediaTypeHint) && !string.IsNullOrEmpty(nfMeta.MediaType)) mediaTypeHint = nfMeta.MediaType;
            if (seasonHint <= 0 && nfMeta.Season > 0) seasonHint = nfMeta.Season;
            if (episodeHint <= 0 && nfMeta.Episode > 0) episodeHint = nfMeta.Episode;
            if (string.IsNullOrEmpty(yearHint) && !string.IsNullOrEmpty(nfMeta.Year)) yearHint = nfMeta.Year;
            if (string.IsNullOrEmpty(posterHint) && !string.IsNullOrEmpty(nfMeta.Poster)) posterHint = nfMeta.Poster;
        }

        // Step 2: Extract SxEy / Season Episode from title
        var (cleanTitle, extS, extE) = ExtractEpisodeFromTitle(title, seasonHint, episodeHint);
        string searchTitle = CleanPlatformTitle(cleanTitle);
        if (seasonHint <= 0 && extS > 0) seasonHint = extS;
        if (episodeHint <= 0 && extE > 0) episodeHint = extE;
        if (string.IsNullOrEmpty(mediaTypeHint) && (seasonHint > 0 || episodeHint > 0)) mediaTypeHint = "tv";

        if (string.IsNullOrWhiteSpace(searchTitle) || IsGenericTitle(searchTitle))
            throw new CatalogException($"Seçilen içerik başlığı okunamadı ({provider}).");

        // Step 3: Search /api/rave/supersearch
        var bestMatch = await SearchBestCatalogMatchAsync(searchTitle, mediaTypeHint, yearHint, wlGetJsonAsync);
        if (bestMatch == null && provider == "netflix" && req.NetflixMovieId > 0 && !triedPublicTitle)
        {
            var pubMeta = await FetchNetflixMetaAsync(req, forcePublicLookup: true, http);
            if (!string.IsNullOrWhiteSpace(pubMeta.Title) && !IsGenericTitle(pubMeta.Title))
            {
                searchTitle = CleanPlatformTitle(pubMeta.Title);
                if (string.IsNullOrEmpty(mediaTypeHint) && !string.IsNullOrEmpty(pubMeta.MediaType)) mediaTypeHint = pubMeta.MediaType;
                if (string.IsNullOrEmpty(posterHint) && !string.IsNullOrEmpty(pubMeta.Poster)) posterHint = pubMeta.Poster;
                bestMatch = await SearchBestCatalogMatchAsync(searchTitle, mediaTypeHint, yearHint, wlGetJsonAsync);
            }
        }

        string tmdbId = "";
        string imdbId = "";
        string matchedTitle = searchTitle;
        string originalTitle = "";
        string matchedMediaType = mediaTypeHint;
        string matchedYear = yearHint;
        string matchedPoster = posterHint;

        if (bestMatch is JsonElement bm && bm.ValueKind == JsonValueKind.Object)
        {
            tmdbId = ExtractNumericTmdbId(GetStr(bm, "tmdbId", GetStr(bm, "id")));
            imdbId = GetStr(bm, "imdbId");
            var bt = GetStr(bm, "title");
            if (!string.IsNullOrWhiteSpace(bt)) matchedTitle = bt;
            originalTitle = GetStr(bm, "originalTitle");
            var candType = NormalizeMediaType(GetStr(bm, "mediaType"));
            if (!string.IsNullOrEmpty(candType)) matchedMediaType = candType;
            if (string.IsNullOrEmpty(matchedYear)) matchedYear = GetStr(bm, "year");
            var candPoster = NormalizeWatchlivoUrl(GetStr(bm, "backdrop", GetStr(bm, "poster")));
            if (!string.IsNullOrEmpty(candPoster)) matchedPoster = candPoster;
        }

        string resolvedType = !string.IsNullOrEmpty(matchedMediaType)
            ? matchedMediaType
            : ((seasonHint > 0 || episodeHint > 0) ? "tv" : "movie");
        int s = resolvedType == "tv" ? Math.Max(1, seasonHint) : 0;
        int e = resolvedType == "tv" ? Math.Max(1, episodeHint) : 0;

        // Step 4: Call /api/rave/resolve-catalog with retry + type flip
        string primaryResolveTitle = (!string.IsNullOrWhiteSpace(originalTitle) && ContainsAsciiLetters(originalTitle))
            ? originalTitle : matchedTitle;

        var sw = System.Diagnostics.Stopwatch.StartNew();
        var resolvedJson = await ResolveWithRetriesAsync(
            provider, primaryResolveTitle, matchedTitle, originalTitle,
            tmdbId, imdbId, resolvedType, matchedYear, s, e,
            string.IsNullOrEmpty(mediaTypeHint), wlGetJsonAsync);
        sw.Stop();

        if (resolvedJson is not JsonElement rj || rj.ValueKind != JsonValueKind.Object)
        {
            DevConsoleService.Instance.Record("HATA", "Katalog", $"Akış bulunamadı: {matchedTitle}", $"provider={provider}, s={s}, e={e}, süre={sw.ElapsedMilliseconds}ms");
            throw new CatalogException("Bu içerik şu anda katalogda bulunamadı.");
        }

        var outRes = ParseResolutionJson(rj, provider, req.WatchUrl, matchedTitle, originalTitle, matchedPoster);
        if (string.IsNullOrWhiteSpace(outRes.PrimaryUrl))
        {
            DevConsoleService.Instance.Record("HATA", "Katalog", $"Boş yayın URL'si: {matchedTitle}", $"provider={provider}, süre={sw.ElapsedMilliseconds}ms");
            throw new CatalogException("Bu içerik için oynatılabilir yayın adresi alınamadı.");
        }
        DevConsoleService.Instance.ActiveMediaSummary = $"{outRes.Title} ({outRes.MediaType})";
        RecordResolutionDiagnostics(outRes, sw.ElapsedMilliseconds);
        return outRes;
    }

    public static async Task<CatalogResolution> ResolveByApiPathAsync(
        string apiPathOrUrl,
        string fallbackProvider,
        Func<string, Task<JsonElement?>> wlGetJsonAsync)
    {
        var raw = SafeStr(apiPathOrUrl);
        if (string.IsNullOrEmpty(raw)) throw new CatalogException("Boş resolve adresi");
        string path = raw;
        if (Uri.TryCreate(raw, UriKind.Absolute, out var u)) path = u.PathAndQuery;
        if (!path.StartsWith('/')) path = "/" + path;
        if (!path.Contains("authSatisfied=", StringComparison.Ordinal))
            path += (path.Contains('?') ? "&" : "?") + "authSatisfied=1";

        var json = await wlGetJsonAsync(path);
        if (json is not JsonElement je || je.ValueKind != JsonValueKind.Object)
        {
            DevConsoleService.Instance.Record("HATA", "Katalog", "API path çözümlemesi başarısız", path);
            throw new CatalogException("Akış çözümlenemedi");
        }

        var prov = !string.IsNullOrWhiteSpace(fallbackProvider) ? fallbackProvider : GetStr(je, "provider", "netflix");
        var outRes = ParseResolutionJson(je, prov, "", GetStr(je, "title"), GetStr(je, "originalTitle"), GetStr(je, "poster"));
        if (string.IsNullOrWhiteSpace(outRes.PrimaryUrl))
            throw new CatalogException("Çözümlenen akış URL'si boş");
        DevConsoleService.Instance.ActiveMediaSummary = $"{outRes.Title} ({outRes.MediaType})";
        RecordResolutionDiagnostics(outRes, 0);
        return outRes;
    }

    public static Task<JsonElement?> FetchLiveTvCatalogAsync(
        string query,
        int page,
        int limit,
        Func<string, Task<JsonElement?>> wlGetJsonAsync)
    {
        var sb = new StringBuilder("/api/rave/catalog?provider=livetv");
        sb.Append("&page=").Append(Math.Max(1, page));
        sb.Append("&limit=").Append(Math.Clamp(limit, 1, 120));
        if (!string.IsNullOrWhiteSpace(query)) sb.Append("&q=").Append(Uri.EscapeDataString(query.Trim()));
        return wlGetJsonAsync(sb.ToString());
    }

    private static void RecordResolutionDiagnostics(CatalogResolution outRes, long elapsedMs)
    {
        var firstSrc = outRes.Servers.FirstOrDefault()?.SourceLabel ?? "";
        var hasTrDub = outRes.AudioTracks.Any(a => a.Id == "tr-dub" || a.Lang == "tr");
        var hasTrSub = outRes.SubtitleTracks.Any(s => s.Lang == "tr");
        if (elapsedMs >= 3000)
            DevConsoleService.Instance.Record("UYARI", "Performans", $"Yavaş katalog çözümü ({elapsedMs}ms): {outRes.Title}", $"Kaynak={firstSrc}");
        else
            DevConsoleService.Instance.Record("BİLGİ", "Katalog", $"Çözüldü ({elapsedMs}ms): {outRes.Title}", $"Kaynak={firstSrc}, Sunucu={outRes.Servers.Count}, Dublaj={hasTrDub}, TR_Altyazı={hasTrSub}");

        if (!hasTrDub && !string.Equals(outRes.OrigLang, "tr", StringComparison.OrdinalIgnoreCase))
            DevConsoleService.Instance.Record("EKSİK", "Ses/Dublaj", $"Türkçe dublaj bulunamadı: {outRes.Title}", $"Kaynaklar={string.Join(", ", outRes.Servers.Select(s => s.SourceLabel).Where(x => !string.IsNullOrEmpty(x)).Take(3))}");
        if (!hasTrSub && !string.Equals(outRes.OrigLang, "tr", StringComparison.OrdinalIgnoreCase))
            DevConsoleService.Instance.Record("EKSİK", "Altyazı", $"Türkçe altyazı bulunamadı: {outRes.Title}", $"Sunucu={firstSrc}");
    }

    public static Task<JsonElement?> FetchSeasonsAsync(
        string tmdbId,
        string title,
        string provider,
        int season,
        Func<string, Task<JsonElement?>> wlGetJsonAsync)
    {
        var sb = new StringBuilder("/api/rave/seasons?mediaType=tv");
        sb.Append("&provider=").Append(Uri.EscapeDataString(!string.IsNullOrWhiteSpace(provider) ? provider : "netflix"));
        if (!string.IsNullOrWhiteSpace(tmdbId)) sb.Append("&tmdbId=").Append(Uri.EscapeDataString(tmdbId));
        if (!string.IsNullOrWhiteSpace(title)) sb.Append("&title=").Append(Uri.EscapeDataString(title));
        if (season > 0) sb.Append("&season=").Append(season);
        return wlGetJsonAsync(sb.ToString());
    }

    private static async Task<JsonElement?> ResolveWithRetriesAsync(
        string provider, string titleParam, string displayTitle, string originalTitleParam,
        string tmdbId, string imdbId, string mediaType, string year,
        int season, int episode, bool allowTypeFlip,
        Func<string, Task<JsonElement?>> wlGetJsonAsync)
    {
        var res = await wlGetJsonAsync(BuildResolvePath(provider, titleParam, displayTitle, originalTitleParam, tmdbId, imdbId, mediaType, year, season, episode, false));
        if (res is JsonElement j1 && j1.ValueKind == JsonValueKind.Object && !string.IsNullOrWhiteSpace(GetStr(j1, "url")))
            return j1;

        var res2 = await wlGetJsonAsync(BuildResolvePath(provider, titleParam, displayTitle, originalTitleParam, tmdbId, imdbId, mediaType, year, season, episode, true));
        if (res2 is JsonElement j2 && j2.ValueKind == JsonValueKind.Object && !string.IsNullOrWhiteSpace(GetStr(j2, "url")))
            return j2;

        if (allowTypeFlip)
        {
            string flippedType = mediaType == "tv" ? "movie" : "tv";
            int fs = flippedType == "tv" ? Math.Max(1, season) : 0;
            int fe = flippedType == "tv" ? Math.Max(1, episode) : 0;
            var res3 = await wlGetJsonAsync(BuildResolvePath(provider, titleParam, displayTitle, originalTitleParam, "", "", flippedType, year, fs, fe, false));
            if (res3 is JsonElement j3 && j3.ValueKind == JsonValueKind.Object && !string.IsNullOrWhiteSpace(GetStr(j3, "url")))
                return j3;
        }
        return null;
    }

    private static string BuildResolvePath(
        string provider, string titleParam, string displayTitle, string originalTitleParam,
        string tmdbId, string imdbId, string mediaType, string year,
        int season, int episode, bool refresh)
    {
        var sb = new StringBuilder("/api/rave/resolve-catalog?");
        sb.Append("provider=").Append(Uri.EscapeDataString(provider));
        sb.Append("&title=").Append(Uri.EscapeDataString(titleParam));
        sb.Append("&displayTitle=").Append(Uri.EscapeDataString(displayTitle));
        if (!string.IsNullOrWhiteSpace(originalTitleParam)) sb.Append("&originalTitle=").Append(Uri.EscapeDataString(originalTitleParam));
        if (!string.IsNullOrWhiteSpace(tmdbId)) sb.Append("&tmdbId=").Append(Uri.EscapeDataString(tmdbId));
        if (!string.IsNullOrWhiteSpace(imdbId)) sb.Append("&imdbId=").Append(Uri.EscapeDataString(imdbId));
        sb.Append("&mediaType=").Append(Uri.EscapeDataString(mediaType));
        if (!string.IsNullOrWhiteSpace(year)) sb.Append("&year=").Append(Uri.EscapeDataString(year));
        if (mediaType == "tv")
        {
            sb.Append("&season=").Append(Math.Max(1, season));
            sb.Append("&episode=").Append(Math.Max(1, episode));
        }
        sb.Append("&aud=tr&authSatisfied=1");
        if (refresh) sb.Append("&refresh=1");
        return sb.ToString();
    }

    private static async Task<JsonElement?> SearchBestCatalogMatchAsync(
        string queryTitle, string mediaTypeHint, string yearHint,
        Func<string, Task<JsonElement?>> wlGetJsonAsync)
    {
        var ss = await wlGetJsonAsync("/api/rave/supersearch?q=" + Uri.EscapeDataString(queryTitle));
        if (ss is not JsonElement root || root.ValueKind != JsonValueKind.Object) return null;

        var candidates = new List<JsonElement>();
        CollectArray(root, "tmdb", candidates);
        CollectArray(root, "justwatch", candidates);
        if (candidates.Count == 0) return null;

        string qNorm = NormalizeForMatch(queryTitle);
        JsonElement? best = null;
        double bestScore = -1e9;

        foreach (var c in candidates)
        {
            string cTitle = NormalizeForMatch(GetStr(c, "title"));
            string cOrig = NormalizeForMatch(GetStr(c, "originalTitle"));
            string cType = NormalizeMediaType(GetStr(c, "mediaType"));
            string cYear = GetStr(c, "year");
            int votes = GetInt(c, "voteCount", 0);

            double score = 0;
            if (qNorm == cTitle || qNorm == cOrig)
                score += 100.0;
            else if ((!string.IsNullOrEmpty(cTitle) && (cTitle.StartsWith(qNorm, StringComparison.Ordinal) || qNorm.StartsWith(cTitle, StringComparison.Ordinal)))
                  || (!string.IsNullOrEmpty(cOrig) && (cOrig.StartsWith(qNorm, StringComparison.Ordinal) || qNorm.StartsWith(cOrig, StringComparison.Ordinal))))
                score += 65.0;
            else if ((!string.IsNullOrEmpty(cTitle) && (cTitle.Contains(qNorm, StringComparison.Ordinal) || qNorm.Contains(cTitle, StringComparison.Ordinal)))
                  || (!string.IsNullOrEmpty(cOrig) && (cOrig.Contains(qNorm, StringComparison.Ordinal) || qNorm.Contains(cOrig, StringComparison.Ordinal))))
                score += 45.0;

            if (!string.IsNullOrEmpty(mediaTypeHint) && !string.IsNullOrEmpty(cType))
                score += mediaTypeHint == cType ? 35.0 : -20.0;

            if (!string.IsNullOrEmpty(yearHint) && !string.IsNullOrEmpty(cYear)
                && int.TryParse(yearHint[..Math.Min(4, yearHint.Length)], out var y1)
                && int.TryParse(cYear[..Math.Min(4, cYear.Length)], out var y2)
                && Math.Abs(y1 - y2) <= 1)
                score += 20.0;

            score += Math.Min(10.0, votes / 5000.0);

            if (score > bestScore)
            {
                bestScore = score;
                best = c.Clone();
            }
        }
        return best;
    }

    public static CatalogResolution ParseResolutionJson(
        JsonElement json,
        string fallbackProvider,
        string originalWatchUrl,
        string fallbackTitle,
        string fallbackOrigTitle,
        string fallbackPoster)
    {
        var res = new CatalogResolution
        {
            Provider = !string.IsNullOrWhiteSpace(GetStr(json, "provider")) ? GetStr(json, "provider") : fallbackProvider,
            OriginalWatchUrl = SafeStr(originalWatchUrl),
            TmdbId = ExtractNumericTmdbId(GetStr(json, "tmdbId", GetStr(json, "id"))),
            ImdbId = GetStr(json, "imdbId"),
            OrigLang = GetStr(json, "origLang"),
            MediaType = string.Equals(GetStr(json, "mediaType"), "tv", StringComparison.OrdinalIgnoreCase) ? "tv" : "movie",
            Season = Math.Max(1, GetInt(json, "season", 1)),
            Episode = Math.Max(1, GetInt(json, "episode", 1)),
            Year = GetStr(json, "year"),
            OriginalTitle = !string.IsNullOrWhiteSpace(GetStr(json, "originalTitle")) ? GetStr(json, "originalTitle") : SafeStr(fallbackOrigTitle),
            SeriesTitle = !string.IsNullOrWhiteSpace(GetStr(json, "seriesTitle")) ? GetStr(json, "seriesTitle") : SafeStr(fallbackTitle)
        };

        string rawTitle = !string.IsNullOrWhiteSpace(GetStr(json, "title")) ? GetStr(json, "title") : SafeStr(fallbackTitle);
        if (res.MediaType == "tv" && !rawTitle.Contains("S" + res.Season, StringComparison.Ordinal) && !rawTitle.Contains("Sezon", StringComparison.Ordinal))
            res.Title = $"{rawTitle} · S{res.Season}:B{res.Episode}";
        else
            res.Title = rawTitle;

        string p = NormalizeWatchlivoUrl(GetStr(json, "backdrop", GetStr(json, "poster", GetStr(json, "thumbnail"))));
        res.Poster = !string.IsNullOrEmpty(p) ? p : NormalizeWatchlivoUrl(fallbackPoster);

        res.PrimaryUrl = NormalizeWatchlivoUrl(GetStr(json, "url"));
        res.StreamType = DetectStreamType(GetStr(json, "streamType"), res.PrimaryUrl);

        if (json.TryGetProperty("drm", out var drmEl) && drmEl.ValueKind == JsonValueKind.Object)
        {
            try
            {
                var drmCfg = new CatalogDrmConfig();
                if (drmEl.TryGetProperty("systems", out var sysArr) && sysArr.ValueKind == JsonValueKind.Array)
                {
                    foreach (var s in sysArr.EnumerateArray())
                    {
                        if (s.ValueKind != JsonValueKind.Object) continue;
                        var ks = GetStr(s, "keySystem");
                        var lu = NormalizeWatchlivoUrl(GetStr(s, "licenseUrl"));
                        if (string.IsNullOrWhiteSpace(ks)) continue;
                        var sysCfg = new DrmSystemConfig { KeySystem = ks, LicenseUrl = lu };
                        var cu = NormalizeWatchlivoUrl(GetStr(s, "certificateUrl"));
                        if (!string.IsNullOrEmpty(cu)) sysCfg.CertificateUrl = cu;
                        if (s.TryGetProperty("headers", out var hdrEl) && hdrEl.ValueKind == JsonValueKind.Object)
                        {
                            var hdrs = new Dictionary<string, string>(StringComparer.Ordinal);
                            foreach (var hp in hdrEl.EnumerateObject())
                            {
                                if (hp.Value.ValueKind == JsonValueKind.String) hdrs[hp.Name] = hp.Value.GetString() ?? "";
                            }
                            if (hdrs.Count > 0) sysCfg.Headers = hdrs;
                        }
                        drmCfg.Systems.Add(sysCfg);
                    }
                }
                if (drmEl.TryGetProperty("clearKeys", out var ckArr) && ckArr.ValueKind == JsonValueKind.Array)
                {
                    var keys = new List<Dictionary<string, string>>();
                    foreach (var k in ckArr.EnumerateArray())
                    {
                        if (k.ValueKind != JsonValueKind.Object) continue;
                        var entry = new Dictionary<string, string>(StringComparer.Ordinal);
                        foreach (var kp in k.EnumerateObject())
                        {
                            if (kp.Value.ValueKind == JsonValueKind.String) entry[kp.Name] = kp.Value.GetString() ?? "";
                        }
                        if (entry.Count > 0) keys.Add(entry);
                    }
                    if (keys.Count > 0) drmCfg.ClearKeys = keys;
                }
                if (drmCfg.Systems.Count > 0 || (drmCfg.ClearKeys?.Count ?? 0) > 0) res.Drm = drmCfg;
            }
            catch { }
        }

        if (json.TryGetProperty("servers", out var srvArr) && srvArr.ValueKind == JsonValueKind.Array)
        {
            int idx = 0;
            foreach (var s in srvArr.EnumerateArray())
            {
                idx++;
                if (s.ValueKind != JsonValueKind.Object) continue;
                var su = NormalizeWatchlivoUrl(GetStr(s, "url"));
                if (string.IsNullOrEmpty(su)) continue;
                var rawSt = GetStr(s, "streamType").ToLowerInvariant();
                if (rawSt == "youtube") continue;
                var srvLangs = new List<string>();
                if (s.TryGetProperty("audioLangs", out var alArr) && alArr.ValueKind == JsonValueKind.Array)
                {
                    foreach (var al in alArr.EnumerateArray())
                    {
                        if (al.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(al.GetString()))
                            srvLangs.Add(al.GetString()!.Trim().ToLowerInvariant());
                    }
                }
                res.Servers.Add(new StreamServer
                {
                    Id = GetStr(s, "id", $"srv-{idx}"),
                    Label = $"Kaynak {res.Servers.Count + 1}",
                    SourceLabel = GetStr(s, "label"),
                    Url = su,
                    StreamType = DetectStreamType(rawSt, su),
                    AudioLangs = srvLangs
                });
            }
        }

        if (res.Servers.Count == 0 && !string.IsNullOrEmpty(res.PrimaryUrl))
        {
            res.Servers.Add(new StreamServer
            {
                Id = "srv-primary",
                Label = "Varsayılan Kaynak",
                Url = res.PrimaryUrl,
                StreamType = res.StreamType
            });
        }
        else if (res.Servers.Count > 1)
        {
            RankServersPreferHdAndTurkish(res.Servers);
            res.PrimaryUrl = res.Servers[0].Url;
            res.StreamType = res.Servers[0].StreamType;
        }

        if (json.TryGetProperty("audioTracks", out var audArr) && audArr.ValueKind == JsonValueKind.Array)
        {
            var audCounters = new Dictionary<string, int>(StringComparer.Ordinal);
            int idx = 0;
            foreach (var a in audArr.EnumerateArray())
            {
                idx++;
                if (a.ValueKind != JsonValueKind.Object) continue;
                var au = NormalizeWatchlivoUrl(GetStr(a, "url"));
                if (string.IsNullOrEmpty(au)) continue;
                var lang = SafeStr(GetStr(a, "audioLang", GetStr(a, "lang"))).ToLowerInvariant();
                res.AudioTracks.Add(new AudioOption
                {
                    Id = GetStr(a, "id", $"aud-{idx}"),
                    Lang = lang,
                    Label = SanitizeAudioLabel(GetStr(a, "label"), lang, audCounters),
                    Url = au
                });
            }
        }

        if (json.TryGetProperty("subtitleTracks", out var subArr) && subArr.ValueKind == JsonValueKind.Array)
        {
            var subCounters = new Dictionary<string, int>(StringComparer.Ordinal);
            int idx = 0;
            foreach (var sub in subArr.EnumerateArray())
            {
                idx++;
                if (sub.ValueKind != JsonValueKind.Object) continue;
                var subUrl = NormalizeWatchlivoUrl(GetStr(sub, "url"));
                if (string.IsNullOrEmpty(subUrl)) continue;
                var lang = SafeStr(GetStr(sub, "lang", "tr")).ToLowerInvariant();
                if (string.IsNullOrEmpty(lang)) lang = "tr";
                res.SubtitleTracks.Add(new SubtitleOption
                {
                    Id = GetStr(sub, "id", $"sub-{idx}"),
                    Lang = lang,
                    Label = SanitizeSubtitleLabel(GetStr(sub, "label"), lang, subCounters),
                    Url = subUrl,
                    Source = SafeStr(GetStr(sub, "source")),
                    Synced = sub.TryGetProperty("synced", out var syEl) && syEl.ValueKind == JsonValueKind.True
                });
            }
        }

        return res;
    }

    private static string SanitizeSubtitleLabel(string rawLabel, string lang, Dictionary<string, int> counters)
    {
        var code = SafeStr(lang).ToLowerInvariant();
        int dash = code.IndexOf('-'); if (dash >= 0) code = code[..dash];
        int under = code.IndexOf('_'); if (under >= 0) code = code[..under];

        string baseName = code switch
        {
            "tr" => "Türkçe",
            "en" => "İngilizce",
            "de" => "Almanca",
            "fr" => "Fransızca",
            "es" => "İspanyolca",
            "it" => "İtalyanca",
            "pt" => "Portekizce",
            "ru" => "Rusça",
            "ja" => "Japonca",
            "ko" => "Korece",
            "ar" => "Arapça",
            "zh" => "Çince",
            "nl" => "Felemenkçe",
            "pl" => "Lehçe",
            _ => CleanTrackRawLabel(rawLabel, !string.IsNullOrEmpty(code) ? code.ToUpperInvariant() : "Altyazı")
        };

        counters.TryGetValue(baseName, out var prev);
        int next = prev + 1;
        counters[baseName] = next;
        return next == 1 ? baseName : $"{baseName} ({next})";
    }

    private static string SanitizeAudioLabel(string rawLabel, string lang, Dictionary<string, int> counters)
    {
        var code = SafeStr(lang).ToLowerInvariant();
        int dash = code.IndexOf('-'); if (dash >= 0) code = code[..dash];
        int under = code.IndexOf('_'); if (under >= 0) code = code[..under];

        string baseName = code switch
        {
            "tr" => "Türkçe",
            "en" => "İngilizce",
            "orig" => "Orijinal",
            "ja" => "Japonca",
            "ko" => "Korece",
            "de" => "Almanca",
            "fr" => "Fransızca",
            "es" => "İspanyolca",
            "it" => "İtalyanca",
            "pt" => "Portekizce",
            "ru" => "Rusça",
            "ar" => "Arapça",
            _ => CleanAudioRawLabel(rawLabel)
        };

        counters.TryGetValue(baseName, out var prev);
        int next = prev + 1;
        counters[baseName] = next;
        return next == 1 ? baseName : $"{baseName} ({next})";
    }

    private static string CleanTrackRawLabel(string rawLabel, string fallback)
    {
        var cleaned = Regex.Replace(SafeStr(rawLabel), @"\([^)]*\)", "");
        cleaned = Regex.Replace(cleaned, @"[\uD83C-\uDBFF\uDC00-\uDFFF]+", "").Trim();
        return !string.IsNullOrEmpty(cleaned) ? cleaned : fallback;
    }

    private static string CleanAudioRawLabel(string rawLabel)
    {
        var cleaned = Regex.Replace(SafeStr(rawLabel), @"\([^)]*\)", "");
        cleaned = Regex.Replace(cleaned, @"[\uD83C-\uDBFF\uDC00-\uDFFF]+", "");
        cleaned = Regex.Replace(cleaned, @"\b(?:sinemacc|diziyou|vidzee|dizilife|hdfilm|fullhd|1080p|720p|hls|stüdyo|dublaj)\b", "", RegexOptions.IgnoreCase);
        cleaned = Regex.Replace(cleaned, @"[·•|]+", " ").Trim();
        return !string.IsNullOrEmpty(cleaned) ? cleaned : "Orijinal";
    }

    private sealed class NfMeta
    {
        public string Title = "";
        public string MediaType = "";
        public readonly int Season = 0;
        public readonly int Episode = 0;
        public string Year = "";
        public string Poster = "";
        public bool TriedPublic;
    }

    private static async Task<NfMeta> FetchNetflixMetaAsync(CatalogRequest req, bool forcePublicLookup, HttpClient http)
    {
        var outMeta = new NfMeta();
        if (!forcePublicLookup && !string.IsNullOrWhiteSpace(req.TitleHint) && !IsGenericTitle(CleanPlatformTitle(req.TitleHint)))
            return outMeta;

        outMeta.TriedPublic = true;
        try
        {
            using var msg = new HttpRequestMessage(HttpMethod.Get, $"https://www.netflix.com/title/{req.NetflixMovieId}");
            var ua = !string.IsNullOrWhiteSpace(req.DesktopUa)
                ? req.DesktopUa
                : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
            msg.Headers.TryAddWithoutValidation("User-Agent", ua);
            msg.Headers.TryAddWithoutValidation("Accept-Language", "tr-TR,tr;q=0.9,en-US;q=0.8");
            using var resp = await http.SendAsync(msg);
            if (!resp.IsSuccessStatusCode) return outMeta;

            var html = await resp.Content.ReadAsStringAsync();
            var ldM = Regex.Match(html, @"<script[^>]+type=[""']application/ld\+json[""'][^>]*>([\s\S]*?)</script>", RegexOptions.IgnoreCase);
            if (ldM.Success)
            {
                try
                {
                    using var ldDoc = JsonDocument.Parse(ldM.Groups[1].Value.Trim());
                    var ld = ldDoc.RootElement;
                    var ldName = GetStr(ld, "name");
                    if (!string.IsNullOrWhiteSpace(ldName) && !IsGenericTitle(ldName)) outMeta.Title = WebUtility.HtmlDecode(ldName).Trim();
                    var ldType = GetStr(ld, "@type");
                    if (string.Equals(ldType, "TVSeries", StringComparison.OrdinalIgnoreCase)) outMeta.MediaType = "tv";
                    else if (string.Equals(ldType, "Movie", StringComparison.OrdinalIgnoreCase)) outMeta.MediaType = "movie";
                    if (string.IsNullOrEmpty(outMeta.Poster)) outMeta.Poster = GetStr(ld, "image");
                }
                catch { }
            }
            if (string.IsNullOrEmpty(outMeta.Title))
            {
                var ogM = Regex.Match(html, @"<meta[^>]+property=[""']og:title[""'][^>]+content=[""']([^""']+)[""']", RegexOptions.IgnoreCase);
                if (ogM.Success) outMeta.Title = CleanPlatformTitle(WebUtility.HtmlDecode(ogM.Groups[1].Value));
            }
            if (string.IsNullOrEmpty(outMeta.Title))
            {
                var tM = Regex.Match(html, @"<title[^>]*>([^<]+)</title>", RegexOptions.IgnoreCase);
                if (tM.Success) outMeta.Title = CleanPlatformTitle(WebUtility.HtmlDecode(tM.Groups[1].Value));
            }
        }
        catch { }
        return outMeta;
    }

    public static (string CleanTitle, int Season, int Episode) ExtractEpisodeFromTitle(string raw, int sHint, int eHint)
    {
        string clean = SafeStr(raw);
        int season = sHint;
        int episode = eHint;

        var m1 = Regex.Match(clean, @"(?:^|\s|[·|\-])S(\d{1,2})\s*[:.\-xX]?\s*[EB](\d{1,4})(?:\b|$)", RegexOptions.IgnoreCase);
        if (m1.Success)
        {
            if (season <= 0 && int.TryParse(m1.Groups[1].Value, out var s1)) season = s1;
            if (episode <= 0 && int.TryParse(m1.Groups[2].Value, out var e1)) episode = e1;
            clean = clean[..m1.Index].Trim();
            return (clean, season, episode);
        }

        var m2 = Regex.Match(clean, @"(\d{1,2})\.\s*Sezon\s*(\d{1,4})\.\s*B[öo]l[üu]m", RegexOptions.IgnoreCase);
        if (m2.Success)
        {
            if (season <= 0 && int.TryParse(m2.Groups[1].Value, out var s2)) season = s2;
            if (episode <= 0 && int.TryParse(m2.Groups[2].Value, out var e2)) episode = e2;
            clean = clean[..m2.Index].Trim();
            return (clean, season, episode);
        }

        var m3 = Regex.Match(clean, @"Season\s*(\d{1,2})\s*(?:,|:|-|·)?\s*Episode\s*(\d{1,4})", RegexOptions.IgnoreCase);
        if (m3.Success)
        {
            if (season <= 0 && int.TryParse(m3.Groups[1].Value, out var s3)) season = s3;
            if (episode <= 0 && int.TryParse(m3.Groups[2].Value, out var e3)) episode = e3;
            clean = clean[..m3.Index].Trim();
        }
        return (clean, season, episode);
    }

    public static string CleanPlatformTitle(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var t = raw.Trim();
        t = Regex.Replace(t, @"\s+izlemenizi bekliyor\s*\|\s*Netflix.*$", "", RegexOptions.IgnoreCase);
        t = Regex.Replace(t, @"^Watch\s+", "", RegexOptions.IgnoreCase);
        t = Regex.Replace(t, @"\s+Online\s*\|\s*Netflix.*$", "", RegexOptions.IgnoreCase);
        t = Regex.Replace(t, @"\s*[-|–—]\s*(Netflix(?:\s+Resmi\s+Sites[iı])?|Disney\+|Prime\s+Video|Amazon\.com|Max|HBO\s*Max|Crunchyroll).*$", "", RegexOptions.IgnoreCase);
        t = Regex.Replace(t, @"^\s*\[[^\]]+\]\s*", "");
        t = Regex.Replace(t, @"\s*[·|\-]\s*$", "");
        return t.Trim();
    }

    private static bool IsGenericTitle(string? t)
    {
        var s = SafeStr(t).ToLowerInvariant();
        return string.IsNullOrEmpty(s) || s is "netflix" or "disney+" or "disney" or "prime video" or "max" or "hbo" or "crunchyroll"
            or "home" or "ana sayfa" or "browse" or "watchlivo" or "watchlivo odası"
            || s.StartsWith("netflix #", StringComparison.Ordinal);
    }

    private static string NormalizeMediaType(string? raw)
    {
        var s = SafeStr(raw).ToLowerInvariant();
        if (s is "tv" or "show" or "series" or "tvseries" or "anime") return "tv";
        if (s is "movie" or "film" or "movies") return "movie";
        return "";
    }

    private static string NormalizeForMatch(string? s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var x = s.Replace('İ', 'i').Replace('I', 'i').Replace('ı', 'i')
            .Replace('Ş', 's').Replace('ş', 's')
            .Replace('Ğ', 'g').Replace('ğ', 'g')
            .Replace('Ü', 'u').Replace('ü', 'u')
            .Replace('Ö', 'o').Replace('ö', 'o')
            .Replace('Ç', 'c').Replace('ç', 'c')
            .ToLowerInvariant();
        return Regex.Replace(x, @"[^a-z0-9]+", " ").Trim();
    }

    private static string ExtractNumericTmdbId(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var m = Regex.Match(raw.Trim(), @"(?:tmdb-(?:tv|movie)-)?(\d+)$", RegexOptions.IgnoreCase);
        return m.Success ? m.Groups[1].Value : "";
    }

    private static void CollectArray(JsonElement root, string prop, List<JsonElement> outList)
    {
        if (!root.TryGetProperty(prop, out var arr) || arr.ValueKind != JsonValueKind.Array) return;
        foreach (var item in arr.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.Object) outList.Add(item);
        }
    }

    private static bool ContainsAsciiLetters(string? s)
    {
        if (string.IsNullOrEmpty(s)) return false;
        foreach (char ch in s)
        {
            if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) return true;
        }
        return false;
    }

    public static string DetectStreamType(string? explicitType, string? url)
    {
        var et = SafeStr(explicitType).ToLowerInvariant();
        var u = SafeStr(url).ToLowerInvariant();
        if (et == "mp4"
            || u.Contains("/api/rave/stream-proxy", StringComparison.Ordinal)
            || u.Contains("/api/rave/stream_chunk", StringComparison.Ordinal)
            || u.Contains(".mp4", StringComparison.Ordinal)
            || u.Contains(".webm", StringComparison.Ordinal)
            || u.Contains(".mkv", StringComparison.Ordinal))
            return "mp4";
        return "hls";
    }

    private static string GetStr(JsonElement obj, string prop, string fallback = "")
    {
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(prop, out var el)) return fallback;
        return el.ValueKind switch
        {
            JsonValueKind.String => el.GetString() ?? fallback,
            JsonValueKind.Number => el.GetRawText(),
            _ => fallback
        };
    }

    private static int GetInt(JsonElement obj, string prop, int fallback = 0)
    {
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(prop, out var el)) return fallback;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out var iv)) return iv;
        if (el.ValueKind == JsonValueKind.String && int.TryParse(el.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var sv)) return sv;
        return fallback;
    }

    public static string ExtractQueryParam(string? url, string key)
    {
        if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(key)) return "";
        try
        {
            var raw = NormalizeWatchlivoUrl(url);
            if (!Uri.TryCreate(raw, UriKind.Absolute, out var u)) return "";
            var q = u.Query.TrimStart('?');
            foreach (var part in q.Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                int eq = part.IndexOf('=');
                var k = eq >= 0 ? Uri.UnescapeDataString(part[..eq]) : Uri.UnescapeDataString(part);
                if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
                    return eq >= 0 ? Uri.UnescapeDataString(part[(eq + 1)..]).Trim() : "";
            }
        }
        catch { }
        return "";
    }

    public static async Task<bool> EnrichTracksAsync(CatalogResolution res, Func<string, Task<JsonElement?>> wlGetJsonAsync)
    {
        if (res == null || wlGetJsonAsync == null) return false;
        bool changed = false;

        if (string.IsNullOrWhiteSpace(res.TmdbId))
        {
            var tidFromUrl = ExtractQueryParam(res.PrimaryUrl, "tmdbId");
            if (string.IsNullOrWhiteSpace(tidFromUrl)) tidFromUrl = ExtractQueryParam(res.OriginalWatchUrl, "tmdbId");
            if (!string.IsNullOrWhiteSpace(tidFromUrl))
                res.TmdbId = ExtractNumericTmdbId(tidFromUrl);
        }
        if (string.IsNullOrWhiteSpace(res.MediaType) || res.MediaType == "movie")
        {
            var mtFromUrl = NormalizeMediaType(ExtractQueryParam(res.PrimaryUrl, "mtype"));
            if (!string.IsNullOrWhiteSpace(mtFromUrl)) res.MediaType = mtFromUrl;
        }
        int s = res.MediaType == "tv" ? Math.Max(1, res.Season) : 0;
        int e = res.MediaType == "tv" ? Math.Max(1, res.Episode) : 0;

        bool hasTrSub = res.SubtitleTracks.Any(sub => SafeStr(sub.Lang).StartsWith("tr", StringComparison.OrdinalIgnoreCase));
        bool needAudioOrServers = (res.AudioTracks.Count < 2 || res.Servers.Count < 2 || res.SubtitleTracks.Count == 0)
            && (!string.IsNullOrWhiteSpace(res.TmdbId) || !string.IsNullOrWhiteSpace(res.Title));
        bool needSubs = !hasTrSub
            && (!string.IsNullOrWhiteSpace(res.TmdbId) || !string.IsNullOrWhiteSpace(res.ImdbId) || !string.IsNullOrWhiteSpace(res.Title));

        Task<JsonElement?> resolveTask = Task.FromResult<JsonElement?>(null);
        Task<JsonElement?> subsTask = Task.FromResult<JsonElement?>(null);

        var enrichTitle = !string.IsNullOrWhiteSpace(res.SeriesTitle) ? res.SeriesTitle : res.Title;
        if (needAudioOrServers)
        {
            var rp = new List<string>();
            if (!string.IsNullOrWhiteSpace(res.TmdbId)) rp.Add("tmdbId=" + Uri.EscapeDataString(res.TmdbId));
            if (!string.IsNullOrWhiteSpace(res.ImdbId)) rp.Add("imdbId=" + Uri.EscapeDataString(res.ImdbId));
            if (!string.IsNullOrWhiteSpace(res.MediaType)) rp.Add("type=" + Uri.EscapeDataString(res.MediaType));
            if (!string.IsNullOrWhiteSpace(enrichTitle)) rp.Add("title=" + Uri.EscapeDataString(enrichTitle));
            if (!string.IsNullOrWhiteSpace(res.OriginalTitle)) rp.Add("originalTitle=" + Uri.EscapeDataString(res.OriginalTitle));
            if (!string.IsNullOrWhiteSpace(res.Year)) rp.Add("year=" + Uri.EscapeDataString(res.Year));
            if (res.MediaType == "tv")
            {
                rp.Add("season=" + s.ToString(CultureInfo.InvariantCulture));
                rp.Add("episode=" + e.ToString(CultureInfo.InvariantCulture));
            }
            rp.Add("authSatisfied=1");
            resolveTask = wlGetJsonAsync("/api/rave/resolve-catalog?" + string.Join("&", rp));
        }

        if (needSubs)
        {
            var sp = new List<string>();
            if (!string.IsNullOrWhiteSpace(res.TmdbId)) sp.Add("tmdbId=" + Uri.EscapeDataString(res.TmdbId));
            if (!string.IsNullOrWhiteSpace(res.ImdbId)) sp.Add("imdbId=" + Uri.EscapeDataString(res.ImdbId));
            if (!string.IsNullOrWhiteSpace(res.MediaType))
            {
                sp.Add("type=" + Uri.EscapeDataString(res.MediaType));
                sp.Add("mediaType=" + Uri.EscapeDataString(res.MediaType));
            }
            if (!string.IsNullOrWhiteSpace(enrichTitle)) sp.Add("title=" + Uri.EscapeDataString(enrichTitle));
            if (!string.IsNullOrWhiteSpace(res.OriginalTitle)) sp.Add("originalTitle=" + Uri.EscapeDataString(res.OriginalTitle));
            if (!string.IsNullOrWhiteSpace(res.Year)) sp.Add("year=" + Uri.EscapeDataString(res.Year));
            if (res.MediaType == "tv")
            {
                sp.Add("season=" + s.ToString(CultureInfo.InvariantCulture));
                sp.Add("episode=" + e.ToString(CultureInfo.InvariantCulture));
            }
            subsTask = wlGetJsonAsync("/api/rave/subtitles?" + string.Join("&", sp));
        }

        await Task.WhenAll(resolveTask, subsTask);

        void MergeFromJson(JsonElement? jOpt)
        {
            if (jOpt is not JsonElement j || j.ValueKind != JsonValueKind.Object) return;

            if (j.TryGetProperty("servers", out var srvArr) && srvArr.ValueKind == JsonValueKind.Array)
            {
                var seenSrvUrls = new HashSet<string>(res.Servers.Select(x => NormalizeWatchlivoUrl(x.Url)), StringComparer.OrdinalIgnoreCase);
                foreach (var sv in srvArr.EnumerateArray())
                {
                    if (sv.ValueKind != JsonValueKind.Object) continue;
                    var u = NormalizeWatchlivoUrl(GetStr(sv, "url"));
                    if (string.IsNullOrEmpty(u) || !seenSrvUrls.Add(u)) continue;
                    res.Servers.Add(new StreamServer
                    {
                        Id = GetStr(sv, "id", $"srv-{res.Servers.Count + 1}"),
                        Label = CleanAudioRawLabel(GetStr(sv, "label", $"Sunucu {res.Servers.Count + 1}")),
                        Url = u,
                        StreamType = DetectStreamType(GetStr(sv, "streamType"), u),
                    });
                    changed = true;
                }
            }

            if (j.TryGetProperty("audioTracks", out var audArr) && audArr.ValueKind == JsonValueKind.Array)
            {
                var seenAudUrls = new HashSet<string>(res.AudioTracks.Select(x => NormalizeWatchlivoUrl(x.Url)), StringComparer.OrdinalIgnoreCase);
                var counters = new Dictionary<string, int>(StringComparer.Ordinal);
                foreach (var ex in res.AudioTracks)
                {
                    var key = Regex.Replace(SafeStr(ex.Label), @"\s*\(\d+\)$", "");
                    counters[key] = counters.GetValueOrDefault(key, 0) + 1;
                }
                foreach (var a in audArr.EnumerateArray())
                {
                    if (a.ValueKind != JsonValueKind.Object) continue;
                    var u = NormalizeWatchlivoUrl(GetStr(a, "url"));
                    if (string.IsNullOrEmpty(u) || !seenAudUrls.Add(u)) continue;
                    var lang = SafeStr(GetStr(a, "audioLang", GetStr(a, "lang"))).ToLowerInvariant();
                    res.AudioTracks.Add(new AudioOption
                    {
                        Id = GetStr(a, "id", $"aud-{res.AudioTracks.Count + 1}"),
                        Lang = lang,
                        Label = SanitizeAudioLabel(GetStr(a, "label"), lang, counters),
                        Url = u,
                    });
                    changed = true;
                }
            }

            foreach (var propName in new[] { "subtitleTracks", "subtitles" })
            {
                if (!j.TryGetProperty(propName, out var subArr) || subArr.ValueKind != JsonValueKind.Array) continue;
                var seenSubUrls = new HashSet<string>(res.SubtitleTracks.Select(x => NormalizeWatchlivoUrl(x.Url)), StringComparer.OrdinalIgnoreCase);
                var subCounters = new Dictionary<string, int>(StringComparer.Ordinal);
                foreach (var ex in res.SubtitleTracks)
                {
                    var key = Regex.Replace(SafeStr(ex.Label), @"\s*\(\d+\)$", "");
                    subCounters[key] = subCounters.GetValueOrDefault(key, 0) + 1;
                }
                foreach (var sub in subArr.EnumerateArray())
                {
                    if (sub.ValueKind != JsonValueKind.Object) continue;
                    var u = NormalizeWatchlivoUrl(GetStr(sub, "url"));
                    if (string.IsNullOrEmpty(u) || !seenSubUrls.Add(u)) continue;
                    var lang = SafeStr(GetStr(sub, "lang", "tr")).ToLowerInvariant();
                    if (string.IsNullOrEmpty(lang)) lang = "tr";
                    res.SubtitleTracks.Add(new SubtitleOption
                    {
                        Id = GetStr(sub, "id", $"sub-{res.SubtitleTracks.Count + 1}"),
                        Lang = lang,
                        Label = SanitizeSubtitleLabel(GetStr(sub, "label"), lang, subCounters),
                        Url = u,
                        Source = SafeStr(GetStr(sub, "source")),
                        Synced = sub.TryGetProperty("synced", out var syEl2) && syEl2.ValueKind == JsonValueKind.True
                    });
                    changed = true;
                }
            }
        }

        MergeFromJson(await resolveTask);
        MergeFromJson(await subsTask);

        if (res.Servers.Count > 1)
        {
            RankServersPreferHdAndTurkish(res.Servers);
        }

        if (res.SubtitleTracks.Count > 1)
        {
            static int SubRank(SubtitleOption sOpt)
            {
                var l = SafeStr(sOpt.Lang).ToLowerInvariant();
                if (l.StartsWith("tr")) return 0;
                if (l.StartsWith("en")) return 1;
                return 2;
            }
            res.SubtitleTracks = res.SubtitleTracks
                .OrderBy(SubRank)
                .ThenBy(sOpt => sOpt.Synced ? 0 : 1)
                .ThenBy(sOpt => string.Equals(sOpt.Source, "auto-translate", StringComparison.OrdinalIgnoreCase) ? 1 : 0)
                .ThenBy(sOpt => sOpt.Label, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        return changed;
    }

    private static void RankServersPreferHdAndTurkish(List<StreamServer> servers)
    {
        if (servers == null || servers.Count <= 1) return;
        static int Score(StreamServer s)
        {
            var txt = $"{s.SourceLabel} {s.Label}".ToLowerInvariant();
            bool hasTr = s.AudioLangs.Any(l => l.StartsWith("tr", StringComparison.OrdinalIgnoreCase))
                || (!s.AudioLangs.Any() && (txt.Contains("türkçe") || txt.Contains("dublaj") || txt.Contains("dizilife") || txt.Contains("diziyou")));
            int q = 1;
            if (txt.Contains("2160p") || txt.Contains("4k")) q = 4;
            else if (txt.Contains("1080p") || txt.Contains("full hd") || txt.Contains("fhd") || txt.Contains("dizilife")) q = 3;
            else if (txt.Contains("720p") || txt.Contains("hd")) q = 2;
            return (hasTr ? 10 : 0) + q;
        }
        var ranked = servers.OrderByDescending(Score).ToList();
        servers.Clear();
        servers.AddRange(ranked);
    }

    private static string SafeStr(string? s) => string.IsNullOrWhiteSpace(s) ? "" : s.Trim();
}
