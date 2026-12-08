package app.reel.android.web

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * The messages between the web app and [CastBridge] (#485), as JSON strings over the `ReelCast` web
 * message channel. Pure, so it's unit tested without the Cast SDK.
 *
 * Page → shell: `{"op": "hello" | "pick" | "load" | "play" | "pause" | "seek" | "volume" | "tracks" | "stop", "id"?: n, …}`.
 * Shell → page: `{"type": "state" | "media" | "ended" | "reply", …}`. A command with an `id` gets one
 * `reply` with the same id.
 */
sealed interface CastCommand {
    val id: Int?

    data class Hello(override val id: Int?) : CastCommand
    data class Pick(override val id: Int?) : CastCommand
    data class Load(override val id: Int?, val media: CastMedia) : CastCommand
    data class Play(override val id: Int?) : CastCommand
    data class Pause(override val id: Int?) : CastCommand
    data class Seek(override val id: Int?, val seconds: Double) : CastCommand
    data class Volume(override val id: Int?, val level: Double) : CastCommand
    data class Tracks(override val id: Int?, val active: List<Long>) : CastCommand
    data class Stop(override val id: Int?) : CastCommand
}

/** What the TV should play: the receiver fetches [url] and the subtitle files itself. */
data class CastMedia(
    val url: String,
    val contentType: String,
    /** HLS with fMP4 segments (Reel's transcoder): the receiver must be told. */
    val fmp4: Boolean,
    val live: Boolean,
    val startSeconds: Double,
    val title: String,
    val subtitle: String?,
    val images: List<String>,
    val tracks: List<CastTextTrack>,
    val activeTrack: Long?,
)

data class CastTextTrack(val id: Long, val url: String, val name: String, val language: String?)

/** The receiver's state as the page's remote view wants it. */
data class CastMediaState(
    val playerState: String,
    val idleReason: String?,
    val positionSeconds: Double,
    val durationSeconds: Double,
    val volume: Double?,
    val muted: Boolean,
)

object CastProtocol {
    /** Longest message the page may send; a load with many subtitle tracks stays far below. */
    const val MAX_MESSAGE = 64 * 1024

    /** Parse a page message, or null when it's malformed, unknown or carries a non-http(s) URL. */
    fun parse(raw: String): CastCommand? {
        if (raw.length > MAX_MESSAGE) return null
        val o = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        val id = if (o.has("id")) o.optInt("id", Int.MIN_VALUE).takeIf { it != Int.MIN_VALUE } else null
        return when (o.optString("op")) {
            "hello" -> CastCommand.Hello(id)
            "pick" -> CastCommand.Pick(id)
            "load" -> o.optJSONObject("media")?.let(::media)?.let { CastCommand.Load(id, it) }
            "play" -> CastCommand.Play(id)
            "pause" -> CastCommand.Pause(id)
            "seek" -> number(o, "t")?.takeIf { it >= 0 }?.let { CastCommand.Seek(id, it) }
            "volume" -> number(o, "level")?.let { CastCommand.Volume(id, it.coerceIn(0.0, 1.0)) }
            "tracks" -> o.optJSONArray("ids")?.let { a ->
                val ids = (0 until a.length()).map { a.optLong(it, -1) }
                if (ids.any { it < 0 }) null else CastCommand.Tracks(id, ids)
            }
            "stop" -> CastCommand.Stop(id)
            else -> null
        }
    }

    private fun media(o: JSONObject): CastMedia? {
        val url = o.optString("url").takeIf(::isWebUrl) ?: return null
        val contentType = o.optString("contentType").takeIf { it.isNotBlank() } ?: return null
        val images = o.optJSONArray("images")?.strings()?.filter(::isWebUrl).orEmpty()
        val tracks = o.optJSONArray("tracks")?.let { a ->
            (0 until a.length()).map { i ->
                val t = a.optJSONObject(i) ?: return null
                CastTextTrack(
                    id = t.optLong("id", -1).takeIf { it >= 0 } ?: return null,
                    url = t.optString("url").takeIf(::isWebUrl) ?: return null,
                    name = t.optString("name"),
                    language = t.optNullableString("language"),
                )
            }
        }.orEmpty()
        return CastMedia(
            url = url,
            contentType = contentType,
            fmp4 = o.optBoolean("fmp4"),
            live = o.optBoolean("live"),
            startSeconds = (number(o, "start") ?: 0.0).coerceAtLeast(0.0),
            title = o.optString("title"),
            subtitle = o.optNullableString("subtitle"),
            images = images,
            tracks = tracks,
            activeTrack = if (o.isNull("activeTrack")) null else o.optLong("activeTrack", -1).takeIf { t -> tracks.any { it.id == t } },
        )
    }

    fun state(available: Boolean, why: String?, castState: String, device: String?): String = JSONObject()
        .put("type", "state")
        .put("available", available)
        .put("why", why ?: JSONObject.NULL)
        .put("castState", castState)
        .put("device", device ?: JSONObject.NULL)
        .toString()

    fun media(s: CastMediaState): String = JSONObject()
        .put("type", "media")
        .put("playerState", s.playerState)
        .put("idleReason", s.idleReason ?: JSONObject.NULL)
        .put("position", s.positionSeconds)
        .put("duration", s.durationSeconds)
        .put("volume", s.volume ?: JSONObject.NULL)
        .put("muted", s.muted)
        .toString()

    fun ended(): String = JSONObject().put("type", "ended").toString()

    fun reply(id: Int, ok: Boolean, error: String? = null, device: String? = null): String = JSONObject()
        .put("type", "reply")
        .put("id", id)
        .put("ok", ok)
        .put("error", error ?: JSONObject.NULL)
        .put("device", device ?: JSONObject.NULL)
        .toString()

    /** `CastState` → the web sender's names. */
    fun castState(state: Int): String = when (state) {
        2 -> "NOT_CONNECTED"
        3 -> "CONNECTING"
        4 -> "CONNECTED"
        else -> "NO_DEVICES_AVAILABLE"
    }

    /** `MediaStatus.PLAYER_STATE_*` → the web sender's names. */
    fun playerState(state: Int): String = when (state) {
        1 -> "IDLE"
        2 -> "PLAYING"
        3 -> "PAUSED"
        4 -> "BUFFERING"
        5 -> "LOADING"
        else -> "UNKNOWN"
    }

    /** `MediaStatus.IDLE_REASON_*` → the web sender's names (null when there is none). */
    fun idleReason(reason: Int): String? = when (reason) {
        1 -> "FINISHED"
        2 -> "CANCELLED"
        3 -> "INTERRUPTED"
        4 -> "ERROR"
        else -> null
    }

    private fun isWebUrl(s: String): Boolean {
        val u = s.toHttpUrlOrNull() ?: return false
        return u.scheme == "http" || u.scheme == "https"
    }

    private fun number(o: JSONObject, key: String): Double? =
        if (!o.has(key) || o.isNull(key)) null else o.optDouble(key).takeIf { it.isFinite() }

    private fun JSONObject.optNullableString(key: String): String? =
        if (!has(key) || isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }

    private fun JSONArray.strings(): List<String> = (0 until length()).mapNotNull { optString(it).takeIf { s -> s.isNotEmpty() } }
}
