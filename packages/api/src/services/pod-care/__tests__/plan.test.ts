/**
 * The pod-care card, pure: the days rule (a number only for the disk the
 * remedy frees), the remedies on offer (declared data, recommended first, a
 * remedy that frees nothing is not offered), and the ask is one the ask
 * contract accepts.
 */
import { describe, expect, it } from "vitest";
import { AskSchema } from "@synap-core/types/ask";
import {
  biggestOn,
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
import { HOST_ACTIONS } from "../../pod-health/clean-request.js";
import { POD_CARE_COPY_EN, podCareText } from "../copy.js";
import { composeStorageUsage } from "../../pod-health/storage-usage.js";

const GB = 1e9;
const NOW = new Date("2026-12-07T12:00:00Z");
const data: DiskCondition = {
  metric: "disk:data",
  label: "data",
  level: "warning",
  usedPct: 88,
  usedBytes: null,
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
    const [first] = offeredRemedies(data, separate, decl, NOW);
    expect(first!.description).toBe(
      "Frees about 10 GB. How many days that buys is unknown: it may be another disk."
    );
    expect(first!.description).not.toMatch(/more days?/);
  });

  it("a remedy on the same disk says the days it buys", () => {
    const [first] = offeredRemedies(data, merged, decl, NOW);
    expect(first!.description).toBe(
      "Frees about 10 GB. At the recent rate, that is about 10 more days."
    );
  });

  it("an estimate the host did not give is said, never guessed", () => {
    const [first] = offeredRemedies(
      data,
      { ...merged, reclaimable: null },
      decl,
      NOW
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
    const keys = offeredRemedies(data, merged, decl, NOW).map(
      (o) => o.remedy.key
    );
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
      decl,
      NOW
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
    const ask = diskAsk(offeredRemedies(data, merged, decl, NOW));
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
      "At its recent rate, the data disk fills up in about 20 days: 20 GB free, growing 1.0 GB a day."
    );
    expect(diskWhy({ ...data, daysLeft: null, growthBytesPerDay: null })).toBe(
      "Space is running low on the data disk: 88% full, 20 GB free."
    );
  });
});

describe("before and after (W3, ui-design 37fb7901 revision 2)", () => {
  // Storage's forecast for this disk: 62 GB used, 70 GB free (132 GB), full
  // in 20 days at 3.5 GB a day.
  const forecast: DiskCondition = {
    ...data,
    usedBytes: 62 * GB,
    availBytes: 70 * GB,
    daysLeft: 20,
    growthBytesPerDay: 3.5 * GB,
  };

  it("each fix says the disk now and after, from the tick's one forecast and Storage's formatter", () => {
    const [first, second] = offeredRemedies(forecast, merged, decl, NOW);
    // 10 GB freed buys 2 days (10 / 3.5): full around 27 Dec, then 29 Dec.
    expect(first!.description).toBe(
      "Now 62 GB of 132 GB, full around 27 Dec. After about 52 GB, full around 29 Dec."
    );
    expect(second!.description).toBe(
      "Now 62 GB of 132 GB, full around 27 Dec. After about 56 GB, full around 28 Dec."
    );
  });

  it("a disk that is not filling says now and after, without dates", () => {
    const [first] = offeredRemedies(
      { ...forecast, daysLeft: null, growthBytesPerDay: 0 },
      merged,
      decl,
      NOW
    );
    expect(first!.description).toBe(
      "Now 62 GB of 132 GB, not filling up. After about 52 GB."
    );
  });

  it("the DAYS RULE holds: freed space not known to be on this disk gives no now/after numbers", () => {
    const [first] = offeredRemedies(forecast, separate, decl, NOW);
    expect(first!.description).toBe(
      "Frees about 10 GB. How many days that buys is unknown: it may be another disk."
    );
    expect(first!.description).not.toMatch(/Now|After|full around/);
  });

  it("the why names the alerting disk's two biggest measured categories, or says they are not measured", () => {
    const storage = composeStorageUsage({
      host: {
        read: "ok",
        resources: {
          disks: [
            {
              label: "data",
              path: "/opt/synap/deploy",
              device: "/dev/sda1",
              totalBytes: 132 * GB,
              usedBytes: 62 * GB,
              availBytes: 70 * GB,
              usedPct: 47,
            },
          ],
          mergedLabels: ["docker"],
          docker: {
            imagesBytes: 36 * GB,
            buildCacheBytes: 2 * GB,
            imagesReclaimableBytes: 4 * GB,
            sampledAt: "2026-12-07T11:00:00Z",
          },
        },
      } as never,
      databaseBytes: 1 * GB,
      filesBytes: 8 * GB,
      backups: {
        sampledAt: "2026-12-07T11:00:00Z",
        dumpsBytes: 20 * GB,
        mirrorBytes: 4 * GB,
        cacheBytes: 1 * GB,
      },
    });
    expect(biggestOn("data", storage)).toBe(
      "Biggest: app images 36 GB, local backup copies 25 GB."
    );
    expect(diskWhy(forecast, storage)).toMatch(
      /^At its recent rate, the data disk fills up in about 20 days: .* Biggest: app images 36 GB, local backup copies 25 GB\.$/
    );
    expect(biggestOn("data", null)).toBe("What uses it is not measured yet.");
  });

  it("speaks of the disk by its name, never Docker nor a raw label in quotes", () => {
    const rendered = [
      ...Object.keys(POD_CARE_COPY_EN).map((k) =>
        podCareText(k as keyof typeof POD_CARE_COPY_EN, {
          disk: "docker",
          n: 2,
          days: 3,
          freed: "1 GB",
          pct: 90,
          free: "1 GB",
          rate: "1 GB",
          used: "1 GB",
          total: "2 GB",
          after: "1 GB",
          fullNow: "1 Jan",
          fullAfter: "2 Jan",
          first: "a",
          firstSize: "1 GB",
          second: "b",
          secondSize: "1 GB",
          label: "x",
          step: 1,
          total2: 2,
          action: "a",
          detail: "d",
          minutes: 5,
        })
      ),
      ...offeredRemedies(forecast, merged, decl, NOW).flatMap((o) => [
        o.description,
      ]),
      diskWhy(forecast),
    ];
    expect(rendered.filter((t) => /Docker/.test(t))).toEqual([]);
    expect(rendered.filter((t) => /“(data|docker|backups)”/.test(t))).toEqual(
      []
    );
    expect(podCareText("podCare.disk.label", { disk: "docker" })).toBe(
      "Free room on the apps disk"
    );
    expect(podCareText("podCare.remedy.freeDocker")).toBe(
      "Free the build cache and old images"
    );
    expect(podCareText("podCare.remedy.freeBuildCache")).toBe(
      "Free only the build cache"
    );
  });

  it("offers no fix the host door would refuse", () => {
    for (const r of decl.remedies)
      for (const a of r.actions) {
        expect(HOST_ACTIONS as readonly string[]).toContain(a);
        expect(a).not.toBe("restart-service");
      }
    expect(declarationProblems(POD_CARE_DECLARATIONS)).toEqual([]);
  });
});
