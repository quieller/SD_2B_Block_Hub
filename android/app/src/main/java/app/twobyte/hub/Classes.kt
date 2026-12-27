package app.twobyte.hub

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.*
import java.time.format.*
import java.util.Locale
import org.json.JSONObject

import android.content.*
import android.net.Uri
import kotlinx.coroutines.delay

fun external(context:Context,url:String) {
    val uri=Uri.parse(url)
    if(uri.scheme=="https" || uri.scheme=="http") {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
            .onFailure { android.widget.Toast.makeText(context,"No app available to open this link",0).show() }
    }
}
@Composable fun Feed(content:LazyListScope.()->Unit) {
    LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(16.dp,10.dp,16.dp,30.dp),
        verticalArrangement=Arrangement.spacedBy(13.dp),content=content)
}
@Composable fun Title(label:String) {
    Text(label,fontSize=29.sp,fontWeight=FontWeight.ExtraBold,letterSpacing=(-1).sp,lineHeight=34.sp)
}
@Composable fun Line(name:String,action:String,click:()->Unit) {
    Row(verticalAlignment=Alignment.CenterVertically) {
        Heading(name)
        Spacer(Modifier.weight(1f))
        TextButton(click) { Text(action) }
    }
}
@Composable fun Home(h:Hub,subject:(String)->Unit,tools:(String)->Unit,deadlines:()->Unit) {
    val data=h.snapshot
    var now by remember { mutableStateOf(ZonedDateTime.now(campus)) }
    LaunchedEffect(Unit) { while(true) { delay(60000); now=ZonedDateTime.now(campus) } }
    val name=h.user?.str("display_name").orEmpty().substringAfter(',').trim().substringBefore(" ")
    val daily=data.daily()
    val next=data.deadlines.filter { (p,time) ->
        time?.isAfter(now.toInstant())==true && h.state(p) !in listOf("done","submitted")
    }.take(2)
    val today=data.classes.filter { it.str("day_of_week").take(3)==now.dayOfWeek.name.take(3) }
    Feed {
        item {
            Caption(now.format(DateTimeFormatter.ofPattern("EEEE, MMM d  ·  'PHT'",Locale.US)))
            Title("Good "+when(now.hour) { in 0..11 -> "morning"; in 12..17 -> "afternoon"; else -> "evening" }+", $name!")
        }
        if(daily!=null) item {
            Column(Modifier.fillMaxWidth().clip(rounded).background(Color(0xffd1f7e2)).padding(18.dp),
                verticalArrangement=Arrangement.spacedBy(7.dp)) {
                CompositionLocalProvider(LocalContentColor provides Color(0xff103a2b)) {
                    Row(verticalAlignment=Alignment.CenterVertically) {
                        Text(daily.code,fontWeight=FontWeight.Bold,fontSize=13.sp)
                        Spacer(Modifier.weight(1f))
                        Text(daily.getJSONArray("questions").length().toString()+" questions")
                    }
                    Text("Daily challenge",fontSize=26.sp,fontWeight=FontWeight.Black,letterSpacing=(-1).sp)
                    Text(daily.str("title"),fontSize=15.sp,lineHeight=21.sp)
                    Button({h.start(daily,false)},shape=RoundedCornerShape(13.dp),
                        colors=ButtonDefaults.buttonColors(containerColor=Color(0xff103a2b),contentColor=Color.White)) {
                        Text("Start challenge   →",fontWeight=FontWeight.Bold)
                    }
                }
            }
        }
        item { Heading("My subjects") }
        items(courses.chunked(2)) { pair ->
            Row(horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                for (c in pair) Row(Modifier.weight(1f).clip(rounded).background(palette.surface)
                    .border(1.dp,palette.outlineVariant,rounded).clickable {subject(c.id)}
                    .heightIn(min=70.dp).padding(10.dp),verticalAlignment=Alignment.CenterVertically,
                    horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                    CourseImage(c,33)
                    Column { Text(c.label,fontSize=14.sp,fontWeight=FontWeight.Bold,lineHeight=17.sp); Caption(c.id) }
                }
            }
        }
        item { Line("Deadlines","View all",deadlines) }
        if(next.isEmpty()) item { Caption("No upcoming deadlines") }
        items(next) { (p,_) -> Post(h,p) }
        if(today.isNotEmpty()) item { Heading("Today’s classes") }
        items(today) { Lesson(data,it,subject) }
        item { Line("Class updates","Inbox") { tools("inbox") } }
        items(data.posts.take(6)) { Post(h,it) }
        if(data.posts.isEmpty()) item { Caption("No class updates yet") }
    }
}

@Composable private fun Post(h:Hub,p:JSONObject) {
    val ctx=LocalContext.current
    var open by rememberSaveable(p.str("external_id")) { mutableStateOf(false) }
    val task=p.str("kind")!="announcement"
    Tile(onTap={open=!open}) {
        Caption(listOf(p.code,if(task) p.str("due_at") else "Announcement",
            if(task) h.state(p) else "").filter { it.isNotEmpty() }.joinToString("  ·  "))
        Label(p.str("title"))
        if(p.str("body").isNotBlank()) Text(p.str("body"),maxLines=if(open) Int.MAX_VALUE else 2,
            overflow=TextOverflow.Ellipsis,color=palette.onSurfaceVariant,fontSize=14.sp,lineHeight=20.sp)
        if(open) {
            if(task) Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                listOf("pending","prepared","done","submitted").forEach { value ->
                    FilterChip(h.state(p)==value,{h.setState(p,value)},label={Text(value.replaceFirstChar { it.titlecase() })})
                }
            }
            if(p.str("source_url").startsWith("https://")) TextButton({external(ctx,p.str("source_url"))}) { Text("Open original  ↗") }
        }
    }
}
@Composable fun Subjects(h:Hub,code:String,open:(String)->Unit,tools:(String)->Unit,practice:(String)->Unit) {
    val data=h.snapshot
    val sessions=data.classes.filter { it.code==code }
    Feed {
        if(code.isBlank()) {
            item {Title("Subjects")}
            items(courses) { c ->
                Tile(onTap={open(c.id)}) {
                    Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
                        CourseImage(c)
                        Column(Modifier.weight(1f)) {
                            Caption(c.id)
                            Label(data.title(c.id))
                            Caption(data.classes.firstOrNull { it.code==c.id }?.str("professor_name").orEmpty())
                        }
                        Text("›",fontSize=24.sp,color=palette.primary)
                    }
                }
            }
        } else {
            item { Caption(code); Title(data.title(code)) }
            item {
                Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                    Action("Practice",Modifier.weight(1f)){practice(code)}
                    OutlinedButton({tools("notes:$code")},Modifier.weight(1f)){Text("Notes")}
                }
            }
            items(sessions) { Lesson(data,it,null) }
            item { Heading("Tasks & announcements") }
            val posts=data.posts.filter { it.code==code }
            if(posts.isEmpty()) item { Caption("No updates yet") }
            items(posts) { Post(h,it) }
            item { TextButton({tools("subject:$code")}) {Text("All class tools  →")} }
        }
    }
}
@Composable private fun Lesson(data:Snapshot,item:JSONObject,open:((String)->Unit)?) {
    val ctx=LocalContext.current
    val room=item.str("room")
    val meet=data.link(item.code)
    Tile(onTap=if(open==null) null else { {open(item.code)} }) {
        Caption(item.str("day_of_week")+"   ·   "+item.str("start_time")+" – "+item.str("end_time"))
        Label(item.code+"   "+data.title(item.code))
        Caption((if(room=="OL") "Online" else room)+"  ·  "+item.str("professor_name"))
        if(room=="OL" && meet.startsWith("https://meet.google.com/")) Action("Join Google Meet"){external(ctx,meet)}
    }
}
@Composable fun Schedule(h:Hub,deadlines:Boolean,switch:(Boolean)->Unit,open:(String)->Unit,tools:(String)->Unit) {
    val data=h.snapshot
    key(deadlines) {
        Feed {
            item { Line("Schedule","Calendar") { tools("calendar") }
                Row(horizontalArrangement=Arrangement.spacedBy(9.dp)) {
                    FilterChip(!deadlines,{switch(false)},label={Text("Timetable")})
                    FilterChip(deadlines,{switch(true)},label={Text("Deadlines")})
                }
            }
            if(deadlines) {
                val (upcoming,past)=data.deadlines.partition { it.second?.isBefore(Instant.now())!=true }
                if(upcoming.isEmpty()) item { Caption("No upcoming deadlines") }
                items(upcoming) { Post(h,it.first) }
                if(past.isNotEmpty()) item { Heading("Past deadlines") }
                items(past.reversed()) { Post(h,it.first) }
            } else {
                data.classes.groupBy { it.str("day_of_week") }.forEach { (day,classes) ->
                    item { Heading(DayOfWeek.values().firstOrNull { it.name.startsWith(day.take(3)) }
                        ?.name?.lowercase()?.replaceFirstChar { it.uppercase() } ?: day) }
                    items(classes) { Lesson(data,it,open) }
                }
            }
        }
    }
}
@Composable fun Profile(h:Hub,tools:(String)->Unit) {
    var confirm by remember { mutableStateOf(false) }
    Feed {
        item { Title("Profile") }
        item { Tile {
            Label(h.user?.str("display_name").orEmpty())
            Caption("@"+h.user?.str("username")+"   ·   "+h.snapshot.xp+" XP")
            TextButton({tools("profile")}) { Text("Account & class settings  →") }
        } }
        item { Heading("Preferences") }
        item { Tile {
            Row(verticalAlignment=Alignment.CenterVertically) { Label("Dark mode",Modifier.weight(1f)); Switch(h.dark,{h.preferences(night=it)}) }
            Row(verticalAlignment=Alignment.CenterVertically) { Label("Quiz sounds",Modifier.weight(1f)); Switch(h.sound,{h.preferences(audio=it)}) }
        } }
        item { Tile { ReminderSetting(h) } }
        item { Caption("Last sync  ·  "+runCatching {
            Instant.parse(h.snapshot.raw.str("synced_at")).atZone(campus)
                .format(DateTimeFormatter.ofPattern("MMM d, h:mm a 'PHT'",Locale.US))
        }.getOrDefault("Waiting for connection")) }
        item { OutlinedButton({confirm=true},Modifier.fillMaxWidth()){Text("Sign out")} }
    }
    if(confirm) AlertDialog(onDismissRequest={confirm=false},title={Heading("Sign out?")},
        text={Text("Private offline data stays on this device for the same account.")},
        dismissButton={TextButton({confirm=false}) {Text("Cancel")}},
        confirmButton={TextButton({h.logout()}){Text("Sign out")}})
}
