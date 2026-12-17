// PITWALL motocross: bike + rider kit (SPEC.md section 4).
//
//   const kit = await loadBikeKit(THREE);
//   const rig = kit.make({ color: "#e10600", number: 7, name: "Rider" });
//   scene.add(rig.root);
//   rig.setSuspension(f, r); rig.setLean(x, y); rig.setAirborne(bool); rig.setDown(bool);
//   rig.wheelFront.rotation.z -= ds / rig.wheelRadius;   // or rig.roll(ds)
//
// Frame: +X forward, +Y up, +Z to the rider's right, ground contact at y = 0, metres, wheelbase 1.48 m.
// Models: see CREDITS.md (CC-BY 4.0). Built from src/ by dev/build.html (meshoptimizer, GLTFExporter).
// Needs an import map that provides "three/addons/" (same as the viewer pages).

const CREDITS = [
  '"2026 Yamaha YZ450F" by Res1n (https://sketchfab.com/3d-models/2026-yamaha-yz450f-e11e3f32763247b4a1d66aea8e6ce71a), CC BY 4.0',
  '"The Silverbullet Rider (rigged)" by tegnemaskin (https://sketchfab.com/3d-models/c7f582f4de5d4894a5159aa22bbee790), CC BY 4.0',
  "Both modified: re-scaled, split into moving parts, simplified into two levels of detail, re-coloured per team, posed.",
].join("\n");

const BASE = new URL("./", import.meta.url).href;

export async function loadBikeKit(THREE, opts = {}) {
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const SkeletonUtils = await import("three/addons/utils/SkeletonUtils.js");
  const base = opts.base || BASE;
  const lodDistance = opts.lodDistance ?? 38;
  const loader = new GLTFLoader();
  const [bikeG, riderG] = await Promise.all([loader.loadAsync(base + "mx_bike.glb"), loader.loadAsync(base + "mx_rider.glb")]);
  const bikeT = bikeG.scene.getObjectByName("mx_bike") || bikeG.scene.children[0];
  const riderT = riderG.scene.getObjectByName("mx_rider") || riderG.scene.children[0];
  const info = bikeT.userData;
  const V = (a) => new THREE.Vector3().fromArray(a);

  // ---- team colour: plastics are found by colour (the blue factory paint), kit by bone (suit + helmet) ----
  const maskCache = new Map();
  function paintMask(tex) {   // R = how "factory blue" the texel is, G = its brightness relative to the paint
    if (maskCache.has(tex)) return maskCache.get(tex);
    const img = tex.image, w = img.width, h = img.height;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0);
    const id = x.getImageData(0, 0, w, h), d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), s = mx > 0 ? (mx - mn) / mx : 0;
      let hue = 0;
      if (mx - mn > 1e-5) hue = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
      hue *= 60; if (hue < 0) hue += 360;
      const hueW = Math.max(0, 1 - Math.abs(hue - 232) / 30);           // blue band
      const m = Math.min(1, hueW * 1.6) * Math.min(1, Math.max(0, (s - 0.35) / 0.25)) * Math.min(1, mx / 0.12);
      d[i] = m * 255; d[i + 1] = Math.min(1, mx / 0.82) * 255; d[i + 2] = 0; d[i + 3] = 255;
    }
    x.putImageData(id, 0, 0);
    const t = new THREE.CanvasTexture(c); t.flipY = tex.flipY; t.colorSpace = THREE.NoColorSpace;
    t.wrapS = tex.wrapS; t.wrapT = tex.wrapT; t.channel = tex.channel;
    maskCache.set(tex, t); return t;
  }
  // far LOD: the simplified meshes smear UV seams, so they are coloured per vertex instead (sampled at each vertex's own UV)
  const pixCache = new Map();
  function pixels(tex) {
    if (pixCache.has(tex)) return pixCache.get(tex);
    const img = tex.image, w = img.width, h = img.height, c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0);
    const p = { w, h, d: x.getImageData(0, 0, w, h).data }; pixCache.set(tex, p); return p;
  }
  const farMats = new Map();
  bikeT.traverse((o) => {
    if (!o.isMesh || !o.name.includes("_lod1") || !o.material.map || o.geometry.attributes.color) return;
    const tex = o.material.map, px = pixels(tex), mk = pixels(paintMask(tex)), uv = o.geometry.attributes.uv, n = uv.count;
    const col = new Float32Array(n * 3), paint = new Float32Array(n * 2), cc = new THREE.Color();
    for (let i = 0; i < n; i++) {
      let u = uv.getX(i) % 1, v = uv.getY(i) % 1; if (u < 0) u += 1; if (v < 0) v += 1;
      const X = Math.min(px.w - 1, Math.floor(u * px.w)), Y = Math.min(px.h - 1, Math.floor((tex.flipY ? 1 - v : v) * px.h)), k = (Y * px.w + X) * 4;
      cc.setRGB(px.d[k] / 255, px.d[k + 1] / 255, px.d[k + 2] / 255, THREE.SRGBColorSpace);
      col.set([cc.r, cc.g, cc.b], i * 3); paint.set([mk.d[k] / 255, mk.d[k + 1] / 255], i * 2);
    }
    o.geometry.setAttribute("color", new THREE.BufferAttribute(col, 3));
    o.geometry.setAttribute("paint", new THREE.BufferAttribute(paint, 2));
    if (!farMats.has(o.material)) farMats.set(o.material, new THREE.MeshStandardMaterial({ name: o.material.name + "_far", vertexColors: true, roughness: o.material.roughness, metalness: 0, side: o.material.side }));
    o.material = farMats.get(o.material);
  });
  // livery (SPEC §24): primary / secondary / accent colours and a pattern drawn over the factory-blue plastics, in the bike's
  // own coordinates (x forward, y up, z across). Patterns: 0 solid, 1 stripes, 2 split, 3 chevron, 4 camo, 5 fade.
  const LIV_GLSL = `
    uniform vec3 uTeam; uniform vec3 uSec; uniform vec3 uAcc; uniform float uPat; varying vec3 vObj;
    float lvH(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float lvN(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(lvH(i), lvH(i + vec2(1.0, 0.0)), f.x), mix(lvH(i + vec2(0.0, 1.0)), lvH(i + vec2(1.0, 1.0)), f.x), f.y); }
    vec3 livery(vec3 p) {
      vec3 c = uTeam; float z = abs(p.z);
      if (uPat > 0.5 && uPat < 1.5) { float b = fract((p.y * 0.9 + p.x * 0.5) * 7.0); if (b > 0.6) c = uSec; else if (b > 0.5) c = uAcc; }
      else if (uPat < 2.5 && uPat > 1.5) { float d = p.x * 0.8 + p.y * 0.7 - 0.62; c = d > 0.0 ? uSec : uTeam; if (abs(d) < 0.035) c = uAcc; }
      else if (uPat < 3.5 && uPat > 2.5) { float b = fract((p.x - z * 1.6) * 3.6); if (b > 0.62) c = uSec; else if (b > 0.5) c = uAcc; }
      else if (uPat < 4.5 && uPat > 3.5) { float n = lvN(p.xy * 9.0 + z * 4.0) + 0.5 * lvN(p.xy * 19.0 + 7.0 + z * 3.0); c = n > 1.0 ? uAcc : n > 0.72 ? uSec : uTeam; }
      else if (uPat > 4.5) { float k = smoothstep(0.45, 1.05, p.y); c = mix(uSec, uTeam, k); if (abs(p.y - 0.78) < 0.014) c = uAcc; }
      return c;
    }`;
  function bikeMaterial(src, U) {
    const m = src.clone();
    const uni = (sh) => { sh.uniforms.uTeam = { value: U.team }; sh.uniforms.uSec = { value: U.sec }; sh.uniforms.uAcc = { value: U.acc }; sh.uniforms.uPat = U.pat; };
    if (src.vertexColors) {
      m.onBeforeCompile = (sh) => {
        uni(sh);
        sh.vertexShader = "attribute vec2 paint; varying vec2 vPaint; varying vec3 vObj;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vPaint = paint; vObj = position;");
        sh.fragmentShader = LIV_GLSL + "\nvarying vec2 vPaint;\n" + sh.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
          diffuseColor.rgb = mix(diffuseColor.rgb, livery(vObj) * (0.25 + 0.75 * pow(max(vPaint.y, 1e-3), 2.2)), vPaint.x);`);
      };
      m.customProgramCacheKey = () => "mxbike-paint-far2";
      return m;
    }
    if (!src.map) return m;
    const mask = paintMask(src.map);
    m.onBeforeCompile = (sh) => {
      uni(sh); sh.uniforms.uMask = { value: mask };
      sh.vertexShader = "varying vec3 vObj;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vObj = position;");
      sh.fragmentShader = LIV_GLSL + "\nuniform sampler2D uMask;\n" + sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
        { vec2 pm = texture2D(uMask, vMapUv).rg; float sh = pow(max(pm.g, 1e-3), 2.2);
          diffuseColor.rgb = mix(diffuseColor.rgb, livery(vObj) * (0.25 + 0.75 * sh), pm.r); }`);
    };
    m.customProgramCacheKey = () => "mxbike-paint2";
    return m;
  }
  // rider: tint part per vertex from the dominant bone (0 = hands/feet keep their colour, 1 = suit, 2 = helmet)
  // 0 boots / skin keep their colour, 1 jersey, 2 helmet, 3 pants, 4 gloves
  const PART = (name) => /Foot|Toe/.test(name) ? 0 : /Hand|Thumb|Index|Mid|Ring|Pinky/.test(name) ? 4 : /Head|Neck|Facial|Jaw|Eye|Teeth|Tongue/.test(name) ? 2 : /Hip|Pelvis|Thigh|Calf/.test(name) ? 3 : 1;
  riderT.traverse((o) => {
    if (!o.isSkinnedMesh || o.geometry.attributes.tintPart) return;
    const si = o.geometry.attributes.skinIndex, sw = o.geometry.attributes.skinWeight, n = si.count, out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let best = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
      out[i] = PART(o.skeleton.bones[best].name);
    }
    o.geometry.setAttribute("tintPart", new THREE.BufferAttribute(out, 1));
  });
  function riderMaterial(src, U) {
    const m = src.clone();
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uJersey = { value: U.jersey }; sh.uniforms.uPants = { value: U.pants }; sh.uniforms.uHelm = { value: U.helmet }; sh.uniforms.uGloves = { value: U.gloves }; sh.uniforms.uGloveOn = U.gloveOn;
      sh.vertexShader = "attribute float tintPart; varying float vTint;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vTint = tintPart;");
      sh.fragmentShader = "uniform vec3 uJersey; uniform vec3 uPants; uniform vec3 uHelm; uniform vec3 uGloves; uniform float uGloveOn; varying float vTint;\n" + sh.fragmentShader.replace("#include <lights_physical_fragment>", `
        { float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          float shade = clamp(lum / 0.022, 0.35, 1.6);
          if (vTint > 1.5 && vTint < 2.5) {   // helmet shell: glossy colour, the dark visor / goggles stay dark
            float shell = smoothstep(0.30, 0.45, roughnessFactor) * smoothstep(0.004, 0.012, lum);
            diffuseColor.rgb = mix(diffuseColor.rgb, uHelm * 0.9 * shade, shell);
            roughnessFactor = mix(roughnessFactor, 0.28, shell); metalnessFactor = mix(metalnessFactor, 0.0, shell);
          } else if (vTint > 3.5) {          // gloves: only recoloured when the livery asks for it
            diffuseColor.rgb = mix(diffuseColor.rgb, uGloves * 0.75 * shade, 0.9 * uGloveOn);
          } else if (vTint > 2.5) {          // pants
            diffuseColor.rgb = mix(diffuseColor.rgb, uPants * 0.75 * shade, 0.9);
            metalnessFactor *= 0.2;
          } else if (vTint > 0.5) {          // jersey: colour with the fabric detail kept
            diffuseColor.rgb = mix(diffuseColor.rgb, uJersey * 0.75 * shade, 0.9);
            metalnessFactor *= 0.2;
          }
        }
        #include <lights_physical_fragment>`);
    };
    m.customProgramCacheKey = () => "mxrider-kit2";
    return m;
  }

  // ---- race number decals ----
  function numberTexture(num, team, plate = "#f4f4f0") {
    const c = document.createElement("canvas"); c.width = 256; c.height = 200;
    const x = c.getContext("2d");
    const pc = new THREE.Color(plate), lum = 0.2126 * pc.r + 0.7152 * pc.g + 0.0722 * pc.b;
    x.fillStyle = plate; x.beginPath(); x.roundRect(4, 4, 248, 192, 34); x.fill();
    x.lineWidth = 8; x.strokeStyle = "#" + team.getHexString(THREE.SRGBColorSpace); x.stroke();
    x.fillStyle = lum > 0.2 ? "#111" : "#f4f4f0"; x.textAlign = "center"; x.textBaseline = "middle";
    const s = String(num ?? "");
    x.font = `italic 900 ${s.length > 2 ? 110 : 150}px "Titillium Web", "Arial Black", Arial, sans-serif`;
    x.fillText(s, 128, 108);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }
  const plateGeoSide = new THREE.PlaneGeometry(0.20, 0.156);
  const plateGeoFront = new THREE.PlaneGeometry(0.19, 0.148);

  // ---- rider rest data (computed once on the template) ----
  riderT.updateMatrixWorld(true);
  const findBone = (root, part) => { let b = null; root.traverse((o) => { if (!b && o.isBone && o.name.includes(part)) b = o; }); return b; };
  const hipRest = riderT.worldToLocal(findBone(riderT, "CC_Base_Hip").getWorldPosition(new THREE.Vector3()));

  // ---- helpers for posing ----
  const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
  const wpos = (o, v = new THREE.Vector3()) => o.getWorldPosition(v);
  function rotateWorld(bone, q) {   // apply world-space rotation q to bone
    bone.getWorldQuaternion(_q2); bone.parent.getWorldQuaternion(_q);
    bone.quaternion.copy(_q.invert().multiply(q).multiply(_q2)); bone.updateMatrixWorld(true);
  }
  function aim(bone, childNow, target) {
    const p = wpos(bone, new THREE.Vector3());
    const from = childNow.clone().sub(p).normalize(), to = target.clone().sub(p).normalize();
    rotateWorld(bone, new THREE.Quaternion().setFromUnitVectors(from, to));
  }
  function ik2(b1, b2, b3, target, pole) {
    const a = wpos(b1), b = wpos(b2), c = wpos(b3);
    const l1 = a.distanceTo(b), l2 = b.distanceTo(c);
    const d = target.clone().sub(a), len = THREE.MathUtils.clamp(d.length(), Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.999); d.normalize();
    const x = (l1 * l1 - l2 * l2 + len * len) / (2 * len), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const pd = pole.clone().sub(a); pd.addScaledVector(d, -pd.dot(d)).normalize();
    const mid = a.clone().addScaledVector(d, x).addScaledVector(pd, h);
    aim(b1, b, mid);
    aim(b2, wpos(b3), a.clone().addScaledVector(d, len));
  }

  const PATTERNS = ["solid", "stripes", "split", "chevron", "camo", "fade"];
  // livery -> colours (hex strings) with the defaults an old event gets from its team colour and number
  function normLivery(color, number, lv) {
    lv = lv || {}; const k = { jersey: lv.kit_primary, pants: lv.kit_secondary, helmet: lv.kit_primary, ...(lv.kit || {}) }, primary = lv.primary || color || "#e10600";
    const dark = "#" + new THREE.Color(primary).multiplyScalar(0.35).getHexString(THREE.SRGBColorSpace);
    return { primary, secondary: lv.secondary || "#f4f4f0", accent: lv.accent || "#111111", plate: lv.plate || "#f4f4f0", number: lv.number ?? number,
      pattern: Math.max(0, PATTERNS.indexOf(lv.pattern)), plain: !lv.primary,
      kit: { jersey: k.jersey || primary, pants: k.pants || (lv.primary ? "#15171c" : primary), helmet: k.helmet || primary, gloves: k.gloves || "#15171c", glovesSet: !!k.gloves } };
  }
  function make({ color = "#e10600", number = "", name = "", livery = null } = {}) {
    let LV = normLivery(color, number, livery);
    const team = new THREE.Color(LV.primary);
    const U = { team, sec: new THREE.Color(LV.secondary), acc: new THREE.Color(LV.accent), pat: { value: LV.pattern }, jersey: new THREE.Color(LV.kit.jersey), pants: new THREE.Color(LV.kit.pants),
      helmet: new THREE.Color(LV.kit.helmet), gloves: new THREE.Color(LV.kit.gloves), gloveOn: { value: LV.kit.glovesSet ? 1 : 0 } };
    const root = new THREE.Group(); root.name = "mxbike:" + name;
    const chassis = new THREE.Group(); chassis.name = "chassis"; root.add(chassis);
    const bike = bikeT.clone(true);
    const matMap = new Map();
    bike.traverse((o) => {
      if (!o.isMesh) return;
      if (!matMap.has(o.material)) matMap.set(o.material, bikeMaterial(o.material, U));
      o.material = matMap.get(o.material); o.castShadow = true; o.receiveShadow = true;
    });
    // LOD: each "<part>_lods" group holds <part>_lod0 / <part>_lod1 -> THREE.LOD (the parts move, so each has its own LOD)
    const lods = [];
    const toLOD = (holder) => {
      const lod = new THREE.LOD(); lod.name = holder.name.replace("_lods", "_lod");
      const kids = [...holder.children].sort((a, b) => a.name.localeCompare(b.name));
      kids.forEach((k, i) => lod.addLevel(k, i === 0 ? 0 : lodDistance));
      holder.parent.add(lod); holder.parent.remove(holder); lods.push(lod);
    };
    const holders = []; bike.traverse((o) => { if (o.name.endsWith("_lods")) holders.push(o); });
    holders.forEach(toLOD);
    while (bike.children.length) chassis.add(bike.children[0]);
    const body = chassis.getObjectByName("body"), fork = chassis.getObjectByName("fork"), swing = chassis.getObjectByName("swingarm");
    const wheelFront = chassis.getObjectByName("wheelFront"), wheelRear = chassis.getObjectByName("wheelRear");
    const forkAxis = V(info.forkAxis), forkTravel = 0.24, rearTravel = 0.25;
    const swingLen = V(info.wheelRear).distanceTo(V(info.swingPivot));

    // number plates (front + both sides)
    let numTex = numberTexture(LV.number, team, LV.plate);
    const plateMat = new THREE.MeshStandardMaterial({ map: numTex, color: 0xc8c8c8, roughness: 0.6, metalness: 0, alphaTest: 0.5, transparent: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const addPlate = (hit, geo, normalOverride) => {
      if (!hit) return;
      const n = normalOverride ? V(normalOverride).normalize() : V(hit.n).normalize();
      const p = new THREE.Mesh(geo, plateMat); p.name = "plate";
      p.position.copy(V(hit.p)).addScaledVector(n, 0.006);
      p.lookAt(p.position.clone().add(n));
      if (Math.abs(n.y) < 0.9) { p.up.set(0, 1, 0); p.lookAt(p.position.clone().add(n)); }
      p.castShadow = false; body.add(p);
    };
    addPlate(info.plates.side[0], plateGeoSide, [0, 0.05, 1]);
    addPlate(info.plates.side[1], plateGeoSide, [0, 0.05, -1]);
    addPlate(info.plates.front, plateGeoFront, [info.plates.front.n[0], info.plates.front.n[1], 0]);

    // rider
    const rider = SkeletonUtils.clone(riderT); rider.name = "rider";
    const rMat = new Map(); const rMeshes = [];
    rider.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      if (!rMat.has(o.material)) rMat.set(o.material, riderMaterial(o.material, U));
      o.material = rMat.get(o.material); o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; rMeshes.push(o);
    });
    rMeshes.sort((a, b) => a.name.localeCompare(b.name));
    { const holder = rMeshes[0].parent, lod = new THREE.LOD(); lod.name = "rider_lod";
      rMeshes.forEach((m, i) => lod.addLevel(m, i === 0 ? 0 : lodDistance)); holder.add(lod); lods.push(lod); }
    const seatMount = new THREE.Group(); seatMount.name = "riderSeat"; chassis.add(seatMount);
    const groundMount = new THREE.Group(); groundMount.name = "riderDown"; root.add(groundMount);
    seatMount.add(rider);
    const B = (p) => findBone(rider, p);
    const bones = {
      hip: B("CC_Base_Hip"), waist: B("CC_Base_Waist"), sp1: B("CC_Base_Spine01"), sp2: B("CC_Base_Spine02"),
      neck: B("CC_Base_NeckTwist01"), head: B("CC_Base_Head"),
      L: { up: B("CC_Base_L_Upperarm"), fo: B("CC_Base_L_Forearm"), ha: B("CC_Base_L_Hand"), th: B("CC_Base_L_Thigh"), ca: B("CC_Base_L_Calf"), ft: B("CC_Base_L_Foot"), to: B("CC_Base_L_ToeBase_") },
      R: { up: B("CC_Base_R_Upperarm"), fo: B("CC_Base_R_Forearm"), ha: B("CC_Base_R_Hand"), th: B("CC_Base_R_Thigh"), ca: B("CC_Base_R_Calf"), ft: B("CC_Base_R_Foot"), to: B("CC_Base_R_ToeBase_") },
    };
    const posed = []; rider.traverse((o) => { if (o.isBone) posed.push([o, o.quaternion.clone()]); });
    // hand bones for the grip pose
    rider.updateMatrixWorld(true);
    const hands = {};
    for (const s of ["L", "R"]) {
      const f = (n) => B("CC_Base_" + s + "_" + n + "_");
      hands[s] = {
        mid: f("Mid1"), index: f("Index1"), pinky: f("Pinky1"),
        curl: ["Index", "Mid", "Ring", "Pinky"].map((n) => [1, 2, 3].map((k) => f(n + k))),
        thumb: [1, 2, 3].map((k) => f("Thumb" + k)),
      };
      hands[s].len = wpos(hands[s].mid).distanceTo(wpos(bones[s].ha));
    }

    const st = { f: 0, r: 0, lx: 0, ly: 0, air: false, down: false, dirty: true };
    const grips = info.grips.map(V), pegs = info.pegs.map(V);   // [0] = left (-z), [1] = right (+z)

    function pose() {
      st.dirty = false;
      for (const [b, q] of posed) b.quaternion.copy(q);
      if (st.down) {   // lying beside the bike, face down, limbs loose
        groundMount.add(rider);
        rider.rotation.set(0, 0.6, -Math.PI / 2);   // head first, face down, thrown ahead and to the left
        const H = new THREE.Vector3(0.75, 0.13, -1.55);
        rider.position.copy(H).sub(hipRest.clone().applyEuler(rider.rotation));
        rider.updateMatrixWorld(true);
        return;
      }
      if (rider.parent !== seatMount) seatMount.add(rider);
      rider.rotation.set(0, 0, 0);
      const lx = st.lx, ly = st.ly, air = st.air;
      // hips: attack position over the pegs, shifted by the rider's weight
      const hip = new THREE.Vector3(-0.21 + 0.12 * ly - (air ? 0.03 : 0), (air ? 0.99 : 1.05) - 0.03 * Math.abs(ly), 0.10 * lx);
      rider.position.copy(hip).sub(hipRest);
      root.updateMatrixWorld(true);
      // torso pitch forward (about the bike's Z axis) + roll toward the lean
      const pitch = THREE.MathUtils.degToRad((air ? 56 : 50) + 14 * ly);
      const toW = (v) => v.clone().transformDirection(chassis.matrixWorld);
      const zAx = toW(new THREE.Vector3(0, 0, 1)), xAx = toW(new THREE.Vector3(1, 0, 0));
      for (const [b, k] of [[bones.waist, 0.3], [bones.sp1, 0.35], [bones.sp2, 0.35]]) {
        rotateWorld(b, new THREE.Quaternion().setFromAxisAngle(zAx, -pitch * k));
        rotateWorld(b, new THREE.Quaternion().setFromAxisAngle(xAx, 0.18 * lx * k));
      }
      rotateWorld(bones.neck, new THREE.Quaternion().setFromAxisAngle(zAx, pitch * 0.5));
      rotateWorld(bones.head, new THREE.Quaternion().setFromAxisAngle(zAx, pitch * 0.3));
      // arms to the grips, elbows up and out; then the hand is laid over the grip and the fingers wrap it
      for (const [s, i] of [["L", 0], ["R", 1]]) {
        const side = i === 0 ? -1 : 1, b = bones[s], h = hands[s];
        // knuckles just above the bar, fingers pointing forward and down over it, index finger inboard
        const fDes = toW(new THREE.Vector3(1, -0.45, 0)).normalize();
        const aDes = toW(new THREE.Vector3(0, 0, side)); aDes.addScaledVector(fDes, -aDes.dot(fDes)).normalize();
        const knuckle = chassis.localToWorld(grips[i].clone().add(new THREE.Vector3(-0.012, 0.028, side * 0.018)));
        const wristT = knuckle.clone().addScaledVector(fDes, -h.len);
        const sh = wpos(b.up);
        const pole = chassis.localToWorld(chassis.worldToLocal(sh.clone()).add(new THREE.Vector3(-0.25, 0.25, side * 0.55)));
        ik2(b.up, b.fo, b.ha, wristT, pole);
        // hand frame now -> wanted frame
        const f0 = wpos(h.mid).sub(wpos(b.ha)).normalize();
        const a0 = wpos(h.pinky).sub(wpos(h.index)); a0.addScaledVector(f0, -a0.dot(f0)).normalize();
        const m0 = new THREE.Matrix4().makeBasis(f0, a0, new THREE.Vector3().crossVectors(f0, a0));
        const m1 = new THREE.Matrix4().makeBasis(fDes, aDes, new THREE.Vector3().crossVectors(fDes, aDes));
        rotateWorld(b.ha, new THREE.Quaternion().setFromRotationMatrix(m1.multiply(m0.transpose())));
        // curl: about the across-hand axis, toward the palm
        for (const chain of h.curl) chain.forEach((bn, k) => rotateWorld(bn, new THREE.Quaternion().setFromAxisAngle(aDes, -side * [1.05, 1.25, 0.8][k])));
        h.thumb.forEach((bn, k) => rotateWorld(bn, new THREE.Quaternion().setFromAxisAngle(fDes, side * [0.35, 0.5, 0.4][k])));
      }
      // legs to the pegs (inside foot comes off in a hard lean on the ground)
      for (const [s, i] of [["L", 0], ["R", 1]]) {
        const side = i === 0 ? -1 : 1, b = bones[s];
        const inside = !air && lx * side > 0.35 ? Math.min(1, (lx * side - 0.35) / 0.4) : 0;
        const peg = pegs[i].clone().add(new THREE.Vector3(-0.11, 0.085, side * 0.02));
        const out = new THREE.Vector3(0.34, 0.20, side * 0.42);
        const ankle = chassis.localToWorld(peg.lerp(out, inside));
        const pole = chassis.localToWorld(chassis.worldToLocal(wpos(b.th)).add(new THREE.Vector3(1.0, 0.0, side * (air ? 0.02 : 0.12 + 0.3 * inside))));
        ik2(b.th, b.ca, b.ft, ankle, pole);
        if (b.to) aim(b.ft, wpos(b.to), ankle.clone().add(toW(new THREE.Vector3(0.14, -0.07 + 0.08 * inside, side * 0.01))));
      }
      rider.updateMatrixWorld(true);
    }

    function applySuspension() {
      const f = st.down ? 0 : st.f, r = st.down ? 0 : st.r;
      fork.position.copy(forkAxis).multiplyScalar(f * forkTravel);
      const ang = Math.asin(Math.min(0.95, (r * rearTravel) / swingLen));
      swing.rotation.z = -ang;
      // chassis sinks so the tyres stay on the ground
      const df = f * forkTravel * forkAxis.y, dr = r * rearTravel;
      if (!st.down) {
        chassis.position.set(0, -(df + dr) / 2, 0);
        chassis.rotation.set(0, 0, (dr - df) / info.wheelbase);
      }
    }

    const rig = {
      root, wheelFront, wheelRear, fork, swingarm: swing, chassis, rider, lods,
      wheelRadius: info.wheelRadius, wheelbase: info.wheelbase, name, number, color,
      lod: true,
      roll(ds) { wheelFront.rotation.z -= ds / info.wheelRadius; wheelRear.rotation.z -= ds / info.wheelRadius; },
      setSuspension(f = 0, r = 0) {
        f = THREE.MathUtils.clamp(f, 0, 1); r = THREE.MathUtils.clamp(r, 0, 1);
        if (Math.abs(f - st.f) < 1e-3 && Math.abs(r - st.r) < 1e-3) return;
        st.f = f; st.r = r; applySuspension();
      },
      setLean(x = 0, y = 0) {
        x = THREE.MathUtils.clamp(x, -1, 1); y = THREE.MathUtils.clamp(y, -1, 1);
        if (Math.abs(x - st.lx) < 0.01 && Math.abs(y - st.ly) < 0.01 && !st.dirty) return;
        st.lx = x; st.ly = y; pose();
      },
      setAirborne(a) { a = !!a; if (a === st.air) return; st.air = a; pose(); },
      setDown(d) {
        d = !!d; if (d === st.down) return; st.down = d;
        if (d) { chassis.position.set(0, 0.36, 0); chassis.rotation.set(-1.38, 0, 0.12); }
        applySuspension(); pose();
      },
      // repaint in place (the livery editor's preview): colours, pattern, kit, plate and number
      setLivery(l) {
        LV = normLivery(color, number, l);
        U.team.set(LV.primary); U.sec.set(LV.secondary); U.acc.set(LV.accent); U.pat.value = LV.pattern;
        U.jersey.set(LV.kit.jersey); U.pants.set(LV.kit.pants); U.helmet.set(LV.kit.helmet); U.gloves.set(LV.kit.gloves); U.gloveOn.value = LV.kit.glovesSet ? 1 : 0;
        const old = numTex; numTex = numberTexture(LV.number, U.team, LV.plate); plateMat.map = numTex; plateMat.needsUpdate = true; old.dispose();
        rig.color = LV.primary; rig.number = LV.number;
      },
      setLodDistance(dist) { for (const l of lods) if (l.levels[1]) l.levels[1].distance = dist; },
      dispose() { numTex.dispose(); plateMat.dispose(); for (const m of matMap.values()) m.dispose(); for (const m of rMat.values()) m.dispose(); },
    };
    applySuspension(); pose();
    return rig;
  }

  return { make, credits: CREDITS, info };
}
