"""Space station and amateur satellite positions from AMSAT's Keplerian elements.

The elements are fetched only when someone is looking at a satellite layer, kept
in ~/.cache/harvest_web, and reused if AMSAT cannot be reached.
"""
import math
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sgp4.api import Satrec, jday

SOURCE = "https://www.amsat.org/tle/dailytle.txt"
CACHE = Path.home() / ".cache" / "harvest_web" / "amsat.txt"
REFRESH_SECONDS = 6 * 3600  # AMSAT updates the file daily
RETRY_SECONDS = 15 * 60
ISS = 25544
TRACK_PAST_MINUTES = 10
TRACK_MAX_MINUTES = 180  # high orbits would otherwise need a day or more
TRACK_POINTS = 180

_lock = threading.Lock()
_satellites = {}  # id -> (name, Satrec)
_fetched = None   # when the file in use was downloaded
_tried = 0.0
version = 0       # goes up each time the elements change
error = ""


def _parse(text):
    lines = [line.rstrip() for line in text.splitlines() if line.strip()]
    found = {}
    for name, one, two in zip(lines, lines[1:], lines[2:]):
        if one.startswith("1 ") and two.startswith("2 "):
            try:
                satellite = Satrec.twoline2rv(one, two)
            except ValueError:
                continue
            found[satellite.satnum] = (name.strip(), satellite)
    return found


def _use(text, fetched):
    global _satellites, _fetched, version
    found = _parse(text)
    if not found:
        raise ValueError("no orbital elements in the file")
    _satellites, _fetched = found, fetched
    version += 1


def due():
    age = time.time() - _fetched if _fetched else math.inf
    return age > REFRESH_SECONDS and time.time() - _tried > RETRY_SECONDS


def refresh():
    """Load or update the elements. Blocks, so call it from a worker thread."""
    global _tried, error
    with _lock:
        if not _satellites and CACHE.exists():
            try:
                _use(CACHE.read_text(), CACHE.stat().st_mtime)
            except (OSError, ValueError):
                pass
        if not due():
            return
        _tried = time.time()
        try:
            request = urllib.request.Request(SOURCE, headers={"User-Agent": "satellite-map"})
            with urllib.request.urlopen(request, timeout=30) as reply:
                text = reply.read(2_000_000).decode("ascii", errors="replace")
            _use(text, time.time())
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_text(text)
            error = ""
        except (OSError, ValueError) as failed:
            error = f"Could not update the orbital elements: {failed}"


def catalog():
    """What there is to show, and how old it is."""
    return {
        "satellites": sorted(({"id": number, "name": name}
                              for number, (name, _) in _satellites.items()),
                             key=lambda s: s["name"].lower()),
        "fetched": (datetime.fromtimestamp(_fetched, timezone.utc).isoformat()
                    if _fetched else None),
        "error": error,
    }


def ids(iss, amateur):
    return [n for n in _satellites if (iss if n == ISS else amateur)]


def _geodetic(satellite, when):
    """(longitude, latitude, altitude in km) under the satellite, or None."""
    day, fraction = jday(when.year, when.month, when.day, when.hour, when.minute,
                         when.second + when.microsecond / 1e6)
    failed, position, _ = satellite.sgp4(day, fraction)
    if failed:
        return None
    x, y, z = position  # km, in the TEME frame
    d = day - 2451545.0 + fraction
    sidereal = math.radians((280.46061837 + 360.98564736629 * d) % 360)
    longitude = (math.degrees(math.atan2(y, x) - sidereal) + 180) % 360 - 180
    # WGS84 latitude and height
    radius, flattening = 6378.137, 1 / 298.257223563
    e2 = flattening * (2 - flattening)
    p = math.hypot(x, y)
    latitude = math.atan2(z, p * (1 - e2))
    for _ in range(4):
        n = radius / math.sqrt(1 - e2 * math.sin(latitude) ** 2)
        latitude = math.atan2(z + e2 * n * math.sin(latitude), p)
    n = radius / math.sqrt(1 - e2 * math.sin(latitude) ** 2)
    altitude = p * math.cos(latitude) + z * math.sin(latitude) - radius ** 2 / n
    return round(longitude, 2), round(math.degrees(latitude), 2), round(altitude)


def positions(wanted, when):
    found = {}
    for number in wanted:
        if number in _satellites:
            point = _geodetic(_satellites[number][1], when)
            if point:
                found[number] = point
    return found


def track(number, when):
    """Ground track: a little of the past, then about one orbit ahead."""
    if number not in _satellites:
        return []
    satellite = _satellites[number][1]
    period = 2 * math.pi / satellite.no_kozai  # minutes
    start = -TRACK_PAST_MINUTES
    span = min(period, TRACK_MAX_MINUTES) - start
    points = []
    for step in range(TRACK_POINTS + 1):
        minutes = start + span * step / TRACK_POINTS
        point = _geodetic(satellite, when + timedelta(minutes=minutes))
        if point:
            points.append(point[:2])
    return points
