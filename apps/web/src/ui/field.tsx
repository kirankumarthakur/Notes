import { useId } from 'react';
import type { ReactNode } from 'react';
import { classNames } from './class-names';
import './field.css';

/** What every labelled form control of the kit accepts. */
export interface FieldOptions {
  /** Always required: a control without a name is unusable with a screen reader. */
  readonly label: string;
  /** Keep the label for assistive technology but do not show it (a search field with an icon). */
  readonly isLabelHidden?: boolean | undefined;
  /** Standing advice under the control. */
  readonly hint?: string | undefined;
  /** What is wrong with the current value. Marks the control invalid while present. */
  readonly error?: string | undefined;
}

/** The ids and ARIA attributes that tie a control to its label, hint and error. */
export interface FieldWiring {
  readonly controlId: string;
  readonly hintId: string;
  readonly errorId: string;
  /** Spread onto the control itself. */
  readonly controlProps: {
    readonly id: string;
    readonly 'aria-describedby': string | undefined;
    readonly 'aria-invalid': true | undefined;
  };
}

/** Creates the wiring for one control. `id` overrides the generated control id. */
export function useFieldWiring(options: FieldOptions, id?: string): FieldWiring {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const hintId = `${controlId}-hint`;
  const errorId = `${controlId}-error`;
  const describedBy = classNames(
    options.hint !== undefined && hintId,
    options.error !== undefined && errorId,
  );
  return {
    controlId,
    hintId,
    errorId,
    controlProps: {
      id: controlId,
      'aria-describedby': describedBy === '' ? undefined : describedBy,
      'aria-invalid': options.error !== undefined ? true : undefined,
    },
  };
}

export interface FieldProps extends FieldOptions {
  readonly wiring: FieldWiring;
  readonly className?: string | undefined;
  /** The control, with `wiring.controlProps` spread onto it. */
  readonly children: ReactNode;
}

/** Lays out a control with its label above and its hint and error below. */
export function Field({
  label,
  isLabelHidden = false,
  hint,
  error,
  wiring,
  className,
  children,
}: FieldProps) {
  return (
    <div className={classNames('field', className)}>
      <label
        htmlFor={wiring.controlId}
        className={classNames('field-label', isLabelHidden && 'visually-hidden')}
      >
        {label}
      </label>
      <div className="field-control">{children}</div>
      {hint !== undefined ? (
        <p id={wiring.hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
      {error !== undefined ? (
        <p id={wiring.errorId} className="field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
