import { makeObservable, observable, runInAction } from 'mobx';
import { Note, Notebook, FileMetadata } from '../types';
import { loadFromStorage, loadNoteContent, loadPdfContent } from '../utils/electron';
import { getNativeAPI } from '../utils/nativeBridge';
import { extractParagraphTags } from '../utils';
import { flags } from '../utils/featureFlags';


export class NotesStore {
  notes: Note[] = [];
  notebooks: Notebook[] = [];
  selectedNote: Note | null = null;
  focusedNotebookId: string | null = null;
  isEditing = false;
  isLoading = false;
  isLoadingNoteContent = false;
  notebooksByParentId = new Map<string | null, Notebook[]>();
  notesByNotebookId = new Map<string | null, Note[]>();
  private _rootStore: any = null;
  private saveDebounceTimer: NodeJS.Timeout | null = null;
  private pendingSave: { noteId: string; content: string } | null = null;

  constructor() {
    makeObservable(this, {
      notes: observable,
      notebooks: observable,
      selectedNote: observable,
      focusedNotebookId: observable,
      isEditing: observable,
      isLoading: observable,
      isLoadingNoteContent: observable,
      notebooksByParentId: observable,
      notesByNotebookId: observable,
    });
    this.loadFromStorage();
  }

  setRootStore = (rootStore: any) => {
    this._rootStore = rootStore;
  };

  private cacheNotebooks = () => {
    this.notebooksByParentId = this.notebooks.reduce((agr, notebook) => {
      if (!agr.has(notebook.parentId || null)) {
        agr.set(notebook.parentId || null, []);
      }
      agr.get(notebook.parentId || null)!.push(notebook);
      return agr;
    }, new Map());
  }

  private cacheNotes = () => {
    this.notesByNotebookId = this.notes.reduce((agr, note) => {
      const key = note.notebookId || null;
      if (!agr.has(key)) {
        agr.set(key, []);
      }
      agr.get(key)!.push(note);
      return agr;
    }, new Map());
  }

  loadFromStorage = async () => {
    this.isLoading = true;
    try {
      const result = await loadFromStorage();
      this.notebooks = result.notebooks;
      this.notes = result.notes;

      this.loadNotebookStates();

      this.cacheNotebooks();
      this.cacheNotes();
    } catch (error) {
      console.error('Error loading data:', error);
      this.notebooks = [];
      this.notes = [];
      this.cacheNotebooks();
      this.cacheNotes();
    } finally {
      this.isLoading = false;
    }
  };

  private loadNotebookStates = () => {
    try {
      const savedStates = localStorage.getItem('notebook-states');
      if (savedStates) {
        const states: Record<string, boolean> = JSON.parse(savedStates);
        this.notebooks.forEach(notebook => {
          if (states.hasOwnProperty(notebook.id)) {
            notebook.isExpanded = states[notebook.id];
          }
        });
      }
    } catch (error) {
      console.error('Error loading notebook states from localStorage:', error);
    }
  };

  private saveNotebookStates = () => {
    try {
      const states: Record<string, boolean> = {};
      this.notebooks.forEach(notebook => {
        states[notebook.id] = notebook.isExpanded;
      });
      localStorage.setItem('notebook-states', JSON.stringify(states));
    } catch (error) {
      console.error('Error saving notebook states to localStorage:', error);
    }
  };



  createNote = async (notebookId?: string) => {
    const api = getNativeAPI();
    if (!api) return;

    const targetNotebookId = notebookId !== undefined ? notebookId : this.focusedNotebookId;

    const now = new Date();
    const title = now.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'long'
    });

    const path = targetNotebookId
      ? this.notebooks.find((notebook) => notebook.id === targetNotebookId)?.path
      : '';

    const result = await api.createNote(path || '', title);
    if (result.success && result.htmlPath) {
      const newNote: Note = {
        id: result.id,
        title: title,
        content: '',
        createdAt: new Date(),
        tags: [],
        notebookId: targetNotebookId || null,
        isLoaded: true,
        path: result.htmlPath,
        filePath: result.htmlPath,
        paragraphTags: [],
        fileType: 'html',
      };
      this.notes.push(newNote);
      this.selectedNote = newNote;
      this.isEditing = true;

      if (targetNotebookId) {
        const notebook = this.notebooks.find(n => n.id === targetNotebookId);
        if (notebook && !notebook.isExpanded) {
          notebook.isExpanded = true;
          this.saveNotebookStates();
        }
      }

      this.cacheNotes();

      return newNote;
    } else {
      throw new Error(result.error || 'Failed to create note');
    }
  };

  updateNote = async (noteId: string, updates: Partial<Note>) => {
    const api = getNativeAPI();
    const noteIndex = this.notes.findIndex(note => note.id === noteId);
    if (noteIndex === -1) return;

    const note = this.notes[noteIndex];

    // Moving to another notebook (#85): physically relocate html/json/css via
    // the native move-note call, then re-point the in-memory note at the new
    // path. Note identity (metadata id, createdAt) is preserved — only paths
    // and notebookId change.
    const moveToNotebookId =
      updates.notebookId !== undefined && updates.notebookId !== note.notebookId
        ? updates.notebookId
        : undefined;

    if (moveToNotebookId !== undefined && api?.moveNote && note?.path) {
      const targetNotebookPath = moveToNotebookId
        ? this.notebooks.find(nb => nb.id === moveToNotebookId)?.path || moveToNotebookId
        : '';
      const oldPath = note.path;
      const result = await api.moveNote(oldPath, targetNotebookPath);
      if (!result.success || !result.newPath) {
        console.error('Failed to move note file:', result.error);
        return;
      }

      const isPdf = note.fileType === 'pdf';
      this.notes[noteIndex] = {
        ...note,
        ...updates,
        path: result.newPath,
        filePath: result.newPath,
        cssPath: isPdf ? undefined : result.newPath.replace('.html', '.css'),
      };

      if (this.selectedNote?.id === noteId) {
        this.selectedNote = this.notes[noteIndex];
      }

      // A move relocates the files on disk: re-index the note at both its old
      // and new path.
      this.reindexNote(oldPath);
      this.reindexNote(result.newPath);
    } else if (api?.renameNote && note?.path && updates.title && updates.title !== note.title) {
      const oldPath = note.path;
      const result = await api.renameNote(note.path, updates.title);
      if (!result.success) {
        console.error('Failed to rename note file:', result.error);
        return;
      }

      if (result.newPath) {
        const isPdf = note.fileType === 'pdf';
        this.notes[noteIndex] = {
          ...note,
          ...updates,
          id: result.newPath,
          path: result.newPath,
          filePath: result.newPath,
          cssPath: isPdf ? undefined : result.newPath.replace('.html', '.css'),
        };

        if (this.selectedNote?.id === noteId) {
          this.selectedNote = this.notes[noteIndex];
        }

        // A rename moves the file on disk: drop the stale index entry for the
        // old path and index the note under its new path.
        this.reindexNote(oldPath);
        this.reindexNote(result.newPath);
      }
    } else {
      this.notes[noteIndex] = { ...note, ...updates };
      if (this.selectedNote?.id === noteId) {
        this.selectedNote = this.notes[noteIndex];
      }
    }

    this.cacheNotes();

    if (updates.content !== undefined && this.notes[noteIndex].fileType !== 'pdf') {
      this.debouncedSave(this.notes[noteIndex].id, updates.content);
    }

    this.updateNoteMetadata(this.notes[noteIndex]);

    if (updates.theme !== undefined) {
    }
  };

  private updateNoteMetadata = async (note: Note) => {
    const api = getNativeAPI();
    if (!api?.updateMetadata || !note.path) return;

    const paragraphTags = note.fileType === 'pdf' ? [] : extractParagraphTags(note.content);

    const metadata = {
      id: note.id,
      tags: note.tags,
      createdAt: new Date(note.createdAt).toISOString().split('T')[0],
      theme: note.theme,
      paragraphTags: paragraphTags.length > 0 ? paragraphTags : [],
      sourceUrl: note.sourceUrl,
    };

    try {
      const result = await api.updateMetadata(note.path, JSON.parse(JSON.stringify(metadata)));
      if (!result.success) {
        console.error('Failed to update note metadata:', result.error);
      }
    } catch (error) {
      console.error('Error updating note metadata:', error);
    }
  };

  private debouncedSave = (noteId: string, content: string) => {
    const api = getNativeAPI();
    if (!api) return;

    this.pendingSave = { noteId, content };

    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
    }

    this.saveDebounceTimer = setTimeout(() => {
      if (this.pendingSave) {
        this.saveNoteContent(this.pendingSave.noteId, this.pendingSave.content);
        this.pendingSave = null;
      }
    }, 500);
  };

  private saveNoteContent = async (noteId: string, content: string) => {
    const api = getNativeAPI();
    if (!api) return;

    try {
      const path = this.notes.find(note => note.id === noteId)?.path;
      if (!path) {
        console.log({ noteId, path, notes: [...this.notes] })
        throw 'No such path';
      }
      const parser = new DOMParser();
      const doc = parser.parseFromString(content, 'text/html');
      doc.querySelectorAll('.carousel').forEach(entry => {
        entry.outerHTML = '';
      })
      const updatedContent = doc.body.innerHTML;
      const result = await api.updateFile(path, updatedContent);
      if (!result.success) {
        console.error('Failed to save note:', result.error);
      }
    } catch (error) {
      console.error('Error saving note:', error);
    }
  };

  /**
   * Trigger a single-note re-index of the semantic-search database. Only runs
   * when the `extended-search` feature flag is enabled and the native host
   * exposes `reindexNote` (Electron desktop). Failures are logged but never
   * block the caller — re-indexing is best-effort background work.
   */
  private reindexNote = (relativePath?: string) => {
    return;
    if (!flags.extendedSearch || !relativePath) return;
    const api = getNativeAPI();
    if (!api?.reindexNote) return;
    Promise.resolve(api.reindexNote(relativePath)).catch((error) => {
      console.error('Failed to reindex note:', relativePath, error);
    });
  };

  saveCurrentNote = async () => {
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    let savedPath: string | undefined;
    if (this.pendingSave) {
      savedPath = this.notes.find(note => note.id === this.pendingSave!.noteId)?.path;
      await this.saveNoteContent(this.pendingSave.noteId, this.pendingSave.content);
      this.pendingSave = null;
    }

    // Re-index the note whose edits were just flushed. saveCurrentNote runs on
    // note close / switch / deletion, so this covers the "leaving a note" case.
    this.reindexNote(savedPath);
  };

  updateNotebook = async (notebookId: string, updates: Partial<Notebook>) => {
    const api = getNativeAPI();
    const notebookIndex = this.notebooks.findIndex(notebook => notebook.id === notebookId);
    if (notebookIndex === -1) return;

    const notebook = this.notebooks[notebookIndex];

    if (api?.renameNotebook && notebook?.path && updates.name && updates.name !== notebook.name) {
      const result = await api.renameNotebook(notebook.path, updates.name);
      if (!result.success) {
        console.error('Failed to rename notebook folder:', result.error);
        return;
      }

      if (result.newPath) {
        const oldPath = notebook.path;
        const newPath = result.newPath;

        this.notebooks[notebookIndex] = {
          ...notebook,
          ...updates,
          id: newPath,
          path: newPath
        };

        this.notebooks.forEach((nb, idx) => {
          if (nb.parentId === oldPath) {
            this.notebooks[idx] = { ...nb, parentId: newPath };
          }
        });

        this.notes.forEach((note, idx) => {
          if (note.notebookId === oldPath) {
            const oldNotePath = note.path;
            const notePathParts = note.path?.split('/') || [];
            if (notePathParts.length > 0) {
              notePathParts[0] = updates.name || notebook.name;
              const newNotePath = notePathParts.join('/');
              this.notes[idx] = { ...note, notebookId: newPath, path: newNotePath, filePath: newNotePath };

              // Renaming a notebook moves every note it contains on disk, so
              // re-index each affected note at both its old and new path.
              this.reindexNote(oldNotePath);
              this.reindexNote(newNotePath);
            }
          }
        });

        if (this.focusedNotebookId === oldPath) {
          this.focusedNotebookId = newPath;
        }
      }
    } else {
      this.notebooks[notebookIndex] = { ...notebook, ...updates };
    }

    this.cacheNotebooks();
    this.cacheNotes();
    this.saveNotebookStates();
  };

  deleteNotebook = async (notebookId: string) => {
    const api = getNativeAPI();
    const notebook = this.notebooks.find(n => n.id === notebookId);

    if (api && notebook?.path) {
      const result = await api.deleteNotebook(notebook.path);
      if (!result.success) {
        console.error('Failed to delete notebook folder:', result.error);
        return;
      }
    }

    const notesToDelete = this.notes.filter(note => note.notebookId === notebookId);
    for (const note of notesToDelete) {
      await this.deleteNote(note.id);
    }

    const childNotebooks = this.notebooks.filter(nb => nb.parentId === notebookId);
    for (const child of childNotebooks) {
      await this.deleteNotebook(child.id);
    }

    this.notebooks = this.notebooks.filter(notebook => notebook.id !== notebookId);
    this.cacheNotebooks();
    this.saveNotebookStates();
  };


  deleteNote = async (noteId: string) => {
    const api = getNativeAPI();
    if (this.selectedNote?.id === noteId) {
      await this.saveCurrentNote();
    }

    const note = this.notes.find(n => n.id === noteId);
    const deletedPath = note?.path;

    if (api && note?.path) {
      const result = await api.deleteNote(note.path);
      if (!result.success) {
        console.error('Failed to delete note file:', result.error);
      }
    }

    // Drop the deleted note from the semantic-search index (the binary removes
    // the entry when the file no longer exists on disk).
    this.reindexNote(deletedPath);

    this.notes = this.notes.filter(note => note.id !== noteId);
    if (this.selectedNote?.id === noteId) {
      this.selectedNote = null;
      this.isEditing = false;
    }
    this.cacheNotes();
  };

  setSelectedNote = async (note: Note | null) => {
    // Note being closed / switched away from — capture it before we save so
    // we can re-index it once its final content is flushed to disk.
    const previousNote = this.selectedNote;
    await this.saveCurrentNote();
    if (previousNote && previousNote.id !== note?.id) {
      this.reindexNote(previousNote.path);
      this._rootStore?.onCurrentNoteSaved();
    }
    if (note) {
      this.selectedNote = {
        ...note,
        isLoaded: false,
      };
      this.setFocusedNotebook(note.notebookId);
      if (__IS_PACKAGED__) {
        this._rootStore?.seenStore.markAsSeen(note);
      }
    } else {
      this.selectedNote = null;
      this.setFocusedNotebook(null);
    }
    this.isEditing = !!note;
  };

  setFocusedNotebook = (notebookId: string | null) => {
    this.focusedNotebookId = notebookId;
  };

  addTagToNote = (noteId: string, tag: string) => {
    const note = this.notes.find(n => n.id === noteId);
    if (note && !note.tags.includes(tag)) {
      note.tags.push(tag);
      this.updateNoteMetadata(note);
      this.cacheNotes();
    }
  };

  removeTagFromNote = (noteId: string, tagPath: string) => {
    const note = this.notes.find(n => n.id === noteId);
    if (note) {
      note.tags = note.tags.filter(tag => tag !== tagPath);
      this.updateNoteMetadata(note);
      this.cacheNotes();
    }
  };

  createNotebook = async (name: string, parentId: string | null = null) => {
      const api = getNativeAPI();
      if (!api) throw new Error('Native API not available');

      const result = await api.createNotebook(parentId || '', name);
      if (result.success && result.path) {
        const newNotebook: Notebook = {
          id: result.path,
          name,
          parentId,
          isExpanded: true,
          // Keep the on-disk path so createNote() can resolve the target dir;
          // without it notes are created at the data-folder root (#86).
          path: result.path
        };
        runInAction(() => {
          this.notebooks = this.notebooks.concat(newNotebook);
          this.cacheNotebooks();
          this.cacheNotes();
          this.saveNotebookStates();
        });
        return newNotebook;
      } else {
        throw new Error(result.error || 'Failed to create notebook');
      }
  };

  toggleNotebook = (notebookId: string) => {
    const notebook = this.notebooks.find(n => n.id === notebookId);
    if (notebook) {
      notebook.isExpanded = !notebook.isExpanded;
      this.saveNotebookStates();
    }
  };

  getNotebookNotes = (notebookId: string) => {
    return this.notesByNotebookId.get(notebookId) ?? [];
  };

  getRootNotes = () => {
    return this.notesByNotebookId.get(null) ?? [];
  };

  getVisibleNotes = () => {
    return this.notes;
  };

  getSidebarNotes = () => {
    const collectNotes = (parentId: string | null): Note[] => {
      return [
        ...this.getNotebookNotes(parentId),
        ...this.getChildNotebooks(parentId).flatMap(notebook => collectNotes(notebook.id)),
      ];
    };

    return collectNotes(null);
  };

  getChildNotebooks = (parentId: string | null) => {
    return this.notebooksByParentId.get(parentId) ?? [];
  };

  private getNotebookParentChain = (notebookId: string | null): string[] => {
    if (!notebookId) return [];

    const notebook = this.notebooks.find(n => n.id === notebookId);
    if (!notebook) return [];

    return [...this.getNotebookParentChain(notebook.parentId), notebookId];
  };


  getSiblingNotes(noteId: string): { prev: Note; next: Note } {
    const notesList = this.notebooks.reduce((agr, notebook) => {
      const notes = this.getNotebookNotes(notebook.id);
      //@ts-expect-error because fuck you
      return agr.concat(notes);
    }, []);

    //@ts-expect-error because fuck you
    const noteIndex = notesList.findIndex((note) => note.id === noteId);
    return {
      next: notesList[noteIndex + 1],
      prev: notesList[noteIndex - 1]
    };
  }


  async loadNoteContent(note: Note): Promise<void> {
    if (!note.filePath) {
      this.isLoadingNoteContent = false;
      return;
    }

    this.isLoadingNoteContent = true;
    try {
      const content = note.fileType === 'pdf'
        ? await loadPdfContent(note.filePath)
        : await loadNoteContent(note.filePath);
      runInAction(() => {
        const storedNote = this.notes.find(item => item.id === note.id);
        if (storedNote) {
          storedNote.content = content;
          storedNote.isLoaded = true;
        }

        if (this.selectedNote?.id === note.id) {
          this.selectedNote.content = content;
          this.selectedNote.isLoaded = true;
        }
      });
    } catch (error) {
      console.error('Failed to load note content:', error);
    } finally {
      this.isLoadingNoteContent = false;
    }
  }

  renameTag = async (oldPath: string, newPath: string) => {
    const api = getNativeAPI();
    if (!api?.updateFile || !api?.updateMetadata) {
      throw new Error('Native API not available');
    }

    const updateTag = (tagsList: string[]): string[] => {
      return tagsList.reduce((agr, tag) => {
          if (tag === oldPath) {
            if (newPath !== '') {
              agr.push(newPath);
            }
          } else {
            agr.push(tag);
          }
          return agr;
        }, [] as string[]);
    }

    for (const note of this.notes) {
      const hasTag = note.tags?.findIndex(tag => tag === oldPath) > -1;
      const hasParagraphTag = note.paragraphTags?.findIndex(tag => tag === oldPath) > -1;
      const metadata: FileMetadata = {
        id: note.id,
        tags: note.tags,
        createdAt: new Date(note.createdAt).toISOString().split('T')[0],
        theme: note.theme,
        paragraphTags: note.paragraphTags,
        sourceUrl: note.sourceUrl,
      };
      let needsUpdate = false;
      if (hasTag) {
        console.log(`${newPath === '' ? 'Deleting' : 'Renaming'} tag ${oldPath} in note ${note.filePath}`);
        needsUpdate = true;
        metadata.tags = updateTag(note.tags);
      }
      if (hasParagraphTag && note.fileType !== 'pdf') {
        console.log(`${newPath === '' ? 'Deleting' : 'Renaming'}  paragraph tag ${oldPath} in note ${note.filePath}`);
        needsUpdate = true;
        metadata.paragraphTags = updateTag(note.paragraphTags);
        const parser = new DOMParser();
        const content = await loadNoteContent(note.filePath);
        const doc = parser.parseFromString(content, 'text/html');
        const paragraphs = doc.querySelectorAll<HTMLParagraphElement>('p[data-tags]');

        paragraphs.forEach(paragraph => {
          const tagsAttr = paragraph.dataset.tags;
          if (tagsAttr) {
            const tags = tagsAttr.split(',');
            const updatedParagraphTags = updateTag(tags);
            paragraph.dataset.tags = updatedParagraphTags.join(',');
          }
        });

        const updatedContent = doc.body.innerHTML;
        await api.updateFile(note.path, updatedContent);
      }
      if (needsUpdate) {
          await api.updateMetadata(
            note.path, JSON.parse(JSON.stringify(metadata))
          )
      }
    }

    this.loadFromStorage();
  };

  deleteTag = async (tagPath: string) => {
    this.renameTag(tagPath, '');
  };

  getStatistics = () => {
    const emptyNotes = this.notes.filter(note => this.isNoteEmpty(note));
    const totalWords = this.notes.reduce((sum, note) => {
      return sum + this.countWords(note.content, note.fileType);
    }, 0);

    return {
      notebookCount: this.notebooks.length,
      noteCount: this.notes.length,
      totalWords,
      emptyNoteCount: emptyNotes.length,
    };
  };

  isNoteEmpty = (note: Note): boolean => {
    if (note.fileType === 'pdf') return false;
    if (!note.content) return true;
    const parser = new DOMParser();
    const doc = parser.parseFromString(note.content, 'text/html');
    const text = doc.body.textContent || '';
    return text.trim().length === 0;
  };

  private countWords = (content: string, fileType?: string): number => {
    if (fileType === 'pdf') return 0;
    if (!content) return 0;
    const parser = new DOMParser();
    const doc = parser.parseFromString(content, 'text/html');
    const text = doc.body.textContent || '';
    const words = text.trim().split(/\s+/).filter(word => word.length > 0);
    return words.length;
  };

  getEmptyNotes = (): Note[] => {
    return this.notes.filter(note => this.isNoteEmpty(note));
  };

}
