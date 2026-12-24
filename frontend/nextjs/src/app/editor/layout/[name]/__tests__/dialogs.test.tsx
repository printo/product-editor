import { useState, type ComponentProps, type ReactElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AutoFillPickerDialog } from '../dialogs/AutoFillPickerDialog';
import { BookOverflowDialog } from '../dialogs/BookOverflowDialog';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog';
import { DownloadOptionsDialog } from '../dialogs/DownloadOptionsDialog';
import { EmbedDisclaimerDialog } from '../dialogs/EmbedDisclaimerDialog';
import { OverQuantityDialog } from '../dialogs/OverQuantityDialog';
import { RepickConfirmDialog } from '../dialogs/RepickConfirmDialog';
import { TruncatedImagesDialog } from '../dialogs/TruncatedImagesDialog';
import type { PreSubmitNoticeData } from '../EditorNotices';

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const NO_NOTICES: PreSubmitNoticeData = {
  lowDpiFrames: [], emptySurfaces: [], duplicateFills: [], unprintableTexts: [], totalUploadedCount: 0, qtyNeeded: 0,
};

describe('AutoFillPickerDialog', () => {
  function Picker({ files, needed, uploaded, onConfirm = jest.fn(), onClose = jest.fn() }: {
    files: File[]; needed: number; uploaded: number; onConfirm?: () => void; onClose?: () => void;
  }) {
    const [selected, setSelected] = useState<Set<number>>(new Set());
    return (
      <AutoFillPickerDialog
        qtyUnder={{ needed, uploaded }}
        files={files}
        getFileUrl={f => `blob:${f.name}`}
        pickerSelected={selected}
        setPickerSelected={setSelected}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );
  }

  it('shows every photo and how many slots are left', async () => {
    render(<Picker files={[photo('a.jpg'), photo('b.jpg')]} needed={5} uploaded={2} />);
    expect(screen.getByRole('dialog', { name: 'Choose images to repeat' }))
      .toHaveTextContent('Tap up to 3 images to duplicate into the remaining slots.');
    // No createImageBitmap here, so no preview can be made: the original shows.
    await waitFor(() => expect(screen.getByRole('img', { name: 'a.jpg' })).toHaveAttribute('src', 'blob:a.jpg'));
  });

  it('shows a small preview instead of the original where the browser can make one', async () => {
    const close = jest.fn();
    const g = globalThis as { createImageBitmap?: unknown };
    const saved = { bitmap: g.createImageBitmap, ctx: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob, url: URL.createObjectURL };
    const resize = jest.fn(async () => ({ width: 320, height: 240, close }));
    g.createImageBitmap = resize;
    HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: jest.fn() })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) { cb(new Blob(['x'], { type: 'image/jpeg' })); };
    URL.createObjectURL = () => 'blob:thumb';
    try {
      render(<Picker files={[photo('a.jpg')]} needed={2} uploaded={1} />);
      await waitFor(() => expect(screen.getByRole('img', { name: 'a.jpg' })).toHaveAttribute('src', 'blob:thumb'));
      expect(resize).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ resizeWidth: 320 }));
      expect(close).toHaveBeenCalled();
    } finally {
      g.createImageBitmap = saved.bitmap;
      HTMLCanvasElement.prototype.getContext = saved.ctx;
      HTMLCanvasElement.prototype.toBlob = saved.toBlob;
      URL.createObjectURL = saved.url;
    }
  });

  it('says image and slot for a single remaining slot', () => {
    render(<Picker files={[photo('a.jpg')]} needed={2} uploaded={1} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('Tap up to 1 image to duplicate into the remaining slot.');
  });

  it('toggles photos and confirms only with at least one selected', () => {
    const onConfirm = jest.fn();
    render(<Picker files={[photo('a.jpg'), photo('b.jpg')]} needed={5} uploaded={2} onConfirm={onConfirm} />);
    expect(screen.getByRole('button', { name: 'Select at least one image' })).toBeDisabled();
    const a = screen.getByRole('button', { name: 'a.jpg' });
    fireEvent.click(a);
    expect(a).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'b.jpg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use 2 selected to fill 3 slots' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(a);
    expect(a).toHaveAttribute('aria-pressed', 'false');
  });

  it('closes', () => {
    const onClose = jest.fn();
    render(<Picker files={[photo('a.jpg')]} needed={2} uploaded={1} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('DeleteConfirmDialog', () => {
  it('removes the photo or cancels', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<DeleteConfirmDialog onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByText('Remove image?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('RepickConfirmDialog', () => {
  it('says how many edited pages would lose their adjustments', () => {
    const { rerender } = render(<RepickConfirmDialog losingCount={1} onDecide={jest.fn()} />);
    expect(screen.getByRole('alertdialog', { name: 'Replacing photos will discard edits' }))
      .toHaveTextContent('One page you edited uses photos that are not in the new selection');
    rerender(<RepickConfirmDialog losingCount={3} onDecide={jest.fn()} />);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('3 pages you edited use photos that are not in the new selection');
  });

  it('replaces anyway or keeps the edits', () => {
    const onDecide = jest.fn();
    render(<RepickConfirmDialog losingCount={2} onDecide={onDecide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Replace anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep my edits' }));
    expect(onDecide.mock.calls).toEqual([[true], [false]]);
  });
});

describe('OverQuantityDialog', () => {
  it('offers only "keep first N" or "choose again" — the quantity is a hard cap', () => {
    const onDecide = jest.fn();
    render(<OverQuantityDialog orderQty={5} selectedCount={8} onDecide={onDecide} />);
    expect(screen.getByRole('alertdialog', { name: 'More images than ordered' }))
      .toHaveTextContent('Your order is for 5 images but you selected 8. Only 5 can be printed on this order');
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Keep first 5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose again' }));
    expect(onDecide.mock.calls).toEqual([[true], [false]]);
  });

  it('says image for an order of one', () => {
    render(<OverQuantityDialog orderQty={1} selectedCount={2} onDecide={jest.fn()} />);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Your order is for 1 image but you selected 2.');
  });

  it('explains a one-design product instead of naming the order quantity', () => {
    render(<OverQuantityDialog oneDesign orderQty={1} selectedCount={3} onDecide={jest.fn()} />);
    const dialog = screen.getByRole('alertdialog', { name: 'One design per order' });
    expect(dialog).toHaveTextContent('It takes 1 image but you selected 3.');
    expect(dialog).not.toHaveTextContent('Your order is for');
  });
});

describe('TruncatedImagesDialog', () => {
  it('names a cut-off file and offers to remove it or keep it', () => {
    const onDecide = jest.fn();
    render(<TruncatedImagesDialog badFiles={[photo('beach.jpg')]} onDecide={onDecide} />);
    expect(screen.getByText('Incomplete image detected')).toBeInTheDocument();
    expect(screen.getByText('• beach.jpg')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep anyway' }));
    expect(onDecide.mock.calls).toEqual([['remove'], ['keep']]);
  });

  it('counts and lists several', () => {
    render(<TruncatedImagesDialog badFiles={[photo('a.jpg'), photo('b.jpg')]} onDecide={jest.fn()} />);
    expect(screen.getByText('2 incomplete images detected')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Remove them' })).toBeInTheDocument();
  });
});

describe('BookOverflowDialog', () => {
  it('explains how many photos fit and offers to extend the book or keep its pages', () => {
    const onDecide = jest.fn();
    const overflow = { files: Array.from({ length: 30 }, (_, i) => photo(`p${i}.jpg`)), currentCapacity: 24, suggestedCount: 32, roomAfter: 32 };
    render(<BookOverflowDialog overflow={overflow} pageCount={24} onDecide={onDecide} />);
    expect(screen.getByText("30 photos won't all fit on 24 pages")).toBeInTheDocument();
    expect(screen.getByText('Only 24 of these photos fit in the empty pages. Extend to 32 pages to fit them all?'))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Extend to 32 pages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep 24 pages' }));
    expect(onDecide.mock.calls).toEqual([['extend'], ['keep']]);
  });

  it('says so when even the most pages cannot hold them all', () => {
    const overflow = { files: Array.from({ length: 10 }, (_, i) => photo(`p${i}.jpg`)), currentCapacity: 0, suggestedCount: 16, roomAfter: 4 };
    render(<BookOverflowDialog overflow={overflow} pageCount={12} onDecide={jest.fn()} />);
    expect(screen.getByText('Every page already has a photo. 16 pages is the most this book can have, and fits 4 of them. Extend?'))
      .toBeInTheDocument();
  });
});

describe('DownloadOptionsDialog', () => {
  function setup(overrides: Partial<ComponentProps<typeof DownloadOptionsDialog>> = {}) {
    const props = {
      ...NO_NOTICES,
      disclaimerChecked: false, onDisclaimerChange: jest.fn(),
      includeUploads: false, onIncludeUploadsChange: jest.fn(),
      onClose: jest.fn(), onDownloadZip: jest.fn(), onImposition: jest.fn(),
      ...overrides,
    };
    return { ...render(<DownloadOptionsDialog {...props} />), props };
  }

  it('keeps both download options disabled until the disclaimer is ticked', () => {
    const { rerender, props } = setup();
    expect(screen.getByRole('button', { name: /ZIP Archive/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Imposition/ })).toBeDisabled();
    rerender(<DownloadOptionsDialog {...props} disclaimerChecked />);
    fireEvent.click(screen.getByRole('button', { name: /ZIP Archive/ }));
    expect(props.onDownloadZip).toHaveBeenCalledTimes(1);
    expect(props.onImposition).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Imposition/ }));
    expect(props.onImposition).toHaveBeenCalledTimes(1);
    expect(props.onDownloadZip).toHaveBeenCalledTimes(1);
  });

  it('offers no print sheet when none is given (a vector layout)', () => {
    setup({ onImposition: undefined, disclaimerChecked: true });
    expect(screen.getByRole('button', { name: /ZIP Archive/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Imposition/ })).toBeNull();
  });

  it('reports the disclaimer and the include-uploads checkbox', () => {
    const { props } = setup();
    const [disclaimer, uploads] = screen.getAllByRole('checkbox');
    fireEvent.click(disclaimer);
    fireEvent.click(uploads);
    expect(props.onDisclaimerChange).toHaveBeenCalledWith(true);
    expect(props.onIncludeUploadsChange).toHaveBeenCalledWith(true);
  });

  it('closes from the X button and from the backdrop', () => {
    const { container, props } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(container.querySelector('.backdrop-blur-md')!);
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it('shows the pre-submit notices', () => {
    setup({ totalUploadedCount: 3, qtyNeeded: 5 });
    expect(screen.getByText('You have uploaded only 3 out of 5 photos')).toBeInTheDocument();
  });

  it('lists text the print cannot draw, and still lets the download go ahead', () => {
    const { props } = setup({
      disclaimerChecked: true,
      unprintableTexts: [{ where: 'Image 3', chars: ['\u{1F57A}', '\u{1F3B6}'] }],
    });
    expect(screen.getByText('Some of your text won’t print')).toBeInTheDocument();
    expect(screen.getByText('Image 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /ZIP Archive/ }));
    expect(props.onDownloadZip).toHaveBeenCalledTimes(1);
  });
});

describe('EmbedDisclaimerDialog', () => {
  function setup(overrides: Partial<ComponentProps<typeof EmbedDisclaimerDialog>> = {}) {
    const props = {
      ...NO_NOTICES,
      disclaimerChecked: false, onDisclaimerChange: jest.fn(),
      onClose: jest.fn(), onProceed: jest.fn(),
      ...overrides,
    };
    return { ...render(<EmbedDisclaimerDialog {...props} />), props };
  }

  it('proceeds only once the disclaimer is ticked', () => {
    const { rerender, props } = setup();
    expect(screen.getByRole('button', { name: 'Yes, Proceed' })).toBeDisabled();
    rerender(<EmbedDisclaimerDialog {...props} disclaimerChecked />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
    expect(props.onProceed).toHaveBeenCalledTimes(1);
  });

  it('reports the disclaimer checkbox', () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(props.onDisclaimerChange).toHaveBeenCalledWith(true);
  });

  it('closes from Go Back, the X button and the backdrop', () => {
    const { container, props } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Go Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(container.querySelector('.backdrop-blur-md')!);
    expect(props.onClose).toHaveBeenCalledTimes(3);
  });

  it('shows the pre-submit notices', () => {
    setup({ emptySurfaces: [{ key: 'back', label: 'Back', prints: 'nothing' }] });
    expect(screen.getByText('One side has no photo')).toBeInTheDocument();
  });

  it('lists text the print cannot draw, and still lets the customer continue', () => {
    const { props } = setup({
      disclaimerChecked: true,
      unprintableTexts: [
        { where: 'Image 1', chars: ['\u{1F57A}'] }, { where: 'Image 2', chars: ['\u{1F3B6}'] },
        { where: 'Image 3', chars: ['\u2764\uFE0F'] }, { where: 'Image 4', chars: ['\u{1F525}'] },
      ],
    });
    expect(screen.getByText('Some of your text won’t print')).toBeInTheDocument();
    expect(screen.getByText('Image 1, Image 2, Image 3 and 1 more')).toBeInTheDocument();
    expect(screen.queryByText(/Image 4/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
    expect(props.onProceed).toHaveBeenCalledTimes(1);
  });
});

describe('dialog semantics for screen readers', () => {
  const cases: Array<{
    label: string; role: 'dialog' | 'alertdialog'; name: string; description?: string; firstFocus: string; dialog: () => ReactElement;
  }> = [
    {
      label: 'delete', firstFocus: 'Cancel', role: 'alertdialog', name: 'Remove image?',
      description: 'This image will be removed from the canvas. This cannot be undone.',
      dialog: () => <DeleteConfirmDialog onConfirm={jest.fn()} onCancel={jest.fn()} />,
    },
    {
      label: 're-pick', firstFocus: 'Keep my edits', role: 'alertdialog', name: 'Replacing photos will discard edits',
      dialog: () => <RepickConfirmDialog losingCount={2} onDecide={jest.fn()} />,
    },
    {
      label: 'over-quantity', firstFocus: 'Keep first 5', role: 'alertdialog', name: 'More images than ordered',
      dialog: () => <OverQuantityDialog orderQty={5} selectedCount={8} onDecide={jest.fn()} />,
    },
    {
      label: 'incomplete images', firstFocus: 'Remove them', role: 'alertdialog', name: '2 incomplete images detected',
      description: 'These files look cut off (often from an interrupted download or transfer) and may print with a missing or grey edge:',
      dialog: () => <TruncatedImagesDialog badFiles={[photo('a.jpg'), photo('b.jpg')]} onDecide={jest.fn()} />,
    },
    {
      label: 'book overflow', firstFocus: 'Extend to 4 pages', role: 'alertdialog', name: "3 photos won't all fit on 2 pages",
      description: 'Only 2 of these photos fit in the empty pages. Extend to 4 pages to fit them all?',
      dialog: () => (
        <BookOverflowDialog
          overflow={{ files: [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')], currentCapacity: 2, suggestedCount: 4, roomAfter: 4 }}
          pageCount={2}
          onDecide={jest.fn()}
        />
      ),
    },
    {
      label: 'auto-fill picker', firstFocus: 'Close', role: 'dialog', name: 'Choose images to repeat',
      dialog: () => (
        <AutoFillPickerDialog
          qtyUnder={{ needed: 3, uploaded: 1 }} files={[photo('a.jpg')]} getFileUrl={() => 'blob:a'}
          pickerSelected={new Set()} setPickerSelected={jest.fn()} onClose={jest.fn()} onConfirm={jest.fn()}
        />
      ),
    },
    {
      label: 'download options', firstFocus: 'Close', role: 'dialog', name: 'Ready to Download?',
      description: 'Please review and confirm before generating your print-ready files.',
      dialog: () => (
        <DownloadOptionsDialog
          {...NO_NOTICES} disclaimerChecked={false} onDisclaimerChange={jest.fn()} includeUploads={false}
          onIncludeUploadsChange={jest.fn()} onClose={jest.fn()} onDownloadZip={jest.fn()} onImposition={jest.fn()}
        />
      ),
    },
    {
      label: 'embed disclaimer', firstFocus: 'Close', role: 'dialog', name: 'Ready to Submit?',
      description: 'Please confirm before sending your design for production.',
      dialog: () => (
        <EmbedDisclaimerDialog {...NO_NOTICES} disclaimerChecked={false} onDisclaimerChange={jest.fn()} onClose={jest.fn()} onProceed={jest.fn()} />
      ),
    },
  ];

  it.each(cases)('$label: a modal $role named "$name"', ({ role, name, description, dialog }) => {
    render(dialog());
    const el = screen.getByRole(role, { name });
    expect(el).toHaveAttribute('aria-modal', 'true');
    if (description) expect(el).toHaveAccessibleDescription(description);
  });

  // The two destructive confirms start on their safe choice; the rest on their first control.
  it.each(cases)('$label: takes focus on "$firstFocus" when it opens and gives it back when it closes', ({ firstFocus, dialog }) => {
    function Page({ open }: { open: boolean }) {
      return (
        <>
          <button>Opener</button>
          {open && dialog()}
        </>
      );
    }
    const { rerender } = render(<Page open={false} />);
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    rerender(<Page open />);
    expect(screen.getByRole('button', { name: firstFocus })).toHaveFocus();
    rerender(<Page open={false} />);
    expect(opener).toHaveFocus();
  });
});
