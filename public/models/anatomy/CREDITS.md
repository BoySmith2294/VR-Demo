# Credits and license: anatomy models

`skeleton.glb` and `skeleton.json` in this folder are **licensed under CC BY-SA 4.0**
(https://creativecommons.org/licenses/by-sa/4.0/). This license covers these two files only,
not the rest of the app.

## Sources

- **"Z-Anatomy - The libre 3D atlas of anatomy - CC-BY-SA 4.0"**
  https://github.com/Z-Anatomy/Models-of-human-anatomy (branch `master`, file `Z-Anatomy.zip`,
  sha256 `e029688545627bd0214b269e1063143abb580aad72b2c2445d6d8a9a0d9da736`, and `TA2.csv` for Latin names).
  Authors listed by Z-Anatomy: Gauthier Kervyn (design, 3D, anatomy), Marcin Zielinski, Lluis Vinent and the translators named in the repository.
- **"BodyParts3D - The Database Center for Life Science - CC-BY-SA 2.1 Japan"**
  (original model by Kousaku Okubo). https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html

## Changes we made (adapted work)

- Kept only the skeletal system (collection "1: Skeletal system"): 263 bones and cartilages.
- Removed the auditory ossicles (malleus, incus, stapes) and the frontal and sphenoid sinus meshes.
  We removed the ossicles because Z-Anatomy also includes "Anatomy of the Inner Ear" (CC BY-NC-SA 4.0)
  and does not say which ear meshes come from it. These files contain no kidney or inner-ear model.
- Reduced the polygon count with Blender Decimate (collapse) from 672,587 to 170,751 triangles.
- Moved each bone's origin to the centre of its bounding box, replaced the materials with three
  plain colours (bone, cartilage, tooth), removed UVs and fixed 4 broken faces in the mandible.
- Sorted the bones into groups (skull, spine, ribcage, arm, pelvis_leg, other) based on the Z-Anatomy parent groups.
  We did not change the bone names. The Latin names come from Z-Anatomy `TA2.csv`.

The script that makes these changes is in `tools/anatomy/` in this app.

Suggested on-screen credit:
"Skeleton model: Z-Anatomy (CC BY-SA 4.0), based on BodyParts3D © The Database Center for Life Science (CC BY-SA 2.1 JP). Modified."
