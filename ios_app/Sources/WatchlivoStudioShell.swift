import AuthenticationServices
import AVFoundation
import SwiftUI
import UIKit
import WebKit

private let wlOrigin = "https://watchlivo.online"
private let wlNetflixDesktopUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15 WatchlivoIOS/4.5.5"

final class AppUiSchemeHandler: NSObject, WKURLSchemeHandler {
    private static let mimeMap: [String: String] = [
        "html": "text/html; charset=utf-8",
        "htm": "text/html; charset=utf-8",
        "js": "application/javascript; charset=utf-8",
        "mjs": "application/javascript; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "json": "application/json; charset=utf-8",
        "svg": "image/svg+xml",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "webp": "image/webp",
        "ico": "image/x-icon",
        "woff2": "font/woff2",
    ]

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let reqUrl = urlSchemeTask.request.url,
              let root = Bundle.main.resourceURL?.appendingPathComponent("app_ui") else {
            urlSchemeTask.didFailWithError(NSError(domain: "Watchlivo", code: 404))
            return
        }

        let scheme = (reqUrl.scheme ?? "").lowercased()
        var rel = reqUrl.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if scheme == "wlplayer" {
            if rel.isEmpty || rel == "local_player.html" {
                rel = "player/local_player.html"
            } else if rel.hasPrefix("vendor/") {
                let candidate = root.appendingPathComponent("player").appendingPathComponent(rel)
                if FileManager.default.fileExists(atPath: candidate.path) {
                    rel = "player/" + rel
                }
            }
        } else if rel.isEmpty {
            rel = "index.html"
        }

        let fileUrl = root.appendingPathComponent(rel).standardizedFileURL
        guard fileUrl.path.hasPrefix(root.standardizedFileURL.path),
              let data = try? Data(contentsOf: fileUrl) else {
            let notFound = HTTPURLResponse(url: reqUrl, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!
            urlSchemeTask.didReceive(notFound)
            urlSchemeTask.didFinish()
            return
        }

        let ext = fileUrl.pathExtension.lowercased()
        let mime = Self.mimeMap[ext] ?? "application/octet-stream"
        let resp = HTTPURLResponse(
            url: reqUrl,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mime,
                "Cache-Control": "no-store",
                "Access-Control-Allow-Origin": "*",
            ]
        )!
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

struct WatchlivoStudioShell: UIViewRepresentable {
    @ObservedObject var bridge: WatchlivoBridgeState

    func makeCoordinator() -> Coordinator {
        Coordinator(bridge: bridge)
    }

    func makeUIView(context: Context) -> StudioContainerView {
        let container = StudioContainerView()
        context.coordinator.setup(in: container)
        return container
    }

    func updateUIView(_ uiView: StudioContainerView, context: Context) {
        if let pendingRoom = bridge.pendingRoomId, !pendingRoom.isEmpty {
            bridge.pendingRoomId = nil
            context.coordinator.openDeepLinkRoom(pendingRoom)
        }
        if bridge.reloadNonce != context.coordinator.lastReloadNonce {
            context.coordinator.lastReloadNonce = bridge.reloadNonce
            context.coordinator.reloadUi()
        }
    }

    final class StudioContainerView: UIView {
        let uiWebView: WKWebView
        let stageContainer = UIView()
        let platformWebView: WKWebView
        let chatWebView: WKWebView

        var stageVisible = false
        var chatVisible = false
        var theaterMode = false
        var urlBarExpanded = false
        var modalOverlayActive = false

        init() {
            let handler = AppUiSchemeHandler()

            let uiCfg = WKWebViewConfiguration()
            uiCfg.websiteDataStore = .default()
            uiCfg.allowsInlineMediaPlayback = true
            uiCfg.mediaTypesRequiringUserActionForPlayback = []
            uiCfg.setURLSchemeHandler(handler, forURLScheme: "wlapp")
            uiWebView = WKWebView(frame: .zero, configuration: uiCfg)

            let platCfg = WKWebViewConfiguration()
            platCfg.websiteDataStore = .default()
            platCfg.allowsInlineMediaPlayback = true
            platCfg.allowsPictureInPictureMediaPlayback = true
            platCfg.allowsAirPlayForMediaPlayback = true
            platCfg.mediaTypesRequiringUserActionForPlayback = []
            platCfg.setURLSchemeHandler(handler, forURLScheme: "wlplayer")
            platformWebView = WKWebView(frame: .zero, configuration: platCfg)

            let chatCfg = WKWebViewConfiguration()
            chatCfg.websiteDataStore = .default()
            chatCfg.allowsInlineMediaPlayback = true
            chatCfg.mediaTypesRequiringUserActionForPlayback = []
            chatCfg.setURLSchemeHandler(handler, forURLScheme: "wlapp")
            chatWebView = WKWebView(frame: .zero, configuration: chatCfg)

            super.init(frame: .zero)
            backgroundColor = UIColor(red: 0.027, green: 0.031, blue: 0.047, alpha: 1.0)

            for wv in [uiWebView, platformWebView, chatWebView] {
                wv.isOpaque = false
                wv.backgroundColor = .clear
                wv.scrollView.backgroundColor = .clear
                wv.scrollView.bounces = false
                wv.scrollView.contentInsetAdjustmentBehavior = .never
            }

            stageContainer.backgroundColor = .black
            stageContainer.isHidden = true
            stageContainer.addSubview(platformWebView)
            stageContainer.addSubview(chatWebView)

            addSubview(uiWebView)
            addSubview(stageContainer)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layoutSubviews() {
            super.layoutSubviews()
            let w = bounds.width
            let h = bounds.height
            let safeTop = theaterMode ? 0 : safeAreaInsets.top
            let safeBottom = theaterMode ? 0 : safeAreaInsets.bottom

            if stageVisible && !modalOverlayActive {
                let barH: CGFloat = theaterMode ? 0 : (urlBarExpanded ? 92 : 54)
                uiWebView.isHidden = theaterMode
                uiWebView.frame = CGRect(x: 0, y: safeTop, width: w, height: barH)

                let stageTop = safeTop + barH
                let stageH = max(0, h - stageTop - safeBottom)
                stageContainer.isHidden = false
                stageContainer.frame = CGRect(x: 0, y: stageTop, width: w, height: stageH)

                let showChat = chatVisible && !theaterMode
                if showChat {
                    if w > h && w >= 640 {
                        let cw = min(340, w * 0.38)
                        platformWebView.frame = CGRect(x: 0, y: 0, width: w - cw, height: stageH)
                        chatWebView.frame = CGRect(x: w - cw, y: 0, width: cw, height: stageH)
                    } else {
                        let vh = max(210, stageH * 0.40)
                        platformWebView.frame = CGRect(x: 0, y: 0, width: w, height: vh)
                        chatWebView.frame = CGRect(x: 0, y: vh, width: w, height: max(0, stageH - vh))
                    }
                    chatWebView.isHidden = false
                } else {
                    platformWebView.frame = CGRect(x: 0, y: 0, width: w, height: stageH)
                    chatWebView.isHidden = true
                }
            } else {
                stageContainer.isHidden = true
                uiWebView.isHidden = false
                uiWebView.frame = CGRect(x: 0, y: safeTop, width: w, height: max(0, h - safeTop - safeBottom))
            }
        }
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, ASWebAuthenticationPresentationContextProviding {
        private let bridge: WatchlivoBridgeState
        weak var container: StudioContainerView?
        var lastReloadNonce = 0

        private var authToken = ""
        private var userName = "İzleyici"
        private var userUid = ""
        private var edgeToken = ""
        private var edgeTokenAt: Date = .distantPast

        private var roomId = ""
        private var roomTitle = ""
        private var roomClientId = ""
        private var roomClientToken = ""
        private var roomSyncToken = ""
        private var roomIsHost = false
        private var roomIsCoHost = false
        private var roomPlayMode = "leader"
        private var roomVoipMode = "all"
        private var roomRev = 0
        private var roomEpoch = 0
        private var isSyncingRoom = false
        private var lastSyncedMediaUrl = ""
        private var activeCatalogUrl = ""
        private var activePlatform = "watchlivo"
        private var catalogLoadSeq = 0
        private var camActive = false
        private var hasRemoteCamPeers = false
        private var isPollingCam = false
        private var isPostingCam = false
        private var camSeq = 0
        private var camSinceTs: Double = 0
        private var selfCamDataUri = ""
        private var activeCamPeers: [String: String] = [:]

        private var roomSyncTimer: Timer?
        private var videoPollTimer: Timer?
        private var camPollTimer: Timer?
        private var wsTask: URLSessionWebSocketTask?
        private var wsConnected = false
        private var webAuthSession: ASWebAuthenticationSession?

        init(bridge: WatchlivoBridgeState) {
            self.bridge = bridge
            super.init()
        }

        deinit {
            roomSyncTimer?.invalidate()
            videoPollTimer?.invalidate()
            camPollTimer?.invalidate()
            wsTask?.cancel(with: .goingAway, reason: nil)
        }

        private func makeBridgeScript(handlerName: String) -> WKUserScript {
            let js = """
            (() => {
              if (window.__wlIosShimReady) return;
              window.__wlIosShimReady = true;
              const listeners = [];
              window.__wlNativeDispatch = (data) => {
                const ev = { data };
                for (const fn of listeners) { try { fn(ev); } catch (_) {} }
              };
              window.chrome = window.chrome || {};
              window.chrome.webview = {
                postMessage(obj) {
                  try {
                    const txt = typeof obj === 'string' ? obj : JSON.stringify(obj);
                    window.webkit?.messageHandlers?.\(handlerName)?.postMessage(txt);
                  } catch (_) {}
                },
                addEventListener(type, fn) {
                  if (type === 'message' && typeof fn === 'function') listeners.push(fn);
                }
              };
              window.WatchlivoAndroid = {
                postMessage(str) {
                  try { window.webkit?.messageHandlers?.\(handlerName)?.postMessage(String(str || '')); } catch (_) {}
                }
              };
              window.WatchlivoIOS = true;
            })();
            """
            return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        }

        private func makeNetflixRouteScript() -> WKUserScript {
            let js = """
            (() => {
              if (window.__wlNetflixRouteReady) return;
              window.__wlNetflixRouteReady = true;
              const isNf = () => /(^|\\.)netflix\\.com$/i.test(location.hostname || '');
              const watch = (raw) => {
                if (!isNf()) return false;
                const u = String(raw || '');
                const m = u.match(/netflix\\.com\\/(?:[^/]+\\/)?watch\\/(\\d+)/i);
                if (!m) return false;
                const source = /^https?:\\/\\//i.test(u) ? u : new URL(u, location.href).href;
                const endpoint = 'https://watchlivo.online/api/rave/resolve-catalog?provider=netflix&sourceUrl=' + encodeURIComponent(source) + '&authSatisfied=1';
                try {
                  window.webkit?.messageHandlers?.watchlivoPlayerBridge?.postMessage(JSON.stringify({cmd:'open_local_media',streamUrl:endpoint,title:document.title || ('Netflix #' + m[1]),provider:'netflix'}));
                  return true;
                } catch (_) { return false; }
              };
              document.addEventListener('click', (ev) => {
                try {
                  const a = ev.target?.closest?.('a[href*="/watch/"]');
                  if (a && watch(a.href || a.getAttribute('href'))) { ev.preventDefault(); ev.stopImmediatePropagation(); }
                } catch (_) {}
              }, true);
              const wrap = (fn) => function(state, title, url) {
                if (url && watch(url)) return;
                return fn.apply(this, arguments);
              };
              try {
                history.pushState = wrap(history.pushState);
                history.replaceState = wrap(history.replaceState);
              } catch (_) {}
            })();
            """
            return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        }

        private func netflixWatchId(from url: URL) -> String? {
            guard let host = url.host?.lowercased(),
                  host == "netflix.com" || host.hasSuffix(".netflix.com") else { return nil }
            let parts = url.path.split(separator: "/")
            guard parts.count >= 2, parts[0].lowercased() == "watch",
                  parts[1].allSatisfy({ $0.isNumber }) else { return nil }
            return String(parts[1])
        }

        private func routeNetflixWatch(_ url: URL, webView: WKWebView) {
            guard let movieId = netflixWatchId(from: url) else { return }
            var components = URLComponents(string: "\(wlOrigin)/api/rave/resolve-catalog")
            components?.queryItems = [
                URLQueryItem(name: "provider", value: "netflix"),
                URLQueryItem(name: "sourceUrl", value: url.absoluteString),
                URLQueryItem(name: "authSatisfied", value: "1"),
            ]
            guard let resolveUrl = components?.url else { return }
            let title = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines)
            startCatalogPlayback(
                streamUrl: resolveUrl.absoluteString,
                title: (title?.isEmpty == false) ? title! : "Netflix #\(movieId)",
                provider: "netflix",
                mediaObj: nil,
                fromSync: false
            )
        }

        func setup(in container: StudioContainerView) {
            self.container = container

            container.uiWebView.configuration.userContentController.addUserScript(makeBridgeScript(handlerName: "watchlivoUiBridge"))
            container.uiWebView.configuration.userContentController.add(self, name: "watchlivoUiBridge")
            container.uiWebView.navigationDelegate = self
            container.uiWebView.uiDelegate = self

            container.chatWebView.configuration.userContentController.addUserScript(makeBridgeScript(handlerName: "watchlivoChatBridge"))
            container.chatWebView.configuration.userContentController.add(self, name: "watchlivoChatBridge")
            container.chatWebView.navigationDelegate = self
            container.chatWebView.uiDelegate = self

            container.platformWebView.configuration.userContentController.addUserScript(makeBridgeScript(handlerName: "watchlivoPlayerBridge"))
            container.platformWebView.configuration.userContentController.addUserScript(makeNetflixRouteScript())
            container.platformWebView.configuration.userContentController.add(self, name: "watchlivoPlayerBridge")
            container.platformWebView.navigationDelegate = self
            container.platformWebView.uiDelegate = self

            reloadUi()
            startTimers()

            DispatchQueue.main.async {
                self.bridge.isInitialLoadComplete = true
                self.bridge.isLoading = false
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard webView === container?.platformWebView,
                  let url = navigationAction.request.url,
                  netflixWatchId(from: url) != nil else {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            routeNetflixWatch(url, webView: webView)
        }

        func reloadUi() {
            guard let container = container else { return }
            if let uiUrl = URL(string: "wlapp://app.watchlivo.local/index.html") {
                container.uiWebView.load(URLRequest(url: uiUrl))
            }
            if let chatUrl = URL(string: "wlapp://app.watchlivo.local/chat.html") {
                container.chatWebView.load(URLRequest(url: chatUrl))
            }
        }

        func openDeepLinkRoom(_ rid: String) {
            postToUi(["type": "join_deep_link_room", "roomId": rid])
        }

        private func startTimers() {
            roomSyncTimer?.invalidate()
            roomSyncTimer = Timer.scheduledTimer(withTimeInterval: 1.6, repeats: true) { [weak self] _ in
                guard let self = self, !self.roomId.isEmpty else { return }
                self.pollActiveRoomSync()
            }

            videoPollTimer?.invalidate()
            videoPollTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
                guard let self = self,
                      let c = self.container,
                      c.stageVisible,
                      !self.roomId.isEmpty,
                      self.canControlPlayback() else { return }
                c.platformWebView.evaluateJavaScript("window.__wlGetVideoState && window.__wlGetVideoState()") { [weak self] val, _ in
                    guard let self = self, let dict = val as? [String: Any], (dict["hasVideo"] as? Bool) == true else { return }
                    let paused = (dict["paused"] as? Bool) ?? false
                    let cur = (dict["currentTime"] as? Double) ?? 0
                    let rate = (dict["playbackRate"] as? Double) ?? 1.0
                    let act = paused ? "pause" : "play"
                    self.sendRoomSyncAction(["type": act, "time": cur, "rate": rate])
                }
            }

            camPollTimer?.invalidate()
            camPollTimer = Timer.scheduledTimer(withTimeInterval: 0.065, repeats: true) { [weak self] _ in
                guard let self = self,
                      !self.roomId.isEmpty,
                      self.hasRemoteCamPeers,
                      !self.isPollingCam else { return }
                self.pollCameraRelayFrames()
            }
        }

        private func canControlPlayback() -> Bool {
            if roomId.isEmpty { return true }
            if roomIsHost || roomIsCoHost { return true }
            return roomPlayMode == "cohost" || roomPlayMode == "open"
        }

        private func dispatch(_ obj: [String: Any], to webView: WKWebView?) {
            guard let wv = webView,
                  let data = try? JSONSerialization.data(withJSONObject: obj),
                  let json = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async {
                wv.evaluateJavaScript("window.__wlNativeDispatch && window.__wlNativeDispatch(\(json))", completionHandler: nil)
            }
        }

        private func postToUi(_ obj: [String: Any]) { dispatch(obj, to: container?.uiWebView) }
        private func postToChat(_ obj: [String: Any]) { dispatch(obj, to: container?.chatWebView) }
        private func postToPlatform(_ obj: [String: Any]) { dispatch(obj, to: container?.platformWebView) }

        // MARK: - WKScriptMessageHandler

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let rawStr = message.body as? String,
                  let data = rawStr.data(using: .utf8),
                  let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }

            let cmd = (root["cmd"] as? String) ?? ""
            let reqId = root["reqId"] as? String

            switch message.name {
            case "watchlivoChatBridge":
                handleChatMessage(cmd: cmd, reqId: reqId, root: root)
            case "watchlivoPlayerBridge":
                handlePlayerMessage(cmd: cmd, reqId: reqId, root: root)
            default:
                handleUiMessage(cmd: cmd, reqId: reqId, root: root)
            }
        }

        private func handleUiMessage(cmd: String, reqId: String?, root: [String: Any]) {
            switch cmd {
            case "app_ready":
                if !bridge.pendingRoomId.isNilOrEmpty {
                    let rid = bridge.pendingRoomId ?? ""
                    bridge.pendingRoomId = nil
                    openDeepLinkRoom(rid)
                }

            case "wl_api":
                let path = (root["path"] as? String) ?? "/"
                let method = ((root["method"] as? String) ?? "GET").uppercased()
                let bodyVal = root["body"]
                callWatchlivoApi(method: method, path: path, bodyObj: bodyVal) { [weak self] res in
                    guard let reqId = reqId else { return }
                    self?.postToUi(["type": "rpc_reply", "reqId": reqId, "data": res])
                }

            case "fetch_m3u":
                let target = (root["url"] as? String) ?? ""
                fetchRawText(urlStr: target) { [weak self] ok, txt in
                    guard let reqId = reqId else { return }
                    self?.postToUi(["type": "rpc_reply", "reqId": reqId, "data": ["ok": ok, "text": txt]])
                }

            case "set_auth_session":
                if (root["updateToken"] as? Bool) == true, let tok = root["token"] as? String, !tok.isEmpty {
                    authToken = tok
                }
                if let nm = root["name"] as? String, !nm.isEmpty { userName = nm }
                if let uid = root["uid"] as? String { userUid = uid }

            case "logout_session":
                authToken = ""
                userUid = ""

            case "open_external_url":
                if let u = (root["url"] as? String).flatMap(URL.init(string:)) {
                    if u.absoluteString.contains("google") || u.absoluteString.contains("oauth") {
                        startExternalAuth(url: u)
                    } else {
                        DispatchQueue.main.async { UIApplication.shared.open(u) }
                    }
                }

            case "open_platform":
                let prov = (root["provider"] as? String) ?? "web"
                let urlStr = (root["url"] as? String) ?? ""
                let openChat = (root["openChat"] as? Bool) ?? false
                openPlatform(provider: prov, urlStr: urlStr, openChat: openChat)

            case "open_local_media":
                let streamUrl = normalizeWatchlivoUrl((root["streamUrl"] as? String) ?? "")
                let title = (root["title"] as? String) ?? "Watchlivo Sinema"
                let prov = (root["provider"] as? String) ?? "watchlivo"
                let fromSync = (root["fromRoomSync"] as? Bool) ?? false
                let mediaObj = root["media"] as? [String: Any]
                if !streamUrl.isEmpty || mediaObj != nil {
                    startCatalogPlayback(streamUrl: streamUrl, title: title, provider: prov, mediaObj: mediaObj, fromSync: fromSync)
                }

            case "close_stage":
                catalogLoadSeq += 1
                container?.stageVisible = false
                container?.chatVisible = false
                container?.theaterMode = false
                container?.urlBarExpanded = false
                container?.modalOverlayActive = false
                container?.setNeedsLayout()
                container?.platformWebView.loadHTMLString("", baseURL: nil)
                leaveActiveRoom()

            case "toggle_chat":
                let next = (root["open"] as? Bool) ?? !(container?.chatVisible ?? false)
                container?.chatVisible = next
                container?.setNeedsLayout()
                postToUi(["type": "chat_state", "open": next])

            case "toggle_theater":
                let next = (root["theater"] as? Bool) ?? !(container?.theaterMode ?? false)
                container?.theaterMode = next
                if next {
                    container?.chatVisible = false
                    container?.urlBarExpanded = false
                }
                container?.setNeedsLayout()
                postToUi(["type": "theater_state", "theater": next])
                postToUi(["type": "chat_state", "open": container?.chatVisible ?? false])

            case "toggle_urlbar":
                let next = (root["open"] as? Bool) ?? !(container?.urlBarExpanded ?? false)
                container?.urlBarExpanded = next
                container?.setNeedsLayout()
                postToUi(["type": "urlbar_state", "open": next])

            case "set_modal_overlay":
                container?.modalOverlayActive = (root["active"] as? Bool) ?? false
                container?.setNeedsLayout()

            case "wv_nav":
                let dir = (root["dir"] as? String) ?? ""
                if dir == "back", container?.platformWebView.canGoBack == true { container?.platformWebView.goBack() }
                else if dir == "forward", container?.platformWebView.canGoForward == true { container?.platformWebView.goForward() }
                else if dir == "reload" { container?.platformWebView.reload() }

            case "wv_go":
                var raw = ((root["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !raw.hasPrefix("http://") && !raw.hasPrefix("https://") { raw = "https://" + raw }
                if let u = URL(string: raw) {
                    applyPlatformUserAgent(url: u)
                    container?.platformWebView.load(URLRequest(url: u))
                }

            case "enter_room":
                roomId = (root["roomId"] as? String) ?? ""
                roomTitle = (root["title"] as? String) ?? "Watchlivo Odası"
                roomClientId = (root["clientId"] as? String) ?? ""
                roomClientToken = (root["clientToken"] as? String) ?? ""
                roomSyncToken = (root["syncToken"] as? String) ?? ""
                roomIsHost = (root["isHost"] as? Bool) ?? false
                roomRev = 0
                roomEpoch += 1
                container?.stageVisible = true
                container?.chatVisible = true
                container?.setNeedsLayout()
                if !roomId.isEmpty {
                    postToChat(["type": "room_sync_meta", "roomId": roomId, "title": roomTitle, "isHost": roomIsHost, "connected": true])
                    startWebSocket(roomId: roomId, epoch: roomEpoch)
                    pollActiveRoomSync()
                }

            case "room_sync_action":
                if let pl = root["payload"] as? [String: Any] {
                    sendRoomSyncAction(pl)
                }

            case "leave_room":
                leaveActiveRoom()

            case "toggle_cam":
                camActive = !camActive
                postToUi(["type": "cam_state", "active": camActive])
                postToUi(["type": "cam_set_enabled", "enabled": camActive])
                postToPlatform(["type": "cam_state", "active": camActive])
                sendRoomSyncAction(["type": "voice_state", "inCall": true, "cam": camActive])

            case "cam_self_preview":
                if let b64 = root["b64"] as? String, !b64.isEmpty {
                    selfCamDataUri = "data:image/jpeg;base64," + b64
                    postToPlatform(["type": "cam_self_preview", "name": userName, "dataUri": selfCamDataUri])
                }

            case "cam_frame":
                if let b64 = root["b64"] as? String, !b64.isEmpty, b64.count <= 48000, camActive {
                    selfCamDataUri = "data:image/jpeg;base64," + b64
                    postToPlatform(["type": "cam_self_preview", "name": userName, "dataUri": selfCamDataUri])
                    if !isPostingCam && !roomId.isEmpty && !roomClientId.isEmpty && !roomClientToken.isEmpty {
                        isPostingCam = true
                        camSeq += 1
                        let body: [String: Any] = ["clientId": roomClientId, "clientToken": roomClientToken, "seq": camSeq, "kind": "cam", "mime": "image/jpeg", "b64": b64]
                        callWatchlivoApi(method: "POST", path: "/api/rave/voice-relay/\(roomId)", bodyObj: body) { [weak self] _ in
                            self?.isPostingCam = false
                        }
                    }
                }

            default:
                break
            }
        }

        private func handleChatMessage(cmd: String, reqId: String?, root: [String: Any]) {
            switch cmd {
            case "wl_api":
                let path = (root["path"] as? String) ?? "/"
                let method = ((root["method"] as? String) ?? "GET").uppercased()
                callWatchlivoApi(method: method, path: path, bodyObj: root["body"]) { [weak self] res in
                    guard let reqId = reqId else { return }
                    self?.postToChat(["type": "rpc_reply", "reqId": reqId, "data": res])
                }
            case "chat_send":
                var payload = (root["payload"] as? [String: Any]) ?? root
                payload["type"] = "chat"
                sendRoomSyncAction(payload)
            case "room_sync_action":
                if let pl = root["payload"] as? [String: Any] { sendRoomSyncAction(pl) }
            case "toggle_chat":
                container?.chatVisible = false
                container?.setNeedsLayout()
                postToUi(["type": "chat_state", "open": false])
            default:
                break
            }
        }

        private func handlePlayerMessage(cmd: String, reqId: String?, root: [String: Any]) {
            switch cmd {
            case "player_fetch_sub":
                let u = normalizeWatchlivoUrl((root["url"] as? String) ?? "")
                fetchRawText(urlStr: u) { [weak self] ok, txt in
                    guard let reqId = reqId else { return }
                    self?.postToPlatform(["type": "rpc_reply", "reqId": reqId, "data": ["ok": ok, "text": txt]])
                }
            case "player_close":
                handleUiMessage(cmd: "close_stage", reqId: nil, root: [:])
            case "player_toggle_cam":
                handleUiMessage(cmd: "toggle_cam", reqId: nil, root: [:])
            case "player_switch_episode":
                let s = (root["season"] as? Int) ?? 1
                let e = (root["episode"] as? Int) ?? 1
                let sepUrl = "\(wlOrigin)/api/rave/resolve-catalog?title=\(roomTitle.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")&type=tv&season=\(s)&episode=\(e)&authSatisfied=1"
                startCatalogPlayback(streamUrl: sepUrl, title: roomTitle, provider: activePlatform, mediaObj: nil, fromSync: false)
            default:
                break
            }
        }

        // MARK: - Catalog & Media

        private func openPlatform(provider: String, urlStr: String, openChat: Bool) {
            activePlatform = provider
            container?.stageVisible = true
            container?.chatVisible = openChat
            container?.modalOverlayActive = false
            container?.setNeedsLayout()
            let normalized = normalizeWatchlivoUrl(urlStr)
            if let u = URL(string: normalized) {
                applyPlatformUserAgent(url: u)
                container?.platformWebView.load(URLRequest(url: u))
            }
        }

        private func applyPlatformUserAgent(url: URL) {
            let host = (url.host ?? "").lowercased()
            let isNetflix = host == "netflix.com"
                || host.hasSuffix(".netflix.com")
            container?.platformWebView.customUserAgent = isNetflix ? wlNetflixDesktopUserAgent : nil
        }

        private func startCatalogPlayback(streamUrl: String, title: String, provider: String, mediaObj: [String: Any]?, fromSync: Bool) {
            catalogLoadSeq += 1
            let seq = catalogLoadSeq
            activePlatform = provider
            container?.stageVisible = true
            container?.modalOverlayActive = false
            container?.setNeedsLayout()

            if let pUrl = URL(string: "wlplayer://player.watchlivo.local/local_player.html?catalog=1") {
                container?.platformWebView.load(URLRequest(url: pUrl))
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                guard let self = self, seq == self.catalogLoadSeq else { return }
                self.postToPlatform(["type": "catalog_loading", "title": title, "message": "İçerik hazırlanıyor...", "inRoom": !self.roomId.isEmpty, "canControl": self.canControlPlayback()])
            }

            if streamUrl.contains("/api/rave/resolve-catalog") {
                let path = streamUrl.replacingOccurrences(of: wlOrigin, with: "")
                callWatchlivoApi(method: "GET", path: path, bodyObj: nil) { [weak self] res in
                    guard let self = self, seq == self.catalogLoadSeq,
                          let d = res["data"] as? [String: Any],
                          let primary = (d["url"] as? String), !primary.isEmpty else {
                        self?.postToPlatform(["type": "catalog_error", "message": "Video şu anda yüklenemedi."])
                        return
                    }
                    self.dispatchCatalogInit(seq: seq, resObj: d, streamUrl: self.normalizeWatchlivoUrl(primary), title: title, provider: provider, fromSync: fromSync)
                }
            } else {
                var initObj = mediaObj ?? [:]
                initObj["primaryUrl"] = streamUrl
                if initObj["title"] == nil { initObj["title"] = title }
                if initObj["provider"] == nil { initObj["provider"] = provider }
                dispatchCatalogInit(seq: seq, resObj: initObj, streamUrl: streamUrl, title: title, provider: provider, fromSync: fromSync)
            }
        }

        private func dispatchCatalogInit(seq: Int, resObj: [String: Any], streamUrl: String, title: String, provider: String, fromSync: Bool) {
            guard seq == catalogLoadSeq else { return }
            activeCatalogUrl = streamUrl
            lastSyncedMediaUrl = streamUrl
            var clean = resObj
            clean["primaryUrl"] = streamUrl
            if clean["title"] == nil { clean["title"] = title }
            if clean["provider"] == nil { clean["provider"] = provider }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
                guard let self = self, seq == self.catalogLoadSeq else { return }
                self.postToPlatform(["type": "catalog_init", "resolution": clean, "streamUrl": streamUrl, "inRoom": !self.roomId.isEmpty, "canControl": self.canControlPlayback(), "camActive": self.camActive])
            }
            enrichSubtitlesAndDubs(seq: seq, clean: clean, title: title)
        }

        private func enrichSubtitlesAndDubs(seq: Int, clean: [String: Any], title: String) {
            let tmdbId = (clean["tmdbId"] as? String) ?? ""
            let mtype = (clean["mediaType"] as? String) ?? "movie"
            let encTitle = title.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
            let q = "/api/rave/subtitles?tmdbId=\(tmdbId)&type=\(mtype)&mediaType=\(mtype)&title=\(encTitle)"
            callWatchlivoApi(method: "GET", path: q, bodyObj: nil) { [weak self] res in
                guard let self = self, seq == self.catalogLoadSeq,
                      let d = res["data"] as? [String: Any],
                      let subs = d["subtitleTracks"] as? [[String: Any]], !subs.isEmpty else { return }
                self.postToPlatform(["type": "catalog_tracks_updated", "subtitleTracks": subs])
            }
        }

        // MARK: - Room Sync & WebSocket

        private func pollActiveRoomSync() {
            guard !isSyncingRoom, !roomId.isEmpty else { return }
            isSyncingRoom = true
            let rid = roomId
            let epoch = roomEpoch
            let body: [String: Any] = ["type": "poll", "clientId": roomClientId, "clientToken": roomClientToken, "syncToken": roomSyncToken, "username": userName, "rev": roomRev]
            callWatchlivoApi(method: "POST", path: "/api/rooms/\(rid)/sync", bodyObj: body) { [weak self] res in
                self?.isSyncingRoom = false
                self?.applyRoomSyncResponse(res, expectedEpoch: epoch)
            }
        }

        private func sendRoomSyncAction(_ payload: [String: Any]) {
            guard !roomId.isEmpty else { return }
            let rid = roomId
            let epoch = roomEpoch
            var body = payload
            body["clientId"] = roomClientId
            body["clientToken"] = roomClientToken
            if !roomSyncToken.isEmpty { body["syncToken"] = roomSyncToken }
            callWatchlivoApi(method: "POST", path: "/api/rooms/\(rid)/sync", bodyObj: body) { [weak self] res in
                self?.applyRoomSyncResponse(res, expectedEpoch: epoch)
            }
        }

        private func leaveActiveRoom() {
            let rid = roomId
            roomEpoch += 1
            roomId = ""
            roomClientId = ""
            roomClientToken = ""
            roomSyncToken = ""
            roomRev = 0
            wsTask?.cancel(with: .goingAway, reason: nil)
            wsTask = nil
            wsConnected = false
            if !rid.isEmpty {
                callWatchlivoApi(method: "POST", path: "/api/rooms/\(rid)/sync", bodyObj: ["type": "leave", "clientId": roomClientId, "clientToken": roomClientToken]) { _ in }
            }
        }

        private func clearRoomOnTermination(_ msg: String) {
            roomEpoch += 1
            roomId = ""
            roomClientId = ""
            roomClientToken = ""
            roomSyncToken = ""
            roomRev = 0
            roomIsHost = false
            roomIsCoHost = false
            hasRemoteCamPeers = false
            activeCamPeers.removeAll()
            wsTask?.cancel(with: .goingAway, reason: nil)
            wsTask = nil
            wsConnected = false
            catalogLoadSeq += 1
            DispatchQueue.main.async {
                self.container?.stageVisible = false
                self.container?.chatVisible = false
                self.container?.theaterMode = false
                self.container?.urlBarExpanded = false
                self.container?.modalOverlayActive = false
                self.container?.setNeedsLayout()
                self.container?.platformWebView.loadHTMLString("", baseURL: nil)
            }
            postToUi(["type": "room_closed", "message": msg])
            postToUi(["type": "toast", "text": msg])
            postToChat(["type": "room_reset"])
        }

        private func applyRoomSyncResponse(_ res: [String: Any], expectedEpoch: Int) {
            guard expectedEpoch == roomEpoch, !roomId.isEmpty else { return }
            let status = (res["status"] as? Int) ?? 0
            let data = res["data"] as? [String: Any]
            if status == 410 || status == 404 || (data?["roomClosed"] as? Bool) == true || (data?["roomNotFound"] as? Bool) == true || (data?["kicked"] as? Bool) == true {
                clearRoomOnTermination(status == 404 ? "Oda bulunamadı veya kapandı." : "Oda lider tarafından kapatıldı.")
                return
            }
            guard (res["ok"] as? Bool) == true, let d = data else { return }
            let rm = (d["room"] as? [String: Any]) ?? d
            if let rev = rm["rev"] as? Int { roomRev = rev }
            if let hid = rm["host_id"] as? String { roomIsHost = (hid == roomClientId) }
            if let pm = rm["play_mode"] as? String { roomPlayMode = pm }
            if let vm = rm["voip_mode"] as? String { roomVoipMode = vm }

            if let parts = rm["participants"] as? [[String: Any]] {
                var cams: [String: String] = [:]
                for p in parts {
                    let pid = (p["id"] as? String) ?? ""
                    if !pid.isEmpty, pid != roomClientId, ((p["cam"] as? Bool) == true || (p["screen"] as? Bool) == true) {
                        cams[pid] = (p["name"] as? String) ?? "Katılımcı"
                    }
                }
                activeCamPeers = cams
                hasRemoteCamPeers = !cams.isEmpty
                postToUi(["type": "room_participants_count", "count": parts.count, "roomId": roomId, "participants": parts])
            }
            postToUi(["type": "room_state_sync", "roomId": roomId, "clientId": roomClientId, "isHost": roomIsHost, "isCoHost": roomIsCoHost, "playMode": roomPlayMode, "voipMode": roomVoipMode, "canControl": canControlPlayback(), "data": rm])
            postToChat(["type": "room_state_sync", "roomId": roomId, "clientId": roomClientId, "isHost": roomIsHost, "isCoHost": roomIsCoHost, "voipMode": roomVoipMode, "data": rm])
        }

        private func startWebSocket(roomId: String, epoch: Int) {
            wsTask?.cancel(with: .goingAway, reason: nil)
            guard let url = URL(string: "wss://watchlivo.online/ws/\(roomId)?clientId=\(roomClientId)&clientToken=\(roomClientToken)&device=iOS") else { return }
            let task = URLSession.shared.webSocketTask(with: url)
            wsTask = task
            task.resume()
            listenWs(task: task, epoch: epoch)
        }

        private func listenWs(task: URLSessionWebSocketTask, epoch: Int) {
            task.receive { [weak self] result in
                guard let self = self, epoch == self.roomEpoch else { return }
                switch result {
                case .success(let msg):
                    if case .string(let txt) = msg,
                       let d = txt.data(using: .utf8),
                       let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
                        let tp = (obj["type"] as? String) ?? ""
                        if tp == "room_closed" || (obj["roomClosed"] as? Bool) == true || (obj["kicked"] as? Bool) == true {
                            self.clearRoomOnTermination("Oda lider tarafından kapatıldı.")
                            return
                        }
                        if obj["room"] != nil {
                            self.applyRoomSyncResponse(["ok": true, "status": 200, "data": obj], expectedEpoch: epoch)
                        } else if tp == "chat" || tp == "msg_reacted" || tp == "msg_deleted" || tp == "chat_cleared" || tp == "pin_updated" {
                            self.postToChat(["type": "ws_chat_event", "payload": obj])
                        }
                    }
                    self.listenWs(task: task, epoch: epoch)
                case .failure:
                    self.wsConnected = false
                }
            }
        }

        private func pollCameraRelayFrames() {
            isPollingCam = true
            let q = "/api/rave/voice-relay/\(roomId)?clientId=\(roomClientId)&clientToken=\(roomClientToken)&sinceTs=\(camSinceTs)"
            callWatchlivoApi(method: "GET", path: q, bodyObj: nil) { [weak self] res in
                guard let self = self else { return }
                self.isPollingCam = false
                guard let d = res["data"] as? [String: Any],
                      let pkts = d["packets"] as? [[String: Any]] else { return }
                if self.camSinceTs <= 0, let st = d["serverTime"] as? Double, st > 0 {
                    self.camSinceTs = max(0, st - 1.2)
                }
                var latest: [String: (String, String)] = [:]
                for pkt in pkts {
                    if let ts = pkt["ts"] as? Double, ts > self.camSinceTs { self.camSinceTs = ts }
                    let fid = (pkt["fromId"] as? String) ?? ""
                    if fid.isEmpty || fid == self.roomClientId { continue }
                    let kind = (pkt["kind"] as? String) ?? ""
                    let mime = (pkt["mime"] as? String) ?? "image/jpeg"
                    if kind == "cam" || mime.hasPrefix("image/"), let b64 = pkt["b64"] as? String, !b64.isEmpty {
                        latest[fid] = (mime, b64)
                    }
                }
                if !latest.isEmpty {
                    var script = ""
                    for (fid, val) in latest {
                        let nm = self.activeCamPeers[fid] ?? "Katılımcı"
                        let dataUri = "data:\(val.0);base64,\(val.1)"
                        script += "window.__wlUpdateCamBubble && window.__wlUpdateCamBubble(\(self.jsLit(fid)), \(self.jsLit(nm)), \(self.jsLit(dataUri)), false);"
                    }
                    DispatchQueue.main.async {
                        self.container?.platformWebView.evaluateJavaScript(script, completionHandler: nil)
                    }
                }
            }
        }

        private func jsLit(_ s: String) -> String {
            guard let d = try? JSONSerialization.data(withJSONObject: [s]),
                  let arr = String(data: d, encoding: .utf8),
                  arr.count >= 2 else { return "\"\"" }
            return String(arr.dropFirst().dropLast())
        }

        // MARK: - HTTP Helpers

        private func normalizeWatchlivoUrl(_ raw: String) -> String {
            let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if s.hasPrefix("//") { return "https:" + s }
            if s.hasPrefix("/") { return wlOrigin + s }
            return s
        }

        private func ensureEdgeToken(completion: @escaping (String) -> Void) {
            if !edgeToken.isEmpty && Date().timeIntervalSince(edgeTokenAt) < 1200 {
                completion(edgeToken)
                return
            }
            guard let url = URL(string: wlOrigin + "/") else { completion(""); return }
            URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
                guard let self = self,
                      let data = data,
                      let html = String(data: data, encoding: .utf8),
                      let range = html.range(of: #"wl-edge-token["\s]+content="([^"]+)""#, options: .regularExpression) else {
                    completion(self?.edgeToken ?? "")
                    return
                }
                let sub = String(html[range])
                if let q1 = sub.range(of: "content=\""), let q2 = sub[q1.upperBound...].firstIndex(of: "\"") {
                    let tok = String(sub[q1.upperBound..<q2])
                    self.edgeToken = tok
                    self.edgeTokenAt = Date()
                    completion(tok)
                    return
                }
                completion(self.edgeToken)
            }.resume()
        }

        private func callWatchlivoApi(method: String, path: String, bodyObj: Any?, completion: @escaping ([String: Any]) -> Void) {
            ensureEdgeToken { [weak self] etok in
                guard let self = self else { return }
                let full = path.hasPrefix("http") ? path : (wlOrigin + (path.hasPrefix("/") ? path : "/" + path))
                guard let url = URL(string: full) else {
                    completion(["ok": false, "status": 400, "data": ["error": "Invalid URL"]])
                    return
                }
                var req = URLRequest(url: url)
                req.httpMethod = method
                req.timeoutInterval = 18
                req.setValue(wlOrigin, forHTTPHeaderField: "Origin")
                req.setValue(wlOrigin + "/", forHTTPHeaderField: "Referer")
                if !etok.isEmpty { req.setValue(etok, forHTTPHeaderField: "X-Watchlivo-Token") }
                if !self.authToken.isEmpty { req.setValue("Bearer \(self.authToken)", forHTTPHeaderField: "Authorization") }
                if let b = bodyObj, method != "GET" && method != "HEAD" {
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    req.httpBody = (b as? String)?.data(using: .utf8) ?? (try? JSONSerialization.data(withJSONObject: b))
                }
                URLSession.shared.dataTask(with: req) { data, resp, err in
                    let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                    let parsed = data.flatMap { try? JSONSerialization.jsonObject(with: $0) }
                    let ok = err == nil && status >= 200 && status < 300
                    completion(["ok": ok, "status": status, "data": parsed ?? ["error": err?.localizedDescription ?? "Network error"]])
                }.resume()
            }
        }

        private func fetchRawText(urlStr: String, completion: @escaping (Bool, String) -> Void) {
            guard let url = URL(string: normalizeWatchlivoUrl(urlStr)) else { completion(false, ""); return }
            var req = URLRequest(url: url)
            req.timeoutInterval = 14
            req.setValue(wlOrigin, forHTTPHeaderField: "Origin")
            req.setValue(wlOrigin + "/", forHTTPHeaderField: "Referer")
            URLSession.shared.dataTask(with: req) { data, resp, _ in
                let st = (resp as? HTTPURLResponse)?.statusCode ?? 0
                let txt = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                completion(st >= 200 && st < 300 && !txt.isEmpty, txt)
            }.resume()
        }

        private func startExternalAuth(url: URL) {
            let sess = ASWebAuthenticationSession(url: url, callbackURLScheme: "watchlivo") { [weak self] cbUrl, _ in
                self?.webAuthSession = nil
                if let cb = cbUrl {
                    self?.bridge.handleIncomingURL(cb)
                }
            }
            sess.presentationContextProvider = self
            sess.prefersEphemeralWebBrowserSession = false
            webAuthSession = sess
            sess.start()
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            container?.window ?? UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
                .first { $0.isKeyWindow } ?? ASPresentationAnchor()
        }

        @available(iOS 15.0, *)
        func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
            return .grant
        }
    }
}

private extension Optional where Wrapped == String {
    var isNilOrEmpty: Bool {
        switch self {
        case .some(let s): return s.isEmpty
        case .none: return true
        }
    }
}
