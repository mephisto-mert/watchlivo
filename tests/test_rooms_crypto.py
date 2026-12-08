import io
import os
import sys
import unittest
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("SYNC_SECRET", "test_watchlivo_v349_crypto_secret_32bytes")

import rooms  # noqa: E402
import server  # noqa: E402


class TestRoomsCryptoAndHardening(unittest.TestCase):
    def test_v2_aes_gcm_roundtrip_and_tamper(self):
        enc = rooms._encrypt_pw_hash("hash_abc123", "wl-test-room")
        self.assertTrue(enc.startswith("v2:"), f"Expected v2: AES-GCM prefix, got {enc[:12]}")
        self.assertEqual(rooms._decrypt_pw_hash(enc, "wl-test-room"), "hash_abc123")
        self.assertEqual(rooms._decrypt_pw_hash(enc, "wl-other-room"), "")
        tampered = enc[:-2] + ("AA" if enc[-2:] != "AA" else "BB")
        self.assertEqual(rooms._decrypt_pw_hash(tampered, "wl-test-room"), "")

    def test_play_mode_normalization_and_quickplay_removed(self):
        rm = rooms.new_room("wl-mode-check", name="Mode Check", creator="HostUser", play_mode="free", privacy="public")
        self.assertEqual(rm["playMode"], "cohost")
        rm2 = rooms.new_room("wl-mode-open", name="Open Check", creator="HostUser", play_mode="open", privacy="public")
        self.assertEqual(rm2["playMode"], "cohost")
        src = (ROOT / "rooms.py").read_text(encoding="utf-8")
        self.assertNotIn("quickplay", src)

    def test_inline_snapshot_cap_at_8(self):
        rm = rooms.new_room("wl-snap-cap", name="Snap Cap", creator="HostUser", privacy="private")
        cid = "c_host_snap"
        rm["host_id"] = cid
        rm["participants"][cid] = {"id": cid, "name": "HostUser", "color": "#27DCC8", "muted": True}
        for i in range(12):
            rm["participants"][cid]["_rl"] = {}
            out_obj = {"broadcast": [], "direct": [], "dirty": False}
            rooms._handle_social(
                rm,
                cid,
                {
                    "type": "chat",
                    "text": f"frame {i}",
                    "snapshot": f"data:image/jpeg;base64,/9j/{i:02d}",
                },
                out_obj,
                "HostUser",
                True,
            )
        with_snap = [m for m in rm["chat"] if m.get("snapshot")]
        expired = [m for m in rm["chat"] if m.get("snapshotExpired")]
        self.assertLessEqual(len(with_snap), 8)
        self.assertGreaterEqual(len(expired), 4)

    def test_delete_room_route_registered(self):
        self.assertTrue(hasattr(rooms, "room_info_or_delete"))
        routes = getattr(server.app, "routes", [])
        matching = [
            r for r in routes
            if getattr(r, "path", "") == "/api/rooms/{room_id}" and "DELETE" in (getattr(r, "methods", set()) or set())
        ]
        self.assertTrue(len(matching) >= 1, "DELETE /api/rooms/{room_id} route missing in server.app")


if __name__ == "__main__":
    unittest.main(verbosity=2)
