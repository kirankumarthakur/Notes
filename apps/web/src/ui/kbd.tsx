import type { ReactNode } from 'react';
import { classNames } from './class-names';
import './kbd.css';

export interface KbdProps {
  /** One key as it is printed on the keyboard: "Ctrl", "⌘", "K", "Enter". */
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

/** One key cap. Write a combination as consecutive keys: `<Kbd>Ctrl</Kbd><Kbd>K</Kbd>`. */
export function Kbd({ children, className }: KbdProps) {
  return <kbd className={classNames('kbd', className)}>{children}</kbd>;
}
