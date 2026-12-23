import { describe, expect, it } from "vitest";
import { normalizeAssetUri, parseDasAsset } from "./heliusAsset.js";

describe("Helius token metadata", () => {
  it("extracts the real display fields returned for a mint", () => {
    expect(parseDasAsset({ content: { json_uri: "ar://meta", metadata: { name: " Bonk ", symbol: "BONK" }, links: { image: "ipfs://ipfs/logo" } } })).toEqual({
      name: "Bonk", symbol: "BONK", imageUri: "https://ipfs.io/ipfs/logo", metadataUri: "https://arweave.net/meta",
    });
  });
  it("rejects executable and malformed image URLs", () => {
    expect(normalizeAssetUri("javascript:alert(1)")).toBeNull();
    expect(normalizeAssetUri("not a uri")).toBeNull();
  });
  it("prefers the canonical image URL over the provider CDN", () => {
    const result = parseDasAsset({ content: { links: { image: "https://origin.example/logo.png" }, files: [{ mime: "image/png", uri: "https://origin.example/logo.png", cdn_uri: "https://cdn.helius.example/logo.png" }] } });
    expect(result.imageUri).toBe("https://origin.example/logo.png");
  });
});
