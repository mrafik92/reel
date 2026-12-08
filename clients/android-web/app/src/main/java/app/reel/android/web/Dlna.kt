package app.reel.android.web

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.w3c.dom.Element
import org.w3c.dom.Node
import java.io.StringReader
import java.net.InetAddress
import java.security.MessageDigest
import javax.xml.parsers.DocumentBuilderFactory
import org.xml.sax.InputSource

/** A DLNA / UPnP MediaRenderer the phone found on its own network (#311). */
data class DlnaDevice(
    /** `dlna-` + 12 hex digits of the UDN's SHA-256: the same id the server gives the same TV. */
    val id: String,
    val name: String,
    val model: String?,
    val manufacturer: String?,
    val ip: String,
    val avControl: String,
    val avType: String,
    val rcControl: String?,
    val rcType: String?,
)

/** What `GetTransportInfo` + `GetPositionInfo` say, in the web remote's words. */
data class DlnaState(val state: String, val positionSeconds: Double, val durationSeconds: Double?)

/**
 * DLNA "Play on TV" from the phone (#311): SSDP messages, device descriptions and SOAP envelopes.
 * Pure (no sockets), ported from the server's `cast.rs`, with the same trust rules (ARCHITECTURE A34):
 * a search answer's `LOCATION` is followed only when it is http on the very IP that answered, and a
 * description's control URLs must stay on the description's host.
 */
object Dlna {
    const val SSDP_HOST = "239.255.255.250"
    const val SSDP_PORT = 1900
    const val RENDERER_ST = "urn:schemas-upnp-org:device:MediaRenderer:1"

    /** Largest device description accepted (real ones are a few KiB). */
    const val MAX_DESCRIPTION_BYTES = 256 * 1024L

    /** Largest SOAP answer read from a TV (real ones are well under 4 KiB). */
    const val MAX_SOAP_BYTES = 64 * 1024L

    /** Most description URLs fetched per search. */
    const val MAX_LOCATIONS = 32

    fun mSearch(): String =
        "M-SEARCH * HTTP/1.1\r\nHOST: $SSDP_HOST:$SSDP_PORT\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: $RENDERER_ST\r\n\r\n"

    fun header(message: String, name: String): String? = message.lineSequence().firstNotNullOfOrNull { l ->
        val i = l.indexOf(':')
        if (i > 0 && l.substring(0, i).trim().equals(name, ignoreCase = true)) l.substring(i + 1).trim() else null
    }

    /** An SSDP answer's `LOCATION` is only followed when it is http on the IP literal that sent it. */
    fun locationMatchesSender(location: String, from: InetAddress): Boolean {
        val u = location.toHttpUrlOrNull() ?: return false
        if (u.scheme != "http") return false
        val host = u.host
        // Only IP literals: a name could resolve anywhere.
        val literal = host.all { it.isDigit() || it == '.' } || ':' in host
        if (!literal) return false
        val ip = runCatching { InetAddress.getByName(host) }.getOrNull() ?: return false
        return ip == from || ip.address.contentEquals(v4Mapped(from))
    }

    private fun v4Mapped(a: InetAddress): ByteArray {
        val b = a.address
        val mapped = b.size == 16 && (0 until 10).all { b[it] == 0.toByte() } && b[10] == 0xff.toByte() && b[11] == 0xff.toByte()
        return if (mapped) b.copyOfRange(12, 16) else b
    }

    /** Parse a UPnP device description fetched from [location]; null when it isn't a renderer with AVTransport. */
    fun parseDescription(xml: String, location: String): DlnaDevice? {
        val origin = location.toHttpUrlOrNull() ?: return null
        val doc = runCatching {
            val f = DocumentBuilderFactory.newInstance().apply {
                isNamespaceAware = true
                isExpandEntityReferences = false
                runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
                runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
            }
            f.newDocumentBuilder().parse(InputSource(StringReader(xml)))
        }.getOrNull() ?: return null
        val root = doc.documentElement ?: return null
        val device = root.children("device").firstOrNull() ?: return null
        val urlBase = root.children("URLBase").firstOrNull()?.text()?.takeIf { it.startsWith("http") }
        val base = urlBase ?: location

        var av: Pair<String, String>? = null
        var rc: Pair<String, String>? = null
        // Services of the device and its embedded devices, in document order.
        for (service in device.descendants("service")) {
            val type = service.children("serviceType").firstOrNull()?.text() ?: continue
            val control = service.children("controlURL").firstOrNull()?.text() ?: continue
            if (":AVTransport:" in type && av == null) av = type to control
            else if (":RenderingControl:" in type && rc == null) rc = type to control
        }
        val (avType, avCtl) = av ?: return null
        val udn = device.descendants("UDN").firstOrNull()?.text() ?: location
        val name = device.descendants("friendlyName").firstOrNull()?.text()
        return DlnaDevice(
            id = deviceId(udn),
            name = name ?: origin.host,
            model = device.descendants("modelName").firstOrNull()?.text(),
            manufacturer = device.descendants("manufacturer").firstOrNull()?.text(),
            ip = origin.host,
            avControl = resolveOn(origin.host, base, avCtl) ?: return null,
            avType = avType,
            rcControl = rc?.let { resolveOn(origin.host, base, it.second) },
            rcType = rc?.first,
        )
    }

    fun deviceId(udn: String): String {
        val h = MessageDigest.getInstance("SHA-256").digest(udn.removePrefix("uuid:").toByteArray())
        return "dlna-" + h.take(6).joinToString("") { "%02x".format(it) }
    }

    /** [rel] against [base], kept only when it is plain http(s) on [host] (the description's own). */
    fun resolveOn(host: String, base: String, rel: String): String? {
        val u = base.toHttpUrlOrNull()?.resolve(rel) ?: return null
        val ok = (u.scheme == "http" || u.scheme == "https") && u.host == host && u.username.isEmpty() && u.password.isEmpty()
        return if (ok) u.toString() else null
    }

    fun xmlEscape(s: String): String =
        s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&apos;")

    fun soapEnvelope(service: String, action: String, args: List<Pair<String, String>>): String {
        val body = args.joinToString("") { (k, v) -> "<$k>${xmlEscape(v)}</$k>" }
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" " +
            "s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:$action xmlns:u=\"$service\">$body</u:$action></s:Body></s:Envelope>"
    }

    /** Text of the first `<name>` / `<ns:name>` element, unescaped. */
    fun tagText(xml: String, name: String): String? {
        var from = 0
        while (true) {
            val at = xml.indexOf(name, from)
            if (at < 0) return null
            val before = xml.getOrNull(at - 1)
            val after = xml.getOrNull(at + name.length)
            if ((before == '<' || before == ':') && after == '>') {
                val start = at + name.length + 1
                val end = xml.indexOf("</", start)
                if (end < 0) return null
                return xmlUnescape(xml.substring(start, end).trim())
            }
            from = at + name.length
        }
    }

    private fun xmlUnescape(s: String): String =
        s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")

    fun reltime(seconds: Double): String {
        val t = seconds.coerceAtLeast(0.0).toLong()
        return "%02d:%02d:%02d".format(t / 3600, (t / 60) % 60, t % 60)
    }

    fun parseReltime(s: String): Double? {
        val parts = s.trim().split(':')
        if (parts.size != 3) return null
        var total = 0.0
        for (p in parts) total = total * 60 + (p.toDoubleOrNull() ?: return null)
        return total
    }

    /** `CurrentTransportState` → `playing` | `paused` | `buffering` | `stopped` (as the server's DLNA API). */
    fun transportState(raw: String?): String = when (raw?.uppercase()) {
        "PLAYING" -> "playing"
        "PAUSED_PLAYBACK", "PAUSED_RECORDING" -> "paused"
        "TRANSITIONING" -> "buffering"
        else -> "stopped"
    }

    fun state(transportInfo: String, positionInfo: String?): DlnaState = DlnaState(
        state = transportState(tagText(transportInfo, "CurrentTransportState")),
        positionSeconds = positionInfo?.let { tagText(it, "RelTime") }?.let(::parseReltime) ?: 0.0,
        durationSeconds = positionInfo?.let { tagText(it, "TrackDuration") }?.let(::parseReltime)?.takeIf { it > 0 },
    )

    private fun Element.children(local: String): List<Element> {
        val out = mutableListOf<Element>()
        var n = firstChild
        while (n != null) {
            if (n.nodeType == Node.ELEMENT_NODE && (n.localName ?: n.nodeName.substringAfter(':')) == local) out += n as Element
            n = n.nextSibling
        }
        return out
    }

    private fun Element.descendants(local: String): List<Element> {
        val list = getElementsByTagNameNS("*", local)
        return (0 until list.length).map { list.item(it) as Element }
    }

    private fun Element.text(): String? = textContent?.trim()?.takeIf { it.isNotEmpty() }
}
