/**
 * The online providers a screen may offer: only those the API has keys for.
 */
import type { ApiClient } from '@bazar/api-client';
import { useEffect, useState } from 'react';

import { ONLINE_PROVIDERS } from '../labels.js';

/**
 * Empty until the API has answered (it answers a signed-in user only: `enabled`). When it could not
 * say, all of them are offered: a button that may fail beats no way to pay.
 */
export function useOnlineProviders(api: () => ApiClient, enabled = true) {
  const [configured, setConfigured] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    api()
      .payments.providers()
      .catch(() => ONLINE_PROVIDERS.map((option) => option.id))
      .then((ids) => {
        if (current) setConfigured(ids);
      });
    return () => {
      current = false;
    };
  }, [api, enabled]);
  return ONLINE_PROVIDERS.filter((option) => configured.includes(option.id));
}
