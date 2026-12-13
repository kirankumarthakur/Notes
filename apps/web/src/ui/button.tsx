import type { ComponentProps, MouseEvent } from 'react';
import { classNames } from './class-names';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import { Spinner } from './spinner';
import './button.css';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps extends ComponentProps<'button'> {
  /**
   * `primary` for the one main action of a view, `secondary` (default) for the others, `ghost`
   * for quiet actions inside bars and lists, `danger` for the confirming button of something
   * that cannot be undone.
   */
  readonly variant?: ButtonVariant | undefined;
  /** Shown before the label. */
  readonly icon?: IconGlyph | undefined;
  /**
   * The action is under way: a spinner replaces the icon and presses are ignored. The button
   * stays focusable so that keyboard focus is not thrown away while waiting.
   */
  readonly isBusy?: boolean | undefined;
}

/** A button with a text label. For an icon alone use `IconButton`, which requires a name. */
export function Button({
  variant = 'secondary',
  icon,
  isBusy = false,
  className,
  children,
  onClick,
  type = 'button',
  ...rest
}: ButtonProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (isBusy) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  return (
    <button
      {...rest}
      type={type}
      className={classNames('button', `button-${variant}`, className)}
      aria-busy={isBusy ? true : undefined}
      aria-disabled={isBusy ? true : rest['aria-disabled']}
      onClick={handleClick}
    >
      {isBusy ? <Spinner /> : icon !== undefined ? <Icon icon={icon} /> : null}
      {children}
    </button>
  );
}
