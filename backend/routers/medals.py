"""
Trao thưởng huy chương CWL TRONG GAME — suất có giới hạn, xoay vòng công bằng.

CoC API KHÔNG trả về việc ai đã được trao huy chương trong game (đây là phần
thưởng Supercell tự động cấp theo league+sao, không phải thứ leader tự chọn
người nhận) — nên phần này là Đồng thủ lĩnh TỰ ĐÁNH DẤU sau khi đã trao thật
trong game.

PHÂN QUYỀN (theo yêu cầu người dùng):
  - Xác nhận ĐÃ TRAO (tích + lưu)  → CHỈ thành viên có vai trò Đồng thủ lĩnh
    trở lên (role leader/coLeader) — KHÔNG cho phép admin (mật khẩu web) tự
    bấm thay, để đảm bảo người xác nhận là 1 thành viên có thật trong clan,
    đúng người đã trao huy chương trong game.
  - SỬA/XOÁ 1 lượt đã xác nhận (đánh dấu nhầm) và đổi cấu hình số mùa khôi
    phục → CHỈ Admin (mật khẩu web) — để có 1 lớp kiểm soát/đối chiếu độc
    lập, tránh Đồng thủ lĩnh tự ý xoá lịch sử của nhau.

Sau khi được đánh dấu, người đó bị "tích và mờ" — tạm loại khỏi danh sách ưu
tiên nhận huy chương trong mùa trao thưởng hiện tại, để nhường suất cho người khác.

ĐÁNH SỐ VÒNG: số mùa CWL thật đã hoàn thành kể từ mốc reset riêng
của clan + 1. Giữ nguyên cwl_season_log; mỗi reset_count vòng là một
mùa trao thưởng. Clan chưa reset giữ cách đếm cũ để tương thích.
"""
from typing import Literal
from fastapi import APIRouter, HTTPException, Request, Depends, Header, Query
from supabase_client import get_supabase
from clan_context import get_clan_id, get_tag_by_clan_id
from auth import verify_admin_token, require_admin
from member_auth import verify_member_token
from services.coc_api import get_clan_members_resilient

router = APIRouter()

LEADER_ROLES = {"leader", "coLeader"}


def _reset_count(sb) -> int:
    res = sb.table("settings").select("value").eq("key", "medal_reward_reset_cwl_count").execute()
    try:
        return max(1, int(res.data[0]["value"])) if res.data and res.data[0]["value"] else 3
    except (ValueError, TypeError):
        return 3


def _completed_cwl_count(sb, clan_id: int) -> int:
    res = (sb.table("cwl_season_log").select("id", count="exact", head=True)
           .eq("clan_id", clan_id).execute())
    if res.count is None:
        raise HTTPException(503, "Không xác định được số vòng CWL đã hoàn thành")
    return res.count


def _baseline_key(clan_id: int) -> str:
    return f"medal_reward_baseline_{clan_id}"


def _current_season_number(sb, clan_id: int) -> int:
    """Mốc đếm thưởng riêng từng clan, không sửa lịch sử CWL thật."""
    res = (sb.table("settings").select("value")
           .eq("key", _baseline_key(clan_id)).execute())
    try:
        baseline = max(0, int(res.data[0]["value"])) if res.data else 0
    except (ValueError, TypeError, KeyError):
        raise HTTPException(500, "Mốc reset thưởng CWL không hợp lệ")
    return max(0, _completed_cwl_count(sb, clan_id) - baseline) + 1


def _all_awards(sb, clan_id: int) -> list[dict]:
    """Không bỏ sót người bị giới hạn do PostgREST giới hạn số dòng."""
    rows = []
    size = 500
    while True:
        res = (sb.table("medal_reward_log").select("*").eq("clan_id", clan_id)
               .order("created_at", desc=True).order("id", desc=True)
               .range(len(rows), len(rows) + size - 1).execute())
        page = res.data or []
        rows.extend(page)
        if len(page) < size:
            return rows


def _filter_award_scope(query, start: int | None, end: int | None):
    if start is None:
        return query
    if start == 1:
        return query.or_(f"season_number.is.null,and(season_number.gte.{start},season_number.lte.{end})")
    return query.gte("season_number", start).lte("season_number", end)


def _award_count(sb, clan_id: int, start: int | None = None, end: int | None = None) -> int:
    query = sb.table("medal_reward_log").select("id", count="exact", head=True).eq("clan_id", clan_id)
    res = _filter_award_scope(query, start, end).execute()
    if res.count is None:
        raise HTTPException(503, "Không xác minh được số lượt trao thưởng trong cơ sở dữ liệu")
    return res.count


def _cycle_start(season_number: int, reset_count: int) -> int:
    return ((season_number - 1) // reset_count) * reset_count + 1


def _latest_awards_in_cycle(awards: list[dict], season_number: int,
                            reset_count: int) -> dict[str, dict]:
    cycle_start = _cycle_start(season_number, reset_count)
    latest: dict[str, dict] = {}
    for award in awards:  # newest entries first
        awarded_season = award.get("season_number") or 1
        if cycle_start <= awarded_season <= season_number:
            latest.setdefault(award["player_tag"], award)
    return latest


async def _get_member_role(clan_id: int, member_tag: str) -> str | None:
    tag = await get_tag_by_clan_id(clan_id)
    members = await get_clan_members_resilient(tag, clan_id=clan_id) if tag else []
    me = next((m for m in members if m["tag"] == member_tag), None)
    return me.get("role") if me else None


async def _require_leader_member(clan_id: int, x_member_token: str | None) -> str:
    """Chỉ member có vai trò Đồng thủ lĩnh trở lên mới được xác nhận trao
    huy chương — admin web KHÔNG được bấm thay (xem giải thích ở đầu file)."""
    member_tag = verify_member_token(x_member_token)
    if not member_tag:
        raise HTTPException(401, "Cần đăng nhập bằng tài khoản thành viên (Đồng thủ lĩnh trở lên) để xác nhận")
    role = await _get_member_role(clan_id, member_tag)
    if role not in LEADER_ROLES:
        raise HTTPException(403, "Chỉ Đồng thủ lĩnh trở lên mới được xác nhận trao huy chương")
    sb = get_supabase()
    acc = sb.table("member_accounts").select("player_name").eq("player_tag", member_tag).execute()
    return acc.data[0]["player_name"] if acc.data else "Thành viên"


@router.get("/my-permission")
async def my_permission(request: Request, x_admin_token: str | None = Header(default=None),
                         x_member_token: str | None = Header(default=None)):
    """Cho frontend biết người đang xem có quyền gì — để hiện đúng nút thao
    tác (tránh hiện nút rồi bị từ chối, gây khó hiểu)."""
    clan_id = get_clan_id(request)
    is_admin = verify_admin_token(x_admin_token)
    can_award = False
    member_tag = verify_member_token(x_member_token)
    if member_tag:
        role = await _get_member_role(clan_id, member_tag)
        can_award = role in LEADER_ROLES
    return {"is_admin": is_admin, "can_award": can_award}


@router.get("/eligibility")
async def get_eligibility(request: Request):
    """Danh sách thành viên hiện tại kèm trạng thái đủ điều kiện nhận huy
    chương (✅ đủ điều kiện / 🔒 đang bị giới hạn, còn bao nhiêu mùa nữa)."""
    clan_id = get_clan_id(request)
    sb = get_supabase()
    tag = await get_tag_by_clan_id(clan_id)
    members = await get_clan_members_resilient(tag, clan_id=clan_id) if tag else []
    reset_count = _reset_count(sb)
    current_season_number = _current_season_number(sb, clan_id)

    last_award_by_tag = _latest_awards_in_cycle(
        _all_awards(sb, clan_id), current_season_number, reset_count)

    result = []
    awarded_this_season = 0
    for m in members:
        tag_ = m["tag"]
        last = last_award_by_tag.get(tag_)
        if not last:
            result.append({"player_tag": tag_, "player_name": m["name"], "eligible": True,
                            "remaining_seasons": 0, "last_award": None, "awarded_this_season": False})
            continue
        last_season_number = last.get("season_number") or 1
        remaining = _cycle_start(current_season_number, reset_count) + reset_count - current_season_number
        awarded_this_season_flag = last_season_number == current_season_number
        if awarded_this_season_flag:
            awarded_this_season += 1
        result.append({
            "player_tag": tag_, "player_name": m["name"],
            "eligible": False, "remaining_seasons": remaining,
            "last_award": {"season_number": last_season_number, "created_at": last["created_at"], "awarded_by": last.get("awarded_by")},
            "awarded_this_season": awarded_this_season_flag,
        })
    result.sort(key=lambda r: (r["eligible"] is False, -r["remaining_seasons"], r["player_name"]))
    return {
        "reset_cwl_count": reset_count,
        "current_season_number": current_season_number,
        "awarded_this_season": awarded_this_season,
        "members": result,
    }


@router.post("/award")
async def award_medal(request: Request, x_member_token: str | None = Header(default=None)):
    """Đồng thủ lĩnh đánh dấu 1 người ĐÃ được trao huy chương thật trong
    game — ghi lại số mùa hiện tại làm mốc xoay vòng."""
    clan_id = get_clan_id(request)
    actor_name = await _require_leader_member(clan_id, x_member_token)
    body = await request.json()
    player_tag = (body.get("player_tag") or "").strip()
    player_name = (body.get("player_name") or "").strip()
    note = (body.get("note") or "").strip() or None
    if not player_tag or not player_name:
        raise HTTPException(400, "Thiếu player_tag/player_name")

    sb = get_supabase()
    # Chuỗi season thô của CoC (nếu có) — chỉ để tham khảo, không dùng để tính toán
    raw_season = None
    try:
        from services.coc_api import get_cwl_group
        tag = await get_tag_by_clan_id(clan_id)
        group = await get_cwl_group(tag, clan_id=clan_id) if tag else {}
        raw_season = group.get("season")
    except Exception:
        pass

    season_number = _current_season_number(sb, clan_id)
    if player_tag in _latest_awards_in_cycle(_all_awards(sb, clan_id), season_number, _reset_count(sb)):
        raise HTTPException(409, "Thành viên đã nhận thưởng trong mùa này")
    row = {"clan_id": clan_id, "player_tag": player_tag, "player_name": player_name,
           "season": raw_season or f"season-{season_number}", "season_number": season_number,
           "awarded_by": actor_name, "note": note}
    sb.table("medal_reward_log").insert(row).execute()
    return {"ok": True}


@router.get("/history")
async def get_history(request: Request, limit: int = Query(50, le=200)):
    clan_id = get_clan_id(request)
    sb = get_supabase()
    res = (sb.table("medal_reward_log").select("*").eq("clan_id", clan_id)
           .order("created_at", desc=True).limit(limit).execute())
    return res.data or []


@router.delete("/history")
async def reset_history(request: Request,
                        scope: Literal["round", "season", "all"] = Query(...),
                        expected_round: int | None = Query(default=None, ge=1),
                        expected_reset_count: int | None = Query(default=None, ge=1),
                        _: bool = Depends(require_admin)):
    """Reset lịch sử trao thưởng của đúng clan; không đụng bảng CWL/War khác."""
    # Với thao tác xoá hàng loạt, bắt buộc chỉ rõ clan (không fallback clan 1).
    raw_clan_id = request.headers.get("X-Clan-ID", "")
    if not raw_clan_id.isdigit() or int(raw_clan_id) < 1:
        raise HTTPException(400, "Cần chỉ rõ clan cần reset")
    clan_id = int(raw_clan_id)
    sb = get_supabase()
    # Kiểm tra clan tồn tại trước khi ghi mốc reset.
    await get_tag_by_clan_id(clan_id)
    start = end = None
    if scope != "all":
        current_round = _current_season_number(sb, clan_id)
        reset_count = _reset_count(sb)
        if expected_round != current_round or expected_reset_count != reset_count:
            raise HTTPException(409, "Vòng hoặc cấu hình mùa đã thay đổi. Tải lại rồi thử lại.")
        start = current_round if scope == "round" else _cycle_start(current_round, reset_count)
        end = current_round if scope == "round" else start + reset_count - 1
    before = _award_count(sb, clan_id, start, end)
    query = sb.table("medal_reward_log").delete().eq("clan_id", clan_id)
    _filter_award_scope(query, start, end).execute()
    remaining = _award_count(sb, clan_id, start, end)
    if remaining != 0:
        raise HTTPException(409, f"Reset chưa hoàn tất: còn {remaining} lượt trao thưởng. Hãy thử lại.")
    if scope == "all":
        baseline = _completed_cwl_count(sb, clan_id)
        sb.table("settings").upsert({"key": _baseline_key(clan_id), "value": str(baseline)}).execute()
    current_round = _current_season_number(sb, clan_id)
    if scope == "all" and current_round != 1:
        raise HTTPException(409, "Mốc vòng thưởng chưa về 1. Hãy reset lại.")
    if _award_count(sb, clan_id, start, end) != 0:
        raise HTTPException(409, "Có lượt trao thưởng mới trong khi reset. Hãy thử lại.")
    return {"ok": True, "verified": True, "scope": scope, "clan_id": clan_id,
            "deleted": before, "remaining": 0, "current_season_number": current_round}


@router.delete("/history/{entry_id}")
async def delete_history_entry(entry_id: int, request: Request, _: bool = Depends(require_admin)):
    """Xoá 1 lần trao thưởng đã đánh dấu nhầm — CHỈ Admin — trả lại quyền
    xoay vòng cho người đó."""
    clan_id = get_clan_id(request)
    sb = get_supabase()
    sb.table("medal_reward_log").delete().eq("id", entry_id).eq("clan_id", clan_id).execute()
    return {"ok": True}


@router.get("/suggestions")
async def get_suggestions(request: Request, weeks: int = Query(8, le=26)):
    """Gợi ý ứng viên tiềm năng cho vòng thưởng hiện tại — CĂN CỨ CHÍNH là Danh
    vọng hiện có (thước đo toàn diện, tích luỹ nhiều tháng từ War/CWL/Donate/
    Raid/Clan Games...), CỘNG THÊM điểm phụ từ số lần lọt Top 5 'tốt' của Báo
    cáo tuần (War, Donate, Capital, Tấn công/Phòng thủ anh dũng, Coins) trong
    N tuần gần nhất để ưu tiên thêm cho ai đang lên phong độ. Tính LẠI TỪ ĐẦU
    mỗi lần gọi (không cache/không đợi lịch tuần) nên luôn phản ánh đúng hiện
    tại. KHÔNG gợi ý người đang bị giới hạn (vừa được thưởng, còn trong thời
    gian chờ khôi phục) và KHÔNG gợi ý người đã rời clan (dù server chưa tới
    hạn dọn tài khoản 7 ngày — họ không thể dự CWL mùa sau nữa)."""
    clan_id = get_clan_id(request)
    sb = get_supabase()

    reset_count = _reset_count(sb)
    current_season_number = _current_season_number(sb, clan_id)
    limited_tags = set(_latest_awards_in_cycle(
        _all_awards(sb, clan_id), current_season_number, reset_count))

    reports_res = (sb.table("weekly_report_log").select("report,created_at").eq("clan_id", clan_id)
                   .order("created_at", desc=True).limit(weeks).execute())
    POINTS = [5, 4, 3, 2, 1]
    score_by_tag: dict = {}
    for row in (reports_res.data or []):
        report = row.get("report") or {}
        for cat_key, cat in report.items():
            for i, e in enumerate((cat or {}).get("good", [])[:5]):
                tag_ = e.get("player_tag")
                if not tag_ or tag_ in limited_tags:
                    continue
                entry = score_by_tag.setdefault(tag_, {
                    "player_tag": tag_, "player_name": e.get("player_name"), "score": 0, "highlights": 0,
                    "category_counts": {}, "weeks": [],
                })
                entry["score"] += POINTS[i]
                entry["highlights"] += 1
                entry["category_counts"][cat_key] = entry["category_counts"].get(cat_key, 0) + 1
                entry["weeks"].append({"date": row.get("created_at"), "category": cat_key, "rank": i + 1, "value": e.get("value")})

    ranked_candidates = list(score_by_tag.values())

    # Danh vọng là thước đo TOÀN DIỆN nhất (tích luỹ từ War/CWL/Donate/Raid/
    # Clan Games suốt nhiều tháng), nên giờ là CĂN CỨ CHÍNH để xếp hạng gợi ý
    # — không quy đổi nhỏ đi (chia 10) như trước nữa, cộng THẲNG vào điểm.
    # Điểm nổi bật tuần (weekly_score) chỉ còn vai trò PHỤ — cộng thêm chút
    # ưu tiên cho ai đang lên phong độ gần đây, không lấn át được Danh vọng.
    # Người có Danh vọng cao nhưng chưa lọt Top 5 tuần nào vẫn được xét đầy
    # đủ (không chỉ dựa vào Báo cáo tuần).
    from services.reputation import get_all_totals
    rep_totals = get_all_totals(sb, clan_id)
    by_tag = {e["player_tag"]: e for e in ranked_candidates}
    for e in by_tag.values():
        e["weekly_score"] = e["score"]  # giữ lại điểm nổi bật tuần riêng để hiện trong chi tiết
    for tag_, info in rep_totals.items():
        if tag_ in limited_tags or info["total"] <= 0:
            continue
        if tag_ not in by_tag:
            by_tag[tag_] = {"player_tag": tag_, "player_name": info["player_name"], "score": 0, "weekly_score": 0, "highlights": 0, "category_counts": {}, "weeks": []}
        by_tag[tag_]["reputation"] = info["total"]
    for e in by_tag.values():
        e["score"] = e.get("reputation", 0) + e["weekly_score"]

    # Cùng nguồn thành viên và điều kiện với /eligibility. Ai chưa có điểm
    # vẫn đủ điều kiện, xếp sau người có điểm; không cắt danh sách ở 30.
    tag = await get_tag_by_clan_id(clan_id)
    members = await get_clan_members_resilient(tag, clan_id=clan_id) if tag else []
    eligible = {m["tag"]: m for m in members if m["tag"] not in limited_tags}
    by_tag = {t: e for t, e in by_tag.items() if t in eligible}
    for t, m in eligible.items():
        e = by_tag.setdefault(t, {"player_tag": t, "score": 0, "weekly_score": 0,
                                  "highlights": 0, "category_counts": {}, "weeks": []})
        e["player_name"] = m["name"]
        e["reputation"] = rep_totals.get(t, {}).get("total", 0)
        e["score"] = e["reputation"] + e["weekly_score"]
    ranked = sorted(by_tag.values(), key=lambda e: (-e["score"], e["player_name"], e["player_tag"]))
    return {"weeks_considered": len(reports_res.data or []), "candidates": ranked,
            "current_season_number": current_season_number}
