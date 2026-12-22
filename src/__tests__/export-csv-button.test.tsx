/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ExportCsvButton } from '@/components/features/project/export-csv-button';

beforeEach(() => {
  URL.createObjectURL = jest.fn(() => 'blob:csv');
  URL.revokeObjectURL = jest.fn();
});

it('saves the CSV under the name the server gives', async () => {
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('site-analytics-30d-2026-12-03.csv');
    expect(this.href).toBe('blob:csv');
  });
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200, blob: async () => new Blob(['date,views\n']),
    headers: new Headers({ 'Content-Disposition': 'attachment; filename="site-analytics-30d-2026-12-03.csv"' }),
  })) as unknown as typeof fetch;

  render(<ExportCsvButton projectId="p1" days={30} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  await waitFor(() => expect(click).toHaveBeenCalled());
  expect(global.fetch).toHaveBeenCalledWith('/api/projects/p1/analytics/export?days=30', undefined);
  expect(screen.queryByRole('alert')).toBeNull();
  click.mockRestore();
});

it('shows an error reply instead of saving it as the CSV', async () => {
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click');
  global.fetch = jest.fn(async () => ({
    ok: false, status: 404, json: async () => ({ success: false, error: { message: 'Project not found' } }),
  })) as unknown as typeof fetch;

  render(<ExportCsvButton projectId="p1" days={30} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Project not found');
  expect(click).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});
