import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("cnpaper", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (settings: unknown) => ipcRenderer.invoke("settings:save", settings),
  pickPdf: () => ipcRenderer.invoke("dialog:pickPdf"),
  pickDir: () => ipcRenderer.invoke("dialog:pickDir"),
  getDroppedFilePath: (file: File) => webUtils.getPathForFile(file),
  startTasks: (paths: string[], options?: unknown) => ipcRenderer.invoke("tasks:start", paths, options),
  cancelTask: (taskId: string) => ipcRenderer.invoke("tasks:cancel", taskId),
  openPath: (path: string) => ipcRenderer.invoke("shell:openPath", path),
  copyText: (text: string) => ipcRenderer.invoke("clipboard:writeText", text),
  compareTranslations: (text: string) => ipcRenderer.invoke("translate:compare", text),
  listHistory: () => ipcRenderer.invoke("history:list"),
  queryRag: (request: unknown) => ipcRenderer.invoke("rag:query", request),
  listExportArtifacts: () => ipcRenderer.invoke("exports:list"),
  auditPrivacy: () => ipcRenderer.invoke("privacy:audit"),
  requestOcrRegionRerun: (request: unknown) => ipcRenderer.invoke("ocr:rerunRegion", request),
  listProjects: () => ipcRenderer.invoke("projects:list"),
  createProject: (request: unknown) => ipcRenderer.invoke("projects:create", request),
  getProjectDashboard: (projectId?: string) => ipcRenderer.invoke("projects:dashboard", projectId),
  listProjectRecommendations: (projectId?: string) => ipcRenderer.invoke("projects:recommendations", projectId),
  onTaskEvent: (callback: (event: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
    ipcRenderer.on("task:event", listener);
    return () => ipcRenderer.removeListener("task:event", listener);
  },
});
