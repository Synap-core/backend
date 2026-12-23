/**
 * Backups › Settings, variant B (ui-design 86437b76; founder 8 Dec 2026).
 *
 * The control budget (rules/surfaces "One focus per screen": at most 15
 * controls, at most one filled button, nav not counted) is COUNTED on the
 * rendered markup: buttons, links and switches, minus the phone-only Back link.
 *
 * Rows, each ruling out a wrong outcome:
 *  - hosted (an off-host place): 8 controls, no filled button; each place a
 *    chip with its own remove (rules out "a place you cannot take away");
 *  - copies stay on this server: 5 controls and exactly one filled button,
 *    "Add a copy off this machine"; "This server" has no remove and no
 *    per-card "+ Add" (rules out a dead control and a second door to the
 *    same flow);
 *  - a place removed from a scope is offered back by name, one control
 *    (rules out "removed for good until W2b");
 *  - a failed read: the failure and Try again, never the cards (rules out
 *    "a failed read shown as copying nothing");
 *  - saving says so; a failed save says nothing changed, with its reason and
 *    Try again;
 *  - the weakening confirm: the consequence of the widest move, undo, two
 *    controls; with a stale sign-in, "Sign in again to confirm".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/backups/settings",
}));

import {
  BackupSettingsView,
  ConfirmActions,
  ConfirmBody,
  type SettingsHandlers,
  type SettingsState,
} from "./settings-view";
import type { PlanView } from "./settings-model";
import { backupOverview } from "../../_lib/backup-model";

const noop = () => undefined;
const handlers: SettingsHandlers = {
  onRetryRead: noop,
  onRetrySave: noop,
  onConfirm: noop,
  onCancelConfirm: noop,
  onOpenDrill: noop,
  onCloseDrill: noop,
  onPickDrill: noop,
  onSetScope: noop,
  onSetEvery: noop,
  onRemovePlace: noop,
  onAddPlace: noop,
};

const VAULT = {
  id: "offsite",
  kind: "synap" as const,
  display: "b2:vault:pods/p1",
};

function view(over: Partial<PlanView> = {}): PlanView {
  return {
    source: "default",
    base: { sampledAt: "2026-12-08T11:00:00Z", destinations: [VAULT] },
    placesKnown: true,
    added: [],
    results: {},
    plan: {
      version: 1,
      enabled: true,
      database: {
        enabled: true,
        everyMinutes: 60,
        destinations: ["offsite"],
        added: [],
      },
      files: { enabled: true, destinations: ["offsite"], added: [] },
      drill: { everyDays: 7 },
    },
    ...over,
  } as PlanView;
}

function ready(
  v: PlanView,
  over: Partial<Extract<SettingsState, { kind: "ready" }>> = {}
): SettingsState {
  return {
    kind: "ready",
    view: v,
    saving: false,
    saveError: undefined,
    confirm: null,
    drillOpen: false,
    ...over,
  };
}

const render = (state: SettingsState) =>
  renderToStaticMarkup(
    <BackupSettingsView state={state} handlers={handlers} />
  );

/** Buttons, links (not the phone-only Back nav) and switches in the markup. */
function controls(html: string): number {
  const body = html.replace(/<nav aria-label="Breadcrumb"[\s\S]*?<\/nav>/, "");
  const buttons = (body.match(/<button\b/g) ?? []).length;
  const links = (body.match(/<a\b[^>]*>/g) ?? []).length;
  const switches = (body.match(/role="switch"/g) ?? []).length;
  return buttons + links + switches;
}

const ADD_OFFSITE = "Add a copy off this machine";

describe("Backups › Settings (variant B)", () => {
  it("draws no desktop trail: the description is plain, and phone keeps ONE Back link to /backups", () => {
    const html = render(ready(view()));
    // md:hidden nav, one link to /backups. The old trail was a visible link
    // inside the description with data-nav="trail" and a " › " separator.
    expect(html).toMatch(
      /<nav aria-label="Breadcrumb" class="md:hidden"><a [^>]*href="\/backups"/
    );
    expect(html).not.toContain('data-nav="trail"');
    expect(html).not.toContain(" › ");
  });

  it("hosted: 8 controls at rest, no filled button, each place removable by name", () => {
    const html = render(ready(view()));
    expect(controls(html)).toBe(8);
    expect(controls(html)).toBeLessThanOrEqual(15);
    expect(html).not.toContain(ADD_OFFSITE);
    expect(html.match(/aria-label="Remove Synap’s vault"/g)?.length).toBe(2);
    expect(html).toContain("Settings and secrets");
    expect(html).toContain("Always");
    expect(html).toContain("Every week: the database and 20 sample files");
  });

  it("copies stay on this server: 5 controls, the one filled button, no remove on This server", () => {
    const html = render(
      ready(
        view({
          base: { sampledAt: "2026-12-08T11:00:00Z", destinations: [] },
          plan: {
            ...view().plan,
            database: { ...view().plan.database, destinations: [] },
            files: { ...view().plan.files, destinations: [] },
          },
        })
      )
    );
    expect(controls(html)).toBe(5);
    expect(html.split(ADD_OFFSITE).length - 1).toBe(1);
    expect(html.match(/This server/g)?.length).toBe(2);
    expect(html).not.toContain('aria-label="Remove');
    expect(html).not.toContain("+ Add");
  });

  it("one name per destination: the overview and Settings say the same (finding ddf30ca7)", () => {
    for (const kind of ["synap", "repository"] as const) {
      const place = { id: "offsite", kind, display: null };
      const html = render(
        ready(
          view({
            base: { sampledAt: "2026-12-08T11:00:00Z", destinations: [place] },
          })
        )
      );
      const named = backupOverview(
        {
          status: "ok",
          lastBackupAt: "2026-12-08T11:00:00Z",
          sizeBytes: null,
          offsite: true,
        },
        { relative: () => "now", time: () => "12:00", bytes: String },
        place
      ).destination?.title;
      expect(named).toBeTruthy();
      expect(html).toContain(`aria-label="Remove ${named}"`);
    }
  });

  it("the host never said where its off-site copies go: said, no place control, no filled button (finding cfb51850)", () => {
    const v = view();
    const html = render(
      ready(
        view({
          base: null,
          placesKnown: false,
          plan: {
            ...v.plan,
            database: { ...v.plan.database, destinations: null },
            files: { ...v.plan.files, destinations: null },
          },
        })
      )
    );
    expect(html).toContain(
      "The server has not said where its off-site copies go yet."
    );
    expect(html).not.toContain(ADD_OFFSITE);
    expect(html).not.toContain('aria-label="Remove');
    expect(html).not.toContain("This server");
    expect(controls(html)).toBe(4);
  });

  it("a place removed from files is offered back by name", () => {
    const v = view();
    const html = render(
      ready(
        view({
          plan: { ...v.plan, files: { ...v.plan.files, destinations: [] } },
        })
      )
    );
    expect(html).toContain("+ Synap’s vault");
    expect(controls(html)).toBe(7);
  });

  it("an added destination (W2b) is a chip under the name it was given, with its own remove", () => {
    const v = view();
    const html = render(
      ready(
        view({
          added: [
            {
              id: "d-00000001",
              kind: "s3",
              name: "Office R2",
              repository: "s3:https://acc.r2.cloudflarestorage.com/b/pod",
              addedAt: "2026-12-10T10:00:00Z",
            },
          ],
          plan: {
            ...v.plan,
            database: { ...v.plan.database, added: ["d-00000001"] },
          },
        })
      )
    );
    expect(html).toContain('aria-label="Remove Office R2"');
    expect(html).toContain('aria-label="Remove Synap’s vault"');
    // A place shows its name, never its repository URL, not even as a
    // tooltip (finding af6237e1).
    expect(html).not.toContain("b2:vault:pods/p1");
    expect(html).not.toContain("r2.cloudflarestorage.com");
    // Files do not copy there yet: offered back by name.
    expect(html).toContain("+ Office R2");
  });

  it("a failed read: the failure with Try again, never the cards", () => {
    const html = render({ kind: "failed", reasonCode: null });
    expect(html).toContain("Couldn’t read your backup settings.");
    expect(html).toContain(">Try again<");
    expect(html).not.toContain("Database");
  });

  it("saving says so; a failed save says nothing changed, why, and Try again", () => {
    expect(render(ready(view(), { saving: true }))).toContain("Saving…");
    const failed = render(ready(view(), { saveError: "HOST_WRITE_FAILED" }));
    expect(failed).toContain("Couldn’t save: the change was not applied");
    expect(failed).toContain("Your settings are as they were.");
    expect(failed).toContain(
      "The pod could not hand the plan to the backup service."
    );
    expect(controls(failed)).toBe(9);
  });

  it("the confirm states the widest move's consequence, with undo, in two controls", () => {
    const body = renderToStaticMarkup(
      <ConfirmBody move="database_off" reauth={false} />
    );
    expect(body).toContain("nothing is copied: not your database");
    expect(body).toContain("You can turn it back on at any time.");
    expect(body).not.toContain("Sign in again");
    const acts = renderToStaticMarkup(
      <ConfirmActions
        move="files_off"
        reauth={false}
        saving={false}
        handlers={handlers}
      />
    );
    expect(controls(acts)).toBe(2);
    expect(acts).toContain("Keep copying");
    expect(acts).toContain("Stop copying files");
  });

  it("with a stale sign-in, the confirm asks to sign in again", () => {
    const body = renderToStaticMarkup(<ConfirmBody move="files_off" reauth />);
    expect(body).toContain("Sign in again to confirm");
    const acts = renderToStaticMarkup(
      <ConfirmActions
        move="files_off"
        reauth
        saving={false}
        handlers={handlers}
      />
    );
    expect(acts).toContain("Sign in and confirm");
  });
});
