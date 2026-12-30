# 2BYTE with optional iLearnU blocks

Offline-first Progressive Web App (PWA) for SD - 2B class updates, weekly schedule, shared notes, and student-created quizzes.

## Features
- **Class updates** appear only after joining a block with a successful import from `IlearnU_Web_Scraper`, with `All / Tasks / Announcements` filtering and clickable source links.
- **Schedule** opens the weekly timetable. Connected blocks also have a deadline calendar.
- **Notes** groups files by subject and sorts them by term. The app saves files automatically unless you remove the offline copy on this device.
- **Practice** includes bot-seeded and classmate-created quizzes, offline attempt queue with auto-sync, live progress bar, animated results, and answer review.
- **Accounts** require an account invite for registration. Leaderboards and rooms identify students by username.
- **Quiz Creator** saves a single private draft per account on this device. Choose **Write**, **Paste** or **Scan notes** to add questions to the same draft. Select **Published** and then **Publish quiz** to queue it for sync. Identification ignores case and repeated whitespace. Paste one line per question using `Prompt | Answer` or `Prompt | Correct | Alternative | Alternative`.
- **Daily streaks** count study days in Philippine time and bridge one missed day per streak.
- **2BYTE** uses a compact desktop header and five mobile tabs with reduced-motion support.
- **Web Push Alerts:** VAPID push notifications for messages and notes (requires HTTPS or `localhost`).

## Offline sharing and hotspot battles

Open 2BYTE online once on each device and sign in. Use the HTTPS app or localhost for camera access. To prepare a server quiz, open **Study flashcards** online and check for **Saved offline**. Save any notes you plan to share before disconnecting. Draft questions can be shared before publication.

- Choose **Share** on a quiz or in the note reader, or **Share draft by QR** in the creator. Quiz copies include answers. Only show codes to the intended recipients.
- On the other device open **Scan QR** in **Practice** or **Notes**. Allow the camera or choose an image of the QR. Hold steady for rotating codes. For reduced motion use **Next part** or **Play**. The receiver chooses whether to save the copy.
- Received notes appear in **My notes**. Text that fits the editor can be edited like a personal note. Other files open in the file viewer. Received quizzes stay under **From classmates** in Practice. These items use per-account IndexedDB on that device. Clearing browser storage removes them. Private practice and hotspot matches never award official XP or publish copies.
- Short transfers use the codes alone. Larger files use the same two-way QR connection as a hotspot room. The file limit is 8 MiB. Quiz copies support up to 250 questions.

### Host without internet

1. Enable a phone hotspot in system settings and have classmates connect to it, or use the same Wi-Fi. Keep the connection if the phone warns that the network has no internet.
2. Go to **Practice → Live battle → Hotspot · Offline**, choose a saved quiz and tap **Host offline**. You can also host an imported quiz from its **Options** menu.
3. Select **Add player by QR**. One guest opens **Join by QR** in the hotspot view and scans the host’s code. The host taps **Scan their reply** and scans the guest’s screen. Repeat for each guest. Rooms support up to 12 players including the host.
4. Keep the host screen awake with 2BYTE open. Start the match after everyone appears. Local scores are managed by the host. Leaving as host ends the room.

WebRTC connects devices directly with no external signaling, STUN or TURN service. Some networks isolate clients or block local discovery. Allow local network access if prompted. If pairing times out, check Wi-Fi, try a different hotspot and generate a fresh code. For small items QR-only transfer still works.

Run `py nearby_smoke.py` for an isolated three-client test that shuts down its origin server. The scanner uses the locally bundled jsQR 1.4.0 (Apache-2.0) and qrcode-generator 2.0.4 (MIT). Their notices are in `static/jsQR-LICENSE.txt` and `static/qr-code-LICENSE.txt`.

## Student planner

Sign in and sync online on the device you will use for offline study. Block Hub keeps the SD-2B IT timetable. It excludes PE and GEM.

- **Home** shows the current or next class, later classes, the next three open deadlines and a shortcut to overdue or undated work. Search covers saved course names, posts, file titles and quizzes. Use Ctrl+K or / to focus search, then the arrow keys and Enter to open a result. Your avatar opens Profile. Open Inbox for admin notices and direct messages.
- **Daily challenge** rotates through available quiz bank entries each day in Philippine time. Offline, it selects from your saved decks for private practice.
- **Schedule** uses Philippine time even when the device is in another time zone. Month, Week and Day show only task deadlines. Diamonds mark open deadlines. Timetable opens first and offers weekday shortcuts on phones. Choose Deadlines for the calendar. Export week saves open deadlines from Monday through Sunday with a one-hour reminder. A date without a time is treated as the end of that day. Check the original post for exceptions and deadlines written only in the body.
- **Personal status** can be Pending, Prepared, Done or Submitted. Changes are queued offline and sync to the signed-in Block Hub account. Done and Submitted hide a task from open reminders. All four states are personal records. They never submit work to iLearnU or verify receipt.
- **Notes → New note** lets you type or paste, add headings, bold text, highlights and lists, then preview the result. Save with the button or Ctrl/Cmd+S. Personal notes and a recoverable draft stay in this browser for your account. Clearing site data deletes them. Use the QR button to share a copy.
- **Notes** marks offline copies as **Saved**. Use the subject and term filters to find a file. Removing a copy leaves that file online only for your account on this device. **Save all** also saves files you previously removed. An updated file needs to be saved again before it is ready offline.
- Open a note by selecting its title in **Notes**, subject details or search results. Text, images and PDFs open in the reader. Use the magnifier for small text on PDFs or images. Word (.docx) and PowerPoint (.pptx) previews show extracted text. Saved files work offline after the first online sync and app update. Home can reopen your last note and restore your PDF page or text position on this device for the same account and file revision.
- **Practice** has separate solo practice, live battle and rankings views. Solo and Live Battle use the same searchable picker with independent selections. To save decks, open a subject and choose Study offline. Keep the tab open until the saved count finishes. Opening Cards online also saves a single deck. Save decks again after a quiz changes.
- **Private practice** works with saved decks. Daily review selects up to 10 due or new cards. A missed card is due immediately and a correct answer doubles the interval from one day up to 30 days. Mock exams draw up to 30 questions. If answer checking loses its connection mid-quiz, a saved deck lets you continue privately from the current question. Private runs earn no XP and stay out of synced scores.

## Make a quiz from a lecture offline

1. Sign in online on the device you plan to use. Open **Practice** and tap the camera beside **Create Quiz**. Wait for **Ready offline**. The app saves about 7 MB of English text recognition files over HTTPS or localhost. If the browser clears site storage, reconnect to download them again.
2. Choose **Camera** for a new photo or **Photo** for a saved image. Use clear, upright printed text or slides. Tap words, drag across a passage or choose **Select all**. Check the selected text, then use **Copy text** for the clipboard or **Add to notes** to append it to the draft. Closing the photo discards unadded selections.
3. For a short-answer question, select the answer on the photo, correct any recognition errors and type your question under **Question for this answer**. Tap **Add question to draft**. The same photo stays open for the next question.
4. For fill-in-the-blank questions, use **Add to notes** and put one question on each line. **Split sentences** helps with long paragraphs. **Choose blanks** suggests terms locally. Tap another word to change an answer or tap a highlighted word to skip the line. To select a phrase, pick its first word, enable **Extend selection into a phrase**, then tap its last word.
5. Add the questions to your draft and select **Practice draft**. You can return through **Resume Draft**. Practice has no leaderboard score or synced attempt.

Photos stay in memory during recognition. Lecture text stays in the device's private draft unless you share it. Choosing **Published** and saving queues the quiz questions and answers for classmates and clears the draft, including its source notes. Keep a separate copy of notes you want to retain.

To share the edited text separately, open **Share to Notes**, enter the title, course and term, then confirm **Share text with class**. The app queues a snapshot of the text while offline. After sync, signed-in classmates can read it in Notes, save an offline copy or download the text file. Your username appears on the note. Sharing a note leaves the photo and quiz draft private.

## Run Locally
Set `BLOCK_INVITE_CODE` once in the project’s `.env` file to enable registration. Restart Flask after changing it.

```powershell
py -m pip install -r requirements.txt
py app.py
```
Open `http://127.0.0.1:5000`.

Flask loads the project’s `.env` automatically. Shell and Railway variables take precedence. A blank `BLOCK_INVITE_CODE` closes registration. Existing users can still sign in.

### Administration

After verifying an existing account, use the same Python environment and `DATA_DIR` as the server. Replace `verified_username` with the actual username.

```powershell
py -m flask --app app set-role verified_username admin
```

Use `student` in place of `admin` to revoke the role. The account must sign in again. On Railway, run `python -m flask --app app set-role verified_username admin` in the service shell with the persistent volume mounted. The first signup has no special privileges.

In Profile, admins can issue a reset code for a student in Members. Verify the person first and give them the code privately. They have 15 minutes to use Forgot password. A replacement code invalidates the previous one. Successful recovery signs out existing sessions. Admin accounts are excluded from this student recovery flow.

### Tests

```powershell
py -m unittest test_hub -v
# Optional browser checks
py -m pip install playwright
py -m playwright install chromium
py browser_smoke.py
py nearby_smoke.py
```

Both tests use temporary databases. Push delivery is mocked in the messaging test.

## Connect one iLearnU scraper per block

This branch requires its own server, database and [Android build](android/README.md). Keep the existing SD-2B deployment separate. Signing up uses the server's account invite. The optional iLearnU code controls only the imported feed and its detected meeting links. Notes, schedules, quizzes, rankings, admin messages and manually configured meeting links still belong to the entire hub.

**Block owner**

1. Sign in and open **Profile → Account & preferences → iLearnU → Set up a block**. Save the private scraper key shown once. Share only the ten-character block code.
2. Run your existing Windows iLearnU scraper with a single account authorized to share that block's class posts. Check the contents of `latest_tasks.json` before connecting. All posts in that file, including links and descriptions, become available to the members. Use a dedicated folder for each block.
3. From the root of this checkout on the scraper PC run the following command. Enter the server origin shown in Profile, then the private scraper key.

```powershell
py sync_from_scraper.py --watch
```

The default cache folder is `%USERPROFILE%\OneDrive\Desktop\IlearnU_Web_Scraper`. Use `--dir "path to scraper folder"` to override it. Omit `--watch` to sync once. The connector checks the local file every minute while running and uploads only changes. It does not run the scraper. Restart it after a reboot. For unattended use, set `ILEARN_APP_ORIGIN` and `ILEARN_UPLOAD_KEY` in the ignored local app `.env`. Leave the scraper's credentials in its own folder.

**Classmates**

Sign in, open **Profile → Account & preferences → iLearnU**, enter the block code and tap **Join block**. The first successful import unlocks Home updates, subject updates, search and the deadline calendar. Use **Sync now** or wait for the two-minute refresh while the app is open. The latest feed remains available offline. No class-wide push is sent by an import.

**Control access**

- Each account can join one feed at a time. Members can leave. The owner can change the join code for future joins, replace the scraper key or delete the block for everyone. Changes reach other devices at their next successful sync. Prior downloads cannot be recalled.
- The server keeps one snapshot per block, with personal completion states per student. Each valid upload replaces the previous snapshot. Empty or malformed files leave the previous feed intact. The limit is 500 posts and 1 MiB per upload. Use Delete block to revoke access completely.
- Run `py block_smoke.py` with Playwright Chromium installed to test the full connection locally with temporary users and sample posts.

## Deploy to Railway
1. Push this repository to GitHub.
2. In Railway, click **New Project -> Deploy from GitHub repo** and select this repo.
3. Under the service's **Settings -> Networking**, click **Generate Domain**.
4. Attach a **Volume** mounted at `/data` (keeps `block.db`, `modules_store/`, and `vapid_keys.json` persistent across deploys and sleeps).
5. Add **Variables** on the service:
   - `DATA_DIR=/data`
   - `BLOCK_INVITE_CODE` for new registrations. Share it privately with classmates.
   - `SECRET_KEY` set to a fresh, long random value. Never reuse the previously tracked key.
   - `PUBLIC_URL` set to your new HTTPS origin.
   - `VAPID_SUBJECT=mailto:your-email@example.com` *(optional)*
6. Select the `feature/optional-ilearnu` branch for this separate service. Follow the connection steps above if you want a shared iLearnU feed.

## Upgrade notes
- Back up the SQLite volume before deploying. Startup adds account roles, recovery fields, attempt ownership, question types and module terms. Existing accounts start as students. Promote the verified officer separately in each database.
- The old session key is retired. Users may need to sign in again. Removing a tracked file does not remove it from Git history.
- Older name-only scores remain in Recent Runs as legacy scores. Only account-linked scores count toward the leaderboard. If the device has a legacy queue, Profile offers recovery after confirmation of ownership.
- Startup adds the state column to task_completions. Existing check marks become Done. A previous check mark cannot establish an official submission.
- Drafts, queues, module copies, saved decks and review history are separated by account in the app. Older shared file and deck caches are left untouched and ignored. Eligible modules download again on the next online sync. Save your study decks again before going offline.
- Browser storage can be cleared or evicted. Anyone with access to a browser profile may be able to inspect its stored data. Use separate device profiles on shared computers.
- Ranked quizzes and online rooms require the server. Local hotspot battles only need a shared network. The app shell, cached study material, lecture scanner and private draft practice work offline after setup.
- A service worker update refreshes the cached shell. Reopen already running tabs after deployment.

## Notes
- The app bundles Geist and Nunito Latin variable fonts from @fontsource-variable 5.3.1 under the SIL Open Font License. See static/geist-LICENSE.txt and static/nunito-LICENSE.txt. The visual effects honor the system reduced-motion setting.
- The offline reader bundles the legacy browser build of pdfjs-dist 6.5.438 and the fflate 0.8.4 browser module. See static/pdfjs-LICENSE.txt and static/fflate-LICENSE.txt. These modules are cached with the app shell and loaded only for the applicable files.
- `block.db`, `modules_store/`, `vapid_keys.json`, and `.env` are ignored by Git and should never be committed.
- Gunicorn runs with `1` worker and `4` threads (`Procfile` / `railway.json`) for safe SQLite concurrency.


### Class reminders and Google Meet

Students can select **Profile → Enable Push Alerts** for device notifications. The app also shows a class card while open. A reminder appears up to 15 minutes before each scheduled class. Online classes get another alert at the start, using Philippine time. The operating system controls the appearance of device notifications.

In **Profile → Administration → Class reminders**, an admin can pause reminders for the whole block, with an optional date to resume at midnight in the Philippines. Leave the date empty to pause until **Resume now**. Timetables, messages, announcements and task tracking remain available. Devices offline use the last settings they synced. Previously delivered alerts may remain in the notification tray.

Open **Google Meet links** in the same section to check which subjects have a meeting link. A single distinct Google Meet URL in a subject’s iLearnU announcements is used automatically. If there are multiple different links or no link, paste the teacher’s current URL and save. Clear an override and save to restore automatic detection. Only online classes offer a join action. When a link is missing, open the subject to check its announcements. Signing in is required to follow a device alert to Meet.

Admins can open **Test a class reminder** to preview the in-app card or send a push to their current browser or one selected account. Account tests require confirmation and reach all subscribed devices for that account. Choose a class and timing first. For a device test, enable push in Profile on that device. Tests use saved links and work while alerts are paused. They neither broadcast nor consume the scheduled reminder.

Android notification taps open a private 2BYTE handoff that requests the Google Meet app. If Chrome requires another user gesture, tap **Open Google Meet**. The meeting code or lookup link can also be copied. The handoff checks the same sign-in, pause and test-recipient rules as the normal join route and is never cached.
