/* Fixed-distance camera: free scale zoom + X/Y pan. Panels are 1:1 STL meshes. */
var MW = (window.MW = window.MW || {});

(function () {
  const FOV = 36 * Math.PI / 180;
  const DIST = 2.65;
  const ZOOM_MIN = 1;
  const ZOOM_MAX = 3.2;
  /* Runtime top-pad disabled — photos are pre-extended in assets. */
  const WALL_EXTEND = 1.0;
  /* Horizontal pack: adjacent integer columns almost touch (tiny seam). */
  const H_PACK = 0.97;
  /* Visual size vs the full column pitch (0.5 = half-size modules). */
  const MODULE_SCALE = 0.5;
  /*
   * Vertical center distance as a fraction of scaled mesh height.
   * Side-view S-curve solids clear around ~0.68; keep margin so fins don't clip.
   */
  const V_CLEAR = 0.82;

  MW.PANEL_SPACE = { H_PACK, V_CLEAR, MODULE_SCALE };

  const world = {
    ok: false,
    day: true,
    stripLight: false,
    stripIntensity: 1,
    sceneId: "desk",
    shape: "square",
    tiles: [],
    selected: {},
    sig: "",
    yaw: 0,
    pitch: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
  };
  MW.world = world;

  let gl = null;
  let canvas = null;
  let program = null;
  let loc = {};
  let quad = null;
  let panelMeshes = {};
  let textures = new Map();
  let photoTex = new Map();
  let photoMeta = new Map();
  let fgTex = new Map();
  let fgBlurTex = new Map();
  let clearRGB = [0.9, 0.88, 0.85];
  let items = [];
  let plane = { w: 2, h: 2 };
  /* Height-fitted photo content inside the full-bleed plane (may be narrower). */
  let photoFrame = { w: 2, h: 2, x: 0, y: 0 };
  let proj = null;
  let view = null;
  let eye = [0, 0, DIST];
  let raf = 0;
  let onOrbit = null;
  let fgFocus = { amt: 0, u: 0.5, v: 0.7, rad: 0.22 };
  let fgMasks = new Map();

  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] =
          a[r] * b[c * 4] +
          a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] +
          a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function perspective(fov, aspect, near, far) {
    const f = 1 / Math.tan(fov / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function lookAt(e, c, up) {
    let z0 = e[0] - c[0];
    let z1 = e[1] - c[1];
    let z2 = e[2] - c[2];
    let len = 1 / Math.hypot(z0, z1, z2);
    z0 *= len;
    z1 *= len;
    z2 *= len;
    let x0 = up[1] * z2 - up[2] * z1;
    let x1 = up[2] * z0 - up[0] * z2;
    let x2 = up[0] * z1 - up[1] * z0;
    len = Math.hypot(x0, x1, x2) || 1;
    x0 /= len;
    x1 /= len;
    x2 /= len;
    const y0 = z1 * x2 - z2 * x1;
    const y1 = z2 * x0 - z0 * x2;
    const y2 = z0 * x1 - z1 * x0;
    return new Float32Array([
      x0, y0, z0, 0,
      x1, y1, z1, 0,
      x2, y2, z2, 0,
      -(x0 * e[0] + x1 * e[1] + x2 * e[2]),
      -(y0 * e[0] + y1 * e[1] + y2 * e[2]),
      -(z0 * e[0] + z1 * e[1] + z2 * e[2]),
      1,
    ]);
  }

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function uploadMesh(pos, nrm, uv, idx) {
    const m = {
      count: idx.length,
      pos: gl.createBuffer(),
      nrm: gl.createBuffer(),
      uv: gl.createBuffer(),
      idx: gl.createBuffer(),
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pos);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.nrm);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(nrm), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.uv);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uv), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    return m;
  }

  function makeQuad() {
    return uploadMesh(
      [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
      [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      // Photos upload with flipY=false: v=0 is image top; map plane top to image top.
      [0, 1, 1, 1, 1, 0, 0, 0],
      [0, 1, 2, 0, 2, 3]
    );
  }

  function loadPanelMeshes() {
    const src = MW.PANEL_MESHES || {};
    ["circle", "square"].forEach((name) => {
      const data = src[name];
      if (!data) return;
      const mesh = uploadMesh(data.pos, data.nrm, data.uv, data.idx);
      mesh.size = data.size;
      panelMeshes[name] = mesh;
    });
  }

  /** Brick stack: odd rows sit forward, even rows sit back — matches the reference. */
  function depthBiasFor(r) {
    // Shingle: lower rows sit forward so raised top lips cover the row above
    return r * 0.1;
  }

  /**
   * Soft wall wash behind a module (strip tucked behind the plate).
   * Under-lighting of the row above is handled in the panel shader via underLit.
   * No extra wash below the bottom row — that spilled onto FG furniture.
   */
  function pushStripSegment(list, px, py, scale, aspect, intensity) {
    // Slider max (1) = former ~50% strength
    const inten = Math.max(0.08, Math.min(0.6, intensity * 0.5));
    const h = scale * aspect;
    // Slightly wider scatter than before; still stays under the plate / in seams
    const layers = [
      { y: 0.24, z: 0.0024, w: 2.05, hh: 1.12, g: 0.46 },
      { y: 0.32, z: 0.0027, w: 1.4, hh: 0.78, g: 0.4 },
      { y: 0.38, z: 0.003, w: 0.92, hh: 0.5, g: 0.34 },
    ];
    for (let i = 0; i < layers.length; i += 1) {
      const L = layers[i];
      list.push({
        kind: "striplight",
        x: px,
        y: py - h * L.y,
        z: L.z,
        w: scale * L.w,
        h: h * L.hh,
        d: 1,
        tex: null,
        emitTex: null,
        mode: 1,
        color: [1, 0.82, 0.55],
        round: 0,
        glow: inten * L.g,
        pass: 2,
        spec: 0,
      });
    }
  }

  /**
   * Underside fill on the lower S-curve when strip light is on.
   * - If a module sits on the row below, its strip lights this panel.
   * - If nothing is below (visual bottom of a column / stack), light from
   *   this panel's own strip — not only when r === rows-1 (Scene 1 often
   *   bottoms out on an earlier row).
   */
  function underlitAmount(c, r, tiles, intensity) {
    if (!intensity) return 0;
    // Same scale as strip wash: slider max = former ~50%
    const inten = intensity * 0.5;
    if (tiles && tiles.length) {
      for (let i = 0; i < tiles.length; i += 1) {
        const parts = String(tiles[i].key || "").split(",");
        const tc = Number(parts[0]);
        const tr = Number(parts[1]);
        if (!Number.isFinite(tc) || !Number.isInteger(tr)) continue;
        if (tr !== r + 1) continue;
        if (Math.abs(tc - c) > 0.75) continue;
        return inten;
      }
    }
    // Stack-bottom (no neighbor below): own strip lights the lower belly
    return inten;
  }

  const VERT = `
    attribute vec3 aPos;
    attribute vec3 aNrm;
    attribute vec2 aUv;
    uniform mat4 uMvp;
    uniform mat4 uModel;
    varying vec3 vW;
    varying vec3 vN;
    varying vec2 vUv;
    varying float vLocalY;
    void main() {
      vec4 w = uModel * vec4(aPos, 1.0);
      vW = w.xyz;
      vN = mat3(uModel) * aNrm;
      vUv = aUv;
      vLocalY = aPos.y;
      gl_Position = uMvp * vec4(aPos, 1.0);
    }
  `;

  const FRAG = `
    #extension GL_OES_standard_derivatives : enable
    precision highp float;
    varying vec3 vW;
    varying vec3 vN;
    varying vec2 vUv;
    varying float vLocalY;
    uniform vec3 uColor;
    uniform vec3 uEye;
    uniform float uMode;
    uniform float uNight;
    uniform float uRound;
    uniform float uGlow;
    uniform float uHasMap;
    uniform float uHasEmit;
    uniform float uSpec;
    uniform float uUnderLit;
    uniform sampler2D uMap;
    uniform sampler2D uEmit;
    uniform float uFgBlur;
    uniform vec2 uBlurUv;
    uniform float uBlurRad;
    uniform vec2 uUvScale;
    uniform vec2 uUvOffset;

    void main() {
      vec2 mapUv = vUv * uUvScale + uUvOffset;

      // Circular clip only for flat textured quads (mode 1) — never on STL meshes
      // (discard edges are hard-aliased and would destroy the densified rim).
      if (uMode > 0.5 && uMode < 1.5 && uRound > 0.5 && distance(vUv, vec2(0.5)) > 0.478) discard;

      // Soft wall strip wash — fine multi-octave falloff; kill quad corners (no block edges).
      if (uGlow > 0.01) {
        float inten = clamp(uGlow, 0.0, 1.5);
        float dx = (vUv.x - 0.5) * 2.0;
        float dy = (vUv.y - 0.5) * 2.0;
        float r = length(vec2(dx, dy));
        float r2 = r * r;
        // Slightly wider scatter so seam light bleeds a bit farther on the wall
        float fall = exp(-r2 * 4.6) * 0.48
                   + exp(-r2 * 1.85) * 0.34
                   + exp(-r2 * 0.62) * 0.18;
        // Zero at quad corners so overlapping rects never read as pixel blocks
        fall *= smoothstep(1.05, 0.2, r);
        float room = uNight > 0.5 ? 0.88 : 0.58;
        float a = clamp(fall * inten * room, 0.0, 0.9);
        vec3 warm = vec3(1.0, 0.87, 0.64);
        gl_FragColor = vec4(warm, a);
        return;
      }

      // Soft contact shadow (mode 3)
      if (uMode > 2.5 && uMode < 3.5) {
        float d = uRound > 0.5
          ? distance(vUv, vec2(0.5))
          : max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)) * 1.414;
        float soft = smoothstep(0.58, 0.08, d) * (uNight > 0.5 ? 0.48 : 0.34);
        gl_FragColor = vec4(0.0, 0.0, 0.0, soft);
        return;
      }

      // Analytic silhouette ring (mode 4) — soft dark contact edge
      if (uMode > 3.5 && uMode < 4.5) {
        float d = uRound > 0.5
          ? distance(vUv, vec2(0.5))
          : max(abs(vUv.x - 0.5), abs(vUv.y - 0.5));
        float edge = 0.5;
        float w = fwidth(d) * 1.35;
        float a = (1.0 - smoothstep(edge - w, edge + w, d))
                * smoothstep(edge - w * 3.2, edge - w * 0.5, d);
        a *= (uNight > 0.5 ? 0.5 : 0.36);
        gl_FragColor = vec4(0.1, 0.1, 0.11, a);
        return;
      }

      // Selection outline (mode 6) — bright white ring around selected modules
      if (uMode > 5.5 && uMode < 6.5) {
        float d = uRound > 0.5
          ? distance(vUv, vec2(0.5))
          : max(abs(vUv.x - 0.5), abs(vUv.y - 0.5));
        float edge = 0.5;
        float w = max(fwidth(d) * 1.8, 0.012);
        float outer = 1.0 - smoothstep(edge - w * 0.2, edge + w * 1.6, d);
        float inner = 1.0 - smoothstep(edge - w * 2.8, edge - w * 0.6, d);
        float a = clamp(outer - inner, 0.0, 1.0);
        gl_FragColor = vec4(1.0, 1.0, 1.0, a * 0.95);
        return;
      }

      // Foreground furniture cutout (mode 5): local blur near dragged modules
      if (uMode > 4.5) {
        vec4 sharp = texture2D(uMap, mapUv);
        // Binary alpha — soft matte fringes read as ghost silhouettes on the wall
        if (sharp.a < 0.85) discard;
        vec3 col = sharp.rgb;
        if (uFgBlur > 0.01) {
          vec4 soft = texture2D(uEmit, mapUv);
          if (soft.a > 0.85) {
            float d = distance(mapUv, uBlurUv);
            float prox = uFgBlur * (1.0 - smoothstep(0.0, max(uBlurRad, 0.001), d));
            col = mix(col, soft.rgb, clamp(prox, 0.0, 1.0));
          }
        }
        // Gentle night grade — harsh multiply made wall JPEG blocks look like noise
        if (uNight > 0.5) col = col * vec3(0.4, 0.42, 0.52) + vec3(0.025, 0.028, 0.04);
        gl_FragColor = vec4(col, 1.0);
        return;
      }

      // Photo backdrop (mapUv may go outside 0..1 — CLAMP_TO_EDGE extends wall/floor)
      if (uMode < 0.5) {
        vec3 col = texture2D(uMap, mapUv).rgb;
        if (uNight > 0.5) col = col * vec3(0.4, 0.42, 0.52) + vec3(0.025, 0.028, 0.04);
        gl_FragColor = vec4(col, 1.0);
        return;
      }

      vec3 N = normalize(vN);
      vec3 V = normalize(uEye - vW);
      if (dot(N, V) < 0.0) N = -N;
      // Light flatten only — keep modeling S-curve thickness readable on orbit
      if (uMode > 1.5) {
        N = normalize(mix(N, V, 0.08));
      }

      vec3 albedo = uColor;
      float emit = 0.0;

      // mode 1 = flat panel; mode 2 = STL — hex-aligned photo albedo (lighting in shader)
      if (uHasMap > 0.5) {
        albedo = texture2D(uMap, vUv).rgb;
        if (uHasEmit > 0.5) emit = texture2D(uEmit, vUv).r;
      }

      float facing = max(dot(N, V), 0.0);

      // Day exposure ≈ swatch wrap (~0.78+) so color reads; keep key/fill for form.
      // Night stays clearly cooler/dimmer — do not flatten shade toward 1.0.
      vec3 Lkey = normalize(vec3(0.42, 0.86, 0.32));
      vec3 Lfill = normalize(vec3(-0.55, 0.2, 0.7));
      vec3 Lrim = normalize(vec3(-0.15, 0.1, -0.9));
      float key = max(dot(N, Lkey), 0.0);
      float fill = max(dot(N, Lfill), 0.0);
      float rimL = max(dot(N, Lrim), 0.0);
      float fres = pow(1.0 - facing, 2.2);

      // Day: near swatch exposure, keep key/fill span so grain & S-curve read.
      // Night: cooler and dimmer than day, but bright enough that texture remains.
      float amb = uNight > 0.5 ? 0.38 : 0.64;
      float shade = amb
        + key * (uNight > 0.5 ? 0.4 : 0.3)
        + fill * (uNight > 0.5 ? 0.14 : 0.14)
        + rimL * (uNight > 0.5 ? 0.07 : 0.09)
        + fres * (uNight > 0.5 ? 0.04 : 0.05);
      // Soften only the darkest grazing so the S-curve rim isn't a black ring
      if (uMode > 1.5) {
        float lift = (uNight > 0.5 ? 0.12 : 0.1) * pow(1.0 - facing, 3.0);
        shade += lift;
      }

      vec3 H = normalize(Lkey + V);
      float spec = pow(max(dot(N, H), 0.0), 64.0) * uSpec * (uNight > 0.5 ? 0.22 : 0.3);

      vec3 color = albedo * shade + vec3(spec) * 0.85;
      if (uNight > 0.5) color *= vec3(0.72, 0.76, 0.92); // cool evening, not crushed
      else color *= vec3(1.02, 1.0, 0.97); // mild warm daylight
      color += vec3(1.0, 0.82, 0.55) * emit * (uNight > 0.5 ? 2.15 : 1.05);

      // Strip behind the lower module: soft fill on this panel's LOWER-HALF curve
      // (S-curve belly), not a thin bottom-rim highlight.
      if (uMode > 1.5 && uUnderLit > 0.01) {
        float lowerHalf = smoothstep(0.55, -0.25, vLocalY);
        vec3 Lup = normalize(vec3(0.0, 0.85, 0.4));
        float catchLit = max(dot(N, Lup), 0.0);
        float amt = lowerHalf * (0.7 + 0.55 * catchLit) * uUnderLit;
        color += vec3(1.0, 0.86, 0.62) * amt * (uNight > 0.5 ? 1.05 : 0.92);
        color *= 1.0 + lowerHalf * uUnderLit * 0.18;
      }

      gl_FragColor = vec4(color, 1.0);
    }
  `;

  function uploadImage(img, key, flipY, opts) {
    let tex = textures.get(key);
    if (!tex) {
      tex = gl.createTexture();
      textures.set(key, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY !== false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    let source = img;
    if (opts && opts.hardAlpha) {
      // Bake binary alpha so LINEAR filtering cannot resurrect matte fringes
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0);
      const frame = ctx.getImageData(0, 0, w, h);
      const d = frame.data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 220) {
          d[i] = 0;
          d[i + 1] = 0;
          d[i + 2] = 0;
          d[i + 3] = 0;
        } else {
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(frame, 0, 0);
      source = c;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const filter = opts && opts.nearest ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function sampleWallRGB(img, wallUV) {
    try {
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const uv = wallUV || { u: 0.2, v: 0.1, w: 0.6, h: 0.3 };
      const sx = Math.floor(uv.u * iw);
      const sy = Math.floor(uv.v * ih);
      const sw = Math.max(8, Math.floor(uv.w * iw));
      const sh = Math.max(8, Math.floor(uv.h * ih));
      const c = document.createElement("canvas");
      const tw = Math.min(48, sw);
      const th = Math.min(32, sh);
      c.width = tw;
      c.height = th;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
      const { data } = ctx.getImageData(0, 0, tw, th);
      let r = 0;
      let g = 0;
      let b = 0;
      const n = tw * th;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
      }
      return [r / n / 255, g / n / 255, b / n / 255];
    } catch (_) {
      return [0.97, 0.96, 0.95];
    }
  }

  function applyClearFromMeta() {
    const meta = photoMeta.get(world.sceneId);
    if (meta && meta.wall) clearRGB = meta.wall;
  }

  function loadImageSrc(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function extendWallCanvas(img, scene) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const padFrac = padFracFor(scene);
    const padPx = Math.max(0, Math.round(padFrac * ih));
    const wall = sampleWallRGB(img, scene && scene.wallUV);
    if (padPx < 1) {
      return { canvas: img, wall, padFrac: 0, w: iw, h: ih };
    }
    const c = document.createElement("canvas");
    c.width = iw;
    c.height = ih + padPx;
    const ctx = c.getContext("2d");
    const wr = Math.round(wall[0] * 255);
    const wg = Math.round(wall[1] * 255);
    const wb = Math.round(wall[2] * 255);
    ctx.fillStyle = "rgb(" + wr + "," + wg + "," + wb + ")";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, padPx);
    // Soften the join between extended wall and the photo
    const blend = Math.min(padPx, Math.max(24, Math.round(ih * 0.035)));
    const g = ctx.createLinearGradient(0, padPx - blend, 0, padPx + blend);
    g.addColorStop(0, "rgba(" + wr + "," + wg + "," + wb + ",0.9)");
    g.addColorStop(1, "rgba(" + wr + "," + wg + "," + wb + ",0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, Math.max(0, padPx - blend), iw, blend * 2);
    return { canvas: c, wall, padFrac, w: iw, h: c.height };
  }

  function loadPhoto(id, src) {
    const meta = photoMeta.get(id);
    if (photoTex.has(id) && meta && meta.src === src) {
      return Promise.resolve(photoTex.get(id));
    }
    return loadImageSrc(src).then((img) => {
      if (!img) return null;
      const scene = (MW.SCENES || {})[id];
      const extended = extendWallCanvas(img, scene);
      photoMeta.set(id, {
        w: extended.w,
        h: extended.h,
        img,
        wall: extended.wall,
        src,
        padFrac: extended.padFrac,
      });
      if (id === world.sceneId) clearRGB = extended.wall;
      if (gl) {
        const tex = uploadImage(extended.canvas, "photo:" + id, false);
        photoTex.set(id, tex);
        if (world.ok) {
          world.sig = "";
          if (id === world.sceneId) {
            fitPlane();
            world.panX = defaultPanX();
            world.panY = defaultPanY();
          }
          rebuild();
          camera();
        }
        return tex;
      }
      return null;
    });
  }

  /**
   * FG cutouts sometimes paint opaque wall-colored strips across wallUV.
   * Those strips write depth and chew the top module row. Clear alpha inside
   * the wall band (keep only the bottom slice where furniture may overlap).
   */
  function clearFgWallStrips(canvas, scene) {
    const w = canvas.width;
    const h = canvas.height;
    if (w < 8 || h < 8) return canvas;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const uv = scene && scene.wallUV ? scene.wallUV : { u: 0.15, v: 0.45, w: 0.7, h: 0.25 };
    const x0 = Math.max(0, Math.floor(uv.u * w));
    const x1 = Math.min(w, Math.ceil((uv.u + uv.w) * w));
    const y0 = Math.max(0, Math.floor(uv.v * h));
    // Keep FG only in the lowest 22% of the wall band (chair/desk tops)
    const yKeep = Math.min(h, Math.floor((uv.v + uv.h * 0.78) * h));
    const y1 = Math.min(h, Math.ceil((uv.v + uv.h) * h));
    for (let y = y0; y < yKeep; y += 1) {
      const row = y * w * 4;
      for (let x = x0; x < x1; x += 1) d[row + x * 4 + 3] = 0;
    }
    // Also wipe near-solid rows above the wall band (false ceiling strips)
    for (let y = 0; y < y0; y += 1) {
      let solid = 0;
      const row = y * w * 4;
      for (let x = x0; x < x1; x += 1) {
        if (d[row + x * 4 + 3] > 180) solid += 1;
      }
      if (solid > (x1 - x0) * 0.35) {
        for (let x = 0; x < w; x += 1) d[row + x * 4 + 3] = 0;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function buildFgMask(img) {
    const tw = 128;
    const th = 86;
    const c = document.createElement("canvas");
    c.width = tw;
    c.height = th;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.clearRect(0, 0, tw, th);
    ctx.drawImage(img, 0, 0, tw, th);
    const data = ctx.getImageData(0, 0, tw, th).data;
    const mask = new Uint8Array(tw * th);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      mask[p] = data[i + 3] > 200 ? 1 : 0;
    }
    return { w: tw, h: th, data: mask };
  }

  function extendFgCanvas(img, scene) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const padFrac = padFracFor(scene);
    const padPx = Math.max(0, Math.round(padFrac * ih));
    const c = document.createElement("canvas");
    c.width = iw;
    c.height = ih + padPx;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, padPx);
    return clearFgWallStrips(c, scene);
  }

  function loadForeground(id, sharpSrc, blurSrc) {
    if (!sharpSrc || !blurSrc) return Promise.resolve(null);
    const cacheKey = sharpSrc + "|wall-clear-v3";
    const hit = fgTex.get(id);
    if (hit && hit.src === cacheKey) return Promise.resolve(hit.tex);
    return Promise.all([loadImageSrc(sharpSrc), loadImageSrc(blurSrc)]).then(([sharp, blur]) => {
      if (!sharp || !blur || !gl) return null;
      const scene = (MW.SCENES || {})[id];
      const sharpExt = extendFgCanvas(sharp, scene);
      const blurExt = extendFgCanvas(blur, scene);
      const tex = uploadImage(sharpExt, "fg:" + id, false, { hardAlpha: true });
      const blurTex = uploadImage(blurExt, "fgblur:" + id, false, { hardAlpha: true });
      fgTex.set(id, { tex, src: cacheKey });
      fgBlurTex.set(id, blurTex);
      fgMasks.set(id, buildFgMask(sharpExt));
      if (world.ok) {
        world.sig = "";
        rebuild();
      }
      return tex;
    });
  }

  function ensurePhotos() {
    Object.keys(MW.SCENES || {}).forEach((id) => {
      const scene = MW.SCENES[id];
      if (!scene) return;
      if (scene.photo) loadPhoto(id, scene.photo);
      if (scene.foreground) loadForeground(id, scene.foreground, scene.foregroundBlur);
    });
  }

  function padFracFor(scene) {
    if (!scene || !scene.wallUV) return 0;
    return Math.max(0, scene.wallUV.h * (WALL_EXTEND - 1));
  }

  /** wallUV remapped into the padded photo texture (top-left origin). */
  function effectiveWallUV(scene, sceneId) {
    const uv = scene.wallUV;
    const id = sceneId || world.sceneId;
    const meta = photoMeta.get(id);
    const pad = (meta && typeof meta.padFrac === "number" ? meta.padFrac : padFracFor(scene));
    if (pad < 1e-6) return { u: uv.u, v: uv.v, w: uv.w, h: uv.h };
    const newH = 1 + pad;
    const topNew = uv.v - uv.h * (WALL_EXTEND - 1);
    const v = (pad + topNew) / newH;
    const h = (uv.h * WALL_EXTEND) / newH;
    return {
      u: uv.u,
      v: Math.max(0, v),
      w: uv.w,
      h: Math.min(h, 1 - Math.max(0, v)),
    };
  }

  function wallWorldRect(scene, sceneId) {
    const uv = effectiveWallUV(scene, sceneId);
    // Wall UV is in photo space; photoFrame is the height-fitted photo inside the view plane.
    const left = photoFrame.x - photoFrame.w / 2 + uv.u * photoFrame.w;
    const right = photoFrame.x - photoFrame.w / 2 + (uv.u + uv.w) * photoFrame.w;
    const top = photoFrame.y + photoFrame.h / 2 - uv.v * photoFrame.h;
    const bottom = photoFrame.y + photoFrame.h / 2 - (uv.v + uv.h) * photoFrame.h;
    return {
      x: left,
      y: bottom,
      w: right - left,
      h: top - bottom,
    };
  }

  function rebuild() {
    items = [];
    const scene = MW.SCENES[world.sceneId];
    if (!scene) return;
    const tex = photoTex.get(world.sceneId);
    const coverUv = coverUvMap();
    if (tex) {
      items.push({
        kind: "photo",
        x: photoFrame.x,
        y: photoFrame.y,
        z: 0,
        w: photoFrame.w,
        h: photoFrame.h,
        d: 1,
        tex,
        mode: 0,
        color: [1, 1, 1],
        round: 0,
        glow: 0,
        pass: 0,
        spec: 0,
        emitTex: null,
        uvScale: coverUv.scale,
        uvOffset: coverUv.offset,
      });
    }

    const wall = wallWorldRect(scene, world.sceneId);
    const cw = wall.w / scene.cols;
    const used = new Set(["photo:" + world.sceneId]);

    const meshName = world.shape === "circle" ? "circle" : "square";
    const mesh = panelMeshes[meshName];
    const meshH = mesh && mesh.size ? mesh.size[1] || 1 : 1;
    // Half-size modules, but keep the old near-touch seam between neighbors.
    const scale = cw * H_PACK * MODULE_SCALE;
    const hPitch = cw * MODULE_SCALE;
    const xFirst = wall.x + (wall.w - (scene.cols - 1) * hPitch) * 0.5;
    let vPitch = scale * meshH * V_CLEAR;
    const maxStack = wall.h * 0.92;
    if (scene.rows > 1 && vPitch * (scene.rows - 1) > maxStack) {
      vPitch = maxStack / (scene.rows - 1);
    }
    const stackH = Math.max(0, (scene.rows - 1) * vPitch);
    const yTop = wall.y + wall.h / 2 + stackH / 2;

    world.tiles.forEach((tile) => {
      const parts = String(tile.key).split(",");
      const c = Number(parts[0]);
      const r = Number(parts[1]);
      if (!Number.isFinite(c) || !Number.isInteger(r)) return;
      if (Math.abs(c * 2 - Math.round(c * 2)) > 1e-6) return;
      // Integer c = vertical stack; *.5 = brick stagger on the seam.
      const px = xFirst + c * hPitch;
      const py = yTop - r * vPitch;
      const hex = String(tile.hex || "#f2ebde").replace("#", "");
      const baseColor = [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
      ];

      if (mesh) {
        const aspect = meshH;
        const depthScale = 1.15;
        const halfDepth = (mesh.size[2] || 0.4) * 0.5 * scale * depthScale;
        const z = halfDepth + 0.008 + depthBiasFor(r);
        const texKey = [
          tile.id,
          tile.type,
          tile.colorId,
          tile.hex,
          tile.texture,
          tile.active ? 1 : 0,
          world.shape,
          "stl",
          "flatEdge",
        ].join("|");
        used.add(texKey);
        used.add(texKey + "|glow");
        const maps = MW.panelMaps({
          res: 256,
          shape: world.shape === "circle" ? "circle" : "square",
          flatEdge: true,
          type: tile.type,
          hex: tile.hex,
          colorId: tile.colorId,
          texture: tile.texture,
          pattern: "plain",
          active: tile.active !== false,
          seed: tile.id || texKey,
        });
        const colorTex = uploadImage(maps.color, texKey, true);
        const emitTex = uploadImage(maps.glow, texKey + "|glow", true);
        const isSel = Boolean(world.selected[tile.key]);
        // Soft contact shadow — keep well under the face so circles don't read a black frame
        if (world.shape !== "circle") {
          items.push({
            kind: "shadow",
            x: px + 0.01,
            y: py - 0.012,
            z: 0.006,
            w: scale * 1.14,
            h: scale * aspect * 1.14,
            d: 1,
            tex: null,
            emitTex: null,
            mode: 3,
            color: [0, 0, 0],
            round: 0,
            glow: 0,
            pass: 1,
            spec: 0,
          });
        }
        if (isSel) {
          items.push({
            kind: "selectRing",
            x: px,
            y: py,
            z: z + 0.004,
            w: scale * 1.12,
            h: scale * aspect * 1.12,
            d: 1,
            tex: null,
            emitTex: null,
            mode: 6,
            color: [1, 1, 1],
            round: world.shape === "circle" ? 1 : 0,
            glow: 0,
            pass: 1,
            spec: 0,
          });
        }
        // Negate Z so the S-curve presents convex / shingle-like instead of a pocket.
        items.push({
          kind: "panel3d",
          mesh: meshName,
          x: px,
          y: py,
          z,
          sx: scale,
          sy: scale,
          // Slightly exaggerate depth so S-curve thickness reads at small angles
          sz: -scale * depthScale,
          w: scale,
          h: scale * aspect,
          d: scale * (mesh.size[2] || 0.4) * depthScale,
          tex: colorTex,
          emitTex,
          mode: 2,
          color: baseColor,
          round: world.shape === "circle" ? 1 : 0,
          glow: 0,
          pass: 0,
          spec: 0.085,
          underLit: world.stripLight
            ? underlitAmount(c, r, world.tiles, world.stripIntensity)
            : 0,
        });
        if (tile.type === "light" && tile.active !== false) {
          items.push({
            kind: "glow",
            x: px,
            y: py,
            z: z + halfDepth * 0.4,
            w: scale * 1.9,
            h: scale * aspect * 1.9,
            d: 1,
            tex: null,
            emitTex: null,
            mode: 1,
            color: [1, 0.72, 0.42],
            round: 0,
            glow: 1,
            pass: 2,
            spec: 0,
          });
        }
        if (world.stripLight) {
          pushStripSegment(items, px, py, scale, aspect, world.stripIntensity);
        }
        return;
      }

      const key = [tile.id, tile.type, tile.colorId, tile.hex, tile.texture, tile.active ? 1 : 0, world.shape].join("|");
      used.add(key);
      used.add(key + "|glow");
      const maps = MW.panelMaps({
        res: 256,
        shape: world.shape,
        type: tile.type,
        hex: tile.hex,
        colorId: tile.colorId,
        texture: tile.texture,
        pattern: "plain",
        active: tile.active !== false,
        seed: tile.id || key,
      });
      const colorTex = uploadImage(maps.color, key, true);
      const emitTex = uploadImage(maps.glow, key + "|glow", true);
      const flat = scale;
      items.push({
        kind: "panel",
        x: px,
        y: py,
        z: 0.035,
        w: flat,
        h: flat,
        d: 1,
        tex: colorTex,
        emitTex,
        mode: 1,
        color: [1, 1, 1],
        round: world.shape === "circle" ? 1 : 0,
        glow: 0,
        pass: 0,
        spec: 0.04,
        underLit: world.stripLight
          ? underlitAmount(c, r, world.tiles, world.stripIntensity)
          : 0,
      });
      if (world.stripLight) {
        pushStripSegment(items, px, py, flat, 1, world.stripIntensity);
      }
      if (tile.type === "light" && tile.active !== false) {
        items.push({
          kind: "glow",
          x: px,
          y: py,
          z: 0.05,
          w: flat * 2.05,
          h: flat * 2.05,
          d: 1,
          tex: null,
          emitTex: null,
          mode: 1,
          color: [1, 0.7, 0.4],
          round: 0,
          glow: 1,
          pass: 2,
          spec: 0,
        });
      }
    });

    const fgHit = fgTex.get(world.sceneId);
    const fgBlur = fgBlurTex.get(world.sceneId);
    if (fgHit && fgHit.tex && fgBlur) {
      used.add("fg:" + world.sceneId);
      used.add("fgblur:" + world.sceneId);
      // Depth-only prepass: furniture occludes modules without a second color layer
      // (color overlay was the source of matte / ghost fringes on the desk).
      items.push({
        kind: "foreground",
        x: photoFrame.x,
        y: photoFrame.y,
        z: 0.14,
        w: photoFrame.w,
        h: photoFrame.h,
        d: 1,
        tex: fgHit.tex,
        emitTex: fgBlur,
        mode: 5,
        color: [1, 1, 1],
        round: 0,
        glow: 0,
        pass: -1,
        depthOnly: true,
        spec: 0,
        uvScale: coverUv.scale,
        uvOffset: coverUv.offset,
      });
      // Color FG only while focus-blur is active (drag near furniture)
      items.push({
        kind: "foreground",
        x: photoFrame.x,
        y: photoFrame.y,
        z: 0.14,
        w: photoFrame.w,
        h: photoFrame.h,
        d: 1,
        tex: fgHit.tex,
        emitTex: fgBlur,
        mode: 5,
        color: [1, 1, 1],
        round: 0,
        glow: 0,
        pass: 3,
        spec: 0,
        uvScale: coverUv.scale,
        uvOffset: coverUv.offset,
      });
    }

    Array.from(textures.keys()).forEach((key) => {
      if (key.indexOf("photo:") === 0) return;
      if (key.indexOf("fg:") === 0 || key.indexOf("fgblur:") === 0) return;
      if (!used.has(key)) {
        gl.deleteTexture(textures.get(key));
        textures.delete(key);
      }
    });
  }

  function modelOf(item) {
    if (item.kind === "panel3d") {
      return new Float32Array([
        item.sx, 0, 0, 0,
        0, item.sy, 0, 0,
        0, 0, item.sz, 0,
        item.x, item.y, item.z, 1,
      ]);
    }
    return new Float32Array([
      item.w, 0, 0, 0,
      0, item.h, 0, 0,
      0, 0, item.d || 1, 0,
      item.x, item.y, item.z, 1,
    ]);
  }

  function draw(item) {
    const model = modelOf(item);
    const mesh =
      item.kind === "panel3d" && panelMeshes[item.mesh]
        ? panelMeshes[item.mesh]
        : quad;
    gl.uniformMatrix4fv(loc.model, false, model);
    gl.uniformMatrix4fv(loc.mvp, false, mul(mul(proj, view), model));
    gl.uniform3fv(loc.color, item.color);
    gl.uniform1f(loc.mode, item.mode || 0);
    gl.uniform1f(loc.round, item.round || 0);
    gl.uniform1f(loc.glow, item.glow || 0);
    gl.uniform1f(loc.spec, item.spec || 0);
    gl.uniform1f(loc.underLit, item.underLit || 0);
    gl.uniform1f(loc.hasMap, item.tex ? 1 : 0);
    gl.uniform1f(loc.hasEmit, item.emitTex ? 1 : 0);
    gl.uniform1f(loc.fgBlur, item.kind === "foreground" ? fgFocus.amt : 0);
    gl.uniform2f(loc.blurUv, fgFocus.u, fgFocus.v);
    gl.uniform1f(loc.blurRad, fgFocus.rad);
    const uvScale = item.uvScale || [1, 1];
    const uvOffset = item.uvOffset || [0, 0];
    gl.uniform2f(loc.uvScale, uvScale[0], uvScale[1]);
    gl.uniform2f(loc.uvOffset, uvOffset[0], uvOffset[1]);
    if (item.tex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, item.tex);
    }
    if (item.emitTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, item.emitTex);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.pos);
    gl.enableVertexAttribArray(loc.pos);
    gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.nrm);
    gl.enableVertexAttribArray(loc.normal);
    gl.vertexAttribPointer(loc.normal, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uv);
    gl.enableVertexAttribArray(loc.uv);
    gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.idx);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
  }

  function render() {
    if (!gl || !canvas.clientWidth) return;
    const night = world.day ? 0 : 1;
    gl.viewport(0, 0, canvas.width, canvas.height);
    const dim = night ? 0.32 : 1;
    gl.clearColor(clearRGB[0] * dim, clearRGB[1] * dim, clearRGB[2] * dim, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniform3fv(loc.eye, eye);
    gl.uniform1f(loc.night, night);
    gl.uniform1i(loc.map, 0);
    gl.uniform1i(loc.emit, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    // Photo first (full backdrop including furniture), then FG depth so modules
    // cannot paint over the desk — without a second FG color layer (ghost source).
    items.forEach((item) => {
      if (item.pass || item.kind === "panel" || item.kind === "panel3d") return;
      draw(item);
    });
    gl.colorMask(false, false, false, false);
    items.forEach((item) => {
      if (item.pass === -1) draw(item);
    });
    gl.colorMask(true, true, true, true);
    // Opaque modules first — write depth so wall strip cannot “shine through”
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    items.forEach((item) => {
      if (item.pass) return;
      if (item.kind !== "panel" && item.kind !== "panel3d") return;
      draw(item);
    });
    // Strip wash on the wall: depth-tested + alpha blend (no additive JPEG blocks)
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.depthFunc(gl.LEQUAL);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    items.forEach((item) => {
      if (item.pass === 2) draw(item);
    });
    gl.depthFunc(gl.LESS);
    items.forEach((item) => {
      if (item.pass === 1) draw(item);
    });
    gl.depthMask(true);
    // FG color overlay only while local blur is active — otherwise photo alone shows furniture
    if (fgFocus.amt > 0.01) {
      items.forEach((item) => {
        if (item.pass === 3) draw(item);
      });
    }
    gl.disable(gl.BLEND);
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    render();
  }

  function viewSize() {
    const aspect = canvas.clientWidth / canvas.clientHeight || 1;
    const zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, world.zoom || 1));
    // Fixed camera distance — zoom by narrowing FOV (scale), not dollying.
    const fov = 2 * Math.atan(Math.tan(FOV / 2) / zoom);
    const viewH = 2 * DIST * Math.tan(fov / 2);
    return { aspect, zoom, fov, viewH, viewW: viewH * aspect };
  }

  function defaultPanY() {
    // Photos are pre-extended upward; sit near the bottom so desk/furniture stay in frame.
    const { viewH } = viewSize();
    const maxDown = Math.max(0, (photoFrame.h - viewH) * 0.5);
    return -maxDown * 0.92;
  }

  function defaultPanX() {
    return 0;
  }

  function fitPlane() {
    const { aspect, viewW, viewH } = viewSize();
    const meta = photoMeta.get(world.sceneId);
    // Clear / edge fill tracks the current zoom frustum.
    plane.w = viewW;
    plane.h = viewH;
    // True cover: pre-extended photo always fills the un-zoomed viewport.
    const baseH = 2 * DIST * Math.tan(FOV / 2);
    const baseW = baseH * aspect;
    const photoAspect = meta && meta.h ? meta.w / meta.h : 1.6;
    let w;
    let h;
    if (photoAspect > aspect) {
      // Photo wider than view — fill height, crop sides.
      h = baseH;
      w = baseH * photoAspect;
    } else {
      // Photo taller/narrower — fill width, crop top/bottom.
      w = baseW;
      h = baseW / photoAspect;
    }
    photoFrame.w = w;
    photoFrame.h = h;
    photoFrame.x = 0;
    photoFrame.y = 0;
  }

  function coverUvMap() {
    // Photo quad is photoFrame-sized in world space — full 0..1 UV.
    return { scale: [1, 1], offset: [0, 0] };
  }

  function clampPan() {
    const { viewW, viewH } = viewSize();
    const maxX = Math.max(0, (photoFrame.w - viewW) * 0.5 + 0.02);
    const contentTop = photoFrame.h * 0.5;
    const contentBot = -photoFrame.h * 0.5;
    const minY = contentBot + viewH * 0.5;
    const maxY = contentTop - viewH * 0.5;
    world.panX = Math.max(-maxX, Math.min(maxX, world.panX || 0));
    if (maxY >= minY) {
      world.panY = Math.max(minY, Math.min(maxY, world.panY || 0));
    } else {
      world.panY = 0.5 * (minY + maxY);
    }
  }

  function camera() {
    if (!canvas) return;
    world.yaw = 0;
    world.pitch = 0;
    world.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, world.zoom || 1));
    fitPlane();
    clampPan();
    const { aspect, fov } = viewSize();
    const targetX = world.panX || 0;
    const targetY = world.panY || 0;
    eye = [targetX, targetY, DIST];
    proj = perspective(fov, aspect, 0.05, 40);
    view = lookAt(eye, [targetX, targetY, 0], [0, 1, 0]);
  }

  world.init = function init(node) {
    canvas = node;
    try {
      gl = canvas.getContext("webgl", {
        alpha: false,
        antialias: true,
        depth: true,
        premultipliedAlpha: false,
        // false keeps MSAA active on more GPUs (true often drops antialias)
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
      if (!gl) return false;
      gl.getExtension("OES_standard_derivatives");
      const vs = compile(gl.VERTEX_SHADER, VERT);
      const fs = compile(gl.FRAGMENT_SHADER, FRAG);
      program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.bindAttribLocation(program, 0, "aPos");
      gl.bindAttribLocation(program, 1, "aNrm");
      gl.bindAttribLocation(program, 2, "aUv");
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program));
      }
      loc = {
        mvp: gl.getUniformLocation(program, "uMvp"),
        model: gl.getUniformLocation(program, "uModel"),
        color: gl.getUniformLocation(program, "uColor"),
        eye: gl.getUniformLocation(program, "uEye"),
        mode: gl.getUniformLocation(program, "uMode"),
        night: gl.getUniformLocation(program, "uNight"),
        round: gl.getUniformLocation(program, "uRound"),
        glow: gl.getUniformLocation(program, "uGlow"),
        spec: gl.getUniformLocation(program, "uSpec"),
        underLit: gl.getUniformLocation(program, "uUnderLit"),
        hasMap: gl.getUniformLocation(program, "uHasMap"),
        hasEmit: gl.getUniformLocation(program, "uHasEmit"),
        fgBlur: gl.getUniformLocation(program, "uFgBlur"),
        blurUv: gl.getUniformLocation(program, "uBlurUv"),
        blurRad: gl.getUniformLocation(program, "uBlurRad"),
        uvScale: gl.getUniformLocation(program, "uUvScale"),
        uvOffset: gl.getUniformLocation(program, "uUvOffset"),
        map: gl.getUniformLocation(program, "uMap"),
        emit: gl.getUniformLocation(program, "uEmit"),
        pos: 0,
        normal: 1,
        uv: 2,
      };
      quad = makeQuad();
      loadPanelMeshes();
      world.ok = true;
      ensurePhotos();
      camera();
      rebuild();
      if (!raf) frame();
      return true;
    } catch (err) {
      world.ok = false;
      return false;
    }
  };

  world.resize = function resize() {
    if (!canvas) return;
    // Supersample past devicePixelRatio for cleaner circle silhouettes
    const dpr = Math.min((window.devicePixelRatio || 1) * 1.5, 3);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    camera();
    // Plane size may change on resize; rebuild panels to match
    if (items.length) rebuild();
  };

  world.setOrbit = function setOrbit() {
    world.yaw = 0;
    world.pitch = 0;
    camera();
    if (onOrbit) onOrbit();
  };

  world.nudgeOrbit = function nudgeOrbit() {
    /* Orbit disabled — use pan/zoom instead. */
  };

  world.resetOrbit = function resetOrbit() {
    world.yaw = 0;
    world.pitch = 0;
    world.zoom = 1;
    fitPlane();
    world.panX = defaultPanX();
    world.panY = defaultPanY();
    camera();
    if (onOrbit) onOrbit();
  };

  world.onOrbit = function (fn) {
    onOrbit = fn;
  };

  world.setZoom = function setZoom(z) {
    world.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    camera();
    if (onOrbit) onOrbit();
  };

  world.nudgeZoom = function nudgeZoom(delta) {
    world.setZoom((world.zoom || 1) * (delta < 0 ? 1.1 : 1 / 1.1));
  };

  world.nudgePan = function nudgePan(dxPx, dyPx) {
    if (!canvas || canvas.clientWidth < 1) return;
    const { viewW, viewH } = viewSize();
    // Grab-pan: content follows the drag. Drag down → look higher (wall top).
    world.panX -= (dxPx / canvas.clientWidth) * viewW;
    world.panY += ((dyPx || 0) / canvas.clientHeight) * viewH;
    camera();
    if (onOrbit) onOrbit();
  };

  /** True if a wall cell's panel footprint overlaps opaque foreground furniture. */
  world.fgBlocksCell = function fgBlocksCell(key, sceneId) {
    const sid = sceneId || world.sceneId;
    const scene = MW.SCENES[sid];
    const mask = fgMasks.get(sid);
    if (!scene || !mask || !scene.wallUV) return false;
    const parts = String(key).split(",");
    const c = Number(parts[0]);
    const r = Number(parts[1]);
    if (!Number.isFinite(c) || !Number.isInteger(r)) return false;
    // Match rebuild()'s centered half-size layout. Full-grid UV centers wrongly
    // sampled the top of the wall band (lounge FG) while modules sit mid-band.
    const uv = effectiveWallUV(scene, sid);
    const space = MW.PANEL_SPACE || { H_PACK: 0.97, V_CLEAR: 0.82, MODULE_SCALE: 0.5 };
    const moduleScale = space.MODULE_SCALE == null ? 0.5 : space.MODULE_SCALE;
    const hPack = space.H_PACK == null ? 0.97 : space.H_PACK;
    const vClear = space.V_CLEAR == null ? 0.82 : space.V_CLEAR;
    const meshName = world.shape === "circle" ? "circle" : "square";
    const mesh = panelMeshes[meshName];
    const meshH = mesh && mesh.size ? mesh.size[1] || 1 : 1;
    const colW = uv.w / scene.cols;
    const hPitch = colW * moduleScale;
    const xFirst = uv.u + (uv.w - (scene.cols - 1) * hPitch) * 0.5;
    let vPitch = colW * hPack * moduleScale * meshH * vClear;
    const maxStack = uv.h * 0.92;
    if (scene.rows > 1 && vPitch * (scene.rows - 1) > maxStack) {
      vPitch = maxStack / (scene.rows - 1);
    }
    const stackH = Math.max(0, (scene.rows - 1) * vPitch);
    const yTop = uv.v + (uv.h - stackH) * 0.5;
    const cx = xFirst + c * hPitch;
    const cy = yTop + r * vPitch;
    const half = colW * hPack * moduleScale * 0.52;
    const hw = half;
    const hh = half * meshH;
    const u0 = Math.max(0, cx - hw);
    const u1 = Math.min(1, cx + hw);
    const v0 = Math.max(0, cy - hh);
    const v1 = Math.min(1, cy + hh);
    const x0 = Math.floor(u0 * (mask.w - 1));
    const x1 = Math.ceil(u1 * (mask.w - 1));
    const y0 = Math.floor(v0 * (mask.h - 1));
    const y1 = Math.ceil(v1 * (mask.h - 1));
    let hits = 0;
    let samples = 0;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        samples += 1;
        if (mask.data[y * mask.w + x]) hits += 1;
      }
    }
    // Ignore stray single-pixel matte leaks in the FG cutout
    return samples > 0 && hits / samples > 0.04;
  };

  world.sync = function sync(opts) {
    const prev = world.sceneId;
    world.day = opts.day !== false;
    world.stripLight = !!opts.stripLight;
    world.stripIntensity = Math.max(
      0.15,
      Math.min(1, typeof opts.stripIntensity === "number" ? opts.stripIntensity : 1)
    );
    world.sceneId = opts.scene;
    world.shape = opts.shape === "circle" ? "circle" : "square";
    world.tiles = opts.tiles || [];
    world.selected = opts.selected || {};
    if (!world.ok) return;
    if (prev !== world.sceneId) {
      world.yaw = 0;
      world.pitch = 0;
      world.zoom = 1;
      applyClearFromMeta();
      ensurePhotos();
      fitPlane();
      world.panX = defaultPanX();
      world.panY = defaultPanY();
    }
    const sig = [
      world.sceneId,
      world.shape,
      JSON.stringify(world.tiles),
      JSON.stringify(world.selected),
      world.stripLight ? 1 : 0,
      world.stripIntensity.toFixed(2),
      photoTex.has(world.sceneId) ? 1 : 0,
      fgTex.has(world.sceneId) ? 1 : 0,
      plane.w.toFixed(3),
      plane.h.toFixed(3),
      photoFrame.w.toFixed(3),
      photoFrame.h.toFixed(3),
      (world.zoom || 1).toFixed(3),
      (world.panX || 0).toFixed(3),
      (world.panY || 0).toFixed(3),
      MW.photosReady ? (MW.photosReady() ? 1 : 0) : 0,
    ].join("~");
    camera();
    if (sig !== world.sig) {
      world.sig = sig;
      rebuild();
    }
  };

  world.photoUvFromScreen = function photoUvFromScreen(sx, sy) {
    if (!canvas || !proj || !view) return { u: 0.5, v: 0.7 };
    // Unproject screen point onto the photo plane z=0
    const ndcX = (sx / Math.max(1, canvas.clientWidth)) * 2 - 1;
    const ndcY = 1 - (sy / Math.max(1, canvas.clientHeight)) * 2;
    const { viewW, viewH } = viewSize();
    const worldX = (world.panX || 0) + ndcX * viewW * 0.5;
    const worldY = (world.panY || 0) + ndcY * viewH * 0.5;
    const u = (worldX - (photoFrame.x - photoFrame.w * 0.5)) / Math.max(photoFrame.w, 1e-6);
    const v = (photoFrame.y + photoFrame.h * 0.5 - worldY) / Math.max(photoFrame.h, 1e-6);
    return {
      u: Math.max(0, Math.min(1, u)),
      v: Math.max(0, Math.min(1, v)),
    };
  };

  world.setFgFocus = function setFgFocus(sx, sy, amount) {
    if (amount == null || amount <= 0 || sx == null) {
      fgFocus.amt = 0;
      return;
    }
    const uv = world.photoUvFromScreen(sx, sy);
    fgFocus.amt = Math.max(0, Math.min(1, amount));
    fgFocus.u = uv.u;
    // Quad maps plane top → texture v=0 (image top), matching screen v.
    fgFocus.v = uv.v;
    fgFocus.rad = 0.26;
  };

  world.wallRect = function wallRect() {
    const scene = MW.SCENES[world.sceneId];
    if (!scene || !proj || !view || !canvas.clientWidth) return null;
    const wall = wallWorldRect(scene);
    const mvp = mul(proj, view);
    function project(x, y, z) {
      const clipX = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
      const clipY = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
      const clipW = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
      const inv = 1 / clipW;
      return {
        x: (clipX * inv * 0.5 + 0.5) * canvas.clientWidth,
        y: (1 - (clipY * inv * 0.5 + 0.5)) * canvas.clientHeight,
      };
    }
    const pts = [
      project(wall.x, wall.y, 0.02),
      project(wall.x + wall.w, wall.y, 0.02),
      project(wall.x, wall.y + wall.h, 0.02),
      project(wall.x + wall.w, wall.y + wall.h, 0.02),
    ];
    let minX = pts[0].x;
    let maxX = pts[0].x;
    let minY = pts[0].y;
    let maxY = pts[0].y;
    pts.forEach((p) => {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    });
    return {
      left: minX,
      top: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  };
})();
