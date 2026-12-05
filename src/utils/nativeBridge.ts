import { ElectronAPI, FileMetadata } from '../types';
import { createStubAPI } from './createStubAPI';

export const isAndroid = __IS_ANDROID__;
export const isElectron = __IS_DESKTOP__;
export const isNative = isAndroid || isElectron;

function wrapAndroidBridge(): ElectronAPI | null {
  const bridge = window.SoloBridge;
  if (!bridge) return null;

  const parseJson = (json: string) => {
    try {
      return JSON.parse(json);
    } catch {
      return { success: false, error: 'Failed to parse bridge response' };
    }
  };

  return {
    selectFolder: () => {
      return new Promise((resolve) => {
        window.__soloSelectFolderCallback = (resultJson: string) => {
          resolve(parseJson(resultJson));
          delete window.__soloSelectFolderCallback;
        };
        bridge.selectFolder();
      });
    },
    getDataFolder: () => Promise.resolve(parseJson(bridge.getDataFolder())),
    selectParentFolder: () => Promise.resolve({ success: false, error: 'Not supported on Android' }),
    openFile: (relativePath: string) => Promise.resolve(parseJson(bridge.openFile(relativePath))),
    updateFile: (relativePath: string, content: string) =>
      Promise.resolve(parseJson(bridge.updateFile(relativePath, content))),
    updateMetadata: (relativePath: string, metadata: FileMetadata) =>
      Promise.resolve(parseJson(bridge.updateMetadata(relativePath, JSON.stringify(metadata, null, 2)))),
    readStructure: () => Promise.resolve(parseJson(bridge.readStructure())),
    scanAllTags: () => Promise.resolve(parseJson(bridge.scanAllTags())),
    toggleZenMode: (enable: boolean) => Promise.resolve(parseJson(bridge.toggleZenMode(enable))),
    getZenMode: () => Promise.resolve({ success: true, isZenMode: false }),
    search: (searchString?: string, tags?: string[]) =>
      Promise.resolve(parseJson(bridge.search(searchString || '', JSON.stringify(tags || [])))),
    createNotebook: (parentPath: string, name: string) =>
      Promise.resolve(parseJson(bridge.createNotebook(parentPath, name))),
    createNote: (parentPath: string, name: string) =>
      Promise.resolve(parseJson(bridge.createNote(parentPath, name))),
    deleteNote: (relativePath: string) =>
      Promise.resolve(parseJson(bridge.deleteNote(relativePath))),
    deleteNotebook: (relativePath: string) =>
      Promise.resolve(parseJson(bridge.deleteNotebook(relativePath))),
    renameNote: (relativePath: string, newName: string) =>
      Promise.resolve(parseJson(bridge.renameNote(relativePath, newName))),
    moveNote: (relativePath: string, targetNotebookPath: string) =>
      bridge.moveNote
        ? Promise.resolve(parseJson(bridge.moveNote(relativePath, targetNotebookPath)))
        : Promise.resolve({ success: false, error: 'Not supported on this Android client' }),
    renameNotebook: (relativePath: string, newName: string) =>
      Promise.resolve(parseJson(bridge.renameNotebook(relativePath, newName))),
    selectFile: () => Promise.resolve({ success: false, error: 'Not supported on Android' }),
    getDigikamTags: (dbPath: string) => Promise.resolve(parseJson(bridge.getDigikamTags(dbPath))),
    getDigikamImagesByTag: (dbPath: string, tagId: number, limit: number = 10) =>
      Promise.resolve(parseJson(bridge.getDigikamImagesByTag(dbPath, tagId, limit))),
    selectDigikamFolder: () => new Promise(resolve => {
      window.__soloSelectDigikamFolderCallback = (resultJson: string) => {
        delete window.__soloSelectDigikamFolderCallback;
        resolve(parseJson(resultJson));
      };
      bridge.selectDigikamFolder();
    }),
    is9x15Available: () => Promise.resolve(parseJson(bridge.isNineByFifteenAvailable())),
    pick9x15Photos: () => new Promise(resolve => {
      window.__solo9x15PickerCallback = (resultJson: string) => {
        delete window.__solo9x15PickerCallback;
        resolve(parseJson(resultJson));
      };
      bridge.pickNineByFifteenPhotos();
    }),
    pickImagesForAttach: () => new Promise(resolve => {
      window.__soloAttachImagesCallback = (resultJson: string) => {
        delete window.__soloAttachImagesCallback;
        resolve(parseJson(resultJson));
      };
      bridge.pickImagesForAttach();
    }),
    exportFile: () => Promise.resolve({ success: false, error: 'Export is not supported on Android' }),
    selectExportCoverImage: () => Promise.resolve({ success: false, error: 'Export is not supported on Android' }),
    readImage: () => Promise.resolve({ success: false, error: 'Not supported on Android' }),
    uploadImage: (imageData: string, fileName: string) =>
      Promise.resolve(parseJson(bridge.uploadImage(imageData, fileName))),
    uploadAudio: (base64Data: string, fileName: string) =>
      Promise.resolve(parseJson(bridge.uploadAudio(base64Data, fileName))),
    uploadVideo: (base64Data: string, fileName: string) =>
      Promise.resolve(parseJson(bridge.uploadVideo(base64Data, fileName))),
    deleteAsset: (url: string) =>
      Promise.resolve(parseJson(bridge.deleteAsset(url))),
    transcribeAudio: (fileName: string) =>
      Promise.resolve(parseJson(bridge.transcribeAudio(fileName))),
    transcribeVideo: (fileName: string) =>
      Promise.resolve(parseJson(bridge.transcribeVideo(fileName))),
    startRecording: () =>
      Promise.resolve(parseJson(bridge.startRecording())),
    stopRecording: () =>
      Promise.resolve(parseJson(bridge.stopRecording())),
    pauseRecording: () =>
      Promise.resolve(parseJson(bridge.pauseRecording())),
    resumeRecording: () =>
      Promise.resolve(parseJson(bridge.resumeRecording())),
    startVideoRecording: () =>
      Promise.resolve(parseJson(bridge.startVideoRecording())),
    stopVideoRecording: () =>
      Promise.resolve(parseJson(bridge.stopVideoRecording())),
    pauseVideoRecording: () =>
      Promise.resolve(parseJson(bridge.pauseVideoRecording())),
    resumeVideoRecording: () =>
      Promise.resolve(parseJson(bridge.resumeVideoRecording())),
    openPdfFile: (relativePath: string) =>
      Promise.resolve(parseJson(bridge.openPdfFile(relativePath))),
    fetchUrl: (url: string) =>
      Promise.resolve(parseJson(bridge.fetchUrl(url))),
  } as ElectronAPI;
}

let cachedAPI: ElectronAPI | null | undefined;

export function getNativeAPI(): ElectronAPI | null {
  if (cachedAPI !== undefined) return cachedAPI;

  if (__IS_PACKAGED__) {
    cachedAPI = createStubAPI();
  } else if (window.electronAPI) {
    cachedAPI = window.electronAPI;
  } else if (window.SoloBridge) {
    cachedAPI = wrapAndroidBridge();
  } else {
    cachedAPI = null;
  }
  return cachedAPI;
}
