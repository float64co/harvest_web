"""Monochrome day/night world map as SVG."""
import json
import math
from pathlib import Path


def xy(lon, lat):
    """Equirectangular: 1 SVG unit = 1 degree, origin top-left."""
    return f"{lon + 180:.2f},{90 - lat:.2f}"


def load_land():
    data = json.loads((Path(__file__).parent / "land.geojson").read_text())
    return "".join(
        "M" + "L".join(xy(*pt) for pt in ring) + "Z"
        for feature in data["features"]
        for ring in feature["geometry"]["coordinates"]
    )


def load_borders():
    """Land borders between countries, as open lines."""
    data = json.loads((Path(__file__).parent / "borders.geojson").read_text())
    lines = []
    for feature in data["features"]:
        geometry = feature["geometry"]
        if geometry["type"] == "LineString":
            lines.append(geometry["coordinates"])
        else:  # MultiLineString
            lines.extend(geometry["coordinates"])
    return "".join("M" + "L".join(xy(*pt) for pt in line) for line in lines)


LAND = load_land()
BORDERS = load_borders()


def subsolar_point(when):
    """(lat, lon) in degrees where the sun is overhead (low-precision almanac)."""
    d = when.timestamp() / 86400 - 10957.5  # days since J2000.0
    g = math.radians(357.529 + 0.98560028 * d)
    q = 280.459 + 0.98564736 * d
    ecl = math.radians(q + 1.915 * math.sin(g) + 0.020 * math.sin(2 * g))
    obl = math.radians(23.439 - 0.00000036 * d)
    ra = math.degrees(math.atan2(math.cos(obl) * math.sin(ecl), math.cos(ecl)))
    dec = math.degrees(math.asin(math.sin(obl) * math.sin(ecl)))
    gmst = 280.46061837 + 360.98564736629 * d
    return dec, (ra - gmst + 180) % 360 - 180


def shade_path(sun_lat, sun_lon, altitude, steps=720):
    """SVG path covering everywhere the sun is below `altitude` degrees (<= 0)."""
    # That region is a spherical cap centred on the antisolar point.
    lat0 = -sun_lat
    if abs(lat0) < 0.01:  # exact equinox is degenerate in this projection
        lat0 = 0.01
    lon0 = sun_lon % 360 - 180
    radius = 90 + altitude
    p0, r = math.radians(lat0), math.radians(radius)

    pts = []
    for i in range(steps):
        b = 2 * math.pi * i / steps
        s = math.sin(p0) * math.cos(r) + math.cos(p0) * math.sin(r) * math.cos(b)
        lat = math.asin(max(-1.0, min(1.0, s)))
        dlon = math.atan2(math.sin(b) * math.sin(r) * math.cos(p0),
                          math.cos(r) - math.sin(p0) * s)
        pts.append((lon0 + math.degrees(dlon), math.degrees(lat)))

    if radius > 90 - abs(lat0):  # cap holds a pole: close along that edge
        pts = sorted(((lon + 180) % 360 - 180, lat) for lon, lat in pts)
        first, last = pts[0], pts[-1]
        pts = [(last[0] - 360, last[1]), *pts, (first[0] + 360, first[1])]
        pole = math.copysign(90, lat0)
        pts += [(pts[-1][0], pole), (pts[0][0], pole)]
        shifts = (0,)
    else:  # closed loop: repeat so it wraps across the antimeridian
        shifts = (-360, 0, 360)

    return "".join(
        "M" + "L".join(xy(lon + k, lat) for lon, lat in pts) + "Z" for k in shifts
    )


def shade_paths(when):
    """The parts that move: day's edge, then civil, nautical, astronomical dark."""
    lat, lon = subsolar_point(when)
    return [shade_path(lat, lon, alt) for alt in (0, -6, -12, -18)]


def render_svg(when):
    # Stacked translucent layers.
    shades = "".join(
        f'<path class="shade" d="{d}" fill="#000" fill-opacity="0.25"/>'
        for d in shade_paths(when)
    )
    grid = "".join(f"M{x},0V180" for x in range(30, 360, 30))
    grid += "".join(f"M0,{y}H360" for y in range(30, 180, 30))
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 180" '
        'width="1440" height="720" preserveAspectRatio="none">'
        "<title>Day and night</title>"
        '<rect width="360" height="180" fill="#8a8a8a"/>'
        f'<path d="{LAND}" fill="#d0d0d0"/>'
        f'<path d="{BORDERS}" fill="none" stroke="#666" stroke-width="0.15" '
        'stroke-linejoin="round"/>'
        f'<path d="{grid}" stroke="#fff" stroke-opacity="0.2" stroke-width="0.2"/>'
        f"{shades}"
        "</svg>"
    )
