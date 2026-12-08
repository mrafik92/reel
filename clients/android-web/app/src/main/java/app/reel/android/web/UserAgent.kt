package app.reel.android.web

/**
 * The shell's identity, appended to WebView's own user agent. The page can't call into the app (no
 * JavaScript bridge, #225), so these tokens are the only thing that tell the web client it runs inside
 * Reel Web for Android: `ReelAndroidWeb/<version>`, plus ` (TV)` on Android TV (#229 reads it), then
 * `ReelSignIn/1` when the app takes provider sign-ins back from the browser ([SignInReturn], #511).
 */
object UserAgent {
    const val PRODUCT = "ReelAndroidWeb"
    const val SIGN_IN = "ReelSignIn/1"

    fun token(versionName: String, tv: Boolean): String = "$PRODUCT/$versionName" + (if (tv) " (TV)" else "") + " $SIGN_IN"

    fun extend(base: String, versionName: String, tv: Boolean): String {
        val stripped = base.replace(Regex("""\s*$PRODUCT/\S+( \(TV\))?( ReelSignIn/\S+)?"""), "").trimEnd()
        return "$stripped ${token(versionName, tv)}".trimStart()
    }
}
