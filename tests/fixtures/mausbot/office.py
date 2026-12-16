"""Disposable loopback office with real provider adapters. Only used by the MausBot integration lab."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from pl_host_lab import _Office
import provider_layer_ids

_Office.setUpClass()
try:
    provider_layer_ids.attach(_Office.layer, on_change=_Office.server._pl_roster_changed)
    print(f"PORT={_Office.port}", flush=True)
    for command in sys.stdin:
        if command.strip() == "restart":
            _Office.layer.stop()
            _Office.layer = type(_Office.layer)(_Office.layer.data_dir, env=_Office.layer.env, log=lambda *_: None)
            _Office.server.PROVIDER_LAYER = _Office.layer
            provider_layer_ids.attach(_Office.layer, on_change=_Office.server._pl_roster_changed)
            assert _Office.layer.start(), _Office.layer.message
            assert _Office.layer.wait_ready(30)
            print("RESTARTED", flush=True)
        else:
            break
finally:
    provider_layer_ids.attach(None)
    _Office.tearDownClass()
