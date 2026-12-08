package app.reel.android.web

import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle

/** What the page's `__reelPip.state()` reports (#480): is a video playing, and its size. */
data class PipState(val playing: Boolean, val width: Int, val height: Int)

/** The pure part of picture-in-picture (#480), unit-tested without Android. */
object PipPolicy {
    /** How often the shell asks the page whether a video plays, while the app is visible. */
    const val POLL_MS = 1000L

    /**
     * `evaluateJavascript` hands back the page's answer JSON-encoded: `"1:1920:1080"` (quotes included),
     * `""` when there's no video, `null` before the web app has loaded (or on another origin's page).
     */
    fun parse(result: String?): PipState? {
        val parts = result?.trim()?.removeSurrounding("\"")?.split(':') ?: return null
        if (parts.size != 3) return null
        val playing = when (parts[0]) {
            "1" -> true
            "0" -> false
            else -> return null
        }
        val width = parts[1].toIntOrNull()?.takeIf { it >= 0 } ?: return null
        val height = parts[2].toIntOrNull()?.takeIf { it >= 0 } ?: return null
        return PipState(playing, width, height)
    }

    /** Leave for PiP only while a video plays; a paused title or a browse page closes the app as before. */
    fun shouldEnter(supported: Boolean, state: PipState?): Boolean = supported && state?.playing == true

    /**
     * The PiP window's aspect ratio as width to height. Android refuses anything wider than 2.39:1 or
     * taller than 1:2.39 (a wide film is clamped just inside, as float rounding can reject the limit
     * itself); an unknown size gets 16:9.
     */
    fun aspect(width: Int, height: Int): Pair<Int, Int> {
        if (width <= 0 || height <= 0) return 16 to 9
        val ratio = width.toDouble() / height
        return when {
            ratio > MAX_RATIO -> 238 to 100
            ratio < 1 / MAX_RATIO -> 100 to 238
            else -> width to height
        }
    }

    private const val MAX_RATIO = 2.38
}

/**
 * Picture-in-picture for Reel Web on phones (#480). WebView has no Picture-in-Picture API, so the whole
 * activity goes into PiP and the page shows only its video there (`lib/shellPip.ts` in the web app).
 *
 * PiP adds no bridge (the only one is Cast's channel, [CastBridge]): the page can't ask for PiP. The app calls the page's
 * `window.__reelPip` with `evaluateJavascript`: `state()` every [PipPolicy.POLL_MS] while the app is
 * visible, to know whether leaving should open PiP and the video's aspect ratio; `enter()`/`exit()` as the
 * window goes in and out of PiP; `toggle()` for the PiP window's play/pause button; `stop()` when the PiP
 * window is closed, so the video doesn't keep playing unseen.
 *
 * Android 12+ enters PiP by itself on Home or a swipe away (auto-enter, set while a video plays);
 * Android 8–11 enters it from `onUserLeaveHint`. Android 7 and Android TV have none of this.
 */
class PictureInPicture(
    private val activity: ComponentActivity,
    private val web: () -> WebView?,
    tv: Boolean,
    /** In PiP: the page must count as visible (WebView.onResume), or Chromium stops drawing its video. */
    private val onEntered: () -> Unit,
    /** The PiP window was closed: the activity stays stopped, so the page goes to the background. */
    private val onClosed: () -> Unit,
) {
    val supported: Boolean = !tv &&
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    private var state: PipState? = null
    private val handler = Handler(Looper.getMainLooper())
    private val poll = object : Runnable {
        override fun run() {
            ask(STATE)
            handler.postDelayed(this, PipPolicy.POLL_MS)
        }
    }
    private var receiver: BroadcastReceiver? = null

    /**
     * Android 8–11 asked for PiP from `onUserLeaveHint`; `onPause` follows at once, before the mode change
     * arrives, and must not pause the page.
     */
    var entering: Boolean = false
        private set

    /** From `onStart`: follow the page while the app can be seen (in PiP too). */
    fun start() {
        if (!supported) return
        handler.removeCallbacks(poll)
        handler.post(poll)
    }

    /** From `onStop`. */
    fun stop() = handler.removeCallbacks(poll)

    /** Android 8–11: Home or Recents during playback opens PiP (12+ does it by itself). */
    fun onUserLeaveHint() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return
        if (!PipPolicy.shouldEnter(supported, state)) return
        try {
            entering = activity.enterPictureInPictureMode(params())
        } catch (e: IllegalStateException) {
            // PiP turned off for this app in system settings, or the activity is already leaving.
        }
    }

    fun onModeChanged(inPip: Boolean) {
        if (!supported) return
        entering = false
        if (inPip) {
            onEntered()
            listen()
            ask(ENTER)
            return
        }
        unlisten()
        // Closed rather than expanded: the activity is already stopped (CREATED), not about to resume.
        if (activity.lifecycle.currentState == Lifecycle.State.CREATED) {
            ask(STOP)
            onClosed()
        } else {
            ask(EXIT)
        }
    }

    fun release() {
        handler.removeCallbacksAndMessages(null)
        unlisten()
    }

    private fun ask(script: String) {
        web()?.evaluateJavascript(script) { update(PipPolicy.parse(it)) }
    }

    private fun update(new: PipState?) {
        if (new == state || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        state = new
        try {
            activity.setPictureInPictureParams(params())
        } catch (e: IllegalStateException) {
            // Not allowed right now (activity finishing); the next answer tries again.
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private fun params(): PictureInPictureParams {
        val s = state
        val (w, h) = PipPolicy.aspect(s?.width ?: 0, s?.height ?: 0)
        return PictureInPictureParams.Builder()
            .setAspectRatio(Rational(w, h))
            .setActions(if (s != null) listOf(playPause(s.playing)) else emptyList())
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    setAutoEnterEnabled(PipPolicy.shouldEnter(supported, s))
                    setSeamlessResizeEnabled(false) // video: no cross-fade of stretched frames
                }
            }
            .build()
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private fun playPause(playing: Boolean): RemoteAction {
        val label = activity.getString(if (playing) R.string.pip_pause else R.string.pip_play)
        val icon = Icon.createWithResource(activity, if (playing) R.drawable.ic_pip_pause else R.drawable.ic_pip_play)
        val intent = Intent(ACTION_TOGGLE).setPackage(activity.packageName)
        val pending = PendingIntent.getBroadcast(
            activity,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return RemoteAction(icon, label, label, pending)
    }

    /** The play/pause button's broadcast, only while in PiP; not exported (the PendingIntent is ours). */
    private fun listen() {
        if (receiver != null) return
        val r = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == ACTION_TOGGLE) ask(TOGGLE)
            }
        }
        ContextCompat.registerReceiver(activity, r, IntentFilter(ACTION_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = r
    }

    private fun unlisten() {
        receiver?.let { activity.unregisterReceiver(it) }
        receiver = null
    }

    private companion object {
        const val ACTION_TOGGLE = "app.reel.android.web.PIP_TOGGLE"

        // Each answers the state afterwards. A page without the hook (still loading, an older server, the
        // sign-in page) answers null.
        private fun call(method: String) =
            "(function(p){return p ? (p.$method(), p.state()) : null})(window.__reelPip)"

        val STATE = call("state")
        val ENTER = call("enter")
        val TOGGLE = call("toggle")
        val EXIT = call("exit")
        val STOP = call("stop")
    }
}
