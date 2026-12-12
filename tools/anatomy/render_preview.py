"""Import skeleton.glb into an empty scene and render front + side views to one PNG (proof the file loads whole).

Run: blender -b --factory-startup --python render_preview.py -- <skeleton.glb> <out.png>
"""
import math
import sys

import bpy
from mathutils import Vector

glb, out = sys.argv[sys.argv.index("--") + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)

GROUP_COLORS = {
    "skull": (0.95, 0.85, 0.55), "spine": (0.55, 0.85, 0.95), "ribcage": (0.95, 0.6, 0.6),
    "arm": (0.6, 0.9, 0.6), "pelvis_leg": (0.75, 0.65, 0.95), "other": (0.9, 0.9, 0.9),
}
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
for o in meshes:
    g = o.parent.name if o.parent else "other"
    o.color = (*GROUP_COLORS.get(g, (1, 1, 1)), 1)

lo = Vector((min((o.matrix_world @ Vector(c))[i] for o in meshes for c in o.bound_box) for i in range(3)))
hi = Vector((max((o.matrix_world @ Vector(c))[i] for o in meshes for c in o.bound_box) for i in range(3)))
center = (lo + hi) / 2
height = hi.z - lo.z

scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.color_type = "OBJECT"
scene.display.shading.light = "STUDIO"
scene.display.shading.show_cavity = True
scene.render.resolution_x, scene.render.resolution_y = 1400, 1600
scene.render.film_transparent = False
scene.world = bpy.data.worlds.new("w")
scene.display.shading.background_type = "VIEWPORT"
scene.display.shading.background_color = (0.08, 0.09, 0.11)

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = height * 1.08
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

# Render front and side, then stitch side by side. glTF +Z (body front) is Blender -Y after import.
views = []
for name, offset, yaw in (("front", Vector((0, -5, 0)), 0.0), ("side", Vector((5, 0, 0)), math.pi / 2)):
    cam.location = center + offset
    cam.rotation_euler = (math.pi / 2, 0, yaw)
    path = out.replace(".png", f"_{name}.png")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    views.append(path)

imgs = [bpy.data.images.load(p) for p in views]
w, h = imgs[0].size
combo = bpy.data.images.new("combo", w * 2, h)
px = [0.0] * (w * 2 * h * 4)
for k, img in enumerate(imgs):
    src = list(img.pixels)
    for y in range(h):
        row = src[y * w * 4:(y + 1) * w * 4]
        start = (y * w * 2 + k * w) * 4
        px[start:start + w * 4] = row
combo.pixels = px
combo.filepath_raw = out
combo.file_format = "PNG"
combo.save()
print("RENDER_OK", out, "meshes", len(meshes), "height", round(height, 3))
