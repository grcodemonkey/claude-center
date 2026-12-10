import { app, BrowserWindow, clipboard, ipcMain, shell } from "electron";
import { join } from "node:path";
import { answerBlock, askSession, pruneAttachments, sendForSession, type BlockAnswers, type DecisionRequest, type TurnAsk } from "./decision-sender";
import { unsentCardCount } from "./card-count";
import { copyLineFor, heldCardIds, releaseHeld, sentCardIds, sendPlanDecision, sendReportDecision, type PlanDecisionRequest, type ReportDecisionRequest } from "./card-sender";
import { contextTailFor, listNoLiveSessionCards, listSessions, watchSessions } from "./session-reader";
import { isReportCard, type PlanCard } from "./session-types";
import { planMarkdownFor } from "./work-list-reader";

export const mainWindowOptions = {
  title: "Claude Center",
  width: 1100,
  height: 720,
  webPreferences: {
    preload: join(__dirname, "../preload/index.js"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  },
};

function createWindow(): void {
  const win = new BrowserWindow(mainWindowOptions);
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, "../renderer/index.html"));
  // The preload gives window.api to any page in this window, so it never loads another page.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https:")) shell.openExternal(url).catch(() => {}); // no browser: nothing to do
    return { action: "deny" };
  });
}

let stopWatching: (() => void) | undefined;

app.setName("Claude Center"); // dev runs the stock Electron binary, which is named "Electron"

app.whenReady().then(() => {
  if (!app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), "build", "icon.png")); // packaged: electron-builder sets the icon
  void pruneAttachments(); // deletes Attachments older than 7 days; never throws
  ipcMain.handle("decision:send", (_e, req: DecisionRequest) => sendForSession(req, listSessions()));
  ipcMain.handle("card:send-plan", (_e, req: PlanDecisionRequest) => sendPlanDecision(req, listSessions(), undefined, undefined, () => listSessions()));
  ipcMain.handle("card:send-report", (_e, req: ReportDecisionRequest) => sendReportDecision(req, listSessions(), undefined, () => listSessions()));
  ipcMain.handle("card:held", () => heldCardIds());
  ipcMain.handle("card:no-live", () => listNoLiveSessionCards(listSessions()));
  ipcMain.handle("card:plan-markdown", (_e, cardId: unknown) => {
    if (typeof cardId !== "string") return null;
    const views = listSessions();
    return planMarkdownFor([...views.flatMap((v) => v.planCards), ...listNoLiveSessionCards(views).filter((c): c is PlanCard => !isReportCard(c))], cardId); // main finds the path; none comes from the renderer
  });
  ipcMain.handle("reply:copy", async (_e, cardId: unknown, openWarp: unknown) => {
    if (typeof cardId !== "string") throw new Error("bad card id");
    const views = listSessions();
    const line = copyLineFor(cardId, views, listNoLiveSessionCards(views)); // main builds the line; the renderer sends only an id
    if (line === null) return false;
    clipboard.writeText(line);
    if (openWarp === true) {
      const err = await shell.openPath("/Applications/Warp.app"); // same fixed path as above
      if (err) throw new Error(err);
    }
    return true;
  });
  ipcMain.handle("session:answer-block", (_e, req: BlockAnswers) => answerBlock(req, listSessions()));
  ipcMain.handle("session:context-tail", (_e, sessionId: unknown) => contextTailFor(sessionId, listSessions()));
  ipcMain.handle("session:ask", (_e, req: TurnAsk) => askSession(req, listSessions()));
  // shortcut: fixed Warp path, upgrade to a bundle-id lookup if Warp lives elsewhere.
  ipcMain.handle("decision:copy-go-open-warp", async () => {
    clipboard.writeText("go");
    const err = await shell.openPath("/Applications/Warp.app"); // returns an error string, never throws
    if (err) throw new Error(err);
  });
  ipcMain.handle("sessions:list", () => listSessions());
  stopWatching = watchSessions((list) => {
    releaseHeld(list); // send held Wake messages of Sessions that left busy; drop those of gone Cards
    // Badge = Cards not yet sent (sent and held Plan cards are decided). 0 clears it.
    app.setBadgeCount(unsentCardCount(list, new Set([...heldCardIds(), ...sentCardIds()])));
    BrowserWindow.getAllWindows().forEach((w) => w.webContents.send("sessions:changed", list));
  });
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => stopWatching?.());
