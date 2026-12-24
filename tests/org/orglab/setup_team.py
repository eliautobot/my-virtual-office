#!/usr/bin/env python3
"""Hire the lab's team (orglab/team.py) and print what a script in another language needs, as JSON.
Reads ORG_URL, ORG_LAB_ROOT and ORG_LAB_MODEL like the suites."""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from orglab.lab import Lab  # noqa: E402
from orglab.office import Office  # noqa: E402
from orglab.team import Team  # noqa: E402

team = Team(Office(os.environ["ORG_URL"]), Lab(os.environ["ORG_LAB_ROOT"], os.environ["ORG_LAB_MODEL"])).hire_all()
print(json.dumps({worker.script: {"key": worker.key, "name": worker.name, "branch": worker.branch, "agentKey": worker.agent_key,
                                  "tools": {name: sorted(schema.get("properties") or {}) for name, schema in worker.door.schemas().items()}}
                  for worker in team.all}))
