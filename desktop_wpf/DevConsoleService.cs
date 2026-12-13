using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace WatchlivoDesktop;

public sealed class DevLogEntry
{
    public long Id { get; init; }
    public DateTime Timestamp { get; init; } = DateTime.Now;
    public string Level { get; init; } = "BİLGİ"; // HATA | UYARI | EKSİK | İYİLEŞTİRME | BİLGİ
    public string Category { get; init; } = "Sistem";
    public string Title { get; init; } = "";
    public string Details { get; init; } = "";
    public string PreventiveHint { get; init; } = "";
    public string ContextJson { get; init; } = "";

    public string TimeText => Timestamp.ToString("HH:mm:ss");
    public string SummaryLine => $"[{TimeText}] [{Level}] {Category}: {Title}";
}

public sealed class AiDiagnosticReport
{
    public string ProviderUsed { get; init; } = "Offline";
    public DateTime Timestamp { get; init; } = DateTime.Now;
    public string RiskLevel { get; init; } = "DÜŞÜK";
    public string MarkdownSummary { get; init; } = "";
}

public sealed class DevConsoleService
{
    public static DevConsoleService Instance { get; } = new();

    private readonly object _lock = new();
    private readonly List<DevLogEntry> _entries = new();
    private readonly Queue<DateTime> _recentHlsStalls = new();
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(22) };
    private readonly SemaphoreSlim _aiGate = new(1, 1);

    private long _nextId = 1;
    private DateTime _lastAutoAnalyzeAt = DateTime.MinValue;
    private CancellationTokenSource? _autoDebounceCts;

    public string ActiveMediaSummary { get; set; } = "Henüz medya açılmadı";
    public string ActiveRoomSummary { get; set; } = "Oda yok";
    public bool AutoWatchEnabled { get; set; } = true;
    public AiDiagnosticReport? LastReport { get; private set; }

    public event Action<DevLogEntry>? OnEntryAdded;
    public event Action<AiDiagnosticReport>? OnAiReportReady;
    public event Action? OnCleared;

    private DevConsoleService() { }

    public bool IsOwnerDevEnabled()
    {
        if (string.Equals(Environment.GetEnvironmentVariable("WATCHLIVO_DEV"), "1", StringComparison.Ordinal))
            return true;

        if (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("GEMINI_API_KEY")) ||
            !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OPENAI_API_KEY")) ||
            !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("YOLLO_DEEPSEEK_API_KEY")) ||
            !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OLLAMA_API_BASE")))
        {
            return true;
        }

        try
        {
            var flagPath = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Watchlivo",
                "dev_owner.flag");
            if (File.Exists(flagPath)) return true;
        }
        catch { }

        return false;
    }

    public string DetectActiveAiProviderName()
    {
        if (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("GEMINI_API_KEY")))
            return "Gemini Flash";
        if (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OPENAI_API_KEY")))
        {
            var m = Environment.GetEnvironmentVariable("OPENAI_DEFAULT_MODEL");
            return string.IsNullOrWhiteSpace(m) ? "OpenAI (gpt-4o-mini)" : $"OpenAI ({m})";
        }
        if (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("YOLLO_DEEPSEEK_API_KEY")))
            return "DeepSeek Chat";
        if (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OLLAMA_API_BASE")))
            return "Ollama Yerel";
        return "Yerel Akıllı Analiz (Çevrimdışı)";
    }

    public IReadOnlyList<DevLogEntry> GetEntriesSnapshot()
    {
        lock (_lock)
        {
            return _entries.ToList();
        }
    }

    public void Clear()
    {
        lock (_lock)
        {
            _entries.Clear();
            _recentHlsStalls.Clear();
        }
        OnCleared?.Invoke();
    }

    public DevLogEntry Record(string level, string category, string title, string details = "", string contextJson = "")
    {
        var normLevel = string.IsNullOrWhiteSpace(level) ? "BİLGİ" : level.Trim().ToUpperInvariant();
        var normCat = string.IsNullOrWhiteSpace(category) ? "Sistem" : category.Trim();
        var cleanTitle = (title ?? "").Trim();
        var cleanDetails = (details ?? "").Trim();

        var hint = EvaluateProactiveRules(normLevel, normCat, cleanTitle, cleanDetails);
        var entry = new DevLogEntry
        {
            Id = Interlocked.Increment(ref _nextId),
            Timestamp = DateTime.Now,
            Level = normLevel,
            Category = normCat,
            Title = cleanTitle,
            Details = cleanDetails,
            PreventiveHint = hint,
            ContextJson = contextJson ?? "",
        };

        lock (_lock)
        {
            _entries.Add(entry);
            if (_entries.Count > 500)
                _entries.RemoveRange(0, _entries.Count - 500);
        }

        try { OnEntryAdded?.Invoke(entry); } catch { }

        if (AutoWatchEnabled && (normLevel == "HATA" || normLevel == "UYARI" || normLevel == "EKSİK"))
            ScheduleAutoWatchAnalysis();

        return entry;
    }

    private string EvaluateProactiveRules(string level, string category, string title, string details)
    {
        var text = $"{category} {title} {details}";
        var low = text.ToLowerInvariant();

        var msMatch = Regex.Match(text, @"(\d{4,6})\s*ms", RegexOptions.IgnoreCase);
        if (msMatch.Success && int.TryParse(msMatch.Groups[1].Value, out var ms) && ms >= 3000)
            return $"Burada yanıt {ms}ms sürdü: Bölüm/dublaj geçişlerinde kullanıcıda donma hissi ve zaman aşımı riski oluşur; yedek sunucu veya önbellek ısıtma önerilir.";

        if (Regex.IsMatch(low, @"\b(403|404|502|522|524)\b"))
            return "Burada HTTP 403/404/5xx göründü: İlgili CDN/host engellenmiş veya link süresi dolmuş olabilir; otomatik yedek sunucuya geçiş ve edge token yenileme kontrol edilmeli.";

        if (low.Contains("dublaj") && (low.Contains("eksik") || low.Contains("bulunamadı") || low.Contains("ingilizce") || low.Contains("orig")))
            return "Burada Türkçe dublaj eksik veya İngilizceye düştü: Kullanıcı dublaj beklerken İngilizce ses duyabilir; otomatik Türkçe altyazı açılmalı ve SezonlukDizi/Vidmody/ÇizgiMax sırası kontrol edilmeli.";

        if (low.Contains("altyazı") && (low.Contains("eksik") || low.Contains("yok") || low.Contains("bulunamadı")))
            return "Burada Türkçe altyazı eksik: Yabancı dildeki içerikte kullanıcı altyazısız kalabilir; OpenSubtitles / Vidmody / auto-tr çeviri yedeği tetiklenmeli.";

        if (low.Contains("stall") || low.Contains("buffer") || low.Contains("donma") || low.Contains("fatal") || low.Contains("manifest"))
        {
            int count;
            lock (_lock)
            {
                var now = DateTime.UtcNow;
                _recentHlsStalls.Enqueue(now);
                while (_recentHlsStalls.Count > 0 && (now - _recentHlsStalls.Peek()).TotalSeconds > 60)
                    _recentHlsStalls.Dequeue();
                count = _recentHlsStalls.Count;
            }
            if (count >= 2)
                return $"Son 60 saniyede {count} kez oynatıcı takılması/HLS hatası oldu: Burada düşük bitrate (480p) veya proxy_segs=1 moduna geçilmezse yayın tamamen kopabilir.";
            return "Burada HLS yükleme gecikmesi yaşandı: Ağ dalgalanması sürerse bir sonraki sunucuya otomatik geçiş tetiklenmeli.";
        }

        if (low.Contains("sync") || low.Contains("kayma") || low.Contains("drift"))
            return "Burada oda senkron farkı oluştu: İzleyicilerde 2.5sn üstü kayma olursa ses-görüntü kopukluğu yaşanır; yumuşak hız/seek düzeltmesi kontrol edilmeli.";

        if (level == "HATA")
            return "Burada kritik hata oluştu: Tekrarlanırsa kullanıcı oynatma veya oda bağlantısını kaybedebilir; ağ/yetki ve API yanıtını incele.";

        return "";
    }

    private void ScheduleAutoWatchAnalysis()
    {
        try
        {
            CancellationTokenSource cts;
            CancellationTokenSource? prevCts;
            CancellationToken ct;
            lock (_lock)
            {
                prevCts = _autoDebounceCts;
                cts = new CancellationTokenSource();
                _autoDebounceCts = cts;
                ct = cts.Token;
            }
            if (prevCts != null)
            {
                try { prevCts.Cancel(); } catch { }
            }
            _ = Task.Run(async () =>
            {
                try
                {
                    await Task.Delay(6000, ct);
                    if (ct.IsCancellationRequested) return;
                    lock (_lock)
                    {
                        if ((DateTime.UtcNow - _lastAutoAnalyzeAt).TotalSeconds < 8) return;
                        _lastAutoAnalyzeAt = DateTime.UtcNow;
                    }
                    await AnalyzeWithAiAsync(null, isAuto: true, ct);
                }
                catch { }
                finally
                {
                    try { cts.Dispose(); } catch { }
                }
            });
        }
        catch { }
    }

    public async Task<AiDiagnosticReport> AnalyzeWithAiAsync(string? userQuestion = null, bool isAuto = false, CancellationToken ct = default)
    {
        await _aiGate.WaitAsync(ct);
        try
        {
            if (isAuto)
            {
                lock (_lock) { _lastAutoAnalyzeAt = DateTime.UtcNow; }
            }
            var snapshot = GetEntriesSnapshot();
            var recent = snapshot
                .Where(e => e.Level != "BİLGİ" || string.IsNullOrWhiteSpace(userQuestion) == false)
                .TakeLast(28)
                .ToList();
            if (recent.Count == 0)
                recent = snapshot.TakeLast(20).ToList();

            var prompt = BuildTurkishPrompt(recent, userQuestion);
            string? aiText = null;
            string usedProvider = "Yerel Akıllı Analiz (Çevrimdışı)";

            var geminiKey = Environment.GetEnvironmentVariable("GEMINI_API_KEY");
            var openAiKey = Environment.GetEnvironmentVariable("OPENAI_API_KEY");
            var deepSeekKey = Environment.GetEnvironmentVariable("YOLLO_DEEPSEEK_API_KEY");
            var ollamaBase = Environment.GetEnvironmentVariable("OLLAMA_API_BASE");

            if (string.IsNullOrWhiteSpace(aiText) && !string.IsNullOrWhiteSpace(geminiKey))
            {
                aiText = await CallGeminiAsync(geminiKey.Trim(), prompt, ct);
                if (!string.IsNullOrWhiteSpace(aiText)) usedProvider = "Gemini Flash";
            }
            if (string.IsNullOrWhiteSpace(aiText) && !string.IsNullOrWhiteSpace(openAiKey))
            {
                var baseUrl = Environment.GetEnvironmentVariable("OPENAI_API_BASE") ?? "https://api.openai.com/v1";
                var model = Environment.GetEnvironmentVariable("OPENAI_DEFAULT_MODEL") ?? "gpt-4o-mini";
                aiText = await CallOpenAiCompatibleAsync(baseUrl, openAiKey.Trim(), model, prompt, ct);
                if (!string.IsNullOrWhiteSpace(aiText)) usedProvider = $"OpenAI ({model})";
            }
            if (string.IsNullOrWhiteSpace(aiText) && !string.IsNullOrWhiteSpace(deepSeekKey))
            {
                aiText = await CallOpenAiCompatibleAsync("https://api.deepseek.com/v1", deepSeekKey.Trim(), "deepseek-chat", prompt, ct);
                if (!string.IsNullOrWhiteSpace(aiText)) usedProvider = "DeepSeek Chat";
            }
            if (string.IsNullOrWhiteSpace(aiText) && !string.IsNullOrWhiteSpace(ollamaBase))
            {
                aiText = await CallOllamaAsync(ollamaBase.Trim(), prompt, ct);
                if (!string.IsNullOrWhiteSpace(aiText)) usedProvider = "Ollama Yerel";
            }

            if (ct.IsCancellationRequested)
                return LastReport ?? new AiDiagnosticReport();

            if (string.IsNullOrWhiteSpace(aiText))
            {
                aiText = BuildOfflineHeuristicReport(recent, userQuestion);
                usedProvider = "Yerel Akıllı Analiz (Çevrimdışı)";
            }

            var errCnt = recent.Count(x => x.Level == "HATA");
            var warnCnt = recent.Count(x => x.Level == "UYARI" || x.Level == "EKSİK");
            var risk = errCnt > 0 ? "YÜKSEK" : (warnCnt > 0 ? "ORTA" : "DÜŞÜK");

            var report = new AiDiagnosticReport
            {
                ProviderUsed = usedProvider,
                Timestamp = DateTime.Now,
                RiskLevel = risk,
                MarkdownSummary = aiText.Trim(),
            };
            LastReport = report;
            try { OnAiReportReady?.Invoke(report); } catch { }
            return report;
        }
        finally
        {
            _aiGate.Release();
        }
    }

    private string BuildTurkishPrompt(List<DevLogEntry> recent, string? userQuestion)
    {
        var sb = new StringBuilder();
        sb.AppendLine("Sen Watchlivo Desktop uygulamasının geliştirici içi Yapay Zeka Tanı ve Önleyici Uyarı Gözcüsüsün.");
        sb.AppendLine("Kısa, net, Türkçe ve teknik olarak doğrudan uygulanabilir yanıt ver.");
        sb.AppendLine($"Aktif Medya: {ActiveMediaSummary}");
        sb.AppendLine($"Aktif Oda: {ActiveRoomSummary}");
        sb.AppendLine("\nSon Kayıtlar:");
        if (recent.Count == 0)
        {
            sb.AppendLine("- Henüz olay kaydedilmedi.");
        }
        else
        {
            foreach (var e in recent)
            {
                sb.AppendLine($"- [{e.TimeText}] [{e.Level}] ({e.Category}) {e.Title}" +
                              (string.IsNullOrWhiteSpace(e.Details) ? "" : $" | Detay: {e.Details}") +
                              (string.IsNullOrWhiteSpace(e.PreventiveHint) ? "" : $" | İpucu: {e.PreventiveHint}"));
            }
        }
        if (!string.IsNullOrWhiteSpace(userQuestion))
        {
            sb.AppendLine($"\nGeliştiricinin Sorusu: {userQuestion}");
            sb.AppendLine("Soruyu doğrudan bu loglara göre yanıtla ve olası yan etkileri uyar.");
        }
        else
        {
            sb.AppendLine("\nŞu 3 başlıkta özet çıkar:");
            sb.AppendLine("1) Tespit Edilen Hatalar & Eksikler");
            sb.AppendLine("2) Önleyici Uyarılar ('Burada şu olursa şu bozulur' şeklinde)");
            sb.AppendLine("3) Somut İyileştirme Önerileri");
        }
        return sb.ToString();
    }

    private async Task<string?> CallGeminiAsync(string apiKey, string prompt, CancellationToken ct)
    {
        foreach (var model in new[] { "gemini-flash-latest", "gemini-flash-lite-latest" })
        {
            try
            {
                var url = $"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={Uri.EscapeDataString(apiKey)}";
                var payload = JsonSerializer.Serialize(new
                {
                    contents = new[] { new { parts = new[] { new { text = prompt } } } },
                    generationConfig = new { temperature = 0.25, maxOutputTokens = 700 }
                });
                using var req = new HttpRequestMessage(HttpMethod.Post, url)
                {
                    Content = new StringContent(payload, Encoding.UTF8, "application/json")
                };
                using var resp = await _http.SendAsync(req, ct);
                if (!resp.IsSuccessStatusCode) continue;
                var json = await resp.Content.ReadAsStringAsync(ct);
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                if (root.TryGetProperty("candidates", out var cands) && cands.GetArrayLength() > 0)
                {
                    var parts = cands[0].GetProperty("content").GetProperty("parts");
                    if (parts.GetArrayLength() > 0 && parts[0].TryGetProperty("text", out var txt))
                        return txt.GetString();
                }
            }
            catch { }
        }
        return null;
    }

    private async Task<string?> CallOpenAiCompatibleAsync(string baseUrl, string apiKey, string model, string prompt, CancellationToken ct)
    {
        try
        {
            var url = $"{baseUrl.TrimEnd('/')}/chat/completions";
            var payload = JsonSerializer.Serialize(new
            {
                model,
                temperature = 0.25,
                max_tokens = 700,
                messages = new[]
                {
                    new { role = "system", content = "Sen Watchlivo Desktop geliştirici tanı asistanısın. Türkçe, kısa ve teknik yanıt ver." },
                    new { role = "user", content = prompt }
                }
            });
            using var req = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(payload, Encoding.UTF8, "application/json")
            };
            req.Headers.TryAddWithoutValidation("Authorization", $"Bearer {apiKey}");
            using var resp = await _http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode) return null;
            var json = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("choices", out var ch) && ch.GetArrayLength() > 0)
                return ch[0].GetProperty("message").GetProperty("content").GetString();
        }
        catch { }
        return null;
    }

    private async Task<string?> CallOllamaAsync(string baseUrl, string prompt, CancellationToken ct)
    {
        try
        {
            var url = $"{baseUrl.TrimEnd('/')}/api/chat";
            var payload = JsonSerializer.Serialize(new
            {
                model = "llama3.1",
                stream = false,
                messages = new[] { new { role = "user", content = prompt } }
            });
            using var req = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(payload, Encoding.UTF8, "application/json")
            };
            using var resp = await _http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode) return null;
            var json = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("message", out var msg) && msg.TryGetProperty("content", out var cnt))
                return cnt.GetString();
        }
        catch { }
        return null;
    }

    private string BuildOfflineHeuristicReport(List<DevLogEntry> recent, string? userQuestion)
    {
        var sb = new StringBuilder();
        var errs = recent.Where(e => e.Level == "HATA").ToList();
        var warns = recent.Where(e => e.Level == "UYARI").ToList();
        var missing = recent.Where(e => e.Level == "EKSİK").ToList();
        var hints = recent.Select(e => e.PreventiveHint).Where(h => !string.IsNullOrWhiteSpace(h)).Distinct().ToList();

        if (!string.IsNullOrWhiteSpace(userQuestion))
        {
            sb.AppendLine($"Soru: {userQuestion}");
            sb.AppendLine();
        }
        sb.AppendLine("1) Tespit Edilen Hatalar & Eksikler");
        sb.AppendLine($"- Hata: {errs.Count} | Uyarı: {warns.Count} | Eksik: {missing.Count}");
        foreach (var e in errs.Concat(missing).TakeLast(5))
            sb.AppendLine($"  • [{e.Category}] {e.Title} ({e.Details})");

        sb.AppendLine("\n2) Önleyici Uyarılar (Burada Bu Olursa)");
        if (hints.Count == 0)
            sb.AppendLine("  • Şu an kritik eşiği aşan risk tetiklenmedi; izleme devam ediyor.");
        else
            foreach (var h in hints.Take(5)) sb.AppendLine($"  • {h}");

        sb.AppendLine("\n3) İyileştirme Önerileri");
        sb.AppendLine("  • Canlı AI analizi için GEMINI_API_KEY veya OPENAI_API_KEY ortam değişkeni tanımlıysa otomatik kullanılır.");
        if (missing.Any(m => m.Title.Contains("Dublaj", StringComparison.OrdinalIgnoreCase)))
            sb.AppendLine("  • Dublaj bulunmayan içeriklerde Vidmody / SezonlukDizi / ÇizgiMax yedek sırasını ve otomatik TR altyazıyı kontrol et.");
        if (errs.Count > 0)
            sb.AppendLine("  • Hata veren son sunucuyu edge tarafında broken olarak işaretleyip diğer kaynağa failover yaptır.");
        return sb.ToString();
    }
}
