using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace WatchlivoDesktop;

public sealed class UpdateCheckResult
{
    public bool HasUiUpdate { get; init; }
    public bool HasBinaryUpdate { get; init; }
    public bool HasRemoteUpdate { get; init; }
    public string LatestVersion { get; init; } = UpdateChecker.CurrentVersion;
    public string Notes { get; init; } = "";
    public string Message { get; init; } = "";
}

public static class UpdateChecker
{
    public const string CurrentVersion = "4.5.3";
    private const string RemoteManifestUrl = "https://watchlivo.online/api/app/version";

    private static readonly HttpClient SharedHttp = new() { Timeout = TimeSpan.FromSeconds(6) };

    public static string AppBaseDir => AppContext.BaseDirectory;
    public static string UiDir => Path.Combine(AppBaseDir, "app_ui");
    public static string LocalManifestPath => Path.Combine(UiDir, "version.json");
    public static string StagedDir => Path.Combine(AppBaseDir, "updates");
    public static string StagedManifestPath => Path.Combine(StagedDir, "version.json");

    private static readonly Dictionary<string, DateTime> LastUiWritesUtc = new(StringComparer.OrdinalIgnoreCase);

    static UpdateChecker()
    {
        SharedHttp.DefaultRequestHeaders.UserAgent.ParseAdd($"WatchlivoDesktop/{CurrentVersion}");
    }

    public static void InitBaseline()
    {
        LastUiWritesUtc.Clear();
        if (!Directory.Exists(UiDir)) return;
        foreach (var file in Directory.GetFiles(UiDir, "*.*", SearchOption.AllDirectories))
        {
            if (IsWatchedUiFile(file))
                LastUiWritesUtc[file] = File.GetLastWriteTimeUtc(file);
        }
    }

    public static bool IsWatchedUiFile(string path)
    {
        var ext = Path.GetExtension(path);
        var name = Path.GetFileName(path);
        return ext.Equals(".html", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".js", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".css", StringComparison.OrdinalIgnoreCase)
            || name.Equals("version.json", StringComparison.OrdinalIgnoreCase);
    }

    public static async Task<UpdateCheckResult> CheckAsync(bool checkRemote = false, CancellationToken ct = default)
    {
        try
        {
            // 1. Check staged binary update (requires explicit SHA-256 match for exe & dll if provided)
            var stagedExe = Path.Combine(StagedDir, "WatchlivoDesktop.exe");
            var stagedDll = Path.Combine(StagedDir, "WatchlivoDesktop.dll");
            if (File.Exists(StagedManifestPath) && File.Exists(stagedExe))
            {
                var raw = await File.ReadAllTextAsync(StagedManifestPath, ct);
                using var doc = JsonDocument.Parse(raw);
                var ver = doc.RootElement.TryGetProperty("version", out var v) ? (v.GetString() ?? CurrentVersion) : CurrentVersion;
                var notes = doc.RootElement.TryGetProperty("notes", out var n) ? (n.GetString() ?? "") : "";
                var expectedSha = doc.RootElement.TryGetProperty("sha256", out var s) ? (s.GetString() ?? "").Trim() : "";
                var expectedDllSha = doc.RootElement.TryGetProperty("dllSha256", out var ds) ? (ds.GetString() ?? "").Trim() : "";
                if (IsNewer(ver, CurrentVersion) && !string.IsNullOrEmpty(expectedSha))
                {
                    var actualSha = await Task.Run(() => ComputeSha256Hex(stagedExe), ct);
                    bool dllOk = !File.Exists(stagedDll);
                    if (File.Exists(stagedDll) && !string.IsNullOrEmpty(expectedDllSha))
                    {
                        var actualDllSha = await Task.Run(() => ComputeSha256Hex(stagedDll), ct);
                        dllOk = actualDllSha.Equals(expectedDllSha, StringComparison.OrdinalIgnoreCase);
                    }
                    if (actualSha.Equals(expectedSha, StringComparison.OrdinalIgnoreCase) && dllOk && VerifyAuthenticodePublisherIfSigned(stagedExe))
                    {
                        return new UpdateCheckResult
                        {
                            HasBinaryUpdate = true,
                            LatestVersion = ver,
                            Notes = notes,
                            Message = $"Doğrulanmış yeni sürüm hazır: v{ver}"
                        };
                    }
                    App.LogError("UpdateChecker.ShaMismatch", new InvalidDataException($"Expected {expectedSha}, got {actualSha}"));
                }
            }

            // 2. Check ANY watched UI file change on disk (including app_ui\player\local_player.html)
            if (Directory.Exists(UiDir))
            {
                bool changed = false;
                foreach (var file in Directory.GetFiles(UiDir, "*.*", SearchOption.AllDirectories))
                {
                    if (!IsWatchedUiFile(file)) continue;
                    var wt = File.GetLastWriteTimeUtc(file);
                    if (LastUiWritesUtc.TryGetValue(file, out var prev) && wt > prev.AddMilliseconds(250))
                        changed = true;
                    LastUiWritesUtc[file] = wt;
                }
                if (changed)
                {
                    string ver = ReadUiVersion();
                    return new UpdateCheckResult
                    {
                        HasUiUpdate = true,
                        LatestVersion = ver,
                        Message = $"Arayüz güncellendi (v{ver})"
                    };
                }
            }

            // 3. Remote manifest check (HTTPS pinned to watchlivo.online)
            if (checkRemote && RemoteManifestUrl.StartsWith("https://watchlivo.online/", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    using var resp = await SharedHttp.GetAsync(RemoteManifestUrl, ct);
                    if (resp.IsSuccessStatusCode)
                    {
                        var json = await resp.Content.ReadAsStringAsync(ct);
                        using var doc = JsonDocument.Parse(json);
                        if (doc.RootElement.TryGetProperty("desktopVersion", out var dv))
                        {
                            var tag = dv.GetString() ?? CurrentVersion;
                            if (IsNewer(tag, CurrentVersion))
                            {
                                return new UpdateCheckResult
                                {
                                    HasBinaryUpdate = false,
                                    HasRemoteUpdate = true,
                                    LatestVersion = tag,
                                    Message = $"Yeni Watchlivo Desktop sürümü mevcut: v{tag}"
                                };
                            }
                        }
                    }
                }
                catch (Exception ex) { App.LogError("UpdateChecker.RemoteCheck", ex); }
            }

            return new UpdateCheckResult
            {
                LatestVersion = CurrentVersion,
                Message = $"Watchlivo güncel (v{CurrentVersion})"
            };
        }
        catch (Exception ex)
        {
            App.LogError("UpdateChecker.CheckAsync", ex);
            return new UpdateCheckResult { LatestVersion = CurrentVersion, Message = $"Watchlivo güncel (v{CurrentVersion})" };
        }
    }

    private static bool VerifyAuthenticodePublisherIfSigned(string filePath)
    {
        try
        {
#pragma warning disable SYSLIB0057
            using var rawCert = X509Certificate.CreateFromSignedFile(filePath);
#pragma warning restore SYSLIB0057
            using var cert2 = new X509Certificate2(rawCert);
            if (!cert2.Subject.Contains("Watchlivo", StringComparison.OrdinalIgnoreCase))
            {
                App.LogError("UpdateChecker.PublisherMismatch", new UnauthorizedAccessException($"Unexpected signer: {cert2.Subject}"));
                return false;
            }
            return cert2.Verify();
        }
        catch (CryptographicException)
        {
            // Local unsigned build: already gated by SHA-256 + dllSha256 manifest match
            return true;
        }
        catch (Exception ex)
        {
            App.LogError("UpdateChecker.VerifyCert", ex);
            return false;
        }
    }

    public static string ComputeSha256Hex(string filePath)
    {
        using var fs = File.OpenRead(filePath);
        return Convert.ToHexString(SHA256.HashData(fs));
    }

    public static string ReadUiVersion()
    {
        try
        {
            if (File.Exists(LocalManifestPath))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(LocalManifestPath));
                if (doc.RootElement.TryGetProperty("version", out var v))
                    return v.GetString() ?? CurrentVersion;
            }
        }
        catch { }
        return CurrentVersion;
    }

    public static bool IsNewer(string candidate, string current)
    {
        var c1 = candidate.TrimStart('v', 'V').Split('-')[0];
        var c2 = current.TrimStart('v', 'V').Split('-')[0];
        return Version.TryParse(c1, out var v1) && Version.TryParse(c2, out var v2) && v1 > v2;
    }

    public static void ApplyStagedBinaryUpdateAndRestart()
    {
        if (!Directory.Exists(StagedDir)) return;
        var pid = Environment.ProcessId;
        var targetExe = Path.Combine(AppBaseDir, "WatchlivoDesktop.exe");
        var safePs =
            "$ErrorActionPreference='SilentlyContinue'; " +
            $"Wait-Process -Id {pid} -Timeout 12; Start-Sleep -Milliseconds 600; " +
            "$src=$env:WL_UPD_SRC; $dst=$env:WL_UPD_DST; $exe=$env:WL_UPD_EXE; $copied=$false; " +
            "for($i=0;$i -lt 8;$i++){ try { Copy-Item -Path (Join-Path $src '*') -Destination $dst -Recurse -Force -ErrorAction Stop; $copied=$true; break } catch { Start-Sleep -Milliseconds 500 } }; " +
            "if($copied){ Remove-Item -Path $src -Recurse -Force }; Start-Process -FilePath $exe;";
        var psi = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            Arguments = $"-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand {Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(safePs))}",
            CreateNoWindow = true,
            UseShellExecute = false,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        psi.Environment["WL_UPD_SRC"] = StagedDir;
        psi.Environment["WL_UPD_DST"] = AppBaseDir;
        psi.Environment["WL_UPD_EXE"] = targetExe;
        if (Process.Start(psi) != null)
            System.Windows.Application.Current?.Dispatcher.Invoke(() => System.Windows.Application.Current.Shutdown());
    }
}
