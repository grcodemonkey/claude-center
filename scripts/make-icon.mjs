/* global console, Buffer -- Node script run by Electron */
// Renders build/icon.svg to build/icon.png (1024×1024, transparent). Run with `npm run icon`.
// Electron renders it, because Quick Look fills the transparent corners with white.
import { app, BrowserWindow } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SIZE = 1024;
const TILE = 824; // the macOS icon grid: the tile is about 80% of the canvas
const IMG = Math.round(TILE / 0.92); // the tile fills 92 of the SVG's 100 viewBox units
const dir = join(import.meta.dirname, "..", "build");
const svg = readFileSync(join(dir, "icon.svg"), "utf8");
const html = `<!doctype html><style>html,body{margin:0;background:transparent}
img{position:absolute;left:${(SIZE - IMG) / 2}px;top:${(SIZE - IMG) / 2}px;width:${IMG}px;height:${IMG}px}</style>
<img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}">`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    webPreferences: { offscreen: true },
  });
  win.webContents.setFrameRate(1);
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  const png = (await win.webContents.capturePage()).resize({ width: SIZE, height: SIZE, quality: "best" }).toPNG();
  writeFileSync(join(dir, "icon.png"), png);
  console.log(`wrote build/icon.png (${png.length} bytes)`);
  app.quit();
});
