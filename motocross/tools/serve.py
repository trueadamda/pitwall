"""Local server: the Pitwall site with the motocross viewer as its "Motocross" tab (SPEC.md house rules).

  python -I tools/serve.py 8793          # see the layout below
  python -I tools/serve.py --index       # write viewer/events/index.json and exit

  /             ../static/ (the Pitwall site; unknown paths fall back to index.html like static/vercel.json, so
                /motocross, /schedule ... work). The site's API server is not part of this: the live pages show "offline".
  /mx/          viewer/ (the tab's iframe loads /mx/?embed=1). /mx/events/index.json and /events/index.json are
                generated fresh from viewer/events/.
  /tools/ /video/   as before. POST /__save?name=x writes into video/.
  Old viewer links (/?event=..., /index.html?..., /bike/..., /js/app.js ...) redirect to /mx/.

Every text type is served with charset=utf-8.
"""
import http.server, json, os, re, sys, time
from urllib.parse import urlparse, parse_qs, unquote

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VIEWER = os.path.join(HERE, "viewer")
EVENTS = os.path.join(VIEWER, "events")
SITE = os.path.join(os.path.dirname(HERE), "static")
ROOTS = {"/tools/": os.path.join(HERE, "tools"), "/video/": os.path.join(HERE, "video"), "/mx/": VIEWER, "/events/": EVENTS}
# the site's own top-level paths (static/vercel.json): never rewritten to index.html
SITE_DIRS = ("/css/", "/js/", "/assets/", "/fixtures/", "/design/", "/models/", "/docs/v1.html", "/config.js")
# viewer files that used to live at / (before the site moved there): redirected to /mx/
OLD_VIEWER = ("/bike/", "/replays/", "/hud.css", "/2d.html", "/supercross.html", "/supercross.css", "/viewer.js", "/app3d.js",
              "/js/app.js", "/js/event.js", "/js/riders.js", "/js/trackgeo.js", "/js/world.js", "/js/weather.js", "/js/highlights.js", "/js/body.js", "/js/onboard.js")
TEXT = ("text/", "application/javascript", "application/json", "image/svg+xml", "application/xml")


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
                      ".bin": "application/octet-stream", ".wasm": "application/wasm", ".json": "application/json",
                      ".md": "text/markdown", ".svg": "image/svg+xml", ".css": "text/css", ".html": "text/html"}

    def guess_type(self, path):
        t = super().guess_type(path)
        return t + "; charset=utf-8" if t.startswith(TEXT) and "charset" not in t else t

    def translate_path(self, path):
        p = unquote(urlparse(path).path)
        for pre, root in ROOTS.items():
            if p.startswith(pre):
                return self._safe(root, p[len(pre):])
        if p == "/mx":
            return VIEWER
        full = self._safe(SITE, p.lstrip("/"))
        if os.path.exists(full) or p.startswith(SITE_DIRS):
            return full
        return os.path.join(SITE, "index.html")   # SPA fallback (vercel.json rewrite)

    @staticmethod
    def _safe(root, rel):
        full = os.path.normpath(os.path.join(root, rel))
        return full if full == root or full.startswith(root + os.sep) else root

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _redirect(self, to):
        self.send_response(302)
        self.send_header("Location", to)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self):
        if not self._route():
            super().do_HEAD()

    def do_GET(self):
        if not self._route():
            super().do_GET()

    def _route(self):
        """Redirects and generated files; False = serve a file."""
        u = urlparse(self.path)
        p, q = u.path, ("?" + u.query if u.query else "")
        viewer_q = re.search(r"(^|&)(event|phase|cam|follow|embed|speed|t|q|quality|pause)=", u.query or "")
        if (p in ("/", "/index.html") and viewer_q) or p.startswith(OLD_VIEWER):
            self._redirect("/mx" + ("/" if p == "/index.html" else p) + q)
            return True
        if p == "/mx":
            self._redirect("/mx/" + q)
            return True
        if p in ("/events/index.json", "/mx/events/index.json"):
            body = json.dumps(event_index()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
            return True
        return False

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
