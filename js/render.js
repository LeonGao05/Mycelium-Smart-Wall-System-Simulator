/* Photoreal mycelium maps from photographed material samples. */
var MW = (window.MW = window.MW || {});

const bakeCache = new Map();
const photoCache = new Map();
let photosReady = false;
let photoWaiters = [];

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function noiseHash(ix, iy, seed) {
  let n = Math.imul(ix + seed, 374761393) ^ Math.imul(iy - seed, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x, y, seed) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = noiseHash(x0, y0, seed);
  const b = noiseHash(x0 + 1, y0, seed);
  const c = noiseHash(x0, y0 + 1, seed);
  const d = noiseHash(x0 + 1, y0 + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(x, y, seed) {
  let v = 0;
  let a = 0.55;
  let f = 1;
  let sum = 0;
  for (let o = 0; o < 4; o++) {
    v += a * valueNoise(x * f, y * f, seed + o * 17);
    sum += a;
    f *= 2.05;
    a *= 0.5;
  }
  return v / sum;
}

function rgbOf(hex) {
  const h = String(hex || "#e5daca").replace("#", "");
  return [
    (parseInt(h.slice(0, 2), 16) || 0) / 255,
    (parseInt(h.slice(2, 4), 16) || 0) / 255,
    (parseInt(h.slice(4, 6), 16) || 0) / 255,
  ];
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function mulberry(a) {
  let t = a >>> 0;
  return function () {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function holesFor(seed, shape) {
  const rnd = mulberry(hashStr(seed + "|holes"));
  const holes = [];
  const n = 4;
  const margin = shape === "circle" ? 0.2 : 0.14;
  const span = 1 - margin * 2;
  const pitch = span / n;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = margin + (i + 0.5) * pitch + (rnd() - 0.5) * pitch * 0.08;
      const v = margin + (j + 0.5) * pitch + (rnd() - 0.5) * pitch * 0.08;
      const ru = pitch * (0.32 + rnd() * 0.12);
      const rv = pitch * (0.26 + rnd() * 0.12);
      const rot = (rnd() - 0.5) * 1.1;
      if (shape === "circle") {
        if (Math.hypot(u - 0.5, v - 0.5) + Math.max(ru, rv) > 0.45) continue;
      }
      holes.push({ u, v, ru, rv, rot });
    }
  }
  return holes;
}

function holeDist(u, v, h) {
  const dx = u - h.u;
  const dy = v - h.v;
  const c = Math.cos(h.rot || 0);
  const s = Math.sin(h.rot || 0);
  const rx = dx * c + dy * s;
  const ry = -dx * s + dy * c;
  return Math.hypot(rx / h.ru, ry / h.rv);
}

function holeField(u, v, holes) {
  let depth = 0;
  let rim = 0;
  for (let i = 0; i < holes.length; i++) {
    const d = holeDist(u, v, holes[i]);
    depth = Math.max(depth, smoothstep(0.98, 0.28, d));
    rim = Math.max(rim, Math.exp(-((d - 0.9) * (d - 0.9)) / 0.012));
  }
  return { depth, rim };
}

function relief(u, v, texture) {
  let dip = 0;
  if (texture === "dots") {
    const n = 5;
    const margin = 0.15;
    const pitch = (1 - margin * 2) / n;
    const rad = pitch * 0.3;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const cx = margin + (i + 0.5) * pitch;
        const cy = margin + (j + 0.5) * pitch;
        const d = Math.hypot(u - cx, v - cy) / rad;
        if (d < 1) dip = Math.max(dip, Math.cos(d * Math.PI * 0.5));
      }
    }
  } else if (texture === "waves") {
    const rows = 7;
    for (let i = 0; i < rows; i++) {
      const y0 = 0.1 + (i * 0.8) / (rows - 1);
      const y = y0 + Math.sin(u * Math.PI * 2.05 + i * 0.55) * 0.012;
      const d = Math.abs(v - y) / 0.016;
      if (d < 1) dip = Math.max(dip, Math.cos(d * Math.PI * 0.5));
    }
  }
  return dip;
}

function photoPixels(id, res) {
  const hit = photoCache.get(id);
  if (!hit || !hit.ready) return null;
  if (hit.sized && hit.sized[res]) return hit.sized[res];
  const canvas = document.createElement("canvas");
  canvas.width = res;
  canvas.height = res;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(hit.img, 0, 0, res, res);
  const data = ctx.getImageData(0, 0, res, res).data;
  if (!hit.sized) hit.sized = {};
  hit.sized[res] = data;
  return data;
}

function samplePhoto(data, res, u, v, seedN) {
  const wobble = (fbm(u * 3.2, v * 3.2, seedN + 11) - 0.5) * 0.035;
  let x = Math.floor(clamp01(u + wobble) * (res - 1));
  let y = Math.floor(clamp01(v + wobble * 0.7) * (res - 1));
  const o = (y * res + x) * 4;
  return [data[o] / 255, data[o + 1] / 255, data[o + 2] / 255];
}

function bake(opts) {
  const res = opts.res || 256;
  const shape = opts.shape === "circle" ? "circle" : "square";
  const type = opts.type || "plain";
  const texture = opts.texture || "none";
  const seed = String(opts.seed || "tile");
  const active = opts.active !== false;
  const mesh = type === "light" || type === "filter";
  const colorId = opts.colorId || "sand";
  const base = rgbOf(opts.hex);
  const seedN = hashStr(seed + "|" + colorId);
  const holes = mesh ? holesFor(seed, shape) : [];
  const photo = photoPixels(colorId, Math.min(512, Math.max(res, 256)));
  const count = res * res;
  const height = new Float32Array(count);
  const col = new Float32Array(count * 3);
  const emit = new Float32Array(count);
  const inside = new Uint8Array(count);

  for (let y = 0; y < res; y++) {
    const v = (y + 0.5) / res;
    for (let x = 0; x < res; x++) {
      const u = (x + 0.5) / res;
      const id = y * res + x;
      let cover = 1;
      if (shape === "circle") {
        cover = Math.hypot(u - 0.5, v - 0.5) < 0.485 ? 1 : 0;
      }
      inside[id] = cover;
      if (!cover) continue;

      let rgb;
      if (photo) {
        rgb = samplePhoto(photo, Math.min(512, Math.max(res, 256)), u, v, seedN);
        const grain = noiseHash(x, y, seedN);
        rgb = [
          clamp01(rgb[0] + (grain - 0.5) * 0.012),
          clamp01(rgb[1] + (grain - 0.5) * 0.01),
          clamp01(rgb[2] + (grain - 0.5) * 0.008),
        ];
        // Align toward swatch hex without flattening grain: lift mean luminance,
        // then mild chroma pull. Local contrast (质感) stays in the photo.
        const photoLum = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11;
        const baseLum = base[0] * 0.3 + base[1] * 0.59 + base[2] * 0.11;
        const lumGain = mix(1, baseLum / Math.max(photoLum, 0.04), 0.55);
        rgb = [clamp01(rgb[0] * lumGain), clamp01(rgb[1] * lumGain), clamp01(rgb[2] * lumGain)];
        const matchedLum = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11;
        const swatchChrom = [
          base[0] / Math.max(baseLum, 0.04),
          base[1] / Math.max(baseLum, 0.04),
          base[2] / Math.max(baseLum, 0.04),
        ];
        rgb = [
          clamp01(mix(rgb[0], swatchChrom[0] * matchedLum, 0.22)),
          clamp01(mix(rgb[1], swatchChrom[1] * matchedLum, 0.22)),
          clamp01(mix(rgb[2], swatchChrom[2] * matchedLum, 0.22)),
        ];
      } else {
        const macro = fbm(u * 2.2 + seedN * 0.001, v * 2.2, seedN);
        const felt = fbm(u * 8.0, v * 8.0, seedN + 3);
        const tone = 0.92 + (macro - 0.5) * 0.16 + (felt - 0.5) * 0.12;
        rgb = [clamp01(base[0] * tone), clamp01(base[1] * tone), clamp01(base[2] * tone)];
      }

      const lum = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11;
      let h = (lum - 0.55) * 0.9;
      h += (fbm(u * 9.0, v * 9.0, seedN + 7) - 0.5) * 0.35;
      h -= relief(u, v, texture) * 1.1;

      if (mesh) {
        const field = holeField(u, v, holes);
        h -= field.depth * 1.2;
        h += field.rim * 0.1;
        rgb = rgb.map((c) => c * (1 - field.rim * 0.45));
        const cave = type === "filter" ? 0.015 : active ? 0.05 : 0.02;
        rgb = rgb.map((c) => mix(c, cave, smoothstep(0.12, 0.72, field.depth)));
        if (type === "light" && active) {
          const core = smoothstep(0.58, 1, field.depth);
          const halo = smoothstep(0.18, 0.7, field.depth);
          emit[id] = halo * 0.28 + core * core;
        }
      }

      const edgeDist =
        shape === "circle"
          ? 0.485 - Math.hypot(u - 0.5, v - 0.5)
          : Math.min(u, v, 1 - u, 1 - v);
      // Soft lip only — avoid the old hard black rim from steep bevels.
      // STL/3D panels: skip baked edge bevel (mesh already has the rim; square
      // bevels were reading as a notch on the circle's top edge).
      if (!opts.flatEdge) {
        const bevel = smoothstep(0, 0.028, edgeDist);
        h -= (1 - bevel) * 0.12;
        rgb = rgb.map((c) => c * (0.94 + 0.06 * bevel));
      }

      height[id] = h;
      col[id * 3] = rgb[0];
      col[id * 3 + 1] = rgb[1];
      col[id * 3 + 2] = rgb[2];
    }
  }

  const preview = document.createElement("canvas");
  const map = document.createElement("canvas");
  const albedo = document.createElement("canvas");
  const emitMap = document.createElement("canvas");
  preview.width = map.width = albedo.width = emitMap.width = res;
  preview.height = map.height = albedo.height = emitMap.height = res;
  const pImg = preview.getContext("2d").createImageData(res, res);
  const mImg = map.getContext("2d").createImageData(res, res);
  const aImg = albedo.getContext("2d").createImageData(res, res);
  const eImg = emitMap.getContext("2d").createImageData(res, res);
  const light = [-0.35, -0.55, 0.76];
  const llen = Math.hypot(light[0], light[1], light[2]);
  light[0] /= llen;
  light[1] /= llen;
  light[2] /= llen;

  function sampleH(x, y, fallback) {
    if (x < 0 || y < 0 || x >= res || y >= res) return fallback;
    const id = y * res + x;
    // Outside the silhouette: reuse center height so edge normals stay flat (no black ring).
    if (!inside[id]) return fallback;
    return height[id];
  }

  for (let y = 0; y < res; y++) {
    for (let x = 0; x < res; x++) {
      const id = y * res + x;
      const o = id * 4;
      if (!inside[id]) continue;
      const hC = height[id];
      const nx = (sampleH(x - 1, y, hC) - sampleH(x + 1, y, hC)) * 2.2;
      const ny = (sampleH(x, y - 1, hC) - sampleH(x, y + 1, hC)) * 2.2;
      const nz = 1;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const ndl = Math.max(0, (nx * light[0] + ny * light[1] + nz * light[2]) / nl);
      const wrap = ndl * 0.28 + 0.78;
      const hx = light[0];
      const hy = light[1];
      const hz = light[2] + 1;
      const hl = Math.hypot(hx, hy, hz) || 1;
      const spec = Math.pow(Math.max(0, (nx * hx + ny * hy + nz * hz) / (nl * hl)), 64) * 0.02;
      const e = emit[id];
      const lr = col[id * 3] * wrap + spec;
      const lg = col[id * 3 + 1] * wrap + spec * 0.95;
      const lb = col[id * 3 + 2] * wrap + spec * 0.85;
      // Soft alpha at the rim so circular previews don't pick up a dark fringe.
      let alpha = 255;
      if (shape === "circle") {
        const rr = Math.hypot((x + 0.5) / res - 0.5, (y + 0.5) / res - 0.5);
        alpha = Math.round(smoothstep(0.5, 0.468, rr) * 255);
      }
      pImg.data[o] = clamp01(lr + e * 1.2) * 255;
      pImg.data[o + 1] = clamp01(lg + e * 0.88) * 255;
      pImg.data[o + 2] = clamp01(lb + e * 0.48) * 255;
      pImg.data[o + 3] = alpha;
      mImg.data[o] = clamp01(lr) * 255;
      mImg.data[o + 1] = clamp01(lg) * 255;
      mImg.data[o + 2] = clamp01(lb) * 255;
      mImg.data[o + 3] = 255;
      // Unlit albedo for 3D panels — scene lights sculpt the STL curve
      aImg.data[o] = clamp01(col[id * 3]) * 255;
      aImg.data[o + 1] = clamp01(col[id * 3 + 1]) * 255;
      aImg.data[o + 2] = clamp01(col[id * 3 + 2]) * 255;
      aImg.data[o + 3] = 255;
      const glow = clamp01(e) * 255;
      eImg.data[o] = glow;
      eImg.data[o + 1] = glow;
      eImg.data[o + 2] = glow;
      eImg.data[o + 3] = 255;
    }
  }
  // STL side UVs often land outside the circular face — fill exterior so
  // those samples never read as a solid black rim around the panel.
  if (shape === "circle") {
    const fillOutside = (img, channels) => {
      const data = img.data;
      for (let y = 0; y < res; y++) {
        for (let x = 0; x < res; x++) {
          const id = y * res + x;
          if (inside[id]) continue;
          const u = (x + 0.5) / res;
          const v = (y + 0.5) / res;
          const dx = u - 0.5;
          const dy = v - 0.5;
          const r = Math.hypot(dx, dy) || 1;
          const ru = 0.5 + (dx / r) * 0.47;
          const rv = 0.5 + (dy / r) * 0.47;
          const sx = Math.min(res - 1, Math.max(0, Math.floor(ru * res)));
          const sy = Math.min(res - 1, Math.max(0, Math.floor(rv * res)));
          const src = (sy * res + sx) * 4;
          const dst = id * 4;
          for (let c = 0; c < channels; c++) data[dst + c] = data[src + c];
          data[dst + 3] = 255;
        }
      }
    };
    fillOutside(mImg, 3);
    fillOutside(aImg, 3);
    fillOutside(eImg, 3);
  }

  preview.getContext("2d").putImageData(pImg, 0, 0);
  map.getContext("2d").putImageData(mImg, 0, 0);
  albedo.getContext("2d").putImageData(aImg, 0, 0);
  emitMap.getContext("2d").putImageData(eImg, 0, 0);
  return { preview, map, albedo, emit: emitMap };
}

function cachedBake(opts) {
  const key = [
    opts.res || 256,
    opts.shape,
    opts.type,
    opts.colorId || "",
    opts.hex,
    opts.texture,
    opts.active !== false ? 1 : 0,
    opts.seed,
    opts.flatEdge ? 1 : 0,
    photosReady ? 1 : 0,
  ].join("|");
  let hit = bakeCache.get(key);
  if (!hit) {
    hit = bake(opts);
    bakeCache.set(key, hit);
    if (bakeCache.size > 90) bakeCache.delete(bakeCache.keys().next().value);
  }
  return hit;
}

MW.drawTile = function drawTile(canvas, opts) {
  const res = opts.res || 224;
  const image = cachedBake(Object.assign({}, opts, { res })).preview;
  if (canvas.width !== res || canvas.height !== res) {
    canvas.width = res;
    canvas.height = res;
  }
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, res, res);
  ctx.drawImage(image, 0, 0);
};

MW.panelMaps = function panelMaps(opts) {
  const baked = cachedBake(Object.assign({}, opts, { res: opts.res || 256 }));
  // Unlit albedo on the wall so mesh lighting can show curve/thickness.
  // Swatches keep baked.preview via drawTile.
  return { color: baked.albedo || baked.preview, glow: baked.emit };
};

MW.photosReady = function () {
  return photosReady;
};

MW.onPhotosReady = function (fn) {
  if (photosReady) fn();
  else photoWaiters.push(fn);
};

MW.loadMaterialPhotos = function loadMaterialPhotos() {
  const colors =
    typeof MW.colorEntries === "function"
      ? MW.colorEntries()
      : Object.keys(MW.MATERIALS || {}).map((id) => ({ id, src: MW.MATERIALS[id].src }));
  if (!colors.length) {
    photosReady = true;
    return Promise.resolve();
  }
  return Promise.all(
    colors.map(
      (color) =>
        new Promise((resolve) => {
          const img = new Image();
          img.decoding = "async";
          img.onload = () => {
            photoCache.set(color.id, { img, ready: true, sized: {} });
            resolve();
          };
          img.onerror = () => resolve();
          img.src = color.src;
        })
    )
  ).then(() => {
    photosReady = true;
    bakeCache.clear();
    photoWaiters.splice(0).forEach((fn) => fn());
  });
};
