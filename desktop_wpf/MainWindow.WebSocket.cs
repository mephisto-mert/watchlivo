using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace WatchlivoDesktop;

public partial class MainWindow
{
    private CancellationTokenSource? _roomWsCts;
    private volatile bool _roomWsConnected;
    internal bool IsRoomWebSocketConnected => _roomWsConnected;

    private void StartRoomWebSocket(string roomId, int epoch)
    {
        StopRoomWebSocket();
        if (string.IsNullOrWhiteSpace(roomId) || string.IsNullOrWhiteSpace(_roomClientId)) return;

        var cts = new CancellationTokenSource();
        _roomWsCts = cts;
        var token = cts.Token;

        _ = Task.Run(async () =>
        {
            int delayMs = 1500;
            bool edgeTokenRetried = false;
            while (!token.IsCancellationRequested && epoch == _roomEpoch && string.Equals(_roomId, roomId, StringComparison.Ordinal))
            {
                var edgeTok = await EnsureWatchlivoEdgeTokenAsync(false);
                using var ws = new ClientWebSocket();
                ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
                ws.Options.SetRequestHeader("Origin", "https://watchlivo.online");
                ws.Options.SetRequestHeader("Referer", "https://watchlivo.online/");
                if (!string.IsNullOrWhiteSpace(edgeTok))
                    ws.Options.SetRequestHeader("X-Watchlivo-Token", edgeTok);
                if (!string.IsNullOrWhiteSpace(_wlAuthToken))
                    ws.Options.SetRequestHeader("Authorization", $"Bearer {_wlAuthToken}");
                try
                {
                    var qs = new StringBuilder();
                    qs.Append("clientId=").Append(Uri.EscapeDataString(_roomClientId));
                    if (!string.IsNullOrEmpty(_roomClientToken)) qs.Append("&clientToken=").Append(Uri.EscapeDataString(_roomClientToken));
                    if (!string.IsNullOrEmpty(_roomSyncToken)) qs.Append("&syncToken=").Append(Uri.EscapeDataString(_roomSyncToken));
                    if (!string.IsNullOrEmpty(_wlUserName)) qs.Append("&username=").Append(Uri.EscapeDataString(_wlUserName));
                    if (!string.IsNullOrEmpty(_wlUserUid)) qs.Append("&uid=").Append(Uri.EscapeDataString(_wlUserUid));
                    qs.Append("&device=Desktop");

                    var wsUri = new Uri($"wss://watchlivo.online/ws/{Uri.EscapeDataString(roomId)}?{qs}");
                    using var connTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                    connTimeout.CancelAfter(TimeSpan.FromSeconds(10));
                    await ws.ConnectAsync(wsUri, connTimeout.Token);

                    _roomWsConnected = true;
                    edgeTokenRetried = false;
                    delayMs = 1500;
                    _ = Dispatcher.InvokeAsync(() =>
                    {
                        if (epoch == _roomEpoch)
                            _roomSyncTimer.Interval = TimeSpan.FromSeconds(8);
                    });

                    var buf = new byte[16384];
                    while (ws.State == WebSocketState.Open && !token.IsCancellationRequested && epoch == _roomEpoch)
                    {
                        using var ms = new MemoryStream();
                        double t0 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
                        ValueWebSocketReceiveResult result;
                        do
                        {
                            result = await ws.ReceiveAsync(buf.AsMemory(0, buf.Length), token);
                            if (result.MessageType == WebSocketMessageType.Close) break;
                            if (result.Count > 0) ms.Write(buf, 0, result.Count);
                            if (ms.Length > 2 * 1024 * 1024) throw new InvalidDataException("WS frame exceeded 2MB limit");
                        } while (!result.EndOfMessage);

                        if (result.MessageType == WebSocketMessageType.Close)
                        {
                            if (ws.CloseStatus == (WebSocketCloseStatus)4010
                                || ws.CloseStatus == (WebSocketCloseStatus)4008
                                || ws.CloseStatus == (WebSocketCloseStatus)4003)
                            {
                                string cMsg = ws.CloseStatus == (WebSocketCloseStatus)4008
                                    ? "Odadan çıkarıldınız."
                                    : ws.CloseStatus == (WebSocketCloseStatus)4003
                                        ? "Oda şifresi doğrulanamadı. Lütfen tekrar katılın."
                                        : "Oda lider tarafından kapatıldı.";
                                await Dispatcher.InvokeAsync(() =>
                                {
                                    if (epoch == _roomEpoch && !string.IsNullOrEmpty(_roomId))
                                        ClearRoomStateOnTermination(cMsg);
                                });
                            }
                            break;
                        }
                        if (ms.Length == 0) continue;

                        var rawJson = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                        double t1 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
                        using var doc = JsonDocument.Parse(rawJson);
                        var root = doc.RootElement;
                        if (root.ValueKind != JsonValueKind.Object) continue;

                        var mType = root.TryGetProperty("type", out var tEl) ? (tEl.GetString() ?? "") : "";
                        bool closed = mType == "room_closed"
                            || (root.TryGetProperty("roomClosed", out var rcEl) && rcEl.ValueKind == JsonValueKind.True)
                            || (root.TryGetProperty("roomNotFound", out var rnfEl) && rnfEl.ValueKind == JsonValueKind.True);
                        bool kicked = string.Equals(mType, "kicked", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(mType, "banned", StringComparison.OrdinalIgnoreCase)
                            || (root.TryGetProperty("kicked", out var kkEl) && kkEl.ValueKind == JsonValueKind.True)
                            || (root.TryGetProperty("banned", out var bnEl) && bnEl.ValueKind == JsonValueKind.True);
                        bool passwordRequired = string.Equals(mType, "password_required", StringComparison.OrdinalIgnoreCase);

                        if (passwordRequired)
                        {
                            await Dispatcher.InvokeAsync(() =>
                            {
                                if (epoch == _roomEpoch && !string.IsNullOrEmpty(_roomId))
                                    ClearRoomStateOnTermination("Oda şifresi doğrulanamadı. Lütfen tekrar katılın.");
                            });
                            break;
                        }

                        if (closed || kicked)
                        {
                            string closeMsg = kicked ? "Odadan çıkarıldınız." : "Oda lider tarafından kapatıldı.";
                            await Dispatcher.InvokeAsync(() =>
                            {
                                if (epoch == _roomEpoch && !string.IsNullOrEmpty(_roomId))
                                    ClearRoomStateOnTermination(closeMsg);
                            });
                            break;
                        }

                        if (root.TryGetProperty("clientToken", out var ctokEl) && ctokEl.ValueKind == JsonValueKind.String)
                        {
                            var nextTok = ctokEl.GetString() ?? "";
                            if (!string.IsNullOrEmpty(nextTok) && string.IsNullOrEmpty(_roomClientToken))
                                _roomClientToken = nextTok;
                        }

                        if (root.TryGetProperty("room", out var rmEl) && rmEl.ValueKind == JsonValueKind.Object)
                        {
                            var cloned = root.Clone();
                            await Dispatcher.InvokeAsync(() =>
                            {
                                if (epoch == _roomEpoch && !string.IsNullOrEmpty(_roomId))
                                    ApplyRoomSyncResponse(new ApiCallResult(true, 200, cloned), epoch, t0, t1);
                            });
                        }
                        else if (root.TryGetProperty("type", out var wsTypeEl) && wsTypeEl.ValueKind == JsonValueKind.String)
                        {
                            var wsType = wsTypeEl.GetString() ?? "";
                            if (wsType == "reaction")
                            {
                                var cloned = root.Clone();
                                await Dispatcher.InvokeAsync(() =>
                                {
                                    if (epoch != _roomEpoch || string.IsNullOrEmpty(_roomId)) return;
                                    var evCid = cloned.TryGetProperty("cid", out var cEl) ? (cEl.GetString() ?? "") : "";
                                    if (!string.IsNullOrEmpty(evCid) && evCid == _roomClientId) return;
                                    var em = cloned.TryGetProperty("emoji", out var eEl) ? (eEl.GetString() ?? "🔥") : "🔥";
                                    var by = cloned.TryGetProperty("user", out var uEl) ? (uEl.GetString() ?? "")
                                           : cloned.TryGetProperty("by", out var bEl) ? (bEl.GetString() ?? "") : "";
                                    _ = TriggerVideoReactionAsync(em, by);
                                    PostToChat(new { type = "remote_reaction", emoji = em, user = by });
                                });
                            }
                            else if (wsType == "chat" || wsType == "msg_reacted" || wsType == "msg_deleted" || wsType == "chat_cleared" || wsType == "pin_updated")
                            {
                                var cloned = root.Clone();
                                await Dispatcher.InvokeAsync(() =>
                                {
                                    if (epoch == _roomEpoch && !string.IsNullOrEmpty(_roomId))
                                        PostToChat(new { type = "ws_chat_event", payload = cloned });
                                });
                            }
                        }
                    }
                }
                catch (OperationCanceledException)
                {
                    if (token.IsCancellationRequested)
                        break;
                }
                catch (WebSocketException wex)
                {
                    App.LogError("RoomWebSocket", wex);
                    if (string.IsNullOrEmpty(_roomId)
                        || wex.Message.Contains("410", StringComparison.Ordinal))
                    {
                        break;
                    }
                    if (wex.Message.Contains("403", StringComparison.Ordinal))
                    {
                        if (!edgeTokenRetried)
                        {
                            edgeTokenRetried = true;
                            _ = await EnsureWatchlivoEdgeTokenAsync(true);
                        }
                        else
                        {
                            break;
                        }
                    }
                }
                catch (Exception ex)
                {
                    App.LogError("RoomWebSocket", ex);
                }
                finally
                {
                    _roomWsConnected = false;
                    _ = Dispatcher.InvokeAsync(() =>
                    {
                        if (epoch == _roomEpoch)
                            _roomSyncTimer.Interval = TimeSpan.FromMilliseconds(1600);
                    });
                    if (ws.State == WebSocketState.Open || ws.State == WebSocketState.CloseReceived)
                    {
                        try
                        {
                            using var closeCts = new CancellationTokenSource(400);
                            await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", closeCts.Token);
                        }
                        catch { }
                    }
                }

                if (token.IsCancellationRequested || epoch != _roomEpoch || !string.Equals(_roomId, roomId, StringComparison.Ordinal))
                    break;
                try { await Task.Delay(delayMs, token); } catch { break; }
                delayMs = Math.Min(12000, delayMs * 2);
            }
        }, token);
    }

    private void StopRoomWebSocket()
    {
        _roomWsConnected = false;
        var cts = Interlocked.Exchange(ref _roomWsCts, null);
        if (cts != null)
        {
            try { cts.Cancel(); } catch { }
            try { cts.Dispose(); } catch { }
        }
        try { _roomSyncTimer.Interval = TimeSpan.FromMilliseconds(1600); } catch { }
    }
}
