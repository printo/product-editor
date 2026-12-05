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
    expect(shown).toHaveClass('truncate', 'max-w-full');
    expect(shown).toHaveAttribute('title', name);
    // A width limit on the block: without one the name pushes the tabs over the tag filter.
    expect(shown.parentElement).toHaveClass('lg:max-w-[132px]', 'xl:max-w-[160px]');
  });

  it('renders a plain badge when there is no href', () => {
    render(<HeaderUserMenu name="Kanna" roleLabel="Editor" onSignOut={() => {}} />);
    expect(screen.getByText('Editor')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
