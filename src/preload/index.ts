import { contextBridge, ipcRenderer } from "electron";
import type { Api } from "./index.d";

const api: Api = {
  send: (decision) => ipcRenderer.invoke("decision:send", decision),
  sendPlanDecision: (req) => ipcRenderer.invoke("card:send-plan", req),
  sendReportDecision: (req) => ipcRenderer.invoke("card:send-report", req),
  heldCardIds: () => ipcRenderer.invoke("card:held"),
  noLiveCards: () => ipcRenderer.invoke("card:no-live"),
  planMarkdown: (cardId) => ipcRenderer.invoke("card:plan-markdown", cardId),
  copyReply: (cardId, openWarp = false) => ipcRenderer.invoke("reply:copy", cardId, openWarp),
  answerBlock: (req) => ipcRenderer.invoke("session:answer-block", req),
  contextTail: (sessionId) => ipcRenderer.invoke("session:context-tail", sessionId),
  ask: (req) => ipcRenderer.invoke("session:ask", req),
  copyGoAndOpenWarp: () => ipcRenderer.invoke("decision:copy-go-open-warp"),
  listSessions: () => ipcRenderer.invoke("sessions:list"),
  onSessionsChanged: (cb) => {
    const handler = (_e: unknown, list: Parameters<typeof cb>[0]) => cb(list);
    ipcRenderer.on("sessions:changed", handler);
    return () => ipcRenderer.removeListener("sessions:changed", handler);
  },
};

contextBridge.exposeInMainWorld("api", api);
