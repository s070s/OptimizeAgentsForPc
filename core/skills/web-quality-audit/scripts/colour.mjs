// Colour helpers that run inside the page (install with context.addInitScript(colourTools)); shared by
// contrast-scan and preview-css so both report the same ratio for the same text.
// Any CSS colour Chrome can paint (#hex, rgb(), named, oklch(), oklab(), color(), color-mix()) is converted by
// painting it on a 2-pixel canvas over white and over black and reading the pixels back: Chrome's computed styles
// return modern colours as written (e.g. "oklch(0.55 0.02 260)"), so parsing the string as rgb() would be wrong.
export function colourTools() {
  let context = null;
  const toRgb = (colour) => {
    if (!colour || colour === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    if (!context) { const canvas = document.createElement("canvas"); canvas.width = 2; canvas.height = 1; context = canvas.getContext("2d", { willReadFrequently: true }); }
    context.fillStyle = "#010203"; context.fillStyle = colour;
    if (context.fillStyle === "#010203" && !/^#010203$/i.test(colour.trim())) return null; // not a colour
    const paint = context.fillStyle;
    context.clearRect(0, 0, 2, 1);
    context.fillStyle = "#fff"; context.fillRect(0, 0, 1, 1); context.fillStyle = "#000"; context.fillRect(1, 0, 1, 1);
    context.fillStyle = paint; context.fillRect(0, 0, 2, 1);
    const d = context.getImageData(0, 0, 2, 1).data; // [over white rgba, over black rgba]
    const a = Math.max(0, Math.min(1, 1 - ((d[0] - d[4]) + (d[1] - d[5]) + (d[2] - d[6])) / (3 * 255)));
    if (a < 0.004) return { r: 0, g: 0, b: 0, a: 0 };
    const channel = (value) => Math.max(0, Math.min(255, value / a));
    return { r: channel(d[4]), g: channel(d[5]), b: channel(d[6]), a };
  };
  const blend = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const linear = (value) => { value /= 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
  const luminance = (c) => 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
  const ratio = (one, two) => { const [high, low] = [luminance(one), luminance(two)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };
  const hex = (c) => "#" + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  // Opacity below 1 (the element's and every ancestor's) fades what is painted: text at opacity .7 is measured faded.
  const opacityOf = (element) => { let product = 1; for (let node = element; node; node = node.parentElement) product *= Number(getComputedStyle(node).opacity); return product; };
  // What the user sees for the element's text: { text, background } as opaque colours, or null when the text colour
  // is not a colour. CSS opacity fades a node's whole group (its text and its own background together) over what lies
  // behind it, so: first the backgrounds of the stack blended over white with no opacity ("inside" each node), then
  // from the element up to the root every node with opacity below 1 mixes the text and the background with what
  // lies behind that node. A photo or gradient anywhere in the stack makes the background unknowable: background null
  // (the caller counts it as "not judged").
  const paintOf = (element) => {
    const chain = [];
    for (let node = element; node; node = node.parentElement) chain.unshift(node);
    const white = { r: 255, g: 255, b: 255, a: 1 };
    const inside = []; let known = true;
    for (const node of chain) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") known = false;
      const colour = toRgb(style.backgroundColor);
      const behind = inside.length ? inside[inside.length - 1] : white;
      inside.push(colour && colour.a > 0 ? blend(colour, behind) : behind);
    }
    const textColour = toRgb(getComputedStyle(element).color);
    if (!textColour) return null;
    const mix = (colour, behind, amount) => ({ r: colour.r * amount + behind.r * (1 - amount), g: colour.g * amount + behind.g * (1 - amount), b: colour.b * amount + behind.b * (1 - amount), a: 1 });
    let text = blend(textColour, inside[inside.length - 1]);
    let background = inside[inside.length - 1];
    for (let index = chain.length - 1; index >= 0; index--) {
      const amount = Number(getComputedStyle(chain[index]).opacity);
      if (amount >= 1) continue;
      const behind = index ? inside[index - 1] : white;
      text = mix(text, behind, amount); background = mix(background, behind, amount);
    }
    return { text, background: known ? background : null };
  };
  window.__colour = { toRgb, blend, luminance, ratio, hex, opacityOf, paintOf };
}
