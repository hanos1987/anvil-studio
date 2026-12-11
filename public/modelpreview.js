// A small 3D preview for .glb/.gltf assets in the media pane: drag to orbit,
// wheel to zoom, right-drag to pan. One WebGL context, reused between models.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

let renderer = null, scene, camera, controls, current = null, host = null, raf = 0, ro = null, token = 0;

function setup() {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(3, 5, 4);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xbfd4ff, 0.8);
  fill.position.set(-4, 2, -3);
  scene.add(fill);
  camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  ro = new ResizeObserver(resize);
}
function resize() {
  if (!host) return;
  const w = host.clientWidth, h = host.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
function loop() {
  raf = requestAnimationFrame(loop);
  if (!host?.isConnected) return stop();
  controls.update();
  renderer.render(scene, camera);
}
function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (current) scene.remove(current);
  current = null;
  if (host) ro.unobserve(host);
  host = null;
}

// Shows the model at url inside el. Returns a promise that resolves with a short info line.
async function show(el, url) {
  if (!renderer) setup();
  stop();
  const my = ++token;
  host = el;
  el.appendChild(renderer.domElement);
  renderer.domElement.className = "mp-canvas";
  ro.observe(el);
  resize();
  loop();
  const gltf = await new GLTFLoader().loadAsync(url);
  if (my !== token) return "";
  const obj = gltf.scene;
  current = obj;
  scene.add(obj);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const r = Math.max(0.01, size.length() / 2);
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.1;
  camera.near = Math.max(0.001, dist / 500);
  camera.far = dist * 50;
  camera.position.copy(center).add(new THREE.Vector3(0.6, 0.4, 1).normalize().multiplyScalar(dist));
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
  let tris = 0;
  obj.traverse((o) => {
    if (o.isMesh && o.geometry) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position?.count || 0) / 3;
  });
  return `${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)} m · ${Math.round(tris).toLocaleString()} triangles${gltf.animations?.length ? ` · ${gltf.animations.length} animation${gltf.animations.length === 1 ? "" : "s"}` : ""}`;
}

window.AnvilModelPreview = { show, stop };
