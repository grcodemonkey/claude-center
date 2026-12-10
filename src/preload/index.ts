import { contextBridge } from "electron";
import type { Api } from "./index.d";

const api: Api = {};

contextBridge.exposeInMainWorld("api", api);
