"""Export the Z-Anatomy skeletal system as one decimated GLB + a JSON bone list.

Our own script. It never runs code shipped with Z-Anatomy: always start Blender with
--factory-startup --disable-autoexec so the .blend's embedded scripts stay off.

Run (see README.md next to this file):
  blender -b --factory-startup --disable-autoexec <Startup.blend> \
      --python export_skeleton.py -- --out <dir> --ta2 <TA2.csv> [--ratio 0.25] [--min-tris 120]

Output in <dir>:
  skeleton.glb   one node per bone, under one node per body group
  skeleton.json  bone list (id, Z-Anatomy name, Latin from TA2.csv when it matches, group, kind, side, tris)
"""
import argparse
import csv
import json
import os
import re
import sys

import bpy
from mathutils import Matrix, Vector

SOURCE_COLLECTION = "1: Skeletal system"

# Top-level Z-Anatomy group (the parent chain node right under "Skeletal system.g") -> our body group.
# The group labels are ours (the app asked for these five bins); the bone names are untouched.
GROUP_BY_TOP = {
    "Cranium.g": "skull",
    "Extracranial bones of head.g": "skull",
    "Teeth.g": "skull",
    "Nasal cartilages.g": "skull",
    "Vertebral column.g": "spine",
    "Thoracic skeleton.g": "ribcage",
    "Bones of upper limb.g": "arm",
    "Bones of lower limb.g": "pelvis_leg",
    "Laryngeal cartilages.g": "other",
}
# Left out on purpose:
#  - "Auditory ossicles.g": Z-Anatomy also ships "Anatomy of the Inner Ear" (CC BY-NC-SA) and does not say
#    which ear meshes come from it, so we drop the whole ear to stay CC BY-SA only.
#  - Meshes whose parent is a bone (frontal/sphenoid sinus): air cavities inside a bone, not bones.
EXCLUDED_TOPS = {"Auditory ossicles.g"}
GROUP_ORDER = ["skull", "spine", "ribcage", "arm", "pelvis_leg", "other"]

COLORS = {  # linear RGB, plain unlit-friendly PBR
    "bone": (0.80, 0.74, 0.62),
    "cartilage": (0.55, 0.70, 0.78),
    "tooth": (0.95, 0.95, 0.90),
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--ta2", required=True, help="TA2.csv from the Z-Anatomy repo (names only)")
    p.add_argument("--ratio", type=float, default=0.25, help="decimate ratio per bone")
    p.add_argument("--min-tris", type=int, default=120, help="never decimate a bone below this")
    return p.parse_args(argv)


def tri_count(mesh):
    return sum(len(p.vertices) - 2 for p in mesh.polygons)


def slug(name):
    s = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    return s


def load_ta2_latin(path):
    """English -> Latin from TA2.csv. Each line is one quoted field holding ';'-separated columns."""
    latin = {}
    with open(path, encoding="utf-8-sig", newline="") as f:
        for row in csv.reader(f):
            if not row:
                continue
            cols = row[0].split(";")
            if len(cols) < 3 or cols[0] == "TA2ID":
                continue
            en, la = cols[1].strip(), cols[2].strip()
            if en and la:
                latin.setdefault(en.lower(), la)
    return latin


def top_group(obj):
    """Return the ancestor right under 'Skeletal system.g', or None when the direct parent is a bone."""
    if obj.parent is None or not obj.parent.name.endswith(".g"):
        return None
    chain = []
    p = obj.parent
    while p is not None:
        chain.append(p.name)
        p = p.parent
    if len(chain) < 2 or chain[-1] != "Skeletal system.g":
        return None
    return chain[-2]


def kind_of(obj):
    names = [m.name for m in obj.data.materials if m]
    if any(n.startswith("Bone") for n in names):
        return "bone"
    if any(n.startswith("Teeth") for n in names):
        return "tooth"
    if any(n.startswith("Cartilage") for n in names):
        return "cartilage"
    return "bone"


def main():
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)
    latin = load_ta2_latin(args.ta2)

    src = bpy.data.collections[SOURCE_COLLECTION]
    depsgraph = bpy.context.evaluated_depsgraph_get()

    picked, skipped = [], []
    for obj in src.objects:
        if obj.type != "MESH" or obj.hide_render or tri_count(obj.data) == 0:
            continue  # group nodes (.g), joint markers (.j), hidden helper meshes
        top = top_group(obj)
        if top is None:
            skipped.append((obj.name, "part inside a bone"))
            continue
        if top in EXCLUDED_TOPS:
            skipped.append((obj.name, "license: ear meshes"))
            continue
        if top not in GROUP_BY_TOP:
            raise SystemExit(f"unmapped group {top!r} for {obj.name!r}")
        picked.append((obj, top))

    out_coll = bpy.data.collections.new("ExportSkeleton")
    bpy.context.scene.collection.children.link(out_coll)

    mats = {}
    for k, rgb in COLORS.items():
        m = bpy.data.materials.new(f"anatomy_{k}")
        m.use_nodes = True
        bsdf = m.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.7
        mats[k] = m

    group_nodes = {}
    for g in GROUP_ORDER:
        e = bpy.data.objects.new(g, None)
        out_coll.objects.link(e)
        e["group"] = g
        group_nodes[g] = e

    bones, ids = [], set()
    tris_before = tris_after = 0
    for obj, top in picked:
        group = GROUP_BY_TOP[top]
        bone_id = slug(obj.name)
        if bone_id in ids:
            raise SystemExit(f"duplicate id {bone_id}")
        ids.add(bone_id)

        # Evaluated geometry (booleans/subsurf applied) baked into world space.
        me = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
        me.transform(obj.matrix_world)
        if me.validate(verbose=False):  # source has a few broken faces (e.g. Mandible); fix, do not export bad data
            print(f"FIXED_INVALID {obj.name}")
        before = tri_count(me)
        lo = Vector((min(v.co[i] for v in me.vertices) for i in range(3)))
        hi = Vector((max(v.co[i] for v in me.vertices) for i in range(3)))
        center = (lo + hi) / 2  # bounding-box centre = grab pivot
        me.transform(Matrix.Translation(-center))
        me.materials.clear()
        kind = kind_of(obj)
        me.materials.append(mats[kind])
        me.name = bone_id
        for uv in list(me.uv_layers):
            me.uv_layers.remove(uv)

        new = bpy.data.objects.new(bone_id, me)
        if new.name != bone_id:
            raise SystemExit(f"name clash: {bone_id} -> {new.name}")
        out_coll.objects.link(new)
        new.parent = group_nodes[group]
        new.location = center

        ratio = min(1.0, max(args.ratio, args.min_tris / max(before, 1)))
        if ratio < 1.0:
            mod = new.modifiers.new("decimate", "DECIMATE")
            mod.decimate_type = "COLLAPSE"
            mod.ratio = ratio
        after = tri_count(new.evaluated_get(bpy.context.evaluated_depsgraph_get()).data)

        base = re.sub(r"\.(l|r)$", "", obj.name)
        side = {"l": "left", "r": "right"}.get(obj.name[-1], None) if re.search(r"\.(l|r)$", obj.name) else None
        info = {
            "id": bone_id,
            "name": obj.name,
            "nameBase": base,
            "latin": latin.get(base.lower()),
            "side": side,
            "group": group,
            "sourceGroup": top[:-2],
            "sourceParent": obj.parent.name[:-2],
            "kind": kind,
            "trisOriginal": before,
            "tris": after,
            "center": [round(c, 4) for c in center],
        }
        for k in ("name", "nameBase", "latin", "side", "group", "sourceGroup", "kind"):
            if info[k] is not None:
                new[k] = info[k]
        bones.append(info)
        tris_before += before
        tris_after += after

    # Export only our collection.
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for o in out_coll.objects:
        o.select_set(True)
    glb = os.path.join(args.out, "skeleton.glb")
    bpy.ops.export_scene.gltf(
        filepath=glb,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_extras=True,
        export_yup=True,
        export_texcoords=False,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_animations=False,
        export_skins=False,
        export_morph=False,
    )

    # Blender Z-up -> glTF Y-up: (x, y, z) -> (x, z, -y)
    for b in bones:
        x, y, z = b["center"]
        b["center"] = [x, z, round(-y, 4)]

    groups = {g: sum(1 for b in bones if b["group"] == g) for g in GROUP_ORDER}
    meta = {
        "source": "Z-Anatomy, Models-of-human-anatomy (master), Z-Anatomy.zip / Startup.blend, collection '1: Skeletal system'",
        "license": "CC BY-SA 4.0 (see CREDITS.md)",
        "units": "metres, glTF Y-up; node position = bone bounding-box centre",
        "nodeNames": "glTF node name = id; original Z-Anatomy name is in node extras (three.js: object.userData.name)",
        "groupNote": "group = our bin from the Z-Anatomy parent chain (sourceGroup); names and latin are copied from the source, not edited",
        "latinNote": "latin = Latin column of TA2.csv where its English column equals nameBase exactly; null when no exact match",
        "decimate": {"ratio": args.ratio, "minTris": args.min_tris},
        "counts": {"bones": len(bones), "groups": groups, "trisOriginal": tris_before, "tris": tris_after},
        "excluded": [{"name": n, "reason": r} for n, r in skipped],
        "bones": bones,
    }
    with open(os.path.join(args.out, "skeleton.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(f"EXPORT_OK bones={len(bones)} tris {tris_before} -> {tris_after} glb={os.path.getsize(glb)} bytes")
    print("EXCLUDED", skipped)


main()
