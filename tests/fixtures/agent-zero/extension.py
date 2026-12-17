# My Virtual Office. Copyright (c) 2026 My Virtual Office. GNU AGPL-3.0 (see LICENSE).
"""Hermetic stdin driver for MVO's real extension with simulated A0 runtime."""
import asyncio
from concurrent.futures import Future
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS


class Base:
    def __init__(self, *args):
        self.app = self.thread_lock = None


class Log:
    def __init__(self):
        self.logs, self.guid = [], "guid"

    def log(self, **kwargs):
        item = NS(no=len(self.logs), **dict(dict(id="", agentno=0, content="", kvps={}), **kwargs))
        self.logs.append(item)
        return item

    def set_progress(self, *args, **kwargs):
        pass


class Context:
    store = {}

    def __init__(self, config, type):
        self.agent0 = NS(config=config, context=self)
        self.type, self.id = type, f"ctx{len(self.store)}"
        self.name, self.paused = self.id, False
        self.last_message = datetime.now(timezone.utc)
        self.log, self.task, self.data = Log(), NS(_future=None), {}
        self.store[self.id] = self

    @classmethod
    def all(cls):
        return list(cls.store.values())

    @classmethod
    def get(cls, key):
        return cls.store.get(key)

    use = get

    def get_data(self, key):
        return self.data.get(key)

    def set_data(self, key, value):
        self.data[key] = value

    def is_running(self):
        return self.task._future and not self.task._future.done()

    def communicate(self, msg):
        assert not self.is_running()
        if msg.attachments:
            assert Path(msg.attachments[0]).parent == Path("virtual/storage/uploads")
            assert (Path(folder) / Path(msg.attachments[0]).name).read_bytes() == b"PK\x03\x04"
        self.task._future = Future()
        self.task.args = (self, msg)
        self.log.log(type="response", agentno=1, content="private agent")
        self.log.log(type="tool", content="private arguments")
        self.log.log(type="response", content="Part")
        self.hold = msg.message == "hold"
        self.polls = 0
        return self.task


class Model(Base):
    async def process(self, data, request):
        ctx = Context.get(data["context_id"])
        ctx.set_data("chat_model_override", None if data["action"] == "clear" else {"preset_name": data["preset_name"]})
        return {"ok": True}


class Profile(Base):
    async def process(self, data, request):
        Context.get(data["context_id"]).agent0.config.profile = data["agent_profile"]
        return {"ok": True}


def preset(agent):
    return (agent.context.get_data("chat_model_override") or {}).get("preset_name", "Default")


def config(override_settings):
    return NS(profile=override_settings.get("agent_profile", "default"))


def install(folder):
    skills = []
    skill_api = NS(list_skill_catalog=lambda **kw: [
        dict(name="skill", path="/a0/private/hidden-path"), dict(name="private", hidden=True, path="secret")],
        get_active_skills=lambda a:skills, get_scope_active_skills=lambda a:[],
        activate_chat_skill=lambda a,entry:skills.append(entry), deactivate_chat_skill=lambda a,entry:skills.remove(entry))
    sys.modules["helpers.persist_chat"] = NS(save_tmp_chat=lambda ctx:None)
    sys.modules["helpers"] = NS(skills=skill_api,
        files=NS(USER_DIR="storage", get_abs_path=lambda *p: folder,
                 get_abs_path_dockerized=lambda *p: str(Path("virtual").joinpath(*p))),
        subagents=NS(get_available_agents_dict=lambda p: {"default": {}, "developer": {}}),
        projects=NS(CONTEXT_DATA_KEY_PROJECT="project", get_active_projects_list=lambda: [{"name": "studio", "description": "private description"}],
                    deactivate_project=lambda key:Context.get(key).set_data("project", None),
                    activate_project=lambda key, name: Context.get(key).set_data("project", name)))
    sys.modules["helpers.settings"] = NS(get_settings=lambda: {"mcp_server_token":"test"})
    sys.modules["helpers.defer"] = NS(DeferredTask=NS(is_alive=Context.is_running, start_task=Context.communicate))
    sys.modules["helpers.api"] = NS(ApiHandler=Base, Response=lambda msg, **opts: NS(status=opts["status"]))
    sys.modules["initialize"] = NS(initialize_agent=config)
    sys.modules["agent"] = NS(AgentContext=Context, AgentContextType=NS(USER="user"), UserMessage=NS)
    sys.modules["plugins._model_config.helpers"] = NS(model_config=NS(
        is_chat_override_allowed=lambda agent: True, get_configured_preset_name=lambda **_: "Default",
        get_effective_preset_name=preset, get_presets=lambda: [
            {"name": "Default"}, {"name": "Reasoning pro", "chat":{"name":"test-model","api_key":"private model"}}]))
    sys.modules["plugins._model_config.api.model_override"] = NS(ModelOverride=Model)
    sys.modules["api.agent_profile_set"] = NS(SetAgentProfile=Profile)
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "integrations/agent-zero"))
    import mvo
    assert mvo.Mvo.requires_api_key() and not mvo.Mvo.requires_auth()
    return mvo.Mvo()


async def run():
    handler = install(folder)
    req = NS(headers={"X-API-KEY": "test"})
    assert (await handler.process({}, NS(headers={}))).status == 401
    assert (await handler.process({}, NS(headers={"X-API-KEY":"wrong"}))).status == 401
    probe = dict(protocol="mvo.agent-zero.v1", op="probe")
    files = sys.modules["helpers"].files
    resolver = files.get_abs_path_dockerized
    del files.get_abs_path_dockerized
    assert (await handler.process(probe, req)).status == 501 and not Context.store
    files.get_abs_path_dockerized = resolver
    assert (await handler.process(probe, req))["version"] == 1 and not Context.store
    Context(config({}), "task")
    for line in sys.stdin:
        data = json.loads(line)
        ctx = Context.get(data.get("context_id"))
        op = data.get("op")
        if op == "log":
            print(json.dumps([200, {"context_id": ctx.id, "log": {
                "items": [vars(i) for i in ctx.log.logs], "progress_active": bool(ctx.is_running()),
                "total_items": len(ctx.log.logs), "start_position": 0}}]))
            continue
        if op == "poll" and ctx and ctx.is_running() and not ctx.hold:
            ctx.polls += 1
            if ctx.polls == 2:
                ctx.log.logs[-1].content = "Rewritten"
            if ctx.polls == 3:
                ctx.task._future.set_result("Rewritten reply")
                ctx.log.logs[-1].content = "Rewritten reply"
        result = await handler.process(data, req)
        if op == "start" and isinstance(result, dict):
            ctx = Context.get(result["context_id"])
            bad = {"protocol": data["protocol"], "op": "stop", "context_id": ctx.id, "ticket": "wrong"}
            assert (await handler.process(bad, req)).status == 409 and ctx.is_running()
        if isinstance(result, dict):
            print(json.dumps([200, result]))
        else:
            print(json.dumps([result.status, {}]))


with TemporaryDirectory() as folder:
    asyncio.run(run())
