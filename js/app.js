var MW = (window.MW = window.MW || {});

const MATERIALS = Object.keys(MW.MATERIALS || {}).map((id) => {
  const mat = MW.MATERIALS[id];
  const colorIds = Object.keys(mat.colors || {});
  return {
    id,
    name: mat.name,
    colors: colorIds,
    defaultColor: colorIds[0],
  };
});

const COLORS = (typeof MW.colorEntries === "function" ? MW.colorEntries() : []).map((c) => ({
  id: c.id,
  material: c.material,
  name: c.name,
  hex: c.hex,
}));

const COLOR_IDS = new Set(COLORS.map((c) => c.id));
const MATERIAL_IDS = new Set(MATERIALS.map((m) => m.id));
const LEGACY_COLOR = { terra: "chalk" };
const DEFAULT_TYPE = "main";
const DEFAULT_TEXTURE = "none";
const STORAGE_KEY = "mycelium-wall-v2";
const DEMO_FLAG = "mycelium-wall-align-demo-v3";
const PANEL_FLAG = "mycelium-wall-panel-collapsed";

function seedPanels(sceneId, shape, keys) {
  const scene = state.scenes[sceneId];
  if (!scene) return;
  scene.shape = shape === "circle" ? "circle" : "square";
  scene.tiles = {};
  const color = state.brush.color || "bone";
  keys.forEach((key, i) => {
    if (MW.world && MW.world.fgBlocksCell && MW.world.fgBlocksCell(key, sceneId)) return;
    scene.tiles[key] = {
      id: "demo" + sceneId + i,
      type: "main",
      color,
      texture: "none",
      pattern: "plain",
      active: true,
    };
  });
}

function purgeFgBlockedTiles() {
  if (!(MW.world && MW.world.fgBlocksCell)) return false;
  const scene = current();
  let changed = false;
  Object.keys(scene.tiles || {}).forEach((key) => {
    if (MW.world.fgBlocksCell(key, state.scene)) {
      delete scene.tiles[key];
      changed = true;
    }
  });
  if (changed) {
    state.selectedKeys = (state.selectedKeys || []).filter((key) => scene.tiles[key]);
  }
  return changed;
}

/** Vertically aligned columns (integer col indices). */
function seedVertical(sceneId, shape) {
  seedPanels(sceneId, shape, ["1,0", "2,0", "1,1", "2,1"]);
}

/** Brick stagger: half-cols sit on the seam between neighbors. */
function seedBrick(sceneId, shape) {
  seedPanels(sceneId, shape, ["1.5,0", "1,1", "2,1", "1.5,2"]);
}

function migrateSparseDiamond(tiles) {
  const keys = Object.keys(tiles).sort().join("|");
  if (keys !== "0,1|1,0|1,2|2,1") return false;
  const remap = {
    "1,0": "1.5,0",
    "0,1": "1,1",
    "2,1": "2,1",
    "1,2": "1.5,2",
  };
  const next = {};
  Object.keys(remap).forEach((from) => {
    if (tiles[from]) next[remap[from]] = tiles[from];
  });
  Object.keys(tiles).forEach((k) => delete tiles[k]);
  Object.assign(tiles, next);
  return true;
}

function seedDemoLayouts() {
  let migrated = false;
  Object.keys(state.scenes).forEach((id) => {
    if (migrateSparseDiamond(state.scenes[id].tiles || {})) migrated = true;
  });
  if (migrated) {
    try {
      localStorage.setItem(DEMO_FLAG, "1");
    } catch (err) {
      /* ignore */
    }
    return;
  }
  try {
    if (localStorage.getItem(DEMO_FLAG)) return;
  } catch (err) {
    /* continue */
  }
  const deskEmpty = !Object.keys(state.scenes.desk.tiles || {}).length;
  const loungeEmpty = !Object.keys(state.scenes.lounge.tiles || {}).length;
  if (!deskEmpty && !loungeEmpty) return;
  if (deskEmpty) seedVertical("desk", "circle");
  if (loungeEmpty) seedBrick("lounge", "square");
  state.scene = "desk";
  try {
    localStorage.setItem(DEMO_FLAG, "1");
  } catch (err) {
    /* ignore */
  }
}

const room = document.getElementById("room");
const view = document.getElementById("view");
const viewport = document.getElementById("viewport");
const wallMount = document.getElementById("wallMount");
const wallGrid = document.getElementById("wallGrid");
const emptyHint = document.getElementById("emptyHint");
const guideV = document.getElementById("guideV");
const guideH = document.getElementById("guideH");
const ghost = document.getElementById("ghost");
const snap = document.getElementById("snap");
const dragTag = document.getElementById("dragTag");
const sidePanel = document.getElementById("sidePanel");
const panelToggle = document.getElementById("panelToggle");
const panelClose = document.getElementById("panelClose");

let uidN = 1;
let session = null;

function uid() {
  uidN += 1;
  return "t" + uidN + Math.random().toString(36).slice(2, 6);
}

function blankScenes() {
  const scenes = {};
  Object.keys(MW.SCENES).forEach((id) => {
    scenes[id] = { shape: "square", tiles: {} };
  });
  return scenes;
}

const state = {
  scene: "desk",
  day: true,
  stripLight: false,
  stripIntensity: 1,
  brush: {
    type: DEFAULT_TYPE,
    color: "bone",
    texture: DEFAULT_TEXTURE,
    pattern: "plain",
    active: true,
  },
  selected: null,
  selectedKeys: [],
  spawn: null,
  scenes: blankScenes(),
  undo: [],
  redo: [],
};

function current() {
  return state.scenes[state.scene];
}

function colorOf(id) {
  const mapped = LEGACY_COLOR[id] || id;
  return COLORS.find((c) => c.id === mapped) || COLORS[0];
}

function materialOf(id) {
  return MATERIALS.find((m) => m.id === id) || MATERIALS[0];
}

function materialIdForColor(colorId) {
  const color = colorOf(colorId);
  return color.material || MATERIALS[0].id;
}

function colorsForMaterial(matId) {
  return COLORS.filter((c) => c.material === matId);
}

function selectedTile() {
  if (!state.selected) return null;
  return current().tiles[state.selected] || null;
}

function selectedKeySet() {
  return new Set(state.selectedKeys || []);
}

function setSelection(keys) {
  const tiles = current().tiles;
  const next = [];
  (keys || []).forEach((key) => {
    if (tiles[key] && next.indexOf(key) < 0) next.push(key);
  });
  state.selectedKeys = next;
  state.selected = next.length ? next[next.length - 1] : null;
}

function clearSelection() {
  state.selectedKeys = [];
  state.selected = null;
}

function isSelected(key) {
  return selectedKeySet().has(key);
}

function visualOpts(tile, shape, res) {
  return {
    res,
    shape,
    type: DEFAULT_TYPE,
    hex: colorOf(tile.color).hex,
    colorId: tile.color,
    texture: DEFAULT_TEXTURE,
    pattern: "plain",
    active: true,
    seed: tile.id || "preview",
  };
}

function loadBrushFromTile(tile) {
  const prevMat = materialIdForColor(state.brush.color);
  state.brush.type = DEFAULT_TYPE;
  state.brush.color = tile.color;
  state.brush.texture = DEFAULT_TEXTURE;
  state.brush.pattern = "plain";
  state.brush.active = true;
  if (materialIdForColor(state.brush.color) !== prevMat) rebuildColorSwatches();
}

function pushHistory() {
  state.undo.push(JSON.stringify(state.scenes));
  if (state.undo.length > 60) state.undo.shift();
  state.redo.length = 0;
}

function undo() {
  if (!state.undo.length || session || state.spawn) return;
  state.redo.push(JSON.stringify(state.scenes));
  state.scenes = JSON.parse(state.undo.pop());
  setSelection((state.selectedKeys || []).filter((key) => current().tiles[key]));
  commit();
}

function redo() {
  if (!state.redo.length || session || state.spawn) return;
  state.undo.push(JSON.stringify(state.scenes));
  state.scenes = JSON.parse(state.redo.pop());
  setSelection((state.selectedKeys || []).filter((key) => current().tiles[key]));
  commit();
}

function setBrush(partial) {
  const changed = Object.keys(partial).some((key) => state.brush[key] !== partial[key]);
  if (!changed) return;
  const keys = (state.selectedKeys || []).filter((key) => current().tiles[key]);
  if (keys.length) pushHistory();
  Object.assign(state.brush, partial);
  keys.forEach((key) => Object.assign(current().tiles[key], partial));
  commit();
}

function setShape(shape) {
  if (current().shape === shape) return;
  pushHistory();
  current().shape = shape;
  commit();
}

function setScene(id) {
  if (!MW.SCENES[id] || state.scene === id) return;
  state.scene = id;
  clearSelection();
  cancelSpawn();
  if (MW.world) MW.world.resetOrbit();
  commit();
}

function setDay(day) {
  state.day = day;
  commit();
}

function setStripLight(on) {
  state.stripLight = !!on;
  commit();
}

function setStripIntensity(value) {
  const n = Math.max(0.15, Math.min(1, Number(value) || 1));
  if (Math.abs(n - state.stripIntensity) < 0.005) return;
  state.stripIntensity = n;
  commit();
}

function syncStripLightUi() {
  const on = state.stripLight;
  press("#stripLightSeg [data-strip]", "data-strip", on ? "on" : "off");
  const label = document.getElementById("stripLightLabel");
  if (label) label.textContent = on ? "On" : "Off";
  const row = document.getElementById("stripIntensityRow");
  if (row) row.hidden = !on;
  const slider = document.getElementById("stripIntensity");
  if (slider) slider.value = String(Math.round(state.stripIntensity * 100));
}

function removeSelected() {
  const keys = (state.selectedKeys || []).filter((key) => current().tiles[key]);
  if (!keys.length) return;
  pushHistory();
  keys.forEach((key) => delete current().tiles[key]);
  clearSelection();
  commit();
}

function selectAllPanels() {
  const keys = Object.keys(current().tiles);
  if (!keys.length) return;
  setSelection(keys);
  const tile = selectedTile();
  if (tile) loadBrushFromTile(tile);
  commit();
}

function clearWall() {
  if (!Object.keys(current().tiles).length) return;
  pushHistory();
  current().tiles = {};
  clearSelection();
  cancelSpawn();
  commit();
}

function cancelSpawn() {
  if (!state.spawn) return;
  state.spawn = null;
  document.body.classList.remove("is-spawning");
  ghost.style.display = "none";
  dragTag.style.display = "none";
  document.querySelectorAll(".cell.target").forEach((el) => el.classList.remove("target"));
}

function startSpawn(colorId) {
  if (session) return;
  cancelSpawn();
  const color = colorOf(colorId);
  state.brush.color = color.id;
  if (materialIdForColor(state.brush.color) !== color.material) rebuildColorSwatches();
  state.spawn = {
    color: color.id,
    shape: current().shape,
    tile: {
      id: uid(),
      type: DEFAULT_TYPE,
      color: color.id,
      texture: DEFAULT_TEXTURE,
      pattern: "plain",
      active: true,
    },
  };
  document.body.classList.add("is-spawning");
  MW.drawTile(ghost, visualOpts(state.spawn.tile, state.spawn.shape, 360));
  ghost.style.display = "block";
  dragTag.style.display = "block";
  dragTag.textContent = "Click to place";
  syncChrome();
}

function updateSpawnCursor(x, y) {
  if (!state.spawn) return;
  const size = 120;
  ghost.style.display = "block";
  ghost.style.width = size + "px";
  ghost.style.height = size + "px";
  ghost.style.left = x - size / 2 + "px";
  ghost.style.top = y - size / 2 + "px";
  dragTag.style.display = "block";
  // Prefer empty placeable slots — occupied neighbors were stealing the snap
  const cell = nearestCell(x, y, { placeableOnly: true });
  dragTag.textContent = cell ? "Place" : "Click a free slot";
  dragTag.style.left = x + "px";
  dragTag.style.top = y - 10 + "px";
  document.querySelectorAll(".cell.target").forEach((el) => el.classList.remove("target"));
  if (cell) cell.classList.add("target");
}

function finishSpawnAt(x, y) {
  if (!state.spawn) return;
  const cell = nearestCell(x, y, { placeableOnly: true });
  if (!cell || !canPlaceAt(cell.dataset.key, current().tiles, null)) return;
  pushHistory();
  const key = cell.dataset.key;
  const tile = {
    id: state.spawn.tile.id || uid(),
    type: DEFAULT_TYPE,
    color: state.spawn.color,
    texture: DEFAULT_TEXTURE,
    pattern: "plain",
    active: true,
  };
  current().tiles[key] = tile;
  setSelection([key]);
  loadBrushFromTile(tile);
  cancelSpawn();
  commit();
}

function save() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 2,
        scene: state.scene,
        day: state.day,
        stripLight: state.stripLight,
        stripIntensity: state.stripIntensity,
        brush: state.brush,
        scenes: state.scenes,
      })
    );
  } catch (err) {
    /* ignore */
  }
}

function parseKey(key) {
  const parts = String(key).split(",");
  return { c: Number(parts[0]), r: Number(parts[1]) };
}

function keyOf(c, r) {
  const nc = Math.round(Number(c) * 2) / 2;
  return nc + "," + Number(r);
}

function isHalfStep(n) {
  return Number.isFinite(n) && Math.abs(n * 2 - Math.round(n * 2)) < 1e-9;
}

function validKey(key, sceneId) {
  const scene = MW.SCENES[sceneId];
  const { c, r } = parseKey(key);
  if (!Number.isInteger(r) || r < 0 || r >= scene.rows) return false;
  // Integer cols = vertically aligned slots; *.5 = brick stagger on the seam.
  if (!isHalfStep(c) || c < 0 || c > scene.cols - 1) return false;
  return true;
}

function canPlaceAt(key, tiles, ignoreKey) {
  if (!validKey(key, state.scene)) return false;
  if (tiles[key] && key !== ignoreKey) return false;
  if (MW.world && MW.world.fgBlocksCell && MW.world.fgBlocksCell(key, state.scene)) return false;
  const { c, r } = parseKey(key);
  return !Object.keys(tiles).some((otherKey) => {
    if (otherKey === ignoreKey) return false;
    const other = parseKey(otherKey);
    if (other.r !== r) return false;
    // Same row: centers must be at least one full column apart (nearly-touching min gap).
    return Math.abs(c - other.c) < 1 - 1e-9;
  });
}

function sanitizeTile(tile) {
  if (!tile || typeof tile !== "object") return null;
  const rawColor = LEGACY_COLOR[tile.color] || tile.color;
  return {
    id: typeof tile.id === "string" ? tile.id : uid(),
    type: DEFAULT_TYPE,
    color: COLOR_IDS.has(rawColor) ? rawColor : "bone",
    texture: DEFAULT_TEXTURE,
    pattern: "plain",
    active: true,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data || data.v !== 2) return;
    if (MW.SCENES[data.scene]) state.scene = data.scene;
    if (typeof data.day === "boolean") state.day = data.day;
    // Strip always starts Off on each page load
    state.stripLight = false;
    if (typeof data.stripIntensity === "number") {
      state.stripIntensity = Math.max(0.15, Math.min(1, data.stripIntensity));
    }
    if (data.brush) {
      const brush = sanitizeTile({ ...data.brush, id: "brush", type: data.brush.type || DEFAULT_TYPE });
      if (brush) {
        state.brush.type = DEFAULT_TYPE;
        state.brush.color = brush.color;
        state.brush.texture = DEFAULT_TEXTURE;
        state.brush.pattern = "plain";
        state.brush.active = true;
      }
    }
    if (data.scenes) {
      Object.keys(MW.SCENES).forEach((id) => {
        const saved = data.scenes[id];
        if (!saved) return;
        state.scenes[id].shape = saved.shape === "circle" ? "circle" : "square";
        state.scenes[id].tiles = {};
        Object.entries(saved.tiles || {}).forEach(([key, tile]) => {
          if (!validKey(key, id)) return;
          const clean = sanitizeTile(tile);
          if (clean) state.scenes[id].tiles[key] = clean;
        });
      });
    }
  } catch (err) {
    /* keep defaults */
  }
}

function press(selector, attr, value) {
  document.querySelectorAll(selector).forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.getAttribute(attr) === value));
  });
}

function buildLibrary() {
  const materialGrid = document.getElementById("materialGrid");
  MATERIALS.forEach((mat) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "material-swatch";
    btn.dataset.material = mat.id;
    btn.innerHTML = `<canvas width="160" height="160" draggable="false"></canvas><em>${mat.name}</em>`;
    materialGrid.appendChild(btn);
  });

  rebuildColorSwatches();
}

function makePanelTile() {
  return {
    id: uid(),
    type: DEFAULT_TYPE,
    color: state.brush.color,
    texture: DEFAULT_TEXTURE,
    pattern: "plain",
    active: true,
  };
}

function placePanelAt(key) {
  if (!key || !canPlaceAt(key, current().tiles, null)) return;
  pushHistory();
  const tile = makePanelTile();
  current().tiles[key] = tile;
  setSelection([key]);
  loadBrushFromTile(tile);
  commit();
}

function rebuildColorSwatches() {
  const colorGrid = document.getElementById("colorGrid");
  const matId = materialIdForColor(state.brush.color);
  const colors = colorsForMaterial(matId);
  colorGrid.innerHTML = "";
  colors.forEach((color) => {
    const wrap = document.createElement("div");
    wrap.className = "color-swatch-wrap";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "color-swatch";
    btn.dataset.color = color.id;
    btn.innerHTML = `<canvas width="160" height="160" draggable="false"></canvas><em>${color.name}</em>`;
    const add = document.createElement("button");
    add.type = "button";
    add.className = "color-add";
    add.dataset.addColor = color.id;
    add.title = "Place " + color.name;
    add.setAttribute("aria-label", "Place " + color.name);
    add.textContent = "+";
    wrap.appendChild(btn);
    wrap.appendChild(add);
    colorGrid.appendChild(wrap);
  });
  colorGrid.className = "swatch-grid cols-" + Math.min(4, Math.max(1, colors.length));
  const colorSection = document.getElementById("colorSection");
  colorSection.hidden = colors.length < 2;
}

function refreshPreviews() {
  document.querySelectorAll(".material-swatch").forEach((btn) => {
    const mat = materialOf(btn.dataset.material);
    const previewColor =
      materialIdForColor(state.brush.color) === mat.id ? state.brush.color : mat.defaultColor;
    MW.drawTile(
      btn.querySelector("canvas"),
      visualOpts(
        { id: "material", type: DEFAULT_TYPE, color: previewColor, texture: DEFAULT_TEXTURE, pattern: "plain", active: true },
        "square",
        160
      )
    );
  });
  document.querySelectorAll(".color-swatch").forEach((btn) => {
    MW.drawTile(
      btn.querySelector("canvas"),
      visualOpts(
        { id: "swatch", type: DEFAULT_TYPE, color: btn.dataset.color, texture: DEFAULT_TEXTURE, pattern: "plain", active: true },
        "square",
        160
      )
    );
  });
}

function syncChrome() {
  const shape = current().shape;
  press("#sceneSeg button", "data-scene", state.scene);
  press("#shapeSeg button", "data-shape", shape);
  press("#timeFloat button", "data-time", state.day ? "day" : "evening");
  syncStripLightUi();
  const matId = materialIdForColor(state.brush.color);
  press(".material-swatch", "data-material", matId);
  press(".color-swatch", "data-color", state.brush.color);

  document.getElementById("materialName").textContent = materialOf(matId).name;
  document.getElementById("colorName").textContent = colorOf(state.brush.color).name;

  const tile = selectedTile();
  const selCount = (state.selectedKeys || []).length;
  document.getElementById("statusText").textContent = state.spawn
    ? "Click the wall to place a module"
    : selCount > 1
      ? "Editing " + selCount + " modules"
      : tile
        ? "Editing the selected module"
        : "Settings for the next module";

  document.getElementById("removeBtn").hidden = selCount === 0;
  document.getElementById("undoBtn").disabled = state.undo.length === 0;
  const selectAllBtn = document.getElementById("selectAllBtn");
  if (selectAllBtn) {
    selectAllBtn.disabled = Object.keys(current().tiles).length === 0;
  }
  document.body.classList.toggle("is-spawning", Boolean(state.spawn));
  document.body.classList.remove("show-marks");
}

function rowLayoutPct(scene, boundsW, boundsH) {
  const space = MW.PANEL_SPACE || { H_PACK: 0.97, V_CLEAR: 0.82, MODULE_SCALE: 0.5 };
  const scale = space.MODULE_SCALE == null ? 0.5 : space.MODULE_SCALE;
  const aspect = boundsW && boundsH ? boundsW / boundsH : scene.cols / scene.rows;
  const meshName = current().shape === "circle" ? "circle" : "square";
  const mesh = MW.PANEL_MESHES && MW.PANEL_MESHES[meshName];
  const meshH = mesh && mesh.size ? mesh.size[1] || 1 : 1;
  const hPitchPct = (scale / scene.cols) * 100;
  const cellWPct = hPitchPct * (space.H_PACK || 0.97);
  const xFirstPct = (100 - (scene.cols - 1) * hPitchPct) * 0.5;
  let vPitchPct = ((aspect / scene.cols) * space.H_PACK * scale * meshH * space.V_CLEAR) * 100;
  const maxStackPct = 92;
  if (scene.rows > 1 && vPitchPct * (scene.rows - 1) > maxStackPct) {
    vPitchPct = maxStackPct / (scene.rows - 1);
  }
  const stackPct = Math.max(0, (scene.rows - 1) * vPitchPct);
  const topCenterPct = 50 - stackPct / 2;
  // Hit targets must stay inside the row pitch — oversized cells stole clicks
  // from the free slot directly above an occupied module.
  const rowH = Math.min(vPitchPct * 0.92, cellWPct * meshH);
  return { vPitchPct, topCenterPct, rowH, hPitchPct, xFirstPct, cellWPct };
}

function ensureCells() {
  const scene = MW.SCENES[state.scene];
  const colSlots = (scene.cols - 1) * 2 + 1;
  const need = colSlots * scene.rows;
  const sig = scene.cols + "x" + scene.rows + ":half-pack";
  if (wallGrid.childElementCount === need && wallGrid.dataset.sig === sig) return;
  wallGrid.dataset.sig = sig;
  wallGrid.innerHTML = "";
  for (let r = 0; r < scene.rows; r += 1) {
    for (let i = 0; i < colSlots; i += 1) {
      const c = i / 2;
      const cell = document.createElement("div");
      cell.className = "cell";
      cell.dataset.key = keyOf(c, r);
      cell.innerHTML =
        '<div class="slot"></div><div class="face"><canvas draggable="false"></canvas><div class="flow"></div></div><div class="glow"></div><span class="mark"></span>';
      wallGrid.appendChild(cell);
    }
  }
  layoutWall();
}

function paintCell(cell, tile) {
  const occupied = Boolean(tile);
  const blocked =
    !occupied &&
    MW.world &&
    MW.world.fgBlocksCell &&
    MW.world.fgBlocksCell(cell.dataset.key, state.scene);
  cell.classList.toggle("occupied", occupied);
  cell.classList.toggle("fg-blocked", Boolean(blocked));
  cell.classList.toggle("selected", occupied && isSelected(cell.dataset.key));
  cell.classList.remove("mod-main", "mod-light", "mod-filter", "mod-plain", "is-on");
  const mark = cell.querySelector(".mark");
  if (!tile) {
    mark.textContent = "";
    return;
  }
  cell.classList.add("mod-" + DEFAULT_TYPE);
  mark.textContent = "Panel";
  if (!(MW.world && MW.world.ok)) {
    MW.drawTile(cell.querySelector("canvas"), visualOpts(tile, current().shape, 320));
  }
}

function worldTiles() {
  const hidden = session && session.moved ? session.originKey : null;
  return Object.entries(current().tiles)
    .filter(([key]) => key !== hidden)
    .map(([key, tile]) => ({
      key,
      id: tile.id,
      type: DEFAULT_TYPE,
      colorId: tile.color,
      hex: colorOf(tile.color).hex,
      texture: DEFAULT_TEXTURE,
      pattern: "plain",
      active: true,
    }));
}

function syncWallOverlay() {
  if (!(MW.world && MW.world.ok)) return;
  const rect = MW.world.wallRect();
  if (rect && rect.width > 2 && rect.height > 2) {
    wallMount.style.left = rect.left + "px";
    wallMount.style.top = rect.top + "px";
    wallMount.style.width = rect.width + "px";
    wallMount.style.height = rect.height + "px";
    layoutWall();
  }
}

function renderWall() {
  room.dataset.scene = state.scene;
  room.classList.toggle("is-evening", !state.day);
  const webgl = Boolean(MW.world && MW.world.ok);
  room.classList.toggle("is-webgl", webgl);
  if (webgl) {
    if (purgeFgBlockedTiles()) save();
    MW.world.resize();
    MW.world.sync({
      scene: state.scene,
      day: state.day,
      shape: current().shape,
      tiles: worldTiles(),
      selected: Object.fromEntries((state.selectedKeys || []).map((key) => [key, 1])),
      stripLight: state.stripLight,
      stripIntensity: state.stripIntensity,
    });
    syncWallOverlay();
  } else {
    wallMount.style.left = "18%";
    wallMount.style.top = "14%";
    wallMount.style.width = "64%";
    wallMount.style.height = "68%";
  }
  wallGrid.classList.toggle("shape-circle", current().shape === "circle");
  wallGrid.classList.toggle("shape-square", current().shape !== "circle");
  ensureCells();
  const tiles = current().tiles;
  Array.from(wallGrid.children).forEach((cell) => {
    paintCell(cell, tiles[cell.dataset.key]);
  });
  emptyHint.hidden = Object.keys(tiles).length > 0;
}

function fitRoom() {
  room.style.width = "100%";
  room.style.height = "100%";
  room.style.left = "0";
  room.style.top = "0";
}

function setPanelPage(page) {
  const next = page === "intro" ? "intro" : "controls";
  const panel = document.getElementById("sidePanel");
  const intro = document.getElementById("pageIntro");
  const controls = document.getElementById("pageControls");
  if (!panel || !intro || !controls) return;
  panel.dataset.page = next;
  intro.hidden = next !== "intro";
  controls.hidden = next !== "controls";
  document.querySelectorAll("#panelTabs [data-page]").forEach((btn) => {
    const on = btn.dataset.page === next;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-selected", on ? "true" : "false");
  });
  const scroll = panel.querySelector(".panel-scroll");
  if (scroll) scroll.scrollTop = 0;
}

function setPanelCollapsed(collapsed) {
  document.body.classList.toggle("panel-collapsed", collapsed);
  if (panelToggle) {
    panelToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    panelToggle.title = collapsed ? "Show panel" : "Collapse panel";
  }
  try {
    localStorage.setItem(PANEL_FLAG, collapsed ? "1" : "0");
  } catch (err) {
    /* ignore */
  }
}

function layoutWall() {
  const scene = MW.SCENES[state.scene];
  const boundsW = wallMount.clientWidth;
  const boundsH = wallMount.clientHeight;
  if (!boundsW || !boundsH) return;
  wallGrid.style.width = boundsW + "px";
  wallGrid.style.height = boundsH + "px";
  const { vPitchPct, topCenterPct, rowH, hPitchPct, xFirstPct, cellWPct } = rowLayoutPct(
    scene,
    boundsW,
    boundsH
  );
  Array.from(wallGrid.children).forEach((cell) => {
    const { c, r } = parseKey(cell.dataset.key);
    cell.style.width = cellWPct + "%";
    cell.style.left = xFirstPct + c * hPitchPct - cellWPct / 2 + "%";
    cell.style.top = topCenterPct + r * vPitchPct - rowH / 2 + "%";
    cell.style.height = rowH + "%";
  });
}

function commit() {
  syncChrome();
  refreshPreviews();
  fitRoom();
  renderWall();
  layoutWall();
  save();
}

function nearestCell(x, y, opts) {
  const placeableOnly = Boolean(opts && opts.placeableOnly);
  const ignoreKey = opts && opts.ignoreKey != null ? opts.ignoreKey : null;
  const tiles = current().tiles;
  let best = null;
  let bestD = Infinity;
  Array.from(wallGrid.children).forEach((cell) => {
    if (cell.classList.contains("fg-blocked")) return;
    if (placeableOnly && !canPlaceAt(cell.dataset.key, tiles, ignoreKey)) return;
    const rect = cell.getBoundingClientRect();
    // Wider pad when hunting free slots so clicks near a gap still snap
    const pad = placeableOnly ? 36 : 16;
    if (x < rect.left - pad || x > rect.right + pad || y < rect.top - pad || y > rect.bottom + pad) return;
    const dx = x - (rect.left + rect.width / 2);
    const dy = y - (rect.top + rect.height / 2);
    const dist = dx * dx + dy * dy;
    if (dist < bestD) {
      bestD = dist;
      best = cell;
    }
  });
  return best;
}

function clearDragChrome() {
  document.body.classList.remove("is-dragging");
  room.classList.remove("is-dragging");
  ghost.style.display = "none";
  snap.style.display = "none";
  dragTag.style.display = "none";
  guideV.classList.remove("show");
  guideH.classList.remove("show");
  document.querySelectorAll(".cell.lifting, .cell.target").forEach((el) => {
    el.classList.remove("lifting", "target");
  });
}

function tagText(cell) {
  if (!session) return "";
  if (!cell) return "Remove";
  const key = cell.dataset.key;
  if (key === session.originKey) return "";
  return current().tiles[key] ? "Swap" : "Place";
}

function updateDrag(x, y) {
  const cell = nearestCell(x, y);
  document.querySelectorAll(".cell.target").forEach((el) => el.classList.remove("target"));
  if (cell) {
    cell.classList.add("target");
    const slot = cell.querySelector(".slot");
    const rect = slot.getBoundingClientRect();
    snap.style.display = "block";
    snap.style.left = rect.left + "px";
    snap.style.top = rect.top + "px";
    snap.style.width = rect.width + "px";
    snap.style.height = rect.height + "px";
    ghost.style.display = "none";
    const mount = wallMount.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    guideV.style.left = cellRect.left + cellRect.width / 2 - mount.left + "px";
    guideH.style.top = cellRect.top + cellRect.height / 2 - mount.top + "px";
    guideV.classList.add("show");
    guideH.classList.add("show");
  } else {
    snap.style.display = "none";
    guideV.classList.remove("show");
    guideH.classList.remove("show");
    const size = 128;
    ghost.style.display = "block";
    ghost.style.width = size + "px";
    ghost.style.height = size + "px";
    ghost.style.left = x - size / 2 + "px";
    ghost.style.top = y - size / 2 - 28 + "px";
  }
  const text = tagText(cell);
  if (!text) {
    dragTag.style.display = "none";
  } else if (cell) {
    const rect = cell.getBoundingClientRect();
    dragTag.style.display = "block";
    dragTag.textContent = text;
    dragTag.style.left = rect.left + rect.width / 2 + "px";
    dragTag.style.top = rect.top + "px";
  } else {
    dragTag.style.display = "block";
    dragTag.textContent = text;
    dragTag.style.left = x + "px";
    dragTag.style.top = y - 8 + "px";
  }
}

function onMove(event) {
  if (!session) return;
  const dx = event.clientX - session.sx;
  const dy = event.clientY - session.sy;
  if (!session.moved && dx * dx + dy * dy < 16) return;
  if (!session.moved) {
    session.moved = true;
    document.body.classList.add("is-dragging");
    room.classList.add("is-dragging");
    if (session.originKey) {
      const origin = wallGrid.querySelector('[data-key="' + session.originKey + '"]');
      if (origin) origin.classList.add("lifting");
    }
    const opts = visualOpts(session.tile, current().shape, 360);
    MW.drawTile(ghost, opts);
    if (MW.world && MW.world.ok) {
      MW.world.sync({
        scene: state.scene,
        day: state.day,
        shape: current().shape,
        tiles: worldTiles(),
        selected: Object.fromEntries((state.selectedKeys || []).map((key) => [key, 1])),
        stripLight: state.stripLight,
        stripIntensity: state.stripIntensity,
      });
    }
  }
  updateDrag(event.clientX, event.clientY);
  if (MW.world && MW.world.setFgFocus) {
    MW.world.setFgFocus(event.clientX, event.clientY, session.moved ? 1 : 0);
  }
}

function finishDrag(event) {
  if (!session) return;
  const ended = session;
  const moved = ended.moved;
  const cell = moved ? nearestCell(event.clientX, event.clientY) : null;
  document.removeEventListener("pointermove", onMove);
  document.removeEventListener("pointerup", onUp);
  document.removeEventListener("pointercancel", onUp);
  session = null;
  clearDragChrome();
  if (MW.world && MW.world.setFgFocus) MW.world.setFgFocus(null, null, 0);

  if (!moved) {
    setSelection([ended.originKey]);
    loadBrushFromTile(ended.tile);
    commit();
    return;
  }

  if (!cell) {
    pushHistory();
    delete current().tiles[ended.originKey];
    clearSelection();
    commit();
    return;
  }
  if (cell.dataset.key === ended.originKey) {
    setSelection([ended.originKey]);
    loadBrushFromTile(ended.tile);
    commit();
    return;
  }
  const destKey = cell.dataset.key;
  const tiles = current().tiles;
  const existing = tiles[destKey];
  const trial = Object.assign({}, tiles);
  delete trial[ended.originKey];
  if (existing) delete trial[destKey];
  if (!canPlaceAt(destKey, trial, null)) {
    setSelection([ended.originKey]);
    loadBrushFromTile(ended.tile);
    commit();
    return;
  }
  if (existing) {
    trial[destKey] = ended.tile;
    if (!canPlaceAt(ended.originKey, trial, null)) {
      setSelection([ended.originKey]);
      loadBrushFromTile(ended.tile);
      commit();
      return;
    }
  }
  pushHistory();
  tiles[destKey] = ended.tile;
  if (existing) tiles[ended.originKey] = existing;
  else delete tiles[ended.originKey];
  setSelection([destKey]);
  loadBrushFromTile(ended.tile);
  commit();
}

function onUp(event) {
  finishDrag(event);
}

function startDrag(event, spec) {
  if (session || state.spawn || event.button !== 0) return;
  session = {
    kind: spec.kind,
    type: spec.type,
    originKey: spec.originKey || null,
    tile: spec.tile || null,
    sx: event.clientX,
    sy: event.clientY,
    moved: false,
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onUp);
}

let panSession = null;

function onPanMove(event) {
  if (!panSession) return;
  const dx = event.clientX - panSession.lx;
  const dy = event.clientY - panSession.ly;
  panSession.lx = event.clientX;
  panSession.ly = event.clientY;
  if (
    !panSession.moved &&
    Math.abs(event.clientX - panSession.sx) < 4 &&
    Math.abs(event.clientY - panSession.sy) < 4
  ) {
    return;
  }
  panSession.moved = true;
  room.classList.add("is-panning");
  document.body.classList.add("is-panning");
  if (MW.world && MW.world.nudgePan) MW.world.nudgePan(dx, dy);
  // Keep DOM hit targets aligned with WebGL modules while panning.
  syncWallOverlay();
}

function onPanUp() {
  if (!panSession) return;
  const moved = panSession.moved;
  document.removeEventListener("pointermove", onPanMove);
  document.removeEventListener("pointerup", onPanUp);
  document.removeEventListener("pointercancel", onPanUp);
  panSession = null;
  room.classList.remove("is-panning");
  document.body.classList.remove("is-panning");
  if (!moved && (state.selectedKeys || []).length) {
    clearSelection();
    commit();
  } else {
    syncWallOverlay();
  }
}

function startPan(event) {
  if (session || panSession || state.spawn || event.button !== 0) return;
  if (!MW.world || !MW.world.ok) return;
  panSession = {
    sx: event.clientX,
    sy: event.clientY,
    lx: event.clientX,
    ly: event.clientY,
    moved: false,
  };
  document.addEventListener("pointermove", onPanMove);
  document.addEventListener("pointerup", onPanUp);
  document.addEventListener("pointercancel", onPanUp);
}

function bind() {
  wallMount.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (state.spawn) {
      event.preventDefault();
      finishSpawnAt(event.clientX, event.clientY);
      return;
    }
    const hit = event.target.closest(".cell");
    const tileOnHit = hit ? current().tiles[hit.dataset.key] : null;
    if (tileOnHit) {
      event.preventDefault();
      setSelection([hit.dataset.key]);
      loadBrushFromTile(tileOnHit);
      syncChrome();
      if (MW.world && MW.world.ok) {
        MW.world.sync({
          scene: state.scene,
          day: state.day,
          shape: current().shape,
          tiles: worldTiles(),
          selected: Object.fromEntries((state.selectedKeys || []).map((key) => [key, 1])),
          stripLight: state.stripLight,
          stripIntensity: state.stripIntensity,
        });
      }
      startDrag(event, { kind: "move", type: DEFAULT_TYPE, originKey: hit.dataset.key, tile: tileOnHit });
      return;
    }
    // Prefer nearest free slot by center (half-col cells overlap in DOM hit tests)
    const cell = nearestCell(event.clientX, event.clientY, { placeableOnly: true });
    if (cell) {
      event.preventDefault();
      placePanelAt(cell.dataset.key);
      return;
    }
    event.preventDefault();
    startPan(event);
  });

  room.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (state.spawn) {
      event.preventDefault();
      finishSpawnAt(event.clientX, event.clientY);
      return;
    }
    if (event.target.closest("#wallMount")) return;
    event.preventDefault();
    startPan(event);
  });

  room.addEventListener(
    "wheel",
    (event) => {
      if (!MW.world || !MW.world.ok || !MW.world.nudgeZoom) return;
      event.preventDefault();
      MW.world.nudgeZoom(event.deltaY);
      syncWallOverlay();
    },
    { passive: false }
  );

  document.addEventListener("pointermove", (event) => {
    if (state.spawn) updateSpawnCursor(event.clientX, event.clientY);
  });

  document.getElementById("sceneSeg").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-scene]");
    if (btn) setScene(btn.dataset.scene);
  });
  document.getElementById("shapeSeg").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-shape]");
    if (btn) setShape(btn.dataset.shape);
  });
  document.getElementById("timeFloat").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-time]");
    if (btn) setDay(btn.dataset.time === "day");
  });
  document.getElementById("stripLightSeg").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-strip]");
    if (btn) setStripLight(btn.dataset.strip === "on");
  });
  document.getElementById("stripIntensity").addEventListener("input", (event) => {
    setStripIntensity(Number(event.target.value) / 100);
  });
  document.getElementById("materialGrid").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-material]");
    if (!btn || !MATERIAL_IDS.has(btn.dataset.material)) return;
    const mat = materialOf(btn.dataset.material);
    const keep = colorsForMaterial(mat.id).some((c) => c.id === state.brush.color);
    const nextColor = keep ? state.brush.color : mat.defaultColor;
    if (materialIdForColor(state.brush.color) === mat.id && state.brush.color === nextColor) return;
    setBrush({ color: nextColor });
    rebuildColorSwatches();
    refreshPreviews();
    syncChrome();
  });
  document.getElementById("colorGrid").addEventListener("click", (event) => {
    const add = event.target.closest("[data-add-color]");
    if (add) {
      event.preventDefault();
      event.stopPropagation();
      startSpawn(add.dataset.addColor);
      return;
    }
    const btn = event.target.closest("[data-color]");
    if (btn) setBrush({ color: btn.dataset.color });
  });
  document.getElementById("removeBtn").addEventListener("click", removeSelected);
  document.getElementById("clearBtn").addEventListener("click", clearWall);
  document.getElementById("undoBtn").addEventListener("click", undo);
  document.getElementById("selectAllBtn").addEventListener("click", selectAllPanels);

  const panelTabs = document.getElementById("panelTabs");
  if (panelTabs) {
    panelTabs.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-page]");
      if (!btn) return;
      setPanelPage(btn.dataset.page);
    });
  }
  setPanelPage("intro");
  if (panelClose) {
    panelClose.addEventListener("click", () => setPanelCollapsed(true));
  }
  if (panelToggle) {
    panelToggle.addEventListener("click", () => setPanelCollapsed(false));
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "[" && !session) {
      setPanelCollapsed(true);
    }
    if (event.key === "]" && !session) {
      setPanelCollapsed(false);
    }
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      }
      return;
    }
    if (event.key === "Escape" && !session) {
      if (state.spawn) {
        cancelSpawn();
        syncChrome();
        return;
      }
      if ((state.selectedKeys || []).length) {
        clearSelection();
        commit();
      }
    }
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      (state.selectedKeys || []).length &&
      !session &&
      !state.spawn
    ) {
      event.preventDefault();
      removeSelected();
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
  });

  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(() => {
      fitRoom();
      renderWall();
      layoutWall();
    });
    observer.observe(viewport);
  } else {
    window.addEventListener("resize", () => {
      fitRoom();
      renderWall();
      layoutWall();
    });
  }
}

if (view && MW.world) {
  MW.world.init(view);
  MW.world.onOrbit(() => syncWallOverlay());
}
load();
seedDemoLayouts();
buildLibrary();
bind();
try {
  setPanelCollapsed(localStorage.getItem(PANEL_FLAG) === "1");
} catch (err) {
  setPanelCollapsed(false);
}
commit();
MW.loadMaterialPhotos().then(() => {
  if (MW.world && MW.world.ok) MW.world.sig = "";
  commit();
});
