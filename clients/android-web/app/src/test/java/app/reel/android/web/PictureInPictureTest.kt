package app.reel.android.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/** Picture-in-picture (#480): the page's answer, when to enter, and the window's shape. */
class PictureInPictureTest {
    @Test fun parsesThePagesAnswerAsEvaluateJavascriptHandsItBack() {
        assertEquals(PipState(true, 1920, 1080), PipPolicy.parse("\"1:1920:1080\""))
        assertEquals(PipState(false, 1280, 534), PipPolicy.parse("\"0:1280:534\""))
    }

    @Test fun noVideoNoHookOrGarbageIsNoState() {
        listOf(null, "null", "\"\"", "", "\"1:1920\"", "\"2:1920:1080\"", "\"1:-1:1080\"", "\"1:a:b\"", "{}")
            .forEach { assertNull("answer $it", PipPolicy.parse(it)) }
    }

    @Test fun entersOnlyWhileAVideoPlays() {
        assertTrue(PipPolicy.shouldEnter(true, PipState(true, 1920, 1080)))
        assertFalse(PipPolicy.shouldEnter(true, PipState(false, 1920, 1080)))
        assertFalse(PipPolicy.shouldEnter(true, null))
        // Android TV, Android 7 or PiP missing on the device
        assertFalse(PipPolicy.shouldEnter(false, PipState(true, 1920, 1080)))
    }

    @Test fun aspectRatioFollowsTheVideoInsideAndroidsLimits() {
        assertEquals(1920 to 1080, PipPolicy.aspect(1920, 1080))
        assertEquals(1920 to 816, PipPolicy.aspect(1920, 816)) // 2.35:1 scope
        assertEquals(238 to 100, PipPolicy.aspect(1920, 800)) // 2.4:1, just past Android's limit
        assertEquals(238 to 100, PipPolicy.aspect(1920, 804)) // 2.388:1, too close to the limit to risk
        assertEquals(100 to 238, PipPolicy.aspect(400, 1000)) // a tall phone video
        assertEquals(16 to 9, PipPolicy.aspect(0, 0)) // no frame yet
    }

    @Test fun mainActivitySupportsPictureInPicture() {
        val manifest = DocumentBuilderFactory.newInstance()
            .apply { isNamespaceAware = true }
            .newDocumentBuilder()
            .parse(File("src/main/AndroidManifest.xml"))
            .documentElement
        val activities = manifest.getElementsByTagName("activity")
        val main = (0 until activities.length).map { activities.item(it) as Element }
            .single { it.getAttributeNS(ANDROID, "name") == ".MainActivity" }
        assertEquals("true", main.getAttributeNS(ANDROID, "supportsPictureInPicture"))
        // PiP resizes the activity: a restart would reload the page and stop the video.
        val changes = main.getAttributeNS(ANDROID, "configChanges").split('|')
        assertTrue(changes.containsAll(listOf("screenSize", "smallestScreenSize", "screenLayout", "orientation")))
    }

    private companion object {
        const val ANDROID = "http://schemas.android.com/apk/res/android"
    }
}
