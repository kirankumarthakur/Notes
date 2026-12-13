import { ChevronDown } from 'lucide-react';
import type { ChangeEvent, ComponentProps } from 'react';
import { classNames } from './class-names';
import { Field, useFieldWiring } from './field';
import type { FieldOptions } from './field';
import { Icon } from './icon';
import './select.css';

export interface SelectProps extends ComponentProps<'select'>, FieldOptions {
  /** Called with the chosen option's value; `onChange` still works too. */
  readonly onValueChange?: ((value: string) => void) | undefined;
}

/**
 * A native `select`, styled to match the kit. Native on purpose: the platform's own picker is
 * the best one for a finger, a pen and a screen reader. Pass `option` elements as children.
 */
export function Select({
  label,
  isLabelHidden,
  hint,
  error,
  onValueChange,
  className,
  id,
  onChange,
  children,
  ...rest
}: SelectProps) {
  const wiring = useFieldWiring({ label, hint, error }, id);
  const handleChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    onChange?.(event);
    onValueChange?.(event.currentTarget.value);
  };
  return (
    <Field
      label={label}
      isLabelHidden={isLabelHidden}
      hint={hint}
      error={error}
      wiring={wiring}
      className={className}
    >
      <select
        {...rest}
        {...wiring.controlProps}
        className={classNames('field-input', 'select-input')}
        onChange={handleChange}
      >
        {children}
      </select>
      <Icon icon={ChevronDown} className="select-chevron" />
    </Field>
  );
}
