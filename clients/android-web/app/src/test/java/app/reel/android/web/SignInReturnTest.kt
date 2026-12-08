package app.reel.android.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SignInReturnTest {
    private val server = ServerAddress.parse("https://reel.example.org")!!
    private val ticket = "Ab-_0123456789abcdefghijklmnopqrstuvwxyzABC"
    private fun target(link: String) = SignInReturn.target(server, link)

    @Test fun ticketGoesToTheReturnPage() {
        assertEquals("https://reel.example.org/login/oidc#ticket=$ticket", target("reelweb://oidc#ticket=$ticket"))
        assertEquals("https://reel.example.org/login/oidc#ticket=$ticket", target("reelweb://oidc/#ticket=$ticket"))
    }

    @Test fun errorsGoToTheReturnPage() {
        assertEquals("https://reel.example.org/login/oidc#error=denied", target("reelweb://oidc#error=denied"))
        assertEquals("https://reel.example.org/login/oidc#error=expired", target("reelweb://oidc#error=expired"))
    }

    @Test fun anythingElseIsIgnored() {
        assertNull(target("reelweb://oidc"))
        assertNull(target("reelweb://oidc#"))
        assertNull(target("reelweb://other#ticket=$ticket"))
        assertNull(target("reelweb://oidc.evil#ticket=$ticket"))
        assertNull(target("reelweb://oidc/path#ticket=$ticket"))
        assertNull(target("reelweb://oidc?x=1#ticket=$ticket"))
        assertNull(target("reelweb://oidc#ticket=short"))
        assertNull(target("reelweb://oidc#ticket=$ticket&next=//evil"))
        assertNull(target("reelweb://oidc#ticket=$ticket/../../admin"))
        assertNull(target("reelweb://oidc#error=<script>"))
        assertNull(target("https://reel.example.org/login/oidc#ticket=$ticket"))
    }
}
