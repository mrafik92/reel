package app.reel.android.web

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.net.wifi.WifiManager
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ContextThemeWrapper
import android.webkit.WebView
import androidx.core.content.ContextCompat
import androidx.mediarouter.app.MediaRouteChooserDialog
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.gms.cast.HlsSegmentFormat
import com.google.android.gms.cast.HlsVideoSegmentFormat
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaTrack
import com.google.android.gms.cast.TextTrackStyle
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.CastStateListener
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.images.WebImage
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Native Google Cast for the web app (#485). Chrome gives web pages a Cast sender; a WebView doesn't, so
 * the shell lends the page the Android Cast SDK instead: the system's device picker, loading Reel's cast
 * URLs on Google's Default Media Receiver, and the receiver's state for the page's "Playing on…" remote.
 *
 * The page talks to it through one web message channel, `window.ReelCast` ([CastProtocol]). Security:
 * the object exists only in main-frame documents of the configured server's origin
 * ([WebViewCompat.addWebMessageListener] with that one origin rule), and it can only cast http(s) URLs
 * and control the cast session. It is not installed on Android TV (a TV doesn't cast to itself).
 *
 * DLNA (#311): the same channel lets the page find DLNA TVs on the phone's own network and drive them
 * ([DlnaClient]): the server resolves the title (`POST /playback/dlna-media`) and the phone does the
 * SSDP and SOAP calls the server would do for a TV on its own LAN. The page names TVs by the ids a
 * scan returned; their control URLs never leave the shell.
 */
class CastBridge(
    private val activity: Activity,
    private val dlna: DlnaClient = DlnaClient(),
) {
    private val handler = Handler(Looper.getMainLooper())

    /** DLNA's blocking network calls, one at a time, in the order the page sent them. */
    private val worker: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(r, "ReelDlna") }

    /** TVs from the latest scans, by id. */
    private val tvs = mutableMapOf<String, DlnaDevice>()
    private var cast: CastContext? = null

    /** Why casting isn't possible, once [start] has failed. */
    private var unavailable: String? = null
    private var started = false

    /** The page's side of the channel, from its latest message (a reload brings a new one). */
    private var page: JavaScriptReplyProxy? = null

    /** `hello`s that came before the Cast SDK had answered. */
    private val waiting = mutableListOf<Int?>()

    /** The open `pick`, answered when a session starts, fails or the picker is dismissed. */
    private var pickId: Int? = null
    private var starting = false
    private var picker: MediaRouteChooserDialog? = null

    private var session: CastSession? = null
    private var client: RemoteMediaClient? = null

    private val castStateListener = CastStateListener { sendState() }

    private val mediaCallback = object : RemoteMediaClient.Callback() {
        override fun onStatusUpdated() = sendMedia()
    }
    private val progress = RemoteMediaClient.ProgressListener { _, _ -> sendMedia() }

    private val sessions = object : SessionManagerListener<CastSession> {
        override fun onSessionStarting(s: CastSession) {
            starting = true
        }

        override fun onSessionStarted(s: CastSession, sessionId: String) {
            starting = false
            attach(s)
            answerPick(ok = true)
            sendState()
        }

        override fun onSessionStartFailed(s: CastSession, error: Int) {
            starting = false
            answerPick(ok = false, error = "Couldn’t connect to the TV ($error)")
            sendState()
        }

        override fun onSessionResuming(s: CastSession, sessionId: String) = Unit

        override fun onSessionResumed(s: CastSession, wasSuspended: Boolean) {
            attach(s)
            sendState()
        }

        override fun onSessionResumeFailed(s: CastSession, error: Int) = sendState()

        override fun onSessionSuspended(s: CastSession, reason: Int) = Unit

        override fun onSessionEnding(s: CastSession) = Unit

        override fun onSessionEnded(s: CastSession, error: Int) {
            detach()
            post(CastProtocol.ended())
            sendState()
        }
    }

    /** Start the Cast SDK. Google Play services may be missing or too old; the page then says so. */
    fun start() {
        CastContext.getSharedInstance(activity, ContextCompat.getMainExecutor(activity))
            .addOnSuccessListener { ctx ->
                cast = ctx
                ctx.addCastStateListener(castStateListener)
                ctx.sessionManager.addSessionManagerListener(sessions, CastSession::class.java)
                ctx.sessionManager.currentCastSession?.let(::attach)
                ready()
            }
            .addOnFailureListener { e ->
                Log.w(TAG, "Google Cast unavailable", e)
                unavailable = "Google Cast needs Google Play services on this phone"
                ready()
            }
    }

    private fun ready() {
        started = true
        waiting.forEach { answerHello(it) }
        waiting.clear()
    }

    /** Offer `window.ReelCast` to [web]'s pages on [origin] only. Call before the first load. */
    fun install(web: WebView, origin: String) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(web, JS_NAME, setOf(origin)) { _, message, _, isMainFrame, reply ->
            if (!isMainFrame) return@addWebMessageListener
            page = reply
            val command = message.data?.let(CastProtocol::parse) ?: return@addWebMessageListener
            onCommand(command)
        }
    }

    fun release() {
        worker.shutdownNow()
        handler.removeCallbacksAndMessages(null)
        picker?.dismiss()
        picker = null
        detach()
        cast?.let {
            it.removeCastStateListener(castStateListener)
            it.sessionManager.removeSessionManagerListener(sessions, CastSession::class.java)
        }
        page = null
    }

    private fun onCommand(c: CastCommand) {
        when (c) {
            is CastCommand.Hello -> if (started) answerHello(c.id) else waiting += c.id
            is CastCommand.Pick -> pick(c.id)
            is CastCommand.Load -> load(c.id, c.media)
            is CastCommand.Play -> control(c.id) { it.play() }
            is CastCommand.Pause -> control(c.id) { it.pause() }
            is CastCommand.Seek -> control(c.id) {
                it.seek(MediaSeekOptions.Builder().setPosition((c.seconds * 1000).toLong()).build())
            }
            is CastCommand.Volume -> {
                val s = session ?: return answer(c.id, false, NOT_CONNECTED)
                runCatching {
                    if (s.isMute) s.setMute(false)
                    s.setVolume(c.level)
                }
                answer(c.id, true)
            }
            is CastCommand.Tracks -> control(c.id) { it.setActiveMediaTracks(c.active.toLongArray()) }
            is CastCommand.Stop -> {
                cast?.sessionManager?.endCurrentSession(true)
                answer(c.id, true)
            }
            is CastCommand.DlnaScan -> background(c.id) {
                val found = withMulticast { dlna.discover(SCAN_MS) }
                handler.post { found.forEach { tvs[it.id] = it } }
                CastProtocol.dlnaDevices(found)
            }
            is CastCommand.DlnaPlay -> tv(c.id, c.device)?.let { d -> background(c.id) { dlna.play(d, c.url, c.metadata, c.seekTo) } }
            is CastCommand.DlnaControl -> tv(c.id, c.device)?.let { d ->
                background(c.id) {
                    when (c.action) {
                        "play" -> dlna.av(d, "Play", listOf("Speed" to "1"))
                        "pause" -> dlna.av(d, "Pause")
                        "stop" -> dlna.av(d, "Stop")
                        "seek" -> dlna.seek(d, c.seconds ?: 0.0)
                    }
                    null
                }
            }
            is CastCommand.DlnaVolume -> tv(c.id, c.device)?.let { d -> background(c.id) { dlna.setVolume(d, c.level) } }
            is CastCommand.DlnaState -> tv(c.id, c.device)?.let { d -> background(c.id) { CastProtocol.dlnaState(dlna.state(d)) } }
        }
    }

    /** The scanned TV with [device]'s id, or an error answer and null. */
    private fun tv(id: Int?, device: String): DlnaDevice? =
        tvs[device] ?: run {
            answer(id, false, "That TV isn’t on this network any more. Search again")
            null
        }

    /**
     * Run [work] on the DLNA thread and answer [id] on the main thread: `data` is what [work] returns
     * when it's a JSON value (a scan's list, a state), else nothing.
     */
    private fun background(id: Int?, work: () -> Any?) {
        runCatching {
            worker.execute {
                val result = runCatching(work)
                handler.post {
                    result.fold(
                        onSuccess = { v -> answer(id, true, data = v.takeIf { it is org.json.JSONObject || it is org.json.JSONArray }) },
                        onFailure = { e -> answer(id, false, e.message ?: "The TV didn’t answer") },
                    )
                }
            }
        }.onFailure { answer(id, false, "Reel is closing") }
    }

    /** SSDP answers come back unicast, but some phones drop UDP on Wi-Fi without a multicast lock. */
    private fun <T> withMulticast(block: () -> T): T {
        val wifi = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val lock = wifi?.createMulticastLock("ReelDlna")?.apply {
            setReferenceCounted(false)
            runCatching { acquire() }
        }
        try {
            return block()
        } finally {
            runCatching { lock?.release() }
        }
    }

    private fun answerHello(id: Int?) {
        sendState()
        if (id != null) answer(id, unavailable == null, unavailable)
        sendMedia()
    }

    private fun sendState() {
        val ctx = cast
        val connected = session?.takeIf { it.isConnected }
        post(
            CastProtocol.state(
                available = ctx != null && unavailable == null,
                why = unavailable,
                castState = ctx?.let { CastProtocol.castState(it.castState) } ?: "NO_DEVICES_AVAILABLE",
                device = connected?.castDevice?.friendlyName,
            ),
        )
    }

    /** The system's Cast device picker; the answer comes from the session listener or the dismissal. */
    private fun pick(id: Int?) {
        val ctx = cast ?: return answer(id, false, unavailable ?: "Google Cast isn’t ready yet")
        session?.takeIf { it.isConnected }?.let { s ->
            return answer(id, true, device = s.castDevice?.friendlyName)
        }
        val selector = ctx.mergedSelector ?: return answer(id, false, "Google Cast isn’t ready yet")
        if (pickId != null) answerPick(ok = false, error = "cancel")
        pickId = id ?: NO_ID
        picker?.dismiss()
        val dialog = MediaRouteChooserDialog(ContextThemeWrapper(activity, androidx.appcompat.R.style.Theme_AppCompat_NoActionBar))
        dialog.routeSelector = selector
        dialog.setOnDismissListener {
            if (picker === dialog) picker = null
            // A pick starts the session just after the dialog closes; only a plain dismissal is a cancel.
            handler.postDelayed({
                if (pickId != null && !starting && session?.isConnected != true) answerPick(ok = false, error = "cancel")
            }, PICK_SETTLE_MS)
        }
        picker = dialog
        dialog.show()
    }

    private fun answerPick(ok: Boolean, error: String? = null) {
        val id = pickId ?: return
        pickId = null
        if (id != NO_ID) answer(id, ok, error, device = if (ok) session?.castDevice?.friendlyName else null)
    }

    private fun load(id: Int?, m: CastMedia) {
        val c = client ?: return answer(id, false, NOT_CONNECTED)
        val request = MediaLoadRequestData.Builder()
            .setMediaInfo(mediaInfo(m))
            .setAutoplay(true)
            .apply { if (!m.live && m.startSeconds > 0) setCurrentTime((m.startSeconds * 1000).toLong()) }
            .apply { m.activeTrack?.let { setActiveTrackIds(longArrayOf(it)) } }
            .build()
        c.load(request).setResultCallback { r ->
            if (r.status.isSuccess) answer(id, true)
            else answer(id, false, "The TV couldn’t play this (${r.status.statusCode})")
        }
    }

    private fun mediaInfo(m: CastMedia): MediaInfo {
        val meta = MediaMetadata(MediaMetadata.MEDIA_TYPE_GENERIC).apply {
            putString(MediaMetadata.KEY_TITLE, m.title)
            m.subtitle?.let { putString(MediaMetadata.KEY_SUBTITLE, it) }
            m.images.forEach { addImage(WebImage(Uri.parse(it))) }
        }
        val tracks = m.tracks.map { t ->
            MediaTrack.Builder(t.id, MediaTrack.TYPE_TEXT)
                .setContentId(t.url)
                .setContentType("text/vtt")
                .setSubtype(MediaTrack.SUBTYPE_SUBTITLES)
                .setName(t.name)
                .apply { t.language?.let { setLanguage(it) } }
                .build()
        }
        // Same look as the web sender and Reel's own overlay: white, soft shadow, faint backing.
        val style = TextTrackStyle().apply {
            foregroundColor = Color.WHITE
            backgroundColor = Color.argb(0x66, 0, 0, 0)
            edgeType = TextTrackStyle.EDGE_TYPE_DROP_SHADOW
            edgeColor = Color.argb(0xCC, 0, 0, 0)
            fontScale = 1.1f
            setFontFamily("Arial")
            setFontGenericFamily(TextTrackStyle.FONT_FAMILY_SANS_SERIF)
        }
        return MediaInfo.Builder(m.url)
            .setStreamType(if (m.live) MediaInfo.STREAM_TYPE_LIVE else MediaInfo.STREAM_TYPE_BUFFERED)
            .setContentType(m.contentType)
            .setMetadata(meta)
            .setMediaTracks(tracks)
            .setTextTrackStyle(style)
            .apply {
                if (m.fmp4 && m.contentType.contains("mpegurl", ignoreCase = true)) {
                    setHlsSegmentFormat(HlsSegmentFormat.FMP4)
                    setHlsVideoSegmentFormat(HlsVideoSegmentFormat.FMP4)
                }
            }
            .build()
    }

    private fun control(id: Int?, action: (RemoteMediaClient) -> Unit) {
        val c = client ?: return answer(id, false, NOT_CONNECTED)
        action(c)
        answer(id, true)
    }

    private fun attach(s: CastSession) {
        if (session === s && client != null) return
        detach()
        session = s
        client = s.remoteMediaClient?.also {
            it.registerCallback(mediaCallback)
            it.addProgressListener(progress, PROGRESS_MS)
        }
    }

    private fun detach() {
        client?.let {
            it.unregisterCallback(mediaCallback)
            it.removeProgressListener(progress)
        }
        client = null
        session = null
    }

    private fun sendMedia() {
        val c = client ?: return
        val s = session ?: return
        val status = c.mediaStatus ?: return
        post(
            CastProtocol.media(
                CastMediaState(
                    playerState = CastProtocol.playerState(status.playerState),
                    idleReason = CastProtocol.idleReason(status.idleReason),
                    positionSeconds = c.approximateStreamPosition / 1000.0,
                    durationSeconds = c.streamDuration.coerceAtLeast(0) / 1000.0,
                    volume = runCatching { s.volume }.getOrNull(),
                    muted = runCatching { s.isMute }.getOrDefault(false),
                ),
            ),
        )
    }

    private fun answer(id: Int?, ok: Boolean, error: String? = null, device: String? = null, data: Any? = null) {
        if (id != null) post(CastProtocol.reply(id, ok, error, device, data))
    }

    // The reply proxy only exists once [install] found WEB_MESSAGE_LISTENER supported.
    @SuppressLint("RequiresFeature")
    private fun post(json: String) {
        runCatching { page?.postMessage(json) }
    }

    private companion object {
        const val TAG = "ReelCast"
        const val JS_NAME = "ReelCast"
        const val NOT_CONNECTED = "No TV is connected"
        const val NO_ID = Int.MIN_VALUE
        const val PICK_SETTLE_MS = 600L
        const val PROGRESS_MS = 1000L
        const val SCAN_MS = 3000L
    }
}
