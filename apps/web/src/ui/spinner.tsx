import { classNames } from './class-names';
import './spinner.css';

export interface SpinnerProps {
  /**
   * What is in progress, e.g. "Syncing". With a label the spinner is announced as a status;
   * without one it is decoration for text that already says so.
   */
  readonly label?: string | undefined;
  /** `md` matches an icon beside text; `lg` stands alone in an empty area. */
  readonly size?: 'md' | 'lg' | undefined;
  readonly className?: string | undefined;
}

/** An indeterminate progress indicator. It takes the colour of the surrounding text. */
export function Spinner({ label, size = 'md', className }: SpinnerProps) {
  const classes = classNames('spinner', size === 'lg' && 'spinner-lg', className);
  if (label === undefined) {
    return (
      <span className={classes} aria-hidden="true">
        <span className="spinner-ring" />
      </span>
    );
  }
  return (
    <span className={classes} role="status">
      <span className="spinner-ring" />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
