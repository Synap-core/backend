"use client";

/**
 * Kind icon + label — both resolved through `@synap-core/types/vocabulary`,
 * the ONE door for domain vocabulary. The icon NAME comes from the registry
 * (`resolveObjectIcon`); this module only maps that name to the statically
 * imported lucide component, so the bundle stays static and an unknown kind
 * falls back to `Box` (the registry's own FALLBACK_ICON) instead of crashing.
 *
 * Note the labels are NOT written here: `cell` renders as "Card" because the
 * registry says so (NORTH-STAR §5 — "cell" is the engine's word, never the
 * user's). A local label map would fork that the moment it existed.
 *
 * Shared by every object surface (console pages, `/open` receivers, the
 * marketplace). `BY_NAME` carries every icon the registry names for a kind
 * (`OBJECT_KINDS`, pinned by `kind-icon.test.ts`), plus the marks of two
 * Know-how objects the registry does not hold yet (a rule: `ListChecks`, a
 * personality: `VenetianMask`), passed as a profile icon by their pages. A kind whose icon was
 * missing here drew the cube, so every Review row looked the same. A
 * profile's own icon this bundle does not carry still draws the fallback.
 */

import {
  Activity,
  BadgeCheck,
  Bell,
  BookOpen,
  Bookmark,
  Bot,
  Box,
  Boxes,
  BrainCircuit,
  Building2,
  Calendar,
  CalendarDays,
  Camera,
  CheckSquare,
  ClipboardList,
  Code,
  Columns,
  Database,
  FileText,
  FolderKanban,
  GanttChart,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  GraduationCap,
  Grid3x3,
  Handshake,
  Image as ImageIcon,
  Images,
  Keyboard,
  Laptop,
  LayoutDashboard,
  LayoutGrid,
  Lightbulb,
  List,
  ListChecks,
  Map as MapIcon,
  MapPin,
  MessageSquare,
  Monitor,
  MonitorSmartphone,
  Network,
  Newspaper,
  PenTool,
  Play,
  Puzzle,
  Route,
  Rss,
  Scale,
  Server,
  Sheet,
  ShieldCheck,
  SquareCode,
  SquareDashedBottomCode,
  Table2,
  Terminal,
  TerminalSquare,
  TrendingUp,
  User,
  UserCheck,
  VenetianMask,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  resolveObjectIcon,
  resolveObjectIdentity,
  resolveObjectNoun,
  type ProfileIdentityInput,
} from "@synap-core/types/vocabulary";

const BY_NAME: Record<string, LucideIcon> = {
  Activity,
  BadgeCheck,
  Bell,
  BookOpen,
  Bookmark,
  Bot,
  Box,
  Boxes,
  BrainCircuit,
  Building2,
  Calendar,
  CalendarDays,
  Camera,
  CheckSquare,
  ClipboardList,
  Code,
  Columns,
  Database,
  FileText,
  FolderKanban,
  GanttChart,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  GraduationCap,
  Grid3x3,
  Handshake,
  Image: ImageIcon,
  Images,
  Keyboard,
  Laptop,
  LayoutDashboard,
  LayoutGrid,
  Lightbulb,
  List,
  ListChecks,
  Map: MapIcon,
  MapPin,
  MessageSquare,
  Monitor,
  MonitorSmartphone,
  Network,
  Newspaper,
  PenTool,
  Play,
  Puzzle,
  Route,
  Rss,
  Scale,
  Server,
  Sheet,
  ShieldCheck,
  SquareCode,
  SquareDashedBottomCode,
  Table2,
  Terminal,
  TerminalSquare,
  TrendingUp,
  User,
  UserCheck,
  VenetianMask,
  Workflow,
  Wrench,
  Zap,
};

/**
 * The icon for a kind. `profile` lets an entity draw its own profile's icon
 * (`profiles.uiHints.icon`) when that icon is one this bundle carries.
 */
export function kindIcon(
  kind: string,
  profile?: ProfileIdentityInput | null
): LucideIcon {
  return BY_NAME[resolveObjectIcon(kind, profile)] ?? Box;
}

/**
 * A stored `glyph:<lucide-name>` mark (a project's or a space's icon, parsed by
 * `parseProjectIcon`) as a component, when this bundle carries it: the kebab
 * name maps to the same static set the kinds draw from. `null` = not carried,
 * and the caller draws the initials (the ProjectMark rule), never a cube.
 */
export function glyphIcon(name: string): LucideIcon | null {
  const pascal = name
    .split("-")
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ""))
    .join("");
  return BY_NAME[pascal] ?? null;
}

/** An object's type mark: its icon, its colour token and its type word. */
export interface ObjectMark {
  Icon: LucideIcon;
  /** A `--synap-identity-*` token in `var()` (or a profile's own colour). */
  color: string;
  label: string;
}

/**
 * An object's type mark, from the ONE door (`resolveObjectIdentity`): the
 * icon and the colour of its kind, and for a view those of its lens
 * (`subtype`: kanban, calendar, …; founder, 7 Dec 2026: each type its own
 * colour AND icon). The label is always drawn beside it: colour is never
 * the only cue.
 */
export function objectMark(
  kind: string,
  {
    profile,
    subtype,
  }: { profile?: ProfileIdentityInput | null; subtype?: string | null } = {}
): ObjectMark {
  const identity = resolveObjectIdentity(kind, profile, subtype);
  return {
    Icon: BY_NAME[identity.icon] ?? Box,
    color: identity.color,
    label: identity.label,
  };
}

export function kindLabel(kind: string): string {
  return resolveObjectNoun(kind);
}
