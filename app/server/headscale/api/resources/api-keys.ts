import type { Key } from "~/types";
import { normalizeApiKeyPrefixForMutation } from "~/utils/api-key";

import type { Capabilities } from "../capabilities";
import type { Transport } from "../transport";

export interface ApiKeyApi {
  list(): Promise<Key[]>;
  create(expiration: Date): Promise<string>;
  expire(prefix: string): Promise<void>;
  delete(prefix: string): Promise<void>;
}

export function makeApiKeyApi(
  transport: Transport,
  _capabilities: Capabilities,
  apiKey: string,
): ApiKeyApi {
  return {
    list: async () => {
      const { apiKeys } = await transport.request<{ apiKeys: Key[] }>({
        method: "GET",
        path: "v1/apikey",
        apiKey,
      });
      return apiKeys;
    },
    create: async (expiration) => {
      const { apiKey: secret } = await transport.request<{ apiKey: string }>({
        method: "POST",
        path: "v1/apikey",
        apiKey,
        body: { expiration: expiration.toISOString() },
      });
      return secret;
    },
    expire: async (prefix) => {
      await transport.request({
        method: "POST",
        path: "v1/apikey/expire",
        apiKey,
        body: { prefix: normalizeApiKeyPrefixForMutation(prefix) },
      });
    },
    delete: async (prefix) => {
      await transport.request({
        method: "DELETE",
        path: `v1/apikey/${encodeURIComponent(normalizeApiKeyPrefixForMutation(prefix))}`,
        apiKey,
      });
    },
  };
}
