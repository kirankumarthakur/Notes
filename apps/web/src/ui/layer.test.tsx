// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Layer, closestLayerElement } from './layer';
import { mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Layer', () => {
  it('renders its children in a layer on the document body, outside the app root', () => {
    const mounted = mount(
      <Layer kind="popover">
        <p id="content">content</p>
      </Layer>,
    );
    const layer = query('#content').parentElement;
    expect(layer?.className).toBe('layer layer-popover');
    expect(layer?.parentElement).toBe(document.body);
    expect(mounted.container.contains(layer)).toBe(false);
    expect(closestLayerElement(query('#content'))).toBe(layer);
  });

  it('nests a layer opened from inside another in its parent, so it stacks above it', () => {
    mount(
      <Layer kind="dialog">
        <p id="outer">outer</p>
        <Layer kind="tooltip">
          <p id="inner">inner</p>
        </Layer>
      </Layer>,
    );
    const outerLayer = closestLayerElement(query('#outer'));
    const innerLayer = closestLayerElement(query('#inner'));
    expect(innerLayer?.className).toBe('layer layer-tooltip');
    expect(innerLayer?.parentElement).toBe(outerLayer);
    expect(outerLayer?.contains(query('#inner'))).toBe(true);
  });

  it('removes its element when unmounted', () => {
    const mounted = mount(
      <Layer kind="toast">
        <p>content</p>
      </Layer>,
    );
    mounted.unmount();
    expect(document.querySelector('.layer')).toBeNull();
  });

  it('reports no layer for elements of the page itself', () => {
    mount(<p id="plain">plain</p>);
    expect(closestLayerElement(query('#plain'))).toBeNull();
  });
});
