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


def adb(*args):
    return subprocess.check_output(['adb', '-s', os.environ['ANDROID_SERIAL'], *args],
                                   timeout=45).decode('utf-8', 'replace')


def screen():
    adb('shell', 'uiautomator', 'dump', '/data/local/tmp/2byte-ui.xml')
    xml = adb('exec-out', 'cat', '/data/local/tmp/2byte-ui.xml')
    return {n.get('text'): n.get('bounds') for n in ElementTree.fromstring(xml).iter('node') if n.get('text')}


def find(label):
    for _ in range(4):
        visible = screen()
        for text, bounds in sorted(visible.items(), key=lambda entry: entry[0] != label):
            if text.startswith(label):
                left, top, right, bottom = map(int, re.findall(r'\d+', bounds))
                return str((left + right) // 2), str((top + bottom) // 2)
    raise AssertionError(f'Missing {label}. Visible labels: {list(visible)}')


def tap(label):
    adb('shell', 'input', 'tap', *find(label))
    time.sleep(0.65)


def launch():
    adb('shell', 'am', 'start', '-W', '-n', APP + '/app.twobyte.hub.MainActivity')
    time.sleep(1)


def verify():
    apk = HERE / 'app/build/outputs/apk/debug/app-debug.apk'
    assert 'Success' in adb('install', '-t', str(apk))
    assert 'package:' in adb('shell', 'pm', 'path', APP)
    adb('reverse', PORT, PORT)
    launch()
    tap('Username')
    adb('shell', 'input text alexstudy; input keyevent 61; sleep 1; input text practice123; input keyevent 4')
    tap('Sign in')
    find('My subjects')
    tap('Databases')
    find('Database Management System')
    tap('Schedule')
    find('Timetable')
    tap('Practice')
    find('Live battle')
    tap('Home')
    tap('Start challenge')
    find('Solo practice')
    print('Login, schedule, subject and native quiz launch passed')
    adb('shell', 'am', 'force-stop', APP)
    adb('reverse', '--remove', PORT)
    launch()
    find('Offline')
    tap('Start challenge')
    find('Offline practice')
    print('Cold launch and private practice with no API connection passed')


if __name__ == '__main__':
    if not os.getenv('ANDROID_SERIAL','').startswith('emulator-'):
        sys.exit('Set ANDROID_SERIAL to a disposable local emulator.')
    if 'package:'+APP in adb('shell','pm','list','packages',APP).splitlines():
        sys.exit('Use a fresh emulator. This test leaves the debug app installed.')
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, BLOCK_INVITE_CODE='local-test', SECRET_KEY='only-for-local-testing')
        with patch('threading.Thread.start'):
            import app
        app.app.config['SESSION_COOKIE_SECURE'] = False
        with app.app.test_client() as client:
            result = client.post('/api/auth/register', json=dict(username='alexstudy', display_name='Alex Study',
                                 password='practice123',invite_code='local-test'))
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
