/**
 * The staff top bar's width rules. Jest has no layout engine, so these read
 * the classes; the measured check, from 768px to a laptop on the real pages,
 * is `expectTopBarFits` in e2e/dashboard.spec.ts.
 *
 * The bar is fixed to the window. Until 2026-12-05 its two side columns were
 * 480px each from md (768px) up: 1040px with the padding, so on anything
 * narrower the tabs, the person's name and Sign Out sat past the right edge
 * where nothing could scroll to them.
 */
import { useEffect } from 'react';
import { render, screen } from '@testing-library/react';
import { Header } from '../Header';
import { HeaderProvider, useHeader } from '@/context/HeaderContext';

jest.mock('next/navigation', () => ({ usePathname: () => '/editor/layout/some_layout' }));
jest.mock('next-auth/react', () => {
  const session = {
    data: { user: { name: 'Venkatasubramanian Krishnamoorthy' }, is_staff: false, is_ops_team: true, registration_status: 'ACTIVE' },
    status: 'authenticated',
  };
  return { useSession: () => session, signOut: jest.fn() };
});

function FillBar({ title, search }: { title: string; search: boolean }) {
  const { setTitle, setCenterActions, setRightActions } = useHeader();
  useEffect(() => {
    setTitle(title);
    setCenterActions(search ? <input placeholder="Filter" /> : null);
    setRightActions(title ? <button>Back to Layouts</button> : null);
  }, [title, search, setTitle, setCenterActions, setRightActions]);
  return null;
}

function renderBar(props: { title: string; search: boolean }) {
  const { container } = render(
    <HeaderProvider>
      <FillBar {...props} />
      <Header />
    </HeaderProvider>,
  );
  const row = container.querySelector('header > div') as HTMLElement;
  const [left, centre, right] = [...row.children] as HTMLElement[];
  return { left, centre, right };
}

/** Classes that hold a box to a pixel width on a window narrower than xl (1280px). */
const fixedWidthBelowXl = (el: Element) => [...el.classList].filter((c) => /^((sm|md|lg):)?w-\[\d+px\]$/.test(c));

describe('Header', () => {
  it('holds the side columns to a fixed width only from xl up', async () => {
    const { left, centre, right } = renderBar({ title: 'Preview Canvas', search: false });
    const title = await screen.findByText('Preview Canvas');
    for (const box of [left, centre, right, title.parentElement!]) {
      expect(fixedWidthBelowXl(box)).toEqual([]);
    }
    expect(left).toHaveClass('xl:w-[480px]');
    expect(right).toHaveClass('xl:w-[480px]');
  });

  it('lets the page title give way, never the controls on the right', async () => {
    const { left, right } = renderBar({ title: 'Preview Canvas', search: false });
    const title = await screen.findByText('Preview Canvas');
    expect(title).toHaveClass('truncate');
    expect(title.parentElement).toHaveClass('min-w-0');
    expect(title.parentElement).not.toHaveClass('md:shrink-0');
    expect(left).toHaveClass('min-w-0');
    expect(left).not.toHaveClass('md:shrink-0');
    expect(right).toHaveClass('shrink-0');
    expect(screen.getByRole('button', { name: 'Back to Layouts' })).toBeInTheDocument();
    // Both tabs and Sign Out are in the row at every width from md up.
    expect(right).toContainElement(screen.getByRole('link', { name: 'Layouts' }));
    expect(right).toContainElement(screen.getByTitle('Sign Out'));
  });

  it('keeps the brand from shrinking on a page with a search box and no title', async () => {
    const { left } = renderBar({ title: '', search: true });
    await screen.findAllByPlaceholderText('Filter');
    expect(left).toHaveClass('md:shrink-0');
    expect(fixedWidthBelowXl(left)).toEqual([]);
  });

  it('shows the logo alone between md and lg, and a screen reader still has the heading and the link name', () => {
    renderBar({ title: 'Preview Canvas', search: false });
    const home = screen.getByRole('link', { name: 'Product Editor' });
    expect(home).toHaveAttribute('href', '/dashboard');
    // Moved out of sight, not removed: display:none would take the heading away from a screen reader too.
    const wordmark = screen.getByRole('heading', { name: 'Product Editor' });
    expect(wordmark).toHaveClass('md:max-lg:sr-only');
    expect(wordmark).not.toHaveClass('md:max-lg:hidden');
  });
});
