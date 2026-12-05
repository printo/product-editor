import { LogOut } from 'lucide-react';

interface HeaderUserMenuProps {
  name?: string | null;
  roleLabel: string;
  /** When set, the role badge is a link (administrators: the Django admin). */
  roleHref?: string;
  onSignOut: () => void;
}

/** Reusable user identity + sign-out control for the app header. */
export const HeaderUserMenu = ({ name, roleLabel, roleHref, onSignOut }: HeaderUserMenuProps) => {
  const badgeClass = 'text-[10px] md:text-[11px] text-slate-600 font-bold uppercase tracking-widest mt-0.5';
  return (
    <div className="flex items-center gap-3 pl-3 md:pl-0 xl:pl-3 shrink-0">
      {/* A long name is cut with an ellipsis (the whole name shows on hover).
          From lg to xl the bar has no spare width, so 132px (the longest badge,
          "Operations Team", is 126 in the Mac's system font), or the name pushes
          the page title and the search box out. From xl the right-hand column is
          480px: the tabs (241), the gaps and Sign Out leave 160, and a wider name
          spilled out of the column over the tag filter. The limit is on the name,
          not on this block: the badge is drawn in the device's own font, and a
          block narrower than the badge cuts the badge's first letters off. */}
      <div className="hidden lg:flex flex-col items-end whitespace-nowrap overflow-hidden">
        {/* pb/-mb: the cut also clips below the line, and with leading-none that is where a "y" or "g" hangs. */}
        <span title={name || undefined} className="lg:max-w-[132px] xl:max-w-[160px] truncate pb-0.5 -mb-0.5 text-xs md:text-[13px] font-black text-slate-900 leading-none">
          {name || 'User'}
        </span>
        {roleHref ? (
          // A plain <a>, not next/link: /django-admin/ is served by nginx
          // straight to Django and is not a Next.js route, so client-side
          // navigation would 404 against the app router.
          <a
            href={roleHref}
            title="Open the Django admin console"
            className={`${badgeClass} underline decoration-slate-400 underline-offset-2 hover:text-indigo-700 hover:decoration-indigo-700 transition-colors`}
          >
            {roleLabel}
          </a>
        ) : (
          <span className={badgeClass}>
            {roleLabel}
          </span>
        )}
      </div>
      <button
        onClick={onSignOut}
        className="p-1.5 px-2.5 text-rose-500 hover:bg-rose-50 rounded-md border border-transparent hover:border-rose-100 transition-all motion-safe:hover:scale-105 motion-safe:active:scale-95 shrink-0"
        title="Sign Out"
      >
        <LogOut className="w-4 h-4" />
      </button>
    </div>
  );
};
