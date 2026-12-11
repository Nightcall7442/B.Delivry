/**
 * Where the platform's public uploads live, and whether a link is one of them.
 *
 * A link a client hands back after an upload (a «Покажите товар» answer, say) ends up in a push to a
 * customer and on a product's page. Only a file this API wrote is fit for that: anything else is a
 * stranger's server watching who opens it, or a picture nobody here ever saw.
 */
import type { StorageConfig, StorageFolder } from '../../config/storage.config.js';
import { isPrivateFolder } from './storage-provider.interface.js';

/** The S3 endpoint as the provider talks to it: path-style, no trailing slash. */
export function storageEndpoint(config: StorageConfig): string {
  return (config.endpoint ?? `https://s3.${config.region}.amazonaws.com`).replace(/\/$/, '');
}

/**
 * What every public upload's URL starts with, exactly as the providers write it (before
 * `/<folder>/<key>`): the configured public URL, else this bucket on the S3 endpoint (path-style,
 * where the object really is — and a shared host's other buckets are not ours), else the API's own
 * `/storage` route (relative — the local provider in development).
 */
export function uploadBase(config: StorageConfig): string {
  if (config.publicUrl !== undefined) return config.publicUrl.replace(/\/$/, '');
  return config.provider === 's3' ? `${storageEndpoint(config)}/${config.bucket}` : '/storage';
}

/** A file name the upload route generates: `<uuid>.<ext>`, nothing that walks out of its folder. */
const UPLOAD_KEY = /^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/;

/**
 * Whether `url` is a file the upload route wrote into one of `folders` of this platform's own
 * storage. A relative base (the local provider) is read against `apiBaseUrl`. Private folders never
 * match: they have no public link to hand on.
 */
export function isOwnUpload(
  url: string,
  options: { storage: StorageConfig; apiBaseUrl: string; folders: readonly StorageFolder[] },
): boolean {
  let link: URL;
  let base: URL;
  try {
    link = new URL(url);
    base = new URL(uploadBase(options.storage), options.apiBaseUrl);
  } catch {
    return false;
  }
  if (link.origin !== base.origin || link.username !== '' || link.password !== '') return false;
  if (link.search !== '' || link.hash !== '') return false;
  const prefix = base.pathname.replace(/\/$/, '');
  if (!link.pathname.startsWith(`${prefix}/`)) return false;
  const [folder, key, ...rest] = link.pathname.slice(prefix.length + 1).split('/');
  return (
    rest.length === 0 &&
    folder !== undefined &&
    key !== undefined &&
    UPLOAD_KEY.test(key) &&
    (options.folders as readonly string[]).includes(folder) &&
    !isPrivateFolder(folder as StorageFolder)
  );
}
