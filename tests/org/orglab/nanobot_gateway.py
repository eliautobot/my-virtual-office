"""A real nanobot gateway (nanobot-ai 0.5.1) for the lab: its own empty home, its model the lab's scripted one (model.py).
<venv python> -I nanobot_gateway.py <port> <model port> <secret file>; HOME must be the scratch folder made for it."""
import os
import sys
from pathlib import Path

port, model, secret = int(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3]).read_text(encoding="ascii").strip()
home = Path.home().resolve()
if not str(home).startswith("/tmp/") or home.name != "nanobot-home":
    raise SystemExit("nanobot_gateway.py runs in the lab only")
os.umask(0o077)

from nanobot.cli.gateway_runtime import _run_gateway  # noqa: E402
from nanobot.config.loader import get_config_path, save_config  # noqa: E402
from nanobot.config.schema import Config  # noqa: E402

assert get_config_path().is_relative_to(home)
config = Config.model_validate({
    "agents": {"defaults": {"provider": "custom", "model": "worker-nano", "workspace": str(home / "workspace")}},
    "providers": {"custom": {"apiKey": "lab-key-not-secret", "apiBase": f"http://127.0.0.1:{model}/v1"}},
    "channels": {"streaming": True, "websocket": {"enabled": True, "host": "127.0.0.1", "port": port, "allowFrom": ["*"], "streaming": True,
                                                  "tokenIssueSecret": secret, "websocketRequiresToken": True}},
    "gateway": {"host": "127.0.0.1", "heartbeat": {"enabled": False}},
    "tools": {"restrictToWorkspace": True},
})
save_config(config)
_run_gateway(config, port=port, webui_port=port, webui_static_dist=False, health_server_enabled=False)
