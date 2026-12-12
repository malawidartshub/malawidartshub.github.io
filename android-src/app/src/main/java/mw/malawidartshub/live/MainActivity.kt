package mw.malawidartshub.live

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import com.pedro.common.ConnectChecker
import com.pedro.encoder.input.gl.render.filters.`object`.ImageFilterRender
import com.pedro.encoder.input.sources.audio.MicrophoneSource
import com.pedro.encoder.input.sources.video.Camera2Source
import com.pedro.encoder.utils.gl.TranslateTo
import com.pedro.library.multiple.MultiStream
import com.pedro.library.multiple.MultiType
import org.json.JSONArray
import org.json.JSONObject

/**
 * MDH Live (Android).
 * The whole app UI is the MDH Live web app (scoring, rooms, settings).
 * This activity adds what a browser cannot do: encode this phone's camera with the
 * MDH overlay (logo + scoreboard, drawn by the web app) and push it over RTMP/RTMPS
 * straight to Facebook / YouTube / TikTok / any RTMP platform — several at once.
 */
class MainActivity : Activity(), SurfaceHolder.Callback {

  companion object {
    const val APP_URL = "https://malawidartshub.github.io/live/?app=android"
    const val MAX_DEST = 5
    const val REQ_PERMS = 7
    const val REQ_FILES = 8
  }

  private lateinit var web: WebView
  private lateinit var preview: SurfaceView
  private var stream: MultiStream? = null
  private var camera: Camera2Source? = null
  private var overlay: ImageFilterRender? = null
  private var lastOverlay: android.graphics.Bitmap? = null
  private var frameSource: FrameSource? = null
  private var framesMode = false
  private val clearBitmap by lazy { android.graphics.Bitmap.createBitmap(2, 2, android.graphics.Bitmap.Config.ARGB_8888) }
  private var surfaceReady = false
  private var landscape = true
  private var destinations: List<Pair<String, String>> = emptyList() // name, url
  private var pendingWebPermission: PermissionRequest? = null
  private var pendingStudio: Pair<Boolean, Int>? = null
  private var fileCallback: android.webkit.ValueCallback<Array<Uri>>? = null

  private val checkers = Array<ConnectChecker>(MAX_DEST) { i ->
    object : ConnectChecker {
      override fun onConnectionStarted(url: String) = event(i, "connecting", "")
      override fun onConnectionSuccess() = event(i, "live", "")
      override fun onConnectionFailed(reason: String) {
        val client = stream?.getStreamClient(MultiType.RTMP, i)
        if (client != null && client.reTry(3000, reason)) event(i, "retrying", reason)
        else { event(i, "failed", reason); stopDest(i) }
      }
      override fun onDisconnect() = event(i, "stopped", "")
      override fun onAuthError() { event(i, "failed", "Stream key refused"); stopDest(i) }
      override fun onAuthSuccess() {}
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    val root = FrameLayout(this)
    root.setBackgroundColor(Color.parseColor("#0b0b0b"))
    preview = SurfaceView(this).apply { visibility = View.GONE }
    preview.holder.addCallback(this)
    web = WebView(this)
    root.addView(preview, FrameLayout.LayoutParams(-1, -1))
    root.addView(web, FrameLayout.LayoutParams(-1, -1))
    setContentView(root)

    web.setBackgroundColor(Color.TRANSPARENT)
    web.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = false
      userAgentString = "$userAgentString MDHLiveAndroid/1"
    }
    web.addJavascriptInterface(Bridge(), "MDHNative")
    web.webChromeClient = object : WebChromeClient() {
      // Lets "Add pictures / videos" open the phone's gallery
      override fun onShowFileChooser(view: WebView, callback: android.webkit.ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        val pick = Intent(Intent.ACTION_GET_CONTENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
        }
        return try { startActivityForResult(Intent.createChooser(pick, "Choose sponsor pictures or videos"), REQ_FILES); true }
        catch (e: Exception) { fileCallback = null; callback.onReceiveValue(null); false }
      }
      override fun onPermissionRequest(request: PermissionRequest) {
        runOnUiThread {
          if (hasPerms()) request.grant(request.resources)
          else { pendingWebPermission = request; askPerms() }
        }
      }
    }
    web.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
        val u = req.url
        if (u.host == "malawidartshub.github.io") return false
        // Restream, Facebook, YouTube, TikTok … open in the phone's browser
        openInBrowser(u)
        return true
      }
    }
    val start = intent?.data?.takeIf { it.host == "malawidartshub.github.io" }?.let {
      it.buildUpon().appendQueryParameter("app", "android").build().toString()
    } ?: APP_URL
    web.loadUrl(start)
    if (!hasPerms()) askPerms()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    intent.data?.takeIf { it.host == "malawidartshub.github.io" }?.let {
      web.loadUrl(it.buildUpon().appendQueryParameter("app", "android").build().toString())
    }
  }

  // ---------- permissions ----------
  private fun hasPerms() =
    checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED &&
      checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  private fun askPerms() =
    requestPermissions(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO), REQ_PERMS)

  @Deprecated("Activity result API not used in this simple app")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != REQ_FILES) return
    val cb = fileCallback ?: return
    fileCallback = null
    if (resultCode != RESULT_OK || data == null) { cb.onReceiveValue(null); return }
    val uris = mutableListOf<Uri>()
    data.clipData?.let { clip -> for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri) }
    if (uris.isEmpty()) data.data?.let { uris.add(it) }
    cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
  }

  override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, results: IntArray) {
    super.onRequestPermissionsResult(code, perms, results)
    pendingWebPermission?.let { if (hasPerms()) it.grant(it.resources) else it.deny() }
    pendingWebPermission = null
    pendingStudio?.let { (l, q) ->
      pendingStudio = null
      if (hasPerms()) { val ok = setupStudio(l, q); studioEvent(if (ok) "ready" else "error", if (ok) "" else "Camera could not start") }
      else studioEvent("error", "Camera and microphone permission are needed for the Studio")
    }
  }

  // ---------- native studio camera ----------
  private fun studioEvent(state: String, msg: String) {
    val js = JSONObject().put("studio", state).put("message", msg).toString()
    runOnUiThread { web.evaluateJavascript("window.MDHNativeStudio && window.MDHNativeStudio($js)", null) }
  }

  private fun setupStudio(isLandscape: Boolean, quality: Int): Boolean {
    if (!hasPerms()) { pendingStudio = isLandscape to quality; askPerms(); return true }
    releaseStream()
    landscape = isLandscape
    requestedOrientation = if (isLandscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                           else ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
    val cam = Camera2Source(this)
    val s = MultiStream(this, checkers, null, null, null, cam, MicrophoneSource())
    val w = if (quality == 480) 854 else 1280
    val h = if (quality == 480) 480 else 720
    val bitrate = if (quality == 480) 1_200_000 else 2_500_000
    val ok = try {
      s.prepareVideo(w, h, bitrate, 30, 2, if (isLandscape) 0 else 90) &&
        s.prepareAudio(44100, true, 128_000, echoCanceler = true, noiseSuppressor = true)
    } catch (e: Exception) { false }
    if (!ok) { try { s.release() } catch (_: Exception) {}; return false }
    for (i in 0 until MAX_DEST) s.getStreamClient(MultiType.RTMP, i).setReTries(10)
    stream = s; camera = cam; framesMode = false; frameSource = null
    attachOverlay()
    preview.visibility = View.VISIBLE
    if (surfaceReady && !s.isOnPreview) s.startPreview(preview)
    return true
  }

  /**
   * The video engine throws away all picture layers whenever the camera view restarts
   * (e.g. when the phone turns sideways), so the scoreboard layer is re-created each time.
   */
  private fun attachOverlay() {
    val s = stream ?: return
    val ov = ImageFilterRender()
    s.getGlInterface().setFilter(ov)   // replaces layer 0, or adds it if the engine has none
    overlay = ov
    applyOverlay()
  }

  /** Put the latest scoreboard/logo picture on the layer. */
  private fun applyOverlay() {
    val ov = overlay ?: return
    ov.setScale(100f, 100f)
    ov.setPosition(TranslateTo.TOP_LEFT)
    val src = if (framesMode) clearBitmap else lastOverlay
    if (src != null) {
      ov.setImage(src.copy(android.graphics.Bitmap.Config.ARGB_8888, false))
      if (!framesMode) studioEvent("overlay", "${src.width}x${src.height}")
    }
  }

  private fun setFrames(on: Boolean): Boolean {
    val s = stream ?: return false
    if (on == framesMode) return true
    return try {
      if (on) {
        val fs = FrameSource()
        s.changeVideoSource(fs)
        frameSource = fs; camera = null
      } else {
        val cam = Camera2Source(this)
        s.changeVideoSource(cam)
        camera = cam; frameSource = null
      }
      framesMode = on
      applyOverlay()
      true
    } catch (e: Exception) { false }
  }

  private fun releaseStream() {
    stream?.let { s ->
      try { stopAll() } catch (_: Exception) {}
      try { if (s.isOnPreview) s.stopPreview() } catch (_: Exception) {}
      try { s.release() } catch (_: Exception) {}
    }
    stream = null; camera = null; overlay = null; frameSource = null; framesMode = false
    preview.visibility = View.GONE
    requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
  }

  private val active = mutableSetOf<Int>()

  private fun stopDest(i: Int) {
    runOnUiThread {
      val s = stream ?: return@runOnUiThread
      try { s.stopStream(MultiType.RTMP, i) } catch (_: Exception) {}
      active.remove(i)
      if (active.isEmpty() && s.isStreaming) try { s.stopStream() } catch (_: Exception) {}
    }
  }

  private fun stopAll() {
    val s = stream ?: return
    for (i in active.toList()) try { s.stopStream(MultiType.RTMP, i) } catch (_: Exception) {}
    active.clear()
    if (s.isStreaming) try { s.stopStream() } catch (_: Exception) {}
    destinations = emptyList()
  }

  private fun event(i: Int, state: String, msg: String) {
    val name = destinations.getOrNull(i)?.first ?: "Platform ${i + 1}"
    val js = JSONObject().put("index", i).put("name", name).put("state", state).put("message", msg).toString()
    runOnUiThread { web.evaluateJavascript("window.MDHNativeEvent && window.MDHNativeEvent($js)", null) }
  }

  // SurfaceHolder
  override fun surfaceCreated(holder: SurfaceHolder) {
    surfaceReady = true
    stream?.let { if (!it.isOnPreview) it.startPreview(preview) }
    preview.postDelayed({ attachOverlay() }, 300)
    preview.postDelayed({ applyOverlay() }, 1500)
  }
  override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
    stream?.getGlInterface()?.setPreviewResolution(width, height)
  }
  override fun surfaceDestroyed(holder: SurfaceHolder) {
    surfaceReady = false
    stream?.let { if (it.isOnPreview && !it.isStreaming) it.stopPreview() }
  }

  /** Open in Chrome (not the Facebook/YouTube app) so pages like Live Producer show the stream key. */
  private fun openInBrowser(u: Uri) {
    val chrome = Intent(Intent.ACTION_VIEW, u).setPackage("com.android.chrome")
    try { startActivity(chrome); return } catch (_: Exception) {}
    try {
      val generic = Intent(Intent.ACTION_VIEW, Uri.parse("https://"))
      val browser = packageManager.resolveActivity(generic, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
      if (browser != null && browser != "android") { startActivity(Intent(Intent.ACTION_VIEW, u).setPackage(browser)); return }
    } catch (_: Exception) {}
    try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
  }

  override fun onBackPressed() {
    if (web.canGoBack()) web.goBack() else super.onBackPressed()
  }

  override fun onDestroy() {
    releaseStream()
    web.destroy()
    super.onDestroy()
  }

  // ---------- bridge used by the web app ----------
  inner class Bridge {
    @JavascriptInterface fun version(): String = "1"

    @JavascriptInterface fun startStudio(isLandscape: Boolean, quality: Int): Boolean {
      var ok = false
      val done = java.util.concurrent.CountDownLatch(1)
      runOnUiThread { ok = try { setupStudio(isLandscape, quality) } catch (e: Exception) { false }; done.countDown() }
      done.await(5, java.util.concurrent.TimeUnit.SECONDS)
      return ok
    }

    @JavascriptInterface fun stopStudio() = runOnUiThread { releaseStream() }

    @JavascriptInterface fun zoomRange(): String = try {
      val r = camera?.getZoomRange(); if (r != null) "${r.lower},${r.upper}" else "1,1"
    } catch (_: Exception) { "1,1" }

    @JavascriptInterface fun setZoom(level: Float) = runOnUiThread {
      try { camera?.let { c -> val r = c.getZoomRange(); c.setZoom(level.coerceIn(r.lower, r.upper)) } } catch (_: Exception) {}
    }

    @JavascriptInterface fun flipCamera() = runOnUiThread { try { camera?.switchCamera() } catch (_: Exception) {} }

    /** Transparent PNG (data URL) with the MDH logo + scoreboard, same size as the stream. */
    @JavascriptInterface fun setOverlay(dataUrl: String) {
      val b64 = dataUrl.substringAfter(",", "")
      if (b64.isEmpty()) return
      val bytes = Base64.decode(b64, Base64.DEFAULT)
      val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return
      runOnUiThread { lastOverlay = bmp; applyOverlay() }
    }

    /** JSON array of {name, url} with full rtmp(s)://server/key URLs. */
    @JavascriptInterface fun goLive(json: String): Boolean {
      val arr = try { JSONArray(json) } catch (_: Exception) { return false }
      val list = (0 until minOf(arr.length(), MAX_DEST)).map { arr.getJSONObject(it) }
        .map { it.optString("name", "Platform") to it.optString("url", "") }
        .filter { it.second.startsWith("rtmp://") || it.second.startsWith("rtmps://") }
      if (list.isEmpty()) return false
      runOnUiThread {
        val s = stream ?: return@runOnUiThread event(0, "failed", "Camera not ready")
        destinations = list
        attachOverlay()
        list.forEachIndexed { i, d ->
          try { s.startStream(MultiType.RTMP, i, d.second); active.add(i) } catch (e: Exception) { event(i, "failed", e.message ?: "start failed") }
        }
      }
      return true
    }

    @JavascriptInterface fun endLive() = runOnUiThread { stopAll() }

    /** true = encode the page's mixed picture (two cameras), false = this phone's camera + overlay */
    @JavascriptInterface fun setFramesMode(on: Boolean): Boolean {
      var ok = false
      val done = java.util.concurrent.CountDownLatch(1)
      runOnUiThread { ok = setFrames(on); done.countDown() }
      done.await(5, java.util.concurrent.TimeUnit.SECONDS)
      return ok
    }

    @JavascriptInterface fun pushFrame(dataUrl: String) {
      val fs = frameSource ?: return
      val b64 = dataUrl.substringAfter(",", "")
      if (b64.isEmpty()) return
      val bytes = Base64.decode(b64, Base64.DEFAULT)
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { fs.update(it) }
    }

    @JavascriptInterface fun openExternal(url: String) = runOnUiThread { openInBrowser(Uri.parse(url)) }
  }
}
