import { rankPatchItems } from "@/algorithms/ranking";
import {
  resolveDiffMeta,
  resolveItemRevisionMap,
  resolvePatchUpdatedAt,
} from "@/algorithms/revisions";
import { BUILD_ID } from "@/lib/buildVersion";
import type {
  Category,
  PatchItem,
  PatchSummary,
  PersonaGroup,
  PersonaImpact,
  RevisionKind,
} from "@/lib/schema";

export interface PatchFeedRevisionBadge {
  kind: RevisionKind;
  dateShort: string | null;
}

export interface PatchFeedDiffEntry {
  categories: string[];
  summary: string;
  kind: RevisionKind;
  dateShort: string | null;
}

export interface PatchFeedPersonaBadge {
  group: PersonaGroup;
  job?: string;
  impact: PersonaImpact["impact"];
  /** Why this change matters for this persona — rendered as the card's one-line "Why it matters" text. */
  reason?: string;
}

export interface PatchFeedBalanceBadge {
  theoretical_damage_delta_pct: number | null;
  structural_tags: string[];
}

export interface PatchFeedBmBadge {
  unit_price: number;
  max_milestone_count: number;
  max_milestone_total: number;
  maple_point_allowed: boolean;
  tradable: boolean;
}

export interface PatchFeedItem {
  id: string;
  categories: Category[];
  title: string;
  subtitle?: string;
  summary: string;
  /** Up to 2 preview bullets rendered on grid cards; full details live in the lazy patch JSON. */
  details?: string[];
  persona_impacts?: PatchFeedPersonaBadge[];
  warnings?: string[];
  balance_analysis?: PatchFeedBalanceBadge;
  bm_cost_breakdown?: PatchFeedBmBadge;
  revision?: PatchFeedRevisionBadge;
}

export interface PatchFeedSummary {
  id: string;
  version: string;
  server: PatchSummary["server"];
  title: string;
  publishedAt: string;
  /** Pre-resolved display updatedAt (incorporating latest revision date). */
  updatedAt: string;
  sourceUrl: string;
  sourceNotices?: PatchSummary["sourceNotices"];
  tldr: PatchSummary["tldr"];
  diff_from_prev?: PatchFeedDiffEntry[];
  /** Items pre-sorted by baseScore descending (preserving input order on ties). */
  items: PatchFeedItem[];
}

export function buildPatchDataUrl(
  patchId: string,
  buildId: string = BUILD_ID,
): string {
  return `/patch-data/${encodeURIComponent(buildId)}/${encodeURIComponent(patchId)}.json`;
}

/**
 * Project a full PatchSummary into the minimal PatchFeedSummary payload needed
 * to render the initial SSR HTML, overview card, category filters, and story
 * grid. Strips detail-only fields (full details beyond 2 preview lines,
 * balance verdicts/job/skill, BM item_name/auction_note, cosmetic_meta,
 * diff detail text, baseScore, and empty optional arrays). Persona reasons
 * are kept (one is surfaced per card as "Why it matters").
 */
export function projectPatchFeedSummary(patch: PatchSummary): PatchFeedSummary {
  const sortedItems = rankPatchItems(patch.items);
  const revisionMap = resolveItemRevisionMap(patch);
  const displayUpdatedAt = resolvePatchUpdatedAt(patch);
  const fallbackYear = patch.publishedAt.slice(0, 4);

  const diffs: PatchFeedDiffEntry[] = patch.diff_from_prev.map((d) => {
    const meta = resolveDiffMeta(d, fallbackYear, patch.publishedAt);
    return {
      categories: d.categories,
      summary: d.summary,
      kind: meta.kind,
      dateShort: meta.dateShort,
    };
  });

  const items: PatchFeedItem[] = sortedItems.map((item) => {
    const rev = revisionMap.get(item.id);
    const projected: PatchFeedItem = {
      id: item.id,
      categories: item.categories,
      title: item.title,
      summary: item.summary,
    };

    // Grid cards suppress subtitle when bm_cost_breakdown is present.
    if (item.subtitle && !item.bm_cost_breakdown) {
      projected.subtitle = item.subtitle;
    }

    if (item.details.length > 0) {
      projected.details = item.details.slice(0, 2);
    }

    if (item.persona_impacts.length > 0) {
      projected.persona_impacts = item.persona_impacts.map((pi) => ({
        group: pi.group,
        impact: pi.impact,
        ...(pi.job ? { job: pi.job } : {}),
        ...(pi.reason
          ? {
              reason:
                pi.reason.length > 120
                  ? `${pi.reason.slice(0, 120)}…`
                  : pi.reason,
            }
          : {}),
      }));
    }

    if (item.warnings.length > 0) {
      projected.warnings = item.warnings;
    }

    if (item.balance_analysis) {
      projected.balance_analysis = {
        theoretical_damage_delta_pct:
          item.balance_analysis.theoretical_damage_delta_pct,
        structural_tags: item.balance_analysis.structural_tags,
      };
    }

    if (item.bm_cost_breakdown) {
      projected.bm_cost_breakdown = {
        unit_price: item.bm_cost_breakdown.unit_price,
        max_milestone_count: item.bm_cost_breakdown.max_milestone_count,
        max_milestone_total: item.bm_cost_breakdown.max_milestone_total,
        maple_point_allowed: item.bm_cost_breakdown.maple_point_allowed,
        tradable: item.bm_cost_breakdown.tradable,
      };
    }

    if (rev) {
      projected.revision = {
        kind: rev.kind,
        dateShort: rev.dateShort,
      };
    }

    return projected;
  });

  const summary: PatchFeedSummary = {
    id: patch.id,
    version: patch.version,
    server: patch.server,
    title: patch.title,
    publishedAt: patch.publishedAt,
    updatedAt: displayUpdatedAt,
    sourceUrl: patch.sourceUrl,
    tldr: patch.tldr,
    items,
  };

  if (patch.sourceNotices?.length) {
    summary.sourceNotices = patch.sourceNotices;
  }

  if (diffs.length > 0) {
    summary.diff_from_prev = diffs;
  }

  return summary;
}

/**
 * Adapt a PatchFeedSummary into a PatchSummary-compatible shape for interim
 * search indexing while the full per-patch JSON is still in flight.
 */
export function summaryToSearchablePatch(
  summary: PatchFeedSummary,
): PatchSummary {
  const items: PatchItem[] = summary.items.map((item) => ({
    id: item.id,
    baseScore: 50,
    categories: item.categories,
    title: item.title,
    ...(item.subtitle ? { subtitle: item.subtitle } : {}),
    summary: item.summary,
    details: item.details ?? [],
    persona_impacts: (item.persona_impacts ?? []).map((pi) => ({
      ...pi,
      reason: "",
    })),
    warnings: item.warnings ?? [],
    ...(item.balance_analysis
      ? {
          balance_analysis: {
            job: "",
            skill: "",
            theoretical_damage_delta_pct:
              item.balance_analysis.theoretical_damage_delta_pct,
            structural_tags: item.balance_analysis.structural_tags,
            verdict: "",
          },
        }
      : {}),
    ...(item.bm_cost_breakdown
      ? {
          bm_cost_breakdown: {
            item_name: "",
            ...item.bm_cost_breakdown,
          },
        }
      : {}),
    ...(item.revision ? { changeType: item.revision.kind } : {}),
    diff_from_prev: null,
  }));

  return {
    id: summary.id,
    version: summary.version,
    server: summary.server,
    title: summary.title,
    publishedAt: summary.publishedAt,
    updatedAt: summary.updatedAt,
    sourceUrl: summary.sourceUrl,
    ...(summary.sourceNotices ? { sourceNotices: summary.sourceNotices } : {}),
    previousVersionId: null,
    tldr: summary.tldr,
    diff_from_prev: [],
    items,
  };
}
