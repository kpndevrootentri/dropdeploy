'use client';

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import type JSZip from 'jszip';
import { Button } from '@/components/ui/button';
import { Spotlight } from '@/components/features/spotlight';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Upload,
  FileArchive,
  FileCode,
  Folder,
  Loader2,
  CheckCircle2,
  AlertCircle,
  CloudUpload,
  Rocket,
  Info,
} from 'lucide-react';
import { cn, formatBytes, NETWORK_ERROR, prefersReducedMotion } from '@/lib/utils';
import {
  UPLOAD_MAX_EXTRACTED_BYTES,
  UPLOAD_MAX_FILE_BYTES,
  UPLOAD_MAX_FILES,
  detectUploadFileType,
  matchUploadProject,
} from '@/lib/upload-utils';
import { getProjectUrl } from '@/components/ui/framework-logo';

function nameFromFilename(filename: string): string {
  return filename
    .replace(/\.(zip|html|htm)$/i, '')
    .replace(/[^a-zA-Z0-9 _-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50) || 'my-site';
}

type DropState = 'idle' | 'dragging' | 'modal';
type UploadState = 'idle' | 'zipping' | 'uploading' | 'success' | 'error';

interface DroppedFile {
  file: File | null;
  folderName: string | null;
  isFolder: boolean;
}

export interface UploadTarget {
  id: string;
  name: string;
  slug: string;
}

export interface DragDropZoneProps {
  onSuccess?: () => void;
  disabled?: boolean;
  /** Upload sites a dropped file can replace; one matching the file's name is pre-selected. */
  uploadProjects?: UploadTarget[];
  /** False at the project quota: a drop can still replace a site, but not create one. */
  canCreate?: boolean;
  /** Spotlights the zone, and scrolls it into view and focuses it, when it turns true. */
  highlighted?: boolean;
  /** Called on Esc or a click outside the spotlight. */
  onDismissHighlight?: () => void;
}

// readEntries returns at most 100 entries per call; loop until the batch is empty.
async function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  let batch: FileSystemEntry[];
  do {
    batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    all.push(...batch);
  } while (batch.length > 0);
  return all;
}

const BUILD_OUTPUT_HINT = 'Use your build output folder (dist, build or out) instead.';

const EMPTY_FOLDER = `This folder has no files to publish. ${BUILD_OUTPUT_HINT}`;

/** A dropped or picked folder that cannot be published as it is; the message says why. */
class UnpublishableFolderError extends Error {}

/** The zip being built for one folder, with running totals checked against the server's limits. */
interface SiteZip {
  zip: JSZip;
  /** The zip folder the server publishes from: the dropped or picked folder, or '' for several dropped items. */
  root: string;
  bytes: number;
  files: number;
}

/** A dropped or picked folder, or several dropped items, waiting to be zipped as one site. */
interface FolderSource {
  root: string;
  addTo: (site: SiteZip) => Promise<void>;
}

/** Adds one file to the site zip, stopping as soon as the server would refuse it. */
async function addSiteFile(site: SiteZip, path: string, getFile: () => Promise<File>): Promise<void> {
  site.files += 1;
  if (site.files > UPLOAD_MAX_FILES) {
    throw new UnpublishableFolderError(`Your site has more than ${UPLOAD_MAX_FILES} files. ${BUILD_OUTPUT_HINT}`);
  }
  const file = await getFile();
  site.bytes += file.size;
  if (site.bytes > UPLOAD_MAX_EXTRACTED_BYTES) {
    throw new UnpublishableFolderError(`Your site is over ${formatBytes(UPLOAD_MAX_EXTRACTED_BYTES)}. ${BUILD_OUTPUT_HINT}`);
  }
  site.zip.file(path, file);
}

/** Whether to read a folder found at `parentPath`; throws for one that marks a project folder. */
function shouldReadFolder(name: string, parentPath: string, site: SiteZip): boolean {
  // Never part of a static site.
  if (name === '.git') return false;
  // At the site root it marks a project folder; skipping it would publish the unbuilt source index.html
  // as a blank site. Deeper ones are site files (an Expo web export keeps fonts in assets/node_modules).
  if (name === 'node_modules' && parentPath === site.root) {
    throw new UnpublishableFolderError(`This looks like your project folder, not its build output. ${BUILD_OUTPUT_HINT}`);
  }
  return true;
}

/** Adds the dropped entry's files to the site zip. */
async function readAllFilesFromEntry(entry: FileSystemEntry, site: SiteZip, basePath = ''): Promise<void> {
  const path = basePath ? `${basePath}/${entry.name}` : entry.name;
  if (entry.isFile) {
    await addSiteFile(site, path, () => new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)));
    return;
  }
  if (!entry.isDirectory || !shouldReadFolder(entry.name, basePath, site)) return;
  const children = await readAllDirectoryEntries((entry as FileSystemDirectoryEntry).createReader());
  for (const child of children) {
    await readAllFilesFromEntry(child, site, path);
  }
}

/** Adds a picked folder's files ("folder/sub/file") to the site zip, checking each folder on a path as a drop would. */
async function addPickedFiles(files: File[], site: SiteZip): Promise<void> {
  for (const file of files) {
    const folders = file.webkitRelativePath.split('/').slice(0, -1);
    if (folders.every((name, i) => shouldReadFolder(name, folders.slice(0, i).join('/'), site))) {
      await addSiteFile(site, file.webkitRelativePath, async () => file);
    }
  }
}

// Directory inputs exist only in the browser; false while server rendering.
const noSubscribe = (): (() => void) => () => {};
const supportsFolderPicker = (): boolean => 'webkitdirectory' in HTMLInputElement.prototype;
const noFolderPickerOnServer = (): boolean => false;

export function DragDropZone({
  onSuccess,
  disabled = false,
  uploadProjects = [],
  canCreate = true,
  highlighted = false,
  onDismissHighlight,
}: DragDropZoneProps): React.ReactElement {
  const router = useRouter();
  const [dropState, setDropState] = useState<DropState>('idle');
  const [uploadState, setUploadState] = useState<UploadState>('idle');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [projectName, setProjectName] = useState('');
  const [droppedFile, setDroppedFile] = useState<DroppedFile | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  // The site to replace; null publishes a new one.
  const [targetId, setTargetId] = useState<string | null>(null);
  // Refs: the window drop listener is bound once, and the list arrives after it.
  const uploadProjectsRef = useRef(uploadProjects);
  uploadProjectsRef.current = uploadProjects;
  const canCreateRef = useRef(canCreate);
  canCreateRef.current = canCreate;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const canPickFolder = useSyncExternalStore(noSubscribe, supportsFolderPicker, noFolderPickerOnServer);
  // State rather than a ref: the spotlight needs the element as a prop. It wraps the zone and Choose a folder.
  const [zone, setZone] = useState<HTMLDivElement | null>(null);
  const zoneButtonRef = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  const noteId = useId();
  // A ref, so a parent passing a new function each render does not re-scroll the zone.
  const onDismissRef = useRef(onDismissHighlight);
  onDismissRef.current = onDismissHighlight;
  const dragCounterRef = useRef(0);
  // The folder to zip as one site — avoids the window global slot.
  const folderRef = useRef<FolderSource | null>(null);
  // XHR ref for aborting in-flight uploads on unmount.
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (!highlighted || !zone) return;
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
    zone.scrollIntoView({ block: 'center', behavior });
    // Focused so Enter opens the file browser for keyboard users.
    zoneButtonRef.current?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDismissRef.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [highlighted, zone]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      xhrRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (disabled) return;

    const onDragEnter = (e: DragEvent): void => {
      e.preventDefault();
      dragCounterRef.current += 1;
      if (dragCounterRef.current === 1) setDropState('dragging');
    };
    const onDragLeave = (e: DragEvent): void => {
      e.preventDefault();
      dragCounterRef.current -= 1;
      if (dragCounterRef.current === 0) setDropState((s) => s === 'dragging' ? 'idle' : s);
    };
    const onDragOver = (e: DragEvent): void => { e.preventDefault(); };
    const onDrop = (e: DragEvent): void => {
      e.preventDefault();
      dragCounterRef.current = 0;
      setDropState('idle');
      handleDrop(e.dataTransfer);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  const showDropError = useCallback((message: string): void => {
    setDroppedFile(null);
    setErrorMessage(message);
    setDropState('modal');
    setUploadState('error');
  }, []);

  /** `name` suggests the site name and the site to replace; null (several items) suggests neither. */
  const showDropped = useCallback((dropped: DroppedFile, name: string | null): void => {
    setDroppedFile(dropped);
    setProjectName(nameFromFilename(name ?? ''));
    setTargetId(name ? matchUploadProject(name, uploadProjectsRef.current)?.id ?? null : null);
    setDropState('modal');
    setUploadState('idle');
    setErrorMessage(null);
  }, []);

  const openFile = useCallback((file: File, unsupportedMessage: string): void => {
    if (!detectUploadFileType(file)) {
      showDropError(unsupportedMessage);
    } else if (file.size > UPLOAD_MAX_FILE_BYTES) {
      showDropError(`This file is over ${formatBytes(UPLOAD_MAX_FILE_BYTES)}, the upload limit.`);
    } else {
      showDropped({ file, folderName: null, isFolder: false }, file.name);
    }
  }, [showDropError, showDropped]);

  const handleDrop = useCallback((dataTransfer: DataTransfer | null): void => {
    if (!dataTransfer) return;
    // Entries are only readable during the drop event, so take them all now.
    const entries = Array.from(dataTransfer.items ?? [])
      .map((item) => item.webkitGetAsEntry?.())
      .filter((entry): entry is FileSystemEntry => !!entry);

    if (entries.length > 1 || entries[0]?.isDirectory) {
      const isSeveral = entries.length > 1;
      // A zip inside the zip would not be unpacked, so its site would be lost. Case-insensitive: entries have no MIME type.
      if (isSeveral && entries.some((entry) => entry.isFile && /\.zip$/i.test(entry.name))) {
        showDropError('Drop a ZIP file on its own, not together with other files.');
        return;
      }
      // Several items go at the zip root, where the server needs index.html; only a lone page is renamed to it.
      if (isSeveral && !entries.some((entry) => entry.isFile && entry.name === 'index.html')) {
        showDropError('Include an index.html (your home page) when you drop several files, or drop one HTML page on its own.');
        return;
      }
      folderRef.current = {
        root: isSeveral ? '' : entries[0].name,
        addTo: async (site) => {
          for (const entry of entries) await readAllFilesFromEntry(entry, site);
        },
      };
      showDropped(
        { file: null, folderName: isSeveral ? `${entries[0].name} and ${entries.length - 1} more` : entries[0].name, isFolder: true },
        isSeveral ? null : entries[0].name,
      );
      return;
    }

    const file = dataTransfer.files[0];
    if (file) openFile(file, 'Only ZIP files, HTML files, or folders are supported');
  }, [openFile, showDropError, showDropped]);

  const handleFileInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (file) openFile(file, 'Only ZIP files and HTML files are supported');
  }, [openFile]);

  const handleFolderInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(e.target.files ?? []);
    // Every path starts with the picked folder's name, which is the site root as for a dropped folder.
    const root = files[0]?.webkitRelativePath.split('/')[0];
    // Some browsers expose webkitdirectory yet pick one plain file (no folder path): treat it as browsed.
    if (!root && files.length === 1) {
      openFile(files[0], 'Only ZIP files and HTML files are supported');
      return;
    }
    if (!root) {
      showDropError(EMPTY_FOLDER);
      return;
    }
    folderRef.current = { root, addTo: (site) => addPickedFiles(files, site) };
    showDropped({ file: null, folderName: root, isFolder: true }, root);
  }, [openFile, showDropError, showDropped]);

  const handleDeploy = useCallback(async (): Promise<void> => {
    if (!droppedFile && uploadState !== 'error') return;
    if (!targetId && (projectName.trim().length < 3 || !canCreateRef.current)) return;

    setErrorMessage(null);
    setUploadProgress(0);

    let fileToUpload: File;

    if (droppedFile?.isFolder) {
      setUploadState('zipping');
      try {
        const folder = folderRef.current;
        if (!folder) {
          setUploadState('error');
          setErrorMessage('Folder reference lost — please drop the folder again.');
          return;
        }
        const { default: JSZip } = await import('jszip');
        const site: SiteZip = { zip: new JSZip(), root: folder.root, bytes: 0, files: 0 };
        await folder.addTo(site);
        if (site.files === 0) throw new UnpublishableFolderError(EMPTY_FOLDER);
        const blob = await site.zip.generateAsync(
          { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } },
          ({ percent }) => setUploadProgress(Math.round(percent)),
        );
        if (blob.size > UPLOAD_MAX_FILE_BYTES) {
          throw new UnpublishableFolderError(`Your site is over ${formatBytes(UPLOAD_MAX_FILE_BYTES)} even when zipped. ${BUILD_OUTPUT_HINT}`);
        }
        fileToUpload = new File([blob], `${droppedFile.folderName ?? 'folder'}.zip`, { type: 'application/zip' });
      } catch (err) {
        setUploadState('error');
        if (err instanceof UnpublishableFolderError) {
          // Trying again would fail the same way, so the drop is cleared.
          setDroppedFile(null);
          setErrorMessage(err.message);
        } else {
          setErrorMessage('Failed to read the folder. Try zipping it first.');
        }
        return;
      }
    } else if (droppedFile?.file) {
      fileToUpload = droppedFile.file;
    } else {
      return;
    }

    setUploadProgress(0);
    setUploadState('uploading');
    const formData = new FormData();
    formData.append('file', fileToUpload);
    // Replacing keeps the site's name, so only a new site sends one.
    if (!targetId) formData.append('name', projectName.trim());

    await new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;
      xhr.open('POST', targetId ? `/api/projects/${targetId}/upload` : '/api/projects/upload');
      xhr.withCredentials = true;

      xhr.upload.onprogress = (e) => {
        if (!mountedRef.current) return;
        if (e.lengthComputable) {
          setUploadProgress(Math.round((e.loaded / e.total) * 100));
        }
      };

      xhr.onload = () => {
        xhrRef.current = null;
        if (!mountedRef.current) { resolve(); return; }
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const data = JSON.parse(xhr.responseText) as { data?: { project?: { id?: string }; url?: string } };
            const projectId = data?.data?.project?.id;
            if (!projectId) console.warn('DragDropZone: upload succeeded but response missing project.id');
            setResultUrl(data?.data?.url ?? '');
            setUploadState('success');
            setUploadProgress(100);
            onSuccess?.();
            if (projectId) {
              setTimeout(() => { if (mountedRef.current) router.push(`/projects/${projectId}`); }, 1400);
            }
          } catch {
            setUploadState('error');
            setErrorMessage('Unexpected response from server');
          }
        } else {
          try {
            const errData = JSON.parse(xhr.responseText);
            setErrorMessage(errData?.error?.message ?? 'Upload failed');
          } catch {
            setErrorMessage(`Upload failed (${xhr.status})`);
          }
          setUploadState('error');
        }
        resolve();
      };

      xhr.onerror = () => {
        xhrRef.current = null;
        if (!mountedRef.current) { resolve(); return; }
        setErrorMessage(NETWORK_ERROR);
        setUploadState('error');
        resolve();
      };

      xhr.onabort = () => { xhrRef.current = null; resolve(); };

      xhr.send(formData);
    });
  }, [droppedFile, projectName, targetId, uploadState, onSuccess, router]);

  const resetModal = useCallback((): void => {
    setDroppedFile(null);
    setProjectName('');
    setUploadState('idle');
    setUploadProgress(0);
    setErrorMessage(null);
    setResultUrl(null);
    setTargetId(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
    // A picked folder holds every File the browser listed; let it go once the modal closes.
    folderRef.current = null;
  }, []);

  const fileIcon = droppedFile?.isFolder
    ? <Folder className="h-5 w-5 text-blue-500" />
    : droppedFile?.file?.name.endsWith('.zip')
      ? <FileArchive className="h-5 w-5 text-amber-500" />
      : <FileCode className="h-5 w-5 text-blue-400" />;

  const displayName = droppedFile?.isFolder ? droppedFile.folderName : droppedFile?.file?.name;
  const target = uploadProjects.find((p) => p.id === targetId) ?? null;
  const targetHost = target ? getProjectUrl(target.slug).replace(/^https?:\/\//, '') : null;
  const isBusy = uploadState === 'uploading' || uploadState === 'zipping';
  const nameTooShort = projectName.trim().length < 3;
  // The drop was refused outright: there is nothing to name or publish.
  const isRefused = uploadState === 'error' && !droppedFile;
  const progressText =
    uploadState === 'zipping'
      ? 'Reading your files…'
      : uploadProgress < 100
        ? 'Uploading your files…'
        : 'Almost done — publishing…';

  // Idle only: the naming dialog (dropState 'modal') must never sit under the click-catcher.
  const isSpotlit = highlighted && !disabled && dropState === 'idle';
  const showNote = !disabled && dropState !== 'dragging';

  return (
    <>
      {/* Full-page drag overlay */}
      {dropState === 'dragging' && !disabled && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-xs pointer-events-none">
          <div className="flex flex-col items-center gap-4 rounded-3xl border-2 border-dashed border-primary bg-background/95 px-20 py-14 shadow-2xl">
            <div className="rounded-full bg-primary/10 p-5">
              <CloudUpload className="h-14 w-14 text-primary animate-bounce" />
            </div>
            <p className="text-2xl font-bold text-foreground">Drop to publish</p>
            <p className="text-sm text-muted-foreground">Your site will be live in seconds</p>
          </div>
        </div>
      )}

      {isSpotlit && zone && <Spotlight target={zone} onOutsideClick={onDismissHighlight} />}

      {/* Above the spotlight's click-catcher (z-[90]), so both buttons stay clickable inside the cut-out. */}
      <div ref={setZone} className={cn(isSpotlit && 'relative z-[95]')}>
        {/* Main drop zone */}
        <button
          ref={zoneButtonRef}
          type="button"
          onClick={() => !disabled && fileInputRef.current?.click()}
          disabled={disabled}
          // The file picker takes one ZIP or HTML file; a folder is dropped, or chosen with the button below where the browser can.
          aria-label={canPickFolder
            ? 'Browse files: choose a ZIP file or HTML page to publish, or use Choose a folder for a site folder'
            : 'Browse files: choose a ZIP file or HTML page to publish'}
          aria-describedby={showNote ? `${descriptionId} ${noteId}` : descriptionId}
          data-tour="drop_zone"
          className={cn(
            'group w-full rounded-2xl border-2 border-dashed transition-all duration-200 text-left',
            'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
            disabled
              ? 'cursor-not-allowed border-border/30 bg-muted/20 opacity-60'
              : dropState === 'dragging'
                ? 'border-primary bg-primary/5 scale-[1.005]'
                : 'border-border/50 bg-gradient-to-b from-muted/30 to-muted/10 hover:border-primary/50 hover:bg-primary/[0.03] hover:scale-[1.002] cursor-pointer'
          )}
        >
          <div className="flex flex-col items-center gap-5 px-6 py-10 text-center">
            {/* Icon */}
            <div className={cn(
              'rounded-2xl p-4 transition-colors duration-200',
              disabled
                ? 'bg-muted/50'
                : dropState === 'dragging'
                  ? 'bg-primary/15'
                  : 'bg-muted/60 group-hover:bg-primary/10'
            )}>
              <CloudUpload className={cn(
                'h-10 w-10 transition-colors duration-200',
                disabled
                  ? 'text-muted-foreground/40'
                  : dropState === 'dragging'
                    ? 'text-primary animate-bounce'
                    : 'text-muted-foreground group-hover:text-primary'
              )} />
            </div>

            {/* Headline */}
            <div className="space-y-2">
              <p className={cn(
                'text-lg font-semibold',
                disabled ? 'text-muted-foreground' : 'text-foreground'
              )}>
                {dropState === 'dragging' ? 'Release to publish your site' : 'Publish your site in seconds'}
              </p>
              <p id={descriptionId} className="text-sm text-muted-foreground max-w-sm mx-auto leading-relaxed">
                {disabled
                  ? 'Project quota reached — contact an admin to create more projects'
                  : !canCreate
                    ? 'Project quota reached — you can still drop a new version of one of your sites.'
                    : canPickFolder
                      ? 'Drop a site folder, ZIP file or HTML page here, browse for a ZIP or HTML file, or choose a folder. No setup required.'
                      : 'Drop a site folder, ZIP file or HTML page here, or browse for a ZIP or HTML file. No setup required.'}
              </p>
            </div>

            {/* Supported type pills */}
            {!disabled && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {[
                  { icon: <Folder className="h-3.5 w-3.5" />, label: 'Site folder' },
                  { icon: <FileArchive className="h-3.5 w-3.5" />, label: 'ZIP file' },
                  { icon: <FileCode className="h-3.5 w-3.5" />, label: 'HTML page' },
                ].map(({ icon, label }) => (
                  <span
                    key={label}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background px-3 py-1 text-xs text-muted-foreground shadow-xs"
                  >
                    {icon}
                    {label}
                  </span>
                ))}
              </div>
            )}

            {/* Browse button */}
            {!disabled && (
              <div
                className={cn(
                  'inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium transition-all duration-150',
                  'bg-primary text-primary-foreground shadow-xs',
                  'group-hover:shadow-md group-hover:brightness-105',
                  dropState === 'dragging' && 'opacity-0 pointer-events-none'
                )}
                aria-hidden="true"
              >
                <Upload className="h-4 w-4" />
                Browse files
              </div>
            )}

            {/* Pre-built note */}
            {showNote && (
              <div className="flex flex-col items-center gap-1.5">
                <div id={noteId} className="flex items-start gap-1.5 rounded-lg border border-amber-200/70 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20 px-3.5 py-2 max-w-sm text-left">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Drop built output only — not source code</p>
                    <p className="text-xs text-warning">
                      React / Vite → zip <code className="font-mono">dist/</code> &nbsp;·&nbsp; Next.js → zip <code className="font-mono">out/</code> (not <code className="font-mono">.next/</code>) &nbsp;·&nbsp; AI tools → drop as-is
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,.html,.htm"
            className="hidden"
            onChange={handleFileInputChange}
            tabIndex={-1}
          />
        </button>

        {/* Outside the zone: a button cannot hold another, and the input's click must not reach the zone's file picker. */}
        {canPickFolder && !disabled && (
          <div className="mt-3 flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() => folderInputRef.current?.click()}
              aria-describedby={showNote ? noteId : undefined}
            >
              <Folder />
              Choose a folder
            </Button>
            <input
              ref={folderInputRef}
              type="file"
              webkitdirectory=""
              className="hidden"
              onChange={handleFolderInputChange}
              tabIndex={-1}
            />
          </div>
        )}
      </div>

      {/* Deploy modal */}
      <Dialog
        open={dropState === 'modal'}
        onOpenChange={(open) => {
          if (!open && uploadState !== 'uploading' && uploadState !== 'zipping') {
            setDropState('idle');
            resetModal();
          }
        }}
      >
        <DialogContent showClose={uploadState !== 'uploading' && uploadState !== 'zipping'}>
          <DialogHeader>
            <DialogTitle>
              {uploadState === 'success' ? 'Your site is live!' : 'Almost there…'}
            </DialogTitle>
            <DialogDescription>
              {uploadState === 'success'
                ? 'Your site was published instantly.'
                : isRefused
                  ? 'Choose another file or folder.'
                  : target
                  ? 'This replaces the live site. Earlier uploads are kept, so you can roll back from the project page.'
                  : canCreate
                    ? 'Give your site a name and hit Publish.'
                    : 'Pick the site this is a new version of.'}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-5 pt-1">
            {/* File chip */}
            {displayName && uploadState !== 'error' && uploadState !== 'success' && (
              <div className="flex items-center gap-2.5 rounded-xl border bg-muted/40 px-3.5 py-2.5">
                {fileIcon}
                <span className="truncate text-sm font-medium">{displayName}</span>
              </div>
            )}

            {/* New site or a new version of an existing one */}
            {uploadState !== 'success' && !isRefused && uploadProjects.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ddz-target" className="font-medium">
                  Where should this go?
                </Label>
                <select
                  id="ddz-target"
                  value={targetId ?? ''}
                  onChange={(e) => setTargetId(e.target.value || null)}
                  disabled={isBusy}
                  className={cn(
                    'flex h-10 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm',
                    'ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                    'disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                >
                  <option value="" disabled={!canCreate}>
                    {canCreate ? 'A new site' : 'A new site (project quota reached)'}
                  </option>
                  {uploadProjects.map((p) => (
                    <option key={p.id} value={p.id}>Replace {p.name}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Project name: a replaced site keeps its own */}
            {uploadState !== 'success' && !isRefused && !target && canCreate && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ddz-name" className="font-medium">
                  What do you want to call your site?
                </Label>
                <Input
                  id="ddz-name"
                  {...CODE_FIELD_PROPS}
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="e.g. my-portfolio"
                  minLength={3}
                  maxLength={50}
                  aria-invalid={nameTooShort}
                  autoFocus
                  disabled={uploadState === 'uploading' || uploadState === 'zipping'}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !nameTooShort && droppedFile) {
                      void handleDeploy();
                    }
                  }}
                />
                <p className="text-xs text-muted-foreground">Letters, numbers, spaces, hyphens, underscores</p>
                {nameTooShort && (
                  <p className="text-xs text-red-600 dark:text-red-400" role="alert">Name must be at least 3 characters</p>
                )}
              </div>
            )}

            {/* Always mounted, so screen readers hear each change; a region that mounts with its text is often skipped. The visible copies below are aria-hidden so it is read once. */}
            <p role="status" className="sr-only">
              {isBusy
                ? progressText
                : uploadState === 'success'
                  ? 'Published successfully! Taking you to your project page…'
                  : ''}
            </p>

            {/* Progress */}
            {(uploadState === 'uploading' || uploadState === 'zipping') && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">
                    {uploadState === 'zipping' ? 'Compressing your folder…' : 'Uploading…'}
                  </span>
                  <span className="font-medium tabular-nums">{uploadProgress}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full rounded-full bg-primary transition-all duration-300"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
                <p className="text-xs text-muted-foreground" aria-hidden="true">{progressText}</p>
              </div>
            )}

            {/* Success */}
            {uploadState === 'success' && (
              <div className="flex flex-col items-center gap-4 py-4 text-center">
                <div className="rounded-full bg-green-100 dark:bg-green-950/40 p-4">
                  <Rocket className="h-8 w-8 text-green-600 dark:text-green-400" />
                </div>
                <div className="space-y-1">
                  <p className="font-semibold text-base" aria-hidden="true">Published successfully!</p>
                  {resultUrl && (
                    <a
                      href={resultUrl.startsWith('http') ? resultUrl : `https://${resultUrl}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-primary underline underline-offset-2 break-all"
                    >
                      {resultUrl}
                    </a>
                  )}
                </div>
                <p className="text-xs text-muted-foreground" aria-hidden="true">Taking you to your project page…</p>
              </div>
            )}

            {/* Error */}
            {(uploadState === 'error' || errorMessage) && (
              <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 dark:border-red-900 dark:bg-red-950/30" role="alert">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-red-700 dark:text-red-400">Something went wrong</p>
                  <p className="text-xs text-red-600/80 dark:text-red-400/80">
                    {errorMessage ?? 'Please try again.'}
                  </p>
                </div>
              </div>
            )}

            {/* Actions */}
            {uploadState !== 'success' && (
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  variant="outline"
                  onClick={() => { setDropState('idle'); resetModal(); }}
                  disabled={uploadState === 'uploading' || uploadState === 'zipping'}
                >
                  Cancel
                </Button>
                {!isRefused && (
                  <Button
                    size="default"
                    onClick={() => { void handleDeploy(); }}
                    disabled={
                      isBusy ||
                      !droppedFile ||
                      (!target && (nameTooShort || !canCreate))
                    }
                    className="min-w-24 max-w-full"
                  >
                    {isBusy ? (
                      <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Publishing…</>
                    ) : uploadState === 'error' ? (
                      'Try again'
                    ) : targetHost ? (
                      <><Rocket className="mr-2 h-4 w-4 shrink-0" /><span className="truncate">Replace {targetHost}</span></>
                    ) : (
                      <><Rocket className="mr-2 h-4 w-4" />Publish</>
                    )}
                  </Button>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
