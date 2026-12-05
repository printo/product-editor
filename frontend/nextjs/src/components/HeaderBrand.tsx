import Link from 'next/link';

/** Reusable site brand mark — logo + wordmark, links home to the dashboard.
 *  Between md and lg (an upright iPad) only the logo shows: on that width the
 *  bar is one row and the wordmark's 136px are what the page title, the search
 *  box and the tabs need. The link keeps its name for a screen reader. */
export const HeaderBrand = () => {
  return (
    <Link href="/dashboard" aria-label="Product Editor" className="flex items-center gap-3 shrink-0 group transition-opacity hover:opacity-80">
      <div className="w-9 h-9 md:w-10 md:h-10 rounded-lg overflow-hidden motion-safe:group-hover:scale-105 transition-transform shadow-[0_1px_1px_rgba(0,0,0,0.05)] shrink-0">
        <img src="/favicon.png" alt="" width={180} height={180} className="w-full h-full object-cover" />
      </div>
      <h1 className="md:max-lg:hidden text-[13px] md:text-sm font-black text-slate-900 uppercase tracking-tight whitespace-nowrap">
        Product Editor
      </h1>
    </Link>
  );
};
