# solar

- `solar` is one dark blue-black sheet lying 6 cm above the main roof, along its slope. `side` is the wall under the slope, `u` and `w` run along that wall, `in_m` is how far the panel's lower edge stands behind the wall and `depth_m` how far it runs up the slope, both in plan. It has no `v` or `h`: the roof gives its height.
- Where the roof model has no slope under it (a flat roof, the top cap, a crease or ridge under the middle of the sheet), the part is dropped and listed as `solar_no_slope`.
- A panel counts as nothing about the windows of its wall: see [window](window.md).
