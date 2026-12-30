package app.twobyte.hub

import org.json.JSONArray
import org.json.JSONObject
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale

internal object TodayAgenda {
    val zone = ZoneId.of("Asia/Manila")
    val clock = DateTimeFormatter.ofPattern("h:mm a", Locale.US)
    val date = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)
    private val months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ")
    private val human = Regex("""([a-z]+)\.?\s+(\d{1,2}),?(?:\s+(\d{4}))?(.*)""")
    private val local = Regex("""(\d{4}-\d\d-\d\d)(?:[t ](\d{1,2}):(\d\d)(?::\d\d(?:\.\d+)?)?\s*(am|pm)?)?""")
    private val cleanup = Regex("""^due\s+|\s*\((?:mon|tues|wednes|thurs|fri|satur|sun)day\)|\s+(?:pht|ph time)$""")
    private val at = Regex("""\s+(?:at|@)\s+""")

    // Match campus.parse for local iLearnU timestamps and offset-bearing ISO dates.
    fun parse(raw: String, year: Int, notice: Boolean): LocalDateTime? = runCatching {
        var s = raw.trim().lowercase(Locale.US).replace(cleanup,"").replace(at," ")
        human.matchEntire(s)?.destructured?.let { (month, day, y, time) ->
            s = LocalDate.of(y.toIntOrNull() ?: year, months.indexOf(month.take(3))+1, day.toInt()).toString() + time
        }
        val m = local.matchEntire(s) ?: return@runCatching OffsetDateTime.parse(
            s.uppercase(Locale.US).replace(' ','T').replace(Regex("""([+-]\d\d)(\d\d)$"""),"$1:$2")
        ).atZoneSameInstant(zone).toLocalDateTime()
        val (day,hour,minute,period) = m.destructured
        val d = LocalDate.parse(day)
        if (hour.isEmpty()) return@runCatching if (notice) d.atStartOfDay() else d.atTime(23,59)
        var h = hour.toInt()
        if (period.isNotEmpty()) {
            require(h in 1..12)
            h = h%12 + if (period=="pm") 12 else 0
        }
        d.atTime(h,minute.toInt())
    }.getOrNull()

    data class Item(val detail:String, val title:String, val time:LocalTime, val id:String = "")
    private fun JSONArray.rows() = (0 until length()).mapNotNull { optJSONObject(it) }

    fun list(data:JSONObject, tab:Int, now:LocalDateTime):List<Item> {
        val today = now.toLocalDate()
        if (tab == 0) {
            val day = today.dayOfWeek.name.take(3)
            return data.optJSONArray("schedule")?.rows().orEmpty().mapNotNull { row ->
                if (!row.optString("day_of_week").startsWith(day,true)) return@mapNotNull null
                val start = row.optString("start_time")
                val end = row.optString("end_time")
                val until = runCatching { LocalTime.parse(end,clock) }.getOrNull() ?: return@mapNotNull null
                val room = row.optString("room").let { if (it=="OL") "Online" else it }
                val title = listOf(row.optString("course_code"),row.optString("course_name")).filter { it.isNotBlank() }
                Item(listOf("$start – $end",room).filter { it.isNotBlank() }.joinToString("  ·  "),title.joinToString(" · "),until)
            }.sortedBy { it.time }
        }
        if (!data.optBoolean("feed")) return emptyList()
        val notice = tab == 2
        val pending = data.optJSONObject("pending")
        val year = Instant.ofEpochMilli(data.optLong("stamp")).atZone(zone).year
        val posts = data.optJSONArray("posts")?.rows().orEmpty().mapNotNull { row ->
            if (row.optBoolean("notice")!=notice) return@mapNotNull null
            val id = row.optString("id")
            if (!notice && (pending?.optBoolean(id,row.optBoolean("done")) ?: row.optBoolean("done"))) return@mapNotNull null
            val whenAt = parse(row.optString("date"),year,notice) ?: return@mapNotNull null
            if (whenAt.toLocalDate()!=today) return@mapNotNull null
            val label = if (notice) "Posted today" else "Due " + clock.format(whenAt)
            Item(row.optString("course")+"  ·  "+label,row.optString("title"),whenAt.toLocalTime(),id)
        }.distinctBy { it.id }
        return if (notice) posts.sortedByDescending { it.time } else posts.sortedBy { it.time }
    }
}
