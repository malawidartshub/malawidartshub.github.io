package mw.malawidartshub.live

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.view.Surface
import com.pedro.encoder.input.sources.OrientationConfig
import com.pedro.encoder.input.sources.OrientationForced
import com.pedro.encoder.input.sources.video.VideoSource

/**
 * Video source fed with finished pictures from the MDH Live page
 * (two cameras side by side + scoreboard + logo), used when more than one camera is on air.
 */
class FrameSource : VideoSource() {
  @Volatile private var frame: Bitmap? = null
  @Volatile private var running = false
  private var thread: Thread? = null
  private var surface: Surface? = null
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)

  fun update(bitmap: Bitmap) { frame = bitmap }

  override fun create(width: Int, height: Int, fps: Int, rotation: Int): Boolean = true

  override fun start(surfaceTexture: SurfaceTexture) {
    this.surfaceTexture = surfaceTexture
    if (running) return
    val rotate = rotation == 90 || rotation == 270
    val bw = if (rotate) height else width
    val bh = if (rotate) width else height
    surfaceTexture.setDefaultBufferSize(bw, bh)
    surface = Surface(surfaceTexture)
    running = true
    thread = Thread {
      val dst = Rect(0, 0, bw, bh)
      val interval = 1000L / maxOf(fps, 1)
      while (running) {
        val t0 = System.currentTimeMillis()
        try {
          val c = surface?.lockCanvas(null)
          if (c != null) {
            val f = frame
            if (f != null && !f.isRecycled) c.drawBitmap(f, null, dst, paint) else c.drawColor(Color.BLACK)
            surface?.unlockCanvasAndPost(c)
          }
        } catch (_: Exception) {}
        val dt = System.currentTimeMillis() - t0
        if (dt < interval) try { Thread.sleep(interval - dt) } catch (_: InterruptedException) { break }
      }
    }.also { it.start() }
  }

  override fun stop() {
    running = false
    try { thread?.join(500) } catch (_: Exception) {}
    thread = null
    try { surface?.release() } catch (_: Exception) {}
    surface = null
  }

  override fun release() { frame = null }

  override fun isRunning(): Boolean = running

  override fun getOrientationConfig(): OrientationConfig {
    val isPortrait = (rotation == 90 || rotation == 270) != (height > width)
    return OrientationConfig(cameraOrientation = 0, isPortrait = isPortrait, forced = OrientationForced.NONE)
  }
}
