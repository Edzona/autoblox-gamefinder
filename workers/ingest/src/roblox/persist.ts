import type { Logger } from "../lib/logger.js";
import type { Config } from "../lib/config.js";

export interface GameRow {
  universe_id: number;
  root_place_id: number;
  name: string;
  name_norm: string;
  name_tokens: string[];
  creator_id: number | null;
  creator_type: string | null;
  genre: string | null;
  roblox_created_at: string | null;
  roblox_updated_at: string | null;
  discovered_via?: string;
  discovery_keyword?: string | null;
  last_seen_at: string;
}

export interface SnapshotRow {
  universe_id: number;
  captured_at: string;
  playing: number | null;
  visits: number | null;
  favorited_count: number | null;
  up_votes: number | null;
  down_votes: number | null;
  roblox_created_at: string | null;
  roblox_updated_at: string | null;
  raw: unknown;
}

export interface PassRow {
  game_pass_id: number;
  universe_id: number;
  product_id: number | null;
  name: string;
  price: number | null;
  is_for_sale: boolean;
  pass_created_at: string | null;
  pass_updated_at: string | null;
  last_seen_at: string;
  raw: unknown;
}

export interface RisingCandidate {
  universeId: number;
  ccuNow: number | null;
  mbv: number | null;
  ccuGrowth48h: number | null;
}

export interface Persister {
  upsertGames(rows: GameRow[]): Promise<number>;
  upsertSnapshots(rows: SnapshotRow[]): Promise<number>;
  upsertPasses(rows: PassRow[]): Promise<number>;
  markPassesEnriched(universeIds: number[], at: Date): Promise<void>;
  loadTrackedUniverseIds(limit?: number): Promise<number[]>;
  loadRisingCandidates(limit?: number): Promise<RisingCandidate[]>;
  refreshScores(asOf: Date): Promise<number>;
}

interface SupabaseClientLike {
  from(table: string): {
    upsert(
      rows: unknown[],
      opts: { onConflict: string },
    ): Promise<{ error: { message: string } | null; count?: number | null }>;
    update(v: Record<string, unknown>): {
      in(col: string, vals: unknown[]): Promise<{ error: { message: string } | null }>;
    };
    select(cols: string): {
      order(
        col: string,
        o: { ascending: boolean; nullsFirst?: boolean },
      ): {
        limit(n: number): Promise<{
          data: unknown;
          error: { message: string } | null;
        }>;
      };
      limit(n: number): Promise<{
        data: unknown;
        error: { message: string } | null;
      }>;
    };
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message: string } | null }>;
}

export async function createSupabasePersister(
  cfg: Config,
  logger: Logger,
): Promise<Persister> {
  if (!cfg.supabaseUrl || !cfg.supabaseServiceRoleKey) {
    throw new Error(
      "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for a live run",
    );
  }
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, {
    auth: { persistSession: false },
  }) as unknown as SupabaseClientLike;

  const upsertInto = async (
    table: string,
    rows: unknown[],
    onConflict: string,
  ): Promise<number> => {
    if (rows.length === 0) return 0;
    const { error } = await sb.from(table).upsert(rows, { onConflict });
    if (error) throw new Error(`${table} upsert failed: ${error.message}`);
    return rows.length;
  };

  return {
    upsertGames: (rows) =>
      upsertInto("games", rows, "universe_id"),
    upsertSnapshots: (rows) =>
      upsertInto("game_snapshots", rows, "universe_id,captured_at"),
    upsertPasses: (rows) =>
      upsertInto("game_passes", rows, "game_pass_id"),
    async markPassesEnriched(universeIds, at) {
      if (universeIds.length === 0) return;
      const { error } = await sb
        .from("games")
        .update({ passes_enriched_at: at.toISOString() })
        .in("universe_id", universeIds);
      if (error)
        throw new Error(`markPassesEnriched failed: ${error.message}`);
    },
    async loadTrackedUniverseIds(limit) {
      const q = sb.from("games").select("universe_id");
      const { data, error } = await q.limit(limit ?? 10_000);
      if (error)
        throw new Error(`loadTrackedUniverseIds failed: ${error.message}`);
      return (data as { universe_id: number }[]).map((r) => r.universe_id);
    },
    async loadRisingCandidates(limit) {
      const { data, error } = await sb
        .from("game_scores")
        .select(
          "universe_id, ccu_now, micro_breakout_velocity, ccu_growth_48h",
        )
        .order("opportunity_score", {
          ascending: false,
          nullsFirst: false,
        })
        .limit(limit ?? 500);
      if (error)
        throw new Error(`loadRisingCandidates failed: ${error.message}`);
      return (data as Record<string, unknown>[]).map((r) => ({
        universeId: r.universe_id as number,
        ccuNow: (r.ccu_now as number | null) ?? null,
        mbv: (r.micro_breakout_velocity as number | null) ?? null,
        ccuGrowth48h: (r.ccu_growth_48h as number | null) ?? null,
      }));
    },
    async refreshScores(asOf) {
      const { data, error } = await sb.rpc("refresh_game_scores", {
        p_as_of: asOf.toISOString(),
      });
      if (error)
        throw new Error(`refresh_game_scores failed: ${error.message}`);
      return typeof data === "number" ? data : 0;
    },
  };
}

export function createDryRunPersister(logger: Logger): Persister {
  const logWrite = (table: string, rows: unknown[]): number => {
    logger.info({
      msg: "dry-run: would write",
      table,
      items_would_write: rows.length,
      sample: rows.slice(0, 3),
    });
    return rows.length;
  };
  return {
    upsertGames: async (rows) => logWrite("games", rows),
    upsertSnapshots: async (rows) => logWrite("game_snapshots", rows),
    upsertPasses: async (rows) => logWrite("game_passes", rows),
    markPassesEnriched: async (universeIds, at) => {
      logger.info({
        msg: "dry-run: would set passes_enriched_at",
        table: "games",
        universe_ids: universeIds,
        at: at.toISOString(),
      });
    },
    loadTrackedUniverseIds: async () => {
      logger.info({
        msg: "dry-run: loadTrackedUniverseIds unavailable; pass --universe-ids",
      });
      return [];
    },
    loadRisingCandidates: async () => {
      logger.info({
        msg: "dry-run: loadRisingCandidates unavailable; pass --universe-ids",
      });
      return [];
    },
    refreshScores: async (asOf) => {
      logger.info({
        msg: "dry-run: would call rpc refresh_game_scores",
        p_as_of: asOf.toISOString(),
      });
      return 0;
    },
  };
}
