using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using Microsoft.Win32;

namespace WatchlivoDesktop;

public partial class App : Application
{
    public const string DeepLinkPipeName = "WatchlivoDesktop_DeepLink_IPC_v4";
    private const string SingleInstanceMutexName = "WatchlivoDesktop_SingleInstance_v4";
    public static string InitialDeepLinkRoom { get; private set; } = "";
    private static readonly object _logLock = new();
    private static DateTime _lastLogPruneDate = DateTime.MinValue;
    private static Mutex? _singleInstanceMutex;

    public static string DataDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "WatchlivoDesktop"
    );

    public static string ExtractRoomCodeFromArg(string? raw, bool allowBareCode = false)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var s = raw.Trim().Trim('"');
        var m = Regex.Match(s, @"(?:watchlivo://room/|watchlivo\.online/(?:room/|\?room=)|[?&]room=|openRoom=)([a-zA-Z0-9_-]{4,48})", RegexOptions.IgnoreCase);
        if (m.Success) return m.Groups[1].Value;
        if (Regex.IsMatch(s, @"^wl-[a-zA-Z0-9_-]{4,32}$", RegexOptions.IgnoreCase)) return s;
        if (allowBareCode && Regex.IsMatch(s, @"^[a-zA-Z0-9_-]{4,48}$", RegexOptions.IgnoreCase)) return s;
        return "";
    }

    public static void RegisterDeepLinkProtocol()
    {
        try
        {
            var exePath = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(exePath) || !File.Exists(exePath)) return;
            var expectedCmd = $"\"{exePath}\" \"%1\"";
            using (var existingCmd = Registry.CurrentUser.OpenSubKey(@"Software\Classes\watchlivo\shell\open\command", writable: false))
            {
                var curVal = existingCmd?.GetValue("") as string;
                if (!string.IsNullOrWhiteSpace(curVal) && string.Equals(curVal.Trim(), expectedCmd, StringComparison.OrdinalIgnoreCase))
                    return;
            }
            using var root = Registry.CurrentUser.CreateSubKey(@"Software\Classes\watchlivo");
            root.SetValue("", "URL:Watchlivo Protocol");
            root.SetValue("URL Protocol", "");
            using var iconKey = root.CreateSubKey("DefaultIcon");
            iconKey.SetValue("", $"\"{exePath}\",0");
            using var cmdKey = root.CreateSubKey(@"shell\open\command");
            cmdKey.SetValue("", expectedCmd);
        }
        catch (Exception ex) { LogError("RegisterDeepLinkProtocol", ex); }
    }

    private static bool TryForwardDeepLinkToRunningInstance(string roomCode)
    {
        try
        {
            using var client = new NamedPipeClientStream(".", DeepLinkPipeName, PipeDirection.Out);
            client.Connect(450);
            var bytes = Encoding.UTF8.GetBytes(roomCode);
            client.Write(bytes, 0, bytes.Length);
            client.Flush();
            return true;
        }
        catch
        {
            return false;
        }
    }

    public static void LogError(string context, Exception? ex)
    {
        try
        {
            lock (_logLock)
            {
                var logDir = Path.Combine(DataDir, "logs");
                Directory.CreateDirectory(logDir);
                var today = DateTime.UtcNow.Date;
                var logFile = Path.Combine(logDir, $"watchlivo_{today:yyyyMMdd}.log");
                var msg = $"[{DateTime.UtcNow:O}] [{context}] {ex?.GetType().Name}: {ex?.Message}\r\n{ex?.StackTrace}\r\n---\r\n";
                File.AppendAllText(logFile, msg);
                if (_lastLogPruneDate != today)
                {
                    _lastLogPruneDate = today;
                    var old = new DirectoryInfo(logDir).GetFiles("watchlivo_*.log").OrderByDescending(f => f.LastWriteTimeUtc).Skip(7);
                    foreach (var f in old) { try { f.Delete(); } catch { } }
                }
            }
        }
        catch { }
    }

    protected override void OnStartup(StartupEventArgs e)
    {
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
            LogError("AppDomain.UnhandledException", args.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            LogError("TaskScheduler.UnobservedTaskException", args.Exception);
            args.SetObserved();
        };
        DispatcherUnhandledException += (_, args) =>
        {
            LogError("DispatcherUnhandledException", args.Exception);
            args.Handled = false;
        };

        RegisterDeepLinkProtocol();

        foreach (var arg in e.Args)
        {
            var code = ExtractRoomCodeFromArg(arg);
            if (!string.IsNullOrEmpty(code))
            {
                if (TryForwardDeepLinkToRunningInstance(code))
                {
                    Shutdown(0);
                    return;
                }
                InitialDeepLinkRoom = code;
                break;
            }
        }

        _singleInstanceMutex = new Mutex(true, SingleInstanceMutexName, out var createdNew);
        if (!createdNew)
        {
            Shutdown(0);
            return;
        }

        base.OnStartup(e);
    }
}
