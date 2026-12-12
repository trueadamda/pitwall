# viewer/bike: motocross bike + rider kit

```js
import { loadBikeKit } from "./bike/bikeModel.js";      // page needs the "three" + "three/addons/" import map
const kit = await loadBikeKit(THREE);                     // loads mx_bike.glb + mx_rider.glb once (~3.2 MB)
const rig = kit.make({ color: "#e10600", number: 7, name: "Rider" });
scene.add(rig.root);
```

`rig.root`: +X forward, +Y up, +Z to the rider's right, ground contact at y = 0, metres. Place and rotate it from the
replay (yaw, then pitch about Z, roll about X). Everything else is inside it.

| Member | Use |
|---|---|
| `wheelFront`, `wheelRear` | spin about local Z; rolling forward is negative: `rot.z -= ds / rig.wheelRadius`, or `rig.roll(ds)` |
| `fork` | the fork lowers + front wheel; `setSuspension` slides it up the fork axis |
| `setSuspension(f, r)` | 0..1 compression (`susp_f`, `susp_r`); the chassis sinks so the tyres stay on the ground |
| `setLean(x, y)` | `rider_lean_x/y` style -1..1: x shifts the hips (+x = right) and puts the inside foot out in a hard lean; y +1 forward over the bars, -1 back |
| `setAirborne(b)` | tucked air pose |
| `setDown(b)` | bike on its side, rider lying ahead of it |
| `lod` | `true`: every moving part has a `THREE.LOD` (near ≤ 37.3k tris bike + rider, far ≤ 5.2k), switching at 38 m (`loadBikeKit(THREE, { lodDistance })`, `rig.setLodDistance(d)`) |
| `wheelRadius` (0.343 m), `wheelbase` (1.48 m), `chassis`, `rider`, `swingarm`, `dispose()` | extras |

Calls are cheap when nothing changed (they return early); the pose is recomputed only when lean/air/down changes.
Rider meshes have `frustumCulled = false` (skinned). Shadows are on for all meshes.

Files: `mx_bike.glb`, `mx_rider.glb` (built), `src/` (original downloads), `dev/build.html` (rebuild),
`showroom.html` (turntable to judge the look; open `/bike/showroom.html` on the local server), `CREDITS.md`.
