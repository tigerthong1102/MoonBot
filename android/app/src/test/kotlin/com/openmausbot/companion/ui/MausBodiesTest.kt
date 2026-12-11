// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotSame
import kotlin.test.assertSame
import kotlin.test.assertTrue
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MausBodiesTest {

    @Test
    fun `every body parses to a closed path inside the face box`() {
        for (id in MausBodies.order) {
            val path = MausSilhouette.inFaceBox(id)
            assertFalse(path.isEmpty, "$id parsed to nothing")
            val bounds = MausSilhouette.faceBoxBounds(id)
            assertTrue(bounds.width > 0f, "$id has no width")
            assertTrue(bounds.height > 0f, "$id has no height")
            assertTrue(bounds.left >= -1f, "$id overflows the face box to the left")
            assertTrue(bounds.top >= -1f, "$id overflows the face box above")
            assertTrue(bounds.right <= MausSilhouette.FACE_BOX + 1f, "$id overflows the face box to the right")
            assertTrue(bounds.bottom <= MausSilhouette.FACE_BOX + 1f, "$id overflows the face box below")
            val hull = path.getBounds()
            assertTrue(hull.left <= bounds.left + 0.5f && hull.right >= bounds.right - 0.5f, "$id bounds do not match its path")
            assertTrue(hull.top <= bounds.top + 0.5f && hull.bottom >= bounds.bottom - 0.5f, "$id bounds do not match its path")
        }
    }

    @Test
    fun `an unknown body falls back to the cursor`() {
        assertEquals(21, MausBodies.order.count { it.startsWith("obj-") })
        assertEquals("obj-mug", MausBodies.body("obj-mug").id)
        assertEquals("cursor", MausBodies.body("hexagram").id)
        assertEquals("cursor", MausBodies.body(null).id)
        assertEquals("cursor", MausBodies.body("").id)
        assertEquals(MausBodies.DEFAULT_ID, MausSilhouette.defaultBody)
    }

    @Test
    fun `an unknown body draws the cursor`() {
        assertEquals(MausSilhouette.faceBoxBounds("cursor"), MausSilhouette.faceBoxBounds("hexagram"))
        assertEquals(MausSilhouette.faceBoxBounds("cursor"), MausSilhouette.faceBoxBounds(null))
        assertEquals(MausSilhouette.anchor("cursor"), MausSilhouette.anchor("hexagram"))
        assertSame(MausSilhouette.inFaceBox("cursor"), MausSilhouette.inFaceBox(null))
    }

    @Test
    fun `every anchor places a face inside its body`() {
        for (id in MausBodies.order) {
            val anchor = MausSilhouette.anchor(id)
            assertTrue(anchor.scale > 0f, "$id has no face")
            assertTrue(anchor.scale <= 1.5f, "$id inflates the face")
            val bounds = MausSilhouette.faceBoxBounds(id)
            assertTrue(anchor.x in bounds.left - 1f..bounds.right + 1f, "$id anchors its face outside its own body")
            assertTrue(anchor.y in bounds.top - 1f..bounds.bottom + 1f, "$id anchors its face outside its own body")
        }
    }

    @Test
    fun `every classic shape has room for at least the default face`() {
        val scales = MausBodies.order.filterNot { it.startsWith("obj-") }.map { MausSilhouette.anchor(it).scale }.toSet()
        assertTrue(scales.all { it >= MausSilhouette.anchor("cursor").scale })
    }

    @Test
    fun `the parser understands the catalog's path grammar`() {
        val square = MausSilhouette.parse(
            """
            M0 0 C0 0 10 0 10 0 C10 0 10 10 10 10
            C10 10 0 10 0 10 C0 10 0 0 0 0Z
            """,
        ).getBounds()
        assertEquals(0f, square.left, 0.0001f)
        assertEquals(0f, square.top, 0.0001f)
        assertEquals(10f, square.right, 0.0001f)
        assertEquals(10f, square.bottom, 0.0001f)
        val negative = MausSilhouette.parse("M-2.5 0 C-2.5 0 1e1 -5 10 -5Z").getBounds()
        assertEquals(-2.5f, negative.left, 0.0001f)
        assertEquals(-5f, negative.top, 0.0001f)
    }

    @Test
    fun `each body is parsed once and cached separately`() {
        for (id in MausBodies.order) {
            assertSame(MausSilhouette.inFaceBox(id), MausSilhouette.inFaceBox(id), "$id was parsed twice")
        }
        assertNotSame(MausSilhouette.inFaceBox("cursor"), MausSilhouette.inFaceBox("star"))
    }
}
