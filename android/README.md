# 2BYTE for Android

Open this directory in Android Studio. The repository root still runs the Flask server and browser PWA. Neither the Android app nor Android Studio is required for the PWA.

## Install a preview

The preview APK targets the existing HTTPS Railway service. It uses the package app.twobyte.hub.preview and installs alongside the PWA. Use your existing account and sign in once online. Opening a quiz or its cards saves that version for offline practice. Open Notes online to populate class files.

Private notes, offline decks and queued changes live in app storage, separate from Chrome and other installations. Use Share QR and Scan QR to copy a personal note. Sync pending changes before clearing storage or uninstalling. Installing an update requires the same application ID and signing key.

## Build

Use JDK 17 or 21, Android SDK platform 37 and build tools 36.0.0. Set ANDROID_HOME or configure the SDK in Android Studio. Run from this directory on Windows.

```powershell
.\gradlew.bat :app:assemblePreview
```

The output is app/build/outputs/apk/preview/app-preview.apk. Preview uses the release optimizer and the developer machine's debug key for local installation. Keep that key private. For distribution, use a separate protected release key and Android Studio's signed APK or app bundle flow with the release variant. The minimum supported OS is Android 8.0.

## Implementation

* Kotlin and Jetpack Compose render authentication, Home, Subjects, the timetable, deadlines, task states, preferences, the quiz library, solo quizzes and flashcards. Network operations, JSON parsing and disk I/O for snapshots and quizzes run on the I/O dispatcher. Lists compose visible rows on demand.
* The APK includes the existing Notes editor and readers, QR tools, WebRTC rooms, quiz builder, detailed calendar, rankings and advanced class tools. These run in an Android WebView on demand. The build renders the template includes, strips the web manifest and service worker, and packages the local assets. It does not package the server database, environment or user content. Update Android System WebView if a tool requires a newer browser API.
* Sign-in uses the same session as the Flask API. The app stores the session in private app preferences, never the password. Signing out disconnects that session locally. Offline snapshots, quiz cards and retry queues are separate per account. Quiz attempts use stable IDs for retries. Offline practice awards no XP.
* Enable class reminders in Profile. Android schedules online reminders for class time and campus reminders 15 minutes before class, using Philippine time. The OS may delay inexact alarms. The app skips stale alerts and checks the current block pause and meeting URL online before notifying. Browser Web Push messages, including admin push tests, remain PWA-specific.
* This is a preview. Validate camera, hotspot isolation, notification timing and perceived performance on physical devices before wider rollout. Opening a class or local tool on a different device does not transfer private device storage.

## Local smoke test

Install the Python dependencies from the root requirements file. Use a disposable Android emulator with no local test APK installed. Put platform-tools on PATH. Replace emulator-5554 with its serial from adb devices. The test starts an isolated Flask database with sample credentials and uses port 5078. It never contacts Railway.

```powershell
.\gradlew.bat "-PlocalServer=http://127.0.0.1:5078" :app:assembleDebug
$env:ANDROID_SERIAL = "emulator-5554"
python smoke.py
```

The test covers login, tab navigation, class detail, and reopening a quiz after disconnecting the server and restarting the app. Only the local debug variant accepts the loopback server override. Its package is app.twobyte.hub.local.
