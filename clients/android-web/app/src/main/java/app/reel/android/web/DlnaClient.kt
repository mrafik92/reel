package app.reel.android.web

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

/**
 * The network half of DLNA from the phone (#311): an SSDP search on the phone's own network, device
 * descriptions and SOAP control. Blocking; [CastBridge] runs it off the main thread. Rules from the
 * server (A34): no redirects, capped bodies, short timeouts.
 */
class DlnaClient(
    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build(),
    /** Where M-SEARCH goes; a test points it at a local responder. */
    private val ssdp: InetSocketAddress = InetSocketAddress(Dlna.SSDP_HOST, Dlna.SSDP_PORT),
) {
    class DlnaError(message: String) : IOException(message)

    /** One search: M-SEARCH, answers for [waitMs], then the renderers' descriptions. */
    fun discover(waitMs: Long): List<DlnaDevice> {
        val locations = linkedSetOf<String>()
        DatagramSocket().use { sock ->
            val msg = Dlna.mSearch().toByteArray()
            repeat(2) { sock.send(DatagramPacket(msg, msg.size, ssdp)) }
            val deadline = System.currentTimeMillis() + waitMs
            val buf = ByteArray(4096)
            while (true) {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) break
                sock.soTimeout = left.toInt().coerceAtLeast(1)
                val p = DatagramPacket(buf, buf.size)
                try {
                    sock.receive(p)
                } catch (e: SocketTimeoutException) {
                    break
                }
                val text = String(p.data, 0, p.length, Charsets.UTF_8)
                val location = Dlna.header(text, "location") ?: continue
                if (!Dlna.locationMatchesSender(location, p.address)) continue
                if (locations.size < Dlna.MAX_LOCATIONS) locations += location
            }
        }
        return locations.mapNotNull { runCatching { describe(it) }.getOrNull() }.distinctBy { it.id }
    }

    /** Fetch and parse the description at [location]. */
    fun describe(location: String): DlnaDevice? {
        val req = Request.Builder().url(location).build()
        http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) return null
            val xml = r.capped(Dlna.MAX_DESCRIPTION_BYTES) ?: return null
            return Dlna.parseDescription(xml, location)
        }
    }

    fun av(d: DlnaDevice, action: String, args: List<Pair<String, String>> = emptyList()): String =
        soap(d.avControl, d.avType, action, listOf("InstanceID" to "0") + args)

    fun setVolume(d: DlnaDevice, level: Int): String {
        val url = d.rcControl ?: throw DlnaError("This TV has no volume control")
        val type = d.rcType ?: throw DlnaError("This TV has no volume control")
        return soap(url, type, "SetVolume", listOf("InstanceID" to "0", "Channel" to "Master", "DesiredVolume" to level.coerceIn(0, 100).toString()))
    }

    fun state(d: DlnaDevice): DlnaState {
        val ti = av(d, "GetTransportInfo")
        val pos = runCatching { av(d, "GetPositionInfo") }.getOrNull()
        return Dlna.state(ti, pos)
    }

    /** Start [url] on the TV: Stop, SetAVTransportURI with [metadata], Play, and a seek when asked. */
    fun play(d: DlnaDevice, url: String, metadata: String, seekTo: Double?) {
        runCatching { av(d, "Stop") }
        av(d, "SetAVTransportURI", listOf("CurrentURI" to url, "CurrentURIMetaData" to metadata))
        av(d, "Play", listOf("Speed" to "1"))
        if (seekTo != null && seekTo > 1) {
            // Renderers need a moment before they accept a seek.
            Thread.sleep(SEEK_SETTLE_MS)
            runCatching { seek(d, seekTo) }
        }
    }

    fun seek(d: DlnaDevice, seconds: Double): String = av(d, "Seek", listOf("Unit" to "REL_TIME", "Target" to Dlna.reltime(seconds)))

    private fun soap(url: String, service: String, action: String, args: List<Pair<String, String>>): String {
        val req = Request.Builder()
            .url(url)
            .header("SOAPACTION", "\"$service#$action\"")
            .post(Dlna.soapEnvelope(service, action, args).toRequestBody(XML))
            .build()
        val r = try {
            http.newCall(req).execute()
        } catch (e: IOException) {
            throw DlnaError("The TV didn’t answer")
        }
        r.use {
            val text = it.capped(Dlna.MAX_SOAP_BYTES)
            if (!it.isSuccessful) {
                val why = text?.let { t -> Dlna.tagText(t, "errorDescription") ?: Dlna.tagText(t, "faultstring") } ?: "request refused"
                throw DlnaError("The TV refused $action: $why")
            }
            return text ?: throw DlnaError("The TV’s answer to $action was too large")
        }
    }

    /** The body as text, or null when it's larger than [max] bytes. */
    private fun Response.capped(max: Long): String? {
        val source = body?.source() ?: return ""
        if (!source.request(max + 1)) return source.buffer.readUtf8()
        return null
    }

    companion object {
        private val XML = "text/xml; charset=\"utf-8\"".toMediaType()
        const val SEEK_SETTLE_MS = 500L
    }
}
