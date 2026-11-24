"""Work back from a hard stop: latest start time per item size, merge-by and wrap-up times.

usage: python stop_math.py --stop 05:00 --item M=3h12 --item S=2h15 --ci <measured> [--fix 30m] [--cleanup 20m] [--now 21:30]

wrap-up block = ci + fix + cleanup. --ci is required: the measured time of the last gate that runs before the stop
                (CI wait under ci=github-actions, the local landing gate under ci=off; 0m only when no gate runs).
                Add --fix (red-fix round plus a second gate wait) when the gate was red recently.
                Everything must be merged by (stop - wrap-up). Cleanup defaults to 12m.
latest start for size X = merged_by - duration(X).
Without --item the sizes are the owner's 2026-10-07 numbers (M=3h12, S=2h15); pass the project's own for any other.
Durations: 90m, 1h30, 3h12, 2.5h. Times are local HH:MM, H:MM, 5pm or 5:30am; a stop earlier than --now is taken as
tomorrow, and a warning says so when that is more than 20 hours away (a stop typed in the wrong half of the day).
Bad input prints one line to stderr and exits 2.
"""
import argparse
import datetime as dt
import re
import sys


MAX_ROLLOVER = dt.timedelta(hours=20)
OWNER_DEFAULT_ITEMS = ["M=3h12", "S=2h15"]  # the owner's 2026-10-07 numbers


def bad_input(message):
    print(f"stop_math: {message}", file=sys.stderr)
    sys.exit(2)


def dur(text):
    text = text.strip().lower()
    m = re.fullmatch(r"(?:(\d+(?:\.\d+)?)h)?(\d+)?m?", text)
    if not m or not (m.group(1) or m.group(2)):
        bad_input(f"bad duration: {text!r} (examples: 90m, 1h30, 2.5h)")
    hours = float(m.group(1) or 0)
    minutes = int(m.group(2) or 0)
    return dt.timedelta(hours=hours, minutes=minutes)


def clock(text, base):
    m = re.fullmatch(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", text.strip().lower())
    if not m:
        bad_input(f"bad time {text!r} (examples: 05:00, 5:30, 5pm, 5:30am)")
    h, minute, half = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if half and not 1 <= h <= 12:
        bad_input(f"bad time {text!r}: with am or pm the hour is 1 to 12")
    if half == "pm" and h != 12:
        h += 12
    if half == "am" and h == 12:
        h = 0
    if not (0 <= h <= 23 and 0 <= minute <= 59):
        bad_input(f"bad time {text!r}")
    return base.replace(hour=h, minute=minute, second=0, microsecond=0)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--stop", required=True)
    p.add_argument("--item", action="append", default=[], help="SIZE=duration, longest observed")
    p.add_argument("--ci", required=True, help="measured time of the last gate before the stop (CI, or the local landing gate under ci=off)")
    p.add_argument("--fix", default="0m", help="extra buffer to fix a red CI and push again (add one when CI was red recently)")
    p.add_argument("--cleanup", default="12m")
    p.add_argument("--now")
    a = p.parse_args()

    now = dt.datetime.now()
    if a.now:
        now = clock(a.now, now)
    stop = clock(a.stop, now)
    rolled = stop <= now
    if rolled:
        stop += dt.timedelta(days=1)
    wrap = dur(a.ci) + dur(a.fix) + dur(a.cleanup)
    merged_by = stop - wrap
    fmt = "%a %H:%M"
    print(f"now        {now:{fmt}}")
    print(f"hard stop  {stop:{fmt}}  ({(stop - now)} from now)")
    if rolled and stop - now > MAX_ROLLOVER:
        print(f"WARNING    {a.stop} is already past, so the stop is taken as tomorrow, {stop - now} away: check the time")
    print(f"merged by  {merged_by:{fmt}}  (wrap-up block {wrap}: CI {a.ci} + fix {a.fix} + cleanup {a.cleanup})")
    if not a.item:
        print("sizes      none given: the owner's 2026-10-07 numbers (M=3h12, S=2h15)")
    for spec in a.item or OWNER_DEFAULT_ITEMS:
        size, _, d = spec.partition("=")
        last = merged_by - dur(d)
        state = "PAST - do not start" if last <= now else f"{last - now} left"
        print(f"last new {size:<3} {last:{fmt}}  ({state})")


if __name__ == "__main__":
    main()
