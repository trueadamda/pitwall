// The mechanics area (SPEC §9) and the paddock: a concrete lane split from the start straight by a wall of concrete
// barriers, painted lines and the box, "MECHANICS AREA" arches at entry and exit, team canopies with tool chests,
// generators, fuel cans, tyre stacks and stands, mechanics with pit boards at the wall; behind it the team rigs
// (tractor + trailer with an awning), vans, a hospitality marquee and a row of portable toilets.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { canvasTex, pbr, instanced, colored, instanceProp, matOf, bannerBox } from "./util.js";
import { makePeople } from "./people.js";
import { trussMaterial, trussGeo } from "./start.js";

export function buildPits(ctx) {
  const { renderer, scene, TG, r, PL, heightAt, paddock, riders, flats } = ctx;
  const up = new THREE.Vector3(0, 1, 0);
  const flatQ = (yaw) => new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)).premultiply(new THREE.Quaternion().setFromAxisAngle(up, yaw));
  const teams = riders.slice(0, Math.min(riders.length, 16));

  if (PL) {
    const { entry, exit, box, sg, w, offAt, ramp: RAMP } = PL;
    const C = pbr("concrete");
    const laneY = (s) => TG.zAt(s) + 0.03;
    const cOf = (s) => TG.hwAt(s) + offAt(s);   // lane centre beyond the edge
    // ------------------------------------------------------------ lane surface (+ skirt down to the ground)
    {
      const pos = [], uv = [], col = [], idx = [];
      const nS = Math.ceil(exit - entry);
      for (let k = 0; k <= nS; k++) {
        const s = entry + k, hw = TG.hwAt(s), c = cOf(s), y = laneY(s);
        const dIn = sg * Math.max(hw + 0.15, c - w / 2), dOut = sg * (c + w / 2 + 0.6);
        const pIn = TG.worldAt(s, dIn), pOut = TG.worldAt(s, dOut);
        const gIn = Math.min(y - 0.1, heightAt(pIn.x, pIn.z) - 0.3), gOut = Math.min(y - 0.1, heightAt(pOut.x, pOut.z) - 0.3);
        pos.push(pIn.x, gIn, pIn.z, pIn.x, y, pIn.z, pOut.x, y, pOut.z, pOut.x, gOut, pOut.z);
        const u0 = Math.abs(dIn) / 2.5, u1 = Math.abs(dOut) / 2.5, v = s / 2.5;
        uv.push(u0, v - 0.2, u0, v, u1, v, u1, v + 0.2);
        for (const cc of [0.55, 1, 1, 0.55]) col.push(cc, cc, cc);
        if (k) { const a = (k - 1) * 4, b = k * 4; for (let j = 0; j < 3; j++) idx.push(a + j, b + j, a + j + 1, a + j + 1, b + j, b + j + 1); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx); g.computeVertexNormals();
      const lane = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: C.map, normalMap: C.normalMap, roughnessMap: C.arm, vertexColors: true, color: 0xcfcac0, roughness: 1, side: THREE.DoubleSide }));
      lane.receiveShadow = true; scene.add(lane);
    }
    // ------------------------------------------------------------ paint: edge lines, the speed-limit lines, the box, "PIT" lettering
    {
      const strips = [];   // [sA, sB, dCentreFn, width, colour]
      const paint = (sA, sB, dOf, wd, hex) => {
        const pos = [], idx = [];
        for (let s = sA, k = 0; s <= sB + 1e-6; s += 1, k++) {
          const d = dOf(s), y = laneY(s) + 0.012, a = TG.worldAt(s, d - wd / 2, y), b = TG.worldAt(s, d + wd / 2, y);
          pos.push(a.x, a.y, a.z, b.x, b.y, b.z); if (k) idx.push((k - 1) * 2, k * 2, (k - 1) * 2 + 1, (k - 1) * 2 + 1, k * 2, k * 2 + 1);
        }
        strips.push({ pos, idx, hex });
      };
      const sIn = entry + RAMP, sOut = exit - RAMP;
      paint(sIn - 4, sOut + 4, (s) => sg * (cOf(s) + w / 2 - 0.15), 0.15, 0xf2f2ee);
      paint(entry + 2, exit - 2, (s) => sg * (cOf(s) - w / 2 + 0.15), 0.15, 0xf2f2ee);
      for (const s0 of [sIn, sOut]) for (let k = -1; k <= 1; k += 2) paint(s0 + k * 0.4 - 0.2, s0 + k * 0.4 + 0.2, (s) => sg * cOf(s), w - 0.4, 0xf2f2ee);
      const merged = (hex) => {
        const L = strips.filter((x) => x.hex === hex); if (!L.length) return;
        const pos = [], idx = []; for (const st of L) { const o = pos.length / 3; pos.push(...st.pos); idx.push(...st.idx.map((i) => i + o)); }
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.7, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
        m.receiveShadow = true; scene.add(m);
      };
      merged(0xf2f2ee);
      // the box and lettering
      const txt = canvasTex(renderer, 512, 256, (c, W, Hh) => {
        c.clearRect(0, 0, W, Hh); c.strokeStyle = "#ffd23f"; c.lineWidth = 14; c.strokeRect(10, 10, W - 20, Hh - 20);
        c.fillStyle = "rgba(255,210,63,0.9)"; c.font = "900 120px Arial"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("BOX", W / 2, Hh / 2 + 6);
      }, { repeat: false });
      const boxM = new THREE.Mesh(new THREE.PlaneGeometry(7, w - 0.6), new THREE.MeshStandardMaterial({ map: txt, transparent: true, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
      boxM.quaternion.copy(flatQ(TG.headingAt(box))); boxM.position.copy(TG.worldAt(box, sg * cOf(box), laneY(box) + 0.015)); boxM.receiveShadow = true; scene.add(boxM);
      const lim = canvasTex(renderer, 512, 256, (c, W, Hh) => {
        c.clearRect(0, 0, W, Hh); c.fillStyle = "rgba(245,245,240,0.92)"; c.font = "900 104px Arial"; c.textAlign = "center"; c.textBaseline = "middle";
        c.fillText("PIT", W / 2, 70); c.font = "900 76px Arial"; c.fillText((PL.speed_limit ?? 7.5) + " m/s", W / 2, 186);
      }, { repeat: false });
      for (const s0 of [sIn + 5, sOut - 5]) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 2.1), new THREE.MeshStandardMaterial({ map: lim, transparent: true, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
        m.quaternion.copy(flatQ(TG.headingAt(s0) - Math.PI / 2)); m.position.copy(TG.worldAt(s0, sg * cOf(s0), laneY(s0) + 0.015)); m.receiveShadow = true; scene.add(m);
      }
    }
    // ------------------------------------------------------------ pit wall: concrete barriers (Poly Haven model) between track and lane
    {
      const mats = [];
      const sA = entry + RAMP * 0.75, sB = exit - RAMP * 0.75;
      for (let s = sA; s < sB; s += 1.56) {
        const d = sg * (cOf(s) - w / 2 - 0.42), p = TG.worldAt(s, d, Math.min(laneY(s), TG.zAt(s)) - 0.03);
        mats.push(matOf(p, TG.headingAt(s), 1.0));
      }
      instanceProp(scene, "barrier", mats);
      // a mesh debris fence on top of the wall (keeps roost out of the mechanics area)
      const net = canvasTex(renderer, 64, 64, (c, W, Hh) => { c.clearRect(0, 0, W, Hh); c.strokeStyle = "rgba(30,30,30,0.95)"; c.lineWidth = 3; for (let k = -W; k < W * 2; k += 12) { c.beginPath(); c.moveTo(k, 0); c.lineTo(k + Hh, Hh); c.moveTo(k + Hh, 0); c.lineTo(k, Hh); c.stroke(); } });
      const pos = [], uv = [], idx = [];
      for (let s = sA, k = 0; s <= sB; s += 2, k++) {
        const d = sg * (cOf(s) - w / 2 - 0.42), p = TG.worldAt(s, d), y = Math.min(laneY(s), TG.zAt(s)) + 0.8;
        pos.push(p.x, y, p.z, p.x, y + 1.1, p.z); uv.push(s / 1.2, 0, s / 1.2, 1.1 / 1.2);
        if (k) idx.push((k - 1) * 2, k * 2, (k - 1) * 2 + 1, (k - 1) * 2 + 1, k * 2, k * 2 + 1);
      }
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
      net.wrapS = net.wrapT = THREE.RepeatWrapping;
      scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: net, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.8 })));
    }
    // ------------------------------------------------------------ "MECHANICS AREA" arches at the entry and the exit
    {
      const truss = trussMaterial(renderer, 0xe4e7eb);
      const sign = canvasTex(renderer, 1024, 160, (c, W, Hh) => {
        c.fillStyle = "#ffd23f"; c.fillRect(0, 0, W, Hh); c.fillStyle = "#0c1018"; c.fillRect(0, Hh - 16, W, 16); c.fillRect(0, 0, W, 8);
        c.font = "italic 900 96px 'Titillium Web', Arial, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("MECHANICS AREA", W / 2, Hh / 2 + 2);
      }, { repeat: false });
      const signM = new THREE.MeshStandardMaterial({ map: sign, roughness: 0.6, emissive: 0xffffff, emissiveMap: sign, emissiveIntensity: 0.08 });
      const dark = new THREE.MeshStandardMaterial({ color: 0x1b2130, roughness: 0.5 });
      for (const s0 of [entry + RAMP + 1.5, exit - RAMP - 1.5]) {
        const h = TG.headingAt(s0), c = cOf(s0), y = laneY(s0), span = w + 2.4, H = 5.0;
        const g = mergeGeometries([trussGeo(H, 0.45).translate(0, 0, -span / 2), trussGeo(H, 0.45).translate(0, 0, span / 2), trussGeo(span + 0.45, 0.45).rotateX(Math.PI / 2).translate(0, H, -span / 2 - 0.22)]);
        const arch = new THREE.Mesh(g, truss); arch.position.copy(TG.worldAt(s0, sg * c, y)); arch.rotation.y = h; arch.castShadow = true; scene.add(arch);
        const b = new THREE.Mesh(bannerBox(0.2, 1.15, span - 0.2, 0.003, 0.03), signM);
        b.position.copy(TG.worldAt(s0, sg * c, y + H - 0.62)); b.rotation.y = h; b.castShadow = true; scene.add(b);
      }
    }
    // ------------------------------------------------------------ team boxes along the lane: canopy, tools, stand, tyres, mechanics, boards
    {
      const sA = entry + RAMP + 5, sB = exit - RAMP - 3, slots = [];
      for (let s = sA; s <= sB && slots.length < teams.length + 1; s += 6.6) slots.push(s);
      // the official box (PL.box) gets the canopy nearest it, in the event's own red
      const canopyG = mergeGeometries([
        colored(new THREE.ConeGeometry(2.25, 0.75, 4, 1, true).rotateY(Math.PI / 4).translate(0, 3.25, 0), 0xffffff),
        colored(new THREE.BoxGeometry(3.15, 0.28, 3.15).translate(0, 2.74, 0), 0xffffff),
        ...[[-1.55, -1.55], [1.55, -1.55], [-1.55, 1.55], [1.55, 1.55]].map(([x, z]) => colored(new THREE.CylinderGeometry(0.035, 0.035, 2.75, 5).translate(x, 1.37, z), 0xd8dde4)),
      ]);
      const benchG = mergeGeometries([
        colored(new THREE.BoxGeometry(1.6, 0.06, 0.7).translate(0, 0.86, 0), 0xd8dde4),
        ...[[-0.75, -0.3], [0.75, -0.3], [-0.75, 0.3], [0.75, 0.3]].map(([x, z]) => colored(new THREE.BoxGeometry(0.04, 0.86, 0.04).translate(x, 0.43, z), 0x888888)),
        // a bike stand and a spare wheel leaning on it
        colored(new THREE.BoxGeometry(0.42, 0.36, 0.32).translate(1.5, 0.18, 0.6), 0x1b1d22),
        colored(new THREE.TorusGeometry(0.34, 0.07, 6, 16).translate(1.95, 0.36, 0.6), 0x151515),
      ]);
      const tyreG = mergeGeometries([0, 1, 2, 3].map((k) => colored(new THREE.TorusGeometry(0.32, 0.11, 6, 14).rotateX(Math.PI / 2).translate(0, 0.11 + k * 0.22, 0), 0x161616)));
      const canopies = [], benches = [], tyres = [], chests = [], gens = [], cans = [], mechs = [], boardsP = [], boards = [];
      slots.forEach((s, i) => {
        const h = TG.headingAt(s), c = cOf(s), y = laneY(s);
        const team = teams[i % teams.length], official = Math.abs(s - box) < 3.4;
        const at = (dd, ds = 0, yy = 0) => TG.worldAt(s + ds, sg * (c + w / 2 + dd), y + yy);
        canopies.push({ p: at(2.2), yaw: h, c: official ? 0xff2d55 : team.color });
        benches.push({ p: at(3.2, -0.6), yaw: h });
        tyres.push({ p: at(1.4, 1.6), yaw: r() * 6 });
        chests.push(matOf(at(3.4, 1.0), h + Math.PI / 2 * sg, 1.0));
        if (i % 2 === 0) gens.push(matOf(at(4.0, -1.8), h + r(), 1.0));
        cans.push(matOf(at(0.9, -1.6), h + r(), 1.0), matOf(at(1.0, -1.2), h + r(), 1.0));
        const face = Math.atan2(-Math.sin(h) * -sg, -Math.cos(h) * -sg);   // looking across the lane toward the track
        mechs.push({ p: at(1.2, -0.4), yaw: face + (r() - 0.5) * 0.8, shirt: team.color }, { p: at(2.9, 0.5), yaw: r() * 6, shirt: team.color });
        // the pit-board man at the wall, board up toward the track
        const wp = TG.worldAt(s - 1, sg * (c - w / 2 + 0.25), y);
        boardsP.push({ p: wp, yaw: face, shirt: team.color });
        boards.push({ i: i % teams.length, p: new THREE.Vector3(0.05, 2.1, 0.32).applyAxisAngle(up, face).add(wp), yaw: face });
      });
      const vc = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15, side: THREE.DoubleSide });
      scene.add(instanced(canopyG, vc, canopies), instanced(benchG, vc, benches), instanced(tyreG, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), tyres));
      instanceProp(scene, "toolchest", chests); instanceProp(scene, "generator", gens); instanceProp(scene, "jerrycan", cans);
      scene.add(makePeople(mechs, r, { pose: "stand", cast: true }), makePeople(boardsP, r, { pose: "arms", cast: true }));
      // pit boards: an atlas with each team's rider number and a position / gap line
      const NB = teams.length, atlas = canvasTex(renderer, 1024, 128 * Math.ceil(NB / 4), (c, W, Hh) => {
        teams.forEach((t, k) => {
          const x = (k % 4) * 256, yy = Math.floor(k / 4) * 128;
          c.fillStyle = "#101318"; c.fillRect(x, yy, 256, 128); c.fillStyle = t.color; c.fillRect(x, yy, 256, 10);
          c.fillStyle = "#fff"; c.font = "900 62px Arial"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(String(t.number), x + 128, yy + 48);
          c.fillStyle = "#ffd23f"; c.font = "900 36px Arial"; c.fillText("P" + (k + 1) + "  L+" + (1 + (k % 3)), x + 128, yy + 100);
        });
      }, { repeat: false });
      const rowsN = Math.ceil(NB / 4), bg = [], bu = [];
      boards.forEach((b) => {
        const g = new THREE.PlaneGeometry(0.62, 0.32).rotateY(b.yaw).translate(b.p.x, b.p.y, b.p.z), uv = g.attributes.uv;
        const u0 = (b.i % 4) / 4, v0 = 1 - (Math.floor(b.i / 4) + 1) / rowsN;
        for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) / 4, v0 + uv.getY(k) / rowsN);
        bg.push(g);
      });
      if (bg.length) { const m = new THREE.Mesh(mergeGeometries(bg), new THREE.MeshStandardMaterial({ map: atlas, side: THREE.DoubleSide, roughness: 0.6 })); m.castShadow = true; scene.add(m); }
    }
  }

  // ---------------------------------------------------------------- the paddock: team rigs, vans, hospitality, toilets
  if (paddock.length) {
    const sg = PL ? PL.sg : -1;
    const rows = [0, 1, 2, 3].map((k) => paddock.filter((q) => q.row === k).sort((a, b) => a.s - b.s));
    const rigs = [], vans = [], awn = [], potties = [], marquees = [];
    // semi rig: tractor (cab, windows, stacks) + box trailer; body white -> instance colour, details fixed colours
    const rigG = mergeGeometries([
      colored(new THREE.BoxGeometry(13.4, 3.2, 2.55).translate(-1.4, 2.35, 0), 0xffffff),                       // trailer box
      colored(new THREE.BoxGeometry(13.4, 0.5, 2.56).translate(-1.4, 1.0, 0), 0x22262c),                        // skirt
      colored(new THREE.BoxGeometry(13.45, 0.35, 2.57).translate(-1.4, 3.7, 0), 0xe8eaee),                     // roof band
      colored(new THREE.BoxGeometry(2.3, 2.5, 2.45).translate(6.85, 2.05, 0), 0xffffff),                        // cab
      colored(new THREE.BoxGeometry(1.3, 1.25, 2.4).translate(8.5, 1.4, 0), 0xffffff),                          // hood
      colored(new THREE.BoxGeometry(0.06, 0.95, 2.1).translate(8.0, 2.65, 0), 0x0f1720),                        // windscreen
      colored(new THREE.BoxGeometry(1.4, 0.7, 2.47).translate(6.95, 2.7, 0), 0x0f1720),                         // side windows
      colored(new THREE.BoxGeometry(0.1, 0.9, 1.6).translate(9.17, 1.3, 0), 0xb8bec6),                          // grille
      ...[-0.95, 0.95].map((z) => colored(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 6).translate(5.6, 3.3, z * 1.05), 0xc9ced6)),
      ...[[8.2, 1], [6.2, 1], [5.0, 1], [-5.2, 1], [-6.4, 1], [-7.6, 1]].flatMap(([x]) => [-1.1, 1.1].map((z) => colored(new THREE.CylinderGeometry(0.52, 0.52, 0.35, 14).rotateX(Math.PI / 2).translate(x, 0.52, z), 0x141414))),
    ]);
    const vanG = mergeGeometries([
      colored(new THREE.BoxGeometry(5.6, 2.3, 2.05).translate(0, 1.55, 0), 0xffffff),
      colored(new THREE.BoxGeometry(0.06, 0.8, 1.8).translate(2.82, 2.0, 0), 0x0f1720),
      ...[2.0, -1.8].flatMap((x) => [-0.95, 0.95].map((z) => colored(new THREE.CylinderGeometry(0.38, 0.38, 0.25, 12).rotateX(Math.PI / 2).translate(x, 0.38, z), 0x141414))),
    ]);
    const awnG = mergeGeometries([
      colored(new THREE.BoxGeometry(11, 0.08, 4.2).translate(0, 3.35, 2.1).rotateX(0.04), 0xffffff),
      ...[-5.3, 0, 5.3].map((x) => colored(new THREE.CylinderGeometry(0.04, 0.04, 3.3, 5).translate(x, 1.65, 4.1), 0xd0d5dc)),
      colored(new THREE.BoxGeometry(10, 0.05, 4).translate(0, 0.03, 2.1), 0x3a3f47),   // floor mat
    ]);
    const pottyG = mergeGeometries([colored(new THREE.BoxGeometry(1.15, 2.25, 1.15).translate(0, 1.12, 0), 0x2f6fd0), colored(new THREE.BoxGeometry(1.2, 0.12, 1.2).translate(0, 2.3, 0), 0xe8e8e8)]);
    const placeOn = (q, back = 0) => { const p = TG.worldAt(q.s, q.d + sg * back); p.y = heightAt(p.x, p.z); return p; };
    // row 0 and 1: team rigs side by side, nose toward the exit, awnings toward the lane
    let t = 0;
    for (const k of [0, 1]) for (let i = 0; i < rows[k].length; i += 5) {
      const q = rows[k][i]; if (t >= teams.length + 4) break;
      const h = TG.headingAt(q.s), team = teams[t % teams.length]; t++;
      const p = placeOn(q);
      rigs.push({ p, yaw: h, c: t > teams.length ? 0xd0d4dc : team.color });
      // awning on the side facing the track (-sg side of the rig, local +z after the yaw flip)
      const ay = h + (sg < 0 ? Math.PI : 0);
      awn.push({ p: p.clone().add(new THREE.Vector3(0, 0, 1.3).applyAxisAngle(up, ay)), yaw: ay, c: team.color });
    }
    for (const q of rows[2].filter((_, i) => i % 2 === 0)) vans.push({ p: placeOn(q), yaw: TG.headingAt(q.s) + (r() - 0.5) * 0.2, c: [0xffffff, 0xd9dde3, 0x2a3040, 0x9aa3ad, 0x6b1d2a][Math.floor(r() * 5)] });
    const r3 = rows[3];
    if (r3.length > 6) {
      const q = r3[Math.floor(r3.length * 0.3)]; marquees.push({ p: placeOn(q), yaw: TG.headingAt(q.s) });
      for (let i = 0; i < 8; i++) { const qq = r3[Math.min(r3.length - 1, Math.floor(r3.length * 0.75))], p = TG.worldAt(qq.s + i * 1.3 - 5, qq.d); p.y = heightAt(p.x, p.z); potties.push({ p, yaw: TG.headingAt(qq.s) + (sg > 0 ? -Math.PI / 2 : Math.PI / 2) }); }
    }
    const paint = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.1, clearcoat: 0.5 });
    scene.add(instanced(rigG, paint, rigs), instanced(vanG, paint, vans), instanced(awnG, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }), awn));
    if (potties.length) scene.add(instanced(pottyG, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }), potties));
    for (const m of marquees) {
      const g = mergeGeometries([colored(new THREE.BoxGeometry(18, 3, 9).translate(0, 1.5, 0), 0xf4f4f2), colored(new THREE.CylinderGeometry(0.01, 6.6, 2.2, 4, 1).rotateY(Math.PI / 4).scale(1.95, 1, 0.97).translate(0, 4.1, 0), 0xf8f8f6)]);
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 })); mesh.position.copy(m.p); mesh.rotation.y = m.yaw; mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh);
    }
    // people around the paddock
    const crowd = [];
    for (let i = 0; i < 90; i++) { const q = paddock[Math.floor(r() * paddock.length)], p = TG.worldAt(q.s + (r() - 0.5) * 6, q.d + (r() - 0.5) * 6); p.y = heightAt(p.x, p.z); crowd.push({ p, yaw: r() * 6.3 }); }
    scene.add(makePeople(crowd, r, { pose: "stand" }));
  }
}
