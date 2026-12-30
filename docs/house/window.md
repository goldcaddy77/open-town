# window

Windows, shutters and lites.

- `lites` is the glass pattern as lites per sash, `6/6` (upper over lower, with a middle rail) or one number (`9`) for one field. Each sash is a grid as square as it gets, wider than high (6 is 3 by 2). Anything else is left undrawn and listed as `window_lites_unreadable`.
- `shutters: true` draws a pair in the `shutter` finish, each half the window's width at most (0.6 m), flat panels, 0.03 m clear of the trim, the window's height. They never reach over another window, a door, a bay, the end of the home's share of the side or a corner. Where both neighbours have shutters the gap is shared. A shutter under 0.12 m wide is not drawn and `shutter_no_room` is listed. A window on a bay gets none.
- Shutters are drawn only for a window whose description says so; nothing is guessed.
- A window whose middle lies within a bay's width and height sits on the bay's face; see [bay](bay.md).
