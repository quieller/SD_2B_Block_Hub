package app.twobyte.hub

import android.app.*
import android.content.*
import android.net.Uri
import org.json.*
import java.net.HttpURLConnection
import java.net.URL
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.concurrent.thread

private val campus = ZoneId.of("Asia/Manila")
private fun JSONObject.str(key: String) = if (isNull(key)) "" else optString(key)
internal fun reminderRequest(cookie: String): JSONObject {
    val endpoint = "/api/android/reminders?classes=1"
    val conn = URL(BuildConfig.ORIGIN + endpoint).openConnection() as HttpURLConnection
    try {
        conn.connectTimeout = 3000
        conn.readTimeout = 3000
        conn.instanceFollowRedirects = false
        conn.useCaches = false
        conn.setRequestProperty("Cookie",cookie)
        if (conn.responseCode == 401 || conn.responseCode == 403) return JSONObject()
        check(conn.responseCode == 200)
        return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
    } finally { conn.disconnect() }
}
private const val CHANNEL="class-times"
private fun enabled(ctx:Context):Boolean {
    return ctx.getSharedPreferences("hub",0).getBoolean("notify",false) &&
        ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
}
class ClassReminder: BroadcastReceiver() {
    companion object {
        fun createChannel(ctx:Context) {
            val channel=NotificationChannel(CHANNEL,"Class reminders",NotificationManager.IMPORTANCE_HIGH)
            channel.description="Class times and Google Meet notifications"
            ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }

        fun channelEnabled(ctx:Context):Boolean {
            val notices=ctx.getSystemService(NotificationManager::class.java)
            return notices.areNotificationsEnabled() &&
                notices.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
        }

        fun deliver(ctx:Context, data:JSONObject) {
            val alerts=data.optJSONArray("alerts")
            if (alerts==null) data.optJSONObject("reminder")?.let { showTest(ctx,it) }
            else for (i in 0 until alerts.length()) alerts.optJSONObject(i)?.let { showTest(ctx,it) }
        }

        @Synchronized fun showTest(ctx:Context, test:JSONObject) {
            val prefs=ctx.getSharedPreferences("hub",0)
            val id=test.str("id")
            val owner=test.str("owner")
            val remaining=test.optLong("expires")*1000L - System.currentTimeMillis()
            if (!enabled(ctx) || !channelEnabled(ctx) || remaining<=0 || id.isBlank() ||
                owner.isBlank() || owner!=prefs.getString("owner",null) || id==prefs.getString("lastTest",null)) return
            val seen=prefs.getString("seenAlerts","").orEmpty().split(",").filter { it.isNotBlank() }
            if (id in seen) return
            val tag=when(test.str("kind")) {
                "message" -> "message-$id"
                "class" -> id
                else -> "class-test"
            }
            val link=test.str("meet")
            val target=if (Regex("https://meet[.]google[.]com/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup/[a-z0-9_-]{3,80})",RegexOption.IGNORE_CASE).matches(link))
                Intent(Intent.ACTION_VIEW,Uri.parse(link)).addCategory(Intent.CATEGORY_BROWSABLE)
            else Intent(ctx,MainActivity::class.java)
            val tap=PendingIntent.getActivity(ctx, tag.hashCode(), target, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val notices=ctx.getSystemService(NotificationManager::class.java)
            createChannel(ctx)
            val body=test.str("body")
            val note=Notification.Builder(ctx,CHANNEL).setSmallIcon(R.drawable.nav_schedule)
                .setContentTitle(test.str("title")).setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setContentIntent(tap).setAutoCancel(true).setTimeoutAfter(remaining).build()
            try {
                notices.notify(tag, -1, note)
                prefs.edit().putString("seenAlerts",(seen+id).takeLast(128).joinToString(","))
                    .putString("lastTest",id).apply()
            } catch (_:SecurityException) { /* Permission changed while the request was in flight. */ }
        }

        fun schedule(ctx:Context,classes:List<JSONObject>) {
            val prefs=ctx.getSharedPreferences("hub",0)
            val manager=ctx.getSystemService(AlarmManager::class.java)
            val alarm=PendingIntent.getBroadcast(ctx,0,Intent(ctx,ClassReminder::class.java),PendingIntent.FLAG_IMMUTABLE)
            if(!enabled(ctx) || classes.isEmpty()) {
                manager.cancel(alarm)
                prefs.edit().remove("next").remove("due").remove("classes").apply()
                return
            }
            val now=ZonedDateTime.now(campus)
            val formatter=DateTimeFormatter.ofPattern("h:mm a",Locale.US)
            val next=classes.mapNotNull { c ->
                val time=runCatching { LocalTime.parse(c.str("start_time"),formatter) }.getOrNull() ?: return@mapNotNull null
                val weekday=DayOfWeek.values().find {it.name.take(3)==c.str("day_of_week").take(3)} ?: return@mapNotNull null
                var target=now.with(time).with(weekday)
                if(c.str("room")!="OL") target=target.minusMinutes(15)
                if(!target.isAfter(now)) target=target.plusWeeks(1)
                target.toInstant().toEpochMilli()
            }.minOrNull() ?: return
            prefs.edit().putString("classes",JSONArray(classes).toString()).remove("next").remove("due").apply()
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,next,alarm)
        }
    }
    override fun onReceive(ctx:Context,intent:Intent) {
        val prefs=ctx.getSharedPreferences("hub",0)
        if(intent.action!=null) {
            ReminderJob.configure(ctx)
            val rows=JSONArray(prefs.getString("classes","[]")!!)
            if(rows.length()>0) schedule(ctx,List(rows.length()){rows.getJSONObject(it)})
            return
        }
        val list=JSONArray(prefs.getString("classes","[]")!!)
        schedule(ctx,List(list.length()){list.getJSONObject(it)})
        if(!enabled(ctx)) return
        val result=goAsync()
        thread {
            try {
                AlertService.refresh(ctx)
            } finally { result.finish() }
        }
    }
}
