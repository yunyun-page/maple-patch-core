/**
 * Canonical MapleStory job registry, aliases, and normalization helpers.
 * Single source of truth shared between patch validation and client-side search.
 */

/**
 * Job synonym entries shared with SEARCH_SYNONYMS in src/algorithms/search.ts.
 * Keys are normalized aliases or canonical names; the first element of each
 * value array is always the canonical MapleStory job name.
 */
export const JOB_SEARCH_SYNONYMS: Record<string, readonly string[]> = {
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
};

/** Deduplicated list of canonical MapleStory job names. */
export const CANONICAL_JOBS: readonly string[] = Array.from(
  new Set(Object.values(JOB_SEARCH_SYNONYMS).map((targets) => targets[0])),
);

/** Generic multi-job / all-class labels that should not be used as a job_specific target. */
export const GENERIC_MULTI_JOB_LABELS: readonly string[] = [
  "다수 직업",
  "공통",
  "전 직업",
  "전 직업 공통",
  "전직업",
  "전체 직업",
  "전체",
  "기타 직업",
  "모든 직업",
  "다수",
];

function normalizeJobKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s·•・,\./\-()\[\]{}'"'‘’“”:;]/g, "");
}

const GENERIC_LABEL_KEY_SET = new Set(
  GENERIC_MULTI_JOB_LABELS.map(normalizeJobKey),
);

const JOB_LOOKUP = new Map<string, string>();
for (const canonical of CANONICAL_JOBS) {
  JOB_LOOKUP.set(normalizeJobKey(canonical), canonical);
}
for (const [alias, targets] of Object.entries(JOB_SEARCH_SYNONYMS)) {
  const canonical = targets[0];
  JOB_LOOKUP.set(normalizeJobKey(alias), canonical);
  for (const target of targets) {
    JOB_LOOKUP.set(normalizeJobKey(target), canonical);
  }
}

/** Returns true when raw is a generic multi-job label such as "다수 직업" or "공통". */
export function isGenericMultiJobLabel(raw: string): boolean {
  const key = normalizeJobKey(raw);
  return key.length > 0 && GENERIC_LABEL_KEY_SET.has(key);
}

/**
 * Split a raw job string on delimiters (/, comma, middle dots, semicolons, &, newlines)
 * while preserving parentheses so canonical names like "아크메이지(불,독)" and
 * "아크메이지(썬,콜)" are never torn apart on their internal comma.
 */
function splitJobSegments(raw: string): string[] {
  const segments: string[] = [];
  let current = "";
  let parenDepth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "(" || ch === "[") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" || ch === "]") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }
    if (
      parenDepth === 0 &&
      (ch === "/" ||
        ch === "," ||
        ch === "·" ||
        ch === "•" ||
        ch === "・" ||
        ch === ";" ||
        ch === "&" ||
        ch === "\n")
    ) {
      const trimmed = current.trim();
      if (trimmed) segments.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }

  const trailing = current.trim();
  if (trailing) segments.push(trailing);

  return segments;
}

/**
 * Pure helper that splits delimited job strings and maps aliases to unique
 * canonical MapleStory job names in order of appearance.
 * Returns an empty array for empty strings, generic multi-job labels, or
 * completely unresolvable values.
 */
export function resolveCanonicalJobs(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed || isGenericMultiJobLabel(trimmed)) {
    return [];
  }

  const directHit = JOB_LOOKUP.get(normalizeJobKey(trimmed));
  if (directHit) {
    return [directHit];
  }

  const segments = splitJobSegments(trimmed);
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    const cleaned = segment
      .replace(/\s*(?:등|외)$/, "")
      .trim();
    if (!cleaned || isGenericMultiJobLabel(cleaned)) {
      continue;
    }
    const canonical = JOB_LOOKUP.get(normalizeJobKey(cleaned));
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      resolved.push(canonical);
    }
  }

  return resolved;
}

const HANGUL_SYLLABLE_RE = /[\uac00-\ud7a3]/;
const KOREAN_PARTICLE_PREFIX_RE =
  /^(?:에서|으로|부터|까지|한테|에게|이랑|은|는|이|가|을|를|의|와|과|도|만|에|로|랑|께)(?![\uac00-\ud7a3])/;

interface TextPattern {
  needle: string;
  canonical: string;
}

/**
 * Patterns used to extract canonical job names from free-form Korean patch text
 * (details, balance_analysis.job). Ordered longest-first so longer names like
 * "아크메이지(불,독)" or "카이저" always take precedence over "아크" or "카이".
 */
const CANONICAL_TEXT_PATTERNS: readonly TextPattern[] = (() => {
  const entries: TextPattern[] = [];
  const seenNeedle = new Set<string>();

  const add = (needle: string, canonical: string) => {
    if (!seenNeedle.has(needle)) {
      seenNeedle.add(needle);
      entries.push({ needle, canonical });
    }
  };

  for (const canonical of CANONICAL_JOBS) {
    add(canonical, canonical);
    if (canonical.includes("(")) {
      // Match spacing/punctuation variants that appear in patch notes, e.g.
      // "아크메이지썬콜", "아크메이지(불, 독)", "아크메이지 (썬,콜)".
      add(canonical.replace(/[(),]/g, ""), canonical);
      add(canonical.replace(",", ", "), canonical);
      add(canonical.replace("(", " ("), canonical);
      add(canonical.replace("(", " (").replace(",", ", "), canonical);
    }
  }

  return entries.sort((a, b) => b.needle.length - a.needle.length);
})();

/**
 * Extracts unique canonical MapleStory job names mentioned in free-form Korean
 * text (such as item `details` or `balance_analysis.job`), preserving their
 * first appearance order in the text while avoiding substring false positives
 * (e.g. "아카이브" -> "카이", "아크메이지" -> "아크", "렌더링" -> "렌").
 */
export function extractCanonicalJobsFromText(text: string): string[] {
  if (!text.trim()) return [];

  const occupied = new Uint8Array(text.length);
  const hits: Array<{ pos: number; canonical: string }> = [];

  for (const { needle, canonical } of CANONICAL_TEXT_PATTERNS) {
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const idx = text.indexOf(needle, searchFrom);
      if (idx === -1) break;
      searchFrom = idx + needle.length;

      let overlaps = false;
      for (let i = idx; i < idx + needle.length; i++) {
        if (occupied[i]) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;

      const prevChar = idx > 0 ? text[idx - 1] : "";
      if (prevChar && HANGUL_SYLLABLE_RE.test(prevChar)) {
        continue;
      }

      const after = text.slice(idx + needle.length);
      const nextChar = after[0] ?? "";
      if (
        nextChar &&
        HANGUL_SYLLABLE_RE.test(nextChar) &&
        !KOREAN_PARTICLE_PREFIX_RE.test(after)
      ) {
        continue;
      }

      for (let i = idx; i < idx + needle.length; i++) {
        occupied[i] = 1;
      }
      hits.push({ pos: idx, canonical });
    }
  }

  hits.sort((a, b) => a.pos - b.pos);

  const result: string[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    if (!seen.has(hit.canonical)) {
      seen.add(hit.canonical);
      result.push(hit.canonical);
    }
  }
  return result;
}
