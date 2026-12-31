package app.twobyte.hub

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

class AlertService : FirebaseMessagingService() {
    override fun onNewToken(token:String) = register(this,token)

    override fun onMessageReceived(message:RemoteMessage) {
        if (message.data["refresh"]=="alerts") refresh(this)
    }

    override fun onDeletedMessages() = refresh(this)

    companion object {
        private val executor=Executors.newSingleThreadExecutor()

        fun refresh(ctx:Context) {
            val prefs=ctx.getSharedPreferences("hub",0)
            val cookie=prefs.getString("cookie",null) ?: return
            if (!prefs.getBoolean("notify",false) || !ClassReminder.channelEnabled(ctx)) return
            // Queue a network-constrained backup before doing I/O in a short-lived
            // receiver. The same job also catches messages just after app close.
            ReminderJob.configure(ctx,leaving=true)
            val data=runCatching { reminderRequest(cookie) }.getOrNull() ?: return
            if (cookie==prefs.getString("cookie",null) && data.optString("owner")==prefs.getString("owner",null))
                ClassReminder.deliver(ctx,data)
        }

        fun sync(context:Context) {
            val ctx=context.applicationContext
            if (FirebaseApp.getApps(ctx).isEmpty()) return
            val prefs=ctx.getSharedPreferences("hub",0)
            val active=prefs.getBoolean("notify",false) && ClassReminder.channelEnabled(ctx) &&
                !prefs.getString("cookie",null).isNullOrEmpty()
            val client=FirebaseMessaging.getInstance()
            if (!active) {
                if (prefs.contains("registeredFor")) {
                    prefs.edit().remove("registeredFor").apply()
                    client.deleteToken()
                }
                return
            }
            if (prefs.getBoolean("classAlertsRegistered",false) &&
                prefs.getString("owner",null)==prefs.getString("registeredFor",null) &&
                System.currentTimeMillis()-prefs.getLong("registeredAt",0) in 0L..86400000L) return
            client.token.addOnSuccessListener(executor) { token -> register(ctx,token) }
        }

        private fun register(ctx:Context, token:String) {
            val prefs=ctx.getSharedPreferences("hub",0)
            val owner=prefs.getString("owner",null) ?: return
            val cookie=prefs.getString("cookie",null) ?: return
            if (owner.isEmpty() || !prefs.getBoolean("notify",false) || !ClassReminder.channelEnabled(ctx)) return
            runCatching {
                val conn=URL(BuildConfig.ORIGIN+"/api/android/device").openConnection() as HttpURLConnection
                try {
                    conn.instanceFollowRedirects=false
                    conn.connectTimeout=4000
                    conn.readTimeout=4000
                    conn.doOutput=true
                    conn.setRequestProperty("Cookie",cookie)
                    conn.setRequestProperty("Content-Type","application/json")
                    conn.outputStream.use { it.write(JSONObject().put("token",token).put("class_alerts",true).toString().toByteArray()) }
                    if (conn.responseCode==200 && cookie==prefs.getString("cookie",null) && prefs.getBoolean("notify",false))
                        prefs.edit().putString("registeredFor",owner).putBoolean("classAlertsRegistered",true)
                            .putLong("registeredAt",System.currentTimeMillis()).apply()
                } finally { conn.disconnect() }
            }
        }
    }
}
