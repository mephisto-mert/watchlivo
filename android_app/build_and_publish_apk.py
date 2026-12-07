import argparse
import datetime
import hashlib
import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import winreg
import zipfile

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8", errors="replace")

PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.dirname(PROJECT_DIR)
DEFAULT_KEYSTORE_PATH = r"c:\Users\pc\Documents\projelerim\watchlivo_native_apk\watchlivo.keystore"
SDK_DIR = os.path.expandvars(r"%LOCALAPPDATA%\Android\Sdk")
BUILD_TOOLS_DIR = os.path.join(SDK_DIR, "build-tools", "34.0.0")
ANDROID_JAR = os.path.join(SDK_DIR, "platforms", "android-34", "android.jar")

AAPT2 = os.path.join(BUILD_TOOLS_DIR, "aapt2.exe")
D8_BAT = os.path.join(BUILD_TOOLS_DIR, "d8.bat")
ZIPALIGN = os.path.join(BUILD_TOOLS_DIR, "zipalign.exe")
APKSIGNER_BAT = os.path.join(BUILD_TOOLS_DIR, "apksigner.bat")


def get_env_secret(name: str) -> str:
    val = (os.environ.get(name) or "").strip()
    if val:
        return val
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Environment") as k:
            v, _ = winreg.QueryValueEx(k, name)
            return str(v or "").strip()
    except OSError:
        return ""


def run_cmd(cmd, cwd=PROJECT_DIR, use_shell=False, env=None):
    res = subprocess.run(cmd, cwd=cwd, shell=use_shell, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.stdout and res.stdout.strip():
        print(res.stdout.strip())
    if res.returncode != 0:
        if res.stderr and res.stderr.strip():
            print("STDERR:", res.stderr.strip())
        raise RuntimeError(f"Command failed ({res.returncode})")
    return res


def strip_jdk21_method_parameters(class_bytes: bytes) -> bytes:
    if class_bytes[:4] != b"\xca\xfe\xba\xbe":
        return class_bytes
    pos = 8
    cp_count = struct.unpack_from(">H", class_bytes, pos)[0]
    pos += 2
    cp_utf8 = {}
    i = 1
    while i < cp_count:
        tag = class_bytes[pos]
        pos += 1
        if tag == 1:
            ln = struct.unpack_from(">H", class_bytes, pos)[0]
            pos += 2
            cp_utf8[i] = class_bytes[pos:pos + ln].decode("utf-8", errors="replace")
            pos += ln
        elif tag in (7, 8, 16, 19, 20):
            pos += 2
        elif tag in (3, 4, 9, 10, 11, 12, 17, 18):
            pos += 4
        elif tag in (5, 6):
            pos += 8
            i += 1
        elif tag == 15:
            pos += 3
        else:
            return class_bytes
        i += 1
    pos += 6
    if_count = struct.unpack_from(">H", class_bytes, pos)[0]
    pos += 2 + 2 * if_count
    f_count = struct.unpack_from(">H", class_bytes, pos)[0]
    pos += 2
    for _ in range(f_count):
        pos += 6
        ac = struct.unpack_from(">H", class_bytes, pos)[0]
        pos += 2
        for _ in range(ac):
            pos += 2
            aln = struct.unpack_from(">I", class_bytes, pos)[0]
            pos += 4 + aln
    out = bytearray(class_bytes[:pos])
    m_count = struct.unpack_from(">H", class_bytes, pos)[0]
    pos += 2
    out.extend(struct.pack(">H", m_count))
    for _ in range(m_count):
        out.extend(class_bytes[pos:pos + 6])
        pos += 6
        ac = struct.unpack_from(">H", class_bytes, pos)[0]
        pos += 2
        kept = []
        for _ in range(ac):
            a_start = pos
            name_idx = struct.unpack_from(">H", class_bytes, pos)[0]
            aln = struct.unpack_from(">I", class_bytes, pos + 2)[0]
            pos += 6 + aln
            if cp_utf8.get(name_idx) != "MethodParameters":
                kept.append(class_bytes[a_start:pos])
        out.extend(struct.pack(">H", len(kept)))
        for ka in kept:
            out.extend(ka)
    out.extend(class_bytes[pos:])
    return bytes(out)


def read_or_bump_manifest(bump: bool):
    manifest_path = os.path.join(PROJECT_DIR, "AndroidManifest.xml")
    with open(manifest_path, "r", encoding="utf-8") as f:
        xml = f.read()
    mc = re.search(r'android:versionCode="(\d+)"', xml)
    mn = re.search(r'android:versionName="([^"]+)"', xml)
    ver_code = int(mc.group(1)) if mc else 20
    ver_name = mn.group(1) if mn else "2.0.0"

    if bump:
        ver_code += 1
        parts = [int(x) if x.isdigit() else 0 for x in ver_name.split(".")]
        while len(parts) < 3:
            parts.append(0)
        parts[2] += 1
        ver_name = f"{parts[0]}.{parts[1]}.{parts[2]}"
        xml = re.sub(r'android:versionCode="\d+"', f'android:versionCode="{ver_code}"', xml)
        xml = re.sub(r'android:versionName="[^"]+"', f'android:versionName="{ver_name}"', xml)
        with open(manifest_path, "w", encoding="utf-8") as f:
            f.write(xml)
        print(f"[+] Bumped version -> versionCode={ver_code}, versionName={ver_name}")

    return ver_code, ver_name


def build_and_publish(bump: bool = False, changelog: str = "", deploy: bool = False):
    os.chdir(PROJECT_DIR)
    ver_code, ver_name = read_or_bump_manifest(bump)

    build_dir = os.path.join(PROJECT_DIR, "build")
    if os.path.exists(build_dir):
        shutil.rmtree(build_dir)
    gen_dir = os.path.join(build_dir, "gen")
    classes_dir = os.path.join(build_dir, "classes")
    dex_dir = os.path.join(build_dir, "dex")
    for d in (gen_dir, classes_dir, dex_dir):
        os.makedirs(d, exist_ok=True)

    compiled_res = os.path.join(build_dir, "resources.zip")
    linked_apk = os.path.join(build_dir, "app-linked.apk")
    unaligned_apk = os.path.join(build_dir, "app-unaligned.apk")
    aligned_apk = os.path.join(build_dir, "app-aligned.apk")
    final_apk = os.path.join(PROJECT_DIR, "Watchlivo-v2.0.apk")

    print("[1/7] Compiling Android resources (aapt2)...")
    run_cmd([AAPT2, "compile", "--dir", "res", "-o", compiled_res])

    print("[2/7] Linking manifest & resources...")
    run_cmd([
        AAPT2, "link",
        "-I", ANDROID_JAR,
        "--min-sdk-version", "21",
        "--target-sdk-version", "34",
        "--version-code", str(ver_code),
        "--version-name", ver_name,
        "--manifest", "AndroidManifest.xml",
        "--java", gen_dir,
        "-o", linked_apk,
        compiled_res,
        "--auto-add-overlay",
    ])

    print("[3/7] Compiling pure native Java sources (javac)...")
    java_files = []
    for root, _, files in os.walk(os.path.join(PROJECT_DIR, "src")):
        for fn in files:
            if fn.endswith(".java"):
                java_files.append(os.path.join(root, fn))
    for root, _, files in os.walk(gen_dir):
        for fn in files:
            if fn.endswith(".java"):
                java_files.append(os.path.join(root, fn))

    src_list = os.path.join(build_dir, "sources.txt")
    with open(src_list, "w", encoding="utf-8") as sf:
        for jf in java_files:
            sf.write(jf + "\n")

    run_cmd([
        "javac",
        "-encoding", "UTF-8",
        "-g:none",
        "-source", "11",
        "-target", "11",
        "-cp", ANDROID_JAR,
        "-d", classes_dir,
        f"@{src_list}",
    ])

    print("[4/7] Sanitizing JDK 21 MethodParameters & compiling Dalvik bytecode (d8)...")
    d8_jar = os.path.join(BUILD_TOOLS_DIR, "lib", "d8.jar")
    class_files = []
    for root, _, files in os.walk(classes_dir):
        for fn in files:
            if fn.endswith(".class"):
                cp_path = os.path.join(root, fn)
                with open(cp_path, "rb") as cf:
                    raw_cb = cf.read()
                cleaned_cb = strip_jdk21_method_parameters(raw_cb)
                if cleaned_cb != raw_cb:
                    with open(cp_path, "wb") as cf:
                        cf.write(cleaned_cb)
                class_files.append(cp_path)
    run_cmd(["java", "-cp", d8_jar, "com.android.tools.r8.D8", "--min-api", "21", "--output", dex_dir, "--lib", ANDROID_JAR] + class_files, use_shell=False)

    print("[5/7] Packaging classes.dex & aligning APK (zipalign)...")
    shutil.copyfile(linked_apk, unaligned_apk)
    with zipfile.ZipFile(unaligned_apk, "a", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.write(os.path.join(dex_dir, "classes.dex"), "classes.dex")
    run_cmd([ZIPALIGN, "-p", "4", unaligned_apk, aligned_apk])

    print("[6/7] Signing APK with release keystore (v1+v2+v3)...")
    store_pass = get_env_secret("WATCHLIVO_KEYSTORE_PASS")
    key_pass = get_env_secret("WATCHLIVO_KEY_PASS") or store_pass
    if not store_pass:
        raise RuntimeError("WATCHLIVO_KEYSTORE_PASS bulunamadi!")
    keystore = (os.environ.get("WATCHLIVO_KEYSTORE_PATH") or "").strip() or os.path.join(PROJECT_DIR, "watchlivo.keystore")
    if not os.path.exists(keystore):
        keystore = DEFAULT_KEYSTORE_PATH
    if not os.path.exists(keystore):
        raise RuntimeError(f"Keystore bulunamadi: {keystore}")
    sign_env = os.environ.copy()
    sign_env["WATCHLIVO_KEYSTORE_PASS"] = store_pass
    sign_env["WATCHLIVO_KEY_PASS"] = key_pass
    if os.path.exists(final_apk):
        os.remove(final_apk)
    run_cmd([
        APKSIGNER_BAT, "sign",
        "--ks", keystore,
        "--ks-pass", "env:WATCHLIVO_KEYSTORE_PASS",
        "--key-pass", "env:WATCHLIVO_KEY_PASS",
        "--v1-signing-enabled", "true",
        "--v2-signing-enabled", "true",
        "--v3-signing-enabled", "true",
        "--out", final_apk,
        aligned_apk,
    ], use_shell=True, env=sign_env)

    print("[7/7] Verifying signature, ZIP magic header & syncing web static metadata...")
    run_cmd([APKSIGNER_BAT, "verify", "--verbose", final_apk], use_shell=True)
    with open(final_apk, "rb") as f:
        apk_bytes = f.read()
    if apk_bytes[:4] != b"PK\x03\x04":
        raise RuntimeError("Gecersiz APK basligi!")
    sha256_hex = hashlib.sha256(apk_bytes).hexdigest()
    size_bytes = len(apk_bytes)

    web_static_v2 = os.path.join(WEB_DIR, "static", "Watchlivo-v2.0.apk")
    os.makedirs(os.path.dirname(web_static_v2), exist_ok=True)
    shutil.copyfile(final_apk, web_static_v2)

    version_meta = {
        "ok": True,
        "packageName": "online.watchlivo.app",
        "versionCode": ver_code,
        "versionName": ver_name,
        "apkUrl": "https://watchlivo.online/download/Watchlivo-v2.0.apk",
        "fallbackUrl": "https://watchlivo.online/static/Watchlivo-v2.0.apk",
        "sha256": sha256_hex,
        "sizeBytes": size_bytes,
        "mandatory": True,
        "autoInstall": True,
        "publishedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "changelog": changelog or f"Watchlivo Native v{ver_name} — Donanım hızlandırmalı oynatıcı, otomatik PiP ve Rave.io tarzı canlı otomatik güncelleme.",
    }
    meta_path = os.path.join(WEB_DIR, "app_version.json")
    static_meta_path = os.path.join(WEB_DIR, "static", "app_version.json")
    for p in (meta_path, static_meta_path):
        with open(p, "w", encoding="utf-8") as mf:
            json.dump(version_meta, mf, ensure_ascii=False, indent=2)

    print(f"\n[OK] Watchlivo-v2.0.apk Hazir! Surum: v{ver_name} (code={ver_code}) | Boyut: {size_bytes:,} byte | SHA256: {sha256_hex}")
    if deploy:
        print("[DEPLOY] Cloudflare Edge deploy + QA baslatiliyor (node scripts/deploy.mjs --qa)...")
        run_cmd("node scripts/deploy.mjs --qa", cwd=WEB_DIR, use_shell=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bump", action="store_true", help="versionCode ve versionName degerini otomatik +1 artir")
    ap.add_argument("--deploy", action="store_true", help="Derleme sonrasi watchlivo.online uzerine canli yayinla")
    ap.add_argument("--notes", default="", help="Surum notu")
    args = ap.parse_args()
    build_and_publish(bump=args.bump, changelog=args.notes, deploy=args.deploy)
