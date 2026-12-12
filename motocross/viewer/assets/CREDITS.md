# Environment assets: credits and licences

Everything in `viewer/assets/` is public domain (CC0 1.0). No credit is required, but here it is. The files were taken
from the CC0 mirrors kept by [zuujis-cc0](https://github.com/zuujis-cc0) on GitHub (exact copies of the originals,
with a MANIFEST of SHA-256 sums), then resized / re-encoded (textures) or welded, simplified and re-packed with
`gltf-transform` (models). Nothing here carries a real brand, logo or series mark; all banners, signs and liveries in
the viewer are drawn at runtime with fictional names.

## Textures (`tex/`)

| File(s) | Asset | Author | Source | Licence | Changes |
|---|---|---|---|---|---|
| `dirt_diff/nor/arm.jpg` | Dirt | Charlotte Baglioni (Poly Haven) | https://polyhaven.com/a/dirt (mirror: github.com/zuujis-cc0/polyhaven-textures-ground-and-terrain, `dirt/2k/`) | CC0 1.0 | colour + normal 2048 px, ARM 1024 px, JPEG q85/90 |
| `mud_diff/nor/arm.jpg` | Brown Mud 02 | Rob Tuytel (Poly Haven) | https://polyhaven.com/a/brown_mud_02 (mirror: same repo, `brown_mud_02/1k/`) | CC0 1.0 | 1024 px, re-encoded |
| `drygrass_diff.jpg` | Leafy Grass | Charlotte Baglioni (Poly Haven) | https://polyhaven.com/a/leafy_grass (mirror: github.com/zuujis-cc0/polyhaven-textures-ground-and-terrain-3, `leafy_grass/2k/`) | CC0 1.0 | colour only, 1024 px |
| `field_diff/nor/arm.jpg` | Grass 004 | ambientCG | https://ambientcg.com/a/Grass004 (mirror: github.com/zuujis-cc0/ambientcg-materials-grass, `Grass004/1K-JPG/`) | CC0 1.0 | AO + roughness packed into one ARM map (R = AO, G = roughness), 512 px |
| `concrete_diff/nor/arm.jpg` | Brushed Concrete | Dario Barresi, Dimitrios Savva (Poly Haven) | https://polyhaven.com/a/brushed_concrete (mirror: github.com/zuujis-cc0/polyhaven-textures-concrete, `brushed_concrete/1k/`) | CC0 1.0 | colour + normal 1024 px, ARM 512 px |

## Models (`models/`)

| File | Asset | Author | Source | Licence | Changes |
|---|---|---|---|---|---|
| `barrier.glb` | Concrete Road Barrier | Amal Kumar (Poly Haven) | https://polyhaven.com/a/concrete_road_barrier (mirror: github.com/zuujis-cc0/polyhaven-models-industrial-and-infrastructure) | CC0 1.0 | 61k → 1.8k triangles, textures 512 px, GLB |
| `generator.glb` | Portable Generator | James Ray Cock (Poly Haven) | https://polyhaven.com/a/portable_generator (mirror: same repo) | CC0 1.0 | 26k → 5.8k triangles, textures 512 px; the viewer swaps its transmission glass for plain transparency |
| `toolchest.glb` | Metal Tool Chest | John Hutcheson, Yann Kervran (Poly Haven) | https://polyhaven.com/a/metal_tool_chest (mirror: github.com/zuujis-cc0/polyhaven-models-tools-and-equipment) | CC0 1.0 | 13k → 3k triangles, textures 512 px |
| `jerrycan.glb` | Metal Jerrycan | Sean Buckley (Poly Haven) | https://polyhaven.com/a/metal_jerrycan (mirror: github.com/zuujis-cc0/polyhaven-models-containers-and-storage) | CC0 1.0 | 20k → 0.8k triangles, textures 256 px |

Licence texts: Poly Haven https://polyhaven.com/license, ambientCG https://docs.ambientcg.com/license/ (both CC0 1.0
Universal, https://creativecommons.org/publicdomain/zero/1.0/).

## Generated at runtime (no external files)

Sky (three.js `Sky`), clouds, hills and the treeline, trees and bushes (leaf-card textures drawn on a canvas),
spectators / marshals / mechanics, tuff blocks, hay bales (canvas straw texture), banner fencing, the start gate,
gantry and timing tower, pit-lane paint and signs, team canopies, rigs, vans, marquee, light towers, TV towers and
feather flags: all procedural, in `viewer/js/world.js` and `viewer/js/env/`.

## Verification

Every source file used was checked against the SHA-256 listed in its mirror's `MANIFEST.tsv` (which also records the
original `dl.polyhaven.org` / ambientCG URL of each file): all 37 matched. The originals on polyhaven.com /
ambientcg.com could not be fetched from the build machine (host not reachable), so the match to the upstream files is
as stated by the mirror, not checked byte-for-byte here.
