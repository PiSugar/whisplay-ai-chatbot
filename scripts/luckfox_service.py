"""Control the chatbot through the stock Buildroot Whisplay daemon."""
import json
import socket
import sys
import time

APP = "whisplay-ai-chatbot"


def request(command, **payload):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(5)
        client.connect("/tmp/whisplay-daemon.sock")
        client.sendall((json.dumps(dict(version=1, cmd=command, payload=payload)) + "\n").encode())
        with client.makefile() as stream:
            reply = json.loads(stream.readline())
    if not reply.get("ok"):
        raise RuntimeError(reply.get("error", command))
    return reply.get("payload", {})


def status():
    for app in request("app.list")["apps"]:
        if app["app_id"] == APP:
            return app
    raise RuntimeError("AI Chatbot is not registered with whisplay-daemon")


def stop():
    for attempt in range(60):
        if not status()["running"]:
            return
        if attempt % 5 == 0:
            request("app.exit.request", app_id=APP)
        time.sleep(1)
    raise RuntimeError("Timed out waiting for AI Chatbot to exit")


def control(action):
    if action in ("stop", "restart"):
        stop()
    if action in ("start", "restart"):
        request("app.launch", app_id=APP)
    elif action == "enable":
        request("app.autostart.set", app_id=APP)
    elif action == "disable" and status()["autostart"]:
        request("app.autostart.set", app_id="")
    elif action == "status":
        app = status()
        print(" ".join(f"{k}={app[k]}" for k in ("running", "foreground", "autostart")))


if __name__ == "__main__":
    try:
        control(sys.argv[1])
    except (OSError, RuntimeError, ValueError) as error:
        sys.exit(str(error))
