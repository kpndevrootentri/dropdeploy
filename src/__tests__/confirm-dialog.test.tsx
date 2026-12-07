/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineConfirm } from '@/components/ui/inline-confirm';

function renderDialog(props: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  const onConfirm = jest.fn(async () => {});
  const onClose = jest.fn();
  render(
    <ConfirmDialog title="Delete shop?" description="It is removed for good." confirmLabel="Delete project" destructive
      onConfirm={onConfirm} onClose={onClose} {...props} />
  );
  return { onConfirm: (props.onConfirm as jest.Mock | undefined) ?? onConfirm, onClose };
}

const confirmButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Delete project' });

describe('ConfirmDialog', () => {
  it('shows the title and description, focuses Cancel, and closes on Cancel or Escape without running', async () => {
    const { onConfirm, onClose } = renderDialog();
    expect(screen.getByRole('dialog', { name: 'Delete shop?' })).toBeTruthy();
    expect(screen.getByText('It is removed for good.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps Confirm disabled until the word is typed, ignoring spaces and case, and focuses the word field', async () => {
    const { onConfirm, onClose } = renderDialog({ confirmWord: 'my-project' });
    const field = screen.getByLabelText('Type my-project to confirm');
    await waitFor(() => expect(document.activeElement).toBe(field));

    expect(confirmButton().disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'my-projec' } });
    expect(confirmButton().disabled).toBe(true);
    fireEvent.change(field, { target: { value: '  My-Project ' } });
    expect(confirmButton().disabled).toBe(false);

    await act(async () => { fireEvent.click(confirmButton()); });
    // The typed word goes to the action as typed, so a server-side check can apply the same match.
    expect(onConfirm).toHaveBeenCalledWith('  My-Project ');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open while the action runs and ignores Cancel and Escape until it finishes', async () => {
    let finish!: () => void;
    const onConfirm = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { onClose } = renderDialog({ onConfirm });

    fireEvent.click(confirmButton());
    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { finish(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the error and stays open when the action fails, and can be tried again', async () => {
    const onConfirm = jest.fn()
      .mockRejectedValueOnce(new Error('Not allowed'))
      .mockResolvedValueOnce(undefined);
    const { onClose } = renderDialog({ onConfirm });

    await act(async () => { fireEvent.click(confirmButton()); });
    expect(screen.getByRole('alert').textContent).toBe('Not allowed');
    expect(onClose).not.toHaveBeenCalled();
    expect(confirmButton().disabled).toBe(false);

    await act(async () => { fireEvent.click(confirmButton()); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([new Error(''), 'nope'])('still shows a message when the action fails without one (%p)', async (reason) => {
    const { onClose } = renderDialog({ onConfirm: jest.fn().mockRejectedValueOnce(reason) });

    await act(async () => { fireEvent.click(confirmButton()); });
    expect(screen.getByRole('alert').textContent).toBe('Something went wrong');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('InlineConfirm', () => {
  function renderRow(onConfirm: () => Promise<boolean | void>) {
    const onTriggerClick = jest.fn();
    render(
      <InlineConfirm question="Delete it?" confirmLabel="Yes, delete" confirmAriaLabel="Yes, delete API_KEY" pendingLabel="Deleting" onConfirm={onConfirm}>
        <button type="button" onClick={onTriggerClick}>Delete API_KEY</button>
      </InlineConfirm>
    );
    return onTriggerClick;
  }

  it('asks on the first click (keeping the button own click), focuses Keep, and Keep backs out without running', () => {
    const onConfirm = jest.fn(async () => {});
    const onTriggerClick = renderRow(onConfirm);
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(screen.getByRole('button', { name: 'Delete API_KEY' }));
    expect(onTriggerClick).toHaveBeenCalledTimes(1);
    // The question names the group, so a screen reader reads it along with Keep.
    expect(screen.getByRole('group', { name: 'Delete it?' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep' }));

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByText('Delete it?')).toBeNull();
    // Focus goes back to the first button, not to the page.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete API_KEY' }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('spins while the action runs, then keeps asking unless the action resolves true', async () => {
    let finish!: (value: boolean | void) => void;
    const onConfirm = jest.fn(() => new Promise<boolean | void>((resolve) => { finish = resolve; }));
    renderRow(onConfirm);

    fireEvent.click(screen.getByRole('button', { name: 'Delete API_KEY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete API_KEY' }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Deleting' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Keep' }).disabled).toBe(true);

    // A failed action resolves without true: the question stays for a retry.
    await act(async () => { finish(undefined); });
    expect(screen.getByText('Delete it?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete API_KEY' }));
    await act(async () => { finish(true); });
    expect(screen.queryByText('Delete it?')).toBeNull();
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
