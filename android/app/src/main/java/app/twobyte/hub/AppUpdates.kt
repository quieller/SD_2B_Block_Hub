package app.twobyte.hub

import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

class AppUpdates(private val activity: ComponentActivity) {
    private data class Release(val code:Int, val name:String, val hash:String)
    private val worker = Executors.newSingleThreadExecutor()
    private val prefs by lazy { activity.getSharedPreferences("updates",0) }
    private var busy = false
    private var nextCheck = 0L
    private var pending: File? = null
    private var prompt: AlertDialog? = null
    private val permission = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val file = pending ?: return@registerForActivityResult
        pending = null
        if (activity.packageManager.canRequestPackageInstalls()) install(file)
        else toast("Installation permission was not granted. You can retry in Profile.")
    }

    private fun toast(text:String) = Toast.makeText(activity,text,Toast.LENGTH_LONG).show()

    private fun <T> fetch(name:String, read:(java.io.InputStream)->T):T {
        val conn = URL(BuildConfig.ORIGIN+"/static/android/"+name).openConnection() as HttpURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.connectTimeout = 8000
            conn.readTimeout = 20000
            check(conn.responseCode == 200)
            return conn.inputStream.use(read)
        } finally { conn.disconnect() }
    }

    fun checkForUpdate(manual:Boolean=false) {
        if (BuildConfig.BUILD_TYPE!="preview" && !BuildConfig.APPLICATION_ID.endsWith(".local")) {
            if (manual) toast("Updates are available in the preview channel.")
            return
        }
        val now = System.currentTimeMillis()
        if (busy || pending!=null || prompt?.isShowing==true) {
            if (manual) toast("Update already in progress.")
            return
        }
        if (!manual && now < nextCheck) return
        nextCheck = now + 3600000L
        busy = true
        if (manual) toast("Checking for updates…")
        worker.execute {
            val release = runCatching {
                fetch("latest.json") { input ->
                    val line = input.bufferedReader().use { reader ->
                        val buf = CharArray(4097)
                        var count = 0
                        while (count<buf.size) {
                            val n = reader.read(buf,count,buf.size-count)
                            if (n<0) break
                            count += n
                        }
                        require(count<buf.size)
                        String(buf,0,count)
                    }
                    val data = JSONObject(line)
                    Release(data.getInt("versionCode"),data.getString("versionName"),data.getString("sha256")).also {
                        require(it.code>0 && it.name.matches(Regex("[0-9.]{1,24}")) && it.hash.matches(Regex("[a-f0-9]{64}")))
                    }
                }
            }.getOrNull()
            activity.runOnUiThread {
                busy = false
                if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                    nextCheck = 0
                    return@runOnUiThread
                }
                if (release==null) {
                    if (manual) toast("Couldn’t check for updates. Try again later.")
                } else if (release.code<=BuildConfig.VERSION_CODE) {
                    if (manual) toast("2BYTE "+BuildConfig.VERSION_NAME+" is up to date.")
                } else if (manual || now>=prefs.getLong("later-"+release.code,0)) {
                    val dark = activity.getSharedPreferences("hub",0).getBoolean("dark",true)
                    val style = if (dark) android.R.style.Theme_Material_Dialog_Alert
                        else android.R.style.Theme_Material_Light_Dialog_Alert
                    prompt = AlertDialog.Builder(activity,style)
                        .setTitle("2BYTE update available")
                        .setMessage("Version "+release.name+" is ready. Download it now and confirm installation in Android.")
                        .setNegativeButton("Later") { _,_ ->
                            prefs.edit().putLong("later-"+release.code,System.currentTimeMillis()+86400000L).apply()
                        }
                        .setPositiveButton("Update now") { _,_ -> download(release) }
                        .show().apply {
                            val accent = if (dark) 0xff8aefc7.toInt() else 0xff13694b.toInt()
                            getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(accent)
                            getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(accent)
                        }
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun verifiedFile(release:Release):File {
        val dir = File(activity.cacheDir,"updates").apply { mkdirs() }
        val file = File.createTempFile("update-", ".apk",dir)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            fetch("2BYTE-"+release.code+".apk") { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(65536)
                    var total = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n<0) break
                        total += n
                        check(total<=100L*1024*1024 && !Thread.currentThread().isInterrupted)
                        digest.update(buffer,0,n)
                        output.write(buffer,0,n)
                    }
                }
            }
            check(digest.digest().joinToString("") { "%02x".format(it) }==release.hash)
            val pm = activity.packageManager
            val flags = PackageManager.GET_SIGNATURES
            val current = pm.getPackageInfo(activity.packageName,flags)
            val update = requireNotNull(pm.getPackageArchiveInfo(file.absolutePath,flags))
            check(update.packageName==activity.packageName && update.versionCode==release.code &&
                update.versionName==release.name && update.versionCode>current.versionCode)
            val signatures = requireNotNull(current.signatures)
            check(signatures.isNotEmpty() && signatures.contentEquals(update.signatures))
            dir.listFiles()?.filter { it!=file && it.lastModified()<System.currentTimeMillis()-86400000L }?.forEach { it.delete() }
            return file
        } catch (e:Exception) { file.delete(); throw e }
    }

    private fun download(release:Release) {
        busy = true
        toast("Downloading 2BYTE "+release.name+"…")
        worker.execute {
            val file = runCatching { verifiedFile(release) }.getOrNull()
            activity.runOnUiThread {
                busy = false
                if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                    nextCheck = 0
                    return@runOnUiThread
                }
                if (file==null) toast("Couldn’t download or verify the update. Retry in Profile.")
                else if (activity.packageManager.canRequestPackageInstalls()) install(file)
                else {
                    pending = file
                    runCatching {
                        permission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+activity.packageName)))
                    }.onFailure { pending=null; toast("Unable to open installation settings.") }
                }
            }
        }
    }

    private fun install(file:File) {
        runCatching {
            val uri = FileProvider.getUriForFile(activity,activity.packageName+".updates",file)
            activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.onFailure { toast("Couldn’t open the Android installer.") }
    }

    fun close() {
        prompt?.dismiss()
        worker.shutdownNow()
    }
}
