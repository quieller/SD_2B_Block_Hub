package app.twobyte.hub

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import kotlin.concurrent.thread

// Android can start this component without a WebView or a running app process.
class ReminderJob : JobService() {
    companion object {
        const val PERIODIC = 2211
        private const val AFTER_CLOSE = 2212

        fun configure(ctx:Context, leaving:Boolean=false) {
            val prefs=ctx.getSharedPreferences("hub",0)
            AlertService.sync(ctx)
            val jobs=ctx.getSystemService(JobScheduler::class.java)
            if (!prefs.getBoolean("notify",false) || prefs.getString("cookie",null).isNullOrEmpty() ||
                prefs.getString("owner",null).isNullOrEmpty()) {
                jobs.cancel(PERIODIC)
                jobs.cancel(AFTER_CLOSE)
                return
            }
            fun job(id:Int)=JobInfo.Builder(id,ComponentName(ctx,ReminderJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            if (jobs.getPendingJob(PERIODIC)==null) {
                jobs.schedule(job(PERIODIC).setPeriodic(15*60_000L).setPersisted(true).build())
            }
            // Coalesce retries after a wake-up or leaving the app.
            if (leaving && jobs.getPendingJob(AFTER_CLOSE)==null && ClassReminder.channelEnabled(ctx)) {
                jobs.schedule(job(AFTER_CLOSE).setMinimumLatency(30_000L).setOverrideDeadline(90_000L).build())
            }
        }
    }

    private val tasks=mutableMapOf<Int,Thread>()

    override fun onStartJob(params:JobParameters):Boolean {
        val prefs=getSharedPreferences("hub",0)
        val cookie=prefs.getString("cookie",null) ?: return false
        val user=prefs.getString("owner",null) ?: return false
        if(!prefs.getBoolean("notify",false) || !ClassReminder.channelEnabled(this)) return false
        val worker=thread(start=false,name="2byte-reminders") {
            if (params.jobId==PERIODIC) AlertService.sync(this)
            val response=runCatching { reminderRequest(cookie) }.getOrNull()
            val current=Thread.currentThread()
            mainExecutorCompat.post {
                if(tasks[params.jobId] !== current) return@post
                tasks.remove(params.jobId)
                try {
                    if (response?.optString("owner")==user && prefs.getString("cookie",null)==cookie)
                        ClassReminder.deliver(this,response)
                } finally { jobFinished(params,response==null && params.jobId==AFTER_CLOSE) }
            }
        }
        tasks[params.jobId]=worker
        worker.start()
        return true
    }

    private val mainExecutorCompat=android.os.Handler(android.os.Looper.getMainLooper())

    override fun onStopJob(params:JobParameters):Boolean {
        tasks.remove(params.jobId)?.interrupt()
        return params.jobId==AFTER_CLOSE
    }
}
