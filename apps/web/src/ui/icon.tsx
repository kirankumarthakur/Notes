import type { LucideIcon } from 'lucide-react';
import { classNames } from './class-names';
import './icon.css';

/** An icon component from `lucide-react`. */
export type IconGlyph = LucideIcon;

export interface IconProps {
  readonly icon: IconGlyph;
  /** `md` (16 px) sits beside text; `lg` (18 px) stands alone in a button. */
  readonly size?: 'md' | 'lg' | undefined;
  readonly className?: string | undefined;
}

/**
 * A decorative icon at the kit's size and stroke weight. It is hidden from assistive technology:
 * whatever it sits in carries the name.
 */
export function Icon({ icon: Glyph, size = 'md', className }: IconProps) {
  return (
    <Glyph
      className={classNames('icon', size === 'lg' && 'icon-lg', className)}
      aria-hidden="true"
      focusable="false"
    />
  );
}
