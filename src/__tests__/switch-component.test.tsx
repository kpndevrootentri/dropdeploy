/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { Switch } from '@/components/ui';

it('is a switch named by its title that reports and flips its state', () => {
  const onCheckedChange = jest.fn();
  render(
    <div>
      <p id="t">Private URL</p>
      <p id="d">Only granted users can open it</p>
      <Switch checked={false} onCheckedChange={onCheckedChange} aria-labelledby="t" aria-describedby="d" />
    </div>
  );
  const sw = screen.getByRole('switch', { name: 'Private URL' });
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(sw.getAttribute('aria-describedby')).toBe('d');

  fireEvent.click(sw);
  expect(onCheckedChange).toHaveBeenCalledWith(true);
});

it('does not toggle while disabled', () => {
  const onCheckedChange = jest.fn();
  render(<Switch checked disabled onCheckedChange={onCheckedChange} aria-labelledby="x" />);
  const sw = screen.getByRole('switch');
  expect(sw.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(sw);
  expect(onCheckedChange).not.toHaveBeenCalled();
});
