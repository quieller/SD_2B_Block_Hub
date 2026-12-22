# SD - 2B Block Hub

Offline-first Progressive Web App (PWA) for SD - 2B class updates, weekly schedule, shared lecture modules, and student-created quizzes.

## Features
- **Updates:** Tasks and announcements synced from `IlearnU_Web_Scraper`, with `All / Tasks / Announcements` filtering and clickable source links.
- **Schedule:** Grouped weekday schedule with today's classes highlighted and course names enriched automatically.
- **Modules** group existing files by subject and term. The app saves files automatically unless you remove the offline copy on this device.
- **Quizzes:** Bot-seeded and classmate-created quizzes, offline attempt queue with auto-sync, live progress bar, animated results, and answer review.
- **Accounts** require a block invite for registration. Leaderboards and rooms identify students by username.
- **Quiz Creator** saves a single private draft per account on this device. Select Published and Save Quiz to queue it for sync. Identification ignores case and repeated whitespace. Paste one line per question using `Prompt | Answer` or `Prompt | Correct | Alternative | Alternative`.
- **Daily streaks** count study days in Philippine time and bridge one missed day per streak.
- **Responsive & Formal UI:** Desktop sidebar layout, tablet grids, and mobile bottom navigation with subtle animations and reduced-motion support.
- **Web Push Alerts:** VAPID push notifications for new updates and uploaded modules (requires HTTPS or `localhost`).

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
```

Both tests use temporary databases. Push delivery is mocked in the messaging test.

### Sync From Scraper
While the app is running:
```powershell
py sync_from_scraper.py
```

## Deploy to Railway
1. Push this repository to GitHub.
2. In Railway, click **New Project -> Deploy from GitHub repo** and select this repo.
3. Under the service's **Settings -> Networking**, click **Generate Domain**.
4. Attach a **Volume** mounted at `/data` (keeps `block.db`, `modules_store/`, and `vapid_keys.json` persistent across deploys and sleeps).
5. Add **Variables** on the service:
   - `DATA_DIR=/data`
   - `BLOCK_INVITE_CODE` for new registrations. Share it privately with classmates.
   - `SECRET_KEY` set to a fresh, long random value. Never reuse the previously tracked key.
   - `INGEST_TOKEN` set to the same random secret as the scraper. Ingest is disabled without it.
   - `PUBLIC_URL` if the public domain changes. The default is `https://sd2bblockhub-production.up.railway.app`.
   - `VAPID_SUBJECT=mailto:your-email@example.com` *(optional)*
6. Copy `.env.example` to `.env`, set `APP_INGEST_URL` and `INGEST_TOKEN` once, then push scraped updates from your laptop with:
   ```powershell
   py sync_from_scraper.py
   ```

## Upgrade notes
- Back up the SQLite volume before deploying. Startup adds account roles, recovery fields, attempt ownership, question types and module terms. Existing accounts start as students. Promote the verified officer separately in each database.
- The old session key is retired. Users may need to sign in again. Removing a tracked file does not remove it from Git history.
- Older name-only scores remain in Recent Runs as legacy scores. Only account-linked scores count toward the leaderboard. If the device has a legacy queue, Profile offers recovery after confirmation of ownership.
- Each account has a private local draft and queue. Downloaded module files are shared by the browser profile. Use separate device profiles for private offline storage.
- Checking solo answers and joining matches require a connection. The app shell, cached study material and draft editor work offline.
- A service worker update refreshes the cached shell. Reopen already running tabs after deployment.

## Notes
- `block.db`, `modules_store/`, `vapid_keys.json`, and `.env` are ignored by Git and should never be committed.
- Gunicorn runs with `1` worker and `4` threads (`Procfile` / `railway.json`) for safe SQLite concurrency.
