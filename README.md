# 2BYTE with optional iLearnU blocks

Offline-first Progressive Web App (PWA) for block-specific subjects, timetables, class updates, notes and quizzes.

## Features
- **Class updates** appear only after joining a block with a successful import from `IlearnU_Web_Scraper`, with `All / Tasks / Announcements` filtering and clickable source links.
- **Schedule** opens the weekly timetable. Connected blocks also have a deadline calendar.
- **Notes** groups files by subject and sorts them by term. The app saves files automatically unless you remove the offline copy on this device.
- **Practice** includes bot-seeded and classmate-created quizzes, offline attempt queue with auto-sync, live progress bar, animated results, and answer review.
- **Accounts** use a block invite for registration and join that block automatically. Leaderboards and rooms identify students by username.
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

Sign in and sync online on the device you will use for offline study. Subjects and weekly class times start empty. Each block chooses its own courses, including PE and general education subjects.

- **Home** shows the current or next class, later classes, the next three open deadlines and a shortcut to overdue or undated work. Search covers saved course names, posts, file titles and quizzes. Use Ctrl+K or / to focus search, then the arrow keys and Enter to open a result. Your avatar opens Profile. Open Inbox for admin notices and direct messages.
- **Daily challenge** rotates through available quiz bank entries each day in Philippine time. Offline, it selects from your saved decks for private practice.
- **Schedule** uses Philippine time even when the device is in another time zone. Month, Week and Day show only task deadlines. Diamonds mark open deadlines. Timetable opens first and offers weekday shortcuts on phones. Choose Deadlines for the calendar. Export week saves open deadlines from Monday through Sunday with a one-hour reminder. A date without a time is treated as the end of that day. Check the original post for exceptions and deadlines written only in the body.
- Hold a task or deadline for half a second to mark it done. Hold again to reopen it. Keyboard users can focus the Task or Done badge and press Enter. Changes sync to your account, including after offline use. Marking a task done does not submit it to iLearnU.
- **Notes → New note** defaults to **Public · My block** when your block has subjects. Choose the subject and tap **Share note** to publish the text with your username. Offline shares wait for sync. Choose **Private** for a device-only note. Drafts stay local until you share them. Existing private notes and QR imports stay private.
- **Notes** marks offline copies as **Saved**. Use the subject and term filters to find a file. Removing a copy leaves that file online only for your account on this device. **Save all** also saves files you previously removed. An updated file needs to be saved again before it is ready offline.
- Open a note by selecting its title in **Notes**, subject details or search results. Text, images and PDFs open in the reader. Use the magnifier for small text on PDFs or images. Word (.docx) and PowerPoint (.pptx) previews show extracted text. Saved files work offline after the first online sync and app update. Home can reopen your last note and restore your PDF page or text position on this device for the same account and file revision.
- **Practice** has separate solo practice, live battle and rankings views. Solo practice, Live battle and Rankings use the same searchable picker with independent selections. Select **All quizzes (XP)** to return to overall standings. To save decks, open a subject and choose Study offline. Keep the tab open until the saved count finishes. Opening Cards online also saves a single deck. Save decks again after a quiz changes.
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
Only on a new, empty database, create the initial block locally. Keep its generated invite private until you have registered and promoted your own verified account.

```powershell
py -m pip install -r requirements.txt
py -m flask --app app bootstrap-block "First block"
py app.py
```
Open `http://127.0.0.1:5000`.

Flask loads the project environment automatically. Block invites are generated in the app and stored in the database. No Railway invite variable is needed.

### Administration

Run the server once for all blocks. Verify your account, then use the same Python environment and persistent `DATA_DIR` as the server. Replace `verified_username` with your username.

```powershell
py -m flask --app app set-role verified_username super_admin
```

On the existing Railway service use `/app/.venv/bin/python` instead of `py` in the service shell. Sign in again after changing a hub role. Use `student` to revoke the role. Existing database accounts with the legacy `admin` role retain full **Super admin** access. Review these accounts before opening registration. The first signup has no special rights.

| Role | Permissions |
| --- | --- |
| Super admin | Create and manage all blocks. The original SD-2B block is protected from deletion. Appoint and remove block admins. Manage accounts, hub settings, broadcasts and shared content. |
| Block admin | Manage their own block's subjects, timetable, student roster, join code, scraper connection and announcements. Only a super admin can change roles or moderate accounts hub-wide. |
| Student | Join one block, view its updates and leave. No management access. |

A super admin can issue a 15-minute password reset code for a student or block admin from Members. Verify the person first and give them the code privately. Successful recovery signs out existing sessions. Super admins are excluded from this recovery flow.

### Tests

```powershell
py -m unittest test_hub -v
# Optional browser checks
py -m pip install playwright
py -m playwright install chromium
py block_smoke.py
py browser_smoke.py
py nearby_smoke.py
```

The tests use temporary databases. Push delivery is mocked in the messaging test.

## Connect one iLearnU scraper per block

**Host once for all blocks**

Use one HTTPS hub and one persistent database. The [Android app](android/README.md) and Windows download both point to that service. The scraper runs on the operator’s PC.

1. Open **Profile → Super admin → Blocks**. Create a block. You can manage it without joining. Each block starts empty and immediately gets a 10-character invite. Copy this invite for classmates. You can rotate it in **Manage block**.
2. For a scraper, select **Set up iLearnU now**. Give the private setup instructions only to the intended operator. The setup code pairs one PC and expires after 24 hours.
3. After pairing, that PC displays a separate one-time private operator code. The operator enters it at registration or under **Profile → My block** within 24 hours. A student already in the block expands **Did you set up the scraper?**. This grants block admin access only in that block. A replacement operator takes over from the previous paired operator when they activate. A replacement setup issued by a block admin only reconnects the PC.
4. For a manual block, have the designated admin join with the class invite. In **Members**, verify their username and select **Make block admin**. A scraper can be added later.

**Manage subjects without iLearnU**

1. Block admins open **Subjects → Add subject** or **Profile → Block admin → Subjects**. A super admin can also open **Profile → Super admin → Blocks**, find the block and expand **Subjects** without joining it.
2. Enter a code and optional name. Select **Add subject**. Edit the title or remove the manual entry in the same list. Other members see changes at the next sync.
3. Optionally expand **Class times** and add each weekly meeting in Philippine time. For an online class, enter `Online` in Room. A subject can have multiple class times or none.
4. To connect a scraper later, choose **Manage block → New setup code**. Give the instructions privately to the operator. The code expires in 24 hours and works once. Generating another one disconnects the previous scraper and invalidates any unused code.

To remove a manual or imported subject, open **Profile → Super admin → Blocks → Subjects** for the correct block and choose **Remove subject**. This hides the subject, updates, timetable, Meet links and study materials at the next sync. It preserves study history and prevents subsequent scraper uploads from re-adding the subject. To undo, open **Removed subjects → Restore**. If the source class is gone, Restore adds a manual entry. Other blocks are unaffected.

The current scraper includes selected classes even when they have no posts. Redownload the ZIP to update older scrapers. Matching course codes merge into one subject. A manual name takes priority and survives imports. Removing a manual entry leaves an imported subject visible. If the course is no longer present, its class times are removed and its study content stays stored but hidden until the code is added again.

**Run the scraper on one Windows PC per block**

1. Install Python 3.11 or later and Microsoft Edge. Download `/downloads/2BYTE-scraper.zip` from the trusted hub using the link in the setup instructions. Extract it into a dedicated folder.
2. Open `Start.cmd`. It sets up a local Python environment on first run. Check the displayed server address, enter the private setup code, then sign in directly on iLearnU in Edge.
3. Select only classes you’re authorized to share. Class post text, dates, source links and detected Meet links are visible to the block. Leave the scraper running. It checks every 15 minutes. Closing the browser or pressing Ctrl+C stops it.
4. Reopen `Start.cmd` in the same folder after a restart. Sign in and select classes again. Windows protects the upload key for the current Windows user. The hub never receives the iLearnU password or browser session. The scraper requires no Discord bot, server, database or separate uploader.

**Join as a classmate**

Enter the 10-character block invite when registering. Existing accounts can use **Profile → Account → My block → Join block** with the same invite. Subjects and the timetable work without iLearnU. The first import enables Home and subject updates and the deadline calendar. Use **Sync now** or wait for the automatic refresh. The latest feed works offline. Classmates need only 2BYTE.

**Access and storage**

- A class invite grants student access only. Treat the private setup instructions as sensitive because pairing can issue an operator code. Removing a member rotates the classmate code. Demoting, banning or removing a block admin, or having them leave, revokes the block’s scraper pairing. A remaining admin can issue a replacement. Rejoining grants student access only.
- A pause hides the feed, blocks new joins and freezes block administration until the super admin resumes it. A disconnect stops uploads and leaves the last feed available. Changes appear on the next successful sync. Already downloaded material cannot be recalled.
- Subjects, class times, imported posts, Meet links, new student quizzes and shared lectures, rosters and block announcements belong to their block. The existing hub library and built-in quiz bank appear only for matching course codes. Rankings and global broadcasts remain hub-wide. Standard scraper imports are silent. The original SD-2B uploader requests web push for changed posts only for that block. **Send a block announcement** delivers an inbox message and requests push delivery only to that block.
- The hub keeps the latest snapshot per block and individual task status per student. An empty scan with selected classes preserves posts for those classes. Invalid uploads leave the last snapshot intact. The upload limit is 500 posts and 1 MiB.
- Upgrading the previous student-owned blocks preview preserves memberships and stored posts. Previous upload keys are retired. The super admin must assign block admins and issue fresh setup codes.

## Deploy to Railway
1. Push this repository to GitHub.
2. In Railway, click **New Project -> Deploy from GitHub repo** and select this repo.
3. Under the service's **Settings -> Networking**, click **Generate Domain**.
4. Attach a **Volume** mounted at `/data` (keeps `block.db`, `modules_store/`, and `vapid_keys.json` persistent across deploys and sleeps).
5. Add **Variables** on the service:
   - `DATA_DIR=/data`
   - `SECRET_KEY` set to a fresh, long random value. Never reuse the previously tracked key.
   - `PUBLIC_URL` set to your new HTTPS origin.
   - `VAPID_SUBJECT=mailto:your-email@example.com` *(optional)*
6. Track the main branch. On a new installation, bootstrap once and grant the first verified account super admin rights. Existing SD-2B deployments skip both steps.

## Upgrade notes
- The original SD-2B database upgrades in place. Only active super admins initially join SD-2B. Other accounts keep their progress and need the new block invite. Previously downloaded files cannot be recalled.
- Keep the existing INGEST_TOKEN on that service for its incremental /api/ingest uploader. This endpoint is locked to the original block. Other scrapers use individual credentials and /api/ilearn/ingest. The super admin can pause the original uploader without deleting its data.
- Back up the SQLite volume before deploying. Startup adds account roles, recovery fields, attempt ownership, question types and module terms. Accounts without roles start as students. Grant the verified operator super admin access in this service’s database.
- The old session key is retired. Users may need to sign in again. Removing a tracked file does not remove it from Git history.
- Only account-linked scores count toward the leaderboard. If the device has a legacy queue, Profile offers recovery after confirmation of ownership.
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

In **Profile → Super admin → Class reminders**, the super admin can pause reminders for the whole hub, with an optional date to resume at midnight in the Philippines. Leave the date empty to pause until **Resume now**. Timetables, messages, announcements and task tracking remain available. Devices offline use the last settings they synced. Previously delivered alerts may remain in the notification tray.

Join the relevant block and open **Google Meet links for my block** in the same section to check which subjects have a meeting link. A single distinct Google Meet URL in a subject’s iLearnU announcements is used automatically. If there are multiple different links or no link, paste the teacher’s current URL and save. Clear an override and save to restore automatic detection. Only online classes offer a join action. When a link is missing, open the subject to check its announcements. Signing in is required to follow a device alert to Meet.

Super admins with a timetable can open **Test a class reminder** to preview the in-app card or send a push to their current browser or one selected account in their block. Account tests require confirmation and reach all subscribed devices for that account. Choose a class and timing first. For a device test, enable push in Profile on that device. Tests use saved links and work while alerts are paused. They neither broadcast nor consume the scheduled reminder.

Android notification taps open a private 2BYTE handoff that requests the Google Meet app. If Chrome requires another user gesture, tap **Open Google Meet**. The meeting code or lookup link can also be copied. The handoff checks the same sign-in, pause and test-recipient rules as the normal join route and is never cached.
