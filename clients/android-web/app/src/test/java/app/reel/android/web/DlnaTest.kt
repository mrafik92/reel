package app.reel.android.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

/** DLNA from the phone (#311): the same parsing and trust rules as the server's `cast.rs` (A34). */
class DlnaTest {
    private fun desc(urlBase: String? = null, av: String = "/ctl/av", rc: String? = "/ctl/rc") = """
        <?xml version="1.0"?>
        <root xmlns="urn:schemas-upnp-org:device-1-0">
          ${urlBase?.let { "<URLBase>$it</URLBase>" } ?: ""}
          <device>
            <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
            <friendlyName>[LG] Living Room &amp; Co</friendlyName>
            <manufacturer>LG Electronics</manufacturer>
            <modelName>OLED55C1</modelName>
            <UDN>uuid:1234-abcd</UDN>
            <serviceList>
              <service>
                <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                <controlURL>$av</controlURL>
              </service>
              ${rc?.let { "<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>$it</controlURL></service>" } ?: ""}
            </serviceList>
          </device>
        </root>
    """.trimIndent()

    @Test
    fun `parses a renderer description`() {
        val d = Dlna.parseDescription(desc(), "http://192.168.1.40:1499/desc.xml")!!
        assertEquals("[LG] Living Room & Co", d.name)
        assertEquals("OLED55C1", d.model)
        assertEquals("LG Electronics", d.manufacturer)
        assertEquals("192.168.1.40", d.ip)
        assertEquals("http://192.168.1.40:1499/ctl/av", d.avControl)
        assertEquals("urn:schemas-upnp-org:service:AVTransport:1", d.avType)
        assertEquals("http://192.168.1.40:1499/ctl/rc", d.rcControl)
        assertTrue(d.id.matches(Regex("dlna-[0-9a-f]{12}")))
        // the server derives the id from the UDN the same way, so the same TV keeps one id
        assertEquals(Dlna.deviceId("uuid:1234-abcd"), d.id)
        assertEquals(Dlna.deviceId("1234-abcd"), d.id)
    }

    @Test
    fun `control URLs must stay on the description's host`() {
        assertNull("AVTransport elsewhere", Dlna.parseDescription(desc(av = "http://10.0.0.9/ctl/av"), "http://192.168.1.40:1499/d.xml"))
        assertNull("no AVTransport", Dlna.parseDescription(desc().replace("AVTransport", "Other"), "http://192.168.1.40/d.xml"))
        assertNull("not http", Dlna.parseDescription(desc(av = "file:///etc/hosts"), "http://192.168.1.40/d.xml"))
        val offHostVolume = Dlna.parseDescription(desc(rc = "http://10.0.0.9/rc"), "http://192.168.1.40/d.xml")!!
        assertNull(offHostVolume.rcControl)
        // URLBase on the same host is honoured; on another it makes the controls invalid
        assertEquals(
            "http://192.168.1.40:8080/ctl/av",
            Dlna.parseDescription(desc(urlBase = "http://192.168.1.40:8080/"), "http://192.168.1.40:1499/d.xml")!!.avControl,
        )
        assertNull(Dlna.parseDescription(desc(urlBase = "http://10.0.0.9/"), "http://192.168.1.40:1499/d.xml"))
    }

    @Test
    fun `junk and entity tricks don't parse`() {
        assertNull(Dlna.parseDescription("not xml", "http://192.168.1.40/d.xml"))
        val xxe = "<?xml version=\"1.0\"?><!DOCTYPE r [<!ENTITY x SYSTEM \"file:///etc/hosts\">]>" + desc().substringAfter("?>").replace("OLED55C1", "&x;")
        val d = Dlna.parseDescription(xxe, "http://192.168.1.40/d.xml")
        assertTrue(d == null || d.model.isNullOrEmpty() || !d.model!!.contains("localhost"))
    }

    @Test
    fun `an SSDP answer is followed only to the IP that sent it`() {
        val tv = InetAddress.getByName("192.168.1.40")
        assertTrue(Dlna.locationMatchesSender("http://192.168.1.40:1499/d.xml", tv))
        assertFalse(Dlna.locationMatchesSender("http://192.168.1.41/d.xml", tv))
        assertFalse("names could resolve anywhere", Dlna.locationMatchesSender("http://tv.local/d.xml", tv))
        assertFalse("https", Dlna.locationMatchesSender("https://192.168.1.40/d.xml", tv))
        assertFalse(Dlna.locationMatchesSender("not a url", tv))
        assertTrue(Dlna.locationMatchesSender("http://192.168.1.40/d.xml", InetAddress.getByName("::ffff:192.168.1.40")))
    }

    @Test
    fun `SSDP search and headers`() {
        val m = Dlna.mSearch()
        assertTrue(m.startsWith("M-SEARCH * HTTP/1.1\r\n"))
        assertTrue(m.contains("ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n"))
        assertTrue(m.endsWith("\r\n\r\n"))
        val answer = "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLocation: http://192.168.1.40:1499/\r\n\r\n"
        assertEquals("http://192.168.1.40:1499/", Dlna.header(answer, "LOCATION"))
        assertNull(Dlna.header(answer, "ST"))
    }

    @Test
    fun `SOAP envelope escapes values`() {
        val env = Dlna.soapEnvelope("urn:schemas-upnp-org:service:AVTransport:1", "SetAVTransportURI", listOf("CurrentURI" to "http://h/a?x=1&y=<2>"))
        assertTrue(env.contains("<u:SetAVTransportURI xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">"))
        assertTrue(env.contains("<CurrentURI>http://h/a?x=1&amp;y=&lt;2&gt;</CurrentURI>"))
    }

    @Test
    fun `transport and position answers`() {
        val ti = "<s:Envelope><s:Body><u:GetTransportInfoResponse><CurrentTransportState>PAUSED_PLAYBACK</CurrentTransportState></u:GetTransportInfoResponse></s:Body></s:Envelope>"
        val pi = "<s:Envelope><s:Body><u:GetPositionInfoResponse><TrackDuration>01:00:00</TrackDuration><RelTime>00:02:05</RelTime></u:GetPositionInfoResponse></s:Body></s:Envelope>"
        assertEquals(DlnaState("paused", 125.0, 3600.0), Dlna.state(ti, pi))
        assertEquals(DlnaState("stopped", 0.0, null), Dlna.state("<x/>", null))
        assertEquals("playing", Dlna.transportState("PLAYING"))
        assertEquals("buffering", Dlna.transportState("TRANSITIONING"))
        assertEquals("00:02:05", Dlna.reltime(125.9))
        assertEquals(3725.0, Dlna.parseReltime("01:02:05")!!, 0.0)
        assertNull(Dlna.parseReltime("NOT_IMPLEMENTED"))
        assertNotNull(Dlna.tagText("<a:faultstring>x &amp; y</a:faultstring>", "faultstring"))
    }
}
