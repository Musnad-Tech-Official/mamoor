"""Runner-only template serving; never use against a non-MATI Docker stack."""
import http.client
import http.server
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time
from urllib.parse import urlencode, urlsplit

NAME = "supabase_auth_mati"
NETWORK = "supabase_network_mati"
PORT = 18765
FILES = {"INVITE": "invite.html", "RECOVERY": "recovery.html"}
SUBJECTS = {"INVITE": "Mamoor test invitation", "RECOVERY": "Mamoor test recovery"}


def check(condition):
    if not condition:
        raise RuntimeError("Local MATI assertion")


def emit(stage):
    print(stage, flush=True)


def inspect(name):
    value, = json.loads(
        subprocess.check_output(["docker", "inspect", name], timeout=15)
    )
    return value


def contents(root):
    result = {}
    for filename in FILES.values():
        data = (root / filename).read_bytes()
        check(0 < len(data) <= 4096 and b"{{ .TokenHash }}" in data)
        result["/" + filename] = data
    return result


def serve(address, subnet, root):
    network = ipaddress.IPv4Network(subnet)
    files = contents(root)

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            try:
                allowed = ipaddress.IPv4Address(self.client_address[0]) in network
                data = files.get(self.path) if allowed else None
                self.send_response(200 if data is not None else 404)
                if data is not None:
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if data is not None:
                    self.wfile.write(data)
            except (OSError, ValueError):
                pass

    with http.server.ThreadingHTTPServer((address, PORT), Handler) as server:
        server.serve_forever()


def read_local(host, port, path, authority):
    client = http.client.HTTPConnection(host, port, timeout=5)
    try:
        client.request("GET", path, headers={"Host": authority})
        response = client.getresponse()
        return response.status, response.read(8193)
    finally:
        client.close()


class EngineConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30)
        self.sock.connect("/var/run/docker.sock")


def engine(method, path, value=None, expected=(200,)):
    connection = EngineConnection("localhost", timeout=30)
    try:
        body = json.dumps(value).encode() if value is not None else None
        connection.request(
            method,
            path,
            body=body,
            headers={"Content-Type": "application/json"} if body else {},
        )
        response = connection.getresponse()
        data = response.read(1048576)
        check(response.status in expected)
        return json.loads(data) if data else None
    finally:
        connection.close()


def prepare(root, temp):
    files = contents(root)
    check(temp.resolve() == Path(os.environ["RUNNER_TEMP"]).resolve())
    check(os.environ.get("CI") == "true")
    old = inspect(NAME)
    check(old["Name"] == "/" + NAME and old["State"]["Running"])
    check(re.fullmatch(r"[0-9a-f]{64}", old["Id"]))
    check(re.fullmatch(r"sha256:[0-9a-f]{64}", old["Image"]))
    config = old["Config"]
    host_config = old["HostConfig"]
    check(not host_config.get("Privileged"))
    check(set(old["NetworkSettings"]["Networks"]) == {NETWORK})
    endpoint = old["NetworkSettings"]["Networks"][NETWORK]
    gateway = ipaddress.IPv4Address(endpoint["Gateway"])
    subnet = ipaddress.IPv4Network(
        endpoint["IPAddress"] + "/" + str(endpoint["IPPrefixLen"]),
        strict=False,
    )
    check(
        gateway in subnet
        and any(
            subnet.subnet_of(ipaddress.IPv4Network(private))
            for private in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
        )
    )
    check(host_config["NetworkMode"] in (NETWORK, endpoint["NetworkID"]))
    env = dict(item.split("=", 1) for item in config["Env"])
    check(env.get("GOTRUE_SITE_URL") == "https://mamoor.test")
    check(env.get("GOTRUE_MAILER_OTP_EXP") == "60")
    for flow, filename in FILES.items():
        check(env.get("GOTRUE_MAILER_SUBJECTS_" + flow) == SUBJECTS[flow])
        url = urlsplit(env.get("GOTRUE_MAILER_TEMPLATES_" + flow, ""))
        check(
            url.scheme == "http"
            and url.hostname
            and re.fullmatch(r"supabase_[a-z_]+_mati", url.hostname)
            and not url.username
            and not url.password
            and not url.query
            and not url.fragment
        )
        try:
            serving = inspect(url.hostname)
            target = serving["NetworkSettings"]["Networks"][NETWORK]
            ip = ipaddress.IPv4Address(target["IPAddress"])
            check(ip in subnet and serving["Name"] == "/" + url.hostname)
            status, data = read_local(str(ip), url.port or 80, url.path, url.netloc)
            exact = status == 200 and data == files["/" + filename]
            emit("MATI_TEMPLATE_ORIGINAL_" + flow + ("_MATCH" if exact else "_MISMATCH"))
        except Exception:
            emit("MATI_TEMPLATE_ORIGINAL_" + flow + "_UNAVAILABLE")

    pidfile = temp / "mati-template-server.pid"
    check(not pidfile.exists())
    process = subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve()), "serve", str(gateway), str(subnet), str(root)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    pidfile.write_text(str(process.pid), encoding="ascii")
    for attempt in range(30):
        check(process.poll() is None)
        try:
            ready = all(
                read_local(str(gateway), PORT, path, str(gateway)) == (200, data)
                for path, data in files.items()
            )
        except OSError:
            ready = False
        if ready:
            break
        time.sleep(0.2)
    else:
        raise RuntimeError("Local template server unavailable")
    emit("MATI_TEMPLATE_PRIVATE_SERVER_CONTENT_PASS")

    replacements = {
        "GOTRUE_MAILER_TEMPLATES_" + flow: "http://" + str(gateway) + ":" + str(PORT) + "/" + filename
        for flow, filename in FILES.items()
    }
    updated = dict(config)
    updated["Image"] = old["Image"]
    updated["Env"] = [
        key + "=" + replacements.get(key, value)
        for key, value in (item.split("=", 1) for item in config["Env"])
    ]
    check(dict(item.split("=", 1) for item in updated["Env"]) == {**env, **replacements})
    updated["HostConfig"] = host_config
    aliases = [
        alias for alias in (endpoint.get("Aliases") or [])
        if not re.fullmatch(r"[0-9a-f]{12,64}", alias)
    ]
    check(all(re.fullmatch(r"[a-zA-Z0-9_.-]+", alias) for alias in aliases))
    network_config = {"Aliases": aliases}
    if endpoint.get("IPAMConfig"):
        network_config["IPAMConfig"] = endpoint["IPAMConfig"]
    if endpoint.get("Links"):
        network_config["Links"] = endpoint["Links"]
    if endpoint.get("DriverOpts"):
        network_config["DriverOpts"] = endpoint["DriverOpts"]
    updated["NetworkingConfig"] = {"EndpointsConfig": {NETWORK: network_config}}

    # Exact local engine and previously inspected immutable image only.
    version = engine("GET", "/version")["ApiVersion"]
    check(re.fullmatch(r"1\.\d+", version))
    api = "/v" + version
    subprocess.run(["docker", "stop", old["Id"]], check=True, stdout=subprocess.DEVNULL, timeout=30)
    subprocess.run(["docker", "rm", old["Id"]], check=True, stdout=subprocess.DEVNULL, timeout=30)
    created = engine(
        "POST",
        api + "/containers/create?" + urlencode({"name": NAME}),
        updated,
        expected=(201,),
    )
    check(re.fullmatch(r"[0-9a-f]{64}", created["Id"]))
    subprocess.run(["docker", "start", created["Id"]], check=True, stdout=subprocess.DEVNULL, timeout=30)
    current = inspect(NAME)
    check(
        current["Id"] == created["Id"]
        and current["Image"] == old["Image"]
        and current["Name"] == "/" + NAME
        and current["State"]["Running"]
        and current["Config"]["Labels"] == config["Labels"]
        and not current["HostConfig"].get("Privileged")
        and set(current["NetworkSettings"]["Networks"]) == {NETWORK}
        and dict(item.split("=", 1) for item in current["Config"]["Env"]) == {**env, **replacements}
    )
    emit("MATI_TEMPLATE_LOCAL_AUTH_RECREATE_PASS")


def main():
    if len(sys.argv) == 5 and sys.argv[1] == "serve":
        serve(sys.argv[2], sys.argv[3], Path(sys.argv[4]))
    elif len(sys.argv) == 4 and sys.argv[1] == "prepare":
        prepare(Path(sys.argv[2]).resolve(), Path(sys.argv[3]))
    else:
        raise RuntimeError("Local MATI arguments")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        emit("MATI_TEMPLATE_PRIVATE_SERVER_FAILED")
        sys.exit(1)
