import type { ApiClient } from '@bazar/api-client';

import { api } from './api';

type UploadFolder = Parameters<ApiClient['uploads']['image']>[0];

/**
 * A photo from the desk's computer, uploaded; returns the URL to put on the stall or the good. A
 * file whose type the browser could not tell is sent as a JPEG.
 */
export async function uploadImage(folder: UploadFolder, file: File): Promise<string> {
  const uploaded = await api().uploads.image(folder, file, file.type || 'image/jpeg');
  return uploaded.url;
}
