from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
UI_FILES = (
    ROOT / "ios_app/app_ui/index.html",
    ROOT / "android_gradle_src/app/src/main/assets/app_ui/index.html",
    ROOT / "desktop_wpf/ui/index.html",
)


def test_native_ui_surfaces_share_watchlivo_catalog_flow():
    required = (
        "catalog-panel",
        "catalog-search-inp",
        "data-catalog-type",
        "/api/rave/catalog",
        "/api/rave/seasons",
        "/api/rave/resolve-catalog",
        "open_local_media",
        "function playCatalogItem",
    )
    for path in UI_FILES:
        source = path.read_text(encoding="utf-8")
        for marker in required:
            assert marker in source, f"{path}: missing {marker}"


def test_plain_home_search_uses_catalog_instead_of_youtube_search():
    for path in UI_FILES:
        source = path.read_text(encoding="utf-8")
        assert "state.catalogQuery = q" in source
        assert "document.getElementById('catalog-panel')?.scrollIntoView" in source
        assert "openPlatform('youtube', 'https://www.youtube.com/results?search_query='" not in source
