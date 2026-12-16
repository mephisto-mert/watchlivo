package online.watchlivo.app;

import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.util.Iterator;
import java.util.Locale;
import java.util.UUID;

/**
 * Converts a Netflix MSL licensedManifest JSON object into a valid MPEG-DASH (.mpd) XML string
 * ready for Media3 ExoPlayer's DashManifestParser + Widevine DefaultDrmSessionManager.
 */
public final class NetflixDashBuilder {
    private NetflixDashBuilder() {}

    public static String buildMpdXml(JSONObject manifest) throws Exception {
        long durationMs = Math.max(1000L, manifest.optLong("duration", 0L));
        double durationSec = durationMs / 1000.0;
        String durStr = String.format(Locale.US, "PT%.2fS", durationSec);
        String movieId = String.valueOf(manifest.optLong("movieId", 0L));

        StringBuilder sb = new StringBuilder(16384);
        sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
        sb.append("<MPD xmlns=\"urn:mpeg:dash:schema:mpd:2011\" xmlns:cenc=\"urn:mpeg:cenc:2013\" ");
        sb.append("type=\"static\" profiles=\"urn:mpeg:dash:profile:isoff-on-demand:2011\" ");
        sb.append("minBufferTime=\"PT2.00S\" mediaPresentationDuration=\"").append(durStr).append("\">");
        sb.append("<Period id=\"").append(xmlEsc(movieId)).append("\" start=\"PT0.00S\" duration=\"").append(durStr).append("\">");

        int adaptId = 0;

        // 1. Video tracks (prefer single compatible codec family — H.264 first — so Widevine uses one consistent DRM session)
        JSONArray videoTracks = manifest.optJSONArray("video_tracks");
        if (videoTracks != null) {
            boolean hasH264 = false;
            for (int i = 0; i < videoTracks.length(); i++) {
                JSONObject vt = videoTracks.optJSONObject(i);
                if (vt == null) continue;
                String vp = vt.optString("profile", "").toLowerCase(Locale.ROOT);
                JSONArray sts = vt.optJSONArray("streams");
                if (vp.contains("h264") && sts != null && sts.length() > 0) {
                    for (int j = 0; j < sts.length(); j++) {
                        JSONObject st = sts.optJSONObject(j);
                        if (st != null && hasAnyHttpUrl(st.optJSONArray("urls"))) {
                            hasH264 = true;
                            break;
                        }
                    }
                    if (hasH264) break;
                }
            }
            for (int i = 0; i < videoTracks.length(); i++) {
                JSONObject vt = videoTracks.optJSONObject(i);
                if (vt == null) continue;
                String vProfile = vt.optString("profile", "");
                if (hasH264 && !vProfile.toLowerCase(Locale.ROOT).contains("h264")) continue;
                JSONArray streams = vt.optJSONArray("streams");
                if (streams == null || streams.length() == 0) continue;

                boolean hasDrm = vt.optBoolean("hasDrmStreams", false);
                JSONObject drmHdr = vt.optJSONObject("drmHeader");
                String pssh = drmHdr != null ? drmHdr.optString("bytes", "") : "";
                String keyIdB64 = drmHdr != null ? drmHdr.optString("keyId", "") : "";

                sb.append("<AdaptationSet id=\"").append(adaptId++).append("\" mimeType=\"video/mp4\" contentType=\"video\" segmentAlignment=\"true\">");
                if (hasDrm || !pssh.isEmpty()) {
                    appendContentProtection(sb, pssh, keyIdB64, vProfile.contains("av1") ? "cbcs" : "cenc");
                }

                for (int j = 0; j < streams.length(); j++) {
                    JSONObject st = streams.optJSONObject(j);
                    if (st == null) continue;
                    if (st.has("isDrm") && st.optBoolean("isDrm", false) != hasDrm) continue;
                    JSONArray urlsArr = st.optJSONArray("urls");
                    if (!hasAnyHttpUrl(urlsArr)) continue;

                    String repId = st.optString("downloadable_id", "v_" + i + "_" + j);
                    int w = st.optInt("res_w", 1280);
                    int h = st.optInt("res_h", 720);
                    long bw = Math.max(100000L, st.optLong("bitrate", 1000L) * 1024L);
                    String cp = st.optString("content_profile", vProfile);
                    String codecs = mapVideoCodec(cp);
                    int fpsVal = st.optInt("framerate_value", 24000);
                    int fpsScale = st.optInt("framerate_scale", 1001);

                    sb.append("<Representation id=\"").append(xmlEsc(repId))
                      .append("\" mimeType=\"video/mp4\" codecs=\"").append(xmlEsc(codecs))
                      .append("\" width=\"").append(w).append("\" height=\"").append(h)
                      .append("\" bandwidth=\"").append(bw)
                      .append("\" frameRate=\"").append(fpsVal).append('/').append(fpsScale).append("\">");
                    appendBaseUrls(sb, urlsArr);
                    appendSegmentBase(sb, st, fpsVal, fpsScale);
                    sb.append("</Representation>");
                }
                sb.append("</AdaptationSet>");
            }
        }

        // 2. Audio tracks
        JSONArray audioTracks = manifest.optJSONArray("audio_tracks");
        if (audioTracks != null) {
            for (int i = 0; i < audioTracks.length(); i++) {
                JSONObject at = audioTracks.optJSONObject(i);
                if (at == null) continue;
                JSONArray streams = at.optJSONArray("streams");
                if (streams == null || streams.length() == 0) continue;

                String lang = at.optString("language", "und");
                boolean isAssistive = "ASSISTIVE".equalsIgnoreCase(at.optString("trackType", ""));
                boolean isNative = at.optBoolean("isNative", false);
                boolean hasDrm = at.optBoolean("hasDrmStreams", false);
                JSONObject drmHdr = at.optJSONObject("drmHeader");
                String pssh = drmHdr != null ? drmHdr.optString("bytes", "") : "";
                String keyIdB64 = drmHdr != null ? drmHdr.optString("keyId", "") : "";

                sb.append("<AdaptationSet id=\"").append(adaptId++).append("\" mimeType=\"audio/mp4\" contentType=\"audio\" lang=\"")
                  .append(xmlEsc(lang)).append("\" segmentAlignment=\"true\">");
                if (isNative) {
                    sb.append("<Role schemeIdUri=\"urn:mpeg:dash:role:2011\" value=\"main\"/>");
                } else if (isAssistive) {
                    sb.append("<Role schemeIdUri=\"urn:mpeg:dash:role:2011\" value=\"description\"/>");
                }
                if (hasDrm && !pssh.isEmpty()) {
                    appendContentProtection(sb, pssh, keyIdB64, "cenc");
                }

                for (int j = 0; j < streams.length(); j++) {
                    JSONObject st = streams.optJSONObject(j);
                    if (st == null) continue;
                    JSONArray urlsArr = st.optJSONArray("urls");
                    if (!hasAnyHttpUrl(urlsArr)) continue;

                    String repId = st.optString("downloadable_id", "a_" + i + "_" + j);
                    long bw = Math.max(32000L, st.optLong("bitrate", 128L) * 1024L);
                    String cp = st.optString("content_profile", at.optString("profile", ""));
                    String codecs = (cp.contains("ddplus") || cp.contains("dd-")) ? "ec-3" : "mp4a.40.5";
                    String chStr = mapAudioChannels(st.optString("channels", at.optString("channels", "2.0")));

                    sb.append("<Representation id=\"").append(xmlEsc(repId))
                      .append("\" mimeType=\"audio/mp4\" codecs=\"").append(xmlEsc(codecs))
                      .append("\" bandwidth=\"").append(bw).append("\">");
                    sb.append("<AudioChannelConfiguration schemeIdUri=\"urn:mpeg:dash:23003:3:audio_channel_configuration:2011\" value=\"")
                      .append(chStr).append("\"/>");
                    appendBaseUrls(sb, urlsArr);
                    appendSegmentBase(sb, st, 0, 0);
                    sb.append("</Representation>");
                }
                sb.append("</AdaptationSet>");
            }
        }

        // 3. Subtitle / TimedText tracks (WebVTT / TTML)
        JSONArray textTracks = manifest.optJSONArray("timedtexttracks");
        if (textTracks != null) {
            for (int i = 0; i < textTracks.length(); i++) {
                JSONObject tt = textTracks.optJSONObject(i);
                if (tt == null || tt.optBoolean("isNoneTrack", false)) continue;
                JSONObject ttDl = tt.optJSONObject("ttDownloadables");
                if (ttDl == null) continue;

                String chosenProfile = "";
                if (ttDl.has("webvtt-lssdh-ios8")) chosenProfile = "webvtt-lssdh-ios8";
                else if (ttDl.has("simplesdh")) chosenProfile = "simplesdh";
                else {
                    Iterator<String> it = ttDl.keys();
                    if (it.hasNext()) chosenProfile = it.next();
                }
                if (chosenProfile.isEmpty()) continue;

                JSONObject dlObj = ttDl.optJSONObject(chosenProfile);
                if (dlObj == null) continue;
                String subUrl = pickFirstUrl(dlObj.optJSONArray("urls"));
                if (subUrl.isEmpty()) {
                    JSONObject dlUrls = dlObj.optJSONObject("downloadUrls");
                    if (dlUrls != null) {
                        Iterator<String> it = dlUrls.keys();
                        if (it.hasNext()) subUrl = dlUrls.optString(it.next(), "");
                    }
                }
                if (subUrl.isEmpty()) continue;

                boolean isVtt = chosenProfile.contains("webvtt");
                String lang = tt.optString("language", "und");
                boolean isForced = tt.optBoolean("isForcedNarrative", false);
                String mime = isVtt ? "text/vtt" : "application/ttml+xml";
                String repId = "t_" + i + "_" + lang;

                sb.append("<AdaptationSet id=\"").append(adaptId++).append("\" mimeType=\"").append(mime)
                  .append("\" contentType=\"text\" lang=\"").append(xmlEsc(lang)).append("\">");
                sb.append("<Role schemeIdUri=\"urn:mpeg:dash:role:2011\" value=\"")
                  .append(isForced ? "forced-subtitle" : "subtitle").append("\"/>");
                sb.append("<Representation id=\"").append(xmlEsc(repId)).append("\" bandwidth=\"1024\">");
                sb.append("<BaseURL>").append(xmlEsc(subUrl)).append("</BaseURL>");
                sb.append("</Representation>");
                sb.append("</AdaptationSet>");
            }
        }

        sb.append("</Period></MPD>");
        return sb.toString();
    }

    private static void appendContentProtection(StringBuilder sb, String psshB64, String keyIdB64, String schemeVal) {
        if (keyIdB64 != null && !keyIdB64.isEmpty()) {
            try {
                byte[] kb = Base64.decode(keyIdB64, Base64.DEFAULT);
                if (kb.length == 16) {
                    ByteBuffer bb = ByteBuffer.wrap(kb);
                    UUID kidUuid = new UUID(bb.getLong(), bb.getLong());
                    sb.append("<ContentProtection schemeIdUri=\"urn:mpeg:dash:mp4protection:2011\" value=\"")
                      .append(schemeVal).append("\" cenc:default_KID=\"").append(kidUuid.toString()).append("\"/>");
                }
            } catch (Throwable ignored) {}
        }
        sb.append("<ContentProtection schemeIdUri=\"urn:uuid:EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED\" value=\"widevine\">");
        if (psshB64 != null && !psshB64.isEmpty()) {
            sb.append("<cenc:pssh>").append(xmlEsc(psshB64)).append("</cenc:pssh>");
        }
        sb.append("</ContentProtection>");
    }

    private static void appendSegmentBase(StringBuilder sb, JSONObject st, int fpsVal, int fpsScale) {
        JSONObject sidx = st.optJSONObject("sidx");
        if (sidx == null) return;
        long offset = sidx.optLong("offset", -1);
        long size = sidx.optLong("size", -1);
        if (offset <= 0 || size <= 0) return;
        long endOffset = offset + size - 1;
        sb.append("<SegmentBase indexRange=\"").append(offset).append('-').append(endOffset).append("\" indexRangeExact=\"true\"");
        if (fpsVal > 0 && fpsScale > 0) {
            long ts = 1000L * fpsVal * fpsScale;
            if (ts > 0) sb.append(" timescale=\"").append(ts).append("\"");
        }
        sb.append("><Initialization range=\"0-").append(offset - 1).append("\"/></SegmentBase>");
    }

    private static boolean hasAnyHttpUrl(JSONArray urls) {
        return !pickFirstUrl(urls).isEmpty();
    }

    private static void appendBaseUrls(StringBuilder sb, JSONArray urls) {
        if (urls == null || urls.length() == 0) return;
        int written = 0;
        for (int i = 0; i < urls.length() && written < 4; i++) {
            JSONObject u = urls.optJSONObject(i);
            if (u != null) {
                String s = u.optString("url", "");
                if (s.startsWith("http")) {
                    sb.append("<BaseURL>").append(xmlEsc(s)).append("</BaseURL>");
                    written++;
                }
            }
        }
    }

    private static String pickFirstUrl(JSONArray urls) {
        if (urls == null || urls.length() == 0) return "";
        for (int i = 0; i < urls.length(); i++) {
            JSONObject u = urls.optJSONObject(i);
            if (u != null) {
                String s = u.optString("url", "");
                if (s.startsWith("http")) return s;
            }
        }
        return "";
    }

    private static String mapVideoCodec(String cp) {
        String c = cp != null ? cp.toLowerCase(Locale.ROOT) : "";
        if (c.startsWith("hevc-dv")) return "dvhe.05.07";
        if (c.startsWith("hevc")) return "hvc1.1.6.L120.90";
        if (c.startsWith("vp9")) return "vp09.00.40.08";
        if (c.contains("av1")) return "av01.0.08M.08";
        if (c.contains("h264hpl")) return "avc1.640028";
        return "avc1.4D401F";
    }

    private static String mapAudioChannels(String ch) {
        if ("1.0".equals(ch)) return "1";
        if ("5.1".equals(ch)) return "6";
        if ("7.1".equals(ch)) return "8";
        return "2";
    }

    private static String xmlEsc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;");
    }
}
