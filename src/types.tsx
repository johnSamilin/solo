import { Editor } from "@tiptap/react";

export interface TagNode {
  id: string;
  name: string;
  path: string;
  children: TagNode[];
  isChecked: boolean;
  isExpanded: boolean;
}

export type NoteFileType = 'html' | 'pdf';

export type ExportFormat = 'pdf' | 'epub';

export interface ExportHeaderFooter {
  enabled: boolean;
  header: string;
  footer: string;
  pageNumberPosition: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
}

export interface ExportCover {
  enabled: boolean;
  title: string;
  author: string;
  imageData?: string;
  imageMediaType?: 'image/jpeg' | 'image/png' | 'image/webp';
}

export interface SavedSearchExportProfile {
  format: ExportFormat;
  autoExport: boolean;
  outputPath?: string;
  title: string;
  author: string;
  includeTableOfContents: boolean;
  cover: ExportCover;
  headerFooter: ExportHeaderFooter;
  pageSize: 'A4' | 'Letter';
}

export interface SavedFilter {
  id: string;
  label: string;
  searchQuery: string;
  tagFilters: { path: string; operator: 'AND' | 'OR' | 'NOT' }[];
  showOnlyEmptyNotes: boolean;
  extendedSearch?: boolean;
  relevanceThreshold?: number;
  /** Current tag input for manual export; not stored in saved filters. */
  tagInputValue?: string;
  exportProfile?: SavedSearchExportProfile;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  createdAt: Date;
  updatedAt?: string;
  tags: string[];
  notebookId: string | null;
  theme?: string;
  filePath?: string;
  path?: string;
  cssPath?: string;
  fileType: NoteFileType;
  isLoaded: boolean;
  paragraphTags: string[];
  /** Transient paragraph positions from semantic search (not persisted). */
  semanticParagraphIndices?: number[];
  sourceUrl?: string;
}

export interface Notebook {
  id: string;
  name: string;
  parentId: string | null;
  isExpanded: boolean;
  path?: string;
}

export interface TypographySettings {
  editorFontFamily: string;
  editorFontSize: string;
  editorLineHeight: string;
  titleFontFamily: string;
  titleFontSize: string;
  sidebarFontFamily: string;
  sidebarFontSize: string;
  pageMargins: string;
  paragraphSpacing: string;
  enableDropCaps: boolean;
  dropCapSize: string;
  dropCapLineHeight: string;
  maxEditorWidth: string;
  sidebarPinned: boolean;
  typewriterSound: string;
  autoZenMode: boolean;
}


export interface Toast {
  message: string;
  type: 'success' | 'error';
}


export interface Bridge {
  loadFromStorage: (key: string) => Promise<any>;
  saveToStorage: (key: string, data: any) => Promise<boolean>;
  openExternal: (url: string) => Promise<void>;
}

export interface FileMetadata {
  id: string;
  tags: string[];
  createdAt: string;
  updatedAt?: string;
  theme?: string;
  paragraphTags?: string[];
  sourceUrl?: string;
}

export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children?: FileNode[];
  metadata?: FileMetadata;
  cssPath?: string;
}

export interface ElectronAPI {
  selectFolder: () => Promise<{ success: boolean; path?: string; error?: string }>;
  getDataFolder: () => Promise<{ success: boolean; path?: string | null }>;
  selectParentFolder: () => Promise<{ success: boolean; path?: string; error?: string }>;
  openFile: (relativePath: string) => Promise<{ success: boolean; content?: string; error?: string }>;
  updateFile: (relativePath: string, content: string) => Promise<{ success: boolean; error?: string }>;
  updateMetadata: (relativePath: string, metadata: FileMetadata) => Promise<{ success: boolean; path?: string; error?: string }>;
  readStructure: () => Promise<{ success: boolean; structure?: FileNode[]; error?: string }>;
  scanAllTags: () => Promise<{ success: boolean; tags?: string[]; error?: string }>;
  toggleZenMode: (enable: boolean) => Promise<{ success: boolean; isZenMode?: boolean; error?: string }>;
  getZenMode: () => Promise<{ success: boolean; isZenMode?: boolean; error?: string }>;
  search: (searchString?: string, tags?: string[]) => Promise<{ success: boolean; results?: any[]; error?: string }>;
  searchSemantic?: (queryText?: string, tagsExpr?: string) => Promise<{ success: boolean; result?: SemanticSearchResponse; error?: string }>;
  createNotebook: (parentPath: string, name: string) => Promise<{ success: boolean; path?: string; error?: string }>;
  createNote: (parentPath: string, name: string) => Promise<{ success: boolean; htmlPath?: string; jsonPath?: string; error?: string, id: string }>;
  deleteNote: (relativePath: string) => Promise<{ success: boolean; error?: string }>;
  deleteNotebook: (relativePath: string) => Promise<{ success: boolean; error?: string }>;
  renameNote: (relativePath: string, newName: string) => Promise<{ success: boolean; newPath?: string; error?: string }>;
  /** Move a note (html + json + css) into another notebook folder. Optional: older native bridges may lack it. */
  moveNote?: (relativePath: string, targetNotebookPath: string) => Promise<{ success: boolean; newPath?: string; error?: string }>;
  renameNotebook: (relativePath: string, newName: string) => Promise<{ success: boolean; newPath?: string; error?: string }>;
  openPdfFile: (relativePath: string) => Promise<{ success: boolean; data?: string; error?: string }>;
  selectFile: (filters?: { name: string; extensions: string[] }[]) => Promise<{ success: boolean; path?: string; error?: string }>;
  getPathForFile?: (file: File) => string;
  attachImages?: (dbPath: string, absolutePaths: string[]) => Promise<AttachImagesResult>;
  pickImagesForAttach?: () => Promise<AttachImagesResult>;
  getDigikamTags: (dbPath: string) => Promise<{ success: boolean; tags?: DigikamTag[]; error?: string }>;
  getDigikamImagesByTag: (dbPath: string, tagId: number, limit?: number) => Promise<{ success: boolean; images?: DigikamImage[]; digikamTag: string; error?: string }>;
  // Semantic-search re-indexing (Electron-only; optional on other platforms).
  reindexAll?: () => Promise<{ success: boolean; result?: ReindexResult; error?: string }>;
  reindexNote?: (relativePath: string) => Promise<{ success: boolean; result?: ReindexResult; error?: string }>;
  onReindexProgress?: (callback: (data: ReindexProgress) => void) => () => void;
  selectDigikamFolder?: () => Promise<{ success: boolean; path?: string; error?: string }>;
  is9x15Available?: () => Promise<{ success: boolean; available?: boolean; error?: string }>;
  pick9x15Photos?: () => Promise<{ success: boolean; paths?: string[]; error?: string }>;
  exportFile: (request: ExportFileRequest) => Promise<ExportFileResult>;
  selectExportCoverImage: () => Promise<ExportCoverImageResult>;
  readImage: (url: string) => Promise<ReadImageResult>;
  fetchUrl: (url: string) => Promise<ReadLaterFetchResult>;
  uploadAudio: (base64Data: string, fileName: string) => Promise<UploadAudioResult>;
  uploadVideo: (base64Data: string, fileName: string) => Promise<UploadVideoResult>;
  deleteAsset: (url: string) => Promise<{ success: boolean; error?: string }>;
  transcribeAudio: (fileName: string) => Promise<TranscribeAudioResult>;
  transcribeVideo: (fileName: string) => Promise<TranscribeAudioResult>;
  startRecording: () => Promise<{ success: boolean; error?: string }>;
  stopRecording: () => Promise<{ success: boolean; url?: string; duration?: number; error?: string }>;
  pauseRecording: () => Promise<{ success: boolean; error?: string }>;
  resumeRecording: () => Promise<{ success: boolean; error?: string }>;
  startVideoRecording: () => Promise<{ success: boolean; error?: string }>;
  stopVideoRecording: () => Promise<{ success: boolean; error?: string }>;
  pauseVideoRecording: () => Promise<{ success: boolean; error?: string }>;
  resumeVideoRecording: () => Promise<{ success: boolean; error?: string }>;
}

export interface ReindexProgress {
  processed: number;
  total: number;
}

export interface ReindexResult {
  FilesScanned?: number;
  FilesIndexed?: number;
  FilesSkipped?: number;
  FilesRemoved?: number;
  ParagraphsNew?: number;
}

export interface ExportFileRequest {
  format: ExportFormat;
  suggestedFileName: string;
  outputPath?: string;
  html?: string;
  epubBase64?: string;
  pageSize: SavedSearchExportProfile['pageSize'];
  pageNumberPosition: ExportHeaderFooter['pageNumberPosition'];
  showPageNumbers: boolean;
}

export interface ExportFileResult {
  success: boolean;
  outputPath?: string;
  error?: string;
}

export interface ExportCoverImageResult {
  success: boolean;
  data?: string;
  mediaType?: ExportCover['imageMediaType'];
  error?: string;
}

export interface ReadImageResult {
  success: boolean;
  data?: string;
  mediaType?: string;
  error?: string;
}

export interface ReadLaterFetchResult {
  success: boolean;
  content?: string;
  finalUrl?: string;
  contentType?: string;
  error?: string;
}

export interface UploadAudioResult {
  success: boolean;
  url?: string;
  error?: string;
}

export interface UploadVideoResult {
  success: boolean;
  url?: string;
  error?: string;
}

export interface TranscribedWord {
  word: string;
  start: number; // seconds
  end: number; // seconds
}

export interface WordProsody {
  f0: number; // Hz, 0 = unvoiced
  energy: number; // normalized RMS
}

export interface TranscribeAudioResult {
  success: boolean;
  text?: string;
  words?: TranscribedWord[];
  prosody?: WordProsody[];
  error?: string;
}

export interface DigikamTag {
  id: number;
  parentId: number | null;
  name: string;
}

export interface AttachedImage {
  linked: boolean;
  url: string;
}

export interface AttachImagesResult {
  success: boolean;
  images?: AttachedImage[];
  error?: string;
}

export interface DigikamImage {
  id: number;
  name: string;
  relativePath: string;
  specificPath: string;
}

interface AndroidBridgeRaw {
  selectDigikamFolder(): void;
  isNineByFifteenAvailable(): string;
  pickNineByFifteenPhotos(): void;
  pickImagesForAttach(): void;
  getDigikamTags(dbPath: string): string;
  getDigikamImagesByTag(dbPath: string, tagId: number, limit: number): string;
  consumePendingShare(): string;
  selectFolder(): void;
  getDataFolder(): string;
  openFile(relativePath: string): string;
  updateFile(relativePath: string, content: string): string;
  updateMetadata(relativePath: string, metadataJson: string): string;
  readStructure(): string;
  scanAllTags(): string;
  search(query: string, tagsJson: string): string;
  createNote(parentPath: string, name: string): string;
  createNotebook(parentPath: string, name: string): string;
  deleteNote(relativePath: string): string;
  openPdfFile(relativePath: string): string;
  deleteNotebook(relativePath: string): string;
  renameNote(relativePath: string, newName: string): string;
  moveNote?(relativePath: string, targetNotebookPath: string): string;
  renameNotebook(relativePath: string, newName: string): string;
  uploadImage(base64Data: string, fileName: string): string;
  uploadAudio(base64Data: string, fileName: string): string;
  uploadVideo(base64Data: string, fileName: string): string;
  deleteAsset(url: string): string;
  transcribeAudio(fileName: string): string;
  transcribeVideo(fileName: string): string;
  startRecording(): string;
  stopRecording(): string;
  pauseRecording(): string;
  resumeRecording(): string;
  startVideoRecording(): string;
  stopVideoRecording(): string;
  pauseVideoRecording(): string;
  resumeVideoRecording(): string;
  playTypewriterSound(): void;
  toggleZenMode(enable: boolean): string;
  fetchUrl(url: string): string;
}

declare global {
  interface Window {
    bridge?: Bridge;
    electronAPI: ElectronAPI;
    SoloBridge?: AndroidBridgeRaw;
    __soloSelectFolderCallback?: (resultJson: string) => void;
    __soloVideoRecordingResult?: (resultJson: string) => void;
    __soloReceiveShare?: () => void;
    __soloSelectDigikamFolderCallback?: (resultJson: string) => void;
    __solo9x15PickerCallback?: (resultJson: string) => void;
    __soloAttachImagesCallback?: (resultJson: string) => void;
  }
}
export interface SemanticSearchResult {
  filePath: string;
  paragraphIndex: number;
  tag: string;
  text: string;
  paragraphTags: string[];
  fileTags: string[];
  noteId: string;
  fileCreatedAt: string;
  score?: number;
  semanticScore?: number;
  lexicalScore?: number;
  tagMatched?: boolean;
}

export interface SemanticSearchResponse {
  mode: string;
  query?: string;
  tagExpr?: string;
  count: number;
  results: SemanticSearchResult[];
}
