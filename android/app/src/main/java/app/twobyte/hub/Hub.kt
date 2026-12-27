package app.twobyte.hub

import android.app.Application
import android.net.ConnectivityManager
import android.util.AtomicFile
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import org.json.*
import java.io.*
import java.net.HttpURLConnection
import java.net.URL
import java.time.*
import java.time.format.*
import java.util.*

val campus: ZoneId = ZoneId.of("Asia/Manila")
fun JSONObject.str(key: String) = if (isNull(key)) "" else optString(key)
fun JSONObject.rows(key: String): List<JSONObject> {
    val a = optJSONArray(key) ?: return emptyList()
    return List(a.length()) { a.getJSONObject(it) }
}
val JSONObject.code: String get() {
    val raw = str("course_code").replace(Regex("^#\\d+\\s*-\\s*"), "").trim().uppercase()
    return when {
        raw.startsWith("HCI") || raw.startsWith("PC 2211") -> "IT 2210"
        raw.startsWith("JAVA") || raw.startsWith("OOP") -> "IT 2207"
        raw.startsWith("INTEG") -> "IT 2211"
        else -> Regex("IT[ -]*(22\\d\\d)").find(raw)?.let { "IT " + it.groupValues[1] } ?: raw
    }
}
fun dueTime(raw: String): Instant? {
    val clean = raw.trim().replace(Regex("(?i)^due |\\s*\\(\\w+day\\)|\\s+PHT$"), "")
        .replace(Regex("(?i) (at|@) "), " ")
    runCatching { return OffsetDateTime.parse(clean).toInstant() }
    runCatching { return LocalDateTime.parse(clean).atZone(campus).toInstant() }
    for (date in listOf("yyyy-MM-dd","MMM d, yyyy","MMMM d, yyyy","MMM d yyyy","MMMM d yyyy")) {
        for (time in listOf(" h:mm a"," h:mma"," H:mm:ss"," H:mm","")) {
            val f = DateTimeFormatterBuilder().parseCaseInsensitive().appendPattern(date+time).toFormatter(Locale.US)
            runCatching {
                return (if (time.isEmpty()) LocalDate.parse(clean,f).atTime(23,59)
                    else LocalDateTime.parse(clean,f)).atZone(campus).toInstant()
            }
        }
    }
    return null
}

data class Course(val id: String, val label: String, val art: Int)
val courses = listOf(
    Course("IT 2206","Databases",R.drawable.it2206),
    Course("IT 2207","Java OOP",R.drawable.it2207),
    Course("IT 2208","Modeling",R.drawable.it2208),
    Course("IT 2209","IT & society",R.drawable.it2209),
    Course("IT 2210","HCI",R.drawable.it2210),
    Course("IT 2211","Integration",R.drawable.it2211)
)

class Snapshot(val raw: JSONObject = JSONObject()) {
    val classes = raw.rows("schedule")
    val coursesInfo = raw.optJSONObject("class_reminders")?.optJSONObject("courses")
    val posts = raw.rows("tasks")
    val deadlines = posts.filter { it.str("kind") != "announcement" && it.str("due_at").isNotBlank() }
        .map { it to dueTime(it.str("due_at")) }.sortedBy { it.second ?: Instant.MAX }
    val quizzes = raw.rows("quizzes").filter { (it.optJSONArray("questions")?.length() ?: 0)>0 }
    val progress = raw.rows("progress")
    val xp = progress.sumOf { it.optInt("score") * 100 + it.optInt("runs") * 20 }
    fun title(code: String) = coursesInfo?.str(code)?.takeIf { it.isNotBlank() }
        ?: classes.firstOrNull { it.code == code }?.str("course_name") ?: code
    fun link(code: String) = raw.optJSONObject("class_reminders")?.optJSONObject("links")?.str(code).orEmpty()
    fun daily(): JSONObject? {
        val bank = quizzes.filter { it.str("source") == "bot" }.ifEmpty { quizzes }.sortedBy { it.str("id") }
        return if (bank.isEmpty()) null else bank[(LocalDate.now(campus).toEpochDay() % bank.size).toInt()]
    }
}

private class ApiFailure(val status: Int, message: String): IOException(message)
internal fun request(path: String, cookie: String = "", body: JSONObject? = null,
                    onCookie: (String)->Unit = {}, timeout:Int=0): JSONObject {
    val conn = URL(BuildConfig.ORIGIN + path).openConnection() as HttpURLConnection
    try {
        conn.connectTimeout = if(timeout==0) 8000 else timeout
        conn.readTimeout = if(timeout==0) 18000 else timeout
        conn.instanceFollowRedirects = false
        conn.useCaches = false
        if (cookie.isNotEmpty()) conn.setRequestProperty("Cookie", cookie)
        if (body != null) {
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        val status = conn.responseCode
        if (status !in 200..299) {
            val error = runCatching { JSONObject(conn.errorStream.bufferedReader().use { it.readText() }).str("error") }.getOrNull()
            throw ApiFailure(status,error?.takeIf { it.isNotBlank() } ?: "Server unavailable ($status)")
        }
        conn.getHeaderField("Set-Cookie")?.substringBefore(';')?.takeIf { it.startsWith("session=") }?.let(onCookie)
        return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
    } finally { conn.disconnect() }
}

class Hub(app: Application): AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("hub",0)
    private val store = app.filesDir
    var user by mutableStateOf(prefs.getString("user",null)?.let { JSONObject(it) })
        private set
    val owner get() = user?.str("id").orEmpty()
    val cookie get() = prefs.getString("cookie","").orEmpty()
    var dark by mutableStateOf(prefs.getBoolean("dark",true))
    var sound by mutableStateOf(prefs.getBoolean("sound",true))
    var snapshot by mutableStateOf(Snapshot())
    var busy by mutableStateOf(false)
    var offline by mutableStateOf(true)
    var message by mutableStateOf("")
    var error by mutableStateOf("")
    var run by mutableStateOf<StudyRun?>(null)
    var loadingDeck by mutableStateOf(false)
    private var deckJob: Job? = null
    private var syncJob: Job? = null
    var pending by mutableStateOf<Map<String,String>>(emptyMap())
    var decks by mutableStateOf<Map<String,String>>(emptyMap())

    fun preferences(night: Boolean=dark, audio: Boolean=sound) {
        dark=night; sound=audio
        prefs.edit().putBoolean("dark",night).putBoolean("sound",audio).apply()
    }
    fun accountFile(id:String, name:String): AtomicFile {
        require(id.matches(Regex("[a-zA-Z0-9_-]+")))
        return AtomicFile(File(store,"$id-$name.json"))
    }
    private fun read(id:String,name:String) = runCatching {
        JSONObject(String(accountFile(id,name).readFully(),Charsets.UTF_8))
    }.getOrElse { JSONObject() }
    private fun write(id:String,name:String,data:JSONObject) {
        val file=accountFile(id,name)
        val stream=file.startWrite()
        try {
            stream.write(data.toString().toByteArray())
            file.finishWrite(stream)
        } catch(e:Exception) { file.failWrite(stream); throw e }
    }
    private fun restore(id:String) {
        val obj=JSONObject(prefs.getString("changes-$id","{}")!!)
        pending=obj.keys().asSequence().associateWith { obj.str(it) }
        syncJob = viewModelScope.launch {
            busy=true
            val (local, saved)=withContext(Dispatchers.IO) {
                Snapshot(read(id,"sync")) to read(id,"decks")
            }
            snapshot=local
            offline=true
            decks=saved.keys().asSequence().associateWith { saved.getJSONObject(it).str("revision") }
            busy=false
            syncJob=null
            sync()
        }
    }
    init { if (owner.isNotEmpty()) restore(owner) }

    fun login(username:String,password:String,display:String?,invite:String) {
        if (busy) return
        busy=true; error=""
        viewModelScope.launch {
            try {
                var session=""
                val result=withContext(Dispatchers.IO) {
                    val args=JSONObject().put("username",username.trim()).put("password",password)
                    if (display!=null) args.put("display_name",display.trim()).put("invite_code",invite.trim())
                    request(if(display==null) "/api/auth/login" else "/api/auth/register",body=args,onCookie={session=it})
                }
                check(session.isNotEmpty())
                val account=result.getJSONObject("user")
                prefs.edit().putString("cookie",session).putString("user",account.toString()).apply()
                user=account
                restore(owner)
            } catch(e:Exception) {
                error=if(e is ApiFailure) e.message.orEmpty() else "Could not sign in. Check your connection."
            } finally { busy=false }
        }
    }

    fun logout(expired:Boolean=false) {
        val session=cookie
        syncJob?.cancel(); deckJob?.cancel()
        user=null; run=null; busy=false; offline=false; loadingDeck=false
        snapshot=Snapshot(); pending=emptyMap(); decks=emptyMap(); message=""
        prefs.edit().remove("cookie").remove("user").remove("notify").apply()
        ClassReminder.schedule(getApplication(),emptyList())
        getApplication<Application>().getSystemService(android.app.NotificationManager::class.java).cancelAll()
        android.webkit.CookieManager.getInstance().removeAllCookies(null)
        error=if(expired) "Session expired. Please sign in again." else ""
        if (!expired) viewModelScope.launch(Dispatchers.IO) {
            runCatching { request("/api/auth/logout",session,JSONObject()) }
        }
    }

    fun state(post:JSONObject):String {
        val key=post.str("external_id")
        return pending[key] ?: snapshot.raw.optJSONObject("task_states")?.str(key).orEmpty().ifBlank { "pending" }
    }
    fun setState(post:JSONObject,value:String) {
        pending=pending+(post.str("external_id") to value)
        prefs.edit().putString("changes-$owner",JSONObject(pending).toString()).apply()
        sync()
    }
    private fun attempts(id:String) = JSONObject(prefs.getString("runs-$id","{}")!!)
    fun sync(manual:Boolean=false) {
        if (busy || owner.isEmpty()) return
        val id=owner
        val session=cookie
        val changes=pending
        val queue=attempts(id)
        busy=true
        syncJob=viewModelScope.launch {
            try {
                val (data,accepted)=withContext(Dispatchers.IO) {
                    for ((key,value) in changes) {
                        request("/api/tasks/completed",session,
                            JSONObject().put("owner_id",id).put("external_id",key).put("state",value))
                    }
                    val sent=if (queue.length()>0) {
                        val batch=JSONArray(queue.keys().asSequence().map { queue.getJSONObject(it) }.toList())
                        request("/api/sync/push",session,JSONObject().put("owner_id",id).put("attempts",batch))
                            .getJSONArray("accepted_attempt_ids")
                    } else JSONArray()
                    val raw=request("/api/sync",session)
                    check(raw.str("owner_id")==id)
                    val parsed=Snapshot(raw)
                    write(id,"sync",raw)
                    parsed to sent
                }
                snapshot=data
                ClassReminder.schedule(getApplication(),data.classes)
                pending=pending.filter { changes[it.key]!=it.value }
                val remaining=attempts(id)
                for(i in 0 until accepted.length()) remaining.remove(accepted.getString(i))
                prefs.edit().putString("changes-$id",JSONObject(pending).toString())
                    .putString("runs-$id",remaining.toString()).apply()
                offline=false
                if(manual) message="Up to date"
                busy=false
                if (pending.isNotEmpty() || remaining.keys().asSequence().any { !queue.has(it) }) sync()
            } catch (e:CancellationException) { throw e }
            catch(e:Exception) {
                busy=false
                if (e is ApiFailure && e.status==401) logout(true)
                else { offline=true; if(manual) message="Couldn’t sync. Showing saved data." }
            }
        }
    }
    fun saved(q:JSONObject) = decks[q.str("id")]==q.str("updated_at")
    fun start(q:JSONObject,cards:Boolean) {
        if (loadingDeck || run!=null) return
        loadingDeck=true
        val id=owner
        val session=cookie
        val key=q.str("id")
        val revision=q.str("updated_at")
        deckJob=viewModelScope.launch {
            try {
                val (questions,online)=withContext(Dispatchers.IO) {
                    val all=read(id,"decks")
                    val entry=all.optJSONObject(key)
                    val cached=entry?.takeIf { it.str("revision")==revision }
                    val fresh=if (cached==null) runCatching {
                        request("/api/quizzes/"+android.net.Uri.encode(key)+"/flashcards",session)
                    }.getOrNull() else null
                    val selected=fresh ?: cached ?: throw IOException()
                    val rows=selected.rows("cards")
                    check(rows.isNotEmpty() && rows.map { it.str("id") }.toSet()==q.rows("questions").map { it.str("id") }.toSet())
                    if(fresh!=null) {
                        all.put(key,JSONObject().put("revision",revision).put("cards",selected.getJSONArray("cards")))
                        write(id,"decks",all)
                    }
                    val network=getApplication<Application>().getSystemService(ConnectivityManager::class.java)
                    val connected=network.getNetworkCapabilities(network.activeNetwork)
                        ?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED)==true
                    rows to (fresh!=null || (!offline && connected))
                }
                decks=decks+(key to revision)
                run=StudyRun(q,questions,cards,online)
            } catch(e:CancellationException) { throw e }
            catch(e:Exception) { message="Connect and sync to save this quiz first." }
            finally { if(owner==id) loadingDeck=false }
        }
    }
    fun finish(r:StudyRun) {
        if(!r.online || r.cards || run!==r) return
        val attempt=JSONObject().put("quiz_id",r.quiz.str("id")).put("client_attempt_id",r.id)
            .put("score",r.score).put("total",r.questions.size).put("submitted_at",Instant.now().toString())
        prefs.edit().putString("runs-$owner",attempts(owner).put(r.id,attempt).toString()).apply()
        sync()
    }
}
