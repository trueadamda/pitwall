// Dust and roost (SPEC §23): big, lingering, sunlit dust plumes behind bikes on dry ground, a haze where the pack has just
// passed, wet roost on mud. One InstancedBufferGeometry of soft billboards (one draw call), simulated on the CPU in a ring
// buffer (pool size capped; ?quality=low is smaller and unsorted), sorted back to front every other frame.
//
//   const dust = createDust(scene, TG, { sunDir: world.sunDir, heat: WX.heat, wind: [1.6, 0.7], quality: "high" | "low" });
//   each frame:  dust.update(dt, riders, camera)      dt = sim seconds advanced this frame (0 when paused; < 0 or a big jump = a seek)
//     riders: [{ x, y, z (world, the bike's ground point), vx, vz (world m/s), speed, onGround, moisture (0..1 under the wheels),
//                dust (0..1 from the replay frame field `dust`, optional), slip (0..1, optional), heat (optional) }]
//   dust.setWeather({ heat, wind: [x, z], sunColor, fog: scene.fog }) ; dust.reset() ; dust.dispose()
import * as THREE from "three";

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function createDust(scene, TG, opts = {}) {
  const LOW = opts.quality === "low" || new URLSearchParams(location.search).get("quality") === "low" || new URLSearchParams(location.search).get("q") === "low";
  const MAXP = opts.max ?? (LOW ? 900 : 3200);
  const AK = opts.alpha ?? 1.8;
  const rate = opts.rate ?? (LOW ? 0.5 : 1);
  const sunDir = (opts.sunDir ? opts.sunDir.clone() : new THREE.Vector3(0.5, 0.7, 0.5)).normalize();
  let wind = opts.wind || [1.6, 0.7], heat = opts.heat || 0;

  // ---- particle state (struct of arrays)
  const px = new Float32Array(MAXP), py = new Float32Array(MAXP), pz = new Float32Array(MAXP);
  const vx = new Float32Array(MAXP), vy = new Float32Array(MAXP), vz = new Float32Array(MAXP);
  const age = new Float32Array(MAXP).fill(1e9), life = new Float32Array(MAXP).fill(1), size0 = new Float32Array(MAXP), grow = new Float32Array(MAXP);
  const flo = new Float32Array(MAXP), alpha0 = new Float32Array(MAXP), rot = new Float32Array(MAXP), rotV = new Float32Array(MAXP), mud = new Float32Array(MAXP), grav = new Float32Array(MAXP), drag = new Float32Array(MAXP), buoy = new Float32Array(MAXP), seed = new Float32Array(MAXP);
  let head = 0;

  // ---- GPU
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index; geo.setAttribute("position", quad.attributes.position); geo.setAttribute("uv", quad.attributes.uv);
  const aP = new THREE.InstancedBufferAttribute(new Float32Array(MAXP * 4), 4), aC = new THREE.InstancedBufferAttribute(new Float32Array(MAXP * 4), 4);
  aP.setUsage(THREE.DynamicDrawUsage); aC.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aP", aP); geo.setAttribute("aC", aC);
  geo.instanceCount = 0;
  const fog = scene.fog;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSun: { value: sunDir }, uSunCol: { value: new THREE.Color(1.0, 0.93, 0.8) }, uFogCol: { value: new THREE.Color(0x92a6ba) },
      uFog: { value: new THREE.Vector2(fog ? fog.near : 450, fog ? fog.far : 7500) }, uDust: { value: new THREE.Color(0.8, 0.66, 0.47) }, uMud: { value: new THREE.Color(0.2, 0.14, 0.09) },
      uAmb: { value: 1 }, uLow: { value: LOW ? 1 : 0 },
    },
    vertexShader: `attribute vec4 aP; attribute vec4 aC; varying vec2 vUv; varying vec4 vC; varying vec3 vW; varying float vD;
      void main(){
        float cs = cos(aC.y), sn = sin(aC.y);
        vec2 q = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);
        vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 w = aP.xyz + (r * q.x + u * q.y) * aP.w;
        vUv = uv; vC = aC; vW = w; vD = distance(w, cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`,
    fragmentShader: `uniform vec3 uSun; uniform vec3 uSunCol; uniform vec3 uFogCol; uniform vec2 uFog; uniform vec3 uDust; uniform vec3 uMud; uniform float uAmb; uniform float uLow;
      varying vec2 vUv; varying vec4 vC; varying vec3 vW; varying float vD;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      void main(){
        vec2 c = vUv - 0.5; float d = length(c) * 2.0;
        if (d > 1.0) discard;
        float soft = 1.0 - smoothstep(0.05, 1.0, d); soft = soft * (1.2 - 0.2 * soft);
        float n = 1.0;
        if (uLow < 0.5) { vec2 p = c * 3.2 + vec2(vC.w * 17.0, vC.w * 9.0); n = 0.25 + 1.3 * (vn(p) * 0.6 + vn(p * 2.3 + 4.0) * 0.4); soft = clamp(soft * 1.25 - (1.0 - n) * 0.35, 0.0, 1.0); }
        float a = soft * n * vC.x;
        a *= smoothstep(0.5, 3.5, vD);                       // never a hard card in front of the lens
        vec3 base = mix(uDust, uMud, vC.z);
        // lit by the sun (forward scattering when the cloud is between us and the sun), soft sky fill, a little self-shadow underneath
        vec3 vdir = normalize(vW - cameraPosition);
        float fs = pow(max(dot(vdir, uSun), 0.0), 5.0);
        float under = 0.82 + 0.18 * smoothstep(-0.5, 0.5, c.y);
        vec3 col = base * (0.62 * uAmb + 0.5) * under * mix(vec3(1.0), uSunCol, 0.6);
        col += uSunCol * fs * 0.45 * (1.0 - vC.z) * a * 2.0 * uAmb;
        float f = smoothstep(uFog.x, uFog.y, vD);
        col = mix(col, uFogCol, f); a *= 1.0 - 0.6 * f;
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
      }`,
    transparent: true, depthWrite: false, depthTest: true, fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.userData.noAO = true; mesh.userData.env = 1;
  scene.add(mesh);

  const rnd = Math.random;
  // ---- emitters
  function spawn(x, y, z, ux, uy, uz, o) {
    const i = head; head = (head + 1) % MAXP;
    px[i] = x; py[i] = y; pz[i] = z; vx[i] = ux; vy[i] = uy; vz[i] = uz;
    age[i] = 0; flo[i] = y - 0.25; life[i] = o.life; size0[i] = o.size; grow[i] = o.grow; alpha0[i] = o.alpha * AK; rot[i] = rnd() * 6.283; rotV[i] = (rnd() - 0.5) * (o.spin ?? 0.5);
    mud[i] = o.mud || 0; grav[i] = o.grav || 0; drag[i] = o.drag ?? 1.2; buoy[i] = o.buoy || 0; seed[i] = rnd();
  }
  const acc = new Map();            // per rider: fractional emission carried over, previous position
  const prev = [];
  const cam = new THREE.Vector3();
  let order = [], orderAt = 0, frame = 0, windK = 1, gust = 0, tgust = 0;
  const O = { life: 0, size: 0, grow: 0, alpha: 0 };

  function emitRider(dt, r, k, camDist) {
    const sp = r.speed != null ? r.speed : Math.hypot(r.vx, r.vz);
    const pv = prev[k], x1 = r.x, z1 = r.z, y1 = r.y;
    const px0 = pv ? pv.x : x1, pz0 = pv ? pv.z : z1, py0 = pv ? pv.y : y1;
    prev[k] = { x: x1, y: y1, z: z1 };
    if (r.onGround === false || sp < 3 || (pv && Math.hypot(x1 - px0, z1 - pz0) > 8)) return;
    const m = r.moisture ?? 0, dry = 1 - smooth(0.12, 0.34, m), wet = smooth(0.42, 0.75, m);
    if (dry <= 0.01 && wet <= 0.01) return;
    const lod = camDist < 90 ? 1 : camDist < 220 ? 0.6 : camDist < 500 ? 0.3 : 0.12;      // fewer far from the lens, but they still leave a trail
    const hk = 1 + 0.7 * (r.heat ?? heat), slip = r.slip || 0;
    const ux = sp > 0.5 ? (r.vx ?? 0) / sp : 1, uz = sp > 0.5 ? (r.vz ?? 0) / sp : 0;
    // rear wheel position, kicked back
    const bx = -ux, bz = -uz;
    const want = (4 + sp * 1.6) * (1 + slip * 1.4) * rate * lod * hk * dt;
    let a = (acc.get(k) || 0) + want * dry;
    let aw = (acc.get("w" + k) || 0) + want * 0.8 * wet;
    const n = Math.floor(a), nw = Math.floor(aw);
    acc.set(k, a - n); acc.set("w" + k, aw - nw);
    const dens = r.dust != null ? 0.75 + 0.5 * r.dust : 1;
    for (let q = 0; q < n; q++) {
      const t = (q + rnd()) / n;
      const x = px0 + (x1 - px0) * t + bx * 0.7 + (rnd() - 0.5) * 0.5, z = pz0 + (z1 - pz0) * t + bz * 0.7 + (rnd() - 0.5) * 0.5, y = py0 + (y1 - py0) * t + 0.15 + rnd() * 0.25;
      const kind = rnd();
      if (kind < 0.5) {        // roost: a fast, fairly dense jet of dust thrown back and up that blooms
        const kick = 1.5 + rnd() * 3.5 + sp * 0.12;
        O.life = 1.8 + rnd() * 1.8; O.size = 0.7 + rnd() * 0.7; O.grow = 1.4 + rnd() * 1.2; O.alpha = (0.34 + rnd() * 0.18) * dens; O.mud = 0; O.grav = 1.2; O.drag = 1.7; O.buoy = 0.5; O.spin = 1;
        spawn(x, y, z, r.vx * 0.35 + bx * kick + (rnd() - 0.5) * 2.2, 1.5 + rnd() * 3.5, r.vz * 0.35 + bz * kick + (rnd() - 0.5) * 2.2, O);
      } else {                  // the plume: big, slow, lingers and drifts with the wind
        O.life = 4.5 + rnd() * 4.5; O.size = 1.6 + rnd() * 1.4; O.grow = 0.9 + rnd() * 0.9; O.alpha = (0.17 + rnd() * 0.1) * dens; O.mud = 0; O.grav = 0; O.drag = 1.1; O.buoy = 0.35 + rnd() * 0.5; O.spin = 0.3;
        spawn(x, y + 0.2, z, r.vx * 0.12 + bx * (0.5 + rnd()) + (rnd() - 0.5) * 1.6, 0.4 + rnd() * 1.2, r.vz * 0.12 + bz * (0.5 + rnd()) + (rnd() - 0.5) * 1.6, O);
      }
    }
    // wet roost: dark clods flung back and up on ballistic arcs, plus a little brown spray
    for (let q = 0; q < nw; q++) {
      const t = (q + rnd()) / nw, x = px0 + (x1 - px0) * t + bx * 0.7, z = pz0 + (z1 - pz0) * t + bz * 0.7, y = py0 + (y1 - py0) * t + 0.2;
      const big = rnd() < 0.55;
      O.life = big ? 0.9 + rnd() * 0.8 : 1.4 + rnd(); O.size = big ? 0.22 + rnd() * 0.3 : 0.7 + rnd() * 0.5; O.grow = big ? 0.1 : 1.2; O.alpha = big ? 0.8 : 0.28 * wet; O.mud = 1; O.grav = big ? 9.5 : 3; O.drag = big ? 0.15 : 1.5; O.buoy = 0; O.spin = 2;
      const kick = 2 + rnd() * 5 + sp * 0.15;
      spawn(x, y, z, r.vx * 0.3 + bx * kick + (rnd() - 0.5) * 3, 2.5 + rnd() * 4.5, r.vz * 0.3 + bz * kick + (rnd() - 0.5) * 3, O);
    }
    // the haze the pack leaves hanging over the line and around a rider who is in someone's dust
    const dd = r.dust != null ? r.dust : 0;
    let ah = (acc.get("h" + k) || 0) + (dry * (0.6 + sp * 0.05) * lod + dd * 14 * lod) * rate * hk * dt;
    const nh = Math.floor(ah); acc.set("h" + k, ah - nh);
    for (let q = 0; q < nh; q++) {
      const t = rnd();
      const x = px0 + (x1 - px0) * t + bx * (1 + rnd() * 4) + (rnd() - 0.5) * 5, z = pz0 + (z1 - pz0) * t + bz * (1 + rnd() * 4) + (rnd() - 0.5) * 5, y = py0 + 0.6 + rnd() * 2.6;
      O.life = 6 + rnd() * 5; O.size = 3.2 + rnd() * 3.2; O.grow = 0.5 + rnd() * 0.5; O.alpha = (0.06 + rnd() * 0.05 + dd * 0.05) * (dry > 0.2 ? 1 : 0.4); O.mud = 0; O.grav = 0; O.drag = 0.5; O.buoy = 0.1; O.spin = 0.15;
      spawn(x, y, z, r.vx * 0.05 + (rnd() - 0.5) * 0.8, 0.1 + rnd() * 0.4, r.vz * 0.05 + (rnd() - 0.5) * 0.8, O);
    }
  }

  function step(dt) {
    const wx = wind[0] * windK, wz = wind[1] * windK;
    tgust += dt; gust = 0.75 + 0.5 * Math.sin(tgust * 0.35) * Math.sin(tgust * 0.91 + 1.3);
    for (let i = 0; i < MAXP; i++) {
      const a = age[i]; if (a >= life[i]) continue;
      age[i] = a + dt;
      const k = Math.exp(-drag[i] * dt);
      // light wind blends into the drift (stronger higher up and as the particle ages), buoyancy lifts hot dust that slows
      const wf = (0.25 + 0.75 * smooth(0, 2.5, a)) * (1 + 0.12 * (py[i] - 0));
      vx[i] = (vx[i] - wx * gust * wf) * k + wx * gust * wf; vz[i] = (vz[i] - wz * gust * wf) * k + wz * gust * wf;
      vy[i] = vy[i] * k + (buoy[i] * Math.exp(-a * 0.5) - grav[i]) * dt;
      px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
      if (grav[i] > 5 && vy[i] < 0 && py[i] < flo[i]) age[i] = life[i];      // a clod that lands is gone
      rot[i] += rotV[i] * dt;
    }
  }

  function write() {
    // back to front (every other frame; the order barely changes)
    if (!LOW && (frame++ & 1) === 0) {
      order.length = 0;
      for (let i = 0; i < MAXP; i++) if (age[i] < life[i]) { const dx = px[i] - cam.x, dy = py[i] - cam.y, dz = pz[i] - cam.z; order.push(i); dist2[i] = dx * dx + dy * dy + dz * dz; }
      order.sort((a, b) => dist2[b] - dist2[a]);
    } else if (LOW) { order.length = 0; for (let i = 0; i < MAXP; i++) if (age[i] < life[i]) order.push(i); }
    const P = aP.array, C = aC.array; let n = 0;
    for (const i of order) {
      if (age[i] >= life[i]) continue;           // died since the sort
      const u = age[i] / life[i], fin = smooth(0, 0.07, u), fout = Math.pow(1 - u, 1.4);
      P[n * 4] = px[i]; P[n * 4 + 1] = py[i]; P[n * 4 + 2] = pz[i]; P[n * 4 + 3] = size0[i] + grow[i] * age[i];
      C[n * 4] = alpha0[i] * fin * fout; C[n * 4 + 1] = rot[i]; C[n * 4 + 2] = mud[i]; C[n * 4 + 3] = seed[i];
      n++;
    }
    geo.instanceCount = n; aP.needsUpdate = true; aC.needsUpdate = true;
  }
  const dist2 = new Float32Array(MAXP);

  const api = {
    mesh, get count() { return geo.instanceCount; },
    setWeather({ heat: h, wind: w, sunColor, fog: f } = {}) {
      if (h != null) { heat = h; mat.uniforms.uDust.value.setRGB(0.8, 0.66, 0.47).lerp(new THREE.Color(0.88, 0.76, 0.58), h); }
      if (w) wind = w;
      if (sunColor) mat.uniforms.uSunCol.value.copy(sunColor);
      if (f) { mat.uniforms.uFogCol.value.copy(f.color); mat.uniforms.uFog.value.set(f.near, f.far); }
    },
    reset() { age.fill(1e9); head = 0; acc.clear(); prev.length = 0; geo.instanceCount = 0; },
    update(dt, riders, camera) {
      camera.getWorldPosition(cam);
      const f = scene.fog; if (f) { mat.uniforms.uFogCol.value.copy(f.color); mat.uniforms.uFog.value.set(f.near, f.far); }
      if (dt < 0 || dt > 0.5) { api.reset(); dt = 0; }
      if (dt > 0) {
        const sub = dt > 0.05 ? Math.ceil(dt / 0.05) : 1, h = dt / sub;      // big steps (fast playback) are split so the plumes stay smooth
        if (riders) riders.forEach((r, k) => { if (r) emitRider(dt, r, k, Math.hypot(r.x - cam.x, r.z - cam.z)); });
        for (let q = 0; q < sub; q++) step(h);
      } else if (riders) riders.forEach((r, k) => { if (r) prev[k] = { x: r.x, y: r.y, z: r.z }; });
      write();
    },
    dispose() { scene.remove(mesh); geo.dispose(); mat.dispose(); },
  };
  return api;
}
