'use client';

import { useState } from 'react';

import { FileButton } from '@/features/file-button';
import { api } from '@/lib/api';

import { useStallAction } from '../_hooks/use-stall-action';

interface ImportResult {
  created: number;
  updated: number;
  skipped: string[];
}

/** The whole shelf from one spreadsheet; re-uploads update prices and stock by name. */
export function ImportCsv({
  storeId,
  onChange,
  say,
}: {
  storeId: string;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const { busy, run } = useStallAction(say);
  const pick = async (file: File) => {
    try {
      setCsv(await file.text());
    } catch {
      say('Файл не прочитался — сохраните его как CSV и попробуйте снова');
    }
  };
  const submit = () =>
    run(async () => {
      const r = await api().stores.importProducts(storeId, csv);
      setResult(r);
      say(`Добавлено ${r.created}, обновлено ${r.updated}, пропущено ${r.skipped.length}`);
      onChange();
    }, 'Не получилось загрузить товары');
  return (
    // On paper, not on the ground: a field on the dark hall reads as a muddy box.
    <div className="card mt-3 p-4">
      <p className="text-sm text-ink-muted">
        Колонки:{' '}
        <code>name_ru;name_uz;price;unit;category;image_url;stock;weight_grams;old_price</code> —
        разделитель любой (табуляция, «;» или «,»), первая строка — заголовок. Цена в сумах, вес в
        граммах, категория — слаг (dairy, grocery…). Строки без фото и с алкоголем/табаком
        пропускаются. Повторная загрузка обновляет цены и остатки по названию.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <FileButton
          className="btn-secondary"
          accept=".csv,text/csv,text/plain"
          onFile={(file) => void pick(file)}
        >
          Выбрать файл
        </FileButton>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || csv.trim() === ''}
          onClick={() => void submit()}
        >
          Загрузить
        </button>
      </div>
      <textarea
        className="field mt-3 min-h-[200px] w-full font-mono text-xs"
        value={csv}
        onChange={(e) => setCsv(e.target.value)}
        placeholder={
          'name_ru;price;unit;category;image_url\nМолоко 3.2%, 1 л;12500;PCS;dairy;https://…'
        }
      />
      {result ? (
        <div className="card mt-3 p-4 text-sm">
          <div>
            Добавлено <b>{result.created}</b>, обновлено <b>{result.updated}</b>, пропущено{' '}
            <b>{result.skipped.length}</b>
          </div>
          {result.skipped.length > 0 ? (
            <div className="mt-2 text-xs text-ink-muted">
              Пропущено (строка: причина): {result.skipped.join(', ')}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
