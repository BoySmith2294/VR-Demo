"""Print the collection tree of a Z-Anatomy .blend (read only).

Run: blender -b --factory-startup --disable-autoexec <Startup.blend> --python inspect_blend.py -- [max_depth]
"""
import sys
import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
MAX_DEPTH = int(argv[0]) if argv else 3


def tri_count(obj):
    if obj.type != "MESH":
        return 0
    me = obj.data
    return sum(len(p.vertices) - 2 for p in me.polygons)


def walk(coll, depth):
    objs = [o for o in coll.all_objects]
    meshes = [o for o in objs if o.type == "MESH"]
    tris = sum(tri_count(o) for o in meshes)
    print(f"{'  ' * depth}[{coll.name}] direct={len(coll.objects)} meshes_all={len(meshes)} tris_all={tris}")
    if depth < MAX_DEPTH:
        for child in coll.children:
            walk(child, depth + 1)


walk(bpy.context.scene.collection, 0)
types = {}
for o in bpy.data.objects:
    types[o.type] = types.get(o.type, 0) + 1
print("object types:", types)
