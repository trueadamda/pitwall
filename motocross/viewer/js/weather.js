// v3 weather effects (SPEC.md §5, §12): rain streaks around the camera and the per-frame weather state
// (overcast / heat / wetness) the world and the dust use. Events without weather data get the clear-day look.
import * as THREE from "three";

// Rain: one LineSegments object of short streaks in a box that wraps around the camera, animated in the vertex
// shader (no per-frame CPU work). Intensity 0..1 scales both how many streaks are drawn and their opacity.
export function makeRain(scene, { count = 9000, box = 46, height = 26 } = {}) {
  const pos = new Float32Array(count * 2 * 3), end = new Float32Array(count * 2), seed = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = Math.random() * box, y = Math.random() * height, z = Math.random() * box, r = Math.random();
    for (let k = 0; k < 2; k++) { const j = i * 2 + k; pos.set([x, y, z], j * 3); end[j] = k; seed[j] = r; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
  g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uBox: { value: box }, uH: { value: height }, uAlpha: { value: 0 }, uWind: { value: new THREE.Vector2(1.6, 0.7) } },
    vertexShader: `attribute float aEnd; attribute float aSeed; uniform float uTime; uniform vec3 uCam; uniform float uBox; uniform float uH; uniform vec2 uWind;
      varying float vA;
      void main(){
        float speed = 9.0 + 4.0 * aSeed;
        vec3 p = position;
        p.y = mod(p.y - uTime * speed, uH);
        p.xz += uWind * (uH - p.y) * 0.12;
        // wrap the box around the camera
        vec3 o = uCam - vec3(uBox * 0.5, uH * 0.45, uBox * 0.5);
        p.x = o.x + mod(p.x - o.x, uBox); p.z = o.z + mod(p.z - o.z, uBox); p.y = o.y + p.y;
        // streak: the second vertex trails upwind
        p += aEnd * vec3(uWind.x * 0.05, 0.55 + 0.25 * aSeed, uWind.y * 0.05);
        float d = distance(p, uCam);
        vA = aEnd * 0.15 + (1.0 - aEnd) * 0.85; vA *= smoothstep(0.6, 3.0, d) * (1.0 - smoothstep(uBox * 0.3, uBox * 0.5, d));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `uniform float uAlpha; varying float vA; void main(){ gl_FragColor = vec4(0.78, 0.82, 0.88, vA * uAlpha); }`,
    transparent: true, depthWrite: false, fog: false,
  });
  const lines = new THREE.LineSegments(g, mat);
  lines.frustumCulled = false; lines.userData.noAO = true; lines.renderOrder = 2; lines.visible = false;
  scene.add(lines);
  let time = 0;
  return {
    object: lines,
    update(camera, intensity, dt) {
      const on = intensity > 0.02;
      lines.visible = on; if (!on) return;
      time += dt;
      mat.uniforms.uTime.value = time; mat.uniforms.uCam.value.copy(camera.position);
      mat.uniforms.uAlpha.value = 0.25 + 0.4 * Math.min(1, intensity);
      g.setDrawRange(0, 2 * Math.round(count * Math.min(1, 0.15 + intensity)));
    },
  };
}

// Weather state for the event: preset, ambient, how overcast / hot it looks at a given moment.
const BASE_OVERCAST = { clear: 0, heat: 0, rain: 0.7, drying: 0.35, storm: 0.25 };
export function weatherInfo(ev) {
  const w = ev.weather || null;
  const preset = w ? String(w.preset || "clear") : null;
  const ambient = w && w.ambient_c != null ? +w.ambient_c : null;
  const heat = preset === "heat" ? 1 : ambient != null ? Math.max(0, Math.min(1, (ambient - 28) / 8)) : 0;
  return {
    has: !!w, preset, ambient, heat,
    // overcast 0..1 from the preset and the rain at the moment (rain 0..1)
    overcast(rain) { return Math.min(1, Math.max(BASE_OVERCAST[preset] || 0, rain * 1.15)); },
  };
}
