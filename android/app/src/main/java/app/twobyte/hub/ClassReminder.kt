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
internal fun reminderRequest(cookie: String, background:Boolean=false): JSONObject {
    val endpoint = if(background) "/api/android/reminders" else "/api/class-reminders"
    val conn = URL(BuildConfig.ORIGIN + endpoint).openConnection() as HttpURLConnection
    try {
        conn.connectTimeout = 3000
        conn.readTimeout = 3000
        conn.instanceFollowRedirects = false
        conn.useCaches = false
        conn.setRequestProperty("Cookie",cookie)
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
            val message=test.str("kind")=="message"
            val link=test.str("meet")
            val target=if (Regex("https://meet[.]google[.]com/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup/[a-z0-9_-]{3,80})",RegexOption.IGNORE_CASE).matches(link))
                Intent(Intent.ACTION_VIEW,Uri.parse(link)).addCategory(Intent.CATEGORY_BROWSABLE)
            else Intent(ctx,MainActivity::class.java)
            val tap=PendingIntent.getActivity(ctx, if(message) id.hashCode() else -1, target, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val notices=ctx.getSystemService(NotificationManager::class.java)
            createChannel(ctx)
            val body=test.str("body")
            val note=Notification.Builder(ctx,CHANNEL).setSmallIcon(R.drawable.nav_schedule)
                .setContentTitle(test.str("title")).setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setContentIntent(tap).setAutoCancel(true).setTimeoutAfter(remaining).build()
            try {
                notices.notify(if(message) "message-$id" else "class-test", -1, note)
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
                prefs.edit().remove("next").remove("classes").apply()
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
                target.toInstant().toEpochMilli() to c
            }.minByOrNull {it.first} ?: return
            prefs.edit().putString("classes",JSONArray(classes).toString()).putString("next",next.second.toString())
                .putLong("due",next.first).apply()
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,next.first,alarm)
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
        val cookie=prefs.getString("cookie",null) ?: return
        val lesson=JSONObject(prefs.getString("next",null) ?: return)
        val elapsed=System.currentTimeMillis()-prefs.getLong("due",0)
        val list=JSONArray(prefs.getString("classes","[]")!!)
        schedule(ctx,List(list.length()){list.getJSONObject(it)})
        if(elapsed !in 0L..(45*60000L) || !enabled(ctx)) return
        val result=goAsync()
        thread {
            try {
                // Never announce during a block pause or on an expired session.
                val settings=reminderRequest(cookie)
                if(settings.optBoolean("paused",true) || !enabled(ctx) || cookie!=prefs.getString("cookie",null)) return@thread
                val end=lesson.str("end_time")
                val ends=runCatching { LocalTime.parse(end,DateTimeFormatter.ofPattern("h:mm a",Locale.US)) }.getOrNull()
                if(ends!=null && LocalTime.now(campus)>=ends) return@thread
                val online=lesson.str("room")=="OL"
                val link=settings.optJSONObject("links")?.str(lesson.str("course_code")).orEmpty()
                val target=if(online && link.startsWith("https://meet.google.com/"))
                    Intent(Intent.ACTION_VIEW,Uri.parse(link)).addCategory(Intent.CATEGORY_BROWSABLE)
                else Intent(ctx,MainActivity::class.java)
                val tap=PendingIntent.getActivity(ctx,lesson.optInt("id"),target,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                val notices=ctx.getSystemService(NotificationManager::class.java)
                createChannel(ctx)
                val note=Notification.Builder(ctx,CHANNEL).setSmallIcon(R.drawable.nav_schedule)
                    .setContentTitle(lesson.str("course_code")+" · "+lesson.str("course_name"))
                    .setContentText(lesson.str("start_time")+" · "+(if(online) "Online" else lesson.str("room"))+" · "+lesson.str("professor_name"))
                    .setContentIntent(tap).setAutoCancel(true).setTimeoutAfter(45*60000L).build()
                notices.notify(lesson.optInt("id"),note)
            } catch (_:Exception) {
                // Android may deny background networking or the user may revoke permission.
            } finally { result.finish() }
        }
    }
}
