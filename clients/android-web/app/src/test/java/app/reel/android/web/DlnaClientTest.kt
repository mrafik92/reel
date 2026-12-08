package app.reel.android.web

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.Collections
import kotlin.concurrent.thread

/** [DlnaClient] against a fake TV on loopback (#311). */
class DlnaClientTest {
    private val tv = MockWebServer()
    private val actions: MutableList<Pair<String, String>> = Collections.synchronizedList(mutableListOf())
    private var refuse: String? = null

    private fun description(host: String) = """
        <root xmlns="urn:schemas-upnp-org:device-1-0"><device>
          <friendlyName>Bedroom</friendlyName><UDN>uuid:bedroom</UDN>
          <serviceList>
            <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL></service>
            <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc</controlURL></service>
          </serviceList>
        </device></root>
    """.trimIndent().also { check(host.isNotEmpty()) }

    @Before
    fun start() {
        tv.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                return when {
                    path == "/d.xml" -> MockResponse().setBody(description(tv.hostName))
                    path == "/redirect.xml" -> MockResponse().setResponseCode(302).setHeader("Location", "/d.xml")
                    path == "/huge.xml" -> MockResponse().setBody(" ".repeat(Dlna.MAX_DESCRIPTION_BYTES.toInt() + 10))
                    path == "/av" || path == "/rc" -> {
                        val action = request.getHeader("SOAPACTION")!!.substringAfter('#').trim('"')
                        actions += action to request.body.readUtf8()
                        if (action == refuse) {
                            MockResponse().setResponseCode(500)
                                .setBody("<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorDescription>Illegal MIME-type</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>")
                        } else {
                            MockResponse().setBody(
                                when (action) {
                                    "GetTransportInfo" -> "<CurrentTransportState>PLAYING</CurrentTransportState>"
                                    "GetPositionInfo" -> "<TrackDuration>00:10:00</TrackDuration><RelTime>00:01:00</RelTime>"
                                    else -> "<ok/>"
                                },
                            )
                        }
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        tv.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun stop() = tv.shutdown()

    private fun location(path: String = "/d.xml") = "http://127.0.0.1:${tv.port}$path"

    @Test
    fun `describes a TV, without redirects or oversized bodies`() {
        val c = DlnaClient()
        val d = c.describe(location())!!
        assertEquals("Bedroom", d.name)
        assertEquals("http://127.0.0.1:${tv.port}/av", d.avControl)
        assertNull(c.describe(location("/redirect.xml")))
        assertNull(c.describe(location("/huge.xml")))
    }

    @Test
    fun `plays, seeks after a moment, and reads the state`() {
        val c = DlnaClient()
        val d = c.describe(location())!!
        c.play(d, "http://reel.example.com/m.mp4?sig=a&b=1", "<DIDL-Lite/>", seekTo = 125.0)
        assertEquals(listOf("Stop", "SetAVTransportURI", "Play", "Seek"), actions.map { it.first })
        val set = actions[1].second
        assertTrue(set, set.contains("<CurrentURI>http://reel.example.com/m.mp4?sig=a&amp;b=1</CurrentURI>"))
        assertTrue(set, set.contains("<CurrentURIMetaData>&lt;DIDL-Lite/&gt;</CurrentURIMetaData>"))
        assertTrue(actions[3].second.contains("<Target>00:02:05</Target>"))
        assertEquals(DlnaState("playing", 60.0, 600.0), c.state(d))
        c.setVolume(d, 140)
        assertTrue(actions.last().second.contains("<DesiredVolume>100</DesiredVolume>"))
    }

    @Test
    fun `a refusal surfaces the TV's reason`() {
        val c = DlnaClient()
        val d = c.describe(location())!!
        refuse = "SetAVTransportURI"
        val e = assertThrows(DlnaClient.DlnaError::class.java) { c.play(d, "http://h/m.mp4", "", null) }
        assertEquals("The TV refused SetAVTransportURI: Illegal MIME-type", e.message)
    }

    @Test
    fun `discovers through SSDP and ignores answers pointing elsewhere`() {
        val responder = DatagramSocket(0, InetAddress.getByName("127.0.0.1"))
        val searches = Collections.synchronizedList(mutableListOf<String>())
        val t = thread {
            val buf = ByteArray(2048)
            runCatching {
                while (true) {
                    val p = DatagramPacket(buf, buf.size)
                    responder.receive(p)
                    searches += String(p.data, 0, p.length)
                    for (loc in listOf(location(), "http://10.9.9.9/d.xml", "http://127.0.0.1:${tv.port}/missing.xml")) {
                        val a = "HTTP/1.1 200 OK\r\nST: ${Dlna.RENDERER_ST}\r\nLOCATION: $loc\r\n\r\n".toByteArray()
                        responder.send(DatagramPacket(a, a.size, p.socketAddress))
                    }
                }
            }
        }
        try {
            val found = DlnaClient(ssdp = InetSocketAddress("127.0.0.1", responder.localPort)).discover(700)
            assertEquals(listOf("Bedroom"), found.map { it.name })
            assertTrue(searches.first().startsWith("M-SEARCH"))
            // 10.9.9.9 answered from 127.0.0.1 and was never fetched; /missing.xml 404s and is dropped
            val fetched = (0 until tv.requestCount).map { tv.takeRequest().path }
            assertTrue(fetched.toString(), fetched.all { it == "/d.xml" || it == "/missing.xml" })
        } finally {
            responder.close()
            t.join(1000)
        }
    }
}
