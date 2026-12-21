/**
 * A connection's import proposal is a RUN (intake waves 3+6): the first-run
 * proposal a sync files is minted a run session by the import door (which
 * follows the Import playbook), filed IN it, and the run moves to `review`.
 * Keyed by the connection, so a sync that files again while the run is open
 * lands in the same room. A re-run that finds its proposal already pending
 * mints nothing.
 *
 * Seams: the intake door, the stage move, the proposal door and the
 * prior-proposal lookup (their own suites pin them).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  ensure: vi.fn(async (_input: unknown): Promise<unknown> => undefined),
  move: vi.fn(async (_input: unknown) => "moved"),
  create: vi.fn(async (_input: unknown) => ({ proposal: { id: "prop-1" } })),
  prior: vi.fn(async (_input: unknown) => null as { id: string } | null),
}));

vi.mock("./intake/ensure-intake-session.js", () => ({
  ensureIntakeSession: h.ensure,
}));
vi.mock("./import/run-stage.js", () => ({ moveImportRunStage: h.move }));
vi.mock("../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: h.create,
}));
vi.mock("./import/structuring.js", () => ({
  findPriorImportGraphProposal: h.prior,
  buildImportGraphProposalData: (d: Record<string, unknown>) => d,
}));

const { submitSyncGraphToImport } =
  await import("./connector-import-bridge.js");

const input = {
  userId: "owner-1",
  workspaceId: "ws-1",
  operations: [],
  summary: "First import from Google",
  connectionSync: {
    connectionId: "conn-1",
    provider: "google",
    kinds: ["contact"],
    keepSyncing: true,
    kindByRef: {},
  },
};

beforeEach(() => {
  h.ensure.mockReset();
  h.ensure.mockResolvedValue({
    status: "minted",
    sessionId: "run-1",
    reused: false,
  });
  h.move.mockClear();
  h.create.mockClear();
  h.prior.mockReset();
  h.prior.mockResolvedValue(null);
});

describe("submitSyncGraphToImport — the proposal is filed in a run session", () => {
  it("mints the run through the import door, files in it, and moves it to review", async () => {
    const out = await submitSyncGraphToImport(input);

    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.ensure.mock.calls[0]![0]).toMatchObject({
      userId: "owner-1",
      workspaceId: "ws-1",
      door: "import",
      correlationKey: "connection-sync:conn-1",
    });
    expect(h.create.mock.calls[0]![0]).toMatchObject({ sessionId: "run-1" });
    expect(h.move).toHaveBeenCalledWith({
      sessionId: "run-1",
      userId: "owner-1",
      toStage: "review",
    });
    expect(out).toEqual({
      proposalId: "prop-1",
      deduplicated: false,
      sessionId: "run-1",
    });
  });

  it("a run that cannot be minted still files the proposal, without a room", async () => {
    h.ensure.mockResolvedValue({
      status: "failed",
      sessionId: null,
      error: "db down",
    });
    const out = await submitSyncGraphToImport(input);
    expect(h.create.mock.calls[0]![0]).toMatchObject({ sessionId: null });
    expect(h.move).not.toHaveBeenCalled();
    expect(out.proposalId).toBe("prop-1");
  });

  it("an identical proposal already pending mints no run and files nothing", async () => {
    h.prior.mockResolvedValue({ id: "prop-0" });
    const out = await submitSyncGraphToImport(input);
    expect(out).toEqual({ proposalId: "prop-0", deduplicated: true });
    expect(h.ensure).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });
});
