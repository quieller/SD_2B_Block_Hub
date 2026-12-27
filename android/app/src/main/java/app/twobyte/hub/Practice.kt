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

import java.util.UUID
import android.media.AudioManager
import android.media.ToneGenerator
import kotlinx.coroutines.delay

class StudyRun(val quiz:JSONObject,val questions:List<JSONObject>,val cards:Boolean,val online:Boolean) {
    val id=UUID.randomUUID().toString()
    var index by mutableIntStateOf(0)
    var score by mutableIntStateOf(0)
    var choice by mutableIntStateOf(-1)
    var answer by mutableStateOf("")
    var checked by mutableStateOf(false)
    var correct by mutableStateOf(false)
    val misses=mutableStateListOf<JSONObject>()
    fun move(step:Int) { index+=step; choice=-1;answer="";checked=false;correct=false }
    fun check() {
        if(checked) return
        val question=questions[index]
        fun cleaned(s:String)=s.trim().replace(Regex("\\s+")," ").lowercase()
        correct=if(question.optJSONArray("options")!!.length()==1)
            cleaned(answer)==cleaned(question.str("correct_answer")) else choice==question.optInt("correct_index")
        if(correct) score++ else misses.add(question)
        checked=true
    }
}

@Composable fun Practice(h:Hub,folder:String,select:(String)->Unit,tools:(String)->Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val data=h.snapshot
    val pool=remember(data,folder) { data.quizzes.filter { folder.isEmpty() || it.code==folder } }
    val groups=remember(pool) {pool.groupBy { it.code }.toSortedMap()}
    val filtered=remember(pool,query) { pool.filter { (it.code+" "+it.str("title")).contains(query.trim(),true) } }
    Feed {
        item {
            Title(folder.ifEmpty { "Practice" })
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                FilterChip(true,{},label={Text("Solo")})
                FilterChip(false,{tools("live")},label={Text("Live battle")})
                FilterChip(false,{tools("rank")},label={Text("Rankings")})
            }
        }
        if(folder.isEmpty()) item {
            Tile {
                Label("Level " + (1+data.xp/500) + "     ·     " + data.xp + " XP")
                LinearProgressIndicator(progress={data.xp%500/500f},modifier=Modifier.fillMaxWidth())
                TextButton({tools("quizzes")}) { Text("Shared quizzes & study tools  →") }
            }
        }
        item {
            Row(verticalAlignment=Alignment.CenterVertically) {
                TextButton({tools("scan")}) { Text("Scan QR") }
                Spacer(Modifier.weight(1f))
                Action("Create quiz") {tools("quiz-create")}
            }
            Field("Search quizzes",query) {query=it}
        }
        if(query.isBlank() && folder.isEmpty()) {
            items(groups.keys.toList()) { code ->
                val c=courses.find { it.id==code }
                Tile(onTap={select(code)}) {
                    Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
                        if(c!=null) CourseImage(c)
                        Column(Modifier.weight(1f)) {
                            Label(c?.label ?: code.ifEmpty { "SD – 2B" })
                            Caption(code+"    ·    "+groups[code]?.size+" quizzes")
                        }
                        Text("›",fontSize=23.sp,color=palette.primary)
                    }
                }
            }
        } else {
            if(filtered.isEmpty()) item { Caption("No quizzes found") }
            items(filtered,key={it.str("id")}) { q ->
                Tile {
                    Caption(q.code+"   ·   "+q.getJSONArray("questions").length()+" questions"+if(h.saved(q)) "   ·   Saved" else "")
                    Label(q.str("title"))
                    Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        Action("Start quiz",enabled=!h.loadingDeck){ h.start(q,false) }
                        TextButton({h.start(q,true)}) { Text("Cards") }
                        Spacer(Modifier.weight(1f))
                        TextButton({tools("share:"+q.str("id"))}) { Text("Share QR") }
                    }
                }
            }
        }
    }
}

@Composable fun Player(h:Hub,r:StudyRun) {
    var leave by remember {mutableStateOf(false)}
    val end=r.index>=r.questions.size
    fun close() { if(end || r.cards) h.run=null else leave=true }
    BackHandler { close() }
    if(leave) AlertDialog(onDismissRequest={leave=false},title={Heading("Leave quiz?")},
        text={Text("This run won’t be saved.")},confirmButton={TextButton({h.run=null}){Text("Leave")}},
        dismissButton={TextButton({leave=false}){Text("Keep playing")}})
    key(r.index) {
        Feed {
            item {
                Line(if(r.cards)"Flashcards" else if(end)"Results" else if(!r.online)"Offline practice" else "Solo practice","Close"){close()}
                Caption(r.quiz.str("title"))
            }
            if(end) {
                item {
                    Title(r.score.toString()+" / "+r.questions.size+" correct")
                    Caption(if(r.online)"Quiz complete" else "Private offline practice · No XP")
                    Action("Done",Modifier.fillMaxWidth()){h.run=null}
                }
                if(r.misses.isNotEmpty()) item { Heading("Review mistakes") }
                items(r.misses) { item -> Tile { Label(item.str("prompt")); Text(item.str("correct_answer"),color=palette.primary) } }
            } else {
                val q=r.questions[r.index]
                val options=q.getJSONArray("options")
                item {
                    LinearProgressIndicator(progress={(r.index+1f)/r.questions.size},modifier=Modifier.fillMaxWidth())
                    Caption((r.index+1).toString()+" of "+r.questions.size,Modifier.padding(top=10.dp))
                    Heading(q.str("prompt"))
                }
                if(!r.cards) {
                    if(options.length()==1) {
                        item { if(!r.checked) Field("Your answer",r.answer){r.answer=it} else Caption("You answered: "+r.answer) }
                    } else items(options.length()) { i ->
                        val chosen=i==r.choice
                        val bg=when {
                            r.checked && q.optInt("correct_index")==i -> palette.primaryContainer
                            r.checked && chosen -> palette.errorContainer
                            chosen -> palette.secondaryContainer
                            else -> palette.surface
                        }
                        Row(Modifier.fillMaxWidth().clip(rounded).background(bg)
                            .border(2.dp,if(chosen) palette.primary else palette.outlineVariant,rounded)
                            .clickable(!r.checked){r.choice=i}.padding(16.dp)) {
                            Text(('A'+i).toString()+".   ",fontWeight=FontWeight.Bold)
                            Text(options.getString(i))
                        }
                    }
                }
                if(r.checked) item {
                    Tile {
                        if(!r.cards) Text(if(r.correct)"Correct!" else "Review this answer",
                            color=if(r.correct) palette.primary else palette.error,fontWeight=FontWeight.ExtraBold)
                        Label(q.str("correct_answer"))
                        if(q.str("explanation").isNotBlank()) Caption(q.str("explanation"))
                    }
                }
                item {
                    if(r.cards) {
                        Action(if(r.checked)"Hide answer" else "Show answer",Modifier.fillMaxWidth()){r.checked=!r.checked}
                        Row {
                            TextButton({r.move(-1)},enabled=r.index>0){Text("Previous")}
                            Spacer(Modifier.weight(1f))
                            TextButton({if(r.index+1==r.questions.size) close() else r.move(1)}){
                                Text(if(r.index+1==r.questions.size)"Done" else "Next")
                            }
                        }
                    } else if(!r.checked) {
                        Action("Check answer",Modifier.fillMaxWidth(),r.choice!=-1 || r.answer.isNotBlank()){r.check()}
                    } else {
                        Action(if(r.index+1==r.questions.size)"See results" else "Next question",Modifier.fillMaxWidth()) {
                            r.move(1)
                            if(r.index==r.questions.size) h.finish(r)
                        }
                    }
                }
            }
        }
    }
    LaunchedEffect(r.checked,r.index) {
        if(h.sound && r.checked && !r.cards) {
            val tone=runCatching { ToneGenerator(AudioManager.STREAM_MUSIC,25) }.getOrNull()
            try { tone?.startTone(if(r.correct) ToneGenerator.TONE_PROP_ACK else ToneGenerator.TONE_PROP_NACK,130); delay(160) }
            finally { tone?.release() }
        }
    }
}
