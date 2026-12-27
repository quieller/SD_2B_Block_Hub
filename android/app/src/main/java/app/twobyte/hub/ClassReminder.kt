package app.twobyte.hub

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Switch
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import org.json.*
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.concurrent.thread

private const val CHANNEL="class-times"
private fun enabled(ctx:Context):Boolean {
    return ctx.getSharedPreferences("hub",0).getBoolean("notify",false) &&
        ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
}
@Composable fun ReminderSetting(h:Hub) {
    val ctx=LocalContext.current
    var active by remember { mutableStateOf(enabled(ctx)) }
    fun set(value:Boolean) {
        val prefs=ctx.getSharedPreferences("hub",0)
        prefs.edit().putBoolean("notify",value).apply()
        active=value
        ClassReminder.schedule(ctx,h.snapshot.classes)
    }
    val prompt=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {set(it)}
    Row(verticalAlignment=Alignment.CenterVertically) {
        Label("Class reminders",Modifier.weight(1f))
        Switch(active,{ desired ->
            if(desired && Build.VERSION.SDK_INT>=33 &&
                ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
                prompt.launch(Manifest.permission.POST_NOTIFICATIONS)
            else set(desired)
        })
    }
    Caption("Online at class time, on campus 15 minutes before. Requires a connection to check holiday pauses.")
}

class ClassReminder: BroadcastReceiver() {
    companion object {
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
        val cookie=prefs.getString("cookie",null) ?: return
        val lesson=JSONObject(prefs.getString("next",null) ?: return)
        val elapsed=System.currentTimeMillis()-prefs.getLong("due",0)
        val list=JSONArray(prefs.getString("classes","[]")!!)
        schedule(ctx,List(list.length()){list.getJSONObject(it)})
        if(intent.action==Intent.ACTION_BOOT_COMPLETED || elapsed !in 0L..(14*60000L) || !enabled(ctx)) return
        val result=goAsync()
        thread {
            try {
                // Never announce during a block pause or on an expired session.
                val settings=request("/api/class-reminders",cookie,timeout=3000)
                if(settings.optBoolean("paused",true) || !enabled(ctx) || cookie!=prefs.getString("cookie",null)) return@thread
                val online=lesson.str("room")=="OL"
                val link=settings.optJSONObject("links")?.str(lesson.code).orEmpty()
                val target=if(online && link.startsWith("https://meet.google.com/"))
                    Intent(Intent.ACTION_VIEW,Uri.parse(link)).addCategory(Intent.CATEGORY_BROWSABLE)
                else Intent(ctx,MainActivity::class.java)
                val tap=PendingIntent.getActivity(ctx,lesson.optInt("id"),target,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                val notices=ctx.getSystemService(NotificationManager::class.java)
                notices.createNotificationChannel(NotificationChannel(CHANNEL,"Class reminders",NotificationManager.IMPORTANCE_HIGH))
                val note=Notification.Builder(ctx,CHANNEL).setSmallIcon(R.drawable.nav_schedule)
                    .setContentTitle(lesson.code+" · "+lesson.str("course_name"))
                    .setContentText(lesson.str("start_time")+" · "+(if(online) "Online" else lesson.str("room"))+" · "+lesson.str("professor_name"))
                    .setContentIntent(tap).setAutoCancel(true).setTimeoutAfter(45*60000L).build()
                notices.notify(lesson.optInt("id"),note)
            } catch (_:Exception) {
                // Android may deny background networking or the user may revoke permission.
            } finally { result.finish() }
        }
    }
}
