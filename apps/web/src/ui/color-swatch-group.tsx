import { Plus } from 'lucide-react';
import { useId } from 'react';
import type { CSSProperties } from 'react';
import { classNames } from './class-names';
import { Icon } from './icon';
import './color-swatch.css';
import './color-swatch-group.css';

export interface ColorSwatchOption {
  /** Any CSS colour; compared with the group's value ignoring case. */
  readonly value: string;
  /** The colour's name, e.g. "Blue". */
  readonly label: string;
}

export interface ColorSwatchGroupProps {
  /** The accessible name of the group, e.g. "Ink colour". */
  readonly label: string;
  readonly colors: readonly ColorSwatchOption[];
  /** The chosen colour. One that is not among `colors` counts as the custom colour. */
  readonly value: string;
  readonly onValueChange: (color: string) => void;
  /**
   * Adds a last swatch that opens the system colour picker, named by this label ("Custom
   * colour"). It reports colours as `#rrggbb`.
   */
  readonly customColorLabel?: string | undefined;
  readonly className?: string | undefined;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function isSameColor(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * A row of colour swatches of which one is chosen.
 *
 * Built on native radio buttons, so arrow keys move the choice and Tab passes the palette as one
 * stop; the optional custom colour is a second stop after it.
 */
export function ColorSwatchGroup({
  label,
  colors,
  value,
  onValueChange,
  customColorLabel,
  className,
}: ColorSwatchGroupProps) {
  const name = useId();
  const isCustom = !colors.some((color) => isSameColor(color.value, value));
  return (
    // The custom colour sits inside the group although it is not a radio button: it belongs to
    // the same choice, and one flex container lets all swatches wrap as one row.
    <div
      role="radiogroup"
      aria-label={label}
      className={classNames('color-swatch-group', className)}
    >
      {colors.map((color) => {
        const isSelected = isSameColor(color.value, value);
        return (
          <label
            key={color.value}
            className={classNames(
              'color-swatch',
              'color-swatch-group-option',
              isSelected && 'color-swatch-selected',
            )}
            style={{ '--color-swatch-value': color.value } as CSSProperties}
          >
            <input
              type="radio"
              name={name}
              value={color.value}
              checked={isSelected}
              aria-label={color.label}
              className="visually-hidden"
              onChange={() => onValueChange(color.value)}
            />
            <span className="color-swatch-dot" />
          </label>
        );
      })}
      {customColorLabel !== undefined ? (
        <label
          className={classNames(
            'color-swatch',
            'color-swatch-group-option',
            isCustom && 'color-swatch-selected',
          )}
          style={isCustom ? ({ '--color-swatch-value': value } as CSSProperties) : undefined}
        >
          <span
            className={classNames('color-swatch-dot', !isCustom && 'color-swatch-group-custom-dot')}
          >
            {isCustom ? null : <Icon icon={Plus} />}
          </span>
          <input
            type="color"
            aria-label={customColorLabel}
            // The picker only understands #rrggbb; anything else starts it from black.
            value={isCustom && HEX_COLOR.test(value) ? value : '#000000'}
            className="color-swatch-group-custom-input"
            onChange={(event) => onValueChange(event.currentTarget.value)}
          />
        </label>
      ) : null}
    </div>
  );
}
