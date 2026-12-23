import { config } from "../config.js";

export interface TokenMetadataResult {
  name: string | null;
  symbol: string | null;
  imageUri: string | null;
  metadataUri: string | null;
}

interface DasAsset {
  content?: {
    json_uri?: string;
    metadata?: { name?: string; symbol?: string };
    links?: { image?: string };
    files?: Array<{ cdn_uri?: string; uri?: string; mime?: string }>;
  };
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\0/g, "").trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

export function normalizeAssetUri(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const uri = value.trim();
  if (!uri) return null;
  if (uri.startsWith("ipfs://")) return `https://ipfs.io/ipfs/${uri.slice(7).replace(/^ipfs\//, "")}`;
  if (uri.startsWith("ar://")) return `https://arweave.net/${uri.slice(5)}`;
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function parseDasAsset(asset: DasAsset | null | undefined): TokenMetadataResult {
  const content = asset?.content;
  const image = content?.links?.image
    ?? content?.files?.find((file) => file.mime?.startsWith("image/"))?.uri
    ?? content?.files?.find((file) => file.mime?.startsWith("image/"))?.cdn_uri
    ?? content?.files?.[0]?.cdn_uri
    ?? content?.files?.[0]?.uri;
  return {
    name: cleanText(content?.metadata?.name, 200),
    symbol: cleanText(content?.metadata?.symbol, 50),
    imageUri: normalizeAssetUri(image),
    metadataUri: normalizeAssetUri(content?.json_uri),
  };
}

export async function fetchTokenMetadata(mintAddress: string): Promise<TokenMetadataResult> {
  const response = await fetch(config.heliusRpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `token-metadata-${mintAddress}`,
      method: "getAsset",
      params: { id: mintAddress, displayOptions: { showFungible: true } },
    }),
  });
  if (!response.ok) throw new Error(`Helius DAS HTTP ${response.status}`);
  const body = await response.json() as { result?: DasAsset; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message ?? "Helius DAS getAsset gagal");
  return parseDasAsset(body.result);
}
