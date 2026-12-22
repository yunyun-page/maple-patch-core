import { z } from "zod";
import { ISO_DATE_RE, SAFE_ID_RE, VERSION_RE } from "./safeId";

const SafeIdSchema = z.string().regex(SAFE_ID_RE, "invalid safe id");
const SafeDateSchema = z.string().regex(ISO_DATE_RE, "invalid YYYY-MM-DD date");

export const ALLOWED_NEXON_NOTICE_HOST = "maplestory.nexon.com";

export function isAllowedNexonNoticeUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === ALLOWED_NEXON_NOTICE_HOST &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.port === ""
  );
}

const NexonNoticeUrlSchema = z
  .string()
  .max(2000)
  .refine(isAllowedNexonNoticeUrl, "https://maplestory.nexon.com URL only");

export const PersonaGroupSchema = z.enum([
  "all",
  "single_world",
  "multi_world_boss",
  "low_spec",
  "mid_spec",
  "high_spec",
  "cosmetic",
  "job_specific",
]);

export const CategorySchema = z.enum([
  "economy",
  "meso",
  "balance",
  "bugfix_impact",
  "qol",
  "reward",
  "cash",
  "bm",
  "event_routine",
  "cosmetic",
  "pcbang",
  "archive",
]);

export const PersonaImpactSchema = z.object({
  group: PersonaGroupSchema,
  job: z.string().max(200).optional(),
  impact: z.enum(["buff", "nerf", "neutral", "mixed"]),
  reason: z.string().max(1000),
});

export const BalanceAnalysisSchema = z.object({
  job: z.string().max(200),
  skill: z.string().max(200),
  theoretical_damage_delta_pct: z.number().nullable(),
  structural_tags: z.array(z.string().max(100)).max(50),
  verdict: z.string().max(2000),
});

export const BmCostBreakdownSchema = z.object({
  item_name: z.string().max(200),
  unit_price: z.number().nonnegative(),
  max_milestone_count: z.number().int().positive(),
  max_milestone_total: z.number().nonnegative(),
  maple_point_allowed: z.boolean(),
  tradable: z.boolean(),
  auction_note: z.string().max(1000).optional(),
});

export const CosmeticMetaSchema = z.object({
  image_urls: z.array(z.string().max(2000)).max(50),
  dyeable: z.boolean(),
  tradable: z.boolean(),
  shared_scope: z.string().max(200).optional(),
});

export const RevisionKindSchema = z.enum(["added", "modified"]);

export const DiffEntrySchema = z.object({
  categories: z.array(z.string()).min(1).max(20),
  summary: z.string().max(1000),
  detail: z.string().max(1000),
  severity: z.enum(["critical", "major", "minor"]),
  changeType: RevisionKindSchema.optional(),
  updatedAt: SafeDateSchema.optional(),
});

export const PatchItemSchema = z.object({
  id: SafeIdSchema,
  baseScore: z.number().min(0).max(100).default(50),
  categories: z.array(CategorySchema).min(1),
  title: z.string().max(200),
  subtitle: z.string().max(200).optional(),
  summary: z
    .string()
    .max(2000)
    .describe(
      "1~2문장(120자 이내) 개괄 요약, 개별 항목 나열 금지 (쉼표·슬래시로 3개 이상 나열 금지, 사소한 내역은 '외 자잘한 오류 다수 수정' 등으로 압축)",
    ),
  details: z.array(z.string().max(1000)).max(50),
  persona_impacts: z.array(PersonaImpactSchema).max(50),
  warnings: z.array(z.string().max(200)).max(20),
  balance_analysis: BalanceAnalysisSchema.optional(),
  bm_cost_breakdown: BmCostBreakdownSchema.optional(),
  cosmetic_meta: CosmeticMetaSchema.optional(),
  changeType: RevisionKindSchema.optional(),
  diff_from_prev: z.string().nullable(),
});

export const PatchSummarySchema = z.object({
  id: SafeIdSchema,
  version: z.string().regex(VERSION_RE, "invalid version"),
  server: z.enum(["live", "test"]),
  title: z.string().max(500),
  publishedAt: SafeDateSchema,
  updatedAt: SafeDateSchema,
  periodEnd: SafeDateSchema.optional(),
  sourceUrl: NexonNoticeUrlSchema,
  sourceNotices: z
    .array(
      z.object({
        title: z.string().max(500),
        url: NexonNoticeUrlSchema,
      }),
    )
    .max(20)
    .optional(),
  previousVersionId: SafeIdSchema.nullable(),
  tldr: z.tuple([
    z.string().max(1000),
    z.string().max(1000),
    z.string().max(1000),
  ]),
  diff_from_prev: z.array(DiffEntrySchema).max(50),
  items: z.array(PatchItemSchema).min(1),
});

export const PatchIndexEntrySchema = z.object({
  id: SafeIdSchema,
  version: z.string().regex(VERSION_RE, "invalid version"),
  server: z.enum(["live", "test"]),
  title: z.string(),
  publishedAt: SafeDateSchema,
  updatedAt: SafeDateSchema,
  periodEnd: SafeDateSchema.optional(),
  totalItems: z.number().int().nonnegative(),
});

export const PatchIndexSchema = z.array(PatchIndexEntrySchema);

export type PersonaGroup = z.infer<typeof PersonaGroupSchema>;
export type Category = z.infer<typeof CategorySchema>;
export type RevisionKind = z.infer<typeof RevisionKindSchema>;
export type PersonaImpact = z.infer<typeof PersonaImpactSchema>;
export type BalanceAnalysis = z.infer<typeof BalanceAnalysisSchema>;
export type BmCostBreakdown = z.infer<typeof BmCostBreakdownSchema>;
export type CosmeticMeta = z.infer<typeof CosmeticMetaSchema>;
export type DiffEntry = z.infer<typeof DiffEntrySchema>;
export type PatchItem = z.infer<typeof PatchItemSchema>;
export type PatchSummary = z.infer<typeof PatchSummarySchema>;
export type PatchIndexEntry = z.infer<typeof PatchIndexEntrySchema>;
