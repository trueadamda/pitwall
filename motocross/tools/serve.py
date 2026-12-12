"""Local server for the motocross viewer (SPEC.md house rules).

  python -I tools/serve.py 8793          # serves viewer/ at /, tools/ at /tools/, video/ at /video/
  python -I tools/serve.py --index       # write viewer/events/index.json and exit

/events/index.json is always generated fresh from viewer/events/. POST /__save?name=x writes into video/.
"""
import http.server, json, os, re, sys, time
from urllib.parse import urlparse, parse_qs, unquote

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOTS = {"/tools/": os.path.join(HERE, "tools"), "/video/": os.path.join(HERE, "video")}
VIEWER = os.path.join(HERE, "viewer")
EVENTS = os.path.join(VIEWER, "events")


def event_index(write=False):
    """Events in viewer/events/, newest first: [{id, created, mock, mtime}]."""
    out = []
    if os.path.isdir(EVENTS):
        for eid in os.listdir(EVENTS):
            p = os.path.join(EVENTS, eid, "event.json")
            if not os.path.isfile(p):
                continue
            created, mock = None, eid.startswith("mock")
            try:
                with open(p, "rb") as f:
                    head = f.read(4096).decode("utf-8", "ignore")
                m = re.search(r'"created"\s*:\s*"([^"]+)"', head)
                created = m.group(1) if m else None
                mock = mock or '"mock": true' in head
            except OSError:
                pass
            out.append(dict(id=eid, created=created, mock=mock, mtime=int(os.path.getmtime(p))))
    out.sort(key=lambda e: e["mtime"], reverse=True)
    doc = {"events": out}
    if write:
        with open(os.path.join(EVENTS, "index.json"), "w") as f:
            json.dump(doc, f, indent=1)
    return doc


class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".glb": "model/gltf-binary",
                      ".bin": "application/octet-stream", ".wasm": "application/wasm"}

    def translate_path(self, path):
        p = unquote(urlparse(path).path)
        for pre, root in ROOTS.items():
            if p.startswith(pre):
                return self._safe(root, p[len(pre):])
        return self._safe(VIEWER, p.lstrip("/"))

    @staticmethod
    def _safe(root, rel):
        full = os.path.normpath(os.path.join(root, rel))
        return full if full == root or full.startswith(root + os.sep) else root

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if urlparse(self.path).path == "/events/index.json":
            body = json.dumps(event_index()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != "/__save":
            self.send_error(404)
            return
        name = os.path.basename(parse_qs(u.query).get("name", ["capture.bin"])[0])
        n = int(self.headers.get("Content-Length") or 0)
        os.makedirs(ROOTS["/video/"], exist_ok=True)
        with open(os.path.join(ROOTS["/video/"], name), "wb") as f:
            f.write(self.rfile.read(n))
        self.send_response(204)
        self.end_headers()

    def log_message(self, fmt, *a):
        if "404" in (fmt % a):
            sys.stderr.write("%s %s\n" % (time.strftime("%H:%M:%S"), fmt % a))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--index"]:
        print(json.dumps(event_index(write=True)))
        sys.exit()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8793
    print("http://127.0.0.1:%d/" % port)
    http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
