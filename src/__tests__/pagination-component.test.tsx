/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { Pagination } from '@/components/ui';

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;

it('shows the range and the page, and steps one page either way', () => {
  const onPageChange = jest.fn();
  render(<Pagination page={2} pageCount={13} total={312} pageSize={25} onPageChange={onPageChange} />);
  expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeTruthy();
  expect(screen.getByText('Showing 26-50 of 312')).toBeTruthy();
  expect(screen.getByText('Page 2 of 13')).toBeTruthy();

  fireEvent.click(button('Previous'));
  fireEvent.click(button('Next'));
  expect(onPageChange.mock.calls).toEqual([[1], [3]]);
});

it('disables Previous on the first page and Next on the last', () => {
  const { rerender } = render(<Pagination page={1} pageCount={13} total={312} pageSize={25} onPageChange={jest.fn()} />);
  expect(button('Previous').disabled).toBe(true);
  expect(button('Next').disabled).toBe(false);

  rerender(<Pagination page={13} pageCount={13} total={312} pageSize={25} onPageChange={jest.fn()} />);
  expect(screen.getByText('Showing 301-312 of 312')).toBeTruthy();
  expect(button('Previous').disabled).toBe(false);
  expect(button('Next').disabled).toBe(true);
});

it('shows the last page when the page asked for is past the end', () => {
  const onPageChange = jest.fn();
  render(<Pagination page={3} pageCount={2} total={50} pageSize={25} onPageChange={onPageChange} />);
  expect(screen.getByText('Showing 26-50 of 50')).toBeTruthy();
  expect(screen.getByText('Page 2 of 2')).toBeTruthy();
  expect(button('Next').disabled).toBe(true);
  fireEvent.click(button('Previous'));
  expect(onPageChange).toHaveBeenCalledWith(1);
});

it('keeps the count but hides the buttons for a single page', () => {
  const { rerender } = render(<Pagination page={1} pageCount={1} total={3} pageSize={25} onPageChange={jest.fn()} />);
  expect(screen.getByText('Showing 1-3 of 3')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();

  rerender(<Pagination page={1} pageCount={1} total={0} pageSize={25} onPageChange={jest.fn()} />);
  expect(screen.getByText('No results')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
