import type { ApiClient } from '@bazar/api-client';
import { describe, expect, it, vi } from 'vitest';

import { joinOperatorRooms } from './operator-rooms';

/** A client whose socket records what it joined and whose cities arrive when the test says. */
function fakeClient() {
  let arrive: (cities: { id: string }[]) => void = () => undefined;
  const realtime = { connect: vi.fn(() => Promise.resolve()), join: vi.fn() };
  const geo = { cities: () => new Promise<{ id: string }[]>((resolve) => (arrive = resolve)) };
  const client = { realtime, geo } as unknown as Pick<ApiClient, 'realtime' | 'geo'>;
  return { client, realtime, arrive: (cities: { id: string }[]) => arrive(cities) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the desk joins every city’s operator room', () => {
  it('connects at once and joins each city once they arrive', async () => {
    const { client, realtime, arrive } = fakeClient();
    joinOperatorRooms(client);
    expect(realtime.connect).toHaveBeenCalledOnce();
    arrive([{ id: 'tashkent' }, { id: 'samarkand' }]);
    await settle();
    expect(realtime.join.mock.calls).toEqual([['operator:tashkent'], ['operator:samarkand']]);
  });

  it('joins nothing for a page left before the cities arrived', async () => {
    const { client, realtime, arrive } = fakeClient();
    const cancel = joinOperatorRooms(client);
    cancel();
    arrive([{ id: 'tashkent' }]);
    await settle();
    expect(realtime.join).not.toHaveBeenCalled();
  });
});
