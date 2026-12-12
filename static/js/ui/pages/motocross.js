// /motocross : the motocross national replay viewer (motocross/viewer, served at /mx/) under the site's top bar.
// The viewer is a self-contained three.js page, so it runs in an iframe that fills the space below the bar;
// ?event=, &phase= ... on this page's URL are passed through to it, and its phase is mirrored back into the URL.
const VIEWER = String(window.MX_VIEWER || "/mx/");

export function mount(el, params, query) {
  const q = new URLSearchParams(query || "");
  q.set("embed", "1");
  const wrap = document.createElement("div");
  wrap.className = "mxview";
  const frame = document.createElement("iframe");
  frame.title = "Motocross replay viewer";
  frame.src = VIEWER + "?" + q.toString();
  frame.allow = "fullscreen; autoplay";
  frame.setAttribute("allowfullscreen", "");
  wrap.append(frame);
  el.append(wrap);
  const bar = document.getElementById("topbar");
  const fit = () => { wrap.style.top = Math.max(0, Math.round(bar ? bar.getBoundingClientRect().bottom : 64)) + "px"; };
  fit();
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
  if (ro && bar) ro.observe(bar);
  window.addEventListener("resize", fit);
  frame.addEventListener("load", () => { try { frame.contentWindow.focus(); } catch {} });
  // the viewer posts {mx: "phase", phase, event} when the phase changes: keep this page's URL shareable
  const onMsg = (e) => {
    if (e.source !== frame.contentWindow || !e.data || e.data.mx !== "phase") return;
    const u = new URL(location.href);
    if (e.data.event) u.searchParams.set("event", e.data.event);
    if (e.data.phase) u.searchParams.set("phase", e.data.phase);
    history.replaceState(history.state, "", u.pathname + u.search);
  };
  window.addEventListener("message", onMsg);
  return () => {
    if (ro) ro.disconnect();
    window.removeEventListener("resize", fit);
    window.removeEventListener("message", onMsg);
    frame.src = "about:blank";
  };
}
