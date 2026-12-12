'use client';

import { isShopfront, tr } from '@bazar/storefront';
import { useParams } from 'next/navigation';
import { useState } from 'react';

import { Demand } from '@/features/demand';
import { PageNote } from '@/features/page-note';
import { useFlash } from '@/lib/use-flash';

import { Arrivals } from './_components/arrivals';
import { CounterPhoto } from './_components/counter-photo';
import { ImportCsv } from './_components/import-csv';
import { OwnerCard } from './_components/owner-card';
import { ProductsTable } from './_components/products-table';
import { PromotionCard } from './_components/promotion-card';
import { Revenue } from './_components/revenue';
import { ShopCard } from './_components/shop-card';
import { StallHaggles } from './_components/stall-haggles';
import { TagsCard } from './_components/tags-card';
import { useStall } from './_hooks/use-stall';

type Tab = 'products' | 'import' | 'arrivals' | 'haggle' | 'revenue' | 'demand';

const TABS: readonly (readonly [Tab, string])[] = [
  ['products', 'Товары'],
  ['import', 'Импорт CSV'],
  ['arrivals', 'Сегодня привезли'],
  ['haggle', 'Торг'],
  ['revenue', 'Выручка'],
  ['demand', 'Спрос'],
];

/**
 * One stall, run by the desk: the cards the customer's stall page is made of (the counter photo,
 * the person behind it, promotion, badges, hours and terms), then the shelf and its day by tab.
 */
export default function StorePage() {
  const { storeId } = useParams<{ storeId: string }>();
  const [tab, setTab] = useState<Tab>('products');
  const { note, say, pin } = useFlash();
  const { store, products, reload } = useStall(storeId, pin);
  const card = store ? { store, onChange: reload, say } : null;

  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">
        {store ? tr(store.name, 'ru') : '…'}
      </h1>
      <p className="mt-1 text-sm text-ink-muted">{store?.address}</p>

      {card ? (
        <>
          <CounterPhoto {...card} />
          {/* A shop has a logo on its board, not a person behind the counter. */}
          {isShopfront(card.store) ? null : <OwnerCard {...card} />}
          <PromotionCard {...card} />
          <TagsCard {...card} />
          <ShopCard {...card} />
        </>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <PageNote text={note} />

      {tab === 'products' ? (
        <ProductsTable products={products} onChange={reload} say={say} />
      ) : null}
      {tab === 'import' ? <ImportCsv storeId={storeId} onChange={reload} say={say} /> : null}
      {tab === 'arrivals' ? (
        <Arrivals storeId={storeId} products={products} onChange={reload} say={say} />
      ) : null}
      {tab === 'haggle' ? <StallHaggles storeId={storeId} say={say} /> : null}
      {tab === 'revenue' ? <Revenue storeId={storeId} /> : null}
      {/* Demand is bazaar-wide on purpose: a gap nobody fills is what the stall could bring tomorrow. */}
      {tab === 'demand' ? <Demand /> : null}
    </div>
  );
}
