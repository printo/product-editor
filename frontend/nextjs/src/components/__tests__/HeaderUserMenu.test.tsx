import { render, screen } from '@testing-library/react';
import { HeaderUserMenu } from '../HeaderUserMenu';

describe('HeaderUserMenu', () => {
  it('renders the role badge as a link when given a href', () => {
    render(<HeaderUserMenu name="Kanna" roleLabel="Django Admin" roleHref="/django-admin/" onSignOut={() => {}} />);
    const link = screen.getByRole('link', { name: 'Django Admin' });
    expect(link).toHaveAttribute('href', '/django-admin/');
  });

  it('cuts a long name with an ellipsis and keeps the whole name on hover', () => {
    const name = 'Venkatasubramanian Krishnamoorthy';
    render(<HeaderUserMenu name={name} roleLabel="Operations Team" onSignOut={() => {}} />);
    const shown = screen.getByText(name);
    // A width limit on the name: without one it pushes the tabs over the tag filter.
    expect(shown).toHaveClass('truncate', 'lg:max-w-[132px]', 'xl:max-w-[160px]');
    expect(shown).toHaveAttribute('title', name);
  });

  it('never limits the width of the badge, only of the name', () => {
    // The badge is drawn in the device's own font. A limit on the whole block,
    // which clips, cut the badge's first letters wherever that font is wider.
    render(<HeaderUserMenu name="Venkatasubramanian Krishnamoorthy" roleLabel="Operations Team" onSignOut={() => {}} />);
    const badge = screen.getByText('Operations Team');
    const limited = (el: Element) => [...el.classList].filter((c) => /max-w-/.test(c));
    expect(limited(badge)).toEqual([]);
    expect(limited(badge.parentElement!)).toEqual([]);
  });

  it('renders a plain badge when there is no href', () => {
    render(<HeaderUserMenu name="Kanna" roleLabel="Editor" onSignOut={() => {}} />);
    expect(screen.getByText('Editor')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
