// @vitest-environment happy-dom
import { Trash2 } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { EmptyState } from './empty-state';
import { mount, query, queryAll, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('EmptyState', () => {
  it('shows a title at the requested heading level, the text and the action', () => {
    mount(
      <EmptyState
        icon={Trash2}
        headingLevel={3}
        title="The trash is empty"
        text="Deleted pages stay here."
        action={<button type="button">New page</button>}
      />,
    );
    expect(query('h3').textContent).toBe('The trash is empty');
    expect(query('.empty-state-text').textContent).toBe('Deleted pages stay here.');
    expect(query('.empty-state-action button').textContent).toBe('New page');
    expect(query('svg.empty-state-icon')).not.toBeNull();
  });

  it('needs only a title', () => {
    mount(<EmptyState title="Nothing here" />);
    expect(query('h2').textContent).toBe('Nothing here');
    expect(queryAll('.empty-state-text, .empty-state-action, svg')).toHaveLength(0);
  });
});
