package app.reel.android.web

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The web app ↔ [CastBridge] messages (#485). */
class CastProtocolTest {
    private val load = """
        {"op":"load","id":7,"media":{
          "url":"https://reel.example.com/api/v1/playback/abc/master.m3u8?sig=1",
          "contentType":"application/vnd.apple.mpegurl","fmp4":true,"live":false,"start":125.5,
          "title":"Dune","subtitle":"2021","images":["https://reel.example.com/art/1.jpg","javascript:alert(1)"],
          "tracks":[{"id":1003,"url":"https://reel.example.com/subs/3.vtt","name":"English","language":"en"}],
          "activeTrack":1003}}
    """.trimIndent()

    @Test
    fun `parses a load with tracks and drops non-web images`() {
        val c = CastProtocol.parse(load) as CastCommand.Load
        assertEquals(7, c.id)
        val m = c.media
        assertEquals("https://reel.example.com/api/v1/playback/abc/master.m3u8?sig=1", m.url)
        assertTrue(m.fmp4)
        assertEquals(125.5, m.startSeconds, 0.0)
        assertEquals(listOf("https://reel.example.com/art/1.jpg"), m.images)
        assertEquals(listOf(CastTextTrack(1003, "https://reel.example.com/subs/3.vtt", "English", "en")), m.tracks)
        assertEquals(1003L, m.activeTrack)
    }

    @Test
    fun `refuses media that isn't http or https`() {
        for (url in listOf("file:///sdcard/x.mp4", "content://media/1", "javascript:alert(1)", "", "nonsense")) {
            val raw = JSONObject(load).apply { getJSONObject("media").put("url", url) }.toString()
            assertNull(url, CastProtocol.parse(raw))
        }
        val badTrack = JSONObject(load).apply {
            getJSONObject("media").getJSONArray("tracks").getJSONObject(0).put("url", "file:///x.vtt")
        }
        assertNull(CastProtocol.parse(badTrack.toString()))
    }

    @Test
    fun `an active track must be one of the tracks`() {
        val raw = JSONObject(load).apply { getJSONObject("media").put("activeTrack", 99) }.toString()
        assertNull((CastProtocol.parse(raw) as CastCommand.Load).media.activeTrack)
        val off = JSONObject(load).apply { getJSONObject("media").put("activeTrack", JSONObject.NULL) }.toString()
        assertNull((CastProtocol.parse(off) as CastCommand.Load).media.activeTrack)
    }

    @Test
    fun `parses the controls`() {
        assertEquals(CastCommand.Hello(1), CastProtocol.parse("""{"op":"hello","id":1}"""))
        assertEquals(CastCommand.Pick(2), CastProtocol.parse("""{"op":"pick","id":2}"""))
        assertEquals(CastCommand.Play(null), CastProtocol.parse("""{"op":"play"}"""))
        assertEquals(CastCommand.Pause(null), CastProtocol.parse("""{"op":"pause"}"""))
        assertEquals(CastCommand.Seek(null, 42.0), CastProtocol.parse("""{"op":"seek","t":42}"""))
        assertEquals(CastCommand.Volume(null, 1.0), CastProtocol.parse("""{"op":"volume","level":3}"""))
        assertEquals(CastCommand.Volume(null, 0.0), CastProtocol.parse("""{"op":"volume","level":-1}"""))
        assertEquals(CastCommand.Tracks(null, listOf(1001L)), CastProtocol.parse("""{"op":"tracks","ids":[1001]}"""))
        assertEquals(CastCommand.Tracks(null, emptyList()), CastProtocol.parse("""{"op":"tracks","ids":[]}"""))
        assertEquals(CastCommand.Stop(3), CastProtocol.parse("""{"op":"stop","id":3}"""))
    }

    @Test
    fun `ignores malformed and unknown messages`() {
        for (raw in listOf("", "null", "[]", "{", """{"op":"launch"}""", """{"op":"seek"}""", """{"op":"seek","t":-5}""",
            """{"op":"volume","level":"loud"}""", """{"op":"tracks","ids":["a"]}""", """{"op":"load"}""")) {
            assertNull(raw, CastProtocol.parse(raw))
        }
        assertNull(CastProtocol.parse("""{"op":"hello","pad":"${"x".repeat(CastProtocol.MAX_MESSAGE)}"}"""))
    }

    @Test
    fun `DLNA commands name TVs by id and carry only web URLs`() {
        val dev = "dlna-0123456789ab"
        assertEquals(CastCommand.DlnaScan(1), CastProtocol.parse("""{"op":"dlnaScan","id":1}"""))
        assertEquals(
            CastCommand.DlnaPlay(2, dev, "https://reel.example.com/m.mp4", "<DIDL-Lite/>", 600.0),
            CastProtocol.parse("""{"op":"dlnaPlay","id":2,"device":"$dev","url":"https://reel.example.com/m.mp4","metadata":"<DIDL-Lite/>","seekTo":600}"""),
        )
        assertEquals(CastCommand.DlnaControl(3, dev, "seek", 42.0), CastProtocol.parse("""{"op":"dlnaControl","id":3,"device":"$dev","action":"seek","t":42}"""))
        assertEquals(CastCommand.DlnaControl(null, dev, "pause", null), CastProtocol.parse("""{"op":"dlnaControl","device":"$dev","action":"pause"}"""))
        assertEquals(CastCommand.DlnaVolume(null, dev, 100), CastProtocol.parse("""{"op":"dlnaVolume","device":"$dev","level":250}"""))
        assertEquals(CastCommand.DlnaState(4, dev), CastProtocol.parse("""{"op":"dlnaState","id":4,"device":"$dev"}"""))
        for (bad in listOf(
            """{"op":"dlnaPlay","device":"http://10.0.0.9/ctl","url":"https://h/m.mp4","metadata":""}""",
            """{"op":"dlnaPlay","device":"$dev","url":"file:///sdcard/x","metadata":""}""",
            """{"op":"dlnaPlay","device":"$dev","url":"https://h/m.mp4","metadata":"${"x".repeat(CastProtocol.MAX_METADATA + 1)}"}""",
            """{"op":"dlnaControl","device":"$dev","action":"reboot"}""",
            """{"op":"dlnaControl","device":"$dev","action":"seek"}""",
            """{"op":"dlnaState"}""",
        )) assertNull(bad.take(80), CastProtocol.parse(bad))
    }

    @Test
    fun `a scan's list has no control URLs`() {
        val d = DlnaDevice("dlna-0123456789ab", "Bedroom", "QE55", "Samsung", "192.168.1.9", "http://192.168.1.9/av", "t", null, null)
        val json = CastProtocol.dlnaDevices(listOf(d)).getJSONObject(0)
        assertEquals("Bedroom", json.getString("name"))
        assertEquals(false, json.getBoolean("supportsVolume"))
        assertTrue(json.keys().asSequence().none { "control" in it.lowercase() })
        val r = JSONObject(CastProtocol.reply(5, ok = true, data = CastProtocol.dlnaDevices(listOf(d))))
        assertEquals("Bedroom", r.getJSONArray("data").getJSONObject(0).getString("name"))
    }

    @Test
    fun `messages to the page`() {
        val s = JSONObject(CastProtocol.state(available = true, why = null, castState = "CONNECTED", device = "Living room"))
        assertEquals("state", s.getString("type"))
        assertEquals("CONNECTED", s.getString("castState"))
        assertEquals("Living room", s.getString("device"))
        assertTrue(s.isNull("why"))

        val m = JSONObject(CastProtocol.media(CastMediaState("PLAYING", null, 12.5, 7200.0, 0.4, false)))
        assertEquals("media", m.getString("type"))
        assertEquals(12.5, m.getDouble("position"), 0.0)
        assertTrue(m.isNull("idleReason"))

        val r = JSONObject(CastProtocol.reply(4, ok = false, error = "cancel"))
        assertEquals(4, r.getInt("id"))
        assertEquals("cancel", r.getString("error"))
        assertEquals("ended", JSONObject(CastProtocol.ended()).getString("type"))
    }

    @Test
    fun `maps the SDK's states to the web sender's names`() {
        assertEquals("NO_DEVICES_AVAILABLE", CastProtocol.castState(1))
        assertEquals("NOT_CONNECTED", CastProtocol.castState(2))
        assertEquals("CONNECTING", CastProtocol.castState(3))
        assertEquals("CONNECTED", CastProtocol.castState(4))
        assertEquals("PLAYING", CastProtocol.playerState(2))
        assertEquals("BUFFERING", CastProtocol.playerState(4))
        assertEquals("FINISHED", CastProtocol.idleReason(1))
        assertEquals("ERROR", CastProtocol.idleReason(4))
        assertNull(CastProtocol.idleReason(0))
    }

    @Test
    fun `the manifest names the Cast options provider and R8 keeps it`() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("com.google.android.gms.cast.framework.OPTIONS_PROVIDER_CLASS_NAME"))
        assertTrue(manifest.contains("app.reel.android.web.ReelCastOptions"))
        assertTrue(File("proguard-rules.pro").readText().contains("-keep class app.reel.android.web.ReelCastOptions"))
    }
}
