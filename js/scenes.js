/* Scene metadata. wallUV is in photo space: u/v 0..1, origin top-left. */
var MW = (window.MW = window.MW || {});

MW.SCENES = {
  desk: {
    name: "Scene 1",
    blurb: "Scroll to zoom · drag to pan · modules stay clear of furniture",
    cols: 4,
    rows: 3,
    photo: "assets/ref-desk.jpg?v=88",
    foreground: "assets/fg-desk.png?v=88",
    foregroundBlur: "assets/fg-desk-blur.png?v=88",
    // Empty wall band in the pre-extended photo (above the desk)
    wallUV: { u: 0.18, v: 0.52, w: 0.64, h: 0.19 },
  },
  lounge: {
    name: "Scene 2",
    blurb: "Scroll to zoom · drag to pan · modules stay clear of furniture",
    cols: 4,
    rows: 3,
    photo: "assets/ref-lounge.jpg?v=88",
    foreground: "assets/fg-lounge.png?v=88",
    foregroundBlur: "assets/fg-lounge-blur.png?v=88",
    // Empty wall band in the pre-extended photo (above the chair)
    wallUV: { u: 0.18, v: 0.52, w: 0.64, h: 0.19 },
  },
};

/* Top-level materials; colors[] are finish variants of that material. */
MW.MATERIALS = {
  bone: {
    name: "Natural",
    colors: {
      bone: { name: "Natural", hex: "#f2ebde", src: "assets/mat-bone.jpg" },
      sand: { name: "Sand", hex: "#e5daca", src: "assets/mat-sand.jpg" },
      wheat: { name: "Wheat", hex: "#e6bf84", src: "assets/mat-wheat.jpg" },
    },
  },
  chalk: {
    name: "Smooth",
    colors: {
      chalk: { name: "Smooth", hex: "#f0f0f0", src: "assets/mat-chalk.jpg" },
      mist: { name: "Mist", hex: "#c8c8c6", src: "assets/mat-chalk-mist.jpg" },
      sage: { name: "Sage", hex: "#aeb9a6", src: "assets/mat-chalk-sage.jpg" },
      blush: { name: "Blush", hex: "#d6b8b3", src: "assets/mat-chalk-blush.jpg" },
    },
  },
};

MW.colorEntries = function colorEntries() {
  const out = [];
  Object.keys(MW.MATERIALS).forEach((matId) => {
    const mat = MW.MATERIALS[matId];
    Object.keys(mat.colors || {}).forEach((colorId) => {
      const c = mat.colors[colorId];
      out.push({ id: colorId, material: matId, name: c.name, hex: c.hex, src: c.src });
    });
  });
  return out;
};

MW.colorOf = function colorOf(id) {
  const entries = MW.colorEntries();
  return entries.find((c) => c.id === id) || entries[0];
};

MW.materialOfColor = function materialOfColor(colorId) {
  const hit = MW.colorOf(colorId);
  return hit ? hit.material : Object.keys(MW.MATERIALS)[0];
};
