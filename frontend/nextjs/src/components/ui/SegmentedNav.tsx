'use client';

import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';

export interface SegmentedNavItem {
  href: string;
  label: string;
  active: boolean;
}

interface SegmentedNavProps {
  items: SegmentedNavItem[];
}

/** Reusable pill-style segmented toggle nav — e.g. Header's Dashboard/Templates switch.
 *  The active background slides (spring physics) between items instead of snapping.
 *  Three sizes: the phone's small one, a tighter one from md to xl (the top bar is one
 *  row there with less than 1280px to share), and the full one from xl up. */
export const SegmentedNav = ({ items }: SegmentedNavProps) => {
  const activeIndex = items.findIndex((item) => item.active);
  // With "reduce motion" on, the pill moves straight to the chosen item.
  const reduceMotion = useReducedMotion();

  return (
    <nav className="flex items-center bg-slate-100/80 p-1 rounded-lg border border-slate-200/40 shrink-0 shadow-inner overflow-hidden">
      {/* Positioning context for the pill is this padding-free wrapper, not `nav` itself —
          `nav`'s own p-1 padding sits outside a positioned descendant's containing block
          (percentages resolve against the padding box), so calc-ing left/width against
          `nav` directly drifted the pill by exactly that padding on one side only. */}
      {/* From md to xl the items are grid columns: equal, and each as wide as the widest
          label with its padding. As flex-1 items the row is only as wide as the labels
          added together, shared equally, so the longer label ("Dashboard") is given less
          than it needs and runs to the edge of its pill; with the tighter padding of this
          size there was nothing left on its right at all. */}
      <div className="relative flex items-center w-full md:grid md:grid-flow-col md:auto-cols-fr xl:flex">
        {activeIndex >= 0 && (
          <motion.div
            className="absolute inset-y-0 rounded-lg bg-gradient-to-r from-[#64318E] to-[#F17A26] shadow-md"
            initial={false}
            animate={{
              left: `${(activeIndex / items.length) * 100}%`,
              width: `${100 / items.length}%`,
            }}
            transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 30 }}
          />
        )}
        {items.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={item.active ? 'page' : undefined}
            className={`relative z-10 flex-1 px-2 md:px-2.5 xl:px-5 py-1.5 md:py-2.5 rounded-lg text-[9px] md:text-[12px] xl:text-[13px] font-black uppercase tracking-tight md:tracking-wide xl:tracking-wider transition-colors duration-300 min-w-[58px] md:min-w-[76px] xl:min-w-[100px] text-center whitespace-nowrap ${
              item.active ? 'text-white' : 'text-slate-500 hover:text-slate-600'
            }`}
          >
            {item.label}
          </Link>
        ))}
      </div>
    </nav>
  );
};
