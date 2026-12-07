/**
 * The pod-care card, pure: the days rule (a number only for the disk the
 * remedy frees), the remedies on offer (declared data, recommended first, a
 * remedy that frees nothing is not offered), and the ask is one the ask
 * contract accepts.
 */
import { describe, expect, it } from "vitest";
import { AskSchema } from "@synap-core/types/ask";
import {
  daysBought,
  diskAsk,
  diskWhy,
  offeredRemedies,
  sameDisk,
  type DiskCondition,
  type HostDiskFacts,
} from "../plan.js";
import {
  declarationFor,
  declarationProblems,
  POD_CARE_DECLARATIONS,
} from "../remedies.js";

const GB = 1e9;
const data: DiskCondition = {
  metric: "disk:data",
  label: "data",
  level: "warning",
  usedPct: 88,
  availBytes: 20 * GB,
  daysLeft: 20,
  growthBytesPerDay: GB,
};
const decl = declarationFor("disk:data")!;
const reclaimable = { buildCacheBytes: 6 * GB, imagesReclaimableBytes: 4 * GB };
/** One filesystem: the host merged `docker` into `data`. */
const merged: HostDiskFacts = {
  keptLabels: ["data"],
  mergedLabels: ["docker"],
  reclaimable,
};
/** Two disks listed: Docker's may be another mount. */
const separate: HostDiskFacts = {
  keptLabels: ["data", "docker"],
  mergedLabels: [],
  reclaimable,
};

describe("the days rule", () => {
  it("is the same disk only when the remedy frees the alerting label or was merged into it", () => {
    expect(sameDisk("data", "docker", merged)).toBe("same");
    expect(sameDisk("docker", "docker", separate)).toBe("same");
    expect(sameDisk("data", "docker", separate)).toBe("unknown");
    // Merged, but more than one disk left: which one it joined is not known.
    expect(
      sameDisk("data", "docker", {
        keptLabels: ["data", "backups"],
        mergedLabels: ["docker"],
      })
    ).toBe("unknown");
  });

  it("counts days only for the same disk, a known estimate and a growing disk", () => {
    expect(daysBought("same", 10 * GB, GB)).toBe(10);
    expect(daysBought("unknown", 10 * GB, GB)).toBeNull();
    expect(daysBought("same", null, GB)).toBeNull();
    expect(daysBought("same", 10 * GB, 0)).toBeNull();
    expect(daysBought("same", 10 * GB, null)).toBeNull();
  });

  it("a remedy on another disk states what it frees and promises no days", () => {
    const [first] = offeredRemedies(data, separate, decl);
    expect(first!.description).toBe(
      "Frees about 10 GB. How many days that buys is unknown: it may be another disk."
    );
    expect(first!.description).not.toMatch(/more days?/);
  });

  it("a remedy on the same disk says the days it buys", () => {
    const [first] = offeredRemedies(data, merged, decl);
    expect(first!.description).toBe(
      "Frees about 10 GB. At the recent rate, that is about 10 more days."
    );
  });

  it("an estimate the host did not give is said, never guessed", () => {
    const [first] = offeredRemedies(
      data,
      { ...merged, reclaimable: null },
      decl
    );
    expect(first!.estimate).toBeNull();
    expect(first!.description).toBe(
      "The host has not said how much this frees."
    );
  });
});

describe("the remedies on offer", () => {
  it("are the declared ones, recommended first", () => {
    expect(declarationProblems(POD_CARE_DECLARATIONS)).toEqual([]);
    const keys = offeredRemedies(data, merged, decl).map((o) => o.remedy.key);
    expect(keys).toEqual([
      "free-docker-cache-and-images",
      "free-docker-build-cache",
    ]);
  });

  it("a remedy that frees nothing is not offered", () => {
    const keys = offeredRemedies(
      data,
      {
        ...merged,
        reclaimable: { buildCacheBytes: 0, imagesReclaimableBytes: 3 * GB },
      },
      decl
    ).map((o) => o.remedy.key);
    expect(keys).toEqual(["free-docker-cache-and-images"]);
  });

  it("a declaration naming an action off the host allowlist is refused", () => {
    expect(
      declarationProblems([
        {
          metricPrefix: "disk:",
          remedies: [
            {
              key: "x",
              label: "podCare.remedy.freeDocker",
              actions: ["drop-volumes" as never, "restart-service"],
              frees: [],
              freesDisk: "data",
              recommended: true,
            },
          ],
        },
      ])
    ).toEqual([
      "x: drop-volumes is not a host action",
      "x: restart-service needs a service",
    ]);
  });
});

describe("the card", () => {
  it("is a choose the ask contract accepts: closed, a commitment, the recommendation presentation", () => {
    const ask = diskAsk(offeredRemedies(data, merged, decl));
    expect(AskSchema.safeParse(ask).success).toBe(true);
    expect(ask).toMatchObject({
      mode: "choose",
      allowOther: false,
      stakes: "commitment",
      presentation: "recommendation",
    });
    const options = ask.options as Array<{ recommended?: boolean }>;
    expect(options[0]!.recommended).toBe(true);
    expect(options.filter((o) => o.recommended)).toHaveLength(1);
  });

  it("says the condition in measured numbers", () => {
    expect(diskWhy(data)).toBe(
      "The disk “data” fills up in about 20 days at its recent rate: 20 GB free, growing 1.0 GB a day."
    );
    expect(diskWhy({ ...data, daysLeft: null, growthBytesPerDay: null })).toBe(
      "The disk “data” is 88% full, 20 GB free."
    );
  });
});
