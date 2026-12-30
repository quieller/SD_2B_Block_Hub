package app.twobyte.hub

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.RemoteViews
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.time.LocalDateTime
import kotlin.concurrent.thread

class TodayWidget : AppWidgetProvider() {
    companion object {
        private const val ACTION = "app.twobyte.hub.TODAY"
        const val OPEN = "app.twobyte.hub.OPEN_TODAY"
        private val tabs = intArrayOf(R.id.today_classes,R.id.today_tasks,R.id.today_posts)
        private var refreshing = false
        private fun prefs(ctx:Context) = ctx.getSharedPreferences("today",0)
        private fun component(ctx:Context) = ComponentName(ctx,TodayWidget::class.java)
        private fun ids(ctx:Context) = AppWidgetManager.getInstance(ctx).getAppWidgetIds(component(ctx))

        fun pin(ctx:Context) {
            val manager = AppWidgetManager.getInstance(ctx)
            val accepted = runCatching {
                manager.isRequestPinAppWidgetSupported && manager.requestPinAppWidget(component(ctx),null,null)
            }.getOrDefault(false)
            if (!accepted) Toast.makeText(ctx,"Hold an empty spot on Home, then choose Widgets → 2BYTE Today.",Toast.LENGTH_LONG).show()
        }

        // Foreground sync and the launcher share a small account-scoped offline snapshot.
        // An older WebView cache must not roll back a newer background refresh.
        fun accept(ctx:Context, owner:String, changed:Boolean, data:JSONObject?) {
            val store = prefs(ctx)
            if (changed || owner.isBlank()) {
                store.edit().remove("snapshot").remove("offline").remove("expiredStamp").apply()
                render(ctx)
            }
            if (owner.isBlank() || data?.optString("owner")!=owner) return
            val current = snapshot(ctx)
            if (data.optLong("stamp") <= store.getLong("expiredStamp",-1)) return
            val fresh = data.optLong("stamp") >= current.optLong("stamp")
            val next = if (fresh) data else current
            if (!fresh && data.optString("block")==current.optString("block"))
                next.put("pending",data.optJSONObject("pending"))
            val edit = store.edit().putString("snapshot",next.toString())
            if (data.optLong("stamp")>current.optLong("stamp")) edit.remove("offline").remove("expiredStamp")
            edit.apply()
            render(ctx)
        }

        private fun snapshot(ctx:Context):JSONObject {
            val owner = ctx.getSharedPreferences("hub",0).getString("owner","")
            val raw = prefs(ctx).getString("snapshot",null) ?: return JSONObject()
            return JSONObject(raw).takeIf { !owner.isNullOrBlank() && it.optString("owner")==owner } ?: JSONObject()
        }

        private fun render(ctx:Context, widgets:IntArray=ids(ctx)) {
            if (widgets.isEmpty()) return
            val data = snapshot(ctx)
            val now = LocalDateTime.now(TodayAgenda.zone)
            for (id in widgets) draw(ctx,id,data,now)
        }

        private fun draw(ctx:Context, id:Int, data:JSONObject, now:LocalDateTime) {
            val store = prefs(ctx)
            val tab = store.getInt("tab$id",0)
            val saved = Instant.ofEpochMilli(data.optLong("stamp")).atZone(TodayAgenda.zone)
            val items = TodayAgenda.list(data,tab,now)
            val day = now.toLocalDate()
            val page = if (store.getString("day$id",null)==day.toString()) store.getInt("page$id",-1) else -1
            val first = if (tab==0) items.indexOfFirst { it.time>now.toLocalTime() } else 0
            val index = if (page in items.indices) page else if (first<0) items.lastIndex else first
            val item = items.getOrNull(index)
            val signedIn = !ctx.getSharedPreferences("hub",0).getString("owner","").isNullOrBlank()
            val empty = when {
                !signedIn || store.contains("expiredStamp") -> "Sign in to 2BYTE"
                !data.has("owner") || data.optLong("stamp")==0L -> "Open 2BYTE to sync"
                data.optString("block").isEmpty() -> "Join a block in Profile"
                tab==0 -> "No classes today"
                !data.optBoolean("feed") -> "No iLearnU feed for this block"
                tab==1 -> "No open tasks due today"
                else -> "No announcements today"
            }
            val stamp = if (saved.toLocalDate()==day) TodayAgenda.clock.format(saved) else TodayAgenda.date.format(saved)
            val status = when {
                refreshing -> "Refreshing…"
                data.optLong("stamp")==0L -> "Open 2BYTE"
                store.getBoolean("offline",false) -> "Saved · $stamp"
                else -> "Updated $stamp"
            }
            val views = RemoteViews(ctx.packageName,R.layout.today)
            fun click(view:Int, command:String) {
                val intent = Intent(ctx,TodayWidget::class.java).setAction(ACTION)
                    .setData(Uri.parse("today://widget/$id/$command"))
                views.setOnClickPendingIntent(view,PendingIntent.getBroadcast(ctx,0,intent,PendingIntent.FLAG_IMMUTABLE))
            }
            val open = Intent(ctx,MainActivity::class.java).setAction(OPEN)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("tab",tab).putExtra("post",item?.id.orEmpty())
            views.setOnClickPendingIntent(R.id.today_root,PendingIntent.getActivity(ctx,id,open,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            views.setTextViewText(R.id.today_date,"Today · "+TodayAgenda.date.format(now))
            views.setTextViewText(R.id.today_status,status)
            views.setTextViewText(R.id.today_detail,item?.detail ?: "2BYTE")
            views.setTextViewText(R.id.today_title,item?.title ?: empty)
            views.setTextViewText(R.id.today_count,"${index+1} / ${items.size}")
            tabs.forEachIndexed { i, view ->
                views.setInt(view,"setBackgroundResource",if (i==tab) R.drawable.today_selected else 0)
                views.setTextColor(view,if (i==tab) Color.rgb(11,56,42) else ctx.getColor(R.color.today_muted))
                click(view,i.toString())
            }
            for (view in intArrayOf(R.id.today_prev,R.id.today_count,R.id.today_next))
                views.setViewVisibility(view,if (items.size>1) View.VISIBLE else View.GONE)
            click(R.id.today_prev,"prev")
            click(R.id.today_next,"next")
            click(R.id.today_refresh,"refresh")
            store.edit().putInt("shown$id",index).putInt("size$id",items.size).apply()
            AppWidgetManager.getInstance(ctx).updateAppWidget(id,views)
        }
    }

    override fun onDeleted(context:Context, appWidgetIds:IntArray) {
        val edit = prefs(context).edit()
        for (id in appWidgetIds) for (key in listOf("day","tab","page","size","shown")) edit.remove(key+id)
        edit.apply()
    }

    override fun onReceive(context:Context, intent:Intent) {
        when (intent.action) {
            Intent.ACTION_DATE_CHANGED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_MY_PACKAGE_REPLACED -> render(context)
            ACTION -> {
                val path = intent.data?.pathSegments ?: return
                val id = path.firstOrNull()?.toIntOrNull() ?: return
                if (id !in ids(context)) return
                val store = prefs(context)
                val edit = store.edit()
                when (val cmd = path.last()) {
                    "refresh" -> return refresh(context)
                    "0","1","2" -> edit.putInt("tab$id",cmd.toInt()).remove("page$id")
                    "next","prev" -> {
                        val n = store.getInt("size$id",0)
                        if (n<2) return
                        val i = store.getInt("shown$id",0) + if (cmd=="next") 1 else -1
                        edit.putInt("page$id",Math.floorMod(i,n))
                            .putString("day$id",LocalDateTime.now(TodayAgenda.zone).toLocalDate().toString())
                    }
                    else -> return
                }
                edit.apply()
                render(context,intArrayOf(id))
            }
            else -> super.onReceive(context,intent)
        }
    }

    override fun onUpdate(context:Context, manager:AppWidgetManager, appWidgetIds:IntArray) = refresh(context)

    private fun refresh(ctx:Context) {
        render(ctx)
        val hub = ctx.getSharedPreferences("hub",0)
        val owner = hub.getString("owner",null) ?: return
        val cookie = hub.getString("cookie",null) ?: return
        if (refreshing || owner.isBlank()) return
        refreshing = true
        render(ctx)
        val result = goAsync()
        thread(name="2byte-today") {
            var expired = false
            val response = runCatching {
                val conn = URL(BuildConfig.ORIGIN+"/api/android/today").openConnection() as HttpURLConnection
                try {
                    conn.connectTimeout = 3000
                    conn.readTimeout = 3000
                    conn.instanceFollowRedirects = false
                    conn.useCaches = false
                    conn.setRequestProperty("Cookie",cookie)
                    expired = conn.responseCode==401
                    check(conn.responseCode==200)
                    JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                } finally { conn.disconnect() }
            }.getOrNull()
            Handler(Looper.getMainLooper()).post {
                refreshing = false
                try {
                    if (owner==hub.getString("owner",null) && cookie==hub.getString("cookie",null)) {
                        val current = snapshot(ctx)
                        val edit = prefs(ctx).edit()
                        if (expired) edit.remove("snapshot")
                            .putLong("expiredStamp",maxOf(current.optLong("stamp"),prefs(ctx).getLong("expiredStamp",0)))
                        else if (response?.optString("owner")!=owner) edit.putBoolean("offline",true)
                        else if (response.optLong("stamp")>=current.optLong("stamp")) {
                            if (current.optString("block")==response.optString("block"))
                                response.put("pending",current.optJSONObject("pending"))
                            edit.putString("snapshot",response.toString()).remove("offline").remove("expiredStamp")
                        }
                        edit.apply()
                    }
                    render(ctx)
                } finally { result.finish() }
            }
        }
    }
}
