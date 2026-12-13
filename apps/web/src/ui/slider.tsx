import { useId } from 'react';
import type { CSSProperties, ChangeEvent, ComponentProps, PointerEvent } from 'react';
import { classNames } from './class-names';
import './slider.css';

export interface SliderProps extends Omit<
  ComponentProps<'input'>,
  'type' | 'value' | 'min' | 'max' | 'step' | 'children'
> {
  /** The accessible name, shown above the track. */
  readonly label: string;
  /** Keep the label for assistive technology but do not show it or the value. */
  readonly isLabelHidden?: boolean | undefined;
  readonly value: number;
  /** Called continuously while the thumb moves. */
  readonly onValueChange: (value: number) => void;
  /** Default 0. */
  readonly min?: number | undefined;
  /** Default 100. */
  readonly max?: number | undefined;
  /** Default 1. */
  readonly step?: number | undefined;
  /** How the value reads, e.g. `(width) => `${width} px``. Shown beside the label and announced. */
  readonly formatValue?: ((value: number) => string) | undefined;
}

/**
 * Moves the thumb of a range input under a pointer, as the browser itself does for a mouse.
 * The value goes in through the native setter and an `input` event, so React and any listener
 * see exactly what a native drag would have produced — clamped and snapped to the step by the
 * browser.
 */
function moveThumbToPointer(input: HTMLInputElement, clientX: number): void {
  const min = Number(input.min);
  const max = Number(input.max);
  const rect = input.getBoundingClientRect();
  const style = getComputedStyle(input);
  const thumbSizePx = Number.parseFloat(style.getPropertyValue('--slider-thumb-size')) || 0;
  // The thumb's centre travels between half a thumb from either end of the track.
  const travelPx = rect.width - thumbSizePx;
  if (!(travelPx > 0) || !(max > min)) {
    return;
  }
  const offsetPx = clientX - rect.left - thumbSizePx / 2;
  const fraction = Math.min(1, Math.max(0, offsetPx / travelPx));
  const directed = style.direction === 'rtl' ? 1 - fraction : fraction;
  const previousValue = input.value;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setValue?.call(input, String(min + directed * (max - min)));
  if (input.value !== previousValue) {
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/**
 * A native range input, styled. Native on purpose: the browser's own handling of mouse, finger
 * and keyboard is what makes it dependable; the styling only adds the filled track.
 *
 * A pen is the exception. Chromium moves the thumb to where a pen comes down but does not follow
 * the drag, so pen strokes are handled here with pointer capture.
 */
export function Slider({
  label,
  isLabelHidden = false,
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  formatValue,
  className,
  id,
  onChange,
  onPointerDown,
  onPointerMove,
  style,
  ...rest
}: SliderProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const fraction = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  const valueText = formatValue?.(value);
  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    onChange?.(event);
    onValueChange(event.currentTarget.valueAsNumber);
  };
  const handlePointerDown = (event: PointerEvent<HTMLInputElement>): void => {
    onPointerDown?.(event);
    const input = event.currentTarget;
    // Only the tip: the barrel button and the eraser end are not for dragging controls.
    if (event.pointerType !== 'pen' || event.button !== 0 || input.disabled) {
      return;
    }
    // Take the stroke over completely; the browser's half of it (jump, no follow) is suppressed
    // together with the mouse events it would be derived from — and so is the focus they give.
    event.preventDefault();
    input.focus({ preventScroll: true });
    input.setPointerCapture(event.pointerId);
    moveThumbToPointer(input, event.clientX);
  };
  const handlePointerMove = (event: PointerEvent<HTMLInputElement>): void => {
    onPointerMove?.(event);
    const input = event.currentTarget;
    if (event.pointerType === 'pen' && input.hasPointerCapture(event.pointerId)) {
      moveThumbToPointer(input, event.clientX);
    }
  };
  return (
    <div className={classNames('slider', className)}>
      <div className={classNames('slider-header', isLabelHidden && 'visually-hidden')}>
        <label htmlFor={inputId} className="slider-label">
          {label}
        </label>
        <span className="slider-value" aria-hidden="true">
          {valueText ?? value}
        </span>
      </div>
      <input
        {...rest}
        id={inputId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText}
        className="slider-input"
        style={{ ...style, '--slider-fraction': fraction } as CSSProperties}
        onChange={handleChange}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
      />
    </div>
  );
}
