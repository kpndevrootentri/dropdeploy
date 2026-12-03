/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DragDropZone } from '@/components/features/drag-drop-zone';
import { UPLOAD_MAX_EXTRACTED_BYTES, UPLOAD_MAX_FILE_BYTES, UPLOAD_MAX_FILES } from '@/lib/upload-utils';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

// A stand-in JSZip: records the paths added and lets each test drive generateAsync.
const zipped: string[] = [];
let generate: (onUpdate: (meta: { percent: number }) => void) => Promise<Blob>;
jest.mock('jszip', () => ({
  __esModule: true,
  default: class {
    file(path: string): void { zipped.push(path); }
    generateAsync(_opts: unknown, onUpdate: (meta: { percent: number }) => void): Promise<Blob> {
      return generate(onUpdate);
    }
  },
}));

const opened: string[] = [];
class FakeXhr {
  upload = {};
  withCredentials = false;
  open(_method: string, url: string): void { opened.push(url); }
  send(): void {}
  abort(): void {}
}

beforeEach(() => {
  opened.length = 0;
  zipped.length = 0;
  generate = async () => new Blob(['zip']);
  (global as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
});

function sized(file: File, size: number): File {
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function fileEntry(name: string, size = 10): FileSystemFileEntry & { file: jest.Mock } {
  const f = sized(new File(['x'], name), size);
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: jest.fn((ok: (f: File) => void) => ok(f)),
  } as unknown as FileSystemFileEntry & { file: jest.Mock };
}

function dirEntry(name: string, children: FileSystemEntry[]): FileSystemDirectoryEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let done = false;
      return {
        // Real readers hand out batches until an empty one.
        readEntries: (ok: (entries: FileSystemEntry[]) => void) => {
          ok(done ? [] : children);
          done = true;
        },
      };
    },
  } as unknown as FileSystemDirectoryEntry;
}

function drop(entries: FileSystemEntry[]): void {
  fireEvent.drop(window, {
    dataTransfer: {
      items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry })),
      files: [],
    },
  });
}

function publish(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
}

/** A refused drop leaves nothing to name or publish: only Cancel remains. */
function expectRefused(): void {
  expect(screen.queryByLabelText('Where should this go?')).toBeNull();
  expect(screen.queryByLabelText('What do you want to call your site?')).toBeNull();
  expect(screen.queryByRole('button', { name: /Try again|Publish/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
}

describe('DragDropZone: size checks before upload', () => {
  it('refuses a picked file over the upload limit without uploading it', () => {
    const { container } = render(<DragDropZone uploadProjects={[{ id: 'p1', name: 'site', slug: 'site' }]} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const big = sized(new File(['x'], 'site.zip', { type: 'application/zip' }), UPLOAD_MAX_FILE_BYTES + 1);
    fireEvent.change(input, { target: { files: [big] } });

    expect(screen.getByText(`This file is over ${UPLOAD_MAX_FILE_BYTES / 1024 / 1024} MB, the upload limit.`)).toBeTruthy();
    expectRefused();
    expect(opened).toEqual([]);
  });

  it('accepts a file of exactly the limit', () => {
    const { container } = render(<DragDropZone />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [sized(new File(['x'], 'site.zip'), UPLOAD_MAX_FILE_BYTES)] } });
    publish();
    expect(opened).toEqual(['/api/projects/upload']);
  });

  it('refuses a dropped file over the limit too', () => {
    render(<DragDropZone />);
    const big = sized(new File(['x'], 'page.html', { type: 'text/html' }), UPLOAD_MAX_FILE_BYTES + 1);
    fireEvent.drop(window, { dataTransfer: { items: [], files: [big] } });
    expect(screen.getByText(/This file is over 50 MB/)).toBeTruthy();
  });
});

describe('DragDropZone: dropped folders', () => {
  it('leaves .git out of the zip', async () => {
    render(<DragDropZone />);
    drop([dirEntry('portfolio', [
      fileEntry('index.html'),
      dirEntry('.git', [fileEntry('HEAD')]),
      dirEntry('assets', [fileEntry('app.js'), dirEntry('.git', [fileEntry('x')])]),
    ])]);
    publish();

    await waitFor(() => expect(opened).toEqual(['/api/projects/upload']));
    expect(zipped).toEqual(['portfolio/index.html', 'portfolio/assets/app.js']);
  });

  it('refuses a folder holding node_modules as a project folder, not its build output', async () => {
    const generateSpy = jest.fn(generate);
    generate = generateSpy;
    render(<DragDropZone />);
    drop([dirEntry('my-app', [
      fileEntry('index.html'),
      dirEntry('src', [fileEntry('main.tsx')]),
      dirEntry('node_modules', [fileEntry('react.js')]),
    ])]);
    publish();

    expect(await screen.findByText(/This looks like your project folder, not its build output\. Drop your build output folder/)).toBeTruthy();
    expect(generateSpy).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    expectRefused();
  });

  it.each([
    ['a build folder', (): FileSystemEntry[] => [dirEntry('dist', [fileEntry('index.html'), dirEntry('assets', [dirEntry('node_modules', [fileEntry('font.ttf')])])])], 'dist/assets/node_modules/font.ttf'],
    ['its contents', (): FileSystemEntry[] => [fileEntry('index.html'), dirEntry('assets', [dirEntry('node_modules', [fileEntry('font.ttf')])])], 'assets/node_modules/font.ttf'],
  ])('publishes a node_modules folder below the site root, as dropping %s', async (_label, entries, path) => {
    render(<DragDropZone />);
    drop(entries());
    publish();

    await waitFor(() => expect(opened).toEqual(['/api/projects/upload']));
    expect(zipped).toContain(path);
  });

  it('refuses node_modules among several dropped items', async () => {
    render(<DragDropZone />);
    drop([fileEntry('index.html'), dirEntry('node_modules', [fileEntry('react.js')])]);
    publish();

    expect(await screen.findByText(/This looks like your project folder/)).toBeTruthy();
    expect(opened).toEqual([]);
  });

  it('stops reading once the folder passes the file count limit', async () => {
    const files = Array.from({ length: UPLOAD_MAX_FILES + 2 }, (_, i) => fileEntry(`${i}.png`));
    render(<DragDropZone />);
    drop([dirEntry('photos', files)]);
    publish();

    expect(await screen.findByText(`Your site has more than ${UPLOAD_MAX_FILES} files. Drop your build output folder (dist, build or out) instead.`)).toBeTruthy();
    expect(files[UPLOAD_MAX_FILES].file).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('accepts a folder of exactly the file count limit', async () => {
    render(<DragDropZone />);
    drop([dirEntry('photos', Array.from({ length: UPLOAD_MAX_FILES }, (_, i) => fileEntry(`${i}.png`)))]);
    publish();
    await waitFor(() => expect(opened).toEqual(['/api/projects/upload']));
  });

  it('stops reading once the folder passes the limit, before zipping or uploading', async () => {
    const half = UPLOAD_MAX_EXTRACTED_BYTES / 2;
    const last = fileEntry('c.png');
    const generateSpy = jest.fn(generate);
    generate = generateSpy;
    render(<DragDropZone />);
    drop([dirEntry('photos', [fileEntry('a.png', half), fileEntry('b.png', half + 1), last])]);
    publish();

    expect(await screen.findByText(/Your site is over 100 MB\. Drop your build output folder/)).toBeTruthy();
    expect(last.file).not.toHaveBeenCalled();
    expect(generateSpy).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    // Trying again would fail the same way.
    expectRefused();
  });

  it('refuses a folder still over the upload limit once zipped', async () => {
    generate = async () => sized(new File(['x'], 'z'), UPLOAD_MAX_FILE_BYTES + 1);
    render(<DragDropZone />);
    drop([dirEntry('photos', [fileEntry('index.html')])]);
    publish();

    expect(await screen.findByText(/Your site is over 50 MB even when zipped/)).toBeTruthy();
    expect(opened).toEqual([]);
  });

  it('shows the real compression progress', async () => {
    let finish!: () => void;
    generate = (onUpdate) => new Promise((resolve) => {
      onUpdate({ percent: 41.6 });
      finish = () => resolve(new Blob(['zip']));
    });
    render(<DragDropZone />);
    drop([dirEntry('portfolio', [fileEntry('index.html')])]);
    publish();

    expect(await screen.findByText('42%')).toBeTruthy();
    expect(screen.getByText('Compressing your folder…')).toBeTruthy();
    finish();
    await waitFor(() => expect(opened).toEqual(['/api/projects/upload']));
    // The upload starts its own count from zero.
    expect(screen.getByText('0%')).toBeTruthy();
  });
});

describe('DragDropZone: several dropped files', () => {
  it('publishes them together as one site, at the root of the zip', async () => {
    render(<DragDropZone uploadProjects={[{ id: 'p1', name: 'index', slug: 'index' }]} />);
    drop([fileEntry('index.html'), fileEntry('style.css'), fileEntry('script.js')]);

    expect(screen.getByText('index.html and 2 more')).toBeTruthy();
    // No single name to go by: a new site, not a guess at one to replace.
    expect((screen.getByLabelText('Where should this go?') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('What do you want to call your site?') as HTMLInputElement).value).toBe('my-site');
    publish();

    await waitFor(() => expect(opened).toEqual(['/api/projects/upload']));
    expect(zipped).toEqual(['index.html', 'style.css', 'script.js']);
  });

  it('refuses several files without an index.html, which the server would not find', () => {
    render(<DragDropZone />);
    drop([fileEntry('portfolio.html'), fileEntry('style.css'), dirEntry('pages', [fileEntry('index.html')])]);
    expect(screen.getByText(/Include an index\.html \(your home page\) when you drop several files/)).toBeTruthy();
    expectRefused();
  });

  it('asks for a ZIP file on its own rather than nesting it', () => {
    render(<DragDropZone />);
    drop([fileEntry('site.zip'), fileEntry('extra.html')]);
    expect(screen.getByText('Drop a ZIP file on its own, not together with other files.')).toBeTruthy();
  });
});
