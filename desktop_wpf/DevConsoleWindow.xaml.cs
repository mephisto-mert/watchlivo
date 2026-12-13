using System;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Linq;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace WatchlivoDesktop;

public partial class DevConsoleWindow : Window
{
    private readonly ObservableCollection<DevLogEntry> _visibleEntries = new();
    private string _activeFilter = "ALL";
    private bool _allowClose;

    public DevConsoleWindow()
    {
        InitializeComponent();
        EventsList.ItemsSource = _visibleEntries;
        AiProviderBadge.Text = $"AI: {DevConsoleService.Instance.DetectActiveAiProviderName()}";
        AutoWatchCheck.IsChecked = DevConsoleService.Instance.AutoWatchEnabled;
        AutoWatchCheck.Checked += (_, _) => DevConsoleService.Instance.AutoWatchEnabled = true;
        AutoWatchCheck.Unchecked += (_, _) => DevConsoleService.Instance.AutoWatchEnabled = false;

        RefreshAll();
        if (DevConsoleService.Instance.LastReport != null)
            ApplyReport(DevConsoleService.Instance.LastReport);

        DevConsoleService.Instance.OnEntryAdded += OnServiceEntryAdded;
        DevConsoleService.Instance.OnAiReportReady += OnServiceAiReportReady;
        DevConsoleService.Instance.OnCleared += OnServiceCleared;
    }

    public void ForceClose()
    {
        _allowClose = true;
        DevConsoleService.Instance.OnEntryAdded -= OnServiceEntryAdded;
        DevConsoleService.Instance.OnAiReportReady -= OnServiceAiReportReady;
        DevConsoleService.Instance.OnCleared -= OnServiceCleared;
        Close();
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        if (!_allowClose)
        {
            e.Cancel = true;
            Hide();
            return;
        }
        base.OnClosing(e);
    }

    public void RefreshContextHeader()
    {
        Dispatcher.InvokeAsync(() =>
        {
            ContextStatusText.Text = $"Medya: {DevConsoleService.Instance.ActiveMediaSummary}  |  Oda: {DevConsoleService.Instance.ActiveRoomSummary}";
        });
    }

    private void OnServiceEntryAdded(DevLogEntry entry)
    {
        Dispatcher.InvokeAsync(() =>
        {
            if (_activeFilter == "ALL" || string.Equals(entry.Level, _activeFilter, StringComparison.OrdinalIgnoreCase))
            {
                _visibleEntries.Add(entry);
                while (_visibleEntries.Count > 500)
                    _visibleEntries.RemoveAt(0);
                if (_visibleEntries.Count > 0)
                    EventsList.ScrollIntoView(_visibleEntries[^1]);
            }
            UpdateCounts();
            RefreshContextHeader();
        });
    }

    private void OnServiceAiReportReady(AiDiagnosticReport report)
    {
        Dispatcher.InvokeAsync(() => ApplyReport(report));
    }

    private void OnServiceCleared()
    {
        Dispatcher.InvokeAsync(() =>
        {
            _visibleEntries.Clear();
            UpdateCounts();
        });
    }

    private void ApplyReport(AiDiagnosticReport report)
    {
        AiProviderBadge.Text = $"AI: {report.ProviderUsed}";
        AiStatusText.Text = $"Son analiz: {report.Timestamp:HH:mm:ss}";
        AiReportBox.Text = report.MarkdownSummary;
        RiskText.Text = $"RİSK: {report.RiskLevel}";
        if (report.RiskLevel == "YÜKSEK")
        {
            RiskBadge.Background = new SolidColorBrush(Color.FromRgb(45, 16, 22));
            RiskBadge.BorderBrush = new SolidColorBrush(Color.FromRgb(239, 68, 68));
            RiskText.Foreground = new SolidColorBrush(Color.FromRgb(252, 165, 165));
        }
        else if (report.RiskLevel == "ORTA")
        {
            RiskBadge.Background = new SolidColorBrush(Color.FromRgb(43, 30, 12));
            RiskBadge.BorderBrush = new SolidColorBrush(Color.FromRgb(245, 158, 11));
            RiskText.Foreground = new SolidColorBrush(Color.FromRgb(252, 211, 77));
        }
        else
        {
            RiskBadge.Background = new SolidColorBrush(Color.FromRgb(19, 42, 34));
            RiskBadge.BorderBrush = new SolidColorBrush(Color.FromRgb(31, 81, 62));
            RiskText.Foreground = new SolidColorBrush(Color.FromRgb(52, 211, 153));
        }
    }

    private void RefreshAll()
    {
        _visibleEntries.Clear();
        var all = DevConsoleService.Instance.GetEntriesSnapshot();
        foreach (var e in all)
        {
            if (_activeFilter == "ALL" || string.Equals(e.Level, _activeFilter, StringComparison.OrdinalIgnoreCase))
                _visibleEntries.Add(e);
        }
        UpdateCounts();
        RefreshContextHeader();
    }

    private void UpdateCounts()
    {
        var all = DevConsoleService.Instance.GetEntriesSnapshot();
        var err = all.Count(x => x.Level == "HATA");
        var warn = all.Count(x => x.Level == "UYARI");
        var miss = all.Count(x => x.Level == "EKSİK");
        CountsText.Text = $"{all.Count} kayıt (Hata: {err}, Uyarı: {warn}, Eksik: {miss})";
    }

    private void FilterBtn_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tag)
        {
            _activeFilter = tag;
            RefreshAll();
        }
    }

    private void ClearBtn_Click(object sender, RoutedEventArgs e)
    {
        DevConsoleService.Instance.Clear();
    }

    private void CopyReportBtn_Click(object sender, RoutedEventArgs e)
    {
        var sb = new StringBuilder();
        sb.AppendLine("=== Watchlivo Dev & AI Tanı Raporu ===");
        sb.AppendLine($"Medya: {DevConsoleService.Instance.ActiveMediaSummary}");
        sb.AppendLine($"Oda: {DevConsoleService.Instance.ActiveRoomSummary}");
        sb.AppendLine();
        sb.AppendLine("--- AI Analizi ---");
        sb.AppendLine(AiReportBox.Text);
        sb.AppendLine();
        sb.AppendLine("--- Son Kayıtlar ---");
        foreach (var item in DevConsoleService.Instance.GetEntriesSnapshot().TakeLast(40))
            sb.AppendLine($"{item.SummaryLine} | {item.Details}");
        try
        {
            Clipboard.SetText(sb.ToString());
            AiStatusText.Text = "Rapor panoya kopyalandı";
        }
        catch { }
    }

    private async void AnalyzeNowBtn_Click(object sender, RoutedEventArgs e)
    {
        AnalyzeNowBtn.IsEnabled = false;
        AiStatusText.Text = "AI analiz ediyor...";
        try
        {
            var rep = await DevConsoleService.Instance.AnalyzeWithAiAsync();
            ApplyReport(rep);
        }
        finally
        {
            AnalyzeNowBtn.IsEnabled = true;
        }
    }

    private async void AskAiBtn_Click(object sender, RoutedEventArgs e)
    {
        await SubmitQuestionAsync();
    }

    private async void QuestionInput_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            await SubmitQuestionAsync();
        }
    }

    private async System.Threading.Tasks.Task SubmitQuestionAsync()
    {
        var q = QuestionInput.Text?.Trim();
        if (string.IsNullOrEmpty(q)) return;
        AskAiBtn.IsEnabled = false;
        AiStatusText.Text = "AI yanıtlıyor...";
        try
        {
            var rep = await DevConsoleService.Instance.AnalyzeWithAiAsync(q);
            ApplyReport(rep);
            QuestionInput.Clear();
        }
        finally
        {
            AskAiBtn.IsEnabled = true;
        }
    }
}
