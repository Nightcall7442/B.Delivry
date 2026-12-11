/**
 * A link a client hands back after an upload goes into a customer's push and onto a public page, so
 * only a file this platform's upload route wrote may be taken: same address the providers write,
 * a public folder the caller names, a generated file name, nothing more.
 */
import { describe, expect, it } from 'vitest';
import type { StorageConfig } from '../../src/config/storage.config.js';
import { isOwnUpload, uploadBase } from '../../src/integrations/storage/public-url.js';

const storage = (over: Partial<StorageConfig>): StorageConfig => ({
  provider: 's3',
  bucket: 'bazar',
  region: 'auto',
  maxUploadBytes: 1,
  signedUrlTtlSeconds: 60,
  allowedImageTypes: [],
  ...over,
});
const check = (url: string, config: StorageConfig) =>
  isOwnUpload(url, {
    storage: config,
    apiBaseUrl: 'https://api.bazar.uz',
    folders: ['product-images', 'weighing', 'delivery-proofs'],
  });

describe('the platform’s own uploads', () => {
  it('start where the providers write them: the public URL, the bucket on S3, or /storage', () => {
    expect(uploadBase(storage({ publicUrl: 'https://cdn.bazar.uz/' }))).toBe(
      'https://cdn.bazar.uz',
    );
    expect(uploadBase(storage({ endpoint: 'https://s3.example/' }))).toBe(
      'https://s3.example/bazar',
    );
    expect(uploadBase(storage({}))).toBe('https://s3.auto.amazonaws.com/bazar');
    expect(uploadBase(storage({ provider: 'local' }))).toBe('/storage');
  });

  it('accept a generated file in a named public folder of that address', () => {
    const cdn = storage({ publicUrl: 'https://cdn.bazar.uz/files' });
    expect(check('https://cdn.bazar.uz/files/weighing/0b9f-1c.jpg', cdn)).toBe(true);
    expect(check('https://cdn.bazar.uz/files/product-images/a_b.webp', cdn)).toBe(true);
    // The local provider's relative base is the API's own /storage route.
    expect(
      check('https://api.bazar.uz/storage/weighing/a.jpg', storage({ provider: 'local' })),
    ).toBe(true);
  });

  it('refuse anything else', () => {
    const cdn = storage({ publicUrl: 'https://cdn.bazar.uz/files' });
    for (const url of [
      'https://evil.example/files/weighing/a.jpg',
      'http://cdn.bazar.uz/files/weighing/a.jpg',
      'https://cdn.bazar.uz.evil.example/files/weighing/a.jpg',
      'https://user@cdn.bazar.uz/files/weighing/a.jpg',
      'https://cdn.bazar.uz/other/weighing/a.jpg',
      'https://cdn.bazar.uz/files/avatars/a.jpg',
      // Private, even when named.
      'https://cdn.bazar.uz/files/delivery-proofs/a.jpg',
      'https://cdn.bazar.uz/files/weighing/sub/a.jpg',
      'https://cdn.bazar.uz/files/weighing/a.jpg?redirect=1',
      'https://cdn.bazar.uz/files/weighing/a.jpg#x',
      'https://cdn.bazar.uz/files/weighing/',
      'https://cdn.bazar.uz/files/weighing/%2e%2e',
      'not a url',
    ]) {
      expect(check(url, cdn), url).toBe(false);
    }
  });

  it('on a shared S3 host, are this bucket’s only', () => {
    const s3 = storage({ endpoint: 'https://s3.example' });
    expect(check('https://s3.example/bazar/weighing/a.jpg', s3)).toBe(true);
    expect(check('https://s3.example/someone-else/weighing/a.jpg', s3)).toBe(false);
  });
});
