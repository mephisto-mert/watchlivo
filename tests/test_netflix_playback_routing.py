from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_ios_netflix_watch_navigation_routes_to_watchlivo_catalog():
    source = (ROOT / "ios_app/Sources/WatchlivoStudioShell.swift").read_text(encoding="utf-8")
    assert "decidePolicyFor navigationAction" in source
    assert "netflixWatchId(from url: URL)" in source
    assert "resolve-catalog" in source
    assert 'URLQueryItem(name: "sourceUrl"' in source
    assert 'provider: "netflix"' in source


def test_android_netflix_watch_navigation_stays_on_native_catalog_player():
    source = (ROOT / "android_gradle_src/app/src/main/java/online/watchlivo/app/MainActivity.java").read_text(encoding="utf-8")
    assert "shouldOverrideUrlLoading" in source
    assert "onPageStarted" in source
    assert "launchCatalogPlayer(\"netflix\"" in source
