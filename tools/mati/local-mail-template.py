"""Runner-only template serving; never use against a non-MATI Docker stack."""
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time
import tomllib
from urllib.parse import urlencode, urlsplit

NAME = "supabase_auth_mati"
SERVER = "mati_template_server_mati"
STUDIO = "supabase_studio_mati"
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
    check(
        os.environ.get("CI") == "true"
        and os.environ.get("GITHUB_ACTIONS") == "true"
        and os.environ.get("GITHUB_REPOSITORY") == "Musnad-Tech-Official/mamoor"
        and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
        and Path.cwd().resolve() == (temp / "mati").resolve()
        and root == (Path(os.environ["GITHUB_WORKSPACE"]) / "packages/auth-bff/email").resolve()
    )
    run_id = os.environ["GITHUB_RUN_ID"]
    attempt = os.environ["GITHUB_RUN_ATTEMPT"]
    check(run_id.isdigit() and attempt.isdigit())
    ownership = run_id + ":" + attempt
    local_config = tomllib.loads(Path("supabase/config.toml").read_text())
    check(
        local_config["project_id"] == "mati"
        and local_config["auth"]["enable_signup"] is False
        and local_config["auth"]["site_url"] == "https://mamoor.test"
        and local_config["auth"]["email"]["otp_expiry"] == 60
    )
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

    studio = inspect(STUDIO)
    check(
        studio["Name"] == "/" + STUDIO
        and studio["State"]["Running"]
        and NETWORK in studio["NetworkSettings"]["Networks"]
        and re.fullmatch(r"sha256:[0-9a-f]{64}", studio["Image"])
    )
    names = subprocess.check_output(
        ["docker", "ps", "-a", "--format", "{{.Names}}"], timeout=10
    ).decode().splitlines()
    check(SERVER not in names)
    public_files = {path: data.decode("utf-8") for path, data in files.items()}
    script = (
        "const http=require('node:http');"
        "const files=Object.freeze(" + json.dumps(public_files) + ");"
        "http.createServer((req,res)=>{"
        "if(req.method!=='GET'||!Object.hasOwn(files,req.url)){"
        "res.writeHead(404);res.end();return;}"
        "const data=files[req.url];"
        "res.writeHead(200,{'content-type':'text/html; charset=utf-8',"
        "'content-length':Buffer.byteLength(data)});res.end(data);"
        "}).listen(" + str(PORT) + ",'0.0.0.0');"
    )
    created_server = subprocess.check_output(
        [
            "docker", "run", "--detach", "--pull=never", "--name", SERVER,
            "--network", NETWORK, "--read-only", "--cap-drop", "ALL",
            "--label", "org.mamoor.mati.run=" + ownership,
            "--security-opt", "no-new-privileges", "--user", "65534:65534",
            "--entrypoint", "node", studio["Image"], "-e", script,
        ],
        stderr=subprocess.DEVNULL, timeout=30,
    ).decode().strip()
    check(re.fullmatch(r"[0-9a-f]{64}", created_server))
    server = inspect(SERVER)
    check(
        server["Id"] == created_server
        and server["Name"] == "/" + SERVER
        and server["Image"] == studio["Image"]
        and server["State"]["Running"]
        and server["Config"]["Labels"]["org.mamoor.mati.run"] == ownership
        and set(server["NetworkSettings"]["Networks"]) == {NETWORK}
        and not server["HostConfig"].get("Privileged")
        and not server["HostConfig"].get("PortBindings")
        and not server["Mounts"]
        and server["HostConfig"]["ReadonlyRootfs"]
        and "ALL" in server["HostConfig"]["CapDrop"]
    )
    emit("MATI_TEMPLATE_PRIVATE_CONTAINER_PASS")

    # Verify exact bytes from a separate peer on the same isolated network.
    peer_probe = (
        "const expected=" + json.dumps(public_files) + ";"
        "(async()=>{for(const [path,body] of Object.entries(expected)){"
        "const response=await fetch('http://" + SERVER + ":" + str(PORT) + "'+path,"
        "{redirect:'error',signal:AbortSignal.timeout(3000)});"
        "if(response.status!==200||await response.text()!==body)process.exit(1);"
        "}process.stdout.write('ok');})().catch(()=>process.exit(1));"
    )
    for attempt in range(20):
        result = subprocess.run(
            ["docker", "exec", STUDIO, "node", "-e", peer_probe],
            capture_output=True, timeout=10,
        )
        if result.returncode == 0 and result.stdout == b"ok":
            break
        time.sleep(0.5)
    else:
        raise RuntimeError("Local template peer unavailable")
    emit("MATI_TEMPLATE_PRIVATE_SERVER_CONTENT_PASS")

    replacements = {
        "GOTRUE_MAILER_TEMPLATES_" + flow:
            "http://" + SERVER + ":" + str(PORT) + "/" + filename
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
    emit("MATI_TEMPLATE_ORIGINAL_AUTH_RETIRED")
    created = engine(
        "POST",
        api + "/containers/create?" + urlencode({"name": NAME}),
        updated,
        expected=(201,),
    )
    check(re.fullmatch(r"[0-9a-f]{64}", created["Id"]))
    emit("MATI_TEMPLATE_AUTH_CONTAINER_CREATED")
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
    for field in (
        "Privileged", "Binds", "PortBindings", "CapAdd", "CapDrop",
        "SecurityOpt", "NetworkMode", "ReadonlyRootfs", "Devices",
        "DeviceRequests", "PidMode", "IpcMode", "UsernsMode", "CgroupnsMode",
    ):
        check(current["HostConfig"].get(field) == host_config.get(field))
    emit("MATI_TEMPLATE_LOCAL_AUTH_RECREATE_PASS")


def main():
    if len(sys.argv) == 4 and sys.argv[1] == "prepare":
        prepare(Path(sys.argv[2]).resolve(), Path(sys.argv[3]))
    else:
        raise RuntimeError("Local MATI arguments")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        emit("MATI_TEMPLATE_PRIVATE_SERVER_FAILED")
        sys.exit(1)
