#!/usr/bin/env python3
"""Validação adicional Linux/Python stdlib. O aplicativo continua Node stdlib."""
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

node = sys.argv[1] if len(sys.argv) > 1 else 'node'
fixture = Path(__file__).with_name('patch-terminal-fixture.mjs')
scenarios = ['sim', 'nao', 'empty', 'eof', 'interrupt', 'conflict', 'pageup']
for field, ending in [(field, ending) for field in ['patch', 'patch_bytes'] for ending in ['final-lf', 'no-final-lf']]:
  for scenario in scenarios:
    with tempfile.TemporaryDirectory(prefix='orus-027-pty-') as folder:
        root = Path(folder)
        (root / 'a.txt').write_text('old\n')
        (root / 'b.txt').write_text('other\n')
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 110, 0, 0))
        env = {**os.environ, 'TERM': 'xterm-256color'}
        env.pop('NO_COLOR', None)
        child = subprocess.Popen([node, str(fixture), folder, field, ending], stdin=slave, stdout=slave, stderr=slave, env=env, start_new_session=True)
        os.close(slave)
        data = bytearray()
        sent = False
        deadline = time.monotonic() + 15
        try:
            while time.monotonic() < deadline:
                ready, _, _ = select.select([master], [], [], .1)
                if ready:
                    try:
                        chunk = os.read(master, 65536)
                    except OSError as exc:
                        if exc.errno == errno.EIO:
                            break
                        raise
                    if not chunk:
                        break
                    data.extend(chunk)
                if not sent and b'APROVAR_PATCH' in data:
                    assert (root / 'a.txt').read_text() == 'old\n'
                    assert (root / 'b.txt').read_text() == 'other\n'
                    if scenario == 'conflict':
                        (root / 'b.txt').write_text('external\n')
                    if scenario == 'pageup':
                        os.write(master, b'\x1b[5~')
                        time.sleep(.05)
                        assert (root / 'a.txt').read_text() == 'old\n'
                        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 90, 0, 0))
                        os.kill(child.pid, signal.SIGWINCH)
                        os.write(master, b'\x1b[6~')
                    action = {'sim': b'sim\r', 'nao': b'nao\r', 'empty': b'\r', 'eof': b'\x04', 'interrupt': b'\x03', 'conflict': b'sim\r', 'pageup': b'sim\r'}[scenario]
                    os.write(master, action)
                    sent = True
                if child.poll() is not None and b'PATCH_RESULT=' in data:
                    break
            assert sent, f'{scenario}: no manual prompt'
            assert child.wait(timeout=2) == 0, bytes(data).decode(errors='replace')[-2000:]
            text = bytes(data).decode(errors='replace')
            assert '\x1b[38;5;220;48;5;16' in text, 'black/gold missing'
            assert '\x1b[?1049l' in text and '\x1b[?25h' in text, 'terminal cleanup missing'
            assert '-old' in text and '+new' in text, 'complete selected diff missing'
            marker = text.rsplit('PATCH_RESULT=', 1)[1].splitlines()[0]
            result = json.loads(marker)
            applied = scenario in ['sim', 'pageup']
            assert result['a'] == ('new\n' if applied else 'old\n'), result
            assert result['b'] == ('external\n' if scenario == 'conflict' else 'other\n'), result
            assert result['history'] == {'undo': int(applied), 'redo': 0}, result
            assert result['result'].get('applied', False) == applied, result
            print(f'PASS PTY real: {field}/{ending}/{scenario}; manual, diff, bytes, histórico e restauração confirmados', flush=True)
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
            os.close(master)
print('28/28 cenários PTY real passaram (7 por campo e terminação); sem API externa.', flush=True)
