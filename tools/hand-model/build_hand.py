# Builds the app's hand model in Blender and exports it for three.js.
#   blender --background --factory-startup --python tools/hand-model/build_hand.py
# -> public/models/hand.glb   right hand, low-poly, armature, one action per pose (the app mirrors it for the left hand)
#    tools/hand-model/hand.blend   the same scene, to open and edit in Blender (run the script again to rebuild)
#
# Own design, made in code only. Real size in metres: wrist -> middle knuckle 0.09 m.
# Axes (Blender, Z up): fingers +Z, index finger on +X, palm faces -Y (the front view looks at the palm).
# glTF turns that into: fingers +Y, index +X, palm +Z.
# Each part (palm, finger segment, joint ball) moves rigidly with one bone: no weight painting to keep up.
# Poses: rest, open, pinch, fist, point. Ring and little finger only move with the pose, never on their own.

import math
import os
import sys

import bpy
import bmesh
from mathutils import Matrix, Vector

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
GLB = os.path.join(ROOT, 'public', 'models', 'hand.glb')
BLEND = os.path.join(ROOT, 'tools', 'hand-model', 'hand.blend')

# knuckle (x, z) and segment lengths, metres
FINGERS = {
    'index': ((0.026, 0.084), (0.040, 0.024, 0.018), 0.0095),
    'middle': ((0.005, 0.090), (0.045, 0.027, 0.019), 0.0098),
    'ring': ((-0.015, 0.085), (0.042, 0.026, 0.018), 0.0092),
    'pinky': ((-0.033, 0.074), (0.033, 0.020, 0.016), 0.0082),
}
THUMB_BASE = Vector((0.022, -0.004, 0.026))
THUMB_LEN = (0.040, 0.032, 0.026)
THUMB_DIR = Vector((0.55, -0.4, 0.73)).normalized()  # out to the side, forward a little, up
THUMB_R = 0.0105
PALM_HALF_THICK = 0.011

# curl in degrees per segment (knuckle, middle joint, end joint); positive = toward the palm
REST = {'index': (12, 18, 10), 'middle': (16, 22, 12), 'ring': (22, 28, 14), 'pinky': (26, 32, 16)}
FIST = (88, 100, 62)
POSES = {
    'rest': {**REST, 'thumb': (18, 14, 10, 0)},
    'open': {'index': (0, 0, 0), 'middle': (0, 0, 0), 'ring': (0, 0, 0), 'pinky': (0, 0, 0), 'thumb': (-8, 0, 0, 0)},
    # fist, point, pinch: the thumb is fitted below (fist/point: across the curled middle finger; pinch: on the index tip)
    'fist': {'index': FIST, 'middle': FIST, 'ring': FIST, 'pinky': FIST, 'thumb': None},
    'point': {'index': (0, 0, 0), 'middle': FIST, 'ring': FIST, 'pinky': FIST, 'thumb': None},
    'pinch': {'index': (40, 50, 28), 'middle': (22, 30, 16), 'ring': (28, 36, 18), 'pinky': (32, 40, 20), 'thumb': None},
}


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def build_armature():
    arm_data = bpy.data.armatures.new('HandRig')
    arm = bpy.data.objects.new('Hand', arm_data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm_data.edit_bones
    wrist = eb.new('wrist')
    wrist.head = (0, 0, 0)
    wrist.tail = (0, 0, 0.03)
    wrist.roll = 0
    joints = {}
    for name, ((x, z), lens, _r) in FINGERS.items():
        prev = wrist
        p = Vector((x, 0, z))
        for i, ln in enumerate(lens):
            b = eb.new(f'{name}_{i + 1}')
            b.head = p
            p = p + Vector((0, 0, ln))
            b.tail = p
            b.roll = 0
            b.parent = prev
            b.use_connect = i > 0
            prev = b
        joints[name] = p
    prev = wrist
    p = THUMB_BASE.copy()
    for i, ln in enumerate(THUMB_LEN):
        b = eb.new(f'thumb_{i + 1}')
        b.head = p
        p = p + THUMB_DIR * ln
        b.tail = p
        b.parent = prev
        b.use_connect = i > 0
        # bend axis: across the thumb, so it curls over the palm (-Y)
        b.align_roll(Vector((0, -1, 0)).cross(THUMB_DIR))
        prev = b
    bpy.ops.object.mode_set(mode='OBJECT')
    return arm


def add_part(bm_parts, verts_world, bone, kind='hull'):
    bm_parts.append((verts_world, bone, kind))


def tube(a, b, ra, rb, sides=8):
    """Vertices of a tapered tube from a to b (rings at both ends)."""
    d = (b - a).normalized()
    t = d.orthogonal().normalized()
    u = d.cross(t)
    ring = lambda c, r: [c + (t * math.cos(2 * math.pi * k / sides) + u * math.sin(2 * math.pi * k / sides)) * r for k in range(sides)]
    return ring(a, ra) + ring(b, rb)


def ball(c, r, n=6):
    pts = []
    for i in range(1, n):
        th = math.pi * i / n
        for k in range(n):
            ph = 2 * math.pi * k / n
            pts.append(c + Vector((math.sin(th) * math.cos(ph), math.sin(th) * math.sin(ph), math.cos(th))) * r)
    pts += [c + Vector((0, 0, r)), c - Vector((0, 0, r))]
    return pts


def build_mesh(arm):
    bones = arm.data.bones
    parts = []
    # palm: hull of the wrist and the knuckles, given thickness
    palm_pts = [Vector((0.03, 0, 0.0)), Vector((-0.03, 0, 0.0)), Vector((0.034, 0, 0.03)), Vector((-0.036, 0, 0.035))]
    palm_pts += [Vector((x, 0, z)) for (x, z), _l, _r in FINGERS.values()]
    palm = []
    for p in palm_pts:
        palm += [p + Vector((0, PALM_HALF_THICK, 0)), p - Vector((0, PALM_HALF_THICK * 0.9, 0))]
    parts.append((palm, 'wrist'))
    for name, ((x, z), lens, r) in FINGERS.items():
        for i in range(3):
            bn = bones[f'{name}_{i + 1}']
            a, b = bn.head_local, bn.tail_local
            ra, rb = r * (1 - 0.12 * i), r * (1 - 0.12 * (i + 1))
            parts.append((tube(a, b, ra, rb), bn.name))
            parts.append((ball(b, rb), bn.name))
            if i == 0:
                parts.append((ball(a, ra * 1.05), bn.name))
    for i in range(3):
        bn = bones[f'thumb_{i + 1}']
        a, b = bn.head_local, bn.tail_local
        ra, rb = THUMB_R * (1 - 0.1 * i), THUMB_R * (1 - 0.1 * (i + 1))
        parts.append((tube(a, b, ra * (1.35 if i == 0 else 1), rb), bn.name))
        parts.append((ball(b, rb), bn.name))

    mesh = bpy.data.meshes.new('HandMesh')
    obj = bpy.data.objects.new('HandMesh', mesh)
    bpy.context.scene.collection.objects.link(obj)
    bm = bmesh.new()
    deform = bm.verts.layers.deform.verify()
    groups = {}
    for pts, bone in parts:
        if bone not in groups:
            groups[bone] = obj.vertex_groups.new(name=bone).index
        new = [bm.verts.new(p) for p in pts]
        bmesh.ops.convex_hull(bm, input=new)
        for v in new:
            if v.is_valid:
                v[deform][groups[bone]] = 1.0
    # hull leaves unused inner verts loose
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    for v in bm.verts:
        if not v[deform]:
            v[deform][groups['wrist']] = 1.0
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    obj.parent = arm
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm
    return obj


def set_curl(pb, deg_x, deg_z=0.0):
    pb.rotation_mode = 'XYZ'
    pb.rotation_euler = (math.radians(deg_x), 0.0, math.radians(deg_z))


def apply_pose(arm, pose, sign, tsign):
    for name in FINGERS:
        for i, d in enumerate(pose[name]):
            set_curl(arm.pose.bones[f'{name}_{i + 1}'], sign * d)
    t = pose['thumb']
    if isinstance(t, list):  # fitted eulers
        for i, e in enumerate(t):
            pb = arm.pose.bones[f'thumb_{i + 1}']
            pb.rotation_mode = 'XYZ'
            pb.rotation_euler = e
    elif t is not None:
        set_curl(arm.pose.bones['thumb_1'], tsign * t[0], t[3])
        set_curl(arm.pose.bones['thumb_2'], tsign * t[1])
        set_curl(arm.pose.bones['thumb_3'], tsign * t[2])
    bpy.context.view_layer.update()


def tip(arm, bone):
    return arm.matrix_world @ arm.pose.bones[bone].tail


def fit_thumb(arm, target, label, max_gap):
    """Thumb pose (3 eulers) whose tip lands on `target`: Blender's IK solves it, the result is kept as plain rotations."""
    goal = bpy.data.objects.new(f'goal_{label}', None)
    bpy.context.scene.collection.objects.link(goal)
    goal.location = target
    pb3 = arm.pose.bones['thumb_3']
    ik = pb3.constraints.new('IK')
    ik.target = goal
    ik.chain_count = 3
    bpy.context.view_layer.update()
    mats = [arm.pose.bones[f'thumb_{i}'].matrix.copy() for i in (1, 2, 3)]
    pb3.constraints.remove(ik)
    bpy.data.objects.remove(goal)
    out = []
    for i, m in zip((1, 2, 3), mats):
        pb = arm.pose.bones[f'thumb_{i}']
        pb.rotation_mode = 'XYZ'
        pb.matrix = m
        bpy.context.view_layer.update()
        out.append(tuple(pb.rotation_euler))
    d = (tip(arm, 'thumb_3') - target).length
    print(f'[hand] {label} thumb tip gap {d * 1000:.1f} mm')
    if d > max_gap:
        raise SystemExit(f'[hand] {label}: thumb cannot reach its place, check the proportions')
    return out


def main():
    clear_scene()
    arm = build_armature()
    build_mesh(arm)
    # which rotation sign curls toward the palm (-Y)? The thumb's bones are rolled their own way: own sign.
    apply_pose(arm, POSES['fist'], 1, 1)
    sign = 1 if tip(arm, 'middle_3').y < 0 else -1
    tsign = 1 if tip(arm, 'thumb_3').y < 0 else -1
    apply_pose(arm, POSES['fist'], sign, tsign)
    assert tip(arm, 'middle_3').y < -0.02, 'fist must curl toward the palm'
    # fist and point: thumb tip across the front of the curled middle finger
    front = arm.matrix_world @ arm.pose.bones['middle_2'].tail + Vector((0, -0.014, 0))
    thumb_fist = fit_thumb(arm, front, 'fist', 0.012)
    POSES['fist']['thumb'] = POSES['point']['thumb'] = thumb_fist
    apply_pose(arm, POSES['pinch'], sign, tsign)
    POSES['pinch']['thumb'] = fit_thumb(arm, tip(arm, 'index_3'), 'pinch', 0.012)

    arm.animation_data_create()
    ad = arm.animation_data
    for name, pose in POSES.items():
        act = bpy.data.actions.new(name)
        act.use_fake_user = True
        ad.action = act
        apply_pose(arm, pose, sign, tsign)
        for pb in arm.pose.bones:
            pb.keyframe_insert('rotation_euler', frame=1)
        track = ad.nla_tracks.new()
        track.name = name
        track.strips.new(name, 1, act)
        track.mute = True
        ad.action = None
    apply_pose(arm, POSES['rest'], sign, tsign)

    os.makedirs(os.path.dirname(GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=GLB,
        export_format='GLB',
        export_animation_mode='NLA_TRACKS',
        export_materials='NONE',
        export_skins=True,
        export_yup=True,
        export_apply=False,
    )
    bpy.ops.wm.save_as_mainfile(filepath=BLEND, compress=True)
    print(f'[hand] wrote {GLB} ({os.path.getsize(GLB)} bytes) and {BLEND}')


main()
