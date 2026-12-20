# SD - 2B Block Hub

Offline-first Progressive Web App (PWA) for SD - 2B class updates, weekly schedule, shared lecture modules, and student-created quizzes.

## Features
- **Updates:** Tasks and announcements synced from `IlearnU_Web_Scraper`, with `All / Tasks / Announcements` filtering and clickable source links.
- **Schedule:** Grouped weekday schedule with today's classes highlighted and course names enriched automatically.
- **Modules:** Upload and download shared class files (up to 25 MB), cached automatically for offline access.
- **Quizzes:** Bot-seeded and classmate-created quizzes, offline attempt queue with auto-sync, live progress bar, animated results, and answer review.
- **Name Gate:** Requires students to enter their real name before accessing the hub.
- **Responsive & Formal UI:** Desktop sidebar layout, tablet grids, and mobile bottom navigation with subtle animations and reduced-motion support.
- **Web Push Alerts:** VAPID push notifications for new updates and uploaded modules (requires HTTPS or `localhost`).

## Run Locally
```powershell
py -m pip install -r requirements.txt
py app.py
```
Open `http://127.0.0.1:5000`.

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
   - `INGEST_TOKEN=<your-random-secret>` *(recommended so only your scraper can post to `/api/ingest`)*
   - `VAPID_SUBJECT=mailto:your-email@example.com` *(optional)*
6. Push scraped updates from your laptop to the live URL:
   ```powershell
   $env:APP_INGEST_URL = "https://<your-app>.up.railway.app/api/ingest"
   $env:INGEST_TOKEN   = "<same-token-from-railway>"
   py sync_from_scraper.py
   ```

## Notes
- `block.db`, `modules_store/`, `vapid_keys.json`, and `.env` are ignored by Git and should never be committed.
- Gunicorn runs with `1` worker and `4` threads (`Procfile` / `railway.json`) for safe SQLite concurrency.
