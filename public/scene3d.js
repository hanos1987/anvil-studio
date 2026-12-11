// 3D viewport. Draws the server's scene with three.js, and turns clicks and
// gizmo drags back into registry commands, so the PM sees the same scene data.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneWithSkeleton } from "three/addons/utils/SkeletonUtils.js";

const studio = window.AnvilStudio;
const host = document.getElementById("viewport");
const msg = document.getElementById("viewport-msg");
const DEG = Math.PI / 180;

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (err) {
  msg.textContent = "This browser couldn't start WebGL, so the 3D viewport can't draw. The scene still works through the PM and the scene list.";
  throw err;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
host.appendChild(renderer.domElement);
msg.remove();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
camera.position.set(6, 5, 8);

scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x2a2622, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(5, 10, 4);
scene.add(sun);
const grid = new THREE.GridHelper(40, 40, 0x50586a, 0x2c313b);
scene.add(grid);
scene.add(new THREE.AxesHelper(1));

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.target.set(0, 0.5, 0);

const gizmo = new TransformControls(camera, renderer.domElement);
const gizmoHelper = gizmo.getHelper();
scene.add(gizmoHelper);
gizmo.addEventListener("dragging-changed", (e) => (orbit.enabled = !e.value));
// One drag = one history step. The object stays where you left it while the
// PC saves it, even if an older state arrives in between.
const pendingXform = new Set();
let localSel = null; // an object you just clicked, before the PC confirms it
gizmo.addEventListener("mouseUp", () => {
  const o = gizmo.object;
  if (!o) return;
  const r = (n) => Math.round(n * 1000) / 1000;
  const id = o.userData.id;
  pendingXform.add(id);
  studio.act("scene_update", {
    id: o.userData.id,
    position: o.position.toArray().map(r),
    rotation: [o.rotation.x, o.rotation.y, o.rotation.z].map((a) => r(a / DEG)),
    scale: o.scale.toArray().map(r),
  }).finally(() => pendingXform.delete(id));
});

const selBox = new THREE.Box3Helper(new THREE.Box3(), 0xf0a33c);
selBox.visible = false;
scene.add(selBox);

// Unit shapes, matching the sizes in server/scene.js.
const GEO = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  sphere: () => new THREE.SphereGeometry(0.5, 32, 16),
  cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 32),
  cone: () => new THREE.ConeGeometry(0.5, 1, 32),
  plane: () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  torus: () => new THREE.TorusGeometry(0.35, 0.15, 16, 48).rotateX(Math.PI / 2),
  capsule: () => new THREE.CapsuleGeometry(0.3, 1, 8, 16),
};

const nodes = new Map(); // object id -> { node, key }
const loader = new GLTFLoader();
const modelCache = new Map(); // url -> Promise<gltf scene>
// Bump when the way models are measured changes, so old readings get redone.
const MEASURE_VERSION = 2;
let loadingModels = 0; // models still downloading, so a capture can wait for them

function loadModel(url) {
  if (!modelCache.has(url)) modelCache.set(url, new Promise((ok, fail) => loader.load(url, (g) => ok(g.scene), undefined, fail)));
  return modelCache.get(url);
}

function makeNode(o, S) {
  if (o.kind !== "model") {
    const mat = new THREE.MeshStandardMaterial({ color: o.color, roughness: 0.8, side: o.kind === "plane" ? THREE.DoubleSide : THREE.FrontSide });
    return new THREE.Mesh(GEO[o.kind](), mat);
  }
  const g = new THREE.Group();
  const asset = S.assets.find((a) => a.id === o.asset_id);
  if (!asset) return g;
  loadingModels++;
  loadModel(asset.url)
    .finally(() => loadingModels--)
    .then((src) => {
      // Plain clone() leaves a rigged (skinned) mesh tied to the original
      // skeleton, which is never in the scene, so the copy draws nowhere.
      // SkeletonUtils gives each copy its own bones.
      const copy = cloneWithSkeleton(src);
      // Measure before parenting, so the size and center are the model's own,
      // not shifted by where the object already sits in the scene.
      copy.updateMatrixWorld(true);
      copy.traverse((n) => {
        if (n.isSkinnedMesh) {
          n.skeleton.update(); // bone matrices are empty until the first render
          n.boundingBox = null;
          n.boundingSphere = null;
        }
      });
      const m = studio.getState()?.measured?.[o.id];
      if (!m || m.v !== MEASURE_VERSION) {
        const box = new THREE.Box3().setFromObject(copy, true);
        if (!box.isEmpty()) {
          const size = box.getSize(new THREE.Vector3()).toArray();
          const center = box.getCenter(new THREE.Vector3()).toArray();
          studio.act("scene_report_bounds", { id: o.id, size, center, v: MEASURE_VERSION });
        }
      }
      g.add(copy);
      refreshSelection();
    })
    .catch(() => studio.toast(`Couldn't load ${asset.name} in the viewport.`));
  return g;
}

function sync(S) {
  if (!S?.scene) return;
  scene.background = new THREE.Color(S.scene.background);
  const seen = new Set();
  for (const o of S.scene.objects) {
    seen.add(o.id);
    const key = o.kind === "model" ? `model:${o.asset_id}` : o.kind;
    let entry = nodes.get(o.id);
    if (entry && entry.key !== key) {
      scene.remove(entry.node);
      entry = null;
    }
    if (!entry) {
      entry = { node: makeNode(o, S), key };
      entry.node.userData.id = o.id;
      scene.add(entry.node);
      nodes.set(o.id, entry);
    }
    const n = entry.node;
    if ((gizmo.object !== n || !gizmo.dragging) && !pendingXform.has(o.id)) {
      n.position.fromArray(o.position);
      n.rotation.set(o.rotation[0] * DEG, o.rotation[1] * DEG, o.rotation[2] * DEG, "XYZ");
      n.scale.fromArray(o.scale);
    }
    if (n.material && o.kind !== "model") n.material.color.set(o.color);
    n.name = o.name;
  }
  for (const [id, entry] of nodes) {
    if (!seen.has(id)) {
      if (gizmo.object === entry.node) gizmo.detach();
      scene.remove(entry.node);
      nodes.delete(id);
    }
  }
  const selId = localSel ?? S.selected3d;
  const sel = selId && nodes.get(selId)?.node;
  const mode = { move: "translate", rotate: "rotate", scale: "scale" }[S.tool];
  if (sel && mode && S.mode === "3d" && !play.on) {
    if (gizmo.object !== sel) gizmo.attach(sel);
    gizmo.setMode(mode);
  } else if (gizmo.object) gizmo.detach();
  refreshSelection();
}

function refreshSelection() {
  const S = studio.getState();
  const id = localSel ?? S?.selected3d;
  const sel = id && nodes.get(id)?.node;
  selBox.visible = !!sel;
  if (sel) selBox.box.setFromObject(sel);
}

// Click to select and point. A drag (orbiting) isn't a click.
const ray = new THREE.Raycaster();
let down = null;
renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
renderer.domElement.addEventListener("pointerup", (e) => {
  if (play.on) return;
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || gizmo.dragging) return;
  down = null;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = ray.intersectObjects([...nodes.values()].map((x) => x.node), true)[0];
  if (!hit) {
    localSel = "";
    sync(studio.getState());
    return studio.act("scene_select", { id: "" }).finally(() => localSel === "" && (localSel = null));
  }
  let n = hit.object;
  while (n && !n.userData.id) n = n.parent;
  if (!n) return;
  const id = n.userData.id;
  const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).toArray() : null;
  localSel = id; // show the pick now; the PC follows
  sync(studio.getState());
  studio.act("scene_select", { id }).finally(() => localSel === id && (localSel = null));
  studio.setPointer({ kind: "3d", id, point: hit.point.toArray(), normal, label: `${id} "${n.name}"` });
});

// Drop a .glb from the media pane onto the viewport.
host.addEventListener("dragover", (e) => {
  if (!e.dataTransfer.types.includes("application/x-anvil-asset")) return;
  e.preventDefault();
  host.classList.add("dropping");
});
host.addEventListener("dragleave", () => host.classList.remove("dropping"));
host.addEventListener("drop", (e) => {
  host.classList.remove("dropping");
  const id = e.dataTransfer.getData("application/x-anvil-asset");
  if (!id) return;
  e.preventDefault();
  const a = studio.getState().assets.find((x) => x.id === id);
  if (a?.type !== "model") return studio.toast("Only 3D models go in the scene. Images and sound stay in the media pane for now.");
  // Land it where it was dropped, on the ground.
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const p = new THREE.Vector3();
  const onGround = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p);
  const r3 = (n) => Math.round(n * 100) / 100;
  studio.act("scene_add_model", { asset_id: id, ...(onGround ? { position: [r3(p.x), 0, r3(p.z)] } : {}) });
});

// Frame the selection, or the whole scene.
document.getElementById("obj-frame").addEventListener("click", () => {
  const S = studio.getState();
  const target = (S.selected3d && nodes.get(S.selected3d)?.node) || null;
  const box = new THREE.Box3();
  if (target) box.setFromObject(target);
  else for (const { node } of nodes.values()) box.expandByObject(node);
  if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1));
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
  const dir = camera.position.clone().sub(orbit.target).normalize();
  orbit.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, radius / Math.sin((camera.fov * DEG) / 2));
});

// ---------- Sandbox play mode ----------
// Walk the live scene in first person. Edits from the PM or the editor keep
// landing in the same three.js scene, so nothing restarts. Press T to talk:
// the game freezes, whatever the crosshair is on is attached to the message,
// and clicking the viewport picks up from the same spot.
const playBtn = document.getElementById("play");
const hud = document.createElement("div");
hud.id = "play-hud";
hud.innerHTML = `<div class="paused" style="display:none"></div><div class="look"></div><div>WASD move · mouse look · Space jump · Shift run · T talk to the PM about what you're looking at · Esc pause · Q leave play</div>`;
const cross = document.createElement("div");
cross.id = "crosshair";
host.append(cross, hud);

const EYE = 1.6, RADIUS = 0.3, STEP = 0.45, GRAVITY = 20, JUMP = 7;
const play = { on: false, frozen: true, pos: new THREE.Vector3(), vy: 0, yaw: 0, pitch: 0, grounded: true, keys: new Set(), saved: null, look: null };

function startPlay() {
  const S = studio.getState();
  if (S.mode !== "3d") return;
  play.on = true;
  play.saved = { cam: camera.position.clone(), target: orbit.target.clone() };
  play.pos.set(camera.position.x, 0, camera.position.z);
  const dir = orbit.target.clone().sub(camera.position);
  play.yaw = Math.atan2(-dir.x, -dir.z);
  play.pitch = 0;
  play.vy = 0;
  orbit.enabled = false;
  gizmo.detach();
  gizmo.getHelper().visible = false;
  host.classList.add("playing");
  playBtn.textContent = "■ Stop";
  resumePlay();
}
function stopPlay() {
  if (!play.on) return;
  play.on = false;
  if (document.pointerLockElement) document.exitPointerLock();
  camera.position.copy(play.saved.cam);
  orbit.target.copy(play.saved.target);
  camera.up.set(0, 1, 0);
  orbit.enabled = true;
  gizmo.getHelper().visible = true;
  host.classList.remove("playing");
  playBtn.textContent = "▶ Play";
  sync(studio.getState());
}
function resumePlay() {
  renderer.domElement.requestPointerLock?.();
}
playBtn.addEventListener("click", () => (play.on ? stopPlay() : startPlay()));
document.addEventListener("pointerlockchange", () => {
  play.frozen = document.pointerLockElement !== renderer.domElement;
  play.keys.clear();
  hud.querySelector(".paused").textContent = play.frozen ? "Frozen. Click the viewport to keep playing." : "";
  hud.querySelector(".paused").style.display = play.frozen ? "" : "none";
});
renderer.domElement.addEventListener("click", () => play.on && play.frozen && resumePlay());
document.addEventListener("mousemove", (e) => {
  if (!play.on || play.frozen) return;
  play.yaw -= e.movementX * 0.0022;
  play.pitch = Math.max(-1.5, Math.min(1.5, play.pitch - e.movementY * 0.0022));
});
document.addEventListener("keydown", (e) => {
  if (!play.on || play.frozen) return;
  const k = e.key.toLowerCase();
  if (k === "t") {
    e.preventDefault();
    talkAboutLook();
  } else if (k === "q") stopPlay();
  else play.keys.add(k === " " ? "space" : k);
});
document.addEventListener("keyup", (e) => play.keys.delete(e.key === " " ? "space" : e.key.toLowerCase()));

// What the crosshair is on.
function lookHit() {
  ray.setFromCamera(new THREE.Vector2(0, 0), camera);
  ray.far = 60;
  const hit = ray.intersectObjects([...nodes.values()].map((x) => x.node), true)[0];
  ray.far = Infinity;
  if (!hit) return null;
  let n = hit.object;
  while (n && !n.userData.id) n = n.parent;
  return n ? { node: n, hit } : null;
}

function talkAboutLook() {
  const h = lookHit();
  if (document.pointerLockElement) document.exitPointerLock();
  const box = document.getElementById("msg");
  if (h) {
    const { node, hit } = h;
    const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).toArray() : null;
    studio.act("scene_select", { id: node.userData.id });
    studio.setPointer({
      kind: "3d",
      id: node.userData.id,
      point: hit.point.toArray(),
      normal,
      via: "play",
      from: camera.position.toArray(),
      label: `${node.userData.id} "${node.name}" (looking at it in play mode, ${hit.distance.toFixed(1)} m away)`,
    });
  }
  box.focus();
}

// Solid boxes for walking: each object's world bounds, updated every frame so
// live edits change what you bump into right away.
function colliders() {
  const out = [];
  for (const { node, key } of nodes.values()) {
    if (key === "plane") {
      const b = new THREE.Box3().setFromObject(node);
      b.min.y -= 0.02;
      out.push(b);
    } else out.push(new THREE.Box3().setFromObject(node));
  }
  return out;
}

function stepPlay(dt) {
  const k = play.keys;
  const speed = k.has("shift") ? 7 : 3.5;
  const fwd = new THREE.Vector3(-Math.sin(play.yaw), 0, -Math.cos(play.yaw));
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const move = new THREE.Vector3();
  if (k.has("w")) move.add(fwd);
  if (k.has("s")) move.sub(fwd);
  if (k.has("d")) move.add(right);
  if (k.has("a")) move.sub(right);
  if (move.lengthSq()) move.normalize().multiplyScalar(speed * dt);
  if (k.has("space") && play.grounded) {
    play.vy = JUMP;
    play.grounded = false;
  }
  const boxes = colliders();
  // Horizontal: try x and z separately so you slide along walls. Low ledges you step onto.
  for (const axis of ["x", "z"]) {
    const next = play.pos.clone();
    next[axis] += move[axis];
    let blocked = false;
    for (const b of boxes) {
      const overlap = next.x + RADIUS > b.min.x && next.x - RADIUS < b.max.x && next.z + RADIUS > b.min.z && next.z - RADIUS < b.max.z;
      if (!overlap || b.max.y <= play.pos.y + 0.01 || b.min.y >= play.pos.y + EYE) continue;
      if (b.max.y - play.pos.y <= STEP && play.grounded) next.y = Math.max(next.y, b.max.y);
      else blocked = true;
    }
    if (!blocked) play.pos.copy(next);
  }
  // Vertical: gravity down to the highest surface under you (the ground is y = 0).
  play.vy -= GRAVITY * dt;
  let floor = 0;
  for (const b of boxes) {
    const under = play.pos.x + RADIUS > b.min.x && play.pos.x - RADIUS < b.max.x && play.pos.z + RADIUS > b.min.z && play.pos.z - RADIUS < b.max.z;
    if (under && b.max.y <= play.pos.y + STEP) floor = Math.max(floor, b.max.y);
  }
  play.pos.y += play.vy * dt;
  if (play.pos.y <= floor) {
    play.pos.y = floor;
    play.vy = 0;
    play.grounded = true;
  } else play.grounded = false;
  if (play.pos.y < -50) play.pos.set(0, 0, 4); // fell off the world
}

function placePlayCamera() {
  camera.position.set(play.pos.x, play.pos.y + EYE, play.pos.z);
  camera.rotation.set(play.pitch, play.yaw, 0, "YXZ");
  const h = lookHit();
  const label = h ? `${h.node.userData.id} "${h.node.name}" · ${h.hit.distance.toFixed(1)} m` : "";
  if (label !== play.look) hud.querySelector(".look").textContent = play.look = label;
}

function resize() {
  const w = host.clientWidth;
  const h = host.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);
window.addEventListener("resize", resize);

const timer = new THREE.Timer();
renderer.setAnimationLoop((t) => {
  timer.update(t);
  const dt = Math.min(timer.getDelta(), 0.05);
  if (host.offsetParent === null) {
    if (play.on) stopPlay(); // left 3D mode or the tab
    return; // hidden: don't burn the GPU
  }
  if (play.on) {
    if (!play.frozen) stepPlay(dt);
    placePlayCamera();
    refreshSelection();
    renderer.render(scene, camera);
    return;
  }
  orbit.update();
  if (gizmo.dragging) refreshSelection();
  renderer.render(scene, camera);
});

studio.onState(sync);
if (studio.getState()) sync(studio.getState());

// ---------- PM vision: render the scene to pictures for the PM ----------
const VIEW_DIRS = {
  front: [0, 0.12, 1],
  back: [0, 0.12, -1],
  left: [-1, 0.12, 0],
  right: [1, 0.12, 0],
  top: [0, 1, 0.0001],
  three_quarter: [1, 0.7, 1],
};

function sceneBox(id) {
  const box = new THREE.Box3();
  if (id) {
    const n = nodes.get(id)?.node;
    if (n) box.setFromObject(n);
  } else for (const { node } of nodes.values()) box.expandByObject(node);
  if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(2, 1, 2));
  return box;
}

function describeFrame(cam, size) {
  const lines = [];
  const v = new THREE.Vector3();
  for (const [id, { node }] of nodes) {
    const b = new THREE.Box3().setFromObject(node);
    if (b.isEmpty()) continue;
    const pts = [];
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(v.set(x, y, z).clone().project(cam));
    const front = pts.filter((p) => p.z < 1);
    if (!front.length) {
      lines.push(`  ${id} "${node.name}": behind the camera`);
      continue;
    }
    const xs = front.map((p) => ((p.x + 1) / 2) * size);
    const ys = front.map((p) => ((1 - p.y) / 2) * size);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    if (x1 < 0 || y1 < 0 || x0 > size || y0 > size) {
      lines.push(`  ${id} "${node.name}": out of frame`);
      continue;
    }
    const c = (n) => Math.round(Math.max(0, Math.min(size, n)));
    lines.push(`  ${id} "${node.name}": box from (${c(x0)},${c(y0)}) to (${c(x1)},${c(y1)}) px`);
    if (lines.length >= 40) break;
  }
  return lines.join("\n");
}

async function captureViews(req) {
  const t0 = performance.now();
  while (loadingModels > 0 && performance.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 100));
  const S = studio.getState();
  if (S) sync(S);
  const size = Math.max(64, Math.min(1024, req.size || 512));
  const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4, colorSpace: THREE.SRGBColorSpace });
  const cam = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
  const box = sceneBox(req.target);
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2);
  const pad = req.padding || 1.25;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx2d = canvas.getContext("2d");
  const hidden = [gizmoHelper, ...(req.showSelection ? [] : [selBox])].filter((o) => o.visible);
  hidden.forEach((o) => (o.visible = false));
  const images = [];
  const info = [];
  try {
    for (const view of req.views || ["current"]) {
      if (view === "current") {
        cam.fov = camera.fov;
        cam.position.copy(camera.position);
        cam.quaternion.copy(camera.quaternion);
        if (req.target) {
          // Same direction as the person's camera, moved to fit the target.
          const dir = camera.position.clone().sub(center).normalize();
          const dist = (radius * pad) / Math.sin((cam.fov * DEG) / 2);
          cam.position.copy(center).addScaledVector(dir, dist);
          cam.up.set(0, 1, 0);
          cam.lookAt(center);
        }
      } else {
        const d = VIEW_DIRS[view];
        if (!d) continue;
        cam.fov = 40;
        const dist = (radius * pad) / Math.sin((cam.fov * DEG) / 2);
        cam.position.copy(center).addScaledVector(new THREE.Vector3(...d).normalize(), dist);
        cam.up.set(0, view === "top" ? 0 : 1, view === "top" ? -1 : 0);
        cam.lookAt(center);
      }
      const dist = cam.position.distanceTo(center);
      cam.near = Math.max(0.01, Math.min(0.05, dist / 200));
      cam.far = Math.max(2000, dist + radius * 20);
      cam.aspect = 1;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();

      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
      const px = new Uint8Array(size * size * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
      renderer.setRenderTarget(prev);
      // WebGL rows start at the bottom; flip them for the picture.
      const img = ctx2d.createImageData(size, size);
      const row = size * 4;
      for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * row, (size - y) * row), y * row);
      ctx2d.putImageData(img, 0, 0);
      const label = `${view}${req.target ? ` of ${req.target}` : ""}`;
      images.push({ label, mime: "image/jpeg", data: canvas.toDataURL("image/jpeg", 0.88).split(",")[1] });
      const r = (n) => Math.round(n * 100) / 100;
      info.push(`${label}: camera at ${cam.position.toArray().map(r).join(",")} looking at ${(view === "current" && !req.target ? orbit.target : center).toArray().map(r).join(",")}\n${describeFrame(cam, size)}`);
    }
  } finally {
    hidden.forEach((o) => (o.visible = true));
    rt.dispose();
  }
  if (loadingModels > 0) info.push("Some models were still loading, so they may be missing from the picture.");
  return { images, info: info.join("\n") };
}
studio.onCapture((req) => {
  if (req.kind !== "3d") throw new Error(`Can't capture ${req.kind}.`);
  return captureViews(req);
});
