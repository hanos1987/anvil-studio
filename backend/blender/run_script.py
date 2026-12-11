# Run by the agent: blender --background --python run_script.py -- <user_script.py> <input or ""> <output.glb>
# The user script sees INPUT (path or None) and OUTPUT (where the glb goes).
# Whatever it prints comes back to the PM.
import sys, os, io, contextlib, traceback, bpy

argv = sys.argv[sys.argv.index("--") + 1:]
script_path, input_path, output_path = argv[0], argv[1] or None, argv[2]

bpy.ops.wm.read_factory_settings(use_empty=True)
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)

if input_path:
    sys.argv = [sys.argv[0], "--", input_path, output_path]
    # Reuse the importer from convert.py without its export step.
    src = open(os.path.join(here, "convert.py")).read().split("import_model(src)")[0]
    ns = {"__name__": "anvil_import"}
    exec(compile(src, "convert.py", "exec"), ns)
    ns["import_model"](input_path)

buf = io.StringIO()
ok = True
with contextlib.redirect_stdout(buf):
    try:
        code = open(script_path).read()
        exec(compile(code, "user_script.py", "exec"), {"bpy": bpy, "INPUT": input_path, "OUTPUT": output_path, "__name__": "__main__"})
    except Exception:
        ok = False
        traceback.print_exc(file=buf)

print("=== ANVIL STDOUT ===")
print(buf.getvalue())
print("=== ANVIL END ===")
if not ok:
    sys.exit(1)

if not os.path.exists(output_path) and any(o.type in ("MESH", "CURVE", "EMPTY", "ARMATURE") for o in bpy.data.objects):
    bpy.ops.export_scene.gltf(filepath=output_path, export_format="GLB", export_apply=True)
