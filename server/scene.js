// 3D mode scene model. The scene lives on the server as plain data, so the PM
// can read sizes and positions as numbers. The browser draws it with three.js.
// Units are meters; rotations are degrees (XYZ order); y is up.

export const KINDS = ["box", "sphere", "cylinder", "cone", "plane", "torus", "capsule", "model"];

// Size of each primitive at scale 1, as [width, height, depth].
const UNIT = {
  box: [1, 1, 1],
  sphere: [1, 1, 1],
  cylinder: [1, 1, 1],
  cone: [1, 1, 1],
  plane: [1, 0, 1],
  torus: [1, 0.3, 1],
  capsule: [0.6, 1.6, 0.6],
};

export function freshScene() {
  return { objects: [], nextId: 1, background: "#1b1d22" };
}

const r3 = (v) => v.map((n) => Math.round(n * 1000) / 1000);

function rotate([x, y, z], [rxd, ryd, rzd]) {
  const [rx, ry, rz] = [rxd, ryd, rzd].map((d) => (d * Math.PI) / 180);
  // three.js "XYZ" Euler: R = Rx * Ry * Rz, applied to a column vector.
  let p = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz), z];
  p = [p[0] * Math.cos(ry) + p[2] * Math.sin(ry), p[1], -p[0] * Math.sin(ry) + p[2] * Math.cos(ry)];
  p = [p[0], p[1] * Math.cos(rx) - p[2] * Math.sin(rx), p[1] * Math.sin(rx) + p[2] * Math.cos(rx)];
  return p;
}

// World-space box around an object. Models use the size the browser measured.
export function bounds(obj, measured) {
  let size = UNIT[obj.kind];
  let center = [0, 0, 0];
  if (obj.kind === "model") {
    const m = measured?.[obj.id];
    if (!m) return null;
    size = m.size;
    center = m.center;
  }
  const half = size.map((s) => s / 2);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const local = [(center[0] + sx * half[0]) * obj.scale[0], (center[1] + sy * half[1]) * obj.scale[1], (center[2] + sz * half[2]) * obj.scale[2]];
        const w = rotate(local, obj.rotation).map((v, i) => v + obj.position[i]);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], w[i]);
          max[i] = Math.max(max[i], w[i]);
        }
      }
  return { min: r3(min), max: r3(max), size: r3(max.map((v, i) => v - min[i])) };
}

export function describeObject(obj, measured) {
  const b = bounds(obj, measured);
  const src = obj.kind === "model" ? ` from asset ${obj.asset_id}` : "";
  return `[${obj.id}] ${obj.kind}${src} "${obj.name}" pos ${r3(obj.position).join(",")} rot ${r3(obj.rotation).join(",")} scale ${r3(obj.scale).join(",")} color ${obj.color}` +
    (b ? ` | bounds min ${b.min.join(",")} max ${b.max.join(",")} size ${b.size.join("x")}` : " | bounds not measured yet");
}

export function sceneText(scene, measured, selected) {
  if (!scene.objects.length) return "Scene is empty. A ground grid sits at y=0.";
  return [`${scene.objects.length} objects (y is up, meters, degrees). Selected: ${selected || "nothing"}`, ...scene.objects.map((o) => describeObject(o, measured))].join("\n");
}

// A new object resting on the ground unless a position is given.
export function makeObject(scene, { kind, name, position, rotation, scale, color, asset_id }) {
  const id = "o" + scene.nextId++;
  const s = scale || [1, 1, 1];
  const unitH = UNIT[kind]?.[1] ?? 1;
  return {
    id,
    kind,
    name: name || `${kind} ${id}`,
    asset_id,
    position: position || [0, kind === "model" ? 0 : (unitH * s[1]) / 2, 0],
    rotation: rotation || [0, 0, 0],
    scale: s,
    color: color || (kind === "model" ? "#ffffff" : "#9aa3b2"),
  };
}
