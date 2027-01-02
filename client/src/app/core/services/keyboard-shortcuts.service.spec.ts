import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/common';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { KeyboardShortcutsService } from './keyboard-shortcuts.service';

function fireKey(
  doc: Document,
  options: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  },
  target?: EventTarget
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    ...options,
    bubbles: true,
    cancelable: true
  });

  if (target) {
    Object.defineProperty(event, 'target', { value: target, enumerable: true });
    (target as EventTarget).dispatchEvent(event);
  } else {
    doc.dispatchEvent(event);
  }

  return event;
}

describe('KeyboardShortcutsService', () => {
  let service: KeyboardShortcutsService;
  let doc: Document;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(KeyboardShortcutsService);
    doc = TestBed.inject(DOCUMENT);
  });

  it('register adds to shortcuts signal', () => {
    const cleanup = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      vi.fn()
    );

    expect(service.shortcuts()).toHaveLength(1);
    expect(service.shortcuts()[0]).toEqual({
      key: 'ctrl+s',
      label: 'Save',
      group: 'Forms'
    });
    cleanup();
  });

  it('cleanup removes from shortcuts signal', () => {
    const cleanup = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      vi.fn()
    );

    cleanup();
    expect(service.shortcuts()).toHaveLength(0);
  });

  it('stack: last registered handler fires, first does not', () => {
    const handler1 = vi.fn();
    const handler2 = vi.fn();
    const cleanup1 = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      handler1
    );
    const cleanup2 = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      handler2
    );

    fireKey(doc, { key: 's', ctrlKey: true });

    expect(handler2).toHaveBeenCalledOnce();
    expect(handler1).not.toHaveBeenCalled();
    cleanup1();
    cleanup2();
  });

  it('after unregistering top, lower handler fires', () => {
    const handler1 = vi.fn();
    const handler2 = vi.fn();
    const cleanup1 = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      handler1
    );
    const cleanup2 = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      handler2
    );

    cleanup2();

    fireKey(doc, { key: 's', ctrlKey: true });

    expect(handler1).toHaveBeenCalledOnce();
    expect(handler2).not.toHaveBeenCalled();
    cleanup1();
  });

  it('fires ? handler when ? key pressed', () => {
    const handler = vi.fn();
    const cleanup = service.register(
      { key: '?', label: 'Help', group: 'Global' },
      handler
    );

    fireKey(doc, { key: '?', shiftKey: true });

    expect(handler).toHaveBeenCalledOnce();
    cleanup();
  });

  it('ctrl+s fires inside input element', () => {
    const handler = vi.fn();
    const cleanup = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      handler
    );

    const input = doc.createElement('input');

    doc.body.appendChild(input);
    fireKey(doc, { key: 's', ctrlKey: true }, input);
    doc.body.removeChild(input);

    expect(handler).toHaveBeenCalledOnce();
    cleanup();
  });

  it.each([
    { name: 'US Ctrl+S', key: 's', code: 'KeyS', fired: 'save' },
    { name: 'Russian Ctrl+S', key: '\u044B', code: 'KeyS', fired: 'save' },
    { name: 'US Ctrl+/', key: '/', code: 'Slash', fired: 'help' },
    { name: 'Russian Ctrl+/', key: '.', code: 'Slash', fired: 'help' },
    { name: 'Dvorak Ctrl+O', key: 'o', code: 'KeyS', fired: null },
    { name: 'Dvorak Ctrl+S', key: 's', code: 'Semicolon', fired: 'save' },
    { name: 'German Ctrl+-', key: '-', code: 'Slash', fired: null },
    { name: 'US Ctrl+.', key: '.', code: 'Period', fired: null }
  ])('$name runs the handler: $fired', ({ key, code, fired }) => {
    const handler = vi.fn();

    service.register({ key: 'ctrl+s', label: 'Save', group: 'Forms' }, () =>
      handler('save')
    );
    service.register({ key: 'ctrl+/', label: 'Help', group: 'Global' }, () =>
      handler('help')
    );

    const event = fireKey(doc, { key, code, ctrlKey: true });

    expect(handler.mock.calls).toEqual(fired ? [[fired]] : []);
    expect(event.defaultPrevented).toBe(fired !== null);
  });

  it('cmd+s fires in a Russian layout', () => {
    const handler = vi.fn();

    service.register({ key: 'cmd+s', label: 'Save', group: 'Forms' }, handler);
    fireKey(doc, { key: '\u044B', code: 'KeyS', metaKey: true });

    expect(handler).toHaveBeenCalledOnce();
  });

  it('ctrl+s in a Russian layout fires inside input element', () => {
    const handler = vi.fn();
    const input = doc.createElement('input');

    service.register({ key: 'ctrl+s', label: 'Save', group: 'Forms' }, handler);
    doc.body.appendChild(input);
    fireKey(doc, { key: '\u044B', code: 'KeyS', ctrlKey: true }, input);
    doc.body.removeChild(input);

    expect(handler).toHaveBeenCalledOnce();
  });

  it('? does NOT fire inside input element', () => {
    const handler = vi.fn();
    const cleanup = service.register(
      { key: '?', label: 'Help', group: 'Global' },
      handler
    );

    const input = doc.createElement('input');

    doc.body.appendChild(input);
    fireKey(doc, { key: '?', shiftKey: true }, input);
    doc.body.removeChild(input);

    expect(handler).not.toHaveBeenCalled();
    cleanup();
  });

  it('? does NOT fire inside textarea element', () => {
    const handler = vi.fn();
    const cleanup = service.register(
      { key: '?', label: 'Help', group: 'Global' },
      handler
    );

    const textarea = doc.createElement('textarea');

    doc.body.appendChild(textarea);
    fireKey(doc, { key: '?', shiftKey: true }, textarea);
    doc.body.removeChild(textarea);

    expect(handler).not.toHaveBeenCalled();
    cleanup();
  });

  it('ignores a keydown event that has no key', () => {
    const handler = vi.fn();
    const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
    const cleanup = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      handler
    );
    const input = doc.createElement('input');

    // The DOM reports an error of a listener on the window, not to the caller.
    window.addEventListener('error', onError);
    doc.body.appendChild(input);
    input.dispatchEvent(new Event('keydown', { bubbles: true }));
    doc.body.removeChild(input);
    window.removeEventListener('error', onError);

    expect(onError).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    cleanup();
  });

  it('calls preventDefault when handler is registered', () => {
    const cleanup = service.register(
      { key: 'ctrl+s', label: 'Save', group: 'Forms' },
      vi.fn()
    );
    const event = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');

    doc.dispatchEvent(event);

    expect(preventDefaultSpy).toHaveBeenCalledOnce();
    cleanup();
  });

  it('does NOT call preventDefault when no handler is registered', () => {
    const event = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');

    doc.dispatchEvent(event);

    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('normalises cmd+s correctly', () => {
    const handler = vi.fn();
    const cleanup = service.register(
      { key: 'cmd+s', label: 'Save', group: 'Forms' },
      handler
    );

    fireKey(doc, { key: 's', metaKey: true });

    expect(handler).toHaveBeenCalledOnce();
    cleanup();
  });

  it('shortcuts signal shows only top-of-stack entry per key', () => {
    const cleanup1 = service.register(
      { key: 'ctrl+s', label: 'Save 1', group: 'Forms' },
      vi.fn()
    );
    const cleanup2 = service.register(
      { key: 'ctrl+s', label: 'Save 2', group: 'Forms' },
      vi.fn()
    );

    const shortcuts = service.shortcuts();

    expect(shortcuts).toHaveLength(1);
    expect(shortcuts[0].label).toBe('Save 2');
    cleanup1();
    cleanup2();
  });
});
