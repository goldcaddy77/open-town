# bay

- `bay`: `u`, `v`, `w`, `h` give the opening on the wall, `depth_m` how far it stands out. `form` is `square` (a box), `canted` (sides at 45 degrees, narrower where the bay is) or `round` (a bow of six facets). Faces are in the wall finish, the top in the roof finish.
- A `window`, `light`, `number_plate` or `fixture` whose middle lies within a bay's width and height sits on the bay's face: the facet its middle lies on. `w` is metres along the face. A part that crosses a facet corner is refused (`<kind>_spans_corner`). A square bay's side faces have no width along `u` and take no parts.
