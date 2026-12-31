package app.twobyte.hub

import android.app.NotificationManager
import android.content.Context
import android.net.Uri
import android.util.AtomicFile
import android.webkit.CookieManager
import android.webkit.WebResourceResponse
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File

// The WebView owns the current account and study data. Keep only the session and
// reminder state needed by Android when the app is closed.
class Hub(private val ctx: Context) {
    private val prefs = ctx.getSharedPreferences("hub",0)
    private val origin = BuildConfig.ORIGIN
    val dark get() = prefs.getBoolean("dark",true)
    var owner = prefs.getString("owner", null) ?: legacyUser()?.optString("id").orEmpty()
        private set
    val enabled get() = prefs.getBoolean("notify",false) &&
        ClassReminder.channelEnabled(ctx)
    private var classes = emptyList<JSONObject>()

    fun restoreCookie(load: () -> Unit) {
        val cookie = prefs.getString("cookie",null)
        val jar = CookieManager.getInstance()
        if (cookie != null && owner.isNotEmpty()) {
            val flags = if (origin.startsWith("https:")) "; Secure" else ""
            jar.setCookie(origin,"$cookie; Path=/; HttpOnly; SameSite=Lax$flags") { load() }
        } else if (!prefs.contains("owner")) {
            // Old signed-out previews may still have a Tools session.
            jar.removeAllCookies { load() }
        } else load()
    }

    fun update(state: JSONObject) {
        val id = state.optString("owner")
        val accountChanged = id != owner
        if (accountChanged) {
            classes = emptyList()
            reminders(false)
            ctx.getSystemService(NotificationManager::class.java).cancelAll()
        }
        owner = id
        val cookie = if (id.isEmpty()) null else CookieManager.getInstance().getCookie(origin)
            ?.split(';')?.map { it.trim() }?.firstOrNull { it.startsWith("session=") }
        val edit = prefs.edit().putBoolean("dark",state.optBoolean("dark")).putString("owner",id)
        if (id.isEmpty() || accountChanged || cookie != null) edit.putString("cookie",cookie)
        if (state.optBoolean("migrated") || accountChanged) edit.remove("user")
        edit.apply()
        TodayWidget.accept(ctx,id,accountChanged,state.optJSONObject("today"))
        ReminderJob.configure(ctx)
        val rows = state.optJSONArray("schedule") ?: return
        classes = (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }
        if (enabled) ClassReminder.schedule(ctx,classes)
    }

    fun reminders(on: Boolean) {
        prefs.edit().putBoolean("notify",on).apply()
        ReminderJob.configure(ctx)
        ClassReminder.schedule(ctx,if (on) classes else emptyList())
    }

    fun refreshReminders() {
        ReminderJob.configure(ctx)
        if (enabled && classes.isNotEmpty()) ClassReminder.schedule(ctx,classes)
    }

    private fun legacyUser() = prefs.getString("user",null)?.let { JSONObject(it) }

    // Read the previous APK's account-scoped files only on the WebView IO thread.
    fun animatorScale(): Float {
        if (!android.animation.ValueAnimator.areAnimatorsEnabled()) return 0f
        return android.provider.Settings.Global.getFloat(ctx.contentResolver,
            android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    }

    private fun bootstrap(): String {
        val init = JSONObject().put("dark",dark).put("sound",prefs.getBoolean("sound",true))
        init.put("scale", animatorScale()).put("font", ctx.resources.configuration.fontScale)
        val user = legacyUser()
        val id = user?.optString("id").orEmpty()
        if (id.matches(Regex("[a-zA-Z0-9_-]+"))) {
            fun saved(name: String) = runCatching {
                String(AtomicFile(File(ctx.filesDir,"$id-$name.json")).readFully(),Charsets.UTF_8)
            }.getOrNull()
            init.put("user",user).put("sync",saved("sync")).put("decks",saved("decks"))
                .put("changes",prefs.getString("changes-$id","{}")).put("runs",prefs.getString("runs-$id","{}"))
        }
        return "window.androidTools=JSON.parse(" + JSONObject.quote(init.toString()) + ");"
    }

    fun asset(uri: Uri, local: Boolean, main: Boolean): WebResourceResponse? {
        val path = uri.path.orEmpty()
        fun reject() = WebResourceResponse("text/plain","UTF-8",404,"Unavailable",emptyMap(),ByteArrayInputStream(byteArrayOf()))
        if (!local || path.contains("..") || (main && path != "/tools.html")) return reject()
        if (path.startsWith("/api/") || path.startsWith("/modules/")) return null
        if (path == "/native-session.js") return WebResourceResponse("application/javascript","UTF-8",
            200,"OK",mapOf("Cache-Control" to "no-store"),bootstrap().byteInputStream())
        val mime = when (path.substringAfterLast('.')) {
            "html" -> "text/html"
            "js","mjs" -> "application/javascript"
            "css" -> "text/css"
            "woff2" -> "font/woff2"
            "png" -> "image/png"
            "wasm" -> "application/wasm"
            else -> "application/octet-stream"
        }
        return try {
            WebResourceResponse(mime,"UTF-8",ctx.assets.open(path.removePrefix("/")))
        } catch (_: java.io.IOException) { reject() }
    }
}
