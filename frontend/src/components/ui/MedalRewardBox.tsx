"use client";
import { useEffect, useRef, useState } from "react";
import { api, getAdminToken, getMemberAuth } from "@/lib/api";
import { getCurrentClanId, getCurrentClanInfo } from "@/lib/clanContext";
import { Award, Lock, CheckCircle2, Sparkles, Medal, Copy, Check, Clock, ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { useRoleMap } from "@/lib/useRoleMap";
import { useRosterMap } from "@/lib/useRosterMap";
import { NameEffect } from "@/components/ui/NameEffect";
import { roleLabel, roleClass } from "@/lib/utils";
import { MarqueeText } from "@/components/ui/MarqueeText";
import { Portal } from "@/components/ui/Portal";
import { useConfirm } from "@/components/ui/ConfirmDialog";

const CATEGORY_META: Record<string, { icon: string; label: string }> = {
  war:          { icon: "⚔️", label: "War/CWL giỏi nhất" },
  donate:       { icon: "💎", label: "Donate nhiều nhất" },
  capital:      { icon: "🏰", label: "Kiếm Capital nhiều nhất" },
  best_attack:  { icon: "💥", label: "Tấn công anh dũng nhất" },
  best_defense: { icon: "🛡️", label: "Phòng thủ anh dũng nhất" },
  coins:        { icon: "🪙", label: "Kiếm Coins nhiều nhất" },
};

function MiniToast({ msg, type = "error" }: { msg: string; type?: "error" | "success" }) {
  if (!msg) return null;
  return (
    <p className={`text-xs px-2.5 py-1.5 rounded-lg border ${
      type === "error"
        ? "text-red-400 bg-red-500/10 border-red-500/20"
        : "text-green-400 bg-green-500/10 border-green-500/20"}`}>
      {msg}
    </p>
  );
}

/**
 * Trao thưởng huy chương CWL — tab trong trang Thống kê.
 * Trọng tâm hiển thị: AI ĐÃ ĐƯỢC TRAO THƯỞNG Ở MÙA HIỆN TẠI (theo yêu cầu),
 * phần "xác nhận trao" cho người chưa nhận nằm gọn bên dưới.
 *
 * PHÂN QUYỀN:
 *  - Xác nhận "Đã trao" → CHỈ member đăng nhập với vai trò Đồng thủ lĩnh trở
 *    lên (backend tự kiểm tra qua /api/medals/my-permission, không tin FE).
 *  - Sửa/xoá lịch sử + đổi số vòng mỗi mùa → CHỈ Admin (mật khẩu web).
 */
export function MedalRewardBox() {
  const confirm = useConfirm();
  const [members, setMembers] = useState<any[]>([]);
  const roleMap = useRoleMap();
  const rosterMap = useRosterMap();
  const [resetCount, setResetCount] = useState(3);
  const [resetCountInput, setResetCountInput] = useState("3");
  const [currentSeasonNumber, setCurrentSeasonNumber] = useState<number | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [perm, setPerm] = useState({ is_admin: false, can_award: false });
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ text: string; type: "error" | "success" } | null>(null);
  const [showAwardPanel, setShowAwardPanel] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [showAwarded, setShowAwarded] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [selectedMua, setSelectedMua] = useState<number | null>(null);
  const [awardedCopied, setAwardedCopied] = useState(false);
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [savingSelected, setSavingSelected] = useState(false);
  const [resettingHistory, setResettingHistory] = useState(false);
  const [suggestionsRevision, setSuggestionsRevision] = useState(0);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const [selectedCandidate, setSelectedCandidate] = useState<any>(null);

  const isLoggedIn = !!getAdminToken() || !!getMemberAuth();
  const currentRoundNumber = currentSeasonNumber == null ? null : ((currentSeasonNumber - 1) % resetCount) + 1;
  const currentCycleNumber = currentSeasonNumber == null ? null : Math.ceil(currentSeasonNumber / resetCount);
  const loadRevision = useRef(0);

  function flashMsg(text: string, type: "error" | "success" = "error") {
    setMsg({ text, type });
    setTimeout(() => setMsg(null), 4000);
  }

  async function load(strict = false) {
    const revision = ++loadRevision.current;
    const clanId = getCurrentClanId();
    try {
      const [elig, hist, permRes] = await Promise.all([
        api.getMedalEligibility(),
        api.getMedalHistory(200),
        api.getMedalPermission().catch(() => ({ is_admin: false, can_award: false })),
      ]);
      if (revision !== loadRevision.current || clanId !== getCurrentClanId()) {
        if (strict) throw new Error("Clan hoặc dữ liệu đã thay đổi. Vui lòng tải lại.");
        return;
      }
      setMembers(elig.members || []);
      setResetCount(elig.reset_cwl_count || 3);
      setResetCountInput(String(elig.reset_cwl_count || 3));
      setCurrentSeasonNumber(elig.current_season_number ?? null);
      setHistory(hist || []);
      setPerm(permRes);
      setSuggestions([]);
      setSuggestionsRevision(v => v + 1);
      return { elig, hist };
    } catch (e: any) {
      if (strict) throw e;
      flashMsg(e.message || "Không tải được dữ liệu — kiểm tra kết nối tới server");
    } finally { if (revision === loadRevision.current) setLoading(false); }
  }
  useEffect(() => { load(); return () => { loadRevision.current++; }; }, []);

  const WEEKS_PRESETS = [4, 8, 12, 16, 24];
  const [weeksIdx, setWeeksIdx] = useState(1); // mặc định 8 tuần
  const [suggestionsLoading, setSuggestionsLoading] = useState(true);
  useEffect(() => {
    let active = true;
    if (currentSeasonNumber == null || resettingHistory) return;
    setSuggestionsLoading(true);
    setSuggestions([]);
    api.getMedalSuggestions(WEEKS_PRESETS[weeksIdx]).then((sug: any) => {
      if (!active) return;
      if (sug.current_season_number !== currentSeasonNumber) {
        throw new Error("Dữ liệu vòng thưởng chưa đồng bộ. Tải lại trang hoặc kiểm tra backend.");
      }
      setSuggestions(sug.candidates || []);
    }).catch((e: any) => { if (active) { setSuggestions([]); flashMsg(e.message || "Không tải được gợi ý"); } })
      .finally(() => { if (active) setSuggestionsLoading(false); });
    return () => { active = false; };
  }, [weeksIdx, suggestionsRevision, currentSeasonNumber, resettingHistory]);

  async function saveResetCount() {
    const n = parseInt(resetCountInput, 10);
    if (!n || n < 1) { flashMsg("Số vòng phải ≥ 1"); return; }
    try {
      await api.saveSetting("medal_reward_reset_cwl_count", String(n));
      flashMsg("Đã lưu số vòng mỗi mùa", "success");
      await load();
    } catch (e: any) { flashMsg(e.message || "Lỗi lưu (cần đăng nhập Admin)"); }
  }

  function toggleSelect(tag: string) {
    setSelectedTags(prev => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag); else next.add(tag);
      return next;
    });
  }

  async function handleSaveSelected() {
    if (selectedTags.size === 0) return;
    const chosen = notAwardedYet.filter(m => m.eligible && selectedTags.has(m.player_tag));
    if (chosen.length === 0) { flashMsg("Không còn người đủ điều kiện để lưu. Tải lại danh sách rồi thử lại."); return; }
    if (!(await confirm(`Xác nhận ĐÃ trao huy chương trong game cho ${chosen.length} người đã tích? Họ sẽ được xét nhận lại từ mùa tiếp theo (sau vòng ${resetCount}).\n\n🔒 Sau khi xác nhận, CHỈ ADMIN mới sửa/xoá lại được — bạn (Đồng thủ lĩnh) sẽ không tự sửa lại được nữa.`))) return;
    setSavingSelected(true);
    let okCount = 0;
    let failure: string | null = null;
    for (const m of chosen) {
      try {
        await api.awardMedal(m.player_tag, m.player_name, noteDraft[m.player_tag] || undefined);
        okCount++;
      } catch (e: any) {
        failure = `${m.player_name}: ${e.message || "Lỗi ghi nhận trao thưởng"}`;
        break; // dừng lại nếu có lỗi (vd hết quyền giữa chừng) để tránh spam lỗi
      }
    }
    if (okCount > 0) {
      setSelectedTags(new Set());
      setNoteDraft({});
    }
    flashMsg(failure
      ? `${okCount ? `Đã lưu ${okCount} người. ` : ""}Không lưu được ${failure}`
      : `Đã lưu trao thưởng cho ${okCount} người`, failure ? "error" : "success");
    await load();
    setSavingSelected(false);
  }

  async function copyAwardedList() {
    const lines = [
      `🎖️ Trao thưởng CWL${currentRoundNumber != null ? ` — Vòng ${currentRoundNumber}` : ""} (${awardedThisSeason.length}/${members.length})`,
    ];
    if (awardedThisSeason.length > 0) {
      lines.push(`Đã trao: ${awardedThisSeason.map(m => m.player_name).join(", ")}`);
    }
    try {
      const activity = await api.getWarActivity("all");
      const topSkips = (activity.most_skips || []).slice(0, 5);
      if (topSkips.length > 0) {
        lines.push(`⚠️ Bỏ war nhiều nhất: ${topSkips.map((p: any) => `${p.name} (~${p.skipped} lần)`).join(", ")}`);
      }
    } catch {}
    navigator.clipboard.writeText(lines.join("\n"));
    setAwardedCopied(true);
    setTimeout(() => setAwardedCopied(false), 1500);
  }

  const [suggestionsCopied, setSuggestionsCopied] = useState(false);
  function copySuggestions() {
    const lines = [
      `✨ GỢI Ý TIỀM NĂNG${currentRoundNumber != null ? ` — Vòng ${currentRoundNumber}` : ""} (${WEEKS_PRESETS[weeksIdx]} tuần gần nhất):`,
      ...suggestions.map((s, i) => `${i + 1}. ${s.player_name}: 🏵️${s.reputation || 0}${s.highlights ? ` · ${s.highlights} nổi bật` : ""}`),
    ];
    navigator.clipboard.writeText(lines.join("\n"));
    setSuggestionsCopied(true);
    setTimeout(() => setSuggestionsCopied(false), 1500);
  }

  async function handleDeleteHistory(id: number, name: string) {
    if (!(await confirm({ message: `Xoá lượt trao thưởng của "${name}"? Người này sẽ được xét nhận lại ngay.`, danger: true }))) return;
    try { await api.deleteMedalHistory(id); await load(true); flashMsg("Đã xoá lượt trao thưởng", "success"); }
    catch (e: any) { flashMsg(e.message || "Lỗi xoá (cần đăng nhập Admin)"); }
  }

  async function handleResetHistory(scope: "round" | "season" | "all") {
    if (!perm.is_admin || resettingHistory || savingSelected) return;
    const clanId = getCurrentClanId();
    const clanName = getCurrentClanInfo()?.clan_name || `Clan #${clanId}`;
    const round = currentSeasonNumber;
    const count = resetCount;
    const label = scope === "round" ? `vòng hiện tại (Vòng ${currentRoundNumber})`
      : scope === "season" ? `mùa hiện tại (Mùa ${Math.ceil((round || 1) / count)})`
      : "toàn bộ lịch sử trao thưởng CWL (trở về Mùa 1, Vòng 1)";
    setResettingHistory(true);
    try {
      if (!(await confirm({ title: "Reset dữ liệu trao thưởng CWL", danger: true,
        confirmText: "Xoá vĩnh viễn", message: `Clan: ${clanName}\nXoá ${label}?\n\nCác lượt đánh dấu trong phạm vi này sẽ bị xoá vĩnh viễn. Quyền xét thưởng sẽ được tính lại theo lịch sử còn lại. Không ảnh hưởng huy chương đã trao thật trong game, danh vọng, coins hay lịch sử War/CWL.` }))) return;
      if (getCurrentClanId() !== clanId) { flashMsg("Clan đã thay đổi. Vui lòng thử lại."); return; }
      const result = await api.resetMedalHistory(scope, clanId, round, count);
      if (result?.verified !== true || result.clan_id !== clanId || result.scope !== scope || result.remaining !== 0 || (scope === "all" && result.current_season_number !== 1)) {
        throw new Error("Backend chưa xác nhận reset đầy đủ. Kiểm tra đã deploy backend mới rồi thử lại.");
      }
      if (getCurrentClanId() !== clanId) return;
      setSelectedMua(null);
      setSelectedTags(new Set());
      setNoteDraft({});
      setSelectedCandidate(null);
      setSuggestions([]);
      setSuggestionsRevision(v => v + 1);
      const fresh = await load(true);
      if (scope === "all" && (!fresh || fresh.hist.length !== 0 || fresh.elig.current_season_number !== 1 || fresh.elig.members.some((m: any) => !m.eligible || m.awarded_this_season))) {
        throw new Error("Đã gửi reset nhưng dữ liệu đọc lại chưa về Mùa 1/Vòng 1. Hãy thử lại.");
      }
      flashMsg(scope === "all" ? `Đã reset ${result.deleted} lượt — Mùa 1, Vòng 1` : `Đã xoá ${result.deleted} lượt trao thưởng`, "success");
    } catch (e: any) { flashMsg(e.message || "Không reset được dữ liệu CWL"); }
    finally { setResettingHistory(false); }
  }

  const awardedThisSeason = members.filter(m => m.awarded_this_season);
  const notAwardedYet = members.filter(m => !m.awarded_this_season);
  const limitedCount = members.filter(m => !m.eligible).length;
  const maxScore = Math.max(1, ...suggestions.map(s => s.score));

  if (loading) {
    return (
      <div className="space-y-2">
        {[1,2,3].map(i => <div key={i} className="h-16 bg-gray-800 rounded-xl animate-pulse"/>)}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {currentCycleNumber != null && <p className="text-xs font-semibold text-yellow-400">Mùa {currentCycleNumber} · Vòng {currentRoundNumber} · {members.filter(m => m.eligible).length}/{members.length} đủ điều kiện</p>}
      <p className="text-xs text-gray-500">
        CoC không cho biết ai đã được trao huy chương trong game — Đồng thủ lĩnh trở lên tự đánh
        dấu sau khi trao thật trong game, hệ thống tự xoay vòng công bằng cho vòng kế tiếp.
      </p>

      {/* Lưới các mục — bấm vào 1 ô để xem chi tiết dạng popup */}
      <div className="grid grid-cols-2 gap-3">
        <button onClick={() => { setShowSuggestions(true); setSuggestionsRevision(v => v + 1); }} className="card flex flex-col items-center justify-center gap-2 py-5 hover:brightness-110 transition-all">
          <Sparkles size={22} className="text-yellow-400"/>
          <span className="text-xs font-semibold text-white text-center leading-tight">Gợi ý trao thưởng vòng này</span>
        </button>
        <button onClick={() => setShowAwarded(true)} className="card flex flex-col items-center justify-center gap-2 py-5 hover:brightness-110 transition-all relative">
          <Award size={22} className="text-yellow-400"/>
          <span className="text-xs font-semibold text-white text-center leading-tight">Đã trao thưởng vòng này</span>
          <span className="text-[10px] text-gray-500">{awardedThisSeason.length}/{members.length}</span>
        </button>
        <button onClick={() => setShowAwardPanel(true)} className="card flex flex-col items-center justify-center gap-2 py-5 hover:brightness-110 transition-all">
          <Medal size={22} className="text-yellow-400"/>
          <span className="text-xs font-semibold text-white text-center leading-tight">Xác nhận trao</span>
          <span className="text-[10px] text-gray-500">{awardedThisSeason.length}/{members.length} đã trao</span>
        </button>
        <button onClick={() => setShowHistory(true)} className="card flex flex-col items-center justify-center gap-2 py-5 hover:brightness-110 transition-all">
          <Clock size={22} className="text-gray-400"/>
          <span className="text-xs font-semibold text-white text-center leading-tight">Lịch sử trao thưởng</span>
          <span className="text-[10px] text-gray-500">{history.length} lượt</span>
        </button>
      </div>

      {showSuggestions && (
        <Portal>
          <div className="modal-overlay" onClick={() => setShowSuggestions(false)}>
            <div className="relative w-full max-w-lg mx-4 my-4 overflow-y-auto rounded-2xl p-4 space-y-3"
              style={{ background: "var(--py-card-bg, linear-gradient(180deg,#241640,#1A0F2E))", maxHeight: "calc(100dvh - 120px)" }}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Sparkles size={12} className="text-yellow-400"/> Gợi ý trao thưởng vòng này
                  {currentRoundNumber != null && <span className="badge-gold text-[9px]">Vòng {currentRoundNumber}</span>}
                </p>
                <div className="flex items-center gap-1.5">
                  <button onClick={() => setWeeksIdx(i => Math.max(0, i - 1))} disabled={weeksIdx <= 0}
                    title="Xem khung thời gian ngắn hơn" className="p-1 rounded-lg border border-gray-700 text-gray-400 hover:text-yellow-400 disabled:opacity-30">
                    <ChevronLeft size={14}/>
                  </button>
                  <span className="text-[10px] text-gray-500 w-16 text-center shrink-0">{WEEKS_PRESETS[weeksIdx]} tuần</span>
                  <button onClick={() => setWeeksIdx(i => Math.min(WEEKS_PRESETS.length - 1, i + 1))} disabled={weeksIdx >= WEEKS_PRESETS.length - 1}
                    title="Xem khung thời gian dài hơn" className="p-1 rounded-lg border border-gray-700 text-gray-400 hover:text-yellow-400 disabled:opacity-30">
                    <ChevronRight size={14}/>
                  </button>
                  {suggestions.length > 0 && (
                    <button onClick={copySuggestions} title="Copy danh sách gợi ý" className="text-gray-500 hover:text-yellow-400 shrink-0">
                      {suggestionsCopied ? <Check size={15} className="text-green-400"/> : <Copy size={15}/>}
                    </button>
                  )}
                  <button onClick={() => setShowSuggestions(false)} className="text-gray-400 text-sm shrink-0">✕</button>
                </div>
              </div>
              <p className="text-[10px] text-gray-600 mb-2">
                Xếp hạng CHÍNH theo <strong className="text-cyan-300">Danh vọng hiện có</strong> (thước đo toàn diện, tích luỹ
                nhiều tháng từ War/CWL/Donate/Raid/Clan Games...), cộng thêm điểm phụ từ số lần lọt Top 5 "tốt" ở Báo cáo
                tuần (War, Donate, Capital, Tấn công/Phòng thủ anh dũng, Coins) trong khung thời gian đã chọn để ưu tiên
                thêm cho ai đang lên phong độ gần đây — tính lại mới mỗi lần mở, đã loại người đang bị giới hạn và người đã rời clan.
                Bấm vào 1 người để xem vì sao được xếp hạng đó.
              </p>
              {suggestionsLoading ? (
                <div className="h-32 bg-gray-800 rounded-xl animate-pulse"/>
              ) : suggestions.length === 0 ? (
                <p className="text-sm text-gray-600 text-center py-3">
                  Không có ứng viên đủ điều kiện trong vòng này, hoặc chưa tải được dữ liệu.
                </p>
              ) : (
                <>
                  <div className="space-y-1.5">
                    {(showAllSuggestions ? suggestions : suggestions.slice(0, 5)).map((s, i) => (
                      <button key={s.player_tag} onClick={() => setSelectedCandidate(s)}
                        className="w-full flex items-center gap-2 text-left hover:brightness-110 rounded-lg px-1 py-0.5 -mx-1">
                        <span className={`text-[10px] w-4 text-right shrink-0 ${i < 5 ? "text-yellow-500 font-bold" : "text-gray-500"}`}>{i+1}</span>
                        <MarqueeText className="text-xs text-gray-200 w-20 shrink-0"><NameEffect effectKey={rosterMap[s.player_tag]?.equipped_effect}>{s.player_name}</NameEffect></MarqueeText>
                        <div className="flex-1 h-2.5 rounded-full bg-gray-800 overflow-hidden">
                          <div className="h-full rounded-full bg-gradient-to-r from-yellow-500 to-orange-400"
                            style={{ width: `${Math.max(0, (s.score / maxScore) * 100)}%` }}/>
                        </div>
                        <span className="text-[10px] text-cyan-300 w-28 text-right shrink-0">🏵️{s.reputation || 0}{s.highlights ? ` · ${s.highlights} nổi bật` : ""}</span>
                      </button>
                    ))}
                  </div>
                  {suggestions.length > 5 && (
                    <button onClick={() => setShowAllSuggestions(s => !s)} className="text-[11px] text-yellow-500 hover:underline mt-2">
                      {showAllSuggestions ? "Thu gọn ▲" : `Xem tất cả ${suggestions.length} người ▼`}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </Portal>
      )}

      {showAwarded && (
        <Portal>
          <div className="modal-overlay" onClick={() => setShowAwarded(false)}>
            <div className="relative w-full max-w-lg mx-4 my-4 overflow-y-auto rounded-2xl p-4 space-y-3"
              style={{ background: "var(--py-card-bg, linear-gradient(180deg,#241640,#1A0F2E))", maxHeight: "calc(100dvh - 120px)" }}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                <h3 className="font-bold text-white flex items-center gap-2">
                  <Award size={18} className="text-yellow-400"/> Đã trao thưởng vòng này
                  {currentRoundNumber != null && <span className="badge-gold text-[10px]">Vòng {currentRoundNumber}</span>}
                </h3>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="text-xs text-gray-500">{awardedThisSeason.length}/{members.length} thành viên</span>
                  {awardedThisSeason.length > 0 && (
                    <button onClick={copyAwardedList} title="Copy danh sách đã trao thưởng vòng này"
                      className="p-1 rounded-lg hover:bg-white/10 text-gray-400 hover:text-yellow-400 transition-colors">
                      {awardedCopied ? <Check size={14} className="text-green-400"/> : <Copy size={14}/>}
                    </button>
                  )}
                  <button onClick={() => setShowAwarded(false)} className="text-gray-400 text-sm shrink-0">✕</button>
                </span>
              </div>
              {awardedThisSeason.length === 0 ? (
                <p className="text-sm text-gray-600 text-center py-4">Chưa có ai được trao huy chương ở vòng này.</p>
              ) : (
                <div className="space-y-1.5">
                  {awardedThisSeason.map(m => (
                    <div key={m.player_tag} className="flex items-center gap-2 bg-green-500/5 border border-green-500/15 rounded-xl px-3 py-2">
                      <Medal size={14} className="text-yellow-400 shrink-0"/>
                      <MarqueeText className="text-sm text-white flex-1">
                        <NameEffect effectKey={rosterMap[m.player_tag]?.equipped_effect}>{m.player_name}</NameEffect>
                        {roleMap[m.player_tag] && <span className={`text-[9px] shrink-0 ${roleClass(roleMap[m.player_tag])}`}>{roleLabel(roleMap[m.player_tag])}</span>}
                      </MarqueeText>
                      <span className="text-[10px] text-gray-500 shrink-0">bởi {m.last_award?.awarded_by || "?"}</span>
                    </div>
                  ))}
                </div>
              )}
              {limitedCount > 0 && (
                <p className="text-[11px] text-purple-300 mt-2 flex items-center gap-1"><Lock size={10}/> {limitedCount} người đang trong thời gian giới hạn (kể cả từ các vòng trước).</p>
              )}
            </div>
          </div>
        </Portal>
      )}

      {showAwardPanel && (
        <Portal>
          <div className="modal-overlay" onClick={() => setShowAwardPanel(false)}>
            <div className="relative w-full max-w-lg mx-4 my-4 overflow-y-auto rounded-2xl p-4 space-y-3"
              style={{ background: "var(--py-card-bg, linear-gradient(180deg,#241640,#1A0F2E))", maxHeight: "calc(100dvh - 120px)" }}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white text-sm">Xác nhận trao cho người chưa nhận vòng này ({notAwardedYet.length})</h3>
                <button onClick={() => setShowAwardPanel(false)} className="text-gray-400 text-sm">✕</button>
              </div>
              <div className="space-y-3">
                {perm.is_admin && (
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-gray-400 shrink-0">Số vòng mỗi mùa:</label>
                    <input type="number" min={1} value={resetCountInput} onChange={e => setResetCountInput(e.target.value)}
                      className="input !py-1 !px-2 w-16 text-sm"/>
                    <button onClick={saveResetCount} className="btn-secondary text-xs px-2 py-1">Lưu</button>
                  </div>
                )}
                {!perm.is_admin && perm.can_award && awardedThisSeason.length > 0 && (
                  <p className="text-[11px] text-purple-300 bg-purple-500/5 border border-purple-500/15 rounded-lg px-2.5 py-1.5">
                    🔒 Vòng này đã có người được xác nhận trao — để tránh trùng/nhầm, danh sách bên dưới giờ chỉ xem được. Cần Admin để trao thêm.
                  </p>
                )}
                <div className="space-y-1.5">
                  {notAwardedYet.map(m => {
                    const canCheckThis = perm.can_award && (perm.is_admin || awardedThisSeason.length === 0);
                    return (
                    <div key={m.player_tag} className={`flex items-center gap-2 rounded-xl px-3 py-2 ${m.eligible ? "bg-gray-800/50" : "bg-purple-500/5 border border-purple-500/15 opacity-70"}`}>
                      {m.eligible ? (
                        canCheckThis ? (
                          <input type="checkbox" checked={selectedTags.has(m.player_tag)}
                            onChange={() => toggleSelect(m.player_tag)}
                            className="w-4 h-4 rounded accent-yellow-500 shrink-0"/>
                        ) : (
                          <CheckCircle2 size={12} className="text-gray-600 shrink-0"/>
                        )
                      ) : (
                        <Lock size={12} className="text-purple-300 shrink-0"/>
                      )}
                      <MarqueeText className="text-sm text-white flex-1">
                        <NameEffect effectKey={rosterMap[m.player_tag]?.equipped_effect}>{m.player_name}</NameEffect>
                        {roleMap[m.player_tag] && <span className={`text-[9px] shrink-0 ${roleClass(roleMap[m.player_tag])}`}>{roleLabel(roleMap[m.player_tag])}</span>}
                      </MarqueeText>
                      {!m.eligible && <span className="text-[10px] text-purple-300 shrink-0">Còn {m.remaining_seasons} vòng</span>}
                      {m.eligible && canCheckThis && (
                        <input placeholder="Ghi chú" value={noteDraft[m.player_tag] || ""}
                          onChange={e => setNoteDraft(d => ({ ...d, [m.player_tag]: e.target.value }))}
                          className="input !py-1 !px-2 text-xs w-24 shrink-0"/>
                      )}
                    </div>
                  );})}
                </div>
                {perm.can_award && (perm.is_admin || awardedThisSeason.length === 0) && notAwardedYet.some(m => m.eligible) && (
                  <>
                    <p className="text-[11px] text-purple-300">🔒 Sau khi bấm Lưu, chỉ Admin mới sửa/xoá lại được — kiểm tra kỹ danh sách đã tích trước khi xác nhận.</p>
                    <button onClick={handleSaveSelected} disabled={selectedTags.size === 0 || savingSelected || resettingHistory}
                      className="btn-gold w-full text-sm disabled:opacity-40">
                      {savingSelected ? "Đang lưu..." : `Lưu (${selectedTags.size} đã tích)`}
                    </button>
                  </>
                )}
                {!perm.is_admin && perm.can_award && awardedThisSeason.length > 0 && (
                  <p className="text-[11px] text-gray-600">Cần Admin đăng nhập để trao thêm cho vòng này.</p>
                )}
                {!perm.can_award && isLoggedIn && (
                  <p className="text-[11px] text-gray-400">Cần đăng nhập tài khoản thành viên Đồng thủ lĩnh hoặc Thủ lĩnh để lưu danh sách trao thưởng. Quyền Admin chỉ dùng để đổi số vòng và xoá lịch sử.</p>
                )}
                {!isLoggedIn && (
                  <p className="text-[11px] text-gray-600">Đăng nhập bằng tài khoản Đồng thủ lĩnh trở lên để xác nhận trao thưởng.</p>
                )}
              </div>
            </div>
          </div>
        </Portal>
      )}

      {selectedCandidate && (
        <Portal>
          <div className="modal-overlay" onClick={() => setSelectedCandidate(null)}>
            <div className="relative w-full max-w-md mx-4 my-4 overflow-y-auto rounded-2xl p-4 space-y-3"
              style={{ background: "var(--py-card-bg, linear-gradient(180deg,#241640,#1A0F2E))", maxHeight: "calc(100dvh - 120px)" }}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white flex items-center gap-2">
                  <Sparkles size={14} className="text-yellow-400"/> {selectedCandidate.player_name}
                </h3>
                <button onClick={() => setSelectedCandidate(null)} className="text-gray-400 text-sm">✕</button>
              </div>
              <div className="flex items-center gap-3 bg-gray-800/50 rounded-xl px-3 py-2 flex-wrap">
                <span className="text-sm text-white">🏵️ Danh vọng: <strong className="text-cyan-300">{selectedCandidate.reputation ?? 0}</strong> <span className="text-[10px] text-gray-500">(căn cứ chính)</span></span>
                <span className="text-sm text-gray-400">+{selectedCandidate.weekly_score ?? 0} <span className="text-[10px]">điểm phụ từ Báo cáo tuần</span></span>
                <span className="text-xs text-gray-600">= <strong className="text-yellow-400">{selectedCandidate.score}</strong> điểm gợi ý</span>
              </div>
              <div>
                <p className="text-xs font-semibold text-gray-400 mb-1.5">Vì sao được xếp hạng này</p>
                {Object.keys(selectedCandidate.category_counts || {}).length === 0 ? (
                  <p className="text-xs text-gray-600">Chưa từng lọt Top 5 tuần nào — điểm đến từ Danh vọng hiện có.</p>
                ) : (
                  <div className="space-y-1">
                    {Object.entries(selectedCandidate.category_counts || {}).map(([cat, count]: [string, any]) => (
                      <div key={cat} className="flex items-center justify-between text-xs bg-gray-800/40 rounded-lg px-2.5 py-1.5">
                        <span className="text-gray-300">{CATEGORY_META[cat]?.icon || "📊"} {CATEGORY_META[cat]?.label || cat}</span>
                        <span className="text-yellow-400 font-semibold shrink-0">{count} lần</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {selectedCandidate.weeks?.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-gray-400 mb-1.5 mt-2">Chi tiết từng tuần</p>
                  <div className="space-y-1">
                    {selectedCandidate.weeks.slice(0, 10).map((w: any, idx: number) => (
                      <div key={idx} className="flex items-center justify-between text-[11px] bg-gray-800/30 rounded-lg px-2.5 py-1.5">
                        <span className="text-gray-400">{CATEGORY_META[w.category]?.icon} {CATEGORY_META[w.category]?.label || w.category} — hạng {w.rank}</span>
                        <span className="text-gray-500 shrink-0">{w.value || ""}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </Portal>
      )}

      {showHistory && (() => {
        // Nhóm lịch sử theo MÙA (mỗi resetCount vòng liên tiếp = 1 mùa) rồi
        // theo VÒNG bên trong mùa đó — vd resetCount=3: Mùa 1 = Vòng 1,2,3.
        const byMua: Record<number, Record<number, any[]>> = {};
        for (const h of history) {
          const seasonNumber = h.season_number ?? 1;
          const mua = Math.ceil(seasonNumber / Math.max(1, resetCount));
          const vong = ((seasonNumber - 1) % Math.max(1, resetCount)) + 1;
          (byMua[mua] ||= {});
          (byMua[mua][vong] ||= []).push(h);
        }
        const muaList = Object.keys(byMua).map(Number).sort((a, b) => b - a);
        const vongInMua = selectedMua != null ? Object.keys(byMua[selectedMua] || {}).map(Number).sort((a, b) => b - a) : [];

        function copyVong(vong: number, entries: any[]) {
          const lines = [
            `🎖️ Lịch sử trao thưởng — Mùa ${selectedMua}, Vòng ${vong}:`,
            ...entries.map(h => `- ${h.player_name} (${new Date(h.created_at).toLocaleDateString("vi-VN")}${h.awarded_by ? `, bởi ${h.awarded_by}` : ""})`),
          ];
          navigator.clipboard.writeText(lines.join("\n"));
        }

        return (
        <Portal>
          <div className="modal-overlay" onClick={() => { setShowHistory(false); setSelectedMua(null); }}>
            <div className="relative w-full max-w-lg mx-4 my-4 overflow-y-auto rounded-2xl p-4 space-y-3"
              style={{ background: "var(--py-card-bg, linear-gradient(180deg,#241640,#1A0F2E))", maxHeight: "calc(100dvh - 120px)" }}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white text-sm flex items-center gap-2">
                  {selectedMua != null && (
                    <button onClick={() => setSelectedMua(null)} className="text-gray-400 hover:text-white">
                      <ChevronLeft size={16}/>
                    </button>
                  )}
                  <Clock size={15} className="text-gray-400"/>
                  {selectedMua != null ? `Mùa ${selectedMua} — các vòng` : "Lịch sử trao thưởng — theo mùa"}
                </h3>
                <button onClick={() => { setShowHistory(false); setSelectedMua(null); }} className="text-gray-400 text-sm">✕</button>
              </div>

              {perm.is_admin && (
                <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3 space-y-2">
                  <p className="text-xs font-semibold text-red-400 flex items-center gap-1.5"><Trash2 size={14}/> Reset dữ liệu trao thưởng</p>
                  <p className="text-[11px] text-gray-400">Chỉ xoá dữ liệu đánh dấu của clan hiện tại. Reset toàn bộ đưa về Mùa 1, Vòng 1. Không thể hoàn tác.</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button disabled={resettingHistory || savingSelected || currentSeasonNumber == null} onClick={() => handleResetHistory("round")} className="rounded-lg border border-red-500/30 px-2 py-2 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-40">Xoá vòng hiện tại</button>
                    <button disabled={resettingHistory || savingSelected || currentSeasonNumber == null} onClick={() => handleResetHistory("season")} className="rounded-lg border border-red-500/30 px-2 py-2 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-40">Xoá mùa hiện tại</button>
                    <button disabled={resettingHistory || savingSelected} onClick={() => handleResetHistory("all")} className="col-span-2 rounded-lg bg-red-600/80 px-2 py-2 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-40">{resettingHistory ? "Đang xử lý…" : "Reset toàn bộ lịch sử"}</button>
                  </div>
                </div>
              )}

              {history.length === 0 ? (
                <p className="text-xs text-gray-600">Chưa có lượt trao thưởng nào.</p>
              ) : selectedMua == null ? (
                <div className="space-y-1.5">
                  {muaList.map(mua => {
                    const vongCount = Object.keys(byMua[mua]).length;
                    const totalAwards = Object.values(byMua[mua]).reduce((s, arr) => s + arr.length, 0);
                    return (
                      <button key={mua} onClick={() => setSelectedMua(mua)}
                        className="w-full flex items-center justify-between bg-gray-800/40 rounded-xl px-3 py-2 text-sm hover:brightness-110 text-left">
                        <span className="text-white font-semibold">Mùa {mua}</span>
                        <span className="text-xs text-gray-500">{vongCount} vòng · {totalAwards} lượt trao</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-3">
                  {vongInMua.map(vong => {
                    const entries = byMua[selectedMua][vong];
                    return (
                      <div key={vong} className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-semibold text-yellow-500">Vòng {vong}</p>
                          <button onClick={() => copyVong(vong, entries)} title="Copy danh sách vòng này" className="text-gray-500 hover:text-yellow-400">
                            <Copy size={13}/>
                          </button>
                        </div>
                        {entries.map((h: any) => (
                          <div key={h.id} className="flex items-center gap-2 bg-gray-800/40 rounded-xl px-3 py-1.5 text-xs">
                            <MarqueeText className="text-white flex-1"><NameEffect effectKey={rosterMap[h.player_tag]?.equipped_effect}>{h.player_name}</NameEffect></MarqueeText>
                            <span className="text-gray-600 shrink-0">{new Date(h.created_at).toLocaleDateString("vi-VN")}</span>
                            {perm.is_admin && (
                              <button disabled={resettingHistory} onClick={() => handleDeleteHistory(h.id, h.player_name)} className="text-red-400 hover:underline shrink-0 disabled:opacity-40">Xoá</button>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </Portal>
        );
      })()}

      {msg && <Portal><div className="fixed bottom-5 left-1/2 z-[60] w-[min(90vw,28rem)] -translate-x-1/2 pointer-events-none shadow-xl"><MiniToast msg={msg.text} type={msg.type} /></div></Portal>}
    </div>
  );
}
