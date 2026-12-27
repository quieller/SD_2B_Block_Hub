package app.twobyte.hub

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.*
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean

private fun local(uri: Uri):Boolean {
    val server=Uri.parse(BuildConfig.ORIGIN)
    return uri.scheme==server.scheme && uri.encodedAuthority==server.encodedAuthority
}
private fun Hub.seed(route:String,id:String,account:String,theme:String,sounds:Boolean):String {
    fun cached(name:String)=runCatching {String(accountFile(id,name).readFully(),Charsets.UTF_8)}.getOrNull()
    // User data is quoted as JSON strings in a separate response, never interpolated in HTML.
    return """
        window.androidTools={route:${JSONObject.quote(route)}};
        localStorage.setItem('sd2b_member_id',${JSONObject.quote(id)});
        localStorage.setItem('sd2b_user',${JSONObject.quote(account)});
        localStorage.setItem('sd2b_theme','$theme');
        localStorage.setItem('sd2b_arcade_sounds','$sounds');
        (function(id,state,saved){
          const key='sd2b_data_v2_'+id;
          const previous=JSON.parse(localStorage.getItem(key)||'{}');
          if (state && (!previous.synced_at || previous.synced_at < JSON.parse(state).synced_at))
            localStorage.setItem(key,state);
          if (saved) {
            const decks='sd2b_flashcards_v2_'+id;
            const all=JSON.parse(localStorage.getItem(decks)||'{}');
            const sync=JSON.parse(localStorage.getItem(key)||'{}');
            const native=JSON.parse(saved);
            for (const q of sync.quizzes||[]) {
              if(native[q.id]?.revision===q.updated_at) all[q.id]=native[q.id];
            }
            try {localStorage.setItem(decks,JSON.stringify(all));} catch (_) {}
          }
        })(${JSONObject.quote(id)},${JSONObject.quote(cached("sync"))},${JSONObject.quote(cached("decks"))});
    """.trimIndent()
}

@SuppressLint("SetJavaScriptEnabled")
@Composable fun Tools(h:Hub,route:String,exit:()->Unit) {
    val owner=h.owner
    val account=h.user.toString()
    val theme=if(h.dark) "dark" else "light"
    val sound=h.sound
    var web by remember { mutableStateOf<WebView?>(null) }
    var loading by remember { mutableStateOf(true) }
    var camera by remember {mutableStateOf<PermissionRequest?>(null)}
    var picker by remember {mutableStateOf<ValueCallback<Array<Uri>>?>(null)}
    val alive=remember { AtomicBoolean(true) }
    val permission=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val request=camera
        if(ok && alive.get() && request!=null && local(request.origin))
            request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        else request?.deny()
        camera=null
    }
    val choose=rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        picker?.onReceiveValue(if(uri?.scheme=="content") arrayOf(uri) else null)
        picker=null
    }
    BackHandler {
        web?.evaluateJavascript("window.dismissToolOverlay?.()") { if(it!="true") exit() } ?: exit()
    }
    DisposableEffect(Unit) {
        onDispose {
            alive.set(false)
            camera?.deny()
            picker?.onReceiveValue(null)
            web?.stopLoading()
            web?.destroy()
        }
    }
    AndroidView(modifier=Modifier.fillMaxSize(),factory={ context ->
        WebView(context).apply {
            web=this
            setBackgroundColor(if(theme=="dark") 0xff121314.toInt() else 0xfff8f9f7.toInt())
            settings.javaScriptEnabled=true
            settings.domStorageEnabled=true
            settings.allowFileAccess=false
            settings.allowContentAccess=false
            settings.mixedContentMode=WebSettings.MIXED_CONTENT_NEVER_ALLOW
            webChromeClient=object: WebChromeClient() {
                override fun onPermissionRequest(request:PermissionRequest) {
                    if(!local(request.origin) || camera!=null ||
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE !in request.resources) {
                        request.deny()
                    } else if(context.checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                    } else {
                        camera=request
                        permission.launch(Manifest.permission.CAMERA)
                    }
                }
                override fun onPermissionRequestCanceled(request:PermissionRequest) { if(camera===request) camera=null }
                override fun onShowFileChooser(view:WebView,callback:ValueCallback<Array<Uri>>,params:FileChooserParams):Boolean {
                    if(!local(Uri.parse(view.url ?: ""))) return false
                    picker?.onReceiveValue(null)
                    picker=callback
                    choose.launch("image/*")
                    return true
                }
            }
            webViewClient=object: WebViewClient() {
                override fun shouldOverrideUrlLoading(view:WebView,req:WebResourceRequest):Boolean {
                    if(req.isForMainFrame && req.hasGesture()) external(context,req.url.toString())
                    return true
                }
                override fun onPageFinished(view:WebView,url:String) { loading=false }
                override fun onPageStarted(view:WebView,url:String,icon:android.graphics.Bitmap?) {
                    // A reload from the account gate needs a new native session.
                    if(!loading && alive.get()) { view.stopLoading(); exit(); h.sync() }
                }
                override fun shouldInterceptRequest(view:WebView,r:WebResourceRequest):WebResourceResponse? {
                    val uri=r.url
                    val path=uri.path.orEmpty()
                    fun reject()=WebResourceResponse("text/plain","UTF-8",404,"Unavailable",emptyMap(),ByteArrayInputStream(byteArrayOf()))
                    if(!alive.get() || !local(uri) || path.contains("..")) return reject()
                    if(r.isForMainFrame && path!="/tools.html") return reject()
                    if(path.startsWith("/api/") || path.startsWith("/modules/")) return null
                    if(path=="/native-session.js") {
                        val content=h.seed(route,owner,account,theme,sound)
                        return WebResourceResponse("application/javascript","UTF-8",200,"OK",mapOf("Cache-Control" to "no-store"),content.byteInputStream())
                    }
                    val mime=when(path.substringAfterLast('.')) {
                        "html" -> "text/html"
                        "js","mjs" -> "application/javascript"
                        "css" -> "text/css"
                        "woff2" -> "font/woff2"
                        "png" -> "image/png"
                        else -> "application/octet-stream"
                    }
                    return try {
                        WebResourceResponse(mime,"UTF-8",context.assets.open(path.removePrefix("/")))
                    } catch(_:java.io.IOException) { reject() }
                }
            }
            val flags=if(BuildConfig.ORIGIN.startsWith("https:")) "; Secure" else ""
            CookieManager.getInstance().setCookie(BuildConfig.ORIGIN,h.cookie+"; Path=/; HttpOnly; SameSite=Lax"+flags) {
                if(alive.get()) loadUrl(BuildConfig.ORIGIN+"/tools.html")
            }
        }
    })
    if(loading) LinearProgressIndicator(Modifier.fillMaxWidth())
}
