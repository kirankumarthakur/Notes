import type { ComponentProps } from 'react';
import { classNames } from './class-names';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import type { PlacementSide } from './placement';
import { Tooltip } from './tooltip';
import './icon-button.css';

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'aria-label'> {
  /** The accessible name, and the text of the tooltip. Required: an icon alone says nothing. */
  readonly label: string;
  /** The icon. For a custom glyph (a pen preset drawn in its own colour) pass children instead. */
  readonly icon?: IconGlyph | undefined;
  /** A shortcut hint for the tooltip as it should read, e.g. "Ctrl+Z" or "⌘Z". */
  readonly shortcut?: string | undefined;
  /** `ghost` (default) for bars and toolbars; `secondary` where the button stands alone. */
  readonly variant?: 'ghost' | 'secondary' | undefined;
  /** Makes this a toggle and sets its state — the active tool, a mode that is on. */
  readonly isPressed?: boolean | undefined;
  /** Default `bottom`: most icon buttons live in bars along the top. */
  readonly tooltipSide?: PlacementSide | undefined;
  /** Set false where a tooltip would be noise, e.g. beside a visible text label. */
  readonly hasTooltip?: boolean | undefined;
}

/** A square button showing only an icon, named by its label and explained by a tooltip. */
export function IconButton({
  label,
  icon,
  shortcut,
  variant = 'ghost',
  isPressed,
  tooltipSide = 'bottom',
  hasTooltip = true,
  className,
  children,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip
      content={label}
      shortcut={shortcut}
      side={tooltipSide}
      isLabel
      // An open menu or popover already explains the button, and would sit under the tooltip.
      isDisabled={!hasTooltip || rest['aria-expanded'] === true}
    >
      <button
        {...rest}
        type={type}
        aria-label={label}
        aria-pressed={isPressed}
        className={classNames(
          'icon-button',
          variant === 'secondary' && 'icon-button-secondary',
          className,
        )}
      >
        {icon !== undefined ? <Icon icon={icon} size="lg" /> : null}
        {children}
      </button>
    </Tooltip>
  );
}
