// Adapted from cuic19053-hue/yonglian-kitchen-sandbox@87a0eda (app/src/rice-scene.js).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const FONT = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
const ZONES = { old: "原米货位", new: "新米货位", dock: "待发区" };
const RACK_X = { old: -3.84, new: 0.08 };
const INK = { old: "#ac4a14", new: "#10517f" };
const FLOOR_W = 12.9,
  FLOOR_D = 7.8;
const UP = new THREE.Vector3(0, 1, 0);
const clamp = THREE.MathUtils.clamp;
function quantity(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}
const formatQty = (amount, unit) =>
  unit ? amount + " " + unit : String(amount);

// Round derived quantities at the resolution of the inputs (e.g. 0.3 - 0.1).
function decimalPlaces(value) {
  const [mantissa, exponent = 0] = String(value).split("e");
  return Math.max(0, (mantissa.split(".")[1]?.length || 0) - Number(exponent));
}
function calculated(value, a, b) {
  const places = Math.max(decimalPlaces(a), decimalPlaces(b));
  return places <= 100 ? Number(value.toFixed(places)) : value;
}

function dispatchLabel(oldQty, oldUnit, newQty, newUnit) {
  if (!newQty) return formatQty(oldQty, oldUnit);
  if (!oldQty) return formatQty(newQty, newUnit);
  if (oldUnit === newUnit) {
    const total = oldQty + newQty;
    if (Number.isFinite(total))
      return formatQty(calculated(total, oldQty, newQty), oldUnit);
  }
  return formatQty(oldQty, oldUnit) + " + " + formatQty(newQty, newUnit);
}

function paint(width, height, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  draw(ctx, width, height);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

function label(ctx, text, x, y, size, color, weight = 700, maxWidth) {
  ctx.fillStyle = color;
  ctx.font = weight + " " + size + "px " + FONT;
  if (maxWidth === undefined) ctx.fillText(text, x, y);
  else ctx.fillText(text, x, y, maxWidth);
}

// A single bent panicle, used as a stamped mark on both the depot and its sacks.
function riceMark(ctx, x, y, scale, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-9, 23);
  ctx.quadraticCurveTo(-5, -5, 11, -24);
  ctx.stroke();
  for (let i = 0; i < 5; i++) {
    const px = -7 + i * 3.35,
      py = 12 - i * 7;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(px + side * 4, py - 3, 2.7, 6.4, side * 0.82, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.restore();
}

function randomGenerator(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function sackPrint(kind, product = "") {
  const ink = INK[kind],
    old = kind === "old";
  return paint(512, 512, (c, w, h) => {
    c.fillStyle = old ? "#d8c7ae" : "#f3e6c5";
    c.fillRect(0, 0, w, h);
    c.fillStyle = ink;
    for (const [x, width] of [
      [28, 6],
      [44, 31],
      [437, 31],
      [478, 6],
    ])
      c.fillRect(x, 0, width, h);
    riceMark(c, 125, 125, 1.14, ink);
    label(c, product ? product.split(" · ")[0] : "大 米", 162, 152, 67, ink, 900, 245);
    label(c, product ? "学 校 订 单 备 货" : "学 校 食 堂 用 粮", 165, 180, 19, ink);
    c.fillRect(87, 214, 338, 5);
    label(c, product || (old ? "A 大米" : "普通大米"), 106, 275, 43, ink, 800, 212);
    label(c, old ? "A / 01" : "B / 02", 323, 270, 22, ink);
    // Warp, weft and stitched end closures continue around the circumference.
    c.fillStyle = "rgba(94,72,39,.095)";
    for (let x = 0; x < w; x += 4) c.fillRect(x, 0, 1, h);
    c.fillStyle = "rgba(255,255,250,.20)";
    for (let y = 0; y < h; y += 3) c.fillRect(0, y, w, 1);
    c.fillStyle = "#917e5e";
    for (const x of [10, 498])
      for (let y = 0; y < h; y += 11) c.fillRect(x, y, 3, 6);
  });
}

// A neutral stock marker. The order unit can describe weight, volume or pieces.
function packPrint(kind, name, unit) {
  return paint(512, 256, (c, w, h) => {
    c.fillStyle = kind === "old" ? "#caaf88" : "#c6c5a6";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#aa956f";
    c.fillRect(0, 0, w, 18);
    c.fillRect(0, h - 18, w, 18);
    c.fillStyle = "#fbefd9";
    c.fillRect(22, 32, w - 44, h - 65);
    c.fillStyle = INK[kind];
    c.fillRect(22, 32, 12, h - 65);
    label(c, name, 47, 122, 69, INK[kind], 800, 418);
    label(
      c,
      unit ? "本单物料  /  " + unit : "本单物料",
      49,
      185,
      33,
      INK[kind],
      700,
      308,
    );
    for (let i = 0; i < 19; i++)
      c.fillRect(377 + i * 4.4, 152, i % 3 ? 1.5 : 3, 38);
  });
}

function shelfPrint(kind, name, detail) {
  return paint(900, 146, (c, w, h) => {
    c.fillStyle = INK[kind];
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#f1e8cc";
    c.fillRect(9, 9, 185, h - 18);
    label(c, kind === "old" ? "A1" : "B2", 27, 108, 99, INK[kind], 900);
    label(
      c,
      name,
      221,
      detail ? 79 : 102,
      detail ? 66 : 79,
      "#fff1d7",
      800,
      462,
    );
    if (detail) label(c, detail, 224, 124, 35, "#f1e8cc", 700, 462);
    for (let i = 0; i < 38; i++)
      c.fillRect(698 + i * 4.4, 42, i % 4 === 0 ? 3 : 1.3, 52);
  });
}

// Cross sections flatten towards both sewn ends. UVs wrap the printed fabric
// from the back over the crown to the front, without a seam on the visible face.
function sackGeometry() {
  const vertices = [],
    uv = [],
    indices = [];
  const along = 12,
    around = 20;
  const power = (v, exponent) => Math.sign(v) * Math.pow(Math.abs(v), exponent);
  for (let i = 0; i <= along; i++) {
    const u = i / along,
      x = u * 2 - 1;
    const end = Math.pow(Math.abs(x), 4);
    for (let j = 0; j <= around; j++) {
      const v = j / around,
        a = v * Math.PI * 2;
      const fold = 0.012 * Math.cos(a * 6 + x) * end;
      const y = power(Math.sin(a), 0.78) * (0.151 - end * 0.142) + 0.018 * end;
      const z = -power(Math.cos(a), 0.68) * (0.363 - end * 0.04 + fold);
      vertices.push(x * (0.528 + 0.014 * Math.cos(a * 3) * end), y, z);
      uv.push(u, 1 - v);
      if (i < along && j < around) {
        const k = i * (around + 1) + j,
          n = k + around + 1;
        indices.push(k, k + 1, n, n, k + 1, n + 1);
      }
    }
  }
  for (let j = 1; j < around - 1; j++) {
    const k = along * (around + 1);
    indices.push(0, j + 1, j, k, k + j, k + j + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function floorPrint() {
  return paint(1720, 1040, (c, w, h) => {
    const rand = randomGenerator(51);
    const image = c.createImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const n =
          rand() * 12 -
          6 +
          3 * Math.sin(x / 83 + Math.sin(y / 59)) +
          2 * Math.cos((x - y) / 57);
        image.data[i] = 157 + n;
        image.data[i + 1] = 167 + n;
        image.data[i + 2] = 176 + n;
        image.data[i + 3] = 255;
      }
    c.putImageData(image, 0, 0);
    c.scale(w / FLOOR_W, h / FLOOR_D);
    c.translate(FLOOR_W / 2, FLOOR_D / 2);
    for (const x of [-5, -2, 1, 4]) {
      c.fillStyle = "#999e91";
      c.fillRect(x, -4, 0.012, 8);
    }
    for (const z of [-0.65, 2.55]) c.fillRect(-6.5, z, 13, 0.014);
    const line = (x, z, dx, dz, color) => {
      c.fillStyle = color;
      c.fillRect(x, z, dx, dz);
    };
    function stencil(text, x, z, size, color) {
      c.save();
      c.translate(x, z);
      c.scale(0.01, 0.01);
      label(c, text, 0, 0, size * 100, color, 800);
      c.restore();
    }
    const ivory = "#f0f5f7",
      yellow = "#ffbb1a",
      gray = "#415465";
    c.lineWidth = 0.045;
    for (const [x, z, dx, dz, color] of [
      [-5.73, -2.94, 3.78, 2.2, ivory],
      [-1.82, -2.94, 3.8, 2.2, ivory],
      [-2.02, 0.62, 2.58, 2.57, ivory],
      [0.93, 0.38, 3.36, 2.81, yellow],
    ]) {
      c.strokeStyle = color;
      c.strokeRect(x, z, dx, dz);
      c.lineWidth = 0.09;
      for (const [px, pz, sx, sz] of [
        [x, z, 1, 1],
        [x + dx, z, -1, 1],
        [x, z + dz, 1, -1],
        [x + dx, z + dz, -1, -1],
      ]) {
        c.beginPath();
        c.moveTo(px + sx * 0.31, pz);
        c.lineTo(px, pz);
        c.lineTo(px, pz + sz * 0.26);
        c.stroke();
      }
      c.lineWidth = 0.045;
    }
    stencil("复核暂存", -1.67, 2.97, 0.25, gray);
    stencil("出库集货", 1.22, 2.96, 0.29, gray);
    line(-6.22, -0.46, 11.4, 0.038, yellow);
    line(4.58, -2.55, 0.045, 5.86, yellow);
    for (let x = -5.85; x < 4.3; x += 1.05) line(x, -0.03, 0.41, 0.045, ivory);
    for (const z of [-1.68, -0.82, 0.04, 0.9, 1.76]) {
      c.save();
      c.translate(5.25, z);
      c.strokeStyle = ivory;
      c.lineWidth = 0.085;
      c.beginPath();
      c.moveTo(-0.32, 0.17);
      c.lineTo(0, -0.14);
      c.lineTo(0.32, 0.17);
      c.stroke();
      c.restore();
    }
    line(-6.3, 3.55, 12.6, 0.05, ivory);
    for (let i = 0; i < 1400; i++) {
      line(
        rand() * 12.6 - 6.3,
        rand() * 7.6 - 3.8,
        rand() * 0.035,
        0.008,
        "rgba(85,91,78,.16)",
      );
    }
  });
}

export function createRiceScene(host, { onSelect } = {}) {
  // Construct first so a failed WebGL context leaves the fallback host empty.
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: "low-power",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  const canvas = renderer.domElement;
  Object.assign(canvas.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    display: "block",
  });
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    "永润智配周转仓三维场景，可拖动旋转或通过货位按钮选择区域",
  );
  const oldPosition = host.style.position;
  const positionHost = getComputedStyle(host).position === "static";
  if (positionHost) host.style.position = "relative";
  host.append(canvas);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#182838");
  const camera = new THREE.OrthographicCamera(-8, 8, 5, -5, 0.1, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minPolarAngle = 0.055;
  controls.maxPolarAngle = 1.26;
  controls.minAzimuthAngle = -0.52;
  controls.maxAzimuthAngle = 0.93;
  controls.minZoom = 0.68;
  controls.maxZoom = 2.8;
  controls.rotateSpeed = 0.65;
  controls.zoomSpeed = 0.8;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const root = new THREE.Group();
  scene.add(root);
  scene.add(new THREE.HemisphereLight(0xf4f8ff, 0xaabbc8, 1.68));
  const sun = new THREE.DirectionalLight(0xfff5eb, 2.55);
  sun.position.set(-4.5, 12, 5.3);
  sun.shadow.radius = 2.3;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -9,
    right: 9,
    top: 8,
    bottom: -8,
    near: 0.5,
    far: 32,
  });
  sun.shadow.normalBias = 0.018;
  sun.shadow.bias = -0.0003;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xd9edff, 0.82);
  fill.position.set(6, 5, -3);
  scene.add(fill);

  const geometry = new Set(),
    materials = new Set(),
    maps = new Set();
  const keep = (set, item) => {
    set.add(item);
    return item;
  };
  const geo = (g) => keep(geometry, g);
  const mat = (m) => keep(materials, m);
  const texture = (t) => keep(maps, t);
  const block = geo(new THREE.BoxGeometry()),
    wheel = geo(new THREE.CylinderGeometry(0.5, 0.5, 1, 20));
  const timber = geo(new THREE.BoxGeometry());
  const grain = texture(
    paint(128, 512, (c, w, h) => {
      const rand = randomGenerator(28);
      c.fillStyle = "#f4eddc";
      c.fillRect(0, 0, w, h);
      for (let i = 0; i < 240; i++) {
        const x = rand() * w,
          y = rand() * h;
        c.strokeStyle = i % 3 ? "rgba(107,71,40,.14)" : "rgba(255,250,226,.6)";
        c.lineWidth = rand() * 1.5 + 0.5;
        c.beginPath();
        c.moveTo(x, y);
        c.bezierCurveTo(
          x - 2,
          y + 35,
          x + 4,
          y + 60,
          x + 1,
          y + 40 + rand() * 120,
        );
        c.stroke();
      }
    }),
  );
  const woodMaterial = mat(
    new THREE.MeshStandardMaterial({ map: grain, roughness: 0.91 }),
  );
  const sheet = geo(new THREE.PlaneGeometry());
  const common = mat(
    new THREE.MeshStandardMaterial({ roughness: 0.76, metalness: 0.11 }),
  );
  const primitives = new Map(),
    pickables = [],
    instances = [];
  const white = "#efe8d6",
    dark = "#142740",
    metal = "#36587b",
    ochre = "#ffae11";
  const teal = "#38627a",
    wood = "#bb905c",
    paleWood = "#d1a977";
  const transform = new THREE.Object3D();
  function solid(
    x,
    y,
    z,
    w,
    h,
    d,
    color,
    zone = null,
    shape = block,
    rot = null,
    parent = null,
  ) {
    transform.position.set(x, y, z);
    transform.scale.set(w, h, d);
    transform.rotation.set(...(rot || [0, 0, 0]));
    transform.updateMatrix();
    const matrix = transform.matrix.clone();
    if (parent) matrix.premultiply(parent);
    if (!primitives.has(shape)) primitives.set(shape, []);
    primitives.get(shape).push({ matrix, color, zone });
  }
  function strut(a, b, thickness, color, zone = null) {
    const start = new THREE.Vector3(...a),
      end = new THREE.Vector3(...b);
    const dir = end.clone().sub(start);
    const q = new THREE.Quaternion().setFromUnitVectors(
      UP,
      dir.clone().normalize(),
    );
    const e = new THREE.Euler().setFromQuaternion(q);
    const mid = start.lerp(end, 0.5);
    solid(
      mid.x,
      mid.y,
      mid.z,
      thickness,
      dir.length(),
      thickness,
      color,
      zone,
      block,
      [e.x, e.y, e.z],
    );
  }
  function panel(map, x, y, z, w, h, zone, flat = false) {
    const m = mat(
      new THREE.MeshStandardMaterial({ map: texture(map), roughness: 0.9 }),
    );
    const face = new THREE.Mesh(sheet, m);
    face.position.set(x, y, z);
    face.scale.set(w, h, 1);
    if (flat) face.rotation.x = -Math.PI / 2;
    face.receiveShadow = true;
    face.userData.zone = zone;
    root.add(face);
    pickables.push(face);
    return face;
  }

  // The sectioned slab has a painted steel edge and a raised dock sill.
  solid(0, -0.35, 0, 12.98, 0.38, 7.88, dark);
  solid(0, -0.14, 0, 12.92, 0.23, 7.82, "#b5b6a6");
  panel(floorPrint(), 0, -0.017, 0, FLOOR_W, FLOOR_D, null, true);
  // A low-contrast reference grid keeps the model legible when the view rotates.
  const grid = texture(
    paint(128, 128, (ctx, w, h) => {
      ctx.fillStyle = "#132438";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#2d475f";
      ctx.fillRect(0, 0, w, 2);
      ctx.fillRect(0, 0, 2, h);
    }),
  );
  grid.wrapS = grid.wrapT = THREE.RepeatWrapping;
  grid.repeat.set(120, 120);
  const ground = new THREE.Mesh(
    sheet,
    mat(new THREE.MeshStandardMaterial({ map: grid, roughness: 1 })),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.55;
  ground.scale.set(180, 180, 1);
  ground.receiveShadow = true;
  root.add(ground);
  for (let x = -6.1; x < 6.5; x += 0.46) {
    solid(
      x,
      -0.32,
      3.95,
      0.22,
      0.25,
      0.014,
      "#ffb521",
      null,
      block,
      [0, 0, -0.36],
    );
  }

  // Mark the rolling door and loading lane with striped steel edge guards.
  for (const x of [2.9,5.86]) {
    solid(x,0.88,-3.16,0.135,1.76,0.12,dark,"dock");
    for(let n=0;n<6;n++) solid(x,0.12+n*0.28,-3.09,0.135,0.132,0.025,ochre,"dock",block,[0,0,-0.3]);
  }
  for (const x of [2.45,6.14]) {
    solid(x,3.47,-3.42,0.23,0.28,0.2,metal,"dock");
    solid(x,3.47,-3.30,0.15,0.18,0.1,ochre,"dock");
  }
  // Baked contact occlusion keeps the foundations, pallets and tyres seated
  // on concrete without a screen-space effects pass.
  const shadeMap = texture(
    paint(192, 128, (c, w, h) => {
      c.filter = "blur(8px)";
      c.fillStyle = "#ffffff";
      c.fillRect(19, 18, w - 38, h - 36);
    }),
  );
  function contact(x, y, z, w, d, opacity, angle = 0) {
    const m = mat(
      new THREE.MeshBasicMaterial({
        map: shadeMap,
        color: "#455449",
        transparent: true,
        opacity,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    const shade = new THREE.Mesh(sheet, m);
    shade.rotation.order = "YXZ";
    shade.rotation.set(-Math.PI / 2, angle, 0);
    shade.position.set(x, y, z);
    shade.scale.set(w, d, 1);
    shade.renderOrder = 1;
    root.add(shade);
  }
  contact(0, -0.547, 0, 15.96, 10.24, 0.33);
  for (const x of Object.values(RACK_X))
    contact(x, -0.013, -1.96, 4.47, 2.52, 0.4);
  for (const x of [-0.73, 2.59]) contact(x, -0.013, 1.66, 2.95, 2.29, 0.36);
  contact(-4.24, -0.013, 1.85, 1.43, 2.48, 0.42, 1.14);

  // The cutaway keeps a full rear wall and only the first return of the side wall.
  solid(0, 2.01, -3.79, 12.94, 4.08, 0.2, "#c4cfdb");
  solid(0, 0.63, -3.655, 12.85, 1.27, 0.085, teal);
  solid(0, 1.32, -3.62, 12.85, 0.074, 0.07, "#faae1d");
  solid(0, 0.12, -3.58, 12.85, 0.18, 0.12, dark);
  solid(-6.37, 1.63, -2.39, 0.18, 3.32, 2.85, "#becbd7");
  solid(-6.255, 0.62, -2.38, 0.07, 1.25, 2.85, teal);
  solid(-6.245, 1.31, -2.39, 0.075, 0.07, 2.85, "#faae1d");
  solid(-6.36, 3.33, -2.39, 0.22, 0.12, 2.95, metal);
  for (let x = -6.22; x <= 6.3; x += 0.57)
    solid(x, 2.64, -3.674, 0.014, 2.49, 0.028, "#b2b7a8");
  for (const x of [-6.28, -1.96, 2.39, 6.29]) {
    solid(x, 2.06, -3.55, 0.16, 4.13, 0.23, metal);
    solid(x, 3.91, -3.39, 0.34, 0.12, 0.43, dark);
  }
  solid(0, 4.13, -3.67, 13.04, 0.17, 0.43, dark);
  solid(0, 4.22, -3.65, 13.06, 0.055, 0.47, "#91a296");
  // Factory sash, cable conduit and linear work lamps.
  for (const x of [0.23, 4.38]) {
    solid(x, 3.58, -3.57, 3.53, 0.62, 0.12, metal);
    panel(
      paint(700, 110, (c, w, h) => {
        const g = c.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, "#88aaa9");
        g.addColorStop(0.52, "#b8d2c9");
        g.addColorStop(1, "#dae1ce");
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);
        for (const k of [0, 2, 5]) {
          c.fillStyle = "rgba(250,252,232,.24)";
          c.beginPath();
          c.moveTo(k * 100 + 75, 0);
          c.lineTo(k * 100 + 128, 0);
          c.lineTo(k * 100 + 46, 110);
          c.lineTo(k * 100 - 8, 110);
          c.fill();
        }
        for (let k = 0; k < 7; k++) {
          c.fillStyle = "#536b65";
          c.fillRect(k * 100, 0, 6, h);
        }
      }),
      x,
      3.58,
      -3.49,
      3.46,
      0.52,
      null,
    );
    solid(x, 3.51, -3.456, 3.51, 0.025, 0.032, metal);
  }
  for (const x of [-3.93, 0.15, 4.35]) {
    solid(x, 3.99, -3.24, 1.73, 0.08, 0.23, "#8a998c");
    solid(x, 3.945, -3.21, 1.59, 0.02, 0.17, "#fff3d0");
  }
  solid(-4.15, 3.48, -3.55, 3.89, 0.96, 0.09, "#162b44");
  function depotPrint(imported) {
    return paint(1024, 248, (c, w, h) => {
      c.fillStyle = "#142941";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#667789";
      c.lineWidth = 3;
      c.strokeRect(12, 12, w - 24, h - 24);
      if (imported) {
        c.strokeStyle = "#ffb820";
        c.lineWidth = 7;
        c.strokeRect(51, 77, 98, 83);
        c.strokeRect(89, 77, 21, 32);
      } else riceMark(c, 98, 118, 2.38, "#ffb820");
      label(c, "永润智配周转仓", 192, 131, 91, "#fcf3d9", 800);
      label(
        c,
        imported
          ? "SCHOOL FOOD LOGISTICS   /   ORDER STOCK"
          : "SCHOOL FOOD LOGISTICS   /   GRAIN DEPOT",
        197,
        193,
        33,
        "#d7cc9f",
      );
    });
  }
  const depot = panel(depotPrint(false), -4.15, 3.48, -3.496, 3.88, 0.94, null);

  solid(4.38, 1.5, -3.51, 3.14, 3.0, 0.27, dark, "dock");
  solid(4.38, 1.42, -3.34, 2.85, 2.84, 0.12, "#b1bdc8", "dock");
  for (let i = 0; i < 17; i++)
    solid(4.38, 0.13 + i * 0.16, -3.265, 2.82, 0.035, 0.043, "#788ea5", "dock");
  solid(4.38, 2.99, -3.29, 3.23, 0.2, 0.37, metal, "dock");
  solid(4.38, 0.1, -3.13, 2.88, 0.12, 0.38, "#67766d", "dock");
  panel(
    paint(480, 110, (c, w, h) => {
      c.fillStyle = "#ffc337";
      c.fillRect(0, 0, w, h);
      label(c, "03", 16, 81, 70, "#131f32", 900);
      label(c, "出库月台", 123, 79, 62, "#131f32", 800);
    }),
    4.38,
    2.33,
    -3.222,
    1.7,
    0.39,
    "dock",
  );
  for (const x of [2.76, 6.02]) {
    solid(x, 0.34, -2.96, 0.16, 0.68, 0.16, ochre, "dock", wheel);
    solid(x, 0.42, -2.96, 0.164, 0.13, 0.164, dark, "dock", wheel);
    solid(x, 0.045, -2.96, 0.29, 0.09, 0.29, metal, "dock");
  }

  // Galvanized electrical conduit and the shutter control station.
  for (const y of [2.03, 2.12])
    solid(0.23, y, -3.535, 3.98, 0.035, 0.045, "#8a9790");
  solid(5.99, 1.92, -3.52, 0.052, 1.72, 0.055, metal, "dock");
  solid(5.99, 1.37, -3.45, 0.32, 0.44, 0.17, "#53665f", "dock");
  solid(5.99, 1.37, -3.35, 0.264, 0.368, 0.037, "#d8d4bf", "dock");
  for (const [y, col] of [
    [1.46, "#49856e"],
    [1.3, "#a5513a"],
  ]) {
    solid(5.99, y, -3.31, 0.082, 0.04, 0.082, col, "dock", wheel, [
      Math.PI / 2,
      0,
      0,
    ]);
  }
  function rack(kind) {
    const x = RACK_X[kind],
      frame = "#0e4277",
      beam = "#ee7118";
    for (const dx of [-1.76, 1.76]) {
      for (const z of [-2.82, -1.1]) {
        solid(x + dx, 1.33, z, 0.108, 2.66, 0.12, frame, kind);
        solid(x + dx, 0.055, z, 0.24, 0.105, 0.22, metal, kind);
        solid(x + dx, 0.22, z, 0.135, 0.22, 0.137, ochre, kind);
        for (let i = 0; i < 9; i++)
          solid(
            x + dx,
            0.54 + i * 0.22,
            z + 0.064,
            0.031,
            0.065,
            0.008,
            dark,
            kind,
          );
      }
      strut([x + dx, 0.4, -2.77], [x + dx, 1.45, -1.13], 0.054, metal, kind);
      strut([x + dx, 1.45, -1.13], [x + dx, 2.53, -2.77], 0.054, metal, kind);
    }
    for (const y of [0.31, 1.45]) {
      solid(x, y, -1.96, 3.58, 0.1, 1.79, "#9b947a", kind);
      for (const z of [-2.81, -1.08]) {
        solid(x, y, -0.004 + z, 3.63, 0.158, 0.12, beam, kind);
        solid(x, y + 0.055, z + 0.067, 3.6, 0.026, 0.019, "#ffa131", kind);
      }
      for (let i = 0; i < 9; i++)
        solid(
          x - 1.56 + i * 0.389,
          y + 0.074,
          -1.96,
          0.32,
          0.05,
          1.64,
          paleWood,
          kind,
          timber,
        );
    }
    solid(x, 2.58, -1.07, 3.64, 0.17, 0.12, frame, kind);
    return panel(
      shelfPrint(kind, kind === "old" ? "A 大米" : "普通大米"),
      x,
      2.58,
      -0.995,
      2.31,
      0.375,
      kind,
    );
  }
  const signs = { old: rack("old"), new: rack("new") };

  function pallet(x, z) {
    for (const dx of [-0.91, 0, 0.91])
      solid(x + dx, 0.102, z, 0.19, 0.2, 1.7, wood, "dock", timber);
    for (let j = 0; j < 7; j++)
      solid(
        x - 1.03 + j * 0.343,
        0.24,
        z,
        0.3,
        0.078,
        1.71,
        j % 3 === 0 ? wood : paleWood,
        "dock",
        timber,
      );
    for (const dz of [-0.68, 0, 0.68])
      solid(x, 0.035, z + dz, 2.33, 0.06, 0.25, paleWood, "dock");
  }
  const holdX = -0.73,
    dockX = 2.59,
    palletZ = 1.66;
  pallet(holdX, palletZ);
  pallet(dockX, palletZ);

  // Counterbalanced electric lift. Local +Z is the direction of the forks.
  const truck = new THREE.Matrix4()
    .makeRotationY(1.14)
    .setPosition(-4.24, 0, 1.85);
  const lift = (x, y, z, w, h, d, color, shape = block, rot = null) =>
    solid(x, y, z, w, h, d, color, "dock", shape, rot, truck);
  const rubber = "#282f2d",
    yellow = "#f7a600";
  lift(0, 0.38, -0.05, 0.92, 0.29, 1.62, dark);
  lift(0, 0.6, -0.5, 1.0, 0.46, 0.75, yellow);
  lift(0, 0.69, -0.88, 0.86, 0.27, 0.12, yellow);
  lift(0, 0.52, 0.32, 0.84, 0.12, 0.76, "#69756b");
  for (const x of [-0.485, 0.485]) {
    lift(x, 0.54, -0.12, 0.1, 0.31, 1.27, yellow);
    lift(x * 1.11, 0.59, -0.56, 0.018, 0.083, 0.43, dark);
    for (const z of [-0.59, 0.54]) {
      const size = z < 0 ? 0.44 : 0.54;
      lift(x, size / 2, z, size, 0.15, size, rubber, wheel, [
        0,
        0,
        Math.PI / 2,
      ]);
      lift(
        x * 1.17,
        size / 2,
        z,
        size * 0.56,
        0.045,
        size * 0.56,
        "#c6b99c",
        wheel,
        [0, 0, Math.PI / 2],
      );
      lift(
        x * 1.23,
        size / 2,
        z,
        size * 0.24,
        0.025,
        size * 0.24,
        metal,
        wheel,
        [0, 0, Math.PI / 2],
      );
    }
    for (const z of [-0.51, 0.47])
      lift(x * 0.86, 1.26, z, 0.055, 1.18, 0.069, dark);
    lift(x * 0.87, 1.89, -0.04, 0.07, 0.08, 1.22, dark);
  }
  for (const z of [-0.62, 0.53]) lift(0, 1.95, z, 1.02, 0.09, 0.14, yellow);
  for (const x of [-0.47, -0.24, 0, 0.24, 0.47])
    lift(x, 1.95, -0.045, 0.075, 0.08, 1.19, yellow);
  lift(0, 1.97, -0.39, 1.01, 0.07, 0.48, yellow);
  for (const x of [-0.33, 0.33]) {
    lift(x, 1.84, 0.56, 0.16, 0.13, 0.1, dark);
    lift(x, 1.84, 0.616, 0.12, 0.08, 0.018, "#ffedbe");
  }
  for (const dx of [-0.29, -0.145, 0, 0.145, 0.29])
    lift(dx, 0.84, -0.59, 0.054, 0.025, 0.31, metal);
  for (const dx of [-0.28, 0.28])
    lift(dx, 0.69, -0.957, 0.16, 0.074, 0.022, "#c56b42");
  lift(0, 2.055, -0.47, 0.12, 0.12, 0.12, "#da782c", wheel);
  lift(0, 0.81, -0.16, 0.48, 0.11, 0.44, rubber);
  lift(0, 0.98, -0.37, 0.48, 0.38, 0.1, rubber, block, [-0.14, 0, 0]);
  lift(0, 0.84, 0.33, 0.072, 0.43, 0.072, dark, wheel, [-0.36, 0, 0]);
  const steering = geo(new THREE.TorusGeometry(0.142, 0.019, 6, 20));
  lift(0, 1.07, 0.25, 1, 1, 1, rubber, steering, [-1.02, 0, 0]);
  for (const x of [-0.31, 0.31]) {
    lift(x, 1.05, 0.8, 0.097, 2.1, 0.14, dark);
    lift(x, 0.94, 0.875, 0.041, 1.65, 0.035, "#a7b2a6");
    lift(x, 0.35, 0.97, 0.105, 0.48, 0.12, metal);
    lift(x, 0.127, 1.42, 0.13, 0.065, 0.97, metal);
  }
  lift(0, 0.71, 0.93, 0.79, 0.12, 0.09, dark);
  lift(0, 1.99, 0.8, 0.72, 0.1, 0.14, dark);
  lift(0, 0.97, 0.81, 0.09, 1.7, 0.09, "#89988e", wheel);

  for (const [shape, parts] of primitives) {
    const mesh = new THREE.InstancedMesh(
      shape,
      shape === timber ? woodMaterial : common,
      parts.length,
    );
    const color = new THREE.Color();
    parts.forEach((part, i) => {
      mesh.setMatrixAt(i, part.matrix);
      mesh.setColorAt(i, color.set(part.color));
    });
    mesh.userData.zones = parts.map((part) => part.zone);
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
    pickables.push(mesh);
    instances.push(mesh);
  }
  primitives.clear();

  function outline(x, z, w, d) {
    const map = texture(
      paint(384, 256, (c, cw, ch) => {
        c.shadowColor = c.strokeStyle = "#ffffff";
        c.shadowBlur = 14;
        c.fillStyle = "rgba(255,255,255,.095)";
        c.fillRect(12, 12, cw - 24, ch - 24);
        c.lineWidth = 4;
        c.strokeRect(12, 12, cw - 24, ch - 24);
        c.shadowBlur = 0;
        c.lineWidth = 9;
        for (const [cx, cy, sx, sy] of [
          [12, 12, 1, 1],
          [cw - 12, 12, -1, 1],
          [12, ch - 12, 1, -1],
          [cw - 12, ch - 12, -1, -1],
        ]) {
          c.beginPath();
          c.moveTo(cx + sx * 27, cy);
          c.lineTo(cx, cy);
          c.lineTo(cx, cy + sy * 22);
          c.stroke();
        }
      }),
    );
    const m = mat(
      new THREE.MeshBasicMaterial({
        map,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    const frame = new THREE.Mesh(sheet, m);
    frame.rotation.x = -Math.PI / 2;
    frame.position.set(x, 0.004, z);
    frame.scale.set(w, d, 1);
    frame.renderOrder = 2;
    frame.visible = false;
    root.add(frame);
    return frame;
  }
  const borders = {
    old: outline(RACK_X.old, -1.91, 4.01, 2.36),
    new: outline(RACK_X.new, -1.91, 4.01, 2.36),
    hold: outline(holdX, 1.88, 2.79, 2.82),
    dock: outline(dockX, 1.79, 3.58, 3.05),
  };
  // These directions use the clear aisle between racks and pallets. They describe
  // the next stock movement at the viewed node, including when replaying history.
  function aisleArrow(fromX, fromZ, toX, toZ, color) {
    const map = texture(paint(780, 472, (c, w, h) => {
      c.scale(w / FLOOR_W, h / FLOOR_D);
      c.translate(FLOOR_W / 2, FLOOR_D / 2);
      const aisleZ = 0.05;
      const signZ = Math.sign(toZ - aisleZ);
      c.lineJoin = c.lineCap = "round";
      c.beginPath();
      c.moveTo(fromX, fromZ);
      c.lineTo(fromX, aisleZ);
      c.lineTo(toX, aisleZ);
      c.lineTo(toX, toZ - signZ * 0.12);
      c.strokeStyle = "#263a30";
      c.lineWidth = 0.23;
      c.stroke();
      c.strokeStyle = color;
      c.lineWidth = 0.145;
      c.stroke();
      c.beginPath();
      c.moveTo(toX, toZ);
      c.lineTo(toX - 0.29, toZ - signZ * 0.42);
      c.lineTo(toX + 0.29, toZ - signZ * 0.42);
      c.closePath();
      c.fillStyle = color;
      c.strokeStyle = "#263a30";
      c.lineWidth = 0.045;
      c.stroke();
      c.fill();
      // Chevron at mid-aisle remains visible when a tall stack hides the endpoint.
      const midX = (fromX + toX) / 2;
      const backX = midX - Math.sign(toX - fromX) * 0.26;
      c.beginPath();
      c.moveTo(backX, aisleZ - 0.24);
      c.lineTo(midX, aisleZ);
      c.lineTo(backX, aisleZ + 0.24);
      c.strokeStyle = "#263a30";
      c.lineWidth = 0.14;
      c.stroke();
      c.strokeStyle = "#fff8da";
      c.lineWidth = 0.07;
      c.stroke();
    }));
    const material = mat(new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
    const arrow = new THREE.Mesh(sheet, material);
    arrow.rotation.x = -Math.PI / 2;
    arrow.scale.set(FLOOR_W, FLOOR_D, 1);
    arrow.position.y = 0.013;
    arrow.renderOrder = 3;
    arrow.visible = false;
    root.add(arrow);
    return arrow;
  }
  const returnArrow = aisleArrow(holdX - 0.68, 0.74, RACK_X.old + 0.68, -0.75, "#ffb03e");
  const pickArrow = aisleArrow(RACK_X.new, -0.75, dockX + 0.23, 0.64, "#70d6ff");
  const inboundArrow = aisleArrow(RACK_X.old+0.5,-0.75,dockX+0.23,0.64,"#70d6ff");
  const slipMap = paint(656, 162, () => {});
  panel(slipMap, 4.38, 1.68, -3.215, 2.29, 0.57, "dock");
  const lamp = new THREE.Mesh(
    wheel,
    mat(
      new THREE.MeshStandardMaterial({ color: "#97baba", emissive: "#244c42" }),
    ),
  );
  lamp.position.set(2.77, 2.68, -3.31);
  lamp.scale.set(0.15, 0.21, 0.15);
  lamp.userData.zone = "dock";
  root.add(lamp);
  pickables.push(lamp);
  const holdTicket = panel(
    paint(400, 150, (c, w, h) => {
      c.fillStyle = "#f1b341";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#392f24";
      for (let i = 0; i < 12; i++) {
        const x = i * 40;
        c.beginPath();
        c.moveTo(x, h);
        c.lineTo(x + 15, h);
        c.lineTo(x + 29, h - 16);
        c.lineTo(x + 14, h - 16);
        c.fill();
      }
      label(c, "待退库", 32, 103, 90, "#392f24", 900);
    }),
    holdX + 0.78,
    0.23,
    palletZ + 0.89,
    0.83,
    0.31,
    "dock",
  );
  holdTicket.rotation.x = -0.18;
  holdTicket.visible = false;
  const statuses = ["原单待拣", "原米备货", "改单复核", "旧货核清", "新米备齐"];
  function updateSignals(s) {
    const held = s.heldOld > 0;
    returnArrow.visible = held;
    pickArrow.visible = !held && (s.stage === 2 || s.stage === 3) && s.needNew > 0;
    inboundArrow.visible = pickArrow.visible && s.newStock===0;
    pickArrow.visible = pickArrow.visible && !inboundArrow.visible;
    const route = held
      ? "。本节点待退库，从复核托盘到退回货位"
      : (pickArrow.visible || inboundArrow.visible) ? "。本节点待补拣，从待拣货位到待发托盘" : "";
    canvas.setAttribute("aria-label", "永润智配周转仓三维场景，可拖动旋转或选择货位" + route);
    holdTicket.visible = held;
    for (const [key, border] of Object.entries(borders)) {
      const alert =
        s.conflict && (key === "old" || key === (held ? "hold" : "dock"));
      const selected =
        key === s.selected || (held && key === "hold" && s.selected === "dock");
      border.visible = (alert || selected) && !(key === "new" && s.hideNew);
      border.material.color.set(alert ? "#ffac21" : "#ffd33b");
      border.material.opacity = alert ? 1 : 0.82;
    }
    lamp.material.color.set(s.conflict ? "#ffc13f" : "#80aa91");
    lamp.material.emissive.set(s.conflict ? "#ff9b10" : "#215a49");
    const c = slipMap.image.getContext("2d");
    c.fillStyle = "#102538";
    c.fillRect(0, 0, 656, 162);
    c.fillStyle = s.conflict ? "#f4bd56" : "#ffb91f";
    c.fillRect(10, 11, 11, 140);
    label(
      c,
      s.status,
      45,
      86,
      72,
      s.conflict ? "#ffe0a0" : "#f1f5f7",
      800,
      588,
    );
    let note;
    if (s.imported) {
      if (held)
        note =
          "待退 " +
          formatQty(s.heldOld, s.oldUnit) +
          "  /  留在待发 " +
          s.dispatchLabel;
      else if (s.hideNew) note = "待发 " + s.dockLabel;
      else
        note =
          "待发 " +
          s.dockLabel +
          "  /  待拣 " +
          formatQty(calculated(s.newStock+s.oldStock,s.newStock,s.oldStock), s.newUnit);
    } else
      note =
        s.stage === 3
          ? "已退 " + s.returned + " 袋  /  待拣 " + s.needNew + " 袋"
          : s.stage === 2
            ? "待退 " + s.stagedOld + " 袋  /  待拣 " + s.needNew + " 袋"
            : "待发区   /   " + (s.stagedOld + s.stagedNew) + " 袋";
    label(c, note, 48, 138, 34, "#c6d5bd", 700, 586);
    slipMap.needsUpdate = true;
  }

  // The two shelf levels hold 96 individual sacks. A dispatch pallet takes
  // nine sacks per layer and ten layers, covering the order form's full range.
  const bag = geo(sackGeometry());
  const pack = geo(new THREE.BoxGeometry(1.04, 0.284, 0.7));
  const pools = {};
  for (const kind of ["old", "new"]) {
    const mesh = new THREE.InstancedMesh(
      bag,
      mat(
        new THREE.MeshStandardMaterial({
          map: texture(sackPrint(kind)),
          roughness: 0.96,
        }),
      ),
      kind === "old" ? 276 : 186, // 96 rack slots + 90 per occupied pallet
    );
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.userData.zones = [];
    root.add(mesh);
    pickables.push(mesh);
    instances.push(mesh);
    pools[kind] = { mesh, items: [] };
  }
  function replaceMap(material, next) {
    const previous = material.map;
    material.map = texture(next);
    maps.delete(previous);
    previous.dispose();
  }
  function updateProduct(s, previous) {
    const modeChanged = s.imported !== (previous?.imported ?? false);
    if (modeChanged) replaceMap(depot.material, depotPrint(s.imported));
    if (!s.imported && !modeChanged) return;
    for (const kind of ["old", "new"]) {
      const name = s[kind + "Name"],
        unit = s[kind + "Unit"];
      const renamed = modeChanged || name !== previous?.[kind + "Name"];
      const mesh = pools[kind].mesh;
      const changedPrint = kind === "new" && s.single !== previous?.single;
      if (renamed || changedPrint || unit !== previous?.[kind + "Unit"]) {
        const bagged = unit === "袋";
        const printKind = s.single ? "old" : kind;
        mesh.geometry = bagged ? bag : pack;
        replaceMap(
          mesh.material,
          bagged
            ? sackPrint(printKind, s.imported ? name : "")
            : packPrint(printKind, name, unit),
        );
      }
      const detail = kind === "old" ? "调入待拣" : s.rackLabel || "本单待拣";
      if (renamed || (kind === "new" && s.rackLabel !== previous?.rackLabel)) {
        replaceMap(
          signs[kind].material,
          shelfPrint(kind, name, s.imported ? detail : ""),
        );
      }
    }
    signs.new.visible = !s.hideNew;
  }

  function slot(area, i, x, y, z) {
    const phase = i * 2.39996;
    return {
      id: area + i,
      zone: area === "rack" ? null : "dock",
      x: x + Math.sin(phase) * 0.018,
      y,
      z: z + Math.cos(phase) * 0.012,
      yaw: Math.sin(phase * 1.6) * 0.045,
    };
  }
  function inventory(kind, s) {
    const list = [];
    const stock = Math.min(96, kind === "old" ? s.oldStock : s.newStock);
    for (let i = 0; i < stock; i++) {
      const level = Math.floor(i / 12) % 2,
        tier = Math.floor(i / 24);
      const col = i % 4,
        row = Math.floor(i / 4) % 3;
      const pose = slot(
        "rack",
        i,
        RACK_X[kind] + (col - 1.5) * 0.793 + ((tier % 2) - 0.5) * 0.045,
        0.51 + level * 1.14 + tier * 0.198,
        -1.96 + (row - 1) * 0.528,
      );
      pose.zone = kind;
      list.push(pose);
    }
    function palletSlots(review, start, amount) {
      for (let i = start; i < start + amount; i++) {
        const tier = Math.floor(i / 9),
          row = Math.floor(i / 3) % 3;
        list.push(
          slot(
            review ? "hold" : "dispatch",
            i,
            (review ? holdX : dockX) +
              ((i % 3) - 1) * 0.777 +
              ((tier % 2) - 0.5) * 0.047,
            0.383 + tier * 0.196,
            palletZ + (row - 1) * 0.524,
          ),
        );
      }
    }
    if (kind === "old") {
      palletSlots(true, 0, Math.min(90, Math.ceil(s.heldOld)));
      palletSlots(false, 0, s.oldDockSlots);
    } else palletSlots(false, s.oldDockSlots, s.newDockSlots);
    return list;
  }
  let motion = null,
    state = null;
  function updateBags(s, now, animate) {
    // Keep unchanged slots still. The sacks freed by one location take the
    // slots newly occupied in another, including when scrubbing backwards.
    if (motion) sampleBags(now);
    for (const kind of ["old", "new"]) {
      const pool = pools[kind],
        next = inventory(kind, s);
      const previous = new Map(
        pool.items.map((item) => [item.to.id, item.current]),
      );
      const reserved = new Set(next.map((pose) => pose.id));
      const outgoing = pool.items
        .filter((item) => !reserved.has(item.to.id))
        .map((item) => item.current);
      pool.items = next.map((to, i) => {
        const from = previous.get(to.id) || outgoing.shift() || to;
        return { from, to, current: to, delay: (i % 7) * 0.027 };
      });
      pool.mesh.count = next.length;
      pool.mesh.userData.zones = next.map((pose) => pose.zone);
    }
    motion = {
      start: now,
      duration: animate && !reduceMotion.matches ? 820 : 0,
    };
    sampleBags(now);
  }
  function sampleBags(now) {
    if (!motion) return;
    const progress = motion.duration
      ? clamp((now - motion.start) / motion.duration, 0, 1)
      : 1;
    for (const { mesh, items } of Object.values(pools)) {
      items.forEach((item, i) => {
        const { from, to, delay } = item;
        let pose = to;
        if (progress < 1 && from.id !== to.id) {
          const t = clamp((progress - delay) / (1 - delay), 0, 1),
            k = t * t * (3 - 2 * t);
          const lift = Math.min(
            0.95,
            Math.hypot(to.x - from.x, to.z - from.z) * 0.22,
          );
          pose = {
            id: null,
            x: THREE.MathUtils.lerp(from.x, to.x, k),
            y: THREE.MathUtils.lerp(from.y, to.y, k) + 4 * k * (1 - k) * lift,
            z: THREE.MathUtils.lerp(from.z, to.z, k),
            yaw: THREE.MathUtils.lerp(from.yaw, to.yaw, k),
          };
        }
        item.current = pose;
        transform.position.set(pose.x, pose.y, pose.z);
        transform.rotation.set(0, pose.yaw, 0);
        transform.scale.set(0.73, 0.685, 0.73);
        transform.updateMatrix();
        mesh.setMatrixAt(i, transform.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere(); // Raycasting also uses this after a transfer.
    }
    if (progress === 1) {
      motion = null;
      renderer.shadowMap.needsUpdate = true;
    }
  }

  const pins = {};
  for (const [key, name] of Object.entries({ ...ZONES, hold: "复核暂存" })) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "zone-pin";
    const zone = key === "hold" ? "dock" : key;
    button.dataset.zone = key;
    button.style.position = "absolute";
    if (key === "hold") button.style.display = "none";
    const caption = document.createTextNode(name + " ");
    const quantity = document.createElement("b");
    button.append(caption, quantity);
    button.addEventListener("click", () => onSelect?.(zone));
    if (key !== "hold") host.append(button);
    pins[key] = {
      button,
      caption,
      quantity,
      zone,
      anchor: new THREE.Vector3(),
      width: 0,
      height: 0,
    };
  }
  pins.hold.anchor.set(holdX, 0.05, 3.18);
  pins.old.anchor.set(RACK_X.old, 3.34, -1.03);
  pins.new.anchor.set(RACK_X.new, 3.34, -1.03);
  const viewDirs = {
    overview: new THREE.Vector3(3.8, 8.55, 17).normalize(),
    top: new THREE.Vector3(0, 1, 0.075).normalize(),
    dock: new THREE.Vector3(2.1, 7.3, 10).normalize(),
    new: new THREE.Vector3(2.1, 5.9, 15).normalize(),
    old: new THREE.Vector3(-2.3, 6.5, 15).normalize(),
  };
  const overviewBounds = [];
  for (const x of [-6.53, 6.53])
    for (const [y, z] of [
      [-0.55, 3.96],
      [-0.55, -3.92],
      [4.27, -3.85],
    ]) {
      overviewBounds.push(new THREE.Vector3(x, y, z));
    }
  overviewBounds.push(new THREE.Vector3(-6.48, 3.39, -0.94));
  const dockBounds = [];
  for (const x of [-2.19, 4.68])
    for (const [y, z] of [
      [0, 3.53],
      [0, -0.62],
      [2.35, 0.8],
      [1.8, -1.2],
    ]) {
      dockBounds.push(new THREE.Vector3(x, y, z));
    }
  let mode = "overview",
    width = 0,
    height = 0,
    half = 5,
    flight = null,
    frame = 0,
    disposed = false;
  function framing(view) {
    const dir = viewDirs[view],
      right = new THREE.Vector3().crossVectors(UP, dir).normalize();
    const vertical = new THREE.Vector3().crossVectors(dir, right);
    const shelf = view === "new" || view === "old";
    const points = shelf
      ? [-3.35,3.35].flatMap(dx => [[-0.3,1.3],[4.46,-2.8],[4.05,-0.7]]
          .map(([y,z])=>new THREE.Vector3(RACK_X[view]+dx,y,z)))
      : view === "dock" ? dockBounds : overviewBounds;
    const xs = points.map((p) => p.dot(right)),
      ys = points.map((p) => p.dot(vertical));
    const xmin = Math.min(...xs),
      xmax = Math.max(...xs),
      ymin = Math.min(...ys),
      ymax = Math.max(...ys);
    const target = right
      .clone()
      .multiplyScalar((xmin + xmax) / 2)
      .addScaledVector(vertical, (ymin + ymax) / 2);
    const half =
      Math.max(((xmax - xmin) * height) / width, ymax - ymin) * 0.535;
    return { target, position: target.clone().addScaledVector(dir, 22), half };
  }
  function projection() {
    const aspect = width / height;
    Object.assign(camera, {
      left: -half * aspect,
      right: half * aspect,
      top: half,
      bottom: -half,
    });
    camera.updateProjectionMatrix();
  }
  function measurePins() {
    for (const pin of Object.values(pins)) {
      pin.width = pin.button.offsetWidth;
      pin.height = pin.button.offsetHeight;
    }
  }
  const projected = new THREE.Vector3();
  function placePins() {
    const used = [];
    for (const pin of Object.values(pins)) {
      if (pin.button.style.display === "none") continue;
      projected.copy(pin.anchor).project(camera);
      const visible =
        Math.abs(projected.x) < 1.01 && Math.abs(projected.y) < 1.01;
      pin.button.style.visibility = visible ? "visible" : "hidden";
      if (!visible) continue;
      const x = clamp(
        ((projected.x + 1) * width) / 2 - pin.width / 2,
        4,
        Math.max(4, width - pin.width - 4),
      );
      let y = clamp(
        ((1 - projected.y) * height) / 2,
        3,
        Math.max(3, height - pin.height - 3),
      );
      for (const other of used) {
        if (
          x < other.right + 3 &&
          x + pin.width > other.left - 3 &&
          y < other.bottom + 2 &&
          y + pin.height > other.top - 2
        ) {
          y =
            other.bottom + pin.height + 4 < height
              ? other.bottom + 3
              : other.top - pin.height - 3;
        }
      }
      y=clamp(y,3,Math.max(3,height-pin.height-3));
      pin.button.style.left = Math.round(x) + "px";
      pin.button.style.top = Math.round(y) + "px";
      used.push({
        left: x,
        top: y,
        right: x + pin.width,
        bottom: y + pin.height,
      });
    }
  }
  function invalidate() {
    if (!disposed && !frame) frame = requestAnimationFrame(render);
  }
  function render(now) {
    frame = 0;
    if (!width || !height) return;
    if (flight) {
      const t = clamp((now - flight.start) / 520, 0, 1),
        k = t * t * (3 - 2 * t);
      controls.target.lerpVectors(flight.target, flight.end.target, k);
      camera.position.lerpVectors(flight.position, flight.end.position, k);
      camera.zoom = THREE.MathUtils.lerp(flight.zoom, 1, k);
      half = THREE.MathUtils.lerp(flight.half, flight.end.half, k);
      projection();
      controls.update();
      if (t === 1) flight = null;
    }
    if (motion) sampleBags(now);
    renderer.render(scene, camera);
    placePins();
    if (flight || motion) invalidate();
  }
  function setView(view) {
    if (disposed || !(view in viewDirs)) return;
    mode = view;
    if (!width || !height) return;
    const end = framing(view);
    if (reduceMotion.matches) {
      flight = null;
      controls.target.copy(end.target);
      camera.position.copy(end.position);
      half = end.half;
      camera.zoom = 1;
      projection();
      controls.update();
    } else {
      flight = {
        start: performance.now(),
        position: camera.position.clone(),
        target: controls.target.clone(),
        zoom: camera.zoom,
        half,
        end,
      };
    }
    invalidate();
  }
  function resize() {
    const w = host.clientWidth,
      h = host.clientHeight;
    if (disposed || (w === width && h === height)) return;
    const initial = !width || !height;
    width = w;
    height = h;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const end = framing(mode);
    if (initial || flight) {
      flight = null;
      controls.target.copy(end.target);
      camera.position.copy(end.position);
      camera.zoom = 1;
    }
    half = end.half;
    projection();
    controls.update();
    measurePins();
    invalidate();
  }
  // For dispatch, the two racks split unpicked stock by source. Only the
  // placement of representative packages is capped; text uses the source units.
  function sceneState(snapshot) {
    const p = snapshot.product?.imported ? snapshot.product : null;
    const stage = clamp(Math.floor(quantity(snapshot.stage)), 0, 4);
    const oldName = p ? String(p.oldName || "原单商品") : "A 大米";
    const oldUnit = p ? String(p.oldUnit ?? "") : "袋";
    const s = {
      stage,
      selected: snapshot.selected,
      conflict: Boolean(snapshot.conflict),
      imported: Boolean(p),
      single: Boolean(p?.single),
      oldName,
      oldUnit,
      newName: p
        ? String(p.newName || (p.single ? oldName : "新版商品"))
        : "普通大米",
      newUnit: p ? String(p.newUnit ?? (p.single ? oldUnit : "")) : "袋",
      hideNew: Boolean(p?.hideNew),
      preview: Boolean(p?.preview),
      unknown: Boolean(p?.unknown),
      rackLabel: p?.rackLabel || "",
      status: p
        ? p.status ||
          ["原单待拣", "原单备货", "改单复核", "差异核清", "备货完成"][stage]
        : statuses[stage],
      oldStock: quantity(snapshot.oldStock ?? (p ? snapshot.returned : 0)),
      newStock: p?.hideNew
        ? 0
        : quantity(snapshot.newStock ?? (p ? snapshot.needNew : 0)),
      stagedOld: quantity(snapshot.stagedOld),
      stagedNew: quantity(snapshot.stagedNew),
      needNew: quantity(snapshot.needNew),
      returned: quantity(snapshot.returned),
    };
    s.heldOld =
      stage === 2 && (!p || s.conflict)
        ? Math.min(
            s.stagedOld,
            p ? quantity(snapshot.heldOld ?? s.stagedOld) : s.stagedOld,
          )
        : 0;
    const dispatchOld = calculated(
      s.stagedOld - s.heldOld,
      s.stagedOld,
      s.heldOld,
    );
    s.dispatchLabel = dispatchLabel(
      dispatchOld,
      oldUnit,
      s.stagedNew,
      s.newUnit,
    );
    s.dockLabel = p
      ? p.dockLabel || s.dispatchLabel
      : formatQty(s.stagedOld + s.stagedNew, oldUnit);

    // Both kinds share the dispatch pallet. Reserve at least one physical
    // marker for either nonempty group, even with very different quantities.
    s.oldDockSlots = Math.min(90, Math.ceil(dispatchOld));
    s.newDockSlots = Math.min(90, Math.ceil(s.stagedNew));
    if (s.oldDockSlots + s.newDockSlots > 90) {
      s.oldDockSlots = clamp(
        Math.round(90 / (1 + s.stagedNew / dispatchOld)),
        1,
        89,
      );
      s.newDockSlots = 90 - s.oldDockSlots;
    }

    return s;
  }
  function updatePins(s) {
    const names = s.imported
      ? { old: s.preview ? "预计缺口" : "调入待拣", new: s.preview ? "现货可配" : "现货待拣", dock: ZONES.dock, hold: "复核待退" }
      : ZONES;
    const values = {
      old: s.unknown ? "待核" : s.preview ? formatQty(s.needNew, s.oldUnit) : formatQty(s.oldStock, s.oldUnit),
      new: s.unknown ? "待盘点" : formatQty(s.newStock, s.newUnit),
      dock: s.dockLabel,
      hold: formatQty(s.heldOld, s.oldUnit),
    };
    pins.dock.anchor.set(!s.imported && s.heldOld ? holdX : dockX, 0.05, 3.18);
    for (const [key, pin] of Object.entries(pins)) {
      if (key === "hold") {
        if (s.imported && s.heldOld) {
          if (!pin.button.parentNode) host.append(pin.button);
        } else {
          pin.button.remove();
          pin.button.style.display = "none";
          continue;
        }
      }
      const hidden = key === "new" && s.hideNew;
      pin.button.style.display = hidden ? "none" : "";
      const name = names[key],
        value = values[key];
      pin.caption.data = name + " ";
      pin.quantity.textContent = value;
      pin.button.classList.toggle(
        "held",
        key === "hold" || (key === "dock" && s.conflict),
      );
      pin.button.setAttribute("aria-pressed", String(s.selected === pin.zone));
      const description = [name, value];
      if (s.imported) {
        const productName = key === "hold" ? s.oldName : s[key + "Name"];
        if (productName) description.push(productName);
        if (key === "dock" && s.heldOld) {
          description.push(
            "复核待退 " + formatQty(s.heldOld, s.oldUnit),
            "留在待发 " + s.dispatchLabel,
          );
        }
        description.push(s.status);
        pin.button.title = description.join("，");
      } else {
        if (key === "dock" && s.conflict) description.push("原米待退库");
        pin.button.removeAttribute("title");
      }
      pin.button.setAttribute("aria-label", description.join("，"));
    }
    measurePins();
  }
  function setState(snapshot) {
    if (disposed) return;
    const s = sceneState(snapshot);
    if (state && Object.keys(s).every((key) => s[key] === state[key])) return;
    updateProduct(s, state);
    const productChanged =
      !state ||
      state.imported !== s.imported ||
      state.oldName !== s.oldName ||
      state.newName !== s.newName ||
      state.oldUnit !== s.oldUnit ||
      state.newUnit !== s.newUnit;
    if (
      productChanged ||
      ["oldStock", "newStock", "heldOld", "oldDockSlots", "newDockSlots"].some(
        (key) => state[key] !== s[key],
      )
    ) {
      updateBags(s, performance.now(), !productChanged);
    }
    updateSignals(s);
    state = s;
    updatePins(s);
    invalidate();
  }
  const ray = new THREE.Raycaster(),
    cursor = new THREE.Vector2();
  let down = null;
  function pointerDown(event) {
    if (!event.isPrimary || event.button !== 0) {
      down = null;
      return;
    }
    down = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function pointerMove(event) {
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5)
      down = null;
  }
  function pointerUp(event) {
    if (!down || event.pointerId !== down.id) return;
    pointerMove(event);
    if (!down) return;
    down = null;
    const rect = canvas.getBoundingClientRect();
    cursor.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((event.clientY - rect.top) / rect.height) * 2,
    );
    ray.setFromCamera(cursor, camera);
    const hit = ray
      .intersectObjects(pickables, false)
      .find(({ object }) => object.visible);
    if (!hit) return;
    let zone =
      hit.object.userData.zones?.[hit.instanceId] ?? hit.object.userData.zone;
    if (
      !zone &&
      Math.abs(hit.point.y) < 0.04 &&
      hit.point.z > 0.38 &&
      hit.point.z < 3.2 &&
      hit.point.x > -2.05 &&
      hit.point.x < 4.35
    )
      zone = "dock";
    if (zone && !(zone === "new" && state?.hideNew)) onSelect?.(zone);
  }
  function cancelPointer() {
    down = null;
  }
  function cancelFlight() {
    flight = null;
  }
  controls.addEventListener("start", cancelFlight);
  controls.addEventListener("change", invalidate);
  canvas.addEventListener("pointerdown", pointerDown);
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", cancelPointer);
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  renderer.shadowMap.needsUpdate = true;
  return {
    setState,
    setView,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener("pointerdown", pointerDown);
      canvas.removeEventListener("pointermove", pointerMove);
      canvas.removeEventListener("pointerup", pointerUp);
      canvas.removeEventListener("pointercancel", cancelPointer);
      controls.removeEventListener("start", cancelFlight);
      controls.removeEventListener("change", invalidate);
      controls.dispose();
      for (const pin of Object.values(pins)) pin.button.remove();
      for (const mesh of instances) mesh.dispose();
      for (const pool of [maps, materials, geometry])
        for (const item of pool) item.dispose();
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      if (positionHost) host.style.position = oldPosition;
    },
  };
}
