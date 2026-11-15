"""Work back from a hard stop: latest start time per item size, merge-by and wrap-up times.

usage: python stop_math.py --stop 05:00 --item M=3h12 --item S=2h15 --ci 48m [--fix 30m] [--cleanup 20m] [--now 21:30]

wrap-up block = ci + fix + cleanup (defaults 48m + 0m + 12m = 1 h, the 2026-10-07 budget). Add --fix (red-fix round
                plus a second CI wait) when CI was red recently. Everything must be merged by (stop - wrap-up).
latest start for size X = merged_by - duration(X).
Durations: 90m, 1h30, 3h12, 2.5h. Times are local HH:MM; a stop earlier than --now is taken as tomorrow.
"""
import argparse
import datetime as dt
import re


def dur(text):
    text = text.strip().lower()
    m = re.fullmatch(r"(?:(\d+(?:\.\d+)?)h)?(\d+)?m?", text)
    if not m or not (m.group(1) or m.group(2)):
        raise SystemExit(f"bad duration: {text}")
    hours = float(m.group(1) or 0)
    minutes = int(m.group(2) or 0)
    return dt.timedelta(hours=hours, minutes=minutes)


def clock(text, base):
    h, m = map(int, text.split(":"))
    return base.replace(hour=h, minute=m, second=0, microsecond=0)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--stop", required=True)
    p.add_argument("--item", action="append", default=[], help="SIZE=duration, longest observed")
    p.add_argument("--ci", default="48m")
    p.add_argument("--fix", default="0m", help="extra buffer to fix a red CI and push again (add one when CI was red recently)")
    p.add_argument("--cleanup", default="12m")
    p.add_argument("--now")
    a = p.parse_args()

    now = dt.datetime.now()
    if a.now:
        now = clock(a.now, now)
    stop = clock(a.stop, now)
    if stop <= now:
        stop += dt.timedelta(days=1)
    wrap = dur(a.ci) + dur(a.fix) + dur(a.cleanup)
    merged_by = stop - wrap
    fmt = "%a %H:%M"
    print(f"now        {now:{fmt}}")
    print(f"hard stop  {stop:{fmt}}  ({(stop - now)} from now)")
    print(f"merged by  {merged_by:{fmt}}  (wrap-up block {wrap}: CI {a.ci} + fix {a.fix} + cleanup {a.cleanup})")
    for spec in a.item or ["M=3h12", "S=2h15"]:
        size, _, d = spec.partition("=")
        last = merged_by - dur(d)
        state = "PAST - do not start" if last <= now else f"{last - now} left"
        print(f"last new {size:<3} {last:{fmt}}  ({state})")


if __name__ == "__main__":
    main()
