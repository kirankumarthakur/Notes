// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { focusInitialElement, loopTabKey, tabbableElements } from './focus';

function build(html: string): HTMLElement {
  const container = document.createElement('div');
  container.tabIndex = -1;
  container.innerHTML = html;
  document.body.append(container);
  return container;
}

function tabEvent(shiftKey = false) {
  return {
    key: 'Tab',
    shiftKey,
    isPrevented: false,
    preventDefault() {
      this.isPrevented = true;
    },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('tabbableElements', () => {
  it('lists what Tab stops at, in document order', () => {
    const container = build(`
      <a href="#x" id="link">link</a>
      <a id="anchor-without-href">not a link</a>
      <button id="button">button</button>
      <button disabled>disabled</button>
      <input id="input" />
      <input type="hidden" />
      <span tabindex="0" id="custom">custom</span>
      <button tabindex="-1">roving</button>
      <select id="select"><option>one</option></select>
      <textarea id="textarea"></textarea>
    `);
    expect(tabbableElements(container).map((element) => element.id)).toEqual([
      'link',
      'button',
      'input',
      'custom',
      'select',
      'textarea',
    ]);
  });

  it('counts a radio group as one stop: its checked button', () => {
    const container = build(`
      <input type="radio" name="paper" id="plain" />
      <input type="radio" name="paper" id="ruled" checked />
      <input type="radio" name="paper" id="grid" />
      <input type="radio" name="tool" id="pen" />
    `);
    expect(tabbableElements(container).map((element) => element.id)).toEqual(['ruled', 'pen']);
  });

  it('leaves out anything inside an inert subtree', () => {
    const container = build(
      `<div inert><button>hidden</button></div><button id="live">live</button>`,
    );
    expect(tabbableElements(container).map((element) => element.id)).toEqual(['live']);
  });
});

describe('focusInitialElement', () => {
  it('prefers the element marked data-autofocus', () => {
    const container = build(
      `<button>first</button><button data-autofocus id="marked">second</button>`,
    );
    focusInitialElement(container);
    expect(document.activeElement?.id).toBe('marked');
  });

  it('falls back to the first tabbable element, then to the container', () => {
    const withControl = build(`<p>text</p><button id="first">first</button>`);
    focusInitialElement(withControl);
    expect(document.activeElement?.id).toBe('first');

    const empty = build(`<p>text</p>`);
    focusInitialElement(empty);
    expect(document.activeElement).toBe(empty);
  });
});

describe('loopTabKey', () => {
  it('wraps from the last element to the first and back', () => {
    const container = build(`<button id="one">1</button><button id="two">2</button>`);
    const [one, two] = tabbableElements(container);

    two?.focus();
    const forward = tabEvent();
    expect(loopTabKey(forward, container)).toBe(true);
    expect(forward.isPrevented).toBe(true);
    expect(document.activeElement).toBe(one);

    const backward = tabEvent(true);
    expect(loopTabKey(backward, container)).toBe(true);
    expect(document.activeElement).toBe(two);
  });

  it('leaves Tab alone in the middle, and other keys always', () => {
    const container = build(
      `<button id="one">1</button><button id="two">2</button><button>3</button>`,
    );
    document.getElementById('two')?.focus();
    const event = tabEvent();
    expect(loopTabKey(event, container)).toBe(false);
    expect(event.isPrevented).toBe(false);
    expect(loopTabKey({ ...tabEvent(), key: 'Enter' }, container)).toBe(false);
  });

  it('enters from the container itself, and holds focus there when nothing is tabbable', () => {
    const container = build(`<button id="one">1</button><button id="two">2</button>`);
    container.focus();
    loopTabKey(tabEvent(true), container);
    expect(document.activeElement?.id).toBe('two');
    container.focus();
    loopTabKey(tabEvent(), container);
    expect(document.activeElement?.id).toBe('one');

    const empty = build(`<p>nothing to focus</p>`);
    const event = tabEvent();
    expect(loopTabKey(event, empty)).toBe(true);
    expect(event.isPrevented).toBe(true);
    expect(document.activeElement).toBe(empty);
  });
});
