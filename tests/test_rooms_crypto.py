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

    def test_photo_190k_accept_and_oversize_reject_and_pin_delete(self):
        rm = rooms.new_room("wl-chat-v350", name="Chat Audit", creator="HostUser", privacy="private", play_mode="leader")
        host_cid = "c_host-v350"
        co_cid = "c_co-v350"
        rm["host_id"] = host_cid
        rm["co_hosts"] = [co_cid]
        rm["voipMode"] = "leader"
        rm["participants"][host_cid] = {"id": host_cid, "name": "HostUser", "color": "#27DCC8", "muted": True}
        rm["participants"][co_cid] = {"id": co_cid, "name": "CoUser", "color": "#38bdf8", "muted": True}

        # 190 KB photo accepted and broadcast
        snap_190 = "data:image/jpeg;base64," + ("A" * 190_000)
        out1 = {"broadcast": [], "direct": [], "dirty": False}
        rooms._handle_social(
            rm, host_cid,
            {"type": "chat", "clientMsgId": "m_ok_190", "text": "", "snapshot": snap_190},
            out1, "HostUser", True,
        )
        self.assertEqual(len(rm["chat"]), 1)
        self.assertEqual(rm["chat"][0]["snapshot"], snap_190)

        # >240 KB photo explicitly rejected
        rm["participants"][host_cid]["_rl"] = {}
        snap_big = "data:image/jpeg;base64," + ("B" * 250_000)
        out2 = {"broadcast": [], "direct": [], "reply": [], "dirty": False}
        rooms._handle_social(
            rm, host_cid,
            {"type": "chat", "clientMsgId": "m_err_250", "text": "", "snapshot": snap_big},
            out2, "HostUser", True,
        )
        self.assertEqual(len(rm["chat"]), 1)
        self.assertTrue(any(d.get("clientMsgId") == "m_err_250" and d.get("type") == "error" for d in out2["reply"]))

        # pin_msg & delete_msg
        out3 = {"broadcast": [], "direct": [], "dirty": False}
        rooms._handle_social(rm, host_cid, {"type": "pin_msg", "text": "Duyuru @Poyraz"}, out3, "HostUser", True)
        self.assertEqual(rm.get("pinnedMessage"), "Duyuru @Poyraz")

        mid = rm["chat"][0]["id"]
        out4 = {"broadcast": [], "direct": [], "dirty": False}
        rooms._handle_social(rm, host_cid, {"type": "delete_msg", "msgId": mid}, out4, "HostUser", True)
        self.assertEqual(len(rm["chat"]), 0)

        # co_hosts allowed when voipMode == "leader"
        out5 = {"broadcast": [], "direct": [], "dirty": False}
        rooms._handle_social(rm, co_cid, {"type": "voice_state", "inCall": True, "muted": False}, out5, "CoUser", False)
        self.assertEqual(rm["participants"][co_cid].get("inCall"), True)

    def test_voice_relay_cam_frame_and_hyphen_cid(self):
        from starlette.testclient import TestClient
        client = TestClient(server.app)
        rid = "wl_relay_test_v350"
        rm = rooms.new_room(rid, name="Relay Test", creator="HostUser", privacy="private")
        cid = "c_cam-peer-1"
        cid2 = "c_cam-peer-2"
        rm["host_id"] = cid
        rm["participants"][cid] = {"id": cid, "name": "CamUser", "color": "#27DCC8", "muted": True}
        rm["participants"][cid2] = {"id": cid2, "name": "ViewerUser", "color": "#fff", "muted": True}
        store_map = rooms.STORE.l1_rooms if hasattr(rooms.STORE, "l1_rooms") else rooms.STORE.rooms
        fb_map = rooms.STORE.fallback.rooms if hasattr(rooms.STORE, "fallback") and hasattr(rooms.STORE.fallback, "rooms") else None
        store_map[rid] = rm
        if fb_map is not None:
            fb_map[rid] = rm
        tok = rooms.sign_client_token(rid, cid)
        tok2 = rooms.sign_client_token(rid, cid2)
        try:
            r_post = client.post(
                f"/api/rave/voice-relay/{rid}",
                json={
                    "clientId": cid,
                    "clientToken": tok,
                    "kind": "cam",
                    "mime": "image/jpeg",
                    "seq": 1,
                    "b64": "AAAA" * 100,
                },
            )
            self.assertEqual(r_post.status_code, 200)
            self.assertEqual(r_post.json().get("ok"), True)

            r_get = client.get(f"/api/rave/voice-relay/{rid}?clientId={cid2}&clientToken={tok2}&sinceTs=0")
            self.assertEqual(r_get.status_code, 200)
            pkts = r_get.json().get("packets", [])
            self.assertTrue(any(p.get("fromId") == cid and p.get("kind") == "cam" for p in pkts))
        finally:
            store_map.pop(rid, None)
            if fb_map is not None:
                fb_map.pop(rid, None)

    def test_delete_room_route_registered(self):
        self.assertTrue(hasattr(rooms, "room_info_or_delete"))
        routes = getattr(server.app, "routes", [])
        matching = [
            r for r in routes
            if getattr(r, "path", "") == "/api/rooms/{room_id}" and "DELETE" in (getattr(r, "methods", set()) or set())
        ]
        self.assertTrue(len(matching) >= 1, "DELETE /api/rooms/{room_id} route missing in server.app")

    def test_persist_audio_note_and_pack_sync_token_expiry(self):
        import social_engine  # noqa: E402

        # Rejects forged/arbitrary voice-note IDs
        self.assertIsNone(social_engine.persist_audio_note({"url": "/api/rave/voice-note/forged_bad_id!"}))
        self.assertIsNone(social_engine.persist_audio_note({"url": "/api/rave/voice-note/etc_passwd"}))

        # Accepts valid edge voice-note ID format (vn_<10..28 chars>)
        valid = social_engine.persist_audio_note({"url": "/api/rave/voice-note/vn_abc123XYZ098", "mime": "audio/wav", "duration": 1.5})
        self.assertIsNotNone(valid)
        self.assertEqual(valid["url"], "/api/rave/voice-note/vn_abc123XYZ098")
        self.assertEqual(valid["id"], "vn_abc123XYZ098")

        # pack_sync_token must tag audioExpired=True when stripping inline dataUrl without url
        rm = rooms.new_room("wl-pack-vn", name="Pack VN", creator="HostUser", privacy="private")
        rm["host_id"] = "c_host_vn"
        ts_now = rooms.now()
        big_du = "data:audio/wav;base64," + ("A" * 20000)
        rm["participants"]["c_host_vn"] = {"id": "c_host_vn", "name": "HostUser", "lastSeen": ts_now}
        rm["chat"] = [{
            "id": "m_pack_1",
            "user": "HostUser",
            "text": "",
            "time": "01:00",
            "ts": ts_now,
            "audioNote": {"dataUrl": big_du, "mime": "audio/wav", "duration": 1.2},
        }]
        rm["events"] = [{
            "type": "chat",
            "ts": ts_now,
            "message": {
                "id": "m_pack_1",
                "user": "HostUser",
                "text": "",
                "audioNote": {"dataUrl": big_du, "mime": "audio/wav", "duration": 1.2},
            },
        }]
        tok = rooms.pack_sync_token(rm)
        import base64, json, zlib
        b64 = tok.split(".", 1)[0]
        unpacked = json.loads(zlib.decompress(base64.urlsafe_b64decode(b64 + "=" * (-len(b64) % 4))).decode())
        self.assertTrue(unpacked["chat"][0]["audioNote"].get("audioExpired"))
        self.assertNotIn("dataUrl", unpacked["chat"][0]["audioNote"])
        self.assertTrue(unpacked["events"][0]["message"]["audioNote"].get("audioExpired"))
        self.assertNotIn("dataUrl", unpacked["events"][0]["message"]["audioNote"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
