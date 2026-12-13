import type { ChangeEvent, ComponentProps } from 'react';
import { classNames } from './class-names';
import { Field, useFieldWiring } from './field';
import type { FieldOptions } from './field';
import './text-area.css';

export interface TextAreaProps extends Omit<ComponentProps<'textarea'>, 'children'>, FieldOptions {
  /** Called with the new text on every edit; `onChange` still works too. */
  readonly onValueChange?: ((value: string) => void) | undefined;
  /** Set in the code font — for LaTeX macros, a Typst preamble. */
  readonly isMonospace?: boolean | undefined;
}

/** A multi-line text input with a label, and optionally a hint and an error message. */
export function TextArea({
  label,
  isLabelHidden,
  hint,
  error,
  onValueChange,
  isMonospace = false,
  className,
  id,
  onChange,
  rows = 3,
  ...rest
}: TextAreaProps) {
  const wiring = useFieldWiring({ label, hint, error }, id);
  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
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
      <textarea
        {...rest}
        {...wiring.controlProps}
        rows={rows}
        spellCheck={isMonospace ? false : rest.spellCheck}
        className={classNames(
          'field-input',
          'text-area-input',
          isMonospace && 'text-area-input-mono',
        )}
        onChange={handleChange}
      />
    </Field>
  );
}
