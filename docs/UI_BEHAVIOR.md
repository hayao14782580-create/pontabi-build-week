# UI Behavior Notes

## Import progress and quota

- Import progress is a global status indicator, but it must never cover or
  intercept header actions such as the profile button.
- The global container uses `pointerEvents="box-none"`; only visible actions
  such as "Continue" may receive touches.
- Starting an import batch must not automatically open a fullscreen overlay.
- Import quota exhaustion uses the shared in-app upgrade sheet instead of a
  native `Alert`, so quota messaging and the paywall route stay consistent.

