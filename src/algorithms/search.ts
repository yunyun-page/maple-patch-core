import {
  CATEGORY_LABEL,
  IMPACT_LABEL,
  PERSONA_GROUP_LABEL,
  formatKrw,
  formatStructuralTag,
  personaWhoLabel,
  revisionKindLabel,
} from "../lib/labels";
import type { ResolvedItemRevision } from "./revisions";
import type { PatchSummary } from "../lib/schema";

/**
 * Client-side patch search: whitespace-insensitive multi-token AND matching
 * over weighted fields, bounded Hangul choseong (initial jamo) matching, and a
 * curated MapleStory job/domain synonym map. All pure functions — the index is
 * precomputed once per patch and matching is a substring scan.
 */

const CHOSEONG = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const CHOSEONG_SET = new Set(Array.from(CHOSEONG));

/** Lowercase and strip whitespace / common separators so spacing variants match. */
export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s·,\./\-()\[\]{}'"'‘’“”~:;!?]/g, "");
}

/**
 * Decompose Hangul syllables to their initial jamo (choseong), keeping
 * standalone jamo and alphanumerics. E.g. "보우마스터" -> "ㅂㅇㅁㅅㅌ".
 */
export function decomposeChoseong(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      out += CHOSEONG[Math.floor((code - 0xac00) / 588)];
    } else if (code >= 0x3131 && code <= 0x314e && CHOSEONG_SET.has(text[i])) {
      out += text[i];
    } else if ((code >= 48 && code <= 57) || (code >= 97 && code <= 122)) {
      out += text[i];
    } else if (code >= 65 && code <= 90) {
      out += String.fromCharCode(code + 32);
    }
  }
  return out;
}

function hasChoseong(token: string): boolean {
  for (let i = 0; i < token.length; i++) {
    if (CHOSEONG_SET.has(token[i])) return true;
  }
  return false;
}

function isPureChoseong(token: string): boolean {
  if (token.length === 0) return false;
  for (let i = 0; i < token.length; i++) {
    if (!CHOSEONG_SET.has(token[i])) return false;
  }
  return true;
}

/**
 * Bounded ordered subsequence check inside a single word's choseong string.
 * Prevents short 2-jamo queries like "ㅂㅁ" from matching across unrelated
 * words separated by a wide gap, while still matching "ㅂㅁ" inside "ㅂㅇㅁㅅㅌ".
 */
function isBoundedSubsequence(
  needle: string,
  haystack: string,
  maxExtraGap = 2,
): boolean {
  if (!needle || needle.length > haystack.length) return false;
  const maxSpan = needle.length - 1 + maxExtraGap;

  for (let start = 0; start < haystack.length; start++) {
    if (haystack[start] !== needle[0]) continue;
    let ni = 1;
    let lastPos = start;
    for (
      let hi = start + 1;
      hi < haystack.length && hi - start <= maxSpan && ni < needle.length;
      hi++
    ) {
      if (haystack[hi] === needle[ni]) {
        ni += 1;
        lastPos = hi;
      }
    }
    if (ni >= needle.length && lastPos - start <= maxSpan) {
      return true;
    }
  }
  return false;
}

/** Split the query on whitespace and normalize each token. */
export function tokenizeSearchQuery(query: string): string[] {
  return query
    .split(/\s+/)
    .map(normalizeSearchText)
    .filter(Boolean);
}

/**
 * MapleStory job / boss / currency / system synonym map (normalized key ->
 * canonical terms as they appear in official patch text).
 */
export const SEARCH_SYNONYMS: Record<string, readonly string[]> = {
  // 직업 약어
  보마: ["보우마스터"],
  윈브: ["윈드브레이커"],
  나로: ["나이트로드"],
  섀도: ["섀도어"],
  듀블: ["듀얼블레이드"],
  불독: ["아크메이지(불,독)", "불독"],
  썬콜: ["아크메이지(썬,콜)", "썬콜"],
  숍: ["비숍"],
  비숍: ["비숍"],
  히로: ["히어로"],
  히어로: ["히어로"],
  닼나: ["다크나이트"],
  팔라: ["팔라딘"],
  패파: ["패스파인더"],
  소마: ["소울마스터"],
  플위: ["플레임위자드"],
  나워: ["나이트워커"],
  메르: ["메르세데스"],
  루미: ["루미너스"],
  팬텀: ["팬텀"],
  데벤: ["데몬어벤져"],
  데슬: ["데몬슬레이어"],
  배메: ["배틀메이지"],
  와헌: ["와일드헌터"],
  엔버: ["엔젤릭버스터"],
  카인: ["카인"],
  칼리: ["칼리"],
  일리움: ["일리움"],
  카데나: ["카데나"],
  호영: ["호영"],
  라라: ["라라"],
  아델: ["아델"],
  아크: ["아크"],
  제로: ["제로"],
  블래: ["블래스터"],
  메카: ["메카닉"],
  제논: ["제논"],
  은월: ["은월"],
  신궁: ["신궁"],
  미하: ["미하일"],
  키네: ["키네시스"],
  아란: ["아란"],
  에반: ["에반"],
  스트: ["스트라이커"],
  스커: ["스트라이커"],
  캐논: ["캐논슈터"],
  캐슈: ["캐논슈터"],
  캡틴: ["캡틴"],
  카이저: ["카이저"],
  바이퍼: ["바이퍼"],
  카이: ["카이"],
  렌: ["렌"],

  // 재화·경제·BM
  결정석: ["강렬한힘의결정", "결정석"],
  강렬한힘의결정: ["강렬한힘의결정", "결정석"],
  메포: ["메이플포인트", "메포"],
  조각: ["솔에르다조각", "조각"],
  에르다: ["솔에르다", "에르다"],
  경쿠: ["경험치쿠폰"],
  성비: ["성장의비약"],
  익성비: ["익스트림성장의비약"],
  상급exp: ["상급exp교환권", "상급exp"],
  경매장: ["메이플옥션", "옥션", "경매장"],
  메이플옥션: ["메이플옥션", "옥션", "경매장"],
  블큐: ["큐브", "잠재능력재설정"],
  에큐: ["큐브", "에디셔널큐브", "잠재능력재설정"],
  화큐: ["큐브", "잠재능력재설정"],
  플카가: ["플래티넘카르마의가위"],
  직변: ["직업변경권", "직업변경"],
  자전: ["직업변경권", "자유전직"],
  체스: ["체인지스크롤"],
  제네패스: ["제네시스패스"],
  제패: ["제네시스패스"],

  // 보스·콘텐츠·시스템 (SELECTION 1.2.209 포함)
  검마: ["검은마법사"],
  세렌: ["선택받은세렌", "세렌"],
  칼로스: ["감시자칼로스", "칼로스"],
  카링: ["카링"],
  림보: ["림보"],
  익림: ["익스트림림보", "림보"],
  발드: ["발드릭스"],
  익발: ["익스트림발드릭스", "발드릭스"],
  벨로나: ["벨로나"],
  힐데: ["힐데"],
  하보크: ["하보크"],
  대적자: ["최초의대적자", "대적자"],
  에픽: ["에픽던전"],
  에던: ["에픽던전"],
  챌섭: ["챌린저스월드"],
  아즈모스: ["아즈모스협곡"],
  하버: ["하이퍼버닝"],
  블아: ["블루아카이브"],
  티니핑: ["티니핑"],
  피방: ["pc방"],
  보돌: ["멀티월드보돌", "주간보스"],
  울폴: ["울티마폴리스"],
  프어심: ["프라임어센틱심볼"],
  어셈블: ["어셈블"],
  디바: ["dva", "디바"],
  dva: ["dva", "디바"],
  몬파핸즈: ["몬스터파크핸즈"],
  아스트라: ["아스트라보조무기", "아스트라"],

  // 영향(버프/너프)·유저 세그먼트(스펙/플레이 스타일)
  너프: ["하향"],
  버프: ["상향"],
  복합영향: ["복합"],
  유지: ["변동없음"],
  중스펙: ["중간스펙"],
  뉴비: ["저스펙", "메린이"],
  복귀: ["저스펙", "메린이"],
  초보: ["저스펙", "메린이"],
  보스돌이: ["멀티월드보돌", "주간보스"],
  주보돌이: ["멀티월드보돌", "주간보스"],
  엔드스펙: ["고스펙"],
};

/** Legacy single-target alias map preserved for backward compatibility. */
export const JOB_ALIASES: Record<string, string> = Object.assign(
  Object.create(null) as Record<string, string>,
  Object.fromEntries(
    Object.entries(SEARCH_SYNONYMS).map(([k, v]) => [k, v[0]]),
  ),
);

/** Curated pure-choseong abbreviations mapped to canonical terms. */
export const CHOSEONG_ALIASES: Record<string, readonly string[]> = {
  ㅂㅁ: ["보우마스터"],
  ㄴㄹ: ["나이트로드"],
  ㅇㅂ: ["윈드브레이커", "엔젤릭버스터"],
  ㄷㄴ: ["다크나이트"],
  ㅍㅍ: ["패스파인더"],
  ㅁㅅ: ["메소"],
  ㄱㅈㅅ: ["강렬한힘의결정", "결정석"],
  ㅂㅅ: ["보스", "비숍"],
  ㅁㅍ: ["메이플포인트", "메포"],
  ㅈㅂ: ["직업변경권", "직업변경"],
  ㅊㅅ: ["챌린저스월드", "체인지스크롤"],
  ㄴㅍ: ["하향"],
  ㅂㅍ: ["상향"],
  ㄴㅂ: ["저스펙", "메린이"],
  ㅁㄹㅇ: ["메린이", "저스펙"],
};

const NORMALIZED_SYNONYMS = new Map<string, readonly string[]>(
  Object.entries(SEARCH_SYNONYMS).map(
    ([k, list]): [string, readonly string[]] => [
      normalizeSearchText(k),
      list.map(normalizeSearchText).filter(Boolean),
    ],
  ),
);

const NORMALIZED_CHOSEONG_ALIASES = new Map<string, readonly string[]>(
  Object.entries(CHOSEONG_ALIASES).map(
    ([k, list]): [string, readonly string[]] => [
      k,
      list.map(normalizeSearchText).filter(Boolean),
    ],
  ),
);

/**
 * Expand a normalized search token into itself plus any domain synonyms.
 * Shared with revisions.ts for consistent diff-to-item matching.
 */
export function expandSearchSynonyms(rawToken: string): string[] {
  const norm = normalizeSearchText(rawToken);
  if (!norm) return [];
  const expanded = NORMALIZED_SYNONYMS.get(norm);
  if (!expanded) return [norm];
  const out = new Set<string>([norm, ...expanded]);
  return [...out];
}

export interface SearchField {
  weight: number;
  /** Normalized text (lowercase, separators stripped). */
  text: string;
  /** Choseong decomposition of the same text. */
  choseong: string;
  /** True for short, high-precision fields (title, job, skill). */
  highPrecision: boolean;
  /** Per-word choseong strings (populated only for highPrecision fields). */
  wordChoseongs: string[];
}

export interface SearchIndexEntry {
  /** Normalized title / summary, used for multi-token phrase bonuses. */
  title: string;
  summary: string;
  fields: SearchField[];
}

export type SearchIndex = Map<string, SearchIndexEntry>;

function addField(
  fields: SearchField[],
  weight: number,
  highPrecision: boolean,
  ...texts: Array<string | undefined | null>
): string {
  const joined = texts.filter(Boolean).join(" ");
  const text = normalizeSearchText(joined);
  if (!text) return "";
  const wordChoseongs = highPrecision
    ? joined
        .split(/[\s·,\./\-()\[\]{}'"'‘’“”~:;!?]+/)
        .map(decomposeChoseong)
        .filter((w) => w.length >= 2)
    : [];
  fields.push({
    weight,
    text,
    choseong: decomposeChoseong(joined),
    highPrecision,
    wordChoseongs,
  });
  return text;
}

/**
 * Precompute the weighted, normalized search index for every patch item.
 * Fields MUST be appended in non-increasing weight order so `searchItems`
 * can safely short-circuit once `best >= field.weight`.
 */
export function buildSearchIndex(
  patch: PatchSummary,
  revisionMap: Map<string, ResolvedItemRevision>,
): SearchIndex {
  const index: SearchIndex = new Map();

  for (const item of patch.items) {
    const fields: SearchField[] = [];

    const normalizedTitle = addField(fields, 100, true, item.title);
    if (item.balance_analysis) {
      addField(
        fields,
        60,
        true,
        item.balance_analysis.job,
        item.balance_analysis.skill,
      );
    }
    if (item.subtitle) addField(fields, 50, false, item.subtitle);
    const normalizedSummary = addField(fields, 35, false, item.summary);
    addField(fields, 30, false, ...item.warnings);
    addField(fields, 25, false, ...item.details);

    for (const pi of item.persona_impacts) {
      addField(
        fields,
        20,
        false,
        personaWhoLabel(pi),
        PERSONA_GROUP_LABEL[pi.group],
        IMPACT_LABEL[pi.impact].label,
        pi.reason,
      );
    }

    addField(
      fields,
      10,
      false,
      ...item.categories.flatMap((cat) => [cat, CATEGORY_LABEL[cat]]),
    );

    if (item.balance_analysis) {
      const pct = item.balance_analysis.theoretical_damage_delta_pct;
      addField(
        fields,
        10,
        false,
        item.balance_analysis.verdict,
        ...item.balance_analysis.structural_tags.map(formatStructuralTag),
        pct !== null ? `${pct > 0 ? "+" : ""}${pct}%` : "",
      );
    }

    if (item.bm_cost_breakdown) {
      const bm = item.bm_cost_breakdown;
      addField(
        fields,
        10,
        false,
        bm.item_name,
        bm.auction_note,
        formatKrw(bm.max_milestone_total),
        formatKrw(bm.unit_price),
        String(bm.max_milestone_total),
        String(bm.unit_price),
        bm.maple_point_allowed ? "메포 가능" : "메포 불가",
        bm.tradable ? "거래 가능" : "교환 불가",
      );
    }

    if (item.cosmetic_meta) {
      const cm = item.cosmetic_meta;
      addField(
        fields,
        10,
        false,
        cm.shared_scope,
        cm.dyeable ? "염색 가능" : "염색 불가",
        cm.tradable ? "거래 가능" : "교환 불가",
      );
    }

    const revision = revisionMap.get(item.id);
    addField(
      fields,
      10,
      false,
      item.diff_from_prev,
      revision?.text,
      revision ? revisionKindLabel(revision.kind) : "",
      revision?.dateShort,
    );

    index.set(item.id, {
      title: normalizedTitle,
      summary: normalizedSummary,
      fields,
    });
  }

  return index;
}

interface CompiledQueryToken {
  raw: string;
  synonyms: readonly string[] | undefined;
  isPureChoseong: boolean;
  aliasTargets: readonly string[] | undefined;
  mixedChoseong: string | null;
}

function compileQueryToken(token: string): CompiledQueryToken {
  const pureChoseong = isPureChoseong(token);
  let mixedChoseong: string | null = null;
  if (!pureChoseong && hasChoseong(token)) {
    const decomposed = decomposeChoseong(token);
    if (decomposed.length >= 2) {
      mixedChoseong = decomposed;
    }
  }
  return {
    raw: token,
    synonyms: NORMALIZED_SYNONYMS.get(token),
    isPureChoseong: pureChoseong,
    aliasTargets:
      pureChoseong && token.length >= 2
        ? NORMALIZED_CHOSEONG_ALIASES.get(token)
        : undefined,
    mixedChoseong,
  };
}

function matchFieldWeight(token: CompiledQueryToken, field: SearchField): number {
  if (field.text.includes(token.raw)) return field.weight;

  if (token.synonyms) {
    for (let i = 0; i < token.synonyms.length; i++) {
      if (field.text.includes(token.synonyms[i])) {
        return field.weight * 0.9;
      }
    }
  }

  if (token.isPureChoseong) {
    if (token.raw.length < 2) return 0;

    // 1. Curated pure-choseong alias match (e.g. "ㅂㅁ" -> "보우마스터")
    if (token.aliasTargets) {
      for (let i = 0; i < token.aliasTargets.length; i++) {
        if (field.text.includes(token.aliasTargets[i])) {
          return field.weight * 0.85;
        }
      }
    }

    // 2. Contiguous choseong substring match on any field
    if (field.choseong.includes(token.raw)) {
      return field.weight * 0.5;
    }

    // 3. Bounded subsequence only inside single words of high-precision fields
    if (field.highPrecision) {
      for (let i = 0; i < field.wordChoseongs.length; i++) {
        if (isBoundedSubsequence(token.raw, field.wordChoseongs[i], 2)) {
          return field.weight * 0.5;
        }
      }
    }

    return 0;
  }

  if (
    token.mixedChoseong !== null &&
    field.choseong.includes(token.mixedChoseong)
  ) {
    return field.weight * 0.5;
  }

  return 0;
}

/**
 * Filter items by multi-token AND matching and rank by weighted score
 * (title matches first), falling back to the incoming order on ties.
 * An empty query returns the items in their original order.
 */
export function searchItems<T extends { id: string }>(
  items: readonly T[],
  query: string,
  index: SearchIndex,
): T[] {
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [...items];

  const compiledTokens = tokens.map(compileQueryToken);
  const phrase = tokens.length >= 2 ? normalizeSearchText(query) : "";
  const scored: Array<{ item: T; score: number; order: number }> = [];

  items.forEach((item, order) => {
    const entry = index.get(item.id);
    if (!entry) return;

    let total = 0;
    for (const token of compiledTokens) {
      let best = 0;
      for (const field of entry.fields) {
        if (best >= field.weight) break;
        const w = matchFieldWeight(token, field);
        if (w > best) best = w;
      }
      if (best === 0) return; // AND semantics: every token must hit somewhere
      total += best;
    }

    if (phrase) {
      if (entry.title.includes(phrase)) total += 40;
      if (entry.summary.includes(phrase)) total += 15;
    }

    scored.push({ item, score: total, order });
  });

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((s) => s.item);
}
