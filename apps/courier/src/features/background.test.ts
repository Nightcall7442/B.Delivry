/** The shift with the app off the screen: what one position from Android sets off. */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as client from '@bazar/api-client';
import type { DeliveryOfferDto } from '@bazar/types';
import type { LocationObject } from 'expo-location';

const mockAppState = { currentState: 'background' };
const mockApi = {
  couriers: { me: jest.fn<() => Promise<{ status: string }>>() },
  delivery: {
    active: jest.fn<() => Promise<{ orderId: string }[]>>(),
    offers: jest.fn<() => Promise<DeliveryOfferDto[]>>(),
  },
  tracking: { push: jest.fn<(fix: object) => Promise<void>>() },
};
const mockTokens = jest.fn<() => Promise<object | null>>();
const mockNotify = jest.fn<(request: object) => Promise<string>>();
const mockStart = jest.fn<() => Promise<void>>();
const mockStop = jest.fn<() => Promise<void>>();
const mockRunning = jest.fn<() => Promise<boolean>>();

jest.mock('@bazar/mobile', () => ({ api: () => mockApi, tokenStore: { get: mockTokens } }));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: mockNotify,
  getPermissionsAsync: () => Promise.resolve({ granted: true }),
}));
jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  startLocationUpdatesAsync: mockStart,
  stopLocationUpdatesAsync: mockStop,
  hasStartedLocationUpdatesAsync: mockRunning,
}));

const at = Date.parse('2026-12-23T08:00:00.000Z');
const location = {
  timestamp: at,
  coords: { latitude: 41.3, longitude: 69.2, heading: -1 },
} as LocationObject;
const offer = {
  deliveryId: 'd1',
  storeName: 'Чорсу',
  distanceMeters: 2400,
  payout: { amount: 1_500_000 },
} as DeliveryOfferDto;

/** A fresh bundle each time, as Android starts one: nothing is known about the shift. */
function load(state: 'active' | 'background' = 'background') {
  mockAppState.currentState = state;
  let module!: typeof import('./background');
  jest.isolateModules(() => {
    // The same error class on both sides: `isApiError` goes by it.
    jest.doMock('@bazar/api-client', () => client);
    jest.doMock('react-native', () => ({ AppState: mockAppState, Platform: { OS: 'android' } }));
    module = require('./background') as typeof import('./background');
  });
  // Expo's own globals load lazily, at teardown too, and need the whole of it back.
  jest.dontMock('react-native');
  return module;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStart.mockResolvedValue(undefined);
  mockStop.mockResolvedValue(undefined);
  mockApi.couriers.me.mockResolvedValue({ status: 'ONLINE' });
  mockApi.delivery.active.mockResolvedValue([]);
  mockApi.delivery.offers.mockResolvedValue([]);
  mockApi.tracking.push.mockResolvedValue(undefined);
  mockTokens.mockResolvedValue({});
  mockRunning.mockResolvedValue(true);
});

describe('a fix with the app off the screen', () => {
  it('sends the position and rings once for an open offer', async () => {
    mockApi.delivery.offers.mockResolvedValue([offer]);
    const { onBackgroundFix } = load();
    await onBackgroundFix(location);
    await onBackgroundFix(location);

    expect(mockApi.tracking.push).toHaveBeenCalledTimes(2);
    expect(mockApi.tracking.push).toHaveBeenCalledWith({
      lat: 41.3,
      lng: 69.2,
      recordedAt: '2026-12-23T08:00:00.000Z',
    });
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('names the order in hand and asks for no offers', async () => {
    mockApi.delivery.active.mockResolvedValue([{ orderId: 'o1' }]);
    await load().onBackgroundFix(location);
    expect(mockApi.tracking.push).toHaveBeenCalledWith(expect.objectContaining({ orderId: 'o1' }));
    expect(mockApi.delivery.offers).not.toHaveBeenCalled();
  });

  it('leaves the reporting to the screen while it is open', async () => {
    const { announceOffers, onBackgroundFix } = load('active');
    await onBackgroundFix(location);
    await announceOffers([offer]);
    expect(mockApi.tracking.push).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
  });
});

describe('the tracking ends', () => {
  it('when the shift was closed elsewhere, without sending the position', async () => {
    mockApi.couriers.me.mockResolvedValue({ status: 'OFFLINE' });
    await load().onBackgroundFix(location);
    expect(mockStop).toHaveBeenCalled();
    expect(mockApi.tracking.push).not.toHaveBeenCalled();
  });

  it('when the courier is signed out, but not when the network drops', async () => {
    const { onBackgroundFix } = load();
    mockApi.tracking.push.mockRejectedValueOnce(client.ApiError.network(new Error('offline')));
    await onBackgroundFix(location);
    expect(mockStop).not.toHaveBeenCalled();

    mockApi.tracking.push.mockRejectedValueOnce(
      new client.ApiError(401, { code: 'UNAUTHORIZED', message: 'x' }),
    );
    mockTokens.mockResolvedValue(null);
    await onBackgroundFix(location);
    expect(mockStop).toHaveBeenCalled();
  });

  it('when stopped while the start is still in flight', async () => {
    let started = () => {};
    mockStart.mockReturnValue(new Promise((resolve) => (started = resolve)));
    const { startBackground, stopBackground } = load();
    const start = startBackground();
    const stop = stopBackground();
    await Promise.resolve();
    expect(mockStop).not.toHaveBeenCalled();
    started();
    await Promise.all([start, stop]);
    expect(mockStop).toHaveBeenCalledTimes(1);
  });
});
