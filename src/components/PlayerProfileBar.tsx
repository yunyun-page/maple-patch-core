import { ChevronDown, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";
import { PERSONA_GROUP_LABEL } from "@/lib/labels";
import {
  KNOWN_JOB_NAMES,
  PLAY_STYLE_TAGS,
  PROGRESSION_TIERS,
  hasActiveProfile,
  type PlayStyleTag,
  type PlayerProfile,
  type ProgressionTier,
} from "@/lib/playerProfile";

interface PlayerProfileBarProps {
  profile: PlayerProfile;
  enabled: boolean;
  compact?: boolean;
  onChangeProfile: (next: PlayerProfile) => void;
  onToggleEnabled: () => void;
  onReset: () => void;
}

function buildProfileSummaryParts(profile: PlayerProfile): string[] {
  const parts: string[] = [];
  if (profile.tier) parts.push(PERSONA_GROUP_LABEL[profile.tier]);
  for (const style of profile.playStyles) {
    parts.push(PERSONA_GROUP_LABEL[style]);
  }
  if (profile.mainJob.trim()) {
    parts.push(profile.mainJob.trim());
  }
  return parts;
}

export function PlayerProfileBar({
  profile,
  enabled,
  compact = false,
  onChangeProfile,
  onToggleEnabled,
  onReset,
}: PlayerProfileBarProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const jobInputId = useId();
  const jobDatalistId = useId();

  const active = hasActiveProfile(profile);
  const summaryParts = buildProfileSummaryParts(profile);

  const handleSelectTier = (tier: ProgressionTier) => {
    onChangeProfile({
      ...profile,
      tier: profile.tier === tier ? null : tier,
    });
  };

  const handleTogglePlayStyle = (tag: PlayStyleTag) => {
    const exists = profile.playStyles.includes(tag);
    const nextStyles = exists
      ? profile.playStyles.filter((t) => t !== tag)
      : [...profile.playStyles, tag];
    onChangeProfile({
      ...profile,
      playStyles: nextStyles,
    });
  };

  const handleMainJobChange = (value: string) => {
    onChangeProfile({
      ...profile,
      mainJob: value,
    });
  };

  const handleJobKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (profile.mainJob) {
      handleMainJobChange("");
    } else {
      setOpen(false);
    }
  };

  const handleReset = () => {
    onReset();
    setOpen(false);
  };

  return (
    <div
      className={compact ? "mt-2 space-y-2" : "mt-2.5 space-y-2"}
      aria-label="플레이어 맞춤 랭킹 설정"
    >
      {/* Compact single-row summary & controls */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((prev) => !prev)}
          data-profile-active={active && enabled ? "true" : "false"}
          className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 font-semibold transition-colors ${
            active && enabled
              ? "border-[var(--accent)] bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)]"
              : "border-[var(--border-control)] bg-[var(--bg-inset)] text-[var(--ink-primary)] hover:bg-[var(--pill-hover)]"
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="max-w-[14rem] truncate sm:max-w-[22rem]">
            {active ? summaryParts.join(" · ") : "내 프로필 맞춤 정렬"}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 transition-transform ${
              open ? "rotate-180" : ""
            }`}
            aria-hidden="true"
          />
        </button>

        {active && (
          <>
            <div
              role="group"
              aria-label="정렬 기준 전환"
              className="inline-flex h-8 items-center rounded-lg border border-[var(--border-control)] bg-[var(--bg-inset)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={enabled}
                onClick={() => {
                  if (!enabled) onToggleEnabled();
                }}
                className={`h-full cursor-pointer rounded-md px-2.5 text-xs font-semibold transition-colors ${
                  enabled
                    ? "bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)]"
                    : "ui-ink-muted hover:ui-ink"
                }`}
              >
                맞춤순
              </button>
              <button
                type="button"
                aria-pressed={!enabled}
                onClick={() => {
                  if (enabled) onToggleEnabled();
                }}
                className={`h-full cursor-pointer rounded-md px-2.5 text-xs font-semibold transition-colors ${
                  !enabled
                    ? "bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)]"
                    : "ui-ink-muted hover:ui-ink"
                }`}
              >
                기본순
              </button>
            </div>

            <button
              type="button"
              onClick={handleReset}
              aria-label="프로필 초기화"
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium ui-ink-muted transition-colors hover:bg-[var(--pill-bg)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>초기화</span>
            </button>
          </>
        )}
      </div>

      {/* Expandable compact profile selector panel */}
      {open && (
        <div
          id={panelId}
          className="rounded-xl border border-[var(--line)] bg-[var(--bg-card)] p-3.5 sm:p-4 shadow-sm space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-[auto_auto_minmax(12rem,1fr)] md:items-start md:gap-x-5">
            {/* Progression tier (single select) */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold ui-ink-muted">
                스펙 구간
              </div>
              <div
                role="group"
                aria-label="스펙 구간 선택"
                className="flex flex-wrap gap-1.5"
              >
                {PROGRESSION_TIERS.map((tier) => {
                  const selected = profile.tier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleSelectTier(tier)}
                      className={`h-8 cursor-pointer rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                        selected
                          ? "bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)]"
                          : "bg-[var(--pill-bg)] text-[var(--pill-ink)] hover:bg-[var(--pill-hover)]"
                      }`}
                    >
                      {PERSONA_GROUP_LABEL[tier]}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Play-style tags (multi select) */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold ui-ink-muted">
                플레이 성향 <span className="font-normal">(복수 선택)</span>
              </div>
              <div
                role="group"
                aria-label="플레이 성향 선택"
                className="flex flex-wrap gap-1.5"
              >
                {PLAY_STYLE_TAGS.map((tag) => {
                  const selected = profile.playStyles.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleTogglePlayStyle(tag)}
                      className={`h-8 cursor-pointer rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                        selected
                          ? "bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)]"
                          : "bg-[var(--pill-bg)] text-[var(--pill-ink)] hover:bg-[var(--pill-hover)]"
                      }`}
                    >
                      {PERSONA_GROUP_LABEL[tag]}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Main job input */}
            <div className="space-y-1.5">
              <label
                htmlFor={jobInputId}
                className="block text-[11px] font-semibold ui-ink-muted"
              >
                주력 직업 <span className="font-normal">(약어 지원)</span>
              </label>
              <div className="relative">
                <input
                  id={jobInputId}
                  type="text"
                  list={jobDatalistId}
                  value={profile.mainJob}
                  onChange={(e) => handleMainJobChange(e.target.value)}
                  onKeyDown={handleJobKeyDown}
                  placeholder="예: 보마, 메카닉, 윈브"
                  maxLength={60}
                  className="h-8 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-inset)] pl-2.5 pr-7 text-xs ui-ink outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:shadow-[0_0_0_2px_var(--accent-glow)]"
                />
                {profile.mainJob && (
                  <button
                    type="button"
                    aria-label="주력 직업 지우기"
                    onClick={() => handleMainJobChange("")}
                    className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--pill-bg)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
                <datalist id={jobDatalistId}>
                  {KNOWN_JOB_NAMES.map((job) => (
                    <option key={job} value={job} />
                  ))}
                </datalist>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t ui-divider pt-2.5 text-[11px] ui-ink-muted">
            <span>
              선택한 프로필은 이 브라우저에만 저장되며 로그인 없이 맞춤 순서를 적용합니다.
            </span>
            <div className="flex items-center gap-2">
              {active && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium ui-ink-muted hover:bg-[var(--pill-bg)] hover:text-[var(--ink-primary)]"
                >
                  초기화
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cursor-pointer rounded-md bg-[var(--pill-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--pill-ink)] hover:bg-[var(--pill-hover)]"
              >
                완료
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
