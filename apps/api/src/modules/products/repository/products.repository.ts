/**
 * Products persistence (Prisma). Tenant-scoped.
 */
import type { PriceTier } from '@bazar/storefront';
import type { Prisma, Product, ProductImage, ProductPriceTier } from '@prisma/client';
import { BaseRepository } from '../../../common/base/base.repository.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import { currentViewer, visibleProductWhere } from '../../catalog/domain/visibility.js';
import type { CreateProductInput, ProductListFilters, UpdateProductInput } from '../types/index.js';

const PRODUCT_INCLUDE = {
  images: { orderBy: { sortOrder: 'asc' } },
  priceTiers: { orderBy: { minQuantity: 'asc' } },
} satisfies Prisma.ProductInclude;

export type ProductWithImages = Product & {
  images: ProductImage[];
  priceTiers: ProductPriceTier[];
};

export class ProductsRepository extends BaseRepository {
  async findById(id: string): Promise<ProductWithImages | null> {
    return this.prisma.product.findFirst({
      where: this.scopedAlive({ id }),
      include: PRODUCT_INCLUDE,
    });
  }

  /**
   * One product as the viewer may see it: the owner's in any state, anyone else's only while it
   * is on sale in a stall the public may see. Anything else is a miss, not a 403.
   */
  async findVisibleById(id: string): Promise<ProductWithImages | null> {
    return this.prisma.product.findFirst({
      where: {
        ...this.scopedAlive({ id }),
        AND: [visibleProductWhere(currentViewer(), { soldOutToo: false })],
      },
      include: PRODUCT_INCLUDE,
    });
  }

  async list(filters: ProductListFilters): Promise<PaginatedResult<ProductWithImages>> {
    const where: Prisma.ProductWhereInput = {
      ...this.tenantScope(),
      deletedAt: null,
      // What the viewer may see is the floor; `storeId`, `availableOnly` and the rest only narrow
      // it. The full shelf (every good, sold out too) is the desk's alone.
      AND: [visibleProductWhere(currentViewer(), { soldOutToo: false })],
      ...(filters.storeId !== undefined ? { storeId: filters.storeId } : {}),
      ...(filters.categoryId !== undefined ? { categoryId: filters.categoryId } : {}),
      ...(filters.availableOnly === true ? { available: true } : {}),
      ...(filters.onSale === true ? { oldPrice: { not: null } } : {}),
      ...(filters.search !== undefined
        ? { slug: { contains: filters.search, mode: 'insensitive' as const } }
        : {}),
    };

    return this.page(
      filters,
      (page) =>
        this.prisma.product.findMany({
          where,
          include: PRODUCT_INCLUDE,
          orderBy: { createdAt: 'desc' },
          ...page,
        }),
      () => this.prisma.product.count({ where }),
    );
  }

  /**
   * Creates the product, its images and the first price-history row together:
   * a price with no history entry is a price nobody can explain later.
   */
  async create(input: CreateProductInput, slug: string): Promise<ProductWithImages> {
    return this.prisma.product.create({
      data: {
        tenantId: this.tenantScope().tenantId,
        storeId: input.storeId,
        categoryId: input.categoryId ?? null,
        name: input.name as Prisma.InputJsonValue,
        // Spread rather than `?? undefined`: Prisma treats an explicitly
        // undefined Json column differently from an absent one.
        ...(input.description !== undefined
          ? { description: input.description as Prisma.InputJsonValue }
          : {}),
        slug,
        unit: input.unit,
        price: input.price.amount,
        currency: input.price.currency,
        minQuantity: input.minQuantity ?? 1,
        quantityStep: input.quantityStep ?? 1,
        weightGrams: input.weightGrams ?? null,
        stock: input.stock ?? null,
        images: {
          create: (input.images ?? []).map((image, index) => ({
            url: image.url,
            width: image.width ?? null,
            height: image.height ?? null,
            alt: image.alt ?? null,
            sortOrder: index,
          })),
        },
        priceHistory: {
          create: { price: input.price.amount, currency: input.price.currency },
        },
      },
      include: PRODUCT_INCLUDE,
    });
  }

  async update(
    id: string,
    input: UpdateProductInput,
    changedBy: string | null,
  ): Promise<ProductWithImages> {
    const current = await this.prisma.product.findFirstOrThrow({
      where: this.scoped({ id }),
      select: { price: true, currency: true },
    });

    const priceChanged = input.price !== undefined && input.price.amount !== current.price;

    return this.prisma.product.update({
      where: this.scoped({ id }),
      data: {
        ...(input.name !== undefined ? { name: input.name as Prisma.InputJsonValue } : {}),
        ...(input.description !== undefined
          ? { description: input.description as Prisma.InputJsonValue }
          : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.unit !== undefined ? { unit: input.unit } : {}),
        ...(input.price !== undefined ? { price: input.price.amount } : {}),
        ...(input.oldPrice !== undefined ? { oldPrice: input.oldPrice } : {}),
        ...(input.minQuantity !== undefined ? { minQuantity: input.minQuantity } : {}),
        ...(input.quantityStep !== undefined ? { quantityStep: input.quantityStep } : {}),
        ...(input.weightGrams !== undefined ? { weightGrams: input.weightGrams } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.stock !== undefined ? { stock: input.stock } : {}),
        // Switching a good on or off by hand is the desk's last word, as `setAvailability` is: it
        // clears a courier's report, else the delayed restore would put back on sale a good the
        // desk had just turned off (its report's time is still set and, soon enough, past).
        ...(input.available !== undefined ? { available: input.available, hiddenUntil: null } : {}),
        // Appended, never overwritten: this is what settles "it cost less
        // yesterday" arguments.
        ...(priceChanged && input.price !== undefined
          ? {
              priceHistory: {
                create: { price: input.price.amount, currency: input.price.currency, changedBy },
              },
            }
          : {}),
      },
      include: PRODUCT_INCLUDE,
    });
  }

  /**
   * The lowest price the good was sold at from `since` until now: the price in force at `since`
   * (the last change before it) and every change after. Null when the history is empty.
   */
  async lowestPriceSince(productId: string, since: Date): Promise<number | null> {
    const [before, after] = await Promise.all([
      this.prisma.productPrice.findFirst({
        where: { productId, validFrom: { lt: since } },
        orderBy: { validFrom: 'desc' },
        select: { price: true },
      }),
      this.prisma.productPrice.aggregate({
        where: { productId, validFrom: { gte: since } },
        _min: { price: true },
      }),
    ]);
    const prices = [before?.price, after._min.price].filter(
      (price): price is number => typeof price === 'number',
    );
    return prices.length === 0 ? null : Math.min(...prices);
  }

  /**
   * Sales whose price has stood since `since` or longer — no price change on or after it — so the
   * struck price is no longer one the good sold at within the reference week.
   */
  async staleSales(since: Date, limit: number): Promise<{ id: string; storeId: string }[]> {
    return this.prisma.product.findMany({
      where: this.scoped(staleSale(since)),
      select: { id: true, storeId: true },
      take: limit,
    });
  }

  /**
   * Ends those sales: the price stays, the struck one goes. The condition is checked again in the
   * write, so a cut the desk made in between stands.
   */
  async endStaleSales(ids: string[], since: Date): Promise<number> {
    if (ids.length === 0) return 0;
    const { count } = await this.prisma.product.updateMany({
      where: this.scoped({ id: { in: ids }, ...staleSale(since) }),
      data: { oldPrice: null },
    });
    return count;
  }

  /**
   * The quantity prices, all at once: the old set goes, the new one stands, in one transaction —
   * with the product's row locked first, so two saves at the same moment cannot both delete the
   * old set and leave a ladder merged from the two.
   */
  async setTiers(productId: string, tiers: readonly PriceTier[]): Promise<ProductWithImages> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "products" WHERE "id" = ${productId} FOR UPDATE`;
      await tx.productPriceTier.deleteMany({ where: { productId } });
      await tx.productPriceTier.createMany({
        data: tiers.map((tier) => ({
          productId,
          minQuantity: tier.minQuantity,
          price: tier.price,
        })),
      });
    });
    return this.prisma.product.findFirstOrThrow({
      where: this.scoped({ id: productId }),
      include: PRODUCT_INCLUDE,
    });
  }

  /** A sale starts, moves or ends: both prices at once, the new price appended to the history. */
  async setSale(
    id: string,
    prices: { price: number; oldPrice: number | null; currency: string },
    changedBy: string | null,
  ): Promise<ProductWithImages> {
    return this.prisma.product.update({
      where: this.scoped({ id }),
      data: {
        price: prices.price,
        oldPrice: prices.oldPrice,
        priceHistory: {
          create: { price: prices.price, currency: prices.currency, changedBy },
        },
      },
      include: PRODUCT_INCLUDE,
    });
  }

  async replaceImages(
    productId: string,
    images: { url: string; width?: number; height?: number; alt?: string }[],
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.productImage.deleteMany({ where: { productId } }),
      this.prisma.productImage.createMany({
        data: images.map((image, index) => ({
          productId,
          url: image.url,
          width: image.width ?? null,
          height: image.height ?? null,
          alt: image.alt ?? null,
          sortOrder: index,
        })),
      }),
    ]);
  }

  /** The desk's hand: whatever a courier's report set, this is the last word, so it clears it. */
  async setAvailability(id: string, available: boolean): Promise<void> {
    await this.prisma.product.update({
      where: this.scoped({ id }),
      data: { available, hiddenUntil: null },
    });
  }

  /**
   * Off sale until `until`: `hidden` if it was on sale. A good already off on an earlier courier
   * report is `extended` to the later time — a fresh report says the stall is still out, so the hours
   * run from it, never shorter. A good the desk switched off by hand (no `hiddenUntil`) is not
   * touched: the desk's word stands.
   */
  async hideUntil(id: string, until: Date): Promise<'hidden' | 'extended' | null> {
    const hidden = await this.prisma.product.updateMany({
      where: this.scoped({ id, available: true, deletedAt: null }),
      data: { available: false, hiddenUntil: until },
    });
    if (hidden.count > 0) return 'hidden';
    const extended = await this.prisma.product.updateMany({
      where: this.scoped({
        id,
        available: false,
        deletedAt: null,
        hiddenUntil: { not: null, lt: until },
      }),
      data: { hiddenUntil: until },
    });
    return extended.count > 0 ? 'extended' : null;
  }

  /**
   * Back on sale once its time is up — only if it is still off on that report: the desk may have
   * switched it by hand since, which cleared `hiddenUntil`. A later report only ever moves the time
   * on (`hideUntil`), so the restore queued for an earlier time finds it not due and leaves it.
   */
  async restoreIfDue(id: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.product.updateMany({
      where: this.scoped({ id, ...dueForRestore(now) }),
      data: { available: true, hiddenUntil: null },
    });
    return count > 0;
  }

  /**
   * Every good of the tenant whose report's time is up, back on sale at once — the sweep for the
   * delayed restores that were lost (a queue flushed, a job dropped). The stalls are named so their
   * cached shelves can go; the write checks the condition again, so a good the desk switched by
   * hand in between stays as the desk left it.
   */
  async restoreAllDue(now: Date): Promise<{ count: number; storeIds: string[] }> {
    const due = await this.prisma.product.findMany({
      where: this.scoped(dueForRestore(now)),
      select: { id: true, storeId: true },
    });
    if (due.length === 0) return { count: 0, storeIds: [] };
    const { count } = await this.prisma.product.updateMany({
      where: this.scoped({ id: { in: due.map((row) => row.id) }, ...dueForRestore(now) }),
      data: { available: true, hiddenUntil: null },
    });
    return { count, storeIds: [...new Set(due.map((row) => row.storeId))] };
  }

  /** Soft delete: past order items keep pointing at this row. */
  async softDelete(id: string): Promise<void> {
    await this.prisma.product.update({
      where: this.scoped({ id }),
      data: { deletedAt: new Date(), available: false },
    });
  }

  async priceHistory(productId: string) {
    return this.prisma.productPrice.findMany({
      where: { productId, product: this.tenantScope() },
      orderBy: { validFrom: 'desc' },
      take: 100,
    });
  }

  async storeIdOf(productId: string): Promise<string | null> {
    const row = await this.prisma.product.findFirst({
      where: this.scoped({ id: productId }),
      select: { storeId: true },
    });
    return row?.storeId ?? null;
  }

  async categorySlug(categoryId: string): Promise<string | null> {
    const row = await this.prisma.category.findUnique({
      where: { id: categoryId },
      select: { slug: true },
    });
    return row?.slug ?? null;
  }

  /** slug → id (CSV rows name categories by slug). */
  async categoryIdsBySlug(): Promise<Map<string, string>> {
    const rows = await this.prisma.category.findMany({ select: { id: true, slug: true } });
    return new Map(rows.map((row) => [row.slug, row.id]));
  }

  /** The live product with this Russian name in the store, if any (CSV re-uploads update it). */
  async findByNameRu(storeId: string, nameRu: string): Promise<string | null> {
    const row = await this.prisma.product.findFirst({
      where: this.scopedAlive({ storeId, name: { path: ['ru'], equals: nameRu } }),
      select: { id: true },
    });
    return row?.id ?? null;
  }
}

/** Off sale on a courier's report whose time is up (a good the desk switched off has no time). */
function dueForRestore(now: Date) {
  return {
    available: false,
    deletedAt: null,
    hiddenUntil: { lte: now },
  } satisfies Prisma.ProductWhereInput;
}

/** On sale, and the price not changed on or after `since`. */
function staleSale(since: Date): Prisma.ProductWhereInput {
  return { oldPrice: { not: null }, priceHistory: { none: { validFrom: { gte: since } } } };
}
