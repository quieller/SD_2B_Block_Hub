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

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.ViewModelProvider
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.*
import androidx.core.view.WindowCompat
import kotlinx.coroutines.delay

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val hub = ViewModelProvider(this)[Hub::class.java]
        setContent {
            val colors = if(hub.dark) darkColorScheme(
                background=Color(0xff121314), surface=Color(0xff212325), onBackground=Color(0xfff6f6f7),
                onSurface=Color(0xfff6f6f7), primary=Color(0xff8aefc7), onPrimary=Color(0xff103a2a),
                primaryContainer=Color(0xff203d34), onPrimaryContainer=Color(0xffa0efce),
                outlineVariant=Color(0xff343739), onSurfaceVariant=Color(0xffbbbfc4)
            ) else lightColorScheme(
                background=Color(0xfff8f9f7), surface=Color.White, primary=Color(0xff13694b),
                onPrimary=Color.White, primaryContainer=Color(0xffdaf8ed),
                onPrimaryContainer=Color(0xff115840), outlineVariant=Color(0xffe0e5e2)
            )
            val view=LocalView.current
            SideEffect {
                val system=WindowCompat.getInsetsController(window,view)
                system.isAppearanceLightStatusBars=!hub.dark
                system.isAppearanceLightNavigationBars=!hub.dark
            }
            MaterialTheme(colorScheme=colors) {
                Surface(Modifier.fillMaxSize(), color=colors.background) {
                    Box(Modifier.safeDrawingPadding().imePadding()) {
                        key(hub.owner) { if(hub.user==null) Login(hub) else Dashboard(hub) }
                    }
                }
            }
        }
    }
}

val palette @Composable get() = MaterialTheme.colorScheme
val rounded=RoundedCornerShape(18.dp)
@Composable fun Heading(title:String) = Text(title,fontWeight=FontWeight.ExtraBold,fontSize=21.sp,letterSpacing=(-0.6).sp)
@Composable fun Caption(value:String,modifier:Modifier=Modifier) =
    Text(value,modifier,color=palette.onSurfaceVariant,fontSize=13.sp,lineHeight=18.sp)
@Composable fun Label(value:String,modifier:Modifier=Modifier) =
    Text(value,modifier,fontWeight=FontWeight.Bold,fontSize=16.sp,lineHeight=21.sp)
@Composable fun Tile(modifier:Modifier=Modifier, onTap:(()->Unit)?=null, content:@Composable ColumnScope.()->Unit) {
    val shape=modifier.fillMaxWidth().clip(rounded).background(palette.surface)
        .border(1.dp,palette.outlineVariant,rounded)
    Column((if(onTap==null) shape else shape.clickable(onClick=onTap)).padding(15.dp),
        verticalArrangement=Arrangement.spacedBy(7.dp),content=content)
}
@Composable fun Action(text:String, modifier:Modifier=Modifier, enabled:Boolean=true, click:()->Unit) {
    Button(onClick=click,modifier=modifier.heightIn(min=46.dp),enabled=enabled,shape=RoundedCornerShape(14.dp),
        contentPadding=PaddingValues(horizontal=14.dp,vertical=9.dp)) {
        Text(text,fontWeight=FontWeight.Bold)
    }
}
@Composable fun CourseImage(c:Course,size:Int=40) =
    Image(painterResource(c.art),null,Modifier.size(size.dp))
@Composable fun Brand() {
    Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(7.dp)) {
        Image(painterResource(R.drawable.byte_logo),null,Modifier.size(33.dp).clip(RoundedCornerShape(10.dp)))
        Text("2BYTE",fontSize=21.sp,letterSpacing=(-0.8).sp,fontWeight=FontWeight.Black)
    }
}
@Composable fun Field(title:String,value:String,secret:Boolean=false,change:(String)->Unit) {
    OutlinedTextField(value,change,label={ Text(title) },singleLine=true,
        modifier=Modifier.fillMaxWidth(),shape=RoundedCornerShape(15.dp),
        keyboardOptions=KeyboardOptions(keyboardType=if(secret) KeyboardType.Password else KeyboardType.Text),
        visualTransformation=if(secret) PasswordVisualTransformation() else VisualTransformation.None)
}
@Composable private fun Login(h:Hub) {
    var register by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    var username by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var invite by remember { mutableStateOf("") }
    Box(Modifier.fillMaxSize(),contentAlignment=Alignment.Center) {
        Column(Modifier.widthIn(max=460.dp).verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement=Arrangement.spacedBy(14.dp)) {
            Brand()
            Spacer(Modifier.height(14.dp))
            Text(if(register)"Join SD – 2B" else "Welcome back",fontSize=32.sp,fontWeight=FontWeight.ExtraBold)
            Caption(if(register)"Use the invite code from your block officer." else "Sign in with your 2BYTE account to sync your classes.")
            if(register) Field("Display name",name){name=it}
            Field("Username",username){username=it}
            Field("Password",password,true){password=it}
            if(register) Field("Invite code",invite,true){invite=it}
            if(h.error.isNotEmpty()) Text(h.error,color=palette.error)
            Action(if(h.busy)"Please wait…" else if(register)"Create account" else "Sign in",Modifier.fillMaxWidth(),
                !h.busy && username.isNotBlank() && password.isNotEmpty()) {
                h.login(username,password,if(register) name else null,invite)
            }
            TextButton({register=!register; h.error=""},Modifier.fillMaxWidth(),enabled=!h.busy) {
                Text(if(register)"Back to sign in" else "Create an account")
            }
        }
    }
}

val tabs=listOf("Home","Subjects","Schedule","Notes","Practice")
private val icons=listOf(R.drawable.nav_home,R.drawable.nav_subjects,R.drawable.nav_schedule,
    R.drawable.nav_modules,R.drawable.nav_quizzes)

@Composable fun Dashboard(h:Hub) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var subject by rememberSaveable { mutableStateOf("") }
    var source by rememberSaveable { mutableIntStateOf(0) }
    var folder by rememberSaveable { mutableStateOf("") }
    var tool by rememberSaveable { mutableStateOf("") }
    var deadlines by rememberSaveable { mutableStateOf(false) }
    val state=rememberSaveableStateHolder()
    fun select(index:Int) {
        subject=""; tool=""; folder=""; deadlines=false; tab=index
    }
    fun open(code:String) { source=tab; subject=code; tab=1 }
    fun close() {
        when {
            tool.isNotEmpty() -> { tool=""; h.sync() }
            subject.isNotEmpty() -> { subject=""; tab=source }
            folder.isNotEmpty() -> folder=""
            else -> select(0)
        }
    }
    BackHandler(tab!=0 || tool.isNotEmpty()) { close() }
    val snack=remember { SnackbarHostState() }
    LaunchedEffect(h.message) {
        if(h.message.isNotEmpty()) {
            snack.showSnackbar(h.message)
            h.message=""
        }
    }
    LaunchedEffect(h.owner) {
        while(true) {
            delay(120000)
            if(tool.isEmpty() && tab!=3 && h.run==null) h.sync()
        }
    }
    val run=h.run
    if(run!=null) { Player(h,run); return }
    val detail=tool.isNotEmpty() || tab==5 || subject.isNotEmpty() || folder.isNotEmpty()
    Scaffold(contentWindowInsets=WindowInsets(0), snackbarHost={SnackbarHost(snack)},topBar={
        Row(Modifier.fillMaxWidth().padding(horizontal=14.dp).heightIn(min=56.dp),
            verticalAlignment=Alignment.CenterVertically) {
            if(detail) TextButton({ close() }) { Text("‹  Back",fontSize=16.sp) } else Brand()
            Spacer(Modifier.weight(1f))
            if(tool.isEmpty() && tab!=3) {
                TextButton({h.sync(true)}, enabled=!h.busy) {
                    Text(if(h.busy)"Syncing…" else if(h.offline)"Offline · Retry" else "Sync")
                }
                if(tab!=5) Box(Modifier.size(40.dp).clip(CircleShape).background(palette.primaryContainer).semantics { contentDescription="Profile" }
                    .clickable { select(5) },contentAlignment=Alignment.Center) {
                    Text(h.user?.str("display_name").orEmpty().take(1).uppercase(),color=palette.primary,
                        fontWeight=FontWeight.Black)
                }
            } else Text(if(tab==3 && tool.isEmpty())"Notes" else "2BYTE", fontWeight=FontWeight.Bold)
        }
    }, bottomBar={
        if(tool.isEmpty()) Row(Modifier.fillMaxWidth().background(palette.surface).padding(vertical=5.dp)) {
            tabs.forEachIndexed { i,title ->
                val tint=if(i==tab) palette.primary else palette.onSurfaceVariant
                Column(Modifier.weight(1f).clip(rounded).clickable {
                    if(tab==3 && i!=3) h.sync()
                    select(i)
                }.padding(vertical=5.dp),horizontalAlignment=Alignment.CenterHorizontally) {
                    Box(Modifier.clip(CircleShape).background(if(i==tab) palette.primaryContainer else Color.Transparent)
                        .padding(horizontal=15.dp,vertical=4.dp)) {
                        Icon(painterResource(icons[i]),null,Modifier.size(21.dp),tint=tint)
                    }
                    Text(title,color=tint,fontSize=11.sp,fontWeight=FontWeight.Bold,maxLines=1)
                }
            }
        }
    }) { pad ->
        Box(Modifier.padding(pad).fillMaxSize(),contentAlignment=Alignment.TopCenter) {
            if(tool.isNotEmpty() || tab==3) {
                Tools(h,tool.ifEmpty { "modules" }) { close() }
            } else if (h.snapshot.raw.length()==0 && tab!=5) {
                Column(Modifier.align(Alignment.Center).padding(24.dp),verticalArrangement=Arrangement.spacedBy(10.dp)) {
                    if(h.busy) CircularProgressIndicator() else {
                        Heading("No saved classes yet")
                        Action("Retry sync"){ h.sync(true) }
                    }
                }
            } else state.SaveableStateProvider("$tab-$subject-$folder") {
                val tools:(String)->Unit={tool=it}
                Box(Modifier.widthIn(max=740.dp).fillMaxSize()) {
                    when(tab) {
                        0 -> Home(h,::open,tools) {select(2); deadlines=true}
                        1 -> Subjects(h,subject,::open,tools) { select(4);folder=it }
                        2 -> Schedule(h,deadlines,{deadlines=it},::open,tools)
                        4 -> Practice(h,folder,{folder=it},tools)
                        5 -> Profile(h,tools)
                    }
                }
            }
            if(h.loadingDeck) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
    }
}
