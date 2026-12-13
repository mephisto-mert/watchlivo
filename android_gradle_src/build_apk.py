import io
import os
import shutil
import subprocess
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

ANDROID_SRC = Path(__file__).resolve().parent
MAIN_DIR = ANDROID_SRC / 'app' / 'src' / 'main'
RES_DIR = MAIN_DIR / 'res'
ASSETS_UI = MAIN_DIR / 'assets' / 'app_ui'
DESKTOP_UI = Path(r'C:\Users\pc\Desktop\Watchlivo_Desktop\app_ui')
WL_LOGO_SVG = Path(r'C:\Users\pc\Documents\projelerim\watchlivo\static\watchlivo-logo.svg')
OUT_APKS = [
    Path(r'C:\Users\pc\Desktop\Watchlivo_Desktop\Watchlivo.apk'),
    Path(r'C:\Users\pc\Desktop\Watchlivo.apk'),
]

SDK_DIR = Path(r'C:\Users\pc\AppData\Local\Android\Sdk')
BT_DIR = SDK_DIR / 'build-tools' / '35.0.0'
JDK_HOME = Path(r'C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot')

AAPT2 = BT_DIR / 'aapt2.exe'
APKSIGNER = BT_DIR / 'apksigner.bat'
KEYTOOL = JDK_HOME / 'bin' / 'keytool.exe'
KEYSTORE = ANDROID_SRC / 'watchlivo_release.jks'
GRADLEW = ANDROID_SRC / 'gradlew.bat'

ANDROID_BRIDGE_SHIM = """<script>
// Watchlivo Android Native Bridge -> exact window.chrome.webview compatibility shim!
(() => {
  if (window.chrome && window.chrome.webview) return;
  const listeners = [];
  window.__wlNativeDispatch = (data) => {
    const ev = { data };
    for (const fn of listeners) { try { fn(ev); } catch (_) {} }
  };
  window.chrome = window.chrome || {};
  window.chrome.webview = {
    postMessage(obj) {
      try { window.WatchlivoAndroid && window.WatchlivoAndroid.postMessage(JSON.stringify(obj)); } catch (_) {}
    },
    addEventListener(type, fn) {
      if (type === 'message' && typeof fn === 'function') listeners.push(fn);
    }
  };
  // Hide desktop-only window controls (-, [], x, pin) on Android mobile
  const st = document.createElement('style');
  st.textContent = '[data-winctrl], #btn-pin-top { display: none !important; } .topbar { padding: 0 8px !important; } .plat-strip { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; } .rooms-grid, .set-cols { grid-template-columns: 1fr !important; } .cat-shelf-row .catalog-card { flex: 0 0 124px !important; } .catalog-grid { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; gap: 8px !important; } .cat-hero-head { padding-bottom: 10px !important; }';
  document.head.appendChild(st);
})();
</script>
"""


def run(cmd, cwd=None, env=None):
    res = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if res.returncode != 0:
        print('CMD FAILED:', ' '.join(str(x) for x in cmd))
        print(res.stdout)
        print(res.stderr)
        sys.exit(1)
    return res


def generate_launcher_icons():
    svg_txt = WL_LOGO_SVG.read_text(encoding='utf-8')
    sizes = {'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96, 'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192}
    with sync_playwright() as pw:
        br = pw.chromium.launch(headless=True, channel='chrome')
        for folder, sz in sizes.items():
            d = RES_DIR / folder
            d.mkdir(parents=True, exist_ok=True)
            page = br.new_page(viewport={'width': sz, 'height': sz})
            html = (
                f'<!doctype html><html><body style="margin:0;width:{sz}px;height:{sz}px;background:#000;'
                f'border-radius:{int(sz*0.22)}px;display:flex;align-items:center;justify-content:center;">'
                f'<div style="width:{int(sz*0.72)}px;height:{int(sz*0.72)}px;display:flex;align-items:center;justify-content:center;">{svg_txt}</div>'
                '</body></html>'
            )
            page.set_content(html)
            page.screenshot(path=str(d / 'ic_launcher.png'), omit_background=True)
            page.close()
        br.close()


def sync_ui_assets():
    if ASSETS_UI.exists():
        shutil.rmtree(ASSETS_UI)
    shutil.copytree(DESKTOP_UI, ASSETS_UI)
    for html_name in ('index.html', 'chat.html', 'player/local_player.html'):
        p = ASSETS_UI / html_name
        if not p.exists():
            continue
        txt = p.read_text(encoding='utf-8')
        txt = txt.replace('<head>', '<head>\n' + ANDROID_BRIDGE_SHIM, 1)
        p.write_text(txt, encoding='utf-8')


def ensure_keystore():
    if KEYSTORE.exists():
        return
    run([
        str(KEYTOOL), '-genkeypair', '-v',
        '-keystore', str(KEYSTORE),
        '-storepass', 'watchlivo2026',
        '-keypass', 'watchlivo2026',
        '-alias', 'watchlivo',
        '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
        '-dname', 'CN=Watchlivo, OU=Mobile, O=Watchlivo, L=Istanbul, C=TR'
    ])


def main():
    print('[1/3] Generating launcher icons & syncing Watchlivo v4.4.1 UI assets...')
    generate_launcher_icons()
    sync_ui_assets()
    ensure_keystore()

    print('[2/3] Building signed release APK via Gradle (Android Studio compatible)...')
    env = os.environ.copy()
    env['JAVA_HOME'] = str(JDK_HOME)
    env['ANDROID_HOME'] = str(SDK_DIR)
    if KEYSTORE.exists():
        env.setdefault('WATCHLIVO_RELEASE_KEYSTORE_PATH', str(KEYSTORE))
        env.setdefault('WATCHLIVO_RELEASE_KEYSTORE_PASS', 'watchlivo2026')
        env.setdefault('WATCHLIVO_RELEASE_KEY_ALIAS', 'watchlivo')
        env.setdefault('WATCHLIVO_RELEASE_KEY_PASS', 'watchlivo2026')
    run([str(GRADLEW), 'assembleRelease', '--no-daemon'], cwd=str(ANDROID_SRC), env=env)

    signed_apk = ANDROID_SRC / 'app' / 'build' / 'outputs' / 'apk' / 'release' / 'app-release.apk'
    if not signed_apk.exists():
        print('ERROR: Gradle release APK not found at', signed_apk)
        sys.exit(1)

    print('[3/3] Verifying APK signature & badging...')
    v = run([str(APKSIGNER), 'verify', '--print-certs', str(signed_apk)])
    print(v.stdout.strip())
    b = run([str(AAPT2), 'dump', 'badging', str(signed_apk)])
    for line in b.stdout.splitlines()[:4]:
        print('  ', line)

    for out_p in OUT_APKS:
        out_p.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(signed_apk, out_p)
        print(f'INSTALLED_APK={out_p} ({out_p.stat().st_size:,} bytes)')

    print('ANDROID_APK_BUILD_OK=TRUE')


if __name__ == '__main__':
    main()
