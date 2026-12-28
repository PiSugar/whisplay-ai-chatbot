## LVGL device performance

The host UI is LVGL. The app runs in Chromium on a device with limited CPU, memory and
graphics performance. Keep tap and scroll responses immediate. Use opaque panels, solid
colors and thin borders. Avoid CSS blur(), backdrop-filter, SVG filters, large soft shadows,
animated gradients and continuous decorative animations.

Update only changed elements. Stop timers and animation loops when hidden or idle.
For motion essential to the app, use requestAnimationFrame, limit drawing to the visible
area and aim for at most 30 fps. Keep canvas buffers small and reuse static artwork.
