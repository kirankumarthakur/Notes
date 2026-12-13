import { createElement } from 'react';
import type { ReactNode } from 'react';
import { classNames } from './class-names';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import './empty-state.css';

export interface EmptyStateProps {
  /** What is empty, in a few words: "The trash is empty". */
  readonly title: string;
  /** What to do next, in a sentence. */
  readonly text?: ReactNode | undefined;
  /** The control that does it — no empty state should be a dead end. */
  readonly action?: ReactNode | undefined;
  readonly icon?: IconGlyph | undefined;
  /** The heading level of the title within the surrounding page. Default 2. */
  readonly headingLevel?: 2 | 3 | 4 | undefined;
  readonly className?: string | undefined;
}

/** What a list, a search or a view shows instead of nothing. */
export function EmptyState({
  title,
  text,
  action,
  icon,
  headingLevel = 2,
  className,
}: EmptyStateProps) {
  return (
    <div className={classNames('empty-state', className)}>
      {icon !== undefined ? <Icon icon={icon} className="empty-state-icon" /> : null}
      {createElement(`h${headingLevel}`, { className: 'empty-state-title' }, title)}
      {text !== undefined ? <p className="empty-state-text">{text}</p> : null}
      {action !== undefined ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
