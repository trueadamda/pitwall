# Credits: motocross bike + rider models

Both models are licensed under Creative Commons Attribution 4.0 International (CC BY 4.0,
https://creativecommons.org/licenses/by/4.0/). Credit must stay with any copy or derivative.

| Model | Author | Source | Licence |
|---|---|---|---|
| 2026 Yamaha YZ450F | Res1n | https://sketchfab.com/3d-models/2026-yamaha-yz450f-e11e3f32763247b4a1d66aea8e6ce71a | CC BY 4.0 |
| The Silverbullet Rider (rigged) | tegnemaskin | https://sketchfab.com/3d-models/c7f582f4de5d4894a5159aa22bbee790 | CC BY 4.0 |

Changes made for PITWALL (so the files here are derivatives, not the originals):
- re-scaled to real size (wheelbase 1.48 m, rider 1.78 m), turned to +X forward, levelled on the ground;
- the bike split into moving parts (front wheel, rear wheel, fork lowers, swingarm) and both models simplified
  into two levels of detail (meshoptimizer); unused texture channels dropped, textures re-encoded;
- the factory paint, suit and helmet re-coloured per team at runtime, race-number plates added, the rider posed.

Original downloads: `src/` (unchanged). Rebuild `mx_bike.glb` / `mx_rider.glb` with `dev/build.html`.

Note: the bike replicates a real motorcycle; its shape and remaining small graphics may carry the maker's
trademarks. The CC licence covers the model, not trademarks. The team re-colour removes the factory blue.

Credit line for an in-app credits screen (also exported as `credits` by `loadBikeKit`):

> "2026 Yamaha YZ450F" by Res1n and "The Silverbullet Rider (rigged)" by tegnemaskin, both CC BY 4.0, via Sketchfab; modified.
