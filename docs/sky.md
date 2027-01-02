# The sky

The walk view draws a photographed sky when the town has a `sky` setting, and the painted sky otherwise.

```json
{ "sky": { "image": "https://…/sky.jpg", "rotation_deg": 0, "brightness": 1.1, "credit": "Sky photograph: Poly Haven, CC0" } }
```

- `image` is an equirectangular picture on a host that allows other sites to load it. No picture is kept in the repo.
- `rotation_deg` turns the dome; `brightness` multiplies its colors (1.1 lightens the blue a little).
- The picture is asked for after the street is ready, with `crossOrigin` set. While it loads, and for good if it fails, the painted sky stays.
- The dome rides with the camera and does not move. The night scene keeps its own sky.
- The fog and the scene background take the picture's horizon color, so land fades into sky with no line. The sun comes from the picture's brightest side.
- Once drawn, the credit line is added to the credits list.

## Morning and evening

The photograph is a midday picture. It stays when the sun is 25 degrees or more up, within two and a half hours of solar noon, or below the horizon. Between the horizon and that, before or after midday, the walk view draws Open Cambridge's sky in code instead (`viewer/river-daylight.mjs`, its own chunk, loaded only then), with its morning look before solar noon and its golden look after. The light stands where the drawn sun does: the sun's real azimuth, and at least 8 degrees up. The town needs no `sky` setting for this, and the drawn sky has no credit line. Night keeps the photograph and the fixed light unless `lighting=dark` is asked for.

Turning it on for a live town means adding the setting to that town's private pack.
