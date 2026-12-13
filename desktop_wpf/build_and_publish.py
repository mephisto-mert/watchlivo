import base64
import hashlib
import io
import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

SRC_DIR = Path(__file__).resolve().parent
UI_SRC = SRC_DIR / 'ui'
INSTALL_DIR = Path(r'C:\Users\pc\Desktop\Watchlivo_Desktop')
ASSETS_SRC = Path(r'C:\Users\pc\Desktop\Rave_Clone\assets\images\media\1x1')
if not ASSETS_SRC.exists():
    ASSETS_SRC = SRC_DIR / 'assets_1x1'
WL_LOGO_SVG = Path(r'C:\Users\pc\Documents\projelerim\watchlivo\static\watchlivo-logo.svg')
WL_ICO_SRC = Path(r'C:\Users\pc\Documents\projelerim\watchlivo-icon.ico')
APP_VERSION = '4.5.5'


def svg_uri(p: Path) -> str:
    return 'data:image/svg+xml;base64,' + base64.b64encode(p.read_bytes()).decode('ascii')


PROVIDERS_META = [
    ('netflix',     'Netflix',       'netflix.svg',     '#e50914', 'drm',   'https://www.netflix.com/browse',    'https://www.netflix.com/login',    True,  False, '4K PlayReady + Widevine DRM'),
    ('disney',      'Disney+',       'disney.svg',      '#113ccf', 'drm',   'https://www.disneyplus.com/home',   'https://www.disneyplus.com/login', True,  False, 'PlayReady + Widevine DRM'),
    ('prime',       'Prime Video',   'prime.svg',       '#00a8e1', 'drm',   'https://www.primevideo.com/',       'https://www.primevideo.com/',      False, False, 'PlayReady + Widevine DRM'),
    ('max',         'Max',           'max.svg',         '#002be7', 'drm',   'https://play.max.com/',             'https://play.max.com/',            False, False, 'PlayReady + Widevine DRM'),
    ('hbo',         'HBO',           'hbo.svg',         '#991eeb', 'drm',   'https://play.max.com/',             'https://play.max.com/',            False, False, 'HBO / Max DRM'),
    ('crunchyroll', 'Crunchyroll',   'crunchyroll.svg', '#f47521', 'drm',   'https://www.crunchyroll.com/',      'https://sso.crunchyroll.com/login',True,  False, 'Anime · Widevine DRM'),
    ('youtube',     'YouTube',       'youtube.svg',     '#ff1744', 'free',  'https://www.youtube.com/',          'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F', False, False, '4K video & canlı yayın'),
    ('twitch',      'Twitch',        'twitch.svg',      '#9146ff', 'free',  'https://www.twitch.tv/',            'https://www.twitch.tv/login',      False, False, 'Canlı yayınlar & sohbet'),
    ('pluto',       'Pluto TV',      'pluto.svg',       '#f5c451', 'free',  'https://pluto.tv/live-tv',          'https://pluto.tv/live-tv',         False, False, 'Ücretsiz canlı kanallar'),
    ('tubi',        'Tubi',          'tubi.svg',        '#fa382f', 'free',  'https://tubitv.com/home',           'https://tubitv.com/login',         False, False, 'Ücretsiz yasal filmler'),
    ('vimeo',       'Vimeo',         'vimeo.svg',       '#1ab7ea', 'free',  'https://vimeo.com/watch',           'https://vimeo.com/log_in',         False, False, '4K bağımsız sinema'),
    ('vk',          'VK Video',      'vk.svg',          '#0077ff', 'free',  'https://vk.com/video',              'https://vk.com/',                  False, False, 'Videolar & yayınlar'),
    ('rutube',      'Rutube',        'rutube.svg',      '#00a1e7', 'free',  'https://rutube.ru/',                'https://rutube.ru/',               False, True,  'Videolar & canlı yayın'),
    ('x',           'X (Twitter)',   'x.svg',           '#e2e8f0', 'free',  'https://x.com/home',                'https://x.com/i/flow/login',       False, False, 'Canlı yayınlar & videolar'),
    ('drive',       'Google Drive',  'drive.svg',       '#0f9d58', 'cloud', 'https://drive.google.com/',         'https://accounts.google.com/ServiceLogin?service=wise&continue=https%3A%2F%2Fdrive.google.com%2F', False, False, 'Kendi Drive video arşivin'),
    ('gphotos',     'Google Photos', 'gphotos.svg',     '#4285f4', 'cloud', 'https://photos.google.com/',        'https://accounts.google.com/ServiceLogin?service=lh2&continue=https%3A%2F%2Fphotos.google.com%2F', False, False, 'Albüm videoların'),
    ('soundcloud',  'SoundCloud',    'soundcloud.svg',  '#ff5500', 'cloud', 'https://soundcloud.com/',           'https://soundcloud.com/signin',    False, True,  'Müzik & DJ setleri'),
    ('karaoke',     'Karaoke',       'karaoke.svg',     '#ff4081', 'cloud', 'https://www.youtube.com/results?search_query=karaoke+lyrics', 'https://www.youtube.com/', False, False, 'Sözlü karaoke odaları'),
    ('web',         'Web Tarayıcı',  'web.svg',         '#10b981', 'cloud', 'https://www.google.com/',           'https://www.google.com/',          False, False, 'Yasal web siteleri'),
]


def build_ui(ui_dst: Path):
    ui_dst.mkdir(parents=True, exist_ok=True)
    player_dst = ui_dst / 'player'
    vendor_dst = player_dst / 'vendor'
    vendor_dst.mkdir(parents=True, exist_ok=True)

    wl_logo = svg_uri(WL_LOGO_SVG)
    providers_json = [
        {
            'id': pid, 'name': name, 'accent': accent, 'cat': cat,
            'homeUrl': hu, 'loginUrl': lu, 'openLoginFirst': lf, 'invertIcon': inv,
            'desc': desc, 'icon': svg_uri(ASSETS_SRC / svg_name),
        }
        for pid, name, svg_name, accent, cat, hu, lu, lf, inv, desc in PROVIDERS_META
    ]

    idx_html = (UI_SRC / 'index.html').read_text(encoding='utf-8')
    idx_html = (
        idx_html
        .replace('__WL_LOGO__', wl_logo)
        .replace('__APP_VER__', APP_VERSION)
        .replace('__PROVIDERS_JSON__', json.dumps(providers_json, ensure_ascii=False))
    )
    (ui_dst / 'index.html').write_text(idx_html, encoding='utf-8')
    shutil.copy2(UI_SRC / 'chat.html', ui_dst / 'chat.html')
    static_dir = Path(r'C:\Users\pc\Documents\projelerim\watchlivo\static')
    for splash_name in ('watchlivo-splash.mp4', 'watchlivo-splash.webm', 'watchlivo-splash-poster.png'):
        sp_src = static_dir / splash_name
        if sp_src.exists():
            shutil.copy2(sp_src, ui_dst / splash_name)
    icons_src = UI_SRC / 'icons'
    icons_dst = ui_dst / 'icons'
    if icons_src.exists():
        icons_dst.mkdir(parents=True, exist_ok=True)
        for png in icons_src.glob('*.png'):
            shutil.copy2(png, icons_dst / png.name)
    shutil.copy2(UI_SRC / 'player' / 'local_player.html', player_dst / 'local_player.html')
    hls_src = UI_SRC / 'vendor' / 'hls.min.js'
    if not hls_src.exists():
        raise FileNotFoundError(f'Missing required vendor script: {hls_src}')
    shutil.copy2(hls_src, vendor_dst / 'hls.min.js')
    android_player = Path(r'C:\Users\pc\Desktop\Watchlivo_Android_Src\app\src\main\assets\app_ui\player\local_player.html')
    if android_player.parent.exists():
        shutil.copy2(UI_SRC / 'player' / 'local_player.html', android_player)
    (ui_dst / 'version.json').write_text(
        json.dumps({'version': APP_VERSION, 'notes': f'Watchlivo Desktop v{APP_VERSION} — Canlı Ses Rölesi, Anlık Senkron, Gelişmiş GIF/Sohbet, OAuth Popup, Yerel/HLS Oynatıcı ve Mobil APK Senkronu'}, ensure_ascii=False, indent=2),
        encoding='utf-8'
    )


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == '--ui-only':
        build_ui(Path(sys.argv[2]).resolve())
        print(f'UI_BUILD_OK={Path(sys.argv[2]).resolve()}')
        return

    if WL_ICO_SRC.exists():
        shutil.copy2(WL_ICO_SRC, SRC_DIR / 'watchlivo.ico')

    out_stage = SRC_DIR / 'publish_out'
    if out_stage.exists():
        shutil.rmtree(out_stage, ignore_errors=True)

    print(f'[1/3] Compiling WatchlivoDesktop v{APP_VERSION}...', flush=True)
    nuget_cache = str(Path.home() / '.nuget' / 'packages')
    r = subprocess.run(
        ['dotnet', 'publish', str(SRC_DIR / 'WatchlivoDesktop.csproj'), '-c', 'Release', '--source', nuget_cache, '-o', str(out_stage)],
        capture_output=True, text=True, encoding='utf-8', errors='replace',
    )
    if r.returncode != 0:
        print('DOTNET BUILD FAILED:\n', r.stdout, '\n', r.stderr)
        sys.exit(1)
    print('[1/3] Build OK!', flush=True)

    subprocess.run(['taskkill', '/F', '/IM', 'WatchlivoDesktop.exe'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(['taskkill', '/F', '/IM', 'RaveDesktop.exe'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    INSTALL_DIR.mkdir(parents=True, exist_ok=True)
    for item in list(INSTALL_DIR.iterdir()):
        if item.name in ('updates', 'Watchlivo.apk'):
            continue
        if item.is_dir():
            shutil.rmtree(item, ignore_errors=True)
        else:
            try:
                item.unlink()
            except Exception as ex:
                print(f'WARN: could not remove {item}: {ex}')

    for item in out_stage.iterdir():
        dst = INSTALL_DIR / item.name
        if item.is_dir():
            shutil.copytree(item, dst, dirs_exist_ok=True)
        else:
            shutil.copy2(item, dst)

    build_ui(INSTALL_DIR / 'app_ui')
    exe_sha = hashlib.sha256((INSTALL_DIR / 'WatchlivoDesktop.exe').read_bytes()).hexdigest()
    print(f'[2/3] Installed WatchlivoDesktop.exe v{APP_VERSION} (SHA-256: {exe_sha[:16]}...) to {INSTALL_DIR}', flush=True)

    # Create clean Watchlivo Desktop shortcut & remove legacy Rave Desktop.lnk
    legacy_lnk = Path(r'C:\Users\pc\Desktop\Rave Desktop.lnk')
    if legacy_lnk.exists():
        try:
            legacy_lnk.unlink()
        except Exception:
            pass

    ps = (
        '$ws = New-Object -ComObject WScript.Shell; '
        '$sc = $ws.CreateShortcut("C:\\Users\\pc\\Desktop\\Watchlivo Desktop.lnk"); '
        '$sc.TargetPath = "C:\\Users\\pc\\Desktop\\Watchlivo_Desktop\\WatchlivoDesktop.exe"; '
        '$sc.WorkingDirectory = "C:\\Users\\pc\\Desktop\\Watchlivo_Desktop"; '
        '$sc.IconLocation = "C:\\Users\\pc\\Desktop\\Watchlivo_Desktop\\watchlivo.ico,0"; '
        '$sc.Description = "Watchlivo Desktop v4.5 — PlayReady + Widevine DRM · Birlikte İzleme Stüdyosu"; '
        '$sc.Save()'
    )
    subprocess.run(['powershell.exe', '-NoProfile', '-Command', ps], check=True)
    print('[3/3] Updated Desktop shortcut: C:\\Users\\pc\\Desktop\\Watchlivo Desktop.lnk')
    print('BUILD_AND_PUBLISH_OK=TRUE')


if __name__ == '__main__':
    main()
