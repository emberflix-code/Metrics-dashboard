"""Puts the month's Bookings / SPS (Paid and Total) into the report, after _build_alloy_month_xlsx.py.

  python _apply_paid.py <_alloy_month_paid.ts output> <report>.payload.json [<report>.xlsx]

Rewrites the payload (and the xlsx) in place; the files as they were are kept next to them as *_before_paid.*, and a
re-run always starts from those, so it can be repeated.
Counts are the dashboard's (one per person per month, staff entries left out, Paid = came from our own campaigns).
CPB - Paid ads = spend / Bookings - Paid. Offers: a paid person goes to the offer named in their campaign; the rest (no
campaign recorded, or one that isn't an offer this month) are split across the location's offers by lead share.
A location without a GHL count keeps the builder's number as Total (e.g. entered by hand), with Paid = N/A.
"""
import calendar, json, os, re, shutil, sys

paid_f, pay_f = sys.argv[1], sys.argv[2]
xlsx_f = sys.argv[3] if len(sys.argv) > 3 else None


def fresh(f):
    root, ext = (f[: -len(".payload.json")], ".payload.json") if f.endswith(".payload.json") else os.path.splitext(f)
    b = f"{root}_before_paid{ext}"
    if not os.path.exists(b):
        shutil.copy(f, b)
    return b


D = json.load(open(paid_f, encoding="utf-8"))
P = json.load(open(fresh(pay_f), encoding="utf-8"))
assert D["month"] == P["month"], f"month differs: {D['month']} vs {P['month']}"
r2 = lambda x: round(x * 100) / 100
key = lambda e: re.sub(r"\s+", " ", e["name"].strip().lower())
ours = lambda e: bool(e.get("campaign") or e.get("adLead"))
missing = [r["label"] for r in P["locations"] if r["label"] not in D["rows"]]
assert not missing, f"locations not in the paid pull: {missing}"


def people(entries):
    g = {}
    for e in entries:
        g.setdefault(key(e), []).append(e)
    return g


def split_int(total, weights):
    s = sum(weights)
    if not total or s <= 0:
        return [0] * len(weights)
    raw = [total * w / s for w in weights]
    out = [int(x) for x in raw]
    for i in sorted(range(len(raw)), key=lambda i: raw[i] - out[i], reverse=True)[: total - sum(out)]:
        out[i] += 1
    return out


# locations
P["bookingDetails"], P["spsDetails"], no_count = {}, {}, []
for r in P["locations"]:
    d = D["rows"][r["label"]]
    counted = d.get("bookings") is not None
    if counted:
        r.update({k: d[k] for k in ("bookings", "bookingsPaid", "bookingsPaidFromMonthLeads")})
        P["bookingDetails"][r["label"]] = d["bookingDetails"]
        g = people(d["bookingDetails"])
        assert (sum(any(ours(e) for e in es) for es in g.values()), len(g)) == (r["bookingsPaid"], r["bookings"]), f"{r['label']}: list and count differ"
    else:
        r.update(bookingsPaid=None, bookingsPaidFromMonthLeads=None)
        no_count.append(f"{r['label']} ({d['status']}; Total {r['bookings']})")
    r["cpb"] = r2(r["spend"] / r["bookingsPaid"]) if r["bookingsPaid"] else None
    r["spsPaid"], r["spsTotal"] = d.get("spsPaid"), d.get("spsTotal")
    if r["spsTotal"] is not None:
        P["spsDetails"][r["label"]] = d["spsDetails"]
        g = people(d["spsDetails"])
        assert (sum(any(ours(e) for e in es) for es in g.values()), len(g)) == (r["spsPaid"], r["spsTotal"]), f"{r['label']}: SPS list and count differ"
    if P.get("locationDetails", {}).get(r["label"]):
        P["locationDetails"][r["label"]]["row"].update({k: r[k] for k in ("bookings", "bookingsPaid", "bookingsPaidFromMonthLeads", "cpb", "spsPaid", "spsTotal")})
L = P["locations"]


def total(k):
    xs = [x[k] for x in L if x.get(k) is not None]
    return sum(xs) if xs else None


T = P["locationsTotal"]
T.update({k: total(k) for k in ("bookings", "bookingsPaid", "spsPaid", "spsTotal")})
T["cpb"] = r2(sum(x["spend"] for x in L if x["bookingsPaid"] is not None) / T["bookingsPaid"]) if T["bookingsPaid"] else None
P["overview"].update(bookings=T["bookings"], cpb=T["cpb"])
P["bookingCountRule"], P["paidRule"] = "person-month", "our-campaign"

# offers
direct_n = shared_n = 0
by_label = {r["label"]: r for r in L}
agg = {}
for label, d in P.get("locationDetails", {}).items():
    row, offers = by_label[label], d["offers"]
    if row["bookingsPaid"] is None or not offers:
        new = [{**o, "bookings": None, "bookingsPaid": None, "cpb": None} for o in offers]
    else:
        direct, rest = {o["label"]: 0 for o in offers}, 0
        for es in people(P["bookingDetails"][label]).values():
            if not any(ours(e) for e in es):
                continue
            hits = [n for e in es for n in sorted((n for n in direct if n.lower() in (e.get("campaign") or "").lower()), key=len, reverse=True)[:1]]
            if hits:
                direct[hits[0]] += 1
            else:
                rest += 1
        weights = [o["leads"] or 0 for o in offers]
        share = split_int(rest, weights if sum(weights) else [o["spend"] for o in offers])
        direct_n += sum(direct.values()); shared_n += rest
        new = []
        for o, s in zip(offers, share):
            n = direct[o["label"]] + s
            new.append({**o, "bookings": None, "bookingsPaid": n, "cpb": r2(o["spend"] / n) if n else None})
        assert sum(o["bookingsPaid"] for o in new) == row["bookingsPaid"], f"{label}: offers don't add up to its paid bookings"
    d["offers"] = new
    for o in new:
        a = agg.setdefault(o["label"], {"spend": 0.0, "reach": 0, "impressions": 0, "linkClicks": 0, "leads": 0, "paid": 0, "paidSpend": 0.0, "hasPaid": False, "locs": []})
        for k in ("spend", "reach", "impressions", "linkClicks"):
            a[k] += o[k]
        a["leads"] += o["leads"] or 0
        if o["bookingsPaid"] is not None:
            a["paid"] += o["bookingsPaid"]; a["paidSpend"] += o["spend"]; a["hasPaid"] = True
        a["locs"].append({**o, "label": label})


def offer_row(label, a):
    return {"label": label, "spend": r2(a["spend"]), "reach": a["reach"], "impressions": a["impressions"], "linkClicks": a["linkClicks"],
            "ctr": r2(a["linkClicks"] / a["impressions"] * 100) if a["impressions"] else None, "leads": a["leads"],
            "cpl": r2(a["spend"] / a["leads"]) if a["leads"] else None, "bookings": None, "bookingsPaid": a["paid"] if a["hasPaid"] else None,
            "cpb": r2(a["paidSpend"] / a["paid"]) if a["paid"] else None}


if agg:
    P["offers"] = sorted((offer_row(n, a) for n, a in agg.items()), key=lambda x: -x["spend"])
    P["offersTotal"] = offer_row("Total", {**{k: sum(a[k] for a in agg.values()) for k in ("spend", "reach", "impressions", "linkClicks", "leads", "paid", "paidSpend")}, "hasPaid": True})
    P["offerDetails"] = {o["label"]: {"row": o, "locations": sorted(agg[o["label"]]["locs"], key=lambda x: -x["spend"])} for o in P["offers"]}
NOTE = ("Bookings: people with an appointment on the location's GoHighLevel booking calendar in the month, each person counted once, staff entries left out. "
        "Paid = came from one of our own ad campaigns; Total also includes organic, website and QR-code bookings. In the offer breakdown, each paid booking counts "
        "for the offer named in its campaign; the rest are split across that location's offers by lead share. CPB - Paid ads = spend / Bookings - Paid.").replace(" - Paid", " – Paid")
P["notes"] = [n for n in P.get("notes", []) if not n.startswith("Bookings:")] + [NOTE]
json.dump(P, open(pay_f, "w", encoding="utf-8"), indent=1)

print(f"{P['month']}: bookings paid {T['bookingsPaid']} / total {T['bookings']} | CPB – Paid ads {T['cpb']} | SPS paid {T['spsPaid']} / total {T['spsTotal']} | offers: {direct_n} by campaign, {shared_n} by lead share")
if no_count:
    print("NO GHL COUNT (Paid shows N/A):", "; ".join(no_count))
early = [r["label"] for r in L if D["rows"][r["label"]].get("copiedTo", "9999") <= f"{P['month']}-{calendar.monthrange(*map(int, P['month'].split('-')))[1]}"]
if early:
    print(f"DON'T PUBLISH YET, GHL copy is older than the end of the month for {len(early)} locations:", "; ".join(early[:8]))
zero = [f"{r['label']} ({r['leads']} leads)" for r in L if r["bookings"] == 0 and (r["leads"] or 0) >= 3]
if zero:
    print("CHECK, leads but 0 bookings (wrong or SPS-only calendar on the dashboard?):", "; ".join(zero))
odd = {}
for label, es in P["bookingDetails"].items():
    for n, g in people(es).items():
        if len({e["date"] for e in g}) >= 5:
            odd[f"{label}: {g[0]['name']}"] = len(g)
if odd:
    print("CHECK, same name on 5+ dates (an event title read as a person?):", odd)
over = [f"{r['label']} {r['bookingsPaidFromMonthLeads']}/{r['leads']}" for r in L if r["leads"] and (r["bookingsPaidFromMonthLeads"] or 0) > r["leads"]]
if over:
    print("CHECK, more paid bookings from this month's leads than leads on the sheet:", over)

if xlsx_f:
    from copy import copy
    import openpyxl
    wb = openpyxl.load_workbook(fresh(xlsx_f))
    ws = next(s for s in wb.worksheets if s["A1"].value == "Location")
    col = {c.value: c.column for c in ws[1] if c.value}
    find = lambda start: next(v for k, v in col.items() if str(k).startswith(start))
    cB, cS, cN, cX, cC, cW = find("Bookings"), find("Showed"), find("No-shows"), find("Cancelled"), find("Cost per booking"), find("Booking notes")
    cT = ws.max_column + 1  # Bookings - Total, SPS - Paid, SPS - Total go at the end, so no formula moves
    rank = {"showed": 4, "noshow": 3, "invalid": 1, "cancelled": 0}
    for c in (cT, cT + 1, cT + 2):
        for i in range(1, ws.max_row + 1):
            for a in ("font", "fill", "border", "alignment", "number_format"):
                setattr(ws.cell(i, c), a, copy(getattr(ws.cell(i, cB), a)))
        ws.column_dimensions[openpyxl.utils.get_column_letter(c)].width = 14
    for c, t in ((cB, "Bookings – Paid"), (cX, "Cancelled / invalid (included)"), (cC, "CPB – Paid ads"), (cT, "Bookings – Total"), (cT + 1, "SPS – Paid"), (cT + 2, "SPS – Total")):
        ws.cell(1, c).value = t
    done, tot_row = 0, None
    for i in range(2, ws.max_row + 1):
        n = ws.cell(i, 1).value
        if n in by_label:
            r = by_label[n]
            best = [max((e["status"] for e in g), key=lambda s: rank.get(s, 2)) for g in people(P["bookingDetails"].get(n, [])).values()]
            has = r["bookingsPaid"] is not None
            for c, v in ((cB, r["bookingsPaid"]), (cS, best.count("showed") if has else None), (cN, best.count("noshow") if has else None),
                         (cX, best.count("cancelled") + best.count("invalid") if has else None), (cT, r["bookings"]),
                         (cT + 1, r["spsPaid"] if r["spsTotal"] is not None else "N/A"), (cT + 2, r["spsTotal"] if r["spsTotal"] is not None else "N/A")):
                ws.cell(i, c).value = v
            ws.cell(i, cW).value = (f"{r['bookings']} people booked (each counted once for the month, staff entries left out, cancelled included); {r['bookingsPaid']} came from our own ad "
                                    f"campaigns; {r['bookingsPaidFromMonthLeads']} of those became leads this month.") if has else f"No GoHighLevel count: {D['rows'][n]['status']}."
            done += 1
        elif n and str(n).lower().startswith("total"):
            tot_row = i
    assert done == len(L) and tot_row, f"xlsx rows updated {done} of {len(L)}, total row {tot_row}"
    L_ = openpyxl.utils.get_column_letter
    for c in (cT, cT + 1, cT + 2):
        ws.cell(tot_row, c).value = f"=SUM({L_(c)}2:{L_(c)}{tot_row - 1})"
    s = wb["Summary"]
    for row in s.iter_rows():
        v = str(row[0].value or "")
        if v.startswith("Bookings") and len(v) > 200:
            row[0].value = NOTE + " SPS – Paid / Total use the same rule on Starting Point Session appointments; N/A = no SPS recorded. Calendar count = every appointment on that calendar, minus staff block-offs, still including cancelled ones and repeats."
        elif v.startswith("Bookings"):
            row[0].value = "Bookings – Paid"
        elif v.startswith("Cost per booking"):
            row[0].value = "CPB – Paid ads (locations with booking data)"
    if "Booking audit" in wb.sheetnames:  # lists tag-based counting, which no longer decides the numbers
        a = wb["Booking audit"]; c0 = a.max_column + 2
        a.cell(1, c0).value = "Reference only: 'counted' here is tag-based. The report's Bookings – Paid / Total follow the rule in Summary."
    wb.save(xlsx_f)
    print(f"xlsx: {done} rows updated. Recalculate it in Excel before using it.")
