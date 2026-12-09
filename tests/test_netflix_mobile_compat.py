from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_ios_netflix_webview_uses_desktop_browser_identity():
    source = (ROOT / "ios_app/Sources/WatchlivoStudioShell.swift").read_text(encoding="utf-8")
    assert "wlNetflixDesktopUserAgent" in source
    assert "customUserAgent" in source
    assert "Macintosh" in source
    assert 'host.hasSuffix(".netflix.com")' in source


def test_android_netflix_webview_keeps_desktop_mode():
    source = (ROOT / "android_gradle_src/app/src/main/java/online/watchlivo/app/MainActivity.java").read_text(encoding="utf-8")
    assert "shouldUseDesktopMode" in source
    assert '"netflix".equals(p)' in source
    assert "desktopChromeUa" in source
