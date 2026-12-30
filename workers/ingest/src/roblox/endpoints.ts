// The ONLY module allowed to build Roblox request URLs.
// Every endpoint below is on the approved list in
// .devin/skills/polite-api-ingestion and docs/ARCHITECTURE.md.

export function placeToUniverseUrl(placeId: string | number): string {
  const id = encodeURIComponent(String(placeId));
  return `https://apis.roblox.com/universes/v1/places/${id}/universe`;
}

export function gamesUrl(universeIds: (string | number)[]): string {
  return `https://games.roblox.com/v1/games?universeIds=${universeIds.join(",")}`;
}

export function gameVotesUrl(universeIds: (string | number)[]): string {
  return `https://games.roblox.com/v1/games/votes?universeIds=${universeIds.join(",")}`;
}

export function gamePassesUrl(
  universeId: string | number,
  pageToken?: string,
): string {
  const base = `https://apis.roblox.com/game-passes/v1/universes/${encodeURIComponent(String(universeId))}/game-passes?passView=Full&pageSize=100`;
  return pageToken ? `${base}&pageToken=${encodeURIComponent(pageToken)}` : base;
}

export function gamePassProductInfoUrl(gamePassId: string | number): string {
  return `https://apis.roblox.com/game-passes/v1/game-passes/${encodeURIComponent(String(gamePassId))}/product-info`;
}

export function omniSearchUrl(
  searchQuery: string,
  sessionId: string,
  pageToken?: string,
): string {
  const base = `https://apis.roblox.com/search-api/omni-search?searchQuery=${encodeURIComponent(searchQuery)}&sessionId=${encodeURIComponent(sessionId)}&pageType=all`;
  return pageToken ? `${base}&pageToken=${encodeURIComponent(pageToken)}` : base;
}

// ---------------------------------------------------------------------------
// runtime type guards (hand-written; no zod)
// ---------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const numOrNull = (v: unknown): boolean =>
  typeof v === "number" || v === null || v === undefined;
export { numOrNull };

export interface PlaceUniverseResponse {
  universeId: number;
}

export function isPlaceUniverseResponse(
  v: unknown,
): v is PlaceUniverseResponse {
  return isObj(v) && typeof v.universeId === "number";
}

export interface ApiGame {
  id: number;
  rootPlaceId: number;
  name: string;
  description?: string | null;
  creator?: { id?: number; name?: string; type?: string } | null;
  playing?: number | null;
  visits?: number | null;
  maxPlayers?: number | null;
  created?: string | null;
  updated?: string | null;
  favoritedCount?: number | null;
  genre?: string | null;
}

export interface GamesResponse {
  data: ApiGame[];
}

export function isGamesResponse(v: unknown): v is GamesResponse {
  return (
    isObj(v) &&
    Array.isArray(v.data) &&
    v.data.every(
      (g) =>
        isObj(g) &&
        typeof g.id === "number" &&
        typeof g.rootPlaceId === "number" &&
        typeof g.name === "string",
    )
  );
}

export function isErrorResponse(
  v: unknown,
): v is { errors: { code: number; message: string }[] } {
  return (
    isObj(v) &&
    Array.isArray(v.errors) &&
    v.errors.every(
      (e) => isObj(e) && typeof e.code === "number",
    )
  );
}

export interface ApiVotes {
  id: number;
  upVotes: number;
  downVotes: number;
}

export interface VotesResponse {
  data: ApiVotes[];
}

export function isVotesResponse(v: unknown): v is VotesResponse {
  return (
    isObj(v) &&
    Array.isArray(v.data) &&
    v.data.every(
      (x) =>
        isObj(x) &&
        typeof x.id === "number" &&
        typeof x.upVotes === "number" &&
        typeof x.downVotes === "number",
    )
  );
}

export interface ApiGamePass {
  id: number;
  productId?: number | null;
  name?: string;
  displayName?: string;
  isForSale?: boolean;
  price?: number | null;
  created?: string | null;
  updated?: string | null;
}

export interface GamePassesResponse {
  gamePasses: ApiGamePass[];
  nextPageToken?: string | null;
}

export function isGamePassesResponse(
  v: unknown,
): v is GamePassesResponse {
  return (
    isObj(v) &&
    Array.isArray(v.gamePasses) &&
    v.gamePasses.every((p) => isObj(p) && typeof p.id === "number") &&
    (v.nextPageToken === undefined ||
      v.nextPageToken === null ||
      typeof v.nextPageToken === "string")
  );
}

export interface ProductInfoResponse {
  TargetId?: number;
  ProductType?: string;
  AssetId?: number;
  ProductId?: number;
  Name?: string;
  Description?: string | null;
  PriceInRobux?: number | null;
  IsForSale?: boolean;
  IsLimited?: boolean;
  IsLimitedUnique?: boolean;
}

export function isProductInfoResponse(
  v: unknown,
): v is ProductInfoResponse {
  return isObj(v);
}

export interface OmniSearchContent {
  universeId?: number;
  rootPlaceId?: number;
  name?: string;
  contentType?: string;
  contentId?: number;
  playerCount?: number;
  totalUpVotes?: number;
  totalDownVotes?: number;
}

export interface OmniSearchResult {
  contentGroupType?: string;
  contents: OmniSearchContent[];
}

export interface OmniSearchResponse {
  searchResults: OmniSearchResult[];
  nextPageToken?: string | null;
}

export function isOmniSearchResponse(
  v: unknown,
): v is OmniSearchResponse {
  return (
    isObj(v) &&
    Array.isArray(v.searchResults) &&
    v.searchResults.every(
      (r) => isObj(r) && Array.isArray(r.contents),
    ) &&
    (v.nextPageToken === undefined ||
      v.nextPageToken === null ||
      typeof v.nextPageToken === "string")
  );
}
