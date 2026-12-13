import { useId } from 'react';
import type { ChangeEvent, ComponentProps } from 'react';
import { classNames } from './class-names';
import './switch.css';

export interface SwitchProps extends Omit<
  ComponentProps<'input'>,
  'type' | 'role' | 'checked' | 'children'
> {
  /** The setting this turns on, e.g. "Draw under text". */
  readonly label: string;
  /** A sentence under the label about what the setting does. */
  readonly hint?: string | undefined;
  readonly isChecked: boolean;
  readonly onCheckedChange: (isChecked: boolean) => void;
  /**
   * `inline` (default) puts the label right after the switch; `row` stretches across the
   * container with the label first and the switch at the end, as in a list of settings.
   */
  readonly layout?: 'inline' | 'row' | undefined;
}

/**
 * An on/off setting that takes effect immediately. The whole label is the target, so it is easy
 * to hit with a pen.
 */
export function Switch({
  label,
  hint,
  isChecked,
  onCheckedChange,
  layout = 'inline',
  className,
  onChange,
  ...rest
}: SwitchProps) {
  const hintId = useId();
  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    onChange?.(event);
    onCheckedChange(event.currentTarget.checked);
  };
  return (
    <label className={classNames('switch', layout === 'row' && 'switch-row', className)}>
      <input
        {...rest}
        type="checkbox"
        role="switch"
        checked={isChecked}
        aria-describedby={hint !== undefined ? hintId : rest['aria-describedby']}
        className="switch-input"
        onChange={handleChange}
      />
      <span className="switch-text">
        <span>{label}</span>
        {hint !== undefined ? (
          <span id={hintId} className="switch-hint">
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}
