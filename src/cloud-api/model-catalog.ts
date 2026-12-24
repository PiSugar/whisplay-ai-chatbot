import { proxyFetch } from "./proxy-fetch";

type CatalogRuntime = { max_context_tokens?: number | null; max_input_characters?: number };

interface CatalogModel {
  id?: string;
  model_id?: string;
  context?: number | string;
  context_length?: number | string;
  context_window?: number | string;
  uniblock?: { context_window_tokens?: number | string };
  input_modalities?: { supported_inputs?: { max_context_length?: { value?: number | string } } }[];
  runtime?: CatalogRuntime;
  tiers?: Record<string, { selector?: string; runtime?: CatalogRuntime }>;
}

export async function fetchModelCatalog(url: string, apiKey?: string, listKey: "data" | "models" = "data"): Promise<CatalogModel[]> {
  const response = await proxyFetch(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Model catalog ${url} returned HTTP ${response.status}`);
  const payload = await response.json();
  const models = payload?.[listKey];
  return Array.isArray(models) ? models : [];
}
