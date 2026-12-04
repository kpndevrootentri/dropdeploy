/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import dynamic from 'next/dynamic';
import { chunkErrorFallback } from '@/lib/chunk-error';

it('shows a Reload button in place of a part whose code fails to load, and leaves the rest of the page alone', async () => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  const error = new Error('Loading chunk 123 failed');
  const Broken = dynamic(() => Promise.reject(error).catch(chunkErrorFallback), { loading: () => null });
  render(
    <>
      <input aria-label="Typed elsewhere" defaultValue="unsaved" />
      <Broken />
    </>,
  );

  expect(await screen.findByRole('button', { name: 'Reload' })).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('could not load');
  expect((screen.getByLabelText('Typed elsewhere') as HTMLInputElement).value).toBe('unsaved');
  expect(logged).toHaveBeenCalledWith(error);
  logged.mockRestore();
});
