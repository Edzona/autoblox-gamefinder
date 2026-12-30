import { describe, expect, it } from "vitest";
import { bucketTimestamp, toSnapshotRecords } from "./pollSnapshots.js";

describe("bucketTimestamp", () => {
  it("floors to the bucket", () => {
    const d = new Date("2026-12-28T10:37:22Z");
    expect(bucketTimestamp(d, 60).toISOString()).toBe(
      "2026-12-28T10:00:00.000Z",
    );
    expect(bucketTimestamp(d, 120).toISOString()).toBe(
      "2026-12-28T10:00:00.000Z",
    );
    expect(bucketTimestamp(d, 15).toISOString()).toBe(
      "2026-12-28T10:30:00.000Z",
    );
  });
});

describe("toSnapshotRecords", () => {
  const captured = new Date("2026-12-28T10:00:00Z");
  const game = {
    id: 101,
    rootPlaceId: 1001,
    name: "X",
    playing: 5,
    visits: 100,
    favoritedCount: 20,
    created: "2026-01-01T00:00:00Z",
    updated: "2026-12-01T00:00:00Z",
  };

  it("joins votes by id", () => {
    const rows = toSnapshotRecords(
      [game],
      [{ id: 101, upVotes: 9, downVotes: 1 }],
      captured,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.up_votes).toBe(9);
    expect(rows[0]!.universe_id).toBe(101);
    expect(rows[0]!.captured_at).toBe(captured.toISOString());
  });

  it("missing votes → null", () => {
    const rows = toSnapshotRecords([game], [], captured);
    expect(rows[0]!.up_votes).toBeNull();
    expect(rows[0]!.down_votes).toBeNull();
  });
});
