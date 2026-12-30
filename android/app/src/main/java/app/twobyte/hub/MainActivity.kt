package app.twobyte.hub

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.*
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

private val origin = Uri.parse(BuildConfig.ORIGIN)
private val page = BuildConfig.ORIGIN + "/tools.html"
private fun local(uri: Uri) = uri.scheme == origin.scheme && uri.encodedAuthority == origin.encodedAuthority

class MainActivity : ComponentActivity() {
    private val updates = AppUpdates(this)
    private lateinit var web: WebView
    private lateinit var hub: Hub
    private var channel: WebMessagePort? = null
    private var camera: PermissionRequest? = null
    private var picker: ValueCallback<Array<Uri>>? = null
    private var checkingBack = false
    private var promptingAccount: String? = null
    private var widgetTarget: String? = null

    private fun readWidget(intent: Intent) {
        if (intent.action != TodayWidget.OPEN) return
        val tab = intent.getIntExtra("tab",-1)
        if (tab !in 0..2) return
        widgetTarget = JSONObject().put("tab",tab)
            .put("post",intent.getStringExtra("post").orEmpty().take(500)).toString()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readWidget(intent)
        sendWidgetTarget()
    }

    private fun sendWidgetTarget() {
        val target = widgetTarget ?: return
        val port = channel ?: return
        if (web.url != page) return
        port.postMessage(WebMessage(target))
        widgetTarget = null
    }

    private val grantCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        val request = camera ?: return@registerForActivityResult
        camera = null
        if (allowed && local(request.origin) && web.url == page)
            request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        else request.deny()
    }
    private val chooseImage = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        picker?.onReceiveValue(if (uri?.scheme == "content" && web.url == page) arrayOf(uri) else null)
        picker = null
    }
    private val notify = registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (promptingAccount == hub.owner) hub.reminders(allowed)
        promptingAccount = null
        updateSwitch()
    }

    private fun theme(dark: Boolean) {
        val color = if (dark) Color.rgb(14,15,16) else Color.rgb(247,247,246)
        web.setBackgroundColor(color)
        window.decorView.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, web).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) readWidget(intent)
        enableEdgeToEdge()
        ClassReminder.createChannel(this)
        hub = Hub(this)
        web = WebView(this)
        theme(hub.dark)
        val frame = FrameLayout(this)
        frame.addView(web)
        ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(frame)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        web.webChromeClient = Chrome()
        web.webViewClient = Client()
        onBackPressedDispatcher.addCallback(this) {
            if (!checkingBack) {
                checkingBack = true
                web.evaluateJavascript("window.androidBack?.()") { consumed ->
                    checkingBack = false
                    if (consumed != "true" && !isDestroyed) moveTaskToBack(true)
                }
            }
        }
        hub.restoreCookie { if (!isDestroyed) web.loadUrl(page) }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            if (!local(request.origin) || web.url != page || camera != null ||
                PermissionRequest.RESOURCE_VIDEO_CAPTURE !in request.resources) {
                request.deny()
            } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
            } else {
                camera = request
                grantCamera.launch(Manifest.permission.CAMERA)
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (camera === request) camera = null
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (view.url != page || picker != null) return false
            picker = callback
            chooseImage.launch("image/*")
            return true
        }
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
            if (req.isForMainFrame && req.url.toString() == page) return false
            if (!req.isForMainFrame || !req.hasGesture()) return true
            // The mobile site wraps Meet URLs in Chrome intent links. Hand only
            // their HTTPS address to Android, never arbitrary intent extras.
            val url = when {
                req.url.scheme in listOf("https","http") -> req.url
                req.url.scheme=="intent" && req.url.encodedAuthority=="meet.google.com" &&
                    req.url.path.orEmpty().matches(Regex("/[a-zA-Z0-9_/-]+")) ->
                    Uri.parse("https://meet.google.com").buildUpon().path(req.url.path).build()
                else -> return true
            }
            runCatching { startActivity(Intent(Intent.ACTION_VIEW,url).addCategory(Intent.CATEGORY_BROWSABLE)) }
                    .onFailure { Toast.makeText(this@MainActivity,"No app available to open this link",Toast.LENGTH_SHORT).show() }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? =
            hub.asset(req.url, local(req.url), req.isForMainFrame)

        override fun onPageStarted(view: WebView, url: String, icon: android.graphics.Bitmap?) {
            channel?.close()
            channel = null
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (url != page || view.url != page || isDestroyed || channel != null) return
            // Send a private message port to the bundled top-level document only.
            val ports = view.createWebMessageChannel()
            channel = ports[0]
            ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                    if (ports[0] !== channel || web.url != page) return
                    val data = runCatching { JSONObject(message.data ?: "") }.getOrNull() ?: return
                    when (data.optString("type")) {
                        "classTest" -> data.optJSONObject("reminder")?.let { ClassReminder.showTest(this@MainActivity,it) }
                        "tick" -> web.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK)
                        "updates" -> updates.checkForUpdate(manual=true)
                        "pinToday" -> TodayWidget.pin(this@MainActivity)
                        "state" -> {
                            theme(data.optBoolean("dark"))
                            hub.update(data)
                            updateSwitch()
                            sendWidgetTarget()
                        }
                        "notificationSettings" -> openNotificationSettings()
                        "toggle" -> {
                            if (hub.owner.isEmpty()) return
                            if (!hub.enabled && Build.VERSION.SDK_INT >= 33 &&
                                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                                val prefs=getSharedPreferences("hub",0)
                                if (prefs.getBoolean("askedNotification",false) &&
                                    !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                                    enableFromSettings()
                                } else {
                                    prefs.edit().putBoolean("askedNotification",true).apply()
                                    promptingAccount = hub.owner
                                    notify.launch(Manifest.permission.POST_NOTIFICATIONS)
                                }
                            } else if (!ClassReminder.channelEnabled(this@MainActivity)) {
                                enableFromSettings()
                            } else {
                                hub.reminders(!hub.enabled)
                                updateSwitch()
                            }
                        }
                    }
                }
            })
            view.postWebMessage(WebMessage("2byte", arrayOf(ports[1])),origin)
        }
    }

    private var pendingEnable:String?=null

    private fun enableFromSettings() {
        pendingEnable=hub.owner
        openNotificationSettings()
    }

    private fun openNotificationSettings() {
        val settings=Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,packageName)
        runCatching { startActivity(settings) }.onFailure {
            startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:"+packageName)))
        }
    }

    private fun updateSwitch() {
        channel?.postMessage(WebMessage(if (!ClassReminder.channelEnabled(this)) "blocked" else if (hub.enabled) "enabled" else "disabled"))
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        if (pendingEnable==hub.owner && ClassReminder.channelEnabled(this)) hub.reminders(true)
        pendingEnable=null
        hub.refreshReminders()
        if (web.url == page) {
            web.evaluateJavascript("if(typeof motion!=='undefined') motion.preferences(${hub.animatorScale()},${resources.configuration.fontScale})", null)
        }
        updates.checkForUpdate()
        updateSwitch()
    }
    override fun onPause() {
        web.onPause()
        super.onPause()
    }
    override fun onStop() {
        super.onStop()
        if (hub.enabled) ReminderJob.configure(this,leaving=true)
    }
    override fun onDestroy() {
        updates.close()
        channel?.close()
        channel = null
        camera?.deny()
        picker?.onReceiveValue(null)
        web.stopLoading()
        (web.parent as? FrameLayout)?.removeView(web)
        web.destroy()
        super.onDestroy()
    }
}
