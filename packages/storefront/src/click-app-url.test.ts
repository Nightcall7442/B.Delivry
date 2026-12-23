/** Click's app takes the same path and query as its site, under click:// — the amount and order must survive. */
import { describe, expect, it } from 'vitest';

import { clickAppUrl } from './checkout.js';

describe('the link into the Click app', () => {
  it('keeps the path and the query exactly as the API built them', () => {
    const query =
      'service_id=1&merchant_id=2&amount=30000.00&transaction_param=abc&return_url=bazar-customer%3A%2F%2Forder%2Fabc';
    expect(clickAppUrl(`https://my.click.uz/services/pay?${query}`)).toBe(
      `click://my.click.uz/services/pay?${query}`,
    );
  });

  it('leaves every other address alone', () => {
    expect(clickAppUrl('https://checkout.paycom.uz/abc')).toBeNull();
    expect(clickAppUrl('https://my.click.uz.example.com/services/pay')).toBeNull();
    expect(clickAppUrl('http://my.click.uz/services/pay')).toBeNull();
  });
});
