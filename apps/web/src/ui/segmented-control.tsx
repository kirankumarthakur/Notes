import { useId } from 'react';
import { classNames } from './class-names';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import './segmented-control.css';

export interface SegmentedControlOption<TValue extends string> {
  readonly value: TValue;
  readonly label: string;
  readonly icon?: IconGlyph | undefined;
  /** Show only the icon; the label stays as the accessible name. Needs `icon`. */
  readonly isLabelHidden?: boolean | undefined;
  readonly isDisabled?: boolean | undefined;
}

export interface SegmentedControlProps<TValue extends string> {
  /** The accessible name of the group, e.g. "Theme". */
  readonly label: string;
  readonly options: readonly SegmentedControlOption<TValue>[];
  readonly value: TValue;
  readonly onValueChange: (value: TValue) => void;
  /** Stretch to the container's width with equal segments. */
  readonly isFullWidth?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * A choice of one among a few, all visible at once — theme, eraser mode, paper style.
 *
 * Built on native radio buttons, so arrow keys move the choice and Tab passes the group as one
 * stop.
 */
export function SegmentedControl<TValue extends string>({
  label,
  options,
  value,
  onValueChange,
  isFullWidth = false,
  className,
}: SegmentedControlProps<TValue>) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={classNames(
        'segmented-control',
        isFullWidth && 'segmented-control-full-width',
        className,
      )}
    >
      {options.map((option) => {
        const isIconOnly = option.icon !== undefined && option.isLabelHidden === true;
        return (
          <label key={option.value} className="segmented-control-option">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              disabled={option.isDisabled}
              className="segmented-control-input visually-hidden"
              onChange={() => onValueChange(option.value)}
            />
            <span
              className={classNames(
                'segmented-control-segment',
                isIconOnly && 'segmented-control-segment-icon-only',
              )}
            >
              {option.icon !== undefined ? <Icon icon={option.icon} /> : null}
              <span className={isIconOnly ? 'visually-hidden' : undefined}>{option.label}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
