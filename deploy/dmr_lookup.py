"""Local-only RadioID lookup for /checkin/. No request or ID logs."""
import json
import os
import re
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

CACHE = Path('/var/cache/ham-dmr')
URL = 'https://radioid.net/static/dmrid.dat'
ID = re.compile(r'[0-9]{5,8}')
CALL = re.compile(r'(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{3,12}')
directory = {}
checked = 0


def parse(data):
    if not data.endswith(b'\n') or len(data) > 16 * 1024 * 1024:
        raise ValueError('Incomplete download')
    result = {}
    rows = data.decode().splitlines()
    for row in rows:
        fields = row.split(';')
        if len(fields) < 2:
            continue
        number, call = fields[0].strip(), fields[1].strip().upper()
        if ID.fullmatch(number) and CALL.fullmatch(call):
            if number in result:
                raise ValueError('Duplicate ID')
            result[number] = call
    if (len(result) < max(250000, len(directory)*0.95, len(rows)*0.99)
            or sum(n.startswith('460') for n in result) < 5000
            or sum(n.startswith('454') for n in result) < 200):
        raise ValueError('Incomplete coverage')
    return result


def refresh():
    global directory, checked
    file = CACHE / 'dmrid.dat'
    if file.exists():
        try:
            directory = parse(file.read_bytes())
            checked = file.stat().st_mtime
        except (ValueError, OSError):
            pass
    while True:
        try:
            if time.time() - checked >= 86400:
                tmp = CACHE / 'download.tmp'
                subprocess.run(['curl', '-fsS', '--max-time', '90', '--max-filesize', '16777216',
                                '-A', 'HAM-Net-Checkin (https://github.com/54dashayu/ham-net-checkin)',
                                '-o', str(tmp), URL], check=True)
                updated = parse(tmp.read_bytes())
                os.replace(tmp, file)
                directory = updated
                checked = time.time()
                print('RadioID updated', len(directory), flush=True)
        except (OSError, ValueError, subprocess.CalledProcessError):
            print('RadioID refresh failed, using previous snapshot', flush=True)
        time.sleep(3600 if directory else 300)


class Lookup(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != '/checkin/api/dmr-lookup':
            return self.send_error(404)
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 512:
                raise ValueError()
            ids = json.loads(self.rfile.read(length))
            if not isinstance(ids, list) or len(ids) > 32 or not all(
                    isinstance(n, str) and ID.fullmatch(n) for n in ids):
                raise ValueError()
        except (ValueError, TypeError):
            return self.send_error(400)
        snapshot = directory
        if not snapshot:
            return self.send_error(503)
        body = json.dumps({'matches': {n: snapshot[n] for n in ids if n in snapshot},
                           'stale': time.time() - checked > 90000}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    threading.Thread(target=refresh, daemon=True).start()
    HTTPServer(('127.0.0.1', 18789), Lookup).serve_forever()
