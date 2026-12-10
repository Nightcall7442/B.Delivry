/**
 * «Покажите товар»: a customer asks a stall for a live photo of a good; the desk gets it from the
 * stall and answers with it. The ask lands on the city's desk board at once; asking twice for one
 * good is one ask; three waiting at once is the most; only the desk answers, once — the stall's
 * vendor does not work in the system; the customer hears with the photo in the push; and the good
 * shows the photo to anyone while it is fresh, never for a stall the public may not see.
 *
 * Real LooksService over an in-memory Prisma.
 */
import { effectivePermissions } from '@bazar/auth';
import { LOOK } from '@bazar/constants';
import { WS_EVENT } from '@bazar/types';
import { describe, expect, it } from 'vitest';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { isOwnUpload } from '../../src/integrations/storage/public-url.js';
import { LooksService } from '../../src/modules/looks/service/looks.service.js';

const logger = { error() {}, warn() {}, info() {}, debug() {} };
const base = systemContext('t1', 'r1', 'ru');
const asCustomer = (customerId: string) =>
  ({
    ...base,
    system: undefined,
    user: {
      id: `user-${customerId}`,
      tenantId: 't1',
      roles: ['CUSTOMER'],
      permissions: effectivePermissions(['CUSTOMER'] as never),
      customerId,
    },
  }) as never;
const as = (role: 'VENDOR' | 'OPERATOR' | 'ADMIN') =>
  ({
    ...base,
    system: undefined,
    user: {
      id: `user-${role}`,
      tenantId: 't1',
      roles: [role],
      permissions: effectivePermissions([role] as never),
    },
  }) as never;
/** The vendor the stall pays out to: holds the role, runs nothing. */
const asVendor = as('VENDOR');
const asOperator = as('OPERATOR');
const asCourier = (courierId: string) =>
  ({
    ...base,
    system: undefined,
    user: {
      id: `user-${courierId}`,
      tenantId: 't1',
      roles: ['COURIER'],
      permissions: effectivePermissions(['COURIER'] as never),
      courierId,
    },
  }) as never;

interface Row {
  id: string;
  tenantId: string;
  customerId: string;
  storeId: string;
  productId: string;
  photoUrl: string | null;
  answeredAt: Date | null;
  source?: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** Products: the melon at Dilshod's live stall, the grapes at a stall in review. */
const PRODUCTS = [
  { id: 'melon', storeId: 'st1', name: { ru: 'Дыня' }, cityId: 'tashkent', live: true },
  { id: 'grapes', storeId: 'st2', name: { ru: 'Виноград' }, cityId: 'tashkent', live: false },
  { id: 'lamb', storeId: 'st1', name: { ru: 'Баранина' }, cityId: 'tashkent', live: true },
  { id: 'nuts', storeId: 'st1', name: { ru: 'Орехи' }, cityId: 'tashkent', live: true },
  { id: 'rice', storeId: 'st1', name: { ru: 'Рис' }, cityId: 'tashkent', live: true },
];

const matches = (row: Row, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([key, want]) => {
    const have = (row as unknown as Record<string, unknown>)[key];
    if (want === null) return have === null;
    if (want instanceof Object && 'gt' in (want as object)) {
      return have instanceof Date && have > (want as { gt: Date }).gt;
    }
    if (want instanceof Object && 'in' in (want as object)) {
      return (want as { in: unknown[] }).in.includes(have);
    }
    return have === want;
  });

interface Setup {
  sensors?: {
    hideMissingHours: number | null;
    scalePhotoMinutes: number | null;
    courierLooks: boolean;
  };
  /** Couriers buying at a stall right now. */
  atStall?: { courierId: string; storeId: string }[];
  /** The newest scale photo of a good, and when it was taken (and what it weighed: 1 if unsaid). */
  scale?: { productId: string; url: string; weighedAt: Date; actualQuantity?: number };
}

/** The platform's storage in these tests: uploads come back as https://cdn.example/<folder>/<key>. */
const STORAGE = { provider: 's3', bucket: 'b', region: 'auto', publicUrl: 'https://cdn.example' };

function world(setup: Setup = {}) {
  const rows: Row[] = [];
  const sent: Record<string, unknown>[] = [];
  const emitted: { room: string; event: string; data: Record<string, unknown> }[] = [];
  const listed: Record<string, unknown>[] = [];
  let next = 0;
  const withProduct = (row: Row) => ({
    ...row,
    product: { name: PRODUCTS.find((p) => p.id === row.productId)!.name },
  });
  const prisma = {
    product: {
      async findFirst({ where }: { where: Record<string, unknown> }) {
        const product = PRODUCTS.find((p) => p.id === where['id']);
        // Both reads ask for a public stall: the purchasable window, or the visible one.
        if (product === undefined || !product.live) return null;
        return { ...product, store: { cityId: product.cityId } };
      },
    },
    productLook: {
      async findFirst({ where }: { where: Record<string, unknown> }) {
        const row = rows.find((each) => matches(each, where));
        return row ? withProduct(row) : null;
      },
      async count({ where }: { where: Record<string, unknown> }) {
        return rows.filter((each) => matches(each, where)).length;
      },
      async create({
        data,
      }: {
        data: Omit<Row, 'id' | 'createdAt' | 'updatedAt' | 'photoUrl' | 'answeredAt'>;
      }) {
        const now = new Date();
        const row: Row = {
          photoUrl: null,
          answeredAt: null,
          ...data,
          id: `look-${++next}`,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(row);
        return withProduct(row);
      },
      async updateMany({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { photoUrl: string; answeredAt: Date };
      }) {
        const hit = rows.filter((each) => matches(each, where));
        hit.forEach((row) => Object.assign(row, data));
        return { count: hit.length };
      },
      async findMany({ where }: { where: Record<string, unknown> }) {
        listed.push(where);
        return rows
          .filter((each) => matches(each, where))
          .sort((a, b) => (b.answeredAt?.getTime() ?? 0) - (a.answeredAt?.getTime() ?? 0))
          .map(withProduct);
      },
    },
    order: {
      async findMany({ where }: { where: { storeId?: string; courierId?: string | object } }) {
        return (setup.atStall ?? []).filter(
          (order) =>
            (where.storeId === undefined || order.storeId === where.storeId) &&
            (typeof where.courierId !== 'string' || order.courierId === where.courierId),
        );
      },
    },
    orderItem: {
      async findFirst({
        where,
      }: {
        where: { productId: string; weighedAt: { gte: Date }; actualQuantity?: { gt: number } };
      }) {
        const scale = setup.scale;
        return scale !== undefined &&
          scale.productId === where.productId &&
          scale.weighedAt >= where.weighedAt.gte &&
          (where.actualQuantity === undefined ||
            (scale.actualQuantity ?? 1) > where.actualQuantity.gt)
          ? { weighingPhotoUrl: scale.url, weighedAt: scale.weighedAt }
          : null;
      },
    },
    store: {
      async findFirst({ where }: { where: { id: string } }) {
        const product = PRODUCTS.find((p) => p.storeId === where.id);
        return product ? { tenantId: 't1' } : null;
      },
    },
  };
  const service = new LooksService({
    prisma,
    queue: {
      async enqueue(_queue: string, _job: string, payload: Record<string, unknown>) {
        sent.push(payload);
      },
    },
    realtime: {
      async emit(room: string, event: string, data: Record<string, unknown>) {
        emitted.push({ room, event, data });
      },
    },
    logger,
    events: { async publish() {} },
    sensors: async () =>
      setup.sensors ?? { hideMissingHours: 3, scalePhotoMinutes: 90, courierLooks: true },
    isOwnUpload: (url: string) =>
      isOwnUpload(url, {
        storage: STORAGE as never,
        apiBaseUrl: 'https://api.example',
        folders: ['product-images', 'weighing'],
      }),
  } as never);
  return { service, rows, sent, emitted, listed };
}

describe('asking a stall to show a good', () => {
  it('lands on the city’s desk board, and asking again for the same good is the same ask', async () => {
    const { service, rows, sent, emitted } = world();
    const first = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    const again = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    expect(again.id).toBe(first.id);
    expect(rows).toHaveLength(1);
    expect(first.expiresAt.getTime() - first.createdAt.getTime()).toBeCloseTo(
      LOOK.ASK_TTL_MINUTES * 60_000,
      -3,
    );
    // No push to the stall's vendor: the desk hears it, once, on the city's board.
    expect(sent).toHaveLength(0);
    expect(emitted).toEqual([
      {
        room: 'operator:tashkent',
        event: WS_EVENT.OPERATOR_REQUEST,
        data: { kind: 'look', id: first.id, storeId: 'st1', cityId: 'tashkent' },
      },
    ]);
  });

  it('keeps at most three waiting for one customer', async () => {
    const { service } = world();
    for (const id of ['melon', 'lamb', 'nuts']) {
      await runWithContext(asCustomer('c1'), () => service.ask(id));
    }
    await expect(runWithContext(asCustomer('c1'), () => service.ask('rice'))).rejects.toThrow(
      /Wait for the stalls/,
    );
    // Another customer is not held back by the first one's asks.
    await expect(
      runWithContext(asCustomer('c2'), () => service.ask('rice')),
    ).resolves.toMatchObject({ productId: 'rice' });
  });

  it('is not possible for a stall the public cannot see', async () => {
    const { service } = world();
    await expect(runWithContext(asCustomer('c1'), () => service.ask('grapes'))).rejects.toThrow(
      /not found/i,
    );
  });
});

describe('the desk’s queue of photos', () => {
  it('lists the asks still waiting in the tenant, for the desk only', async () => {
    const { service, listed } = world();
    await runWithContext(asOperator, () => service.open());
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ tenantId: 't1', photoUrl: null });

    for (const who of [asVendor, asCustomer('c1')]) {
      await expect(runWithContext(who, () => service.open())).rejects.toThrow();
    }
    expect(listed).toHaveLength(1);
  });
});

describe('the stall’s answer', () => {
  it('is the desk’s, once, and the customer gets the photo in the push', async () => {
    const { service, sent } = world();
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));

    // The stall's vendor does not answer from a phone any more: the desk does, for the stall.
    await expect(
      runWithContext(asVendor, () =>
        service.answer(look.id, 'https://cdn.example/product-images/a.jpg'),
      ),
    ).rejects.toThrow();
    await expect(
      runWithContext(asCustomer('c1'), () =>
        service.answer(look.id, 'https://cdn.example/product-images/a.jpg'),
      ),
    ).rejects.toThrow();
    const answered = await runWithContext(asOperator, () =>
      service.answer(look.id, 'https://cdn.example/product-images/melon.jpg'),
    );
    expect(answered.photoUrl).toBe('https://cdn.example/product-images/melon.jpg');
    expect(sent.at(-1)).toMatchObject({
      userId: 'c1',
      imageUrl: 'https://cdn.example/product-images/melon.jpg',
      deepLink: '/product/melon',
    });
    // A second operator on the same ask: the first photo stands.
    await expect(
      runWithContext(asOperator, () =>
        service.answer(look.id, 'https://cdn.example/product-images/b.jpg'),
      ),
    ).rejects.toThrow(/Already answered/);
  });

  it('tells the customer it is a photo from the counter, not that a seller showed it', async () => {
    const { service, sent } = world();
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    await runWithContext(asOperator, () =>
      service.answer(look.id, 'https://cdn.example/product-images/melon.jpg'),
    );
    expect(sent.at(-1)).toMatchObject({
      params: { title: 'Фото товара с прилавка', body: 'Дыня — фото с прилавка, только что' },
    });
  });

  it('takes only a photo uploaded to the platform’s own storage', async () => {
    const { service, rows, sent } = world();
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    for (const url of [
      // Someone else's server: it would see every customer who opens the push.
      'https://evil.example/product-images/melon.jpg',
      // Ours, but a private folder, a walk out of the folder, or a query on it.
      'https://cdn.example/delivery-proofs/melon.jpg',
      'https://cdn.example/product-images/../documents/melon.jpg',
      'https://cdn.example/product-images/melon.jpg?x=1',
      // A folder an answer is never uploaded to.
      'https://cdn.example/avatars/melon.jpg',
    ]) {
      await expect(runWithContext(asOperator, () => service.answer(look.id, url))).rejects.toThrow(
        /Not an uploaded photo/,
      );
    }
    expect(rows[0]!.photoUrl).toBeNull();
    expect(sent).toEqual([]);
  });

  it('shows on the good for anyone while it is fresh', async () => {
    const { service, rows } = world();
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    await runWithContext(asOperator, () =>
      service.answer(look.id, 'https://cdn.example/product-images/melon.jpg'),
    );
    const photos = await runWithContext(base, () => service.livePhotos('melon'));
    expect(photos).toEqual([
      {
        url: 'https://cdn.example/product-images/melon.jpg',
        takenAt: rows[0]!.answeredAt!.toISOString(),
      },
    ]);
    // Taken yesterday morning: no longer «живое».
    rows[0]!.answeredAt = new Date(Date.now() - (LOOK.FRESH_HOURS + 1) * 3_600_000);
    expect(await runWithContext(base, () => service.livePhotos('melon'))).toEqual([]);
    await expect(runWithContext(base, () => service.livePhotos('grapes'))).rejects.toThrow(
      /not found/i,
    );
  });
});

describe('answers that need no desk', () => {
  const melonOnScale = (minutesAgo: number) => ({
    productId: 'melon',
    url: 'https://cdn.example/scale.jpg',
    weighedAt: new Date(Date.now() - minutesAgo * 60_000),
  });

  it('a courier weighed the good minutes ago: the ask is answered on the spot, with when it was shot', async () => {
    const scale = melonOnScale(20);
    const { service, emitted, sent } = world({ scale });
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    expect(look).toMatchObject({
      photoUrl: scale.url,
      answeredAt: scale.weighedAt,
      source: 'scale',
    });
    // Nobody had to be asked, and the customer is looking at the answer already: no push.
    expect(emitted).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('an old scale photo, or the tenant’s no, leaves the ask to people', async () => {
    const stale = world({ scale: melonOnScale(200) });
    expect(
      (await runWithContext(asCustomer('c1'), () => stale.service.ask('melon'))).photoUrl,
    ).toBeNull();
    const off = world({
      scale: melonOnScale(1),
      sensors: { hideMissingHours: 3, scalePhotoMinutes: null, courierLooks: true },
    });
    expect(
      (await runWithContext(asCustomer('c1'), () => off.service.ask('melon'))).photoUrl,
    ).toBeNull();
  });

  it('a weighing of «not at the stall» (0) is no photo of the good', async () => {
    const { service } = world({ scale: { ...melonOnScale(5), actualQuantity: 0 } });
    expect(
      (await runWithContext(asCustomer('c1'), () => service.ask('melon'))).photoUrl,
    ).toBeNull();
  });

  it('a photo on the scale answers every ask still waiting for the good', async () => {
    const { service, rows, sent } = world();
    await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    await runWithContext(asCustomer('c2'), () => service.ask('melon'));
    await runWithContext(asCustomer('c3'), () => service.ask('lamb'));
    expect(
      await runWithContext(base, () =>
        service.answerFromScale('melon', 'https://cdn.example/s.jpg'),
      ),
    ).toBe(2);
    expect(rows.map((row) => [row.productId, row.source ?? null])).toEqual([
      ['melon', 'scale'],
      ['melon', 'scale'],
      ['lamb', null],
    ]);
    expect(sent.map((job) => (job['params'] as { title: string }).title)).toEqual([
      'Курьер показал товар',
      'Курьер показал товар',
    ]);
    // Only the platform answers on a weighing report.
    await expect(
      runWithContext(asOperator, () => service.answerFromScale('melon', 'https://x/y.jpg')),
    ).rejects.toThrow();
  });

  it('the courier buying at that stall sees the ask, and may answer it', async () => {
    const atStall = [
      { courierId: 'k-here', storeId: 'st1' },
      { courierId: 'k-elsewhere', storeId: 'st9' },
    ];
    const { service, emitted } = world({ atStall });
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    expect(emitted.map((each) => each.room)).toEqual(['operator:tashkent', 'courier:k-here']);
    expect(emitted[1]).toMatchObject({
      event: WS_EVENT.COURIER_LOOK_REQUEST,
      data: { lookId: look.id, storeId: 'st1' },
    });

    expect(await runWithContext(asCourier('k-here'), () => service.atStall())).toHaveLength(1);
    expect(await runWithContext(asCourier('k-elsewhere'), () => service.atStall())).toEqual([]);
    await expect(
      runWithContext(asCourier('k-elsewhere'), () =>
        service.answer(look.id, 'https://cdn.example/weighing/a.jpg'),
      ),
    ).rejects.toThrow(/buying at this stall/);
    const answered = await runWithContext(asCourier('k-here'), () =>
      service.answer(look.id, 'https://cdn.example/weighing/b.jpg'),
    );
    expect(answered).toMatchObject({
      photoUrl: 'https://cdn.example/weighing/b.jpg',
      source: 'courier',
    });
  });

  it('keeps couriers out when the tenant keeps the photos with the desk', async () => {
    const { service, emitted } = world({
      atStall: [{ courierId: 'k-here', storeId: 'st1' }],
      sensors: { hideMissingHours: 3, scalePhotoMinutes: 90, courierLooks: false },
    });
    const look = await runWithContext(asCustomer('c1'), () => service.ask('melon'));
    expect(emitted.map((each) => each.room)).toEqual(['operator:tashkent']);
    expect(await runWithContext(asCourier('k-here'), () => service.atStall())).toEqual([]);
    await expect(
      runWithContext(asCourier('k-here'), () =>
        service.answer(look.id, 'https://cdn.example/weighing/b.jpg'),
      ),
    ).rejects.toThrow();
  });
});
