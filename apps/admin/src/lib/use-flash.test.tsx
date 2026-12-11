import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FLASH_MS, useFlash } from './use-flash';

// React 19 asks the test environment to say it understands `act`.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let flash: ReturnType<typeof useFlash>;

function Probe() {
  flash = useFlash();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe('the note under the title', () => {
  it('lets a passing note go after its time', () => {
    act(() => flash.say('Сохранено'));
    expect(flash.note).toBe('Сохранено');
    act(() => vi.advanceTimersByTime(FLASH_MS));
    expect(flash.note).toBeNull();
  });

  it('gives a later note its own full time', () => {
    act(() => flash.say('первая'));
    act(() => vi.advanceTimersByTime(FLASH_MS - 100));
    act(() => flash.say('вторая'));
    act(() => vi.advanceTimersByTime(200));
    expect(flash.note).toBe('вторая');
  });

  it('keeps a pinned note until the next one', () => {
    act(() => flash.say('Сохранено'));
    act(() => flash.pin('Товары не загрузились'));
    act(() => vi.advanceTimersByTime(FLASH_MS * 4));
    expect(flash.note).toBe('Товары не загрузились');
  });
});
