# Anatomy model export (Z-Anatomy → skeleton.glb)

Builds `public/models/anatomy/skeleton.glb` and `skeleton.json` from Z-Anatomy. License: see `public/models/anatomy/CREDITS.md`.

## Rebuild

Requirements: Blender 4.5 LTS (`winget install --id BlenderFoundation.Blender.LTS.4.5 -e`) and Node 20 or later. Run the export from the app folder:

```powershell
powershell -ExecutionPolicy Bypass -File tools/anatomy/export-anatomy.ps1 -Preview C:\temp\skeleton-preview.png
```

- Downloads `Z-Anatomy.zip` (87 MB) and `TA2.csv` to `%LOCALAPPDATA%\zanatomy-cache`, which is outside the app. Use `-Cache` to choose another folder. Only `Startup.blend` is extracted.
- Opens the .blend with `--factory-startup --disable-autoexec`, so the scripts inside it do not run. The script never runs the `.py` files from the zip.
- `-Ratio 0.25` keeps about 25% of each bone's triangles. `-MinTris 120` sets the minimum triangle count for a bone. A run takes about 3 minutes.
- `verify_glb.mjs` loads the result with the app's three.js `GLTFLoader` and checks that every bone in the JSON is in the file with the correct name and group. If a check fails, the exit code is not zero.
- If the upstream zip has changed (the sha256 is different), the script shows a warning. In that case, check the bone list and the license again.

## Files

| File | Purpose |
|---|---|
| `export-anatomy.ps1` | Runs the full process: download, extract, export, verify and render the optional preview |
| `export_skeleton.py` | Blender script: picks the bones, decimates them, exports the GLB, writes the JSON |
| `verify_glb.mjs` | Loads the GLB with three.js and checks it against the JSON |
| `render_preview.py` | Imports the GLB into an empty Blender scene and renders front and side views |
| `inspect_blend.py` | Prints the collection tree of the .blend, with mesh and triangle counts (analysis only) |

## Output format (for the scene code)

- The GLB has six group nodes: `skull`, `spine`, `ribcage`, `arm`, `pelvis_leg` and `other` (laryngeal cartilages). Each group node contains one mesh node per bone.
- Node name = `id`, a slug such as `femur_l`. The slug stays the same after three.js cleans up node names. The original Z-Anatomy name is in `object.userData.name` (for example `Femur.l`). `userData` also has `latin`, `side`, `group`, `sourceGroup` and `kind`.
- Units are metres, the up axis is +Y, the body faces +Z and stands with its feet at y≈0. Each node's position is the centre of the bone's bounding box, so a grabbed bone rotates around its centre.
- The file uses no glTF extensions and needs no Draco or meshopt decoder.
- `skeleton.json` has `bones[]` with `id`, `name`, `nameBase`, `latin`, `side`, `group`, `sourceGroup`, `sourceParent`, `kind`, `tris`, `trisOriginal` and `center` (glTF coordinates). It also has `counts` and `excluded`.
