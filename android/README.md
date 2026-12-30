# 2BYTE for Android

Open this directory in Android Studio. The repository root still runs the Flask server and browser PWA. Neither the Android app nor Android Studio is required for the PWA.

## Install a preview

The preview APK targets the existing HTTPS Railway service. It uses the package app.twobyte.hub.preview and installs alongside the PWA. Use your existing account and sign in once online. Opening a quiz or its cards saves that version for offline practice. Open Notes online to populate class files.

Private notes, offline decks and queued changes live in app storage, separate from Chrome and other installations. Use Share QR and Scan QR to copy a personal note. Sync pending changes before clearing storage or uninstalling. Installing an update requires the same application ID and signing key.

## Today widget

Open Profile → Add Today widget, then confirm the Android launcher prompt. You can also hold an empty area on your home screen and choose Widgets → 2BYTE Today. Each copy remembers its tab. Use the arrows to browse today’s classes, unfinished tasks due today or announcements posted today in Philippine time. Tap a card to open 2BYTE. Tasks and announcements use your block’s iLearnU feed.

The widget uses the last saved data offline. Android requests a background refresh about every 30 minutes and can delay updates to conserve battery. Tap the refresh arrow to check now. Notification permission is optional. Anyone looking at your home screen can see the displayed titles. Signing out clears them.

## Build

Use JDK 17 or 21, Android SDK platform 37 and build tools 36.0.0. Set ANDROID_HOME or configure the SDK in Android Studio. Run from this directory on Windows.

```powershell
.\gradlew.bat :app:assemblePreview
```

The output is app/build/outputs/apk/preview/app-preview.apk. Preview uses the release optimizer and the developer machine's debug key for local installation. Keep that key private. For distribution, use a separate protected release key and Android Studio's signed APK or app bundle flow with the release variant. The minimum supported OS is Android 8.0.

## Preview updates

Install 1.0.6 over your existing preview. Versions before 1.0.2 require a manual install. The preview checks Railway on launch and when returning after an hour. Later defers that version for 24 hours. Profile → Check for updates always checks immediately.

For each release, increase versionCode and versionName in app/build.gradle, keep the same signing key, and run `./gradlew :app:stageUpdate`. Deploy the generated `app/build/railway/static/android/` files under `static/android/` on the Flask server. Publish the APK before or alongside latest.json. Do not replace the APK for a published version code. Update the website’s initial download link to the latest version for new installs.

The app fetches only from its configured server, verifies the SHA-256 digest, application ID, version and signer, and hands the file to the Android installer. Android may request permission to install apps from this source. Installation always requires user approval.

## Implementation

* One Android WebView renders the bundled mobile site, including login, all tabs, quizzes, Notes, QR and live rooms. The native Kotlin activity handles window insets, Back, permissions, file selection, external links and reminders. Update Android System WebView for the latest browser APIs.
* The build renders the checked-in templates and packages the site's scripts, fonts, styles and artwork without the web manifest or service worker. Rebuild the APK to pick up website changes. Only API and module requests go to the configured server. The browser installation prompt is hidden inside Android.
* Sign-in uses the Flask session. The app persists the session in private preferences, never the password. When upgrading from the native preview, the app imports the signed-in account's snapshot, decks, queued attempts and task changes. The bundled screens use the previous Notes WebView's storage origin. Offline practice awards no XP.
* Enable class reminders in Profile. Android schedules online reminders for class time and campus reminders 15 minutes before class, using Philippine time. The OS may delay inexact alarms. The app skips stale alerts and checks the current block pause and meeting URL online before notifying. Use Profile → Android notification settings to check the app permission and Class reminders channel. Android 13 and newer show a permission dialog on the first enable request.
* Website class tests sent to an account are available to signed-in Android devices for one hour. The app checks on resume and during foreground presence updates. Android schedules a follow-up check after leaving the app and a periodic job every 15 minutes. Background checks need a network connection and a valid session. Battery restrictions, Doze and force-stopping can delay or prevent delivery. Only the most recent test per account is retained. Browser-only tests still target the selected browser.
* This is a preview. Validate camera, hotspot isolation, notification timing and perceived performance on physical devices before wider rollout. Opening a class or local tool on a different device does not transfer private device storage.

## Shared interface

The Android build and Flask site share the same templates, icons, color tokens and motion settings. Edit the interface in the repository root, then rebuild Android. The theme and spacing live in static/calm.css, transitions in static/motion.js and the six subject icons in static/studio.js. The host supplies the system animator and font scales. The Profile menu exposes the updater and sync controls.

Needs review reads the existing per-account mistake map on the device. Answering correctly retires that question from the deck. Private review works offline and does not post a score. Global search reads the signed-in account’s subjects, schedule, class posts, quizzes and notes. A two-minute refresh runs while the app is visible and online.

## Local smoke test

Install the Python dependencies from the root requirements file. Use a disposable Android emulator with no local test APK installed. Put platform-tools on PATH. Replace emulator-5554 with its serial from adb devices. The test starts an isolated Flask database with sample credentials and uses port 5078. It never contacts Railway.

```powershell
.\gradlew.bat "-PlocalServer=http://127.0.0.1:5078" :app:assembleDebug
$env:ANDROID_SERIAL = "emulator-5554"
python smoke.py
```

The test covers login, Android Back, timetable and deadline selection, leaving a quiz during its offline download, flashcards and reopening a quiz after disconnecting the server and restarting the app. Only the local debug variant accepts the loopback server override. Its package is app.twobyte.hub.local.

## Android admin alerts

The preview uses Firebase Cloud Messaging for a high-priority refresh signal. The phone retrieves the actual alert through its authenticated session. Admin messages and broadcasts remain available for one hour through the background job even without Firebase. Enable class reminders in Profile and allow notifications. A force-stopped app must be opened again.

1. In Firebase Console create a project and register Android package `app.twobyte.hub.preview`. Save the client file at `android/app/google-services.json` before building. No analytics required.
2. Enable Firebase Cloud Messaging API v1 and configure a service account with Firebase Cloud Messaging API Admin access for the project. Supply the JSON credential only in the backend secret `FCM_SERVICE_ACCOUNT_JSON`. Keep private keys out of Git, the APK and chat.
3. Deploy the backend with requirements.txt and build the preview with :app:stageUpdate. Reopen the updated app online to register. Send a direct admin message to your own account while the app is closed. Check the Android push count separately from browser push. Acceptance does not prove device delivery.

For a local fallback test, build the localhost debug APK as above and run `python smoke.py --alerts` on a fresh emulator.
