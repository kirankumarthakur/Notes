import type { ChangeEvent, ComponentProps } from 'react';
import { classNames } from './class-names';
import { Field, useFieldWiring } from './field';
import type { FieldOptions } from './field';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import './text-field.css';

export interface TextFieldProps extends Omit<ComponentProps<'input'>, 'children'>, FieldOptions {
  /** Called with the new text on every edit; `onChange` still works too. */
  readonly onValueChange?: ((value: string) => void) | undefined;
  /** A quiet icon inside the field, before the text — the magnifier of a search field. */
  readonly leadingIcon?: IconGlyph | undefined;
}

/** A single-line text input with a label, and optionally a hint and an error message. */
export function TextField({
  label,
  isLabelHidden,
  hint,
  error,
  onValueChange,
  leadingIcon,
  className,
  id,
  onChange,
  type = 'text',
  ...rest
}: TextFieldProps) {
  const wiring = useFieldWiring({ label, hint, error }, id);
  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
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
      {leadingIcon !== undefined ? <Icon icon={leadingIcon} className="text-field-icon" /> : null}
      <input
        {...rest}
        {...wiring.controlProps}
        type={type}
        className={classNames(
          'field-input',
          'text-field-input',
          leadingIcon !== undefined && 'text-field-input-with-icon',
        )}
        onChange={handleChange}
      />
    </Field>
  );
}
