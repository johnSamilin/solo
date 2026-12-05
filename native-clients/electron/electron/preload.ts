import { contextBridge, ipcRenderer, webUtils } from 'electron';

interface FileMetadata {
  id: string;
  tags: string[];
  date: string;
  theme?: string;
}

interface ApiResponse<T = unknown> {
  success: boolean;
  error?: string;
  data?: T;
}

const api = {
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getDataFolder: () => ipcRenderer.invoke('get-data-folder'),
  selectParentFolder: () => ipcRenderer.invoke('select-parent-folder'),
  selectFile: (filters?: { name: string; extensions: string[] }[]) => ipcRenderer.invoke('select-file', filters),
  openFile: (relativePath: string) => ipcRenderer.invoke('open-file', relativePath),
  updateFile: (relativePath: string, content: string) =>
    ipcRenderer.invoke('update-file', relativePath, content),
  updateMetadata: (relativePath: string, metadata: FileMetadata) =>
    ipcRenderer.invoke('update-metadata', relativePath, metadata),
  readStructure: () => ipcRenderer.invoke('read-structure'),
  scanAllTags: () => ipcRenderer.invoke('scan-all-tags'),
  toggleZenMode: (enable: boolean) => ipcRenderer.invoke('toggle-zen-mode', enable),
  getZenMode: () => ipcRenderer.invoke('get-zen-mode'),
  search: (searchString?: string, tags?: string[]) => ipcRenderer.invoke('search', searchString, tags),
  createNotebook: (parentPath: string, name: string) => ipcRenderer.invoke('create-notebook', parentPath, name),
  createNote: (parentPath: string, name: string) => ipcRenderer.invoke('create-note', parentPath, name),
  deleteNote: (relativePath: string) => ipcRenderer.invoke('delete-note', relativePath),
  deleteNotebook: (relativePath: string) => ipcRenderer.invoke('delete-notebook', relativePath),
  renameNote: (relativePath: string, newName: string) => ipcRenderer.invoke('rename-note', relativePath, newName),
  moveNote: (relativePath: string, targetNotebookPath: string) => ipcRenderer.invoke('move-note', relativePath, targetNotebookPath),
  renameNotebook: (relativePath: string, newName: string) => ipcRenderer.invoke('rename-notebook', relativePath, newName),
  uploadImage: (imageData: string, fileName: string) => ipcRenderer.invoke('upload-image', imageData, fileName),
  uploadAudio: (audioData: string, fileName: string) => ipcRenderer.invoke('upload-audio', audioData, fileName),
  uploadVideo: (videoData: string, fileName: string) => ipcRenderer.invoke('upload-video', videoData, fileName),
  deleteAsset: (url: string) => ipcRenderer.invoke('delete-asset', url),
  transcribeAudio: (fileName: string) => ipcRenderer.invoke('transcribe-audio', fileName),
  startRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  stopRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  pauseRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  resumeRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  startVideoRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  stopVideoRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  pauseVideoRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  resumeVideoRecording: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  transcribeVideo: () => Promise.resolve({ success: false, error: 'Not supported on desktop' }),
  getPathForFile: (file: unknown) => webUtils.getPathForFile(file as File),
  attachImages: (dbPath: string, absolutePaths: string[]) => ipcRenderer.invoke('attach-images', dbPath, absolutePaths),
  getDigikamTags: (dbPath: string) => ipcRenderer.invoke('get-digikam-tags', dbPath),
  getDigikamImagesByTag: (dbPath: string, tagId: number, limit?: number) => ipcRenderer.invoke('get-digikam-images-by-tag', dbPath, tagId, limit),
  openPdfFile: (relativePath: string) => ipcRenderer.invoke('open-pdf-file', relativePath),
  exportFile: (request: unknown) => ipcRenderer.invoke('export-file', request),
  selectExportCoverImage: () => ipcRenderer.invoke('select-export-cover-image'),
  readImage: (url: string) => ipcRenderer.invoke('read-image', url),
  fetchUrl: (url: string) => ipcRenderer.invoke('fetch-url', url),
  openLogFile: () => ipcRenderer.invoke('open-log-file'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onUpdateStatus: (callback: (event: any, data: any) => void) => {
    const listener = (_: any, data: any) => callback(_, data);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  reindexAll: () => ipcRenderer.invoke('reindex-all'),
  reindexNote: (relativePath: string) => ipcRenderer.invoke('reindex-note', relativePath),
  onReindexProgress: (callback: (data: { processed: number; total: number }) => void) => {
    const listener = (_: any, data: { processed: number; total: number }) => callback(data);
    ipcRenderer.on('reindex-progress', listener);
    return () => ipcRenderer.removeListener('reindex-progress', listener);
  },
  searchSemantic: (queryText?: string, tagsExpr?: string) => ipcRenderer.invoke('search-semantic', queryText, tagsExpr),
};

contextBridge.exposeInMainWorld('electronAPI', api);

export type ElectronAPI = typeof api;
