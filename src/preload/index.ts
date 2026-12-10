import { contextBridge, ipcRenderer } from "electron";
import type { Api } from "./index.d";

const api: Api = {
  send: (decision) => ipcRenderer.invoke("decision:send", decision),
  copyGoAndOpenWarp: () => ipcRenderer.invoke("decision:copy-go-open-warp"),
};

contextBridge.exposeInMainWorld("api", api);
