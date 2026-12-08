package app.reel.android.web

/**
 * Coming back from "Continue with Google" (#511). Google refuses to sign in inside a WebView, so the
 * provider runs in the system browser ([LinkPolicy] sends it there). The server's callback then sends
 * that browser to `reelweb://oidc#ticket=…` instead of its own `/login/oidc` page, and this activity
 * loads `/login/oidc#ticket=…` in the WebView, which still holds the sign-in's binding secret (#149).
 *
 * Anyone can open a `reelweb:` link, so only the two shapes the server sends get through. A ticket on
 * its own is useless: the server only swaps it for a session together with the binding that started it.
 */
object SignInReturn {
    const val SCHEME = "reelweb"
    const val HOST = "oidc"

    /** The callback's fragments: a ticket (43-char base64url token) or one of its error words. */
    private val fragment = Regex("""ticket=[A-Za-z0-9_-]{16,128}|error=(denied|expired|failed)""")

    /** The page to load for [link], or null when it isn't a sign-in return. */
    fun target(server: ServerAddress, link: String): String? {
        val prefix = "$SCHEME://$HOST"
        if (!link.startsWith(prefix, ignoreCase = true)) return null
        val rest = link.substring(prefix.length).removePrefix("/")
        if (!rest.startsWith("#")) return null
        val frag = rest.substring(1)
        if (!fragment.matches(frag)) return null
        return "${server.origin}/login/oidc#$frag"
    }
}
