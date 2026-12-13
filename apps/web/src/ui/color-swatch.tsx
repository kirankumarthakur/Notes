import type { CSSProperties, ComponentProps } from 'react';
import { classNames } from './class-names';
import './color-swatch.css';

export interface ColorSwatchProps extends Omit<ComponentProps<'button'>, 'color' | 'children'> {
  /** Any CSS colour. */
  readonly color: string;
  /** The colour's name, e.g. "Blue" — a swatch is otherwise invisible to a screen reader. */
  readonly label: string;
  /** Makes this a toggle and sets its state, shown as a ring around the dot. */
  readonly isSelected?: boolean | undefined;
}

/**
 * A round button showing one colour — the current ink colour in a bar, for instance. For choosing
 * among several use `ColorSwatchGroup`.
 */
export function ColorSwatch({
  color,
  label,
  isSelected,
  className,
  style,
  type = 'button',
  ...rest
}: ColorSwatchProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      aria-pressed={isSelected}
      className={classNames(
        'color-swatch',
        isSelected === true && 'color-swatch-selected',
        className,
      )}
      style={{ ...style, '--color-swatch-value': color } as CSSProperties}
    >
      <span className="color-swatch-dot" />
    </button>
  );
}
