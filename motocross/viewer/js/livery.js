// The livery editor (SPEC §24), like the Grand Prix's: colour pickers for the bike and the rider's kit, a number, a pattern, a
// live 3D preview of the bike + rider (the viewer's bike kit in a small canvas) and Save -> POST /api/livery.
// Loaded on demand by site.js (openLivery), so three.js and the bike models are only fetched when the editor opens.
import { esc } from "/js/fmt.js";

export const PATTERNS = [["solid", "Solid"], ["stripes", "Stripes"], ["split", "Split"], ["chevron", "Chevron"], ["camo", "Camo"], ["fade", "Fade"]];
export const DEFAULT = { primary: "#ff2d55", secondary: "#f4f4f0", accent: "#111111", plate: "#f4f4f0", number: 1, pattern: "stripes",
  kit: { jersey: "#ff2d55", pants: "#15171c", helmet: "#f4f4f0", gloves: "#15171c" } };
const HEX = /^#[0-9a-f]{6}$/i;
const COLOURS = [["primary", "Primary", "Plastics and base colour"], ["secondary", "Secondary", "Pattern colour"], ["accent", "Accent", "Keylines and details"], ["plate", "Plate", "Number plate background"]];
const KIT = [["jersey", "Jersey"], ["pants", "Pants"], ["helmet", "Helmet"], ["gloves", "Gloves"]];

export function mergeLivery(l) {
  const o = { ...DEFAULT, ...(l || {}), kit: { ...DEFAULT.kit, ...((l && l.kit) || {}) } };
  if (l && l.kit_primary && !(l.kit && l.kit.jersey)) { o.kit.jersey = l.kit_primary; o.kit.helmet = l.kit_primary; }
  if (l && l.kit_secondary && !(l.kit && l.kit.pants)) o.kit.pants = l.kit_secondary;
  if (l && l.primary && !(l.kit && l.kit.jersey) && !l.kit_primary) o.kit.jersey = l.primary;
  if (!PATTERNS.some(([k]) => k === o.pattern)) o.pattern = "solid";
  return o;
}

// a small turntable of your bike and rider. Returns { setLivery(l), dispose() }
async function mountPreview(host, livery) {
  const THREE = await import("three");
  const [{ RoomEnvironment }] = await Promise.all([import("three/addons/environments/RoomEnvironment.js")]);
  let kit = window.MX_KIT;
  if (!kit || !kit.make) { const mod = await import("/bike/bikeModel.js"); kit = await mod.loadBikeKit(THREE); }
  const R = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  R.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 0.95; R.outputColorSpace = THREE.SRGBColorSpace;
  host.append(R.domElement);
  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(R), env = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose();
  scene.environment = env; scene.environmentIntensity = 0.9;
  const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(4, 7, 5); scene.add(sun);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
  const turn = new THREE.Group(); scene.add(turn);
  const rig = kit.make({ color: livery.primary, number: livery.number, name: "preview", livery });
  rig.root.rotation.order = "YZX"; turn.add(rig.root);
  rig.setSuspension && rig.setSuspension(0.28, 0.3); rig.setLean && rig.setLean(0, 0.1);
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.scale.set(1.35, 0.55, 1); shadow.position.set(0, 0.01, 0); turn.add(shadow);
  let yaw = 0.9, pitch = 0.14, auto = true, drag = null, raf = 0, alive = true;
  const el = R.domElement;
  el.style.cssText = "width:100%;height:100%;display:block;touch-action:none;cursor:grab";
  el.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, yaw, pitch }; auto = false; el.setPointerCapture(e.pointerId); el.style.cursor = "grabbing"; });
  el.addEventListener("pointermove", (e) => { if (!drag) return; yaw = drag.yaw - (e.clientX - drag.x) * 0.01; pitch = Math.max(-0.1, Math.min(1.2, drag.pitch + (e.clientY - drag.y) * 0.006)); });
  el.addEventListener("pointerup", () => { drag = null; el.style.cursor = "grab"; });
  const size = () => { const w = host.clientWidth || 420, h = host.clientHeight || 340; R.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
  const ro = new ResizeObserver(size); ro.observe(host); size();
  let last = performance.now();
  const frame = (now) => {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (auto) yaw += dt * 0.4;
    const dist = Math.max(4.6, 2.4 / (Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.aspect));
    cam.position.set(Math.cos(yaw) * Math.cos(pitch) * dist, 0.95 + Math.sin(pitch) * dist, Math.sin(yaw) * Math.cos(pitch) * dist);
    cam.lookAt(0, 0.92, 0);
    R.render(scene, cam);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return {
    setLivery(l) { if (rig.setLivery) rig.setLivery(l); },
    dispose() { alive = false; cancelAnimationFrame(raf); ro.disconnect(); env.dispose(); R.dispose(); el.remove(); },
  };
}

/** openLivery({ C, modal, mx, user, onSaved, can_save }) : the editor window. `modal(html, opts)` is the site's modal helper. */
export async function openLivery({ C, modal, mx, user, canSave = true, stacked = false }) {
  const m = (stacked ? C.modal : modal)(`<div class="mxs-lv" style="${C.teamStyle("#ff2d55")};display:contents">
    <div class="modal__h"><h2>My livery</h2><span class="muted" data-st></span><button class="btn btn--icon" data-close aria-label="Close">${C.icon.close}</button></div>
    <p class="mxs-sub" style="margin:0">How your bike and rider look in every event, live and in replays. Pick colours, a pattern and your race number (1 to 999, one rider each).</p>
    <div class="mxs-lv__body">
      <div class="mxs-lv__view" aria-label="Your bike and rider, drag to turn"><span class="muted mxs-lv__load">Loading the bike</span></div>
      <div class="mxs-lv__form">
        <div class="mxs-lv__sec">Bike</div>
        <div class="mxs-lv__cols">${COLOURS.map(([k, n, tip]) => colField(k, n, tip)).join("")}
          <label class="mxs-col mxs-lv__num"><span>Number (1 to 999)</span><input class="input" name="number" type="number" min="1" max="999" step="1" inputmode="numeric"><small class="mxs-lv__nerr" hidden></small></label></div>
        <div class="mxs-lv__sec">Pattern</div>
        <div class="mxs-lv__pats" role="radiogroup" aria-label="Pattern">${PATTERNS.map(([k, n]) => `<button type="button" role="radio" data-pat="${k}" aria-checked="false" title="${n}"><i data-p="${k}"></i>${n}</button>`).join("")}</div>
        <div class="mxs-lv__sec">Rider kit</div>
        <div class="mxs-lv__cols">${KIT.map(([k, n]) => colField("kit." + k, n)).join("")}</div>
      </div>
    </div>
    <p class="err" hidden></p>
    <div class="modal__actions"><button class="btn btn--ghost" data-reset>Reset</button><span class="mxs-grow"></span><button class="btn" data-cancel>Close</button><button class="btn btn--team" data-save${canSave ? "" : " disabled title=\"Liveries are saved on the server; there is none in local mode\""}>Save</button></div></div>`, { wide: true, label: "My livery" });
  const $ = (q) => m.el.querySelector(q), $$ = (q) => [...m.el.querySelectorAll(q)];
  const err = $(".err"), st = $("[data-st]"), nErr = $(".mxs-lv__nerr"), numIn = $('[name="number"]');
  let lv = mergeLivery(null), taken = [], saved = null, dirty = false;
  const get = (k) => (k.startsWith("kit.") ? lv.kit[k.slice(4)] : lv[k]);
  const set = (k, v) => { if (k.startsWith("kit.")) lv.kit[k.slice(4)] = v; else lv[k] = v; };
  const paint = () => {
    for (const k of [...COLOURS.map((c) => c[0]), ...KIT.map((c) => "kit." + c[0])]) {
      const c = $(`input[type="color"][name="${k}"]`), h = $(`input[data-hex="${k}"]`);
      if (c && c.value !== get(k)) c.value = get(k); if (h && document.activeElement !== h) h.value = get(k);
    }
    $$("[data-pat]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.pat === lv.pattern)));
    $$(".mxs-lv__pats i").forEach((i) => { i.style.cssText = patSwatch(i.dataset.p, lv); });
    if (document.activeElement !== numIn) numIn.value = lv.number ?? "";
    preview && preview.setLivery(lv);
    checkNumber();
    $("[data-save]").disabled = !canSave;
  };
  const checkNumber = (serverMsg) => {
    const n = lv.number, bad = serverMsg || (!Number.isInteger(n) || n < 1 || n > 999 ? "Number must be 1 to 999" : taken.includes(n) ? `Number ${n} is taken` : "");
    nErr.hidden = !bad; nErr.textContent = bad; numIn.classList.toggle("is-bad", !!bad);
    return !bad;
  };
  let preview = null;
  const fail = (x) => { err.hidden = false; err.textContent = x.message || String(x); };
  m.el.addEventListener("input", (e) => {
    const t = e.target; err.hidden = true; dirty = true; st.textContent = "unsaved changes";
    if (t.type === "color") set(t.name, t.value);
    else if (t.dataset.hex) { const v = t.value.trim().startsWith("#") ? t.value.trim() : "#" + t.value.trim(); if (HEX.test(v)) set(t.dataset.hex, v.toLowerCase()); else return; }
    else if (t.name === "number") lv.number = t.value === "" ? null : Math.round(+t.value);
    else return;
    paint();
  });
  m.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-pat]"); if (!b) return;
    lv.pattern = b.dataset.pat; dirty = true; st.textContent = "unsaved changes"; paint();
  });
  const done = () => m.close();
  $("[data-close]").addEventListener("click", done); $("[data-cancel]").addEventListener("click", done);
  $("[data-reset]").addEventListener("click", () => { lv = mergeLivery(saved); dirty = false; st.textContent = saved ? "back to your saved livery" : ""; paint(); });
  $("[data-save]").addEventListener("click", async () => {
    err.hidden = true;
    if (!checkNumber()) return fail(new Error(nErr.textContent));
    const body = { primary: lv.primary, secondary: lv.secondary, accent: lv.accent, plate: lv.plate, number: lv.number, pattern: lv.pattern, kit: { ...lv.kit }, kit_primary: lv.kit.jersey, kit_secondary: lv.kit.pants };
    const b = $("[data-save]"); b.disabled = true; st.textContent = "saving";
    try {
      const j = await mx("/api/livery", body);
      saved = mergeLivery(j && j.livery ? j.livery : body); dirty = false; st.textContent = "saved " + new Date().toLocaleTimeString();
      C.toast("Livery saved: it shows from the next event");
    } catch (x) {
      st.textContent = "";
      if (/taken|already|in use|unique/i.test(x.message)) checkNumber(x.message);
      fail(x);
    }
    b.disabled = !canSave;
  });
  paint();
  // the saved livery (and the numbers other riders have, if the server says), then the 3D preview
  mx("/api/livery").then((j) => {
    if (!j) return; const l = j.livery !== undefined ? j.livery : j.primary ? j : null;
    taken = (j.taken || j.taken_numbers || []).map(Number);
    if (l) { saved = mergeLivery(l); if (!dirty) { lv = mergeLivery(l); st.textContent = "your saved livery"; } }
    paint();
  }, (x) => { if (canSave) fail(x); });
  try {
    const host = $(".mxs-lv__view");
    const v = await mountPreview(host, lv);
    if (!document.body.contains(m.el)) return v.dispose();
    preview = v; $(".mxs-lv__load")?.remove(); preview.setLivery(lv);
    const iv = setInterval(() => { if (!document.body.contains(m.el)) { clearInterval(iv); v.dispose(); } }, 1000);
  } catch (x) { console.warn(x); const l = $(".mxs-lv__load"); if (l) l.textContent = "The 3D preview couldn't load here; saving still works."; }
}
function colField(k, name, tip) {
  return `<label class="mxs-col" title="${esc(tip || name)}"><span>${esc(name)}</span><span class="mxs-col__in"><input type="color" name="${k}" aria-label="${esc(name)} colour"><input class="input" data-hex="${k}" maxlength="7" spellcheck="false" aria-label="${esc(name)} hex"></span></label>`;
}
// a tiny CSS swatch of each pattern in the player's colours
function patSwatch(p, lv) {
  const a = lv.primary, b = lv.secondary, c = lv.accent;
  const bg = { solid: a, stripes: `repeating-linear-gradient(115deg, ${a} 0 5px, ${c} 5px 6px, ${b} 6px 11px)`, split: `linear-gradient(120deg, ${a} 0 46%, ${c} 46% 54%, ${b} 54%)`,
    chevron: `repeating-linear-gradient(135deg, ${a} 0 5px, ${c} 5px 6px, ${b} 6px 11px)`, camo: `radial-gradient(circle at 28% 35%, ${b} 0 28%, transparent 30%), radial-gradient(circle at 72% 62%, ${c} 0 24%, transparent 26%), ${a}`,
    fade: `linear-gradient(180deg, ${a}, ${b})` }[p];
  return `background:${bg}`;
}
