/**
 * @jest-environment jsdom
 */
import { copyToClipboard } from '@/components/ui/copy-value';

describe('copyToClipboard', () => {
  const setClipboard = (clipboard: unknown): void => {
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  };

  it('resolves true once the text is written', async () => {
    const writeText = jest.fn(async () => {});
    setClipboard({ writeText });
    await expect(copyToClipboard('https://example.test')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://example.test');
  });

  it('resolves false when the browser refuses', async () => {
    setClipboard({ writeText: jest.fn(async () => { throw new Error('denied'); }) });
    await expect(copyToClipboard('x')).resolves.toBe(false);
  });

  it('resolves false where there is no clipboard (insecure context)', async () => {
    setClipboard(undefined);
    await expect(copyToClipboard('x')).resolves.toBe(false);
  });
});
