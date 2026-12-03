import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import NumberField from '../NumberField';

function Harness({ start, min }: { start: number; min?: number }) {
  const [n, setN] = useState(start);
  return (
    <>
      <NumberField label="Bleed" value={n} min={min} onChange={setN} />
      <output data-testid="stored">{n}</output>
    </>
  );
}

describe('NumberField', () => {
  it('can be cleared, and reports 0 for an empty box', () => {
    render(<Harness start={3} />);
    const box = screen.getByLabelText('Bleed') as HTMLInputElement;
    expect(box.value).toBe('3');
    fireEvent.change(box, { target: { value: '' } });
    expect(box.value).toBe('');
    expect(screen.getByTestId('stored').textContent).toBe('0');
  });

  it('shows nothing for zero and hints Required where the minimum is above 0', () => {
    const { rerender } = render(<Harness start={0} min={0} />);
    let box = screen.getByLabelText('Bleed') as HTMLInputElement;
    expect(box.value).toBe('');
    expect(box.placeholder).toBe('0');
    rerender(<Harness start={0} min={1} />);
    box = screen.getByLabelText('Bleed') as HTMLInputElement;
    expect(box.placeholder).toBe('Required');
  });

  it('types a number without a leading zero', () => {
    render(<Harness start={0} />);
    const box = screen.getByLabelText('Bleed') as HTMLInputElement;
    fireEvent.change(box, { target: { value: '5' } });
    expect(box.value).toBe('5');
    expect(screen.getByTestId('stored').textContent).toBe('5');
  });
});
