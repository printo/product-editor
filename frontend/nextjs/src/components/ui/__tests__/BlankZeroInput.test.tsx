import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import BlankZeroInput from '../BlankZeroInput';

function Harness({ start }: { start: number }) {
  const [n, setN] = useState(start);
  return (
    <>
      <BlankZeroInput aria-label="n" value={n} onChange={(e) => setN(Number(e.target.value))} />
      <output data-testid="stored">{n}</output>
    </>
  );
}

describe('BlankZeroInput', () => {
  it('shows nothing for zero', () => {
    render(<Harness start={0} />);
    expect((screen.getByLabelText('n') as HTMLInputElement).value).toBe('');
  });

  it('types without a leading zero and stores the number', () => {
    render(<Harness start={0} />);
    const box = screen.getByLabelText('n') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '5' } });
    expect(box.value).toBe('5');
    expect(screen.getByTestId('stored').textContent).toBe('5');
  });

  it('can be emptied, and rests blank after leaving', () => {
    render(<Harness start={7} />);
    const box = screen.getByLabelText('n') as HTMLInputElement;
    expect(box.value).toBe('7');
    fireEvent.change(box, { target: { value: '' } });
    expect(box.value).toBe('');
    fireEvent.blur(box);
    expect(box.value).toBe('');
  });

  it('shows a grey 0 as placeholder, not as text', () => {
    render(<Harness start={0} />);
    expect((screen.getByLabelText('n') as HTMLInputElement).placeholder).toBe('0');
  });

  it('keeps 0.5 while typing 0 then .5', () => {
    render(<Harness start={0} />);
    const box = screen.getByLabelText('n') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '0' } });
    expect(box.value).toBe('0');
    fireEvent.change(box, { target: { value: '0.5' } });
    expect(box.value).toBe('0.5');
    expect(screen.getByTestId('stored').textContent).toBe('0.5');
  });

  it('follows a change made from outside while focused', () => {
    function Outside() {
      const [n, setN] = useState(3);
      return (
        <>
          <BlankZeroInput aria-label="n" value={n} onChange={(e) => setN(Number(e.target.value))} />
          <button onClick={() => setN(25.4)}>set</button>
        </>
      );
    }
    render(<Outside />);
    const box = screen.getByLabelText('n') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '4' } });
    fireEvent.click(screen.getByText('set'));
    expect(box.value).toBe('25.4');
  });
});
