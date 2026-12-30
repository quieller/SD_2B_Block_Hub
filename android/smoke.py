"""Exercise the local debug APK in a fresh Android emulator, without live accounts."""
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree

from werkzeug.serving import make_server

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
APP = 'app.twobyte.hub.local'
PORT = 'tcp:5078'
deck_requested = threading.Event()
release_deck = threading.Event()


def adb(*args):
    return subprocess.check_output(['adb', '-s', os.environ['ANDROID_SERIAL'], *args],
                                   timeout=45).decode('utf-8', 'replace')


def screen():
    result = adb('shell', 'uiautomator', 'dump', '/data/local/tmp/2byte-ui.xml')
    if 'dumped' not in result.lower():
        return {}
    xml = adb('exec-out', 'cat', '/data/local/tmp/2byte-ui.xml')
    visible = {}
    for node in ElementTree.fromstring(xml).iter('node'):
        label = node.get('content-desc') or node.get('text')
        if label and node.get('password') != 'true':
            # A scrolled-off heading can share a name with a visible weekday shortcut.
            bounds = node.get('bounds')
            left, top, right, bottom = map(int, re.findall(r'\d+', bounds))
            if left < right and top < bottom:
                visible[label] = bounds
    return visible


def find(label):
    visible = {}
    for _ in range(5):
        try:
            visible = screen()
        except subprocess.CalledProcessError as error:
            # Android may restart the accessibility service during a cold launch.
            if error.returncode != 137:
                raise
            time.sleep(1)
            continue
        for text, bounds in sorted(visible.items(), key=lambda entry: entry[0] != label):
            if label in text:
                left, top, right, bottom = map(int, re.findall(r'\d+', bounds))
                return str((left + right) // 2), str((top + bottom) // 2)
    raise AssertionError(f'Missing {label}. Visible labels: {list(visible)}')


def tap(label):
    adb('shell', 'input', 'tap', *find(label))
    time.sleep(0.65)


def launch():
    adb('shell', 'am', 'start', '-W', '-n', APP + '/app.twobyte.hub.MainActivity')
    time.sleep(2)


def verify():
    apk = HERE / 'app/build/outputs/apk/debug/app-debug.apk'
    assert 'Success' in adb('install', '-t', str(apk))
    assert 'package:' in adb('shell', 'pm', 'path', APP)
    adb('reverse', PORT, PORT)
    if "--alerts" in sys.argv:
        adb("shell","pm","grant",APP,"android.permission.POST_NOTIFICATIONS")
    launch()
    tap('Username')
    adb('shell', 'input text alexstudy; input keyevent 61; sleep 1; input text practice123; input keyevent 4')
    tap('Log in')
    find('Start challenge')
    if "--alerts" in sys.argv:
        tap("Profile")
        tap("Enable class reminders")
        find("Disable class reminders")
        adb("shell","input","keyevent","HOME")
        time.sleep(3)
        adb("shell","am","kill",APP)
        with app.get_db() as db:
            db.execute("UPDATE users SET role='admin' WHERE username='alexstudy'")
        with app.app.test_client() as sender, patch.object(app,"send_push_to_all_detailed",
                return_value=dict(sent=0,total=0,errors=[])), patch.object(app,"wake_android",return_value={}):
            sender.post("/api/auth/login",json=dict(username="alexstudy", password="practice123"))
            result=sender.post("/api/admin/messages",json=dict(title="Meet demo",body="Join https://meet.google.com/abc-defg-hij"))
            assert result.status_code==200, result.status_code
        tag="message-"+result.json["message"]["id"]
        for _ in range(45):
            if tag in adb("shell","dumpsys","notification","--noredact"):
                print("Closed-app broadcast posted by Android")
                return
            time.sleep(3)
        raise AssertionError("Background broadcast missing")
    tap('Subjects')
    find('Database Management System')
    tap('Profile')
    tap('Account & preferences')
    find('Account')
    adb('shell', 'input', 'keyevent', 'BACK')
    find('Database Management System')
    tap('Schedule')
    find('Timetable')
    tap('Deadlines')
    find('Month')
    tap('Practice')
    find('Live battle')
    tap('Schedule')
    find('Month')
    tap('Timetable')
    find('Monday')
    print('Nested back navigation and schedule state passed')
    tap('Home')
    tap('Start challenge')
    assert deck_requested.wait(5), 'No flashcard request'
    tap('Exit')
    tap('Keep going')
    adb('shell', 'input', 'keyevent', 'BACK')
    tap('Leave quiz')
    tap('Schedule')
    # Returning to the selected class keeps the mode switch above the viewport.
    find('Jump to class day')
    release_deck.set()
    time.sleep(1)
    find('Jump to class day')
    tap('Schedule')
    find('Timetable')
    print('Leaving during a delayed quiz download kept the new tab open')
    tap('Practice')
    tap('Flashcards')
    find('Flashcard 1/')
    adb('shell', 'input', 'keyevent', 'BACK')
    find('Live battle')
    print('Login, schedule, subject, quiz and flashcard launch passed')
    adb('shell', 'am', 'force-stop', APP)
    adb('reverse', '--remove', PORT)
    launch()
    tap('Start challenge')
    find('Private practice')
    print('Cold launch and private practice with no API connection passed')


if __name__ == '__main__':
    if not os.getenv('ANDROID_SERIAL','').startswith('emulator-'):
        sys.exit('Set ANDROID_SERIAL to a disposable local emulator.')
    if 'package:'+APP in adb('shell','pm','list','packages',APP).splitlines():
        sys.exit('Use a fresh emulator. This test leaves the debug app installed.')
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, SECRET_KEY='only-for-local-testing')
        with patch('threading.Thread.start'):
            import app
        from sample_classes import invite
        with app.get_db() as db:
            invite(db,with_classes=True)
        app.app.config['SESSION_COOKIE_SECURE'] = False

        @app.app.before_request
        def delay_first_deck():
            if app.request.path.endswith('/flashcards') and not deck_requested.is_set():
                deck_requested.set()
                release_deck.wait(15)

        with app.app.test_client() as client:
            result = client.post('/api/auth/register', json=dict(username='alexstudy', display_name='Alex Study',
                                 password='practice123',invite_code='test-invite'))
            assert result.status_code == 201
        server = make_server('127.0.0.1',5078,app.app,threaded=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            verify()
        finally:
            if PORT in adb('reverse','--list'):
                adb('reverse','--remove',PORT)
            server.shutdown()
            server.server_close()
