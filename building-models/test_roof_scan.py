import numpy as np
from roof_scan import read_building

RING = [[-3, -5], [3, -5], [3, 5], [-3, 5], [-3, -5]]


def grid(f, ring_x=2.5, ring_y=4.5, step=0.5):
    xs, ys = np.meshgrid(np.arange(-ring_x, ring_x + 1e-9, step), np.arange(-ring_y, ring_y + 1e-9, step))
    x, y = xs.ravel(), ys.ravel()
    return np.c_[x, y, f(x, y), np.full(len(x), 6.0)]


def ground():
    g = np.array([[x, y, 50.0, 2.0] for x in (-5, 5) for y in range(-7, 8, 2)])
    return g


def test_gable_low_pitch_and_base():
    roof = grid(lambda x, y: 59.0 - 0.22 * abs(x) + 0 * y)
    p = read_building({"id": "b", "ring": RING, "lonlat": [0, 0]}, np.r_[roof, ground()])["properties"]
    assert p["form"] == "gable" and p["ridge_bearing_deg"] in (0.0, 180.0)
    assert p["base_elevation_m"] == 50.0


def test_hip_stays_estimated():
    ring = [[-3, -6], [3, -6], [3, 6], [-3, 6], [-3, -6]]
    roof = grid(lambda x, y: 6.0 - 0.5 * np.maximum(abs(x), np.maximum(abs(y) - 3.0, 0.0)), 2.7, 5.7, 0.35)
    roof[:, 2] += 50.0
    g = np.array([[x, y, 50.0, 2.0] for x in (-5, 5) for y in range(-8, 9, 2)])
    p = read_building({"id": "b", "ring": ring, "lonlat": [0, 0]}, np.r_[roof, g])["properties"]
    assert "form" not in p and "ridge_bearing_deg" not in p
    assert p["base_elevation_m"] == 50.0


RING2 = [[-5, -6], [5, -6], [5, 6], [-5, 6], [-5, -6]]
XY = np.array([[x, y] for x in np.arange(-4.75, 5, 0.5) for y in np.arange(-5.75, 6, 0.5)])
GROUND = np.array([[x, y, 50.0, 2.0] for x in (-7, 7) for y in range(-8, 9, 2)])


def read(z, ground_pts=GROUND):
    roof = np.c_[XY, z(XY[:, 0], XY[:, 1]) + 50.0, np.full(len(XY), 6)]
    return read_building({"id": "b1", "ring": RING2, "lonlat": [0.0, 0.0]}, np.r_[roof, ground_pts])


def test_gable_ridge_north_south():
    p = read(lambda x, y: 6 - 0.5 * abs(x))["properties"]
    assert p["form"] == "gable" and p["ridge_bearing_deg"] in (0.0, 180.0)
    assert p["top_elevation_m"] > p["eave_elevation_m"]


def test_gable_ridge_east_west():
    p = read(lambda x, y: 6 - 0.5 * abs(y))["properties"]
    assert p["form"] == "gable" and abs(p["ridge_bearing_deg"] - 90) < 1


def test_flat_roof_has_no_ridge():
    p = read(lambda x, y: np.full(len(x), 5.0))["properties"]
    assert p["form"] == "flat" and "ridge_bearing_deg" not in p


def test_hip_is_left_estimated_but_still_has_heights():
    p = read(lambda x, y: 6 - 0.5 * np.maximum(abs(x), abs(y)))["properties"]
    assert "form" not in p and "ridge_bearing_deg" not in p
    assert "top_elevation_m" in p and p["base_elevation_m"] == 50.0


def test_no_ground_means_no_elevations():
    p = read(lambda x, y: 6 - 0.5 * abs(x), ground_pts=np.empty((0, 4)))["properties"]
    assert p["form"] == "gable"
    assert not {"top_elevation_m", "eave_elevation_m", "base_elevation_m"} & set(p)


def test_too_few_points_reads_nothing():
    roof = np.c_[XY, np.full(len(XY), 5.0), np.full(len(XY), 6)][:10]
    assert read_building({"id": "b1", "ring": RING2, "lonlat": [0, 0]}, roof) is None
